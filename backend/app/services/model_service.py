import asyncio
import os
import re
import shutil
import time
from pathlib import Path
from typing import Any, Dict, List, Optional
import httpx

from backend.app.config import DATA_DIR, MODELS_DIR
from backend.app.models.schemas import ModelCompatibility, ModelInfo, ModelStateResponse
from backend.app.services.database import (
    delete_custom_model_record,
    delete_model_record,
    get_connection,
    get_installed_model_ids,
    load_custom_models_records,
    register_model_record,
    save_custom_model_record,
)
from backend.app.services.local_llm import local_llm

MODEL_ID_REGEX = re.compile(r"^[a-zA-Z0-9._-]+$")


def validate_model_id(model_id: str) -> str:
    if not model_id or not MODEL_ID_REGEX.match(model_id):
        raise ValueError(f"Invalid model ID '{model_id}'. Must match pattern ^[a-zA-Z0-9._-]+$")
    return model_id

GB = 1024 ** 3
MB = 1024 ** 2

KNOWN_LANGUAGE_CODES = {
    "en", "zh", "es", "fr", "de", "ja", "ko", "hi", "ar", "pt", "ru",
    "it", "nl", "pl", "tr", "vi", "th", "id", "sv", "da", "fi", "no",
    "cs", "uk", "he", "fa", "bn", "ta", "te", "ur", "mr",
}

PROVIDER_QUERY_ALIASES = {
    "alibaba": "qwen",
    "alibaba (qwen)": "qwen",
    "qwen": "qwen",
    "deepseek": "deepseek",
    "meta": "llama",
    "microsoft": "phi",
    "google": "gemma",
    "openai": "whisper",
    "openai / whisper": "whisper",
    "whisper": "whisper",
}

PRESET_PROVIDER_KEYS = set(PROVIDER_QUERY_ALIASES.keys()) | {
    "all", "hugging face", "huggingface", "system / cloud", "system", "cloud",
}


def _parse_param_billions(params: str) -> Optional[float]:
    if not params:
        return None
    m = re.search(r"(\d+(?:\.\d+)?)\s*([bm])", params, re.IGNORECASE)
    if m:
        val = float(m.group(1))
        unit = m.group(2).lower()
        return val / 1000.0 if unit == "m" else val
    low = params.lower()
    if "tiny" in low:
        return 0.039
    if "base" in low:
        return 0.074
    if "small" in low:
        return 0.244
    if "medium" in low:
        return 0.769
    return None


def _parse_params_from_meta(repo_name: str, tags: Optional[List[str]] = None) -> str:
    combined = f"{repo_name} {' '.join(tags or [])}"
    m = re.search(r"(?:^|[^a-zA-Z0-9]|x)(\d+(?:\.\d+)?)\s*([bBmM])(?=$|[^a-zA-Z0-9])", combined)
    if m:
        num = m.group(1)
        unit = m.group(2).upper()
        return f"{num}{unit}"
    low = combined.lower()
    for named, label in [("tiny", "Tiny"), ("base", "Base"), ("small", "Small"), ("medium", "Medium"), ("large", "Large")]:
        if re.search(rf"(?:^|[^a-zA-Z0-9]){named}(?=$|[^a-zA-Z0-9])", low):
            return label
    return "Unknown"


def _extract_languages_from_tags(
    tags: Optional[List[str]] = None,
    card_langs: Optional[List[str]] = None,
    repo_name: str = "",
) -> List[str]:
    found: List[str] = []
    is_multi = False

    def _add(code: str) -> None:
        nonlocal is_multi
        c = code.strip().lower()
        if c.startswith("language:"):
            c = c.split(":", 1)[1]
        if c == "multilingual":
            is_multi = True
            return
        if c in KNOWN_LANGUAGE_CODES:
            up = c.upper()
            if up not in found:
                found.append(up)

    for lang in (card_langs or []):
        if isinstance(lang, str):
            _add(lang)
    for tag in (tags or []):
        if isinstance(tag, str):
            _add(tag)

    low_name = repo_name.lower()
    if "multilingual" in low_name or "multi" in low_name:
        is_multi = True
    if not found and (".en" in low_name or "-en-" in low_name or low_name.endswith("-en")):
        found.append("EN")

    if len(found) > 3:
        extra = len(found) - 2
        return [found[0], found[1], f"+{extra}"]
    if len(found) >= 1:
        if is_multi and len(found) == 1:
            return [found[0], "Multi"]
        return found
    if is_multi:
        return ["EN", "Multi"]
    return ["EN"]


def _extract_quantization_from_filename(filename: str, default_quant: str = "Dynamic") -> str:
    m = re.search(
        r"(Q\d+_K_[MSL]|Q\d+_\d+|IQ\d+_[A-Z]+|BF16|FP16|F16|INT8|INT4|Q16)",
        filename,
        re.IGNORECASE,
    )
    if m:
        return m.group(1).upper()
    return default_quant


def _matches_quantization(quant_str: str, quant_filter: str) -> bool:
    qf = (quant_filter or "all").strip().upper()
    if not qf or qf == "ALL":
        return True
    q = (quant_str or "").upper()
    if qf == "Q4":
        return "Q4" in q or "INT4" in q
    if qf == "Q8":
        return "Q8" in q or "INT8" in q
    if qf == "FP16":
        return "FP16" in q or "F16" in q or "Q16" in q
    return qf in q


def _matches_provider(model_dict: Dict[str, Any], provider: str) -> bool:
    p = (provider or "all").strip().lower()
    if not p or p == "all":
        return True
    prov = model_dict.get("provider", "").lower()
    fam = model_dict.get("family", "").lower()
    name = model_dict.get("name", "").lower()
    exe = model_dict.get("execution", "").lower()
    dl = (model_dict.get("downloadUrl") or "").lower()
    note = (model_dict.get("compatibility", {}).get("note") or "").lower()

    if p in ("alibaba", "alibaba (qwen)", "qwen"):
        return "alibaba" in prov or "qwen" in fam or "qwen" in name
    if p == "deepseek":
        return "deepseek" in prov or "deepseek" in fam or "deepseek" in name
    if p == "meta":
        return "meta" in prov or "llama" in fam or "llama" in name
    if p == "microsoft":
        return "microsoft" in prov or "phi" in fam or "phi" in name
    if p == "google":
        return "google" in prov or "gemini" in fam or "gemma" in fam
    if p in ("hugging face", "huggingface"):
        return "hugging face" in prov or model_dict.get("id", "").startswith("hf-")
    if p in ("openai", "openai / whisper", "whisper"):
        return "openai" in prov or "whisper" in fam or "whisper" in name
    if p in ("system / cloud", "system", "cloud"):
        return exe in ("system", "cloud") or "system" in prov or "companion" in prov
    return p in prov or f"/{p}/" in dl or p in note


def _matches_size_range(model_dict: Dict[str, Any], size_range: str) -> bool:
    sr = (size_range or "all").strip().lower()
    if not sr or sr == "all":
        return True
    size_bytes = int(model_dict.get("sizeBytes") or 0)
    requires_dl = bool(model_dict.get("requiresDownload", True))
    if sr == "none":
        return not requires_dl or size_bytes == 0
    if not requires_dl or size_bytes <= 0:
        return False
    if sr == "lt500mb":
        return size_bytes < 500 * MB
    if sr == "500mb_2gb":
        return 500 * MB <= size_bytes <= 2 * GB
    if sr == "gt2gb":
        return size_bytes > 2 * GB
    return True


def _matches_spec(model_dict: Dict[str, Any], spec: str) -> bool:
    sp = (spec or "all").strip().lower()
    if not sp or sp == "all":
        return True
    params = model_dict.get("params", "")
    exe = model_dict.get("execution", "local")
    langs = model_dict.get("languages", [])
    note = (model_dict.get("compatibility", {}).get("note") or "").lower()
    text = f"{model_dict.get('id', '')} {model_dict.get('name', '')} {model_dict.get('family', '')} {note}".lower()

    if sp == "fast":
        if exe == "system" or params in ("Built-in", "Cloud/LAN"):
            return True
        billions = _parse_param_billions(params)
        return billions is not None and billions < 1.5
    if sp == "reasoning":
        if model_dict.get("type") == "stt":
            return False
        if any(k in text for k in ("reasoning", "r1", "think", "distill", "phi", "gemini")):
            return True
        billions = _parse_param_billions(params)
        return billions is not None and billions >= 1.5
    if sp == "multilingual":
        spoken = [l for l in langs if l.lower() != "code"]
        return len(spoken) > 1 or any("+" in l or "multi" in l.lower() for l in spoken)
    if sp == "local":
        return exe in ("local", "system")
    return True


def _matches_query(model_dict: Dict[str, Any], query: Optional[str]) -> bool:
    if not query or not query.strip():
        return True
    q = query.strip().lower()
    note = (model_dict.get("compatibility", {}).get("note") or "").lower()
    langs = " ".join(model_dict.get("languages") or []).lower()
    haystack = " ".join([
        model_dict.get("name", ""),
        model_dict.get("id", ""),
        model_dict.get("family", ""),
        model_dict.get("provider", ""),
        model_dict.get("quantization", ""),
        model_dict.get("format", ""),
        langs,
        note,
    ]).lower()
    return q in haystack


def _derive_capabilities(model_dict: Dict[str, Any]) -> List[str]:
    caps: List[str] = []
    if model_dict.get("type") == "stt":
        caps.append("Speech-to-Text")
    else:
        caps.append("Text Generation")
    if _matches_spec(model_dict, "reasoning"):
        caps.append("Reasoning")
    if any(l.lower() == "code" for l in model_dict.get("languages", [])):
        caps.append("Code")
    if _matches_spec(model_dict, "multilingual"):
        caps.append("Multilingual")
    caps.append("Cloud API" if model_dict.get("execution") == "cloud" else "Offline")
    return caps

# Frontier Curated Baseline Models (LLMs + STTs)
FRONTIER_BASELINE: List[Dict[str, Any]] = [
    # ======================== Frontier LLM Models ========================
    {
        "id": "deepseek-r1-distill-qwen-1.5b",
        "type": "llm",
        "provider": "DeepSeek",
        "family": "DeepSeek",
        "name": "DeepSeek R1 Distill Qwen 1.5B",
        "params": "1.5B",
        "sizeBytes": 1117392896,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN", "ZH", "+20"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "Frontier reasoning model · Fits 3 GB RAM"},
        "hue": "accent",
        "downloadUrl": "https://huggingface.co/bartowski/DeepSeek-R1-Distill-Qwen-1.5B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf"
    },
    {
        "id": "deepseek-r1-distill-qwen-7b",
        "type": "llm",
        "provider": "DeepSeek",
        "family": "DeepSeek",
        "name": "DeepSeek R1 Distill Qwen 7B",
        "params": "7B",
        "sizeBytes": 4683074240,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN", "ZH", "+20"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "unverified", "note": "High-end reasoning powerhouse · Needs 6-8 GB RAM"},
        "hue": "warning",
        "downloadUrl": "https://huggingface.co/bartowski/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf"
    },
    {
        "id": "smollm2-135m",
        "type": "llm",
        "provider": "Hugging Face",
        "family": "SmolLM",
        "name": "SmolLM2 135M Instruct",
        "params": "135M",
        "sizeBytes": 105487360,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "Smallest footprint · Instant offline responses"},
        "hue": "accent",
        "downloadUrl": "https://huggingface.co/prithivMLmods/SmolLM2-135M-Instruct-GGUF/resolve/main/SmolLM2-135M-Instruct.Q4_K_M.gguf"
    },
    {
        "id": "qwen2.5-0.5b",
        "type": "llm",
        "provider": "Alibaba",
        "family": "Qwen",
        "name": "Qwen 2.5 0.5B Instruct",
        "params": "0.5B",
        "sizeBytes": 491384832,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN", "ZH", "+27"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "High precision · Fits 2 GB RAM"},
        "hue": "success",
        "downloadUrl": "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf"
    },
    {
        "id": "qwen2.5-1.5b",
        "type": "llm",
        "provider": "Alibaba",
        "family": "Qwen",
        "name": "Qwen 2.5 1.5B Instruct",
        "params": "1.5B",
        "sizeBytes": 1117392896,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN", "ZH", "+27"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "Balanced reasoning · Fits 4 GB RAM"},
        "hue": "success",
        "downloadUrl": "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf"
    },
    {
        "id": "tinyllama-1.1b",
        "type": "llm",
        "provider": "TheBloke",
        "family": "TinyLlama",
        "name": "TinyLlama 1.1B Chat",
        "params": "1.1B",
        "sizeBytes": 668782592,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "Fast chat engine · Fits 3 GB RAM"},
        "hue": "brand",
        "downloadUrl": "https://huggingface.co/TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF/resolve/main/tinyllama-1.1b-chat-v1.0.Q4_K_M.gguf"
    },
    {
        "id": "gemma3-1b",
        "type": "llm",
        "provider": "Google",
        "family": "Gemma",
        "name": "Gemma 3 1B IT",
        "params": "1B",
        "sizeBytes": 800000000,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "High-speed Google Gemma reasoning · Fits 2-3 GB RAM"},
        "hue": "accent",
        "downloadUrl": "https://huggingface.co/bartowski/google_gemma-3-1b-it-GGUF/resolve/main/google_gemma-3-1b-it-Q4_K_M.gguf"
    },
    {
        "id": "qwen2.5-coder-1.5b",
        "type": "llm",
        "provider": "Alibaba",
        "family": "Qwen",
        "name": "Qwen 2.5 Coder 1.5B",
        "params": "1.5B",
        "sizeBytes": 1117392896,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN", "Code"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "Code, tool calling & structured execution specialist"},
        "hue": "brand",
        "downloadUrl": "https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF/resolve/main/qwen2.5-coder-1.5b-instruct-q4_k_m.gguf"
    },
    {
        "id": "llama3.2-1b",
        "type": "llm",
        "provider": "Meta",
        "family": "Llama",
        "name": "Llama 3.2 1B Instruct",
        "params": "1B",
        "sizeBytes": 807759872,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN", "DE", "FR", "HI", "+4"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "Meta's lightweight model · Fast replies"},
        "hue": "brand",
        "downloadUrl": "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf"
    },
    {
        "id": "llama3.2-3b",
        "type": "llm",
        "provider": "Meta",
        "family": "Llama",
        "name": "Llama 3.2 3B Instruct",
        "params": "3B",
        "sizeBytes": 2019448832,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN", "DE", "FR", "HI", "+4"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "Needs ~4 GB free RAM · Deep reasoning"},
        "hue": "brand",
        "downloadUrl": "https://huggingface.co/bartowski/Llama-3.2-3B-Instruct-GGUF/resolve/main/Llama-3.2-3B-Instruct-Q4_K_M.gguf"
    },
    {
        "id": "phi3.5-mini",
        "type": "llm",
        "provider": "Microsoft",
        "family": "Phi",
        "name": "Phi-3.5 Mini Instruct",
        "params": "3.8B",
        "sizeBytes": 2393231360,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN", "+20"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "unverified", "note": "High reasoning capacity · Needs 4-6 GB RAM"},
        "hue": "warning",
        "downloadUrl": "https://huggingface.co/bartowski/Phi-3.5-mini-instruct-GGUF/resolve/main/Phi-3.5-mini-instruct-Q4_K_M.gguf"
    },
    {
        "id": "phi4-mini-3.8b",
        "type": "llm",
        "provider": "Microsoft",
        "family": "Phi",
        "name": "Phi-4 Mini 3.8B Instruct",
        "params": "3.8B",
        "sizeBytes": 2490000000,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN", "+20"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "unverified", "note": "Microsoft's latest frontier small language model"},
        "hue": "warning",
        "downloadUrl": "https://huggingface.co/bartowski/microsoft_phi-4-mini-instruct-GGUF/resolve/main/microsoft_phi-4-mini-instruct-Q4_K_M.gguf"
    },
    {
        "id": "qwen2.5-7b",
        "type": "llm",
        "provider": "Alibaba",
        "family": "Qwen",
        "name": "Qwen 2.5 7B Instruct",
        "params": "7B",
        "sizeBytes": 4683074240,
        "format": "GGUF",
        "quantization": "Q4_K_M",
        "languages": ["EN", "ZH", "+27"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "unlikely", "note": "Needs ~8 GB RAM; high end devices only"},
        "hue": "error",
        "downloadUrl": "https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf"
    },
    {
        "id": "llm-companion",
        "type": "llm",
        "provider": "Companion Server",
        "family": "Remote LLM",
        "name": "Companion Backend LLM",
        "params": "Cloud/LAN",
        "sizeBytes": 0,
        "format": "FastAPI",
        "quantization": "Server-side",
        "languages": ["EN", "Multi"],
        "execution": "cloud",
        "requiresDownload": False,
        "compatibility": {"level": "likely", "note": "Delegates reasoning to companion server · 0 MB local storage"},
        "hue": "brand"
    },
    {
        "id": "gemini-2.5-flash",
        "type": "llm",
        "provider": "Google Cloud",
        "family": "Gemini",
        "name": "Gemini 2.5 Flash",
        "params": "Frontier Cloud",
        "sizeBytes": 0,
        "format": "Cloud API",
        "quantization": "FP16",
        "languages": ["EN", "Multi (+100)"],
        "execution": "cloud",
        "requiresDownload": False,
        "compatibility": {"level": "likely", "note": "Google frontier multimodal reasoning model via API"},
        "hue": "brand"
    },

    # ======================== Frontier STT Models ========================
    {
        "id": "stt-system",
        "type": "stt",
        "provider": "System Native",
        "family": "System STT",
        "name": "System Speech Recognizer",
        "params": "Built-in",
        "sizeBytes": 0,
        "format": "Native API",
        "quantization": "Native",
        "languages": ["EN", "Multi"],
        "execution": "system",
        "requiresDownload": False,
        "compatibility": {"level": "likely", "note": "Zero download · Native OS speech recognizer"},
        "hue": "success"
    },
    {
        "id": "stt-whisper-tiny",
        "type": "stt",
        "provider": "OpenAI / whisper.cpp",
        "family": "Whisper",
        "name": "Whisper Tiny (English)",
        "params": "39M",
        "sizeBytes": 77712441,
        "format": "GGML",
        "quantization": "Q16",
        "languages": ["EN"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "Ultra-compact offline STT · 74 MB download"},
        "hue": "accent",
        "downloadUrl": "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin"
    },
    {
        "id": "stt-whisper-base",
        "type": "stt",
        "provider": "OpenAI / whisper.cpp",
        "family": "Whisper",
        "name": "Whisper Base (English)",
        "params": "74M",
        "sizeBytes": 147951465,
        "format": "GGML",
        "quantization": "Q16",
        "languages": ["EN"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "Private, high accuracy offline STT · 141 MB download"},
        "hue": "brand",
        "downloadUrl": "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin"
    },
    {
        "id": "stt-whisper-small",
        "type": "stt",
        "provider": "OpenAI / whisper.cpp",
        "family": "Whisper",
        "name": "Whisper Small (Multilingual)",
        "params": "244M",
        "sizeBytes": 487951465,
        "format": "GGML",
        "quantization": "Q16",
        "languages": ["EN", "Multi (+99)"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "High-accuracy multilingual STT · ~465 MB"},
        "hue": "brand",
        "downloadUrl": "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin"
    },
    {
        "id": "stt-whisper-medium",
        "type": "stt",
        "provider": "OpenAI / whisper.cpp",
        "family": "Whisper",
        "name": "Whisper Medium (English)",
        "params": "769M",
        "sizeBytes": 1530000000,
        "format": "GGML",
        "quantization": "Q16",
        "languages": ["EN"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "High-accuracy English STT · ~1.5 GB"},
        "hue": "brand",
        "downloadUrl": "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.en.bin"
    },
    {
        "id": "stt-whisper-large-v3-turbo",
        "type": "stt",
        "provider": "OpenAI / whisper.cpp",
        "family": "Whisper Frontier",
        "name": "Whisper Large v3 Turbo",
        "params": "809M",
        "sizeBytes": 1620000000,
        "format": "GGML",
        "quantization": "Q16",
        "languages": ["EN", "Multi (+100)"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "OpenAI's latest frontier Whisper model · 8x faster"},
        "hue": "accent",
        "downloadUrl": "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin"
    },
    {
        "id": "stt-distil-whisper-large-v3",
        "type": "stt",
        "provider": "Hugging Face",
        "family": "Distil-Whisper",
        "name": "Distil-Whisper Large v3",
        "params": "756M",
        "sizeBytes": 1510000000,
        "format": "GGML",
        "quantization": "Q16",
        "languages": ["EN"],
        "execution": "local",
        "requiresDownload": True,
        "compatibility": {"level": "likely", "note": "6x faster than Whisper-large in GGML format · ~1.5 GB"},
        "hue": "success",
        "downloadUrl": "https://huggingface.co/distil-whisper/distil-large-v3-ggml/resolve/main/ggml-distil-large-v3.bin"
    },
    {
        "id": "stt-moonshine-base",
        "type": "stt",
        "provider": "Useful Sensors",
        "family": "Moonshine",
        "name": "Moonshine Base STT",
        "params": "100M",
        "sizeBytes": 0,
        "format": "ONNX",
        "quantization": "INT8",
        "languages": ["EN"],
        "execution": "cloud",
        "requiresDownload": False,
        "compatibility": {"level": "unlikely", "note": "Requires companion ONNX runtime · not supported natively by mobile whisper.rn"},
        "hue": "brand"
    },
    {
        "id": "stt-companion",
        "type": "stt",
        "provider": "Companion Server",
        "family": "Remote STT",
        "name": "Companion Faster-Whisper",
        "params": "Cloud/LAN",
        "sizeBytes": 0,
        "format": "FastAPI Whisper",
        "quantization": "INT8/FP16",
        "languages": ["EN", "Multi"],
        "execution": "cloud",
        "requiresDownload": False,
        "compatibility": {"level": "likely", "note": "High-throughput server-side Whisper · 0 MB local storage"},
        "hue": "brand"
    }
]

class ModelManager:
    def __init__(self):
        self.download_state: Dict[str, Dict[str, Any]] = {}
        self.selected_model_id: Optional[str] = None
        self.custom_models: Dict[str, Dict[str, Any]] = {}
        self._load_custom_models()
        self._sync_disk_models()
        self._load_selected_model()

    def _load_custom_models(self) -> None:
        try:
            stored = load_custom_models_records()
            for mid, data in stored.items():
                self.custom_models[mid.lower()] = data
        except Exception:
            pass

    def _sync_disk_models(self) -> None:
        """
        Scans MODELS_DIR for any existing .gguf and .bin files and registers them.
        """
        try:
            MODELS_DIR.mkdir(parents=True, exist_ok=True)
            for f in MODELS_DIR.glob("*.*"):
                if f.is_file() and f.suffix.lower() in [".gguf", ".bin"]:
                    model_id = f.stem
                    meta = self.find_in_baseline(model_id)
                    name = meta["name"] if meta else model_id.replace("-", " ").title()
                    register_model_record(
                        model_id=model_id,
                        name=name,
                        file_path=str(f),
                        size_bytes=f.stat().st_size
                    )
        except Exception:
            pass

    def _load_selected_model(self) -> None:
        try:
            with get_connection() as conn:
                cursor = conn.execute("SELECT value FROM app_settings WHERE key = 'selected_model'")
                row = cursor.fetchone()
                if row and row["value"]:
                    self.selected_model_id = row["value"]
                else:
                    installed = get_installed_model_ids()
                    if installed:
                        self.selected_model_id = installed[0]
                        conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('selected_model', ?)", (installed[0],))
                        conn.commit()
        except Exception:
            self.selected_model_id = None

    def find_in_baseline(self, model_id: str) -> Optional[Dict[str, Any]]:
        norm = model_id.lower().replace(".gguf", "").replace(".bin", "")
        for m in FRONTIER_BASELINE:
            if m["id"].lower() == norm:
                return m
        if norm in self.custom_models:
            return self.custom_models[norm]
        return None

    @staticmethod
    def _sibling_size(sibling: Dict[str, Any]) -> int:
        size = sibling.get("size")
        if isinstance(size, (int, float)) and size > 0:
            return int(size)
        lfs = sibling.get("lfs")
        if isinstance(lfs, dict):
            lfs_size = lfs.get("size")
            if isinstance(lfs_size, (int, float)) and lfs_size > 0:
                return int(lfs_size)
        return 0

    @classmethod
    def _select_weight_sibling(
        cls,
        siblings: List[Dict[str, Any]],
        m_type: str,
        quantization: str = "all",
        size_range: str = "all",
    ) -> Optional[Dict[str, Any]]:
        if m_type == "llm":
            candidates = [
                s for s in siblings
                if (s.get("rfilename") or "").lower().endswith(".gguf")
            ]
            default_quant = "Dynamic"
        else:
            candidates = [
                s for s in siblings
                if (s.get("rfilename") or "").lower().endswith(".bin")
                and not (s.get("rfilename") or "").lower().endswith(".mlmodelc.zip")
            ]
            default_quant = "Q16"

        if not candidates:
            return None

        if quantization and quantization.lower() != "all":
            candidates = [
                s for s in candidates
                if _matches_quantization(
                    _extract_quantization_from_filename(s.get("rfilename", ""), default_quant),
                    quantization,
                )
            ]
            if not candidates:
                return None

        if size_range and size_range.lower() not in ("all", "none"):
            sized = [s for s in candidates if cls._sibling_size(s) > 0]
            if sized:
                matching_size = [
                    s for s in sized
                    if _matches_size_range({"sizeBytes": cls._sibling_size(s), "requiresDownload": True}, size_range)
                ]
                if not matching_size:
                    return None
                candidates = matching_size

        pref_order = ["q4_k_m", "q4_0", "q4_1", "q5_k_m", "q5_0", "q8_0", "f16", "fp16"]
        for pref in pref_order:
            match = next((s for s in candidates if pref in (s.get("rfilename") or "").lower()), None)
            if match:
                return match
        return candidates[0]

    async def fetch_dynamic_hf(
        self,
        query: str = "gguf",
        model_type: str = "all",
        limit: int = 20,
        provider: str = "all",
        size_range: str = "all",
        quantization: str = "all",
        spec: str = "all",
    ) -> List[Dict[str, Any]]:
        """
        Dynamically fetches frontier models directly from Hugging Face Hub API.
        Extracts verified binary weight URLs (.gguf / .bin) and real blob sizes.
        """
        if (size_range or "").lower() == "none":
            return []

        results: List[Dict[str, Any]] = []
        try:
            timeout = httpx.Timeout(connect=5.0, read=12.0, write=5.0, pool=5.0)
            async with httpx.AsyncClient(timeout=timeout) as client:
                effective_query = (query or "").strip()
                prov_norm = (provider or "all").strip().lower()
                alias_kw = PROVIDER_QUERY_ALIASES.get(prov_norm)
                if alias_kw and alias_kw not in effective_query.lower():
                    effective_query = f"{effective_query} {alias_kw}".strip() if effective_query and effective_query != "gguf" else alias_kw
                if not effective_query:
                    effective_query = "whisper" if model_type == "stt" else "gguf"

                params: List[tuple[str, str]] = [
                    ("search", effective_query),
                    ("sort", "downloads"),
                    ("direction", "-1"),
                    ("limit", str(min(max(limit, 1), 40))),
                    ("blobs", "true"),
                    ("full", "true"),
                    ("expand[]", "siblings"),
                    ("expand[]", "tags"),
                ]
                if model_type == "stt":
                    params.append(("pipeline_tag", "automatic-speech-recognition"))
                elif model_type == "llm":
                    params.append(("pipeline_tag", "text-generation"))
                    params.append(("filter", "gguf"))

                if prov_norm and prov_norm not in PRESET_PROVIDER_KEYS:
                    params.append(("author", provider.strip()))

                url = "https://huggingface.co/api/models"
                res = await client.get(url, params=params)
                if res.status_code != 200:
                    return []

                items = res.json()
                candidates_meta: List[tuple[Dict[str, Any], str, List[Dict[str, Any]]]] = []
                for item in items:
                    model_id_str = item.get("id", "")
                    if not model_id_str:
                        continue
                    tags = item.get("tags") or []
                    pipeline_tag = item.get("pipeline_tag") or ""
                    low_id = model_id_str.lower()
                    is_stt = (
                        model_type == "stt"
                        or pipeline_tag == "automatic-speech-recognition"
                        or "whisper" in low_id
                        or "speech" in low_id
                    )
                    m_type = "stt" if is_stt else "llm"
                    if model_type in ("llm", "stt") and m_type != model_type:
                        continue

                    siblings = item.get("siblings") or []
                    # Preliminary check (ignoring size_range until blob sizes are known)
                    if not self._select_weight_sibling(siblings, m_type, quantization=quantization, size_range="all"):
                        continue
                    candidates_meta.append((item, m_type, siblings))

                # Enrich missing sibling blob sizes concurrently via ?blobs=true
                async def _enrich(item: Dict[str, Any], m_type: str, siblings: List[Dict[str, Any]]):
                    has_sizes = any(self._sibling_size(s) > 0 for s in siblings)
                    if has_sizes:
                        return item, m_type, siblings, None
                    mid = item.get("id", "")
                    try:
                        detail_res = await client.get(
                            f"https://huggingface.co/api/models/{mid}",
                            params={"blobs": "true"},
                        )
                        if detail_res.status_code == 200:
                            detail = detail_res.json()
                            return (
                                {**item, "tags": detail.get("tags") or item.get("tags") or []},
                                m_type,
                                detail.get("siblings") or siblings,
                                detail.get("cardData"),
                            )
                    except Exception:
                        pass
                    return item, m_type, siblings, None

                enriched = await asyncio.gather(
                    *[_enrich(it, mt, sibs) for it, mt, sibs in candidates_meta[:15]],
                    return_exceptions=False,
                )

                for item, m_type, siblings, card_data in enriched:
                    chosen = self._select_weight_sibling(
                        siblings,
                        m_type,
                        quantization=quantization,
                        size_range=size_range,
                    )
                    if not chosen:
                        continue

                    model_id_str = item.get("id", "")
                    author = item.get("author") or (model_id_str.split("/")[0] if "/" in model_id_str else "Community")
                    repo_name = model_id_str.split("/")[-1] if "/" in model_id_str else model_id_str
                    target_file = chosen.get("rfilename", "")
                    if not target_file:
                        continue

                    default_quant = "Q16" if m_type == "stt" else "Dynamic"
                    parsed_quant = _extract_quantization_from_filename(target_file, default_quant)
                    size_bytes = self._sibling_size(chosen)
                    tags = item.get("tags") or []
                    card_langs = (card_data or {}).get("language") if isinstance(card_data, dict) else None
                    if isinstance(card_langs, str):
                        card_langs = [card_langs]
                    languages = _extract_languages_from_tags(tags, card_langs, repo_name)
                    parsed_params = _parse_params_from_meta(repo_name, tags)
                    format_str = "GGUF" if m_type == "llm" else "GGML"
                    download_url = f"https://huggingface.co/{model_id_str}/resolve/main/{target_file}"
                    clean_id = re.sub(
                        r"[^a-z0-9-]+",
                        "-",
                        f"hf-{repo_name.lower()}-{parsed_quant.lower()}",
                    ).strip("-")

                    entry: Dict[str, Any] = {
                        "id": clean_id,
                        "type": m_type,
                        "provider": author,
                        "family": repo_name.split("-")[0].capitalize(),
                        "name": repo_name.replace("-", " ") + (f" ({parsed_quant})" if parsed_quant != "Dynamic" else ""),
                        "params": parsed_params,
                        "sizeBytes": size_bytes,
                        "format": format_str,
                        "quantization": parsed_quant,
                        "languages": languages,
                        "execution": "local",
                        "requiresDownload": True,
                        "compatibility": {"level": "likely", "note": f"Hugging Face repository: {model_id_str}"},
                        "hue": "brand",
                        "downloadUrl": download_url,
                    }
                    entry["capabilities"] = _derive_capabilities(entry)

                    if not _matches_provider(entry, provider):
                        continue
                    if not _matches_size_range(entry, size_range):
                        continue
                    if not _matches_quantization(entry["quantization"], quantization):
                        continue
                    if not _matches_spec(entry, spec):
                        continue

                    results.append(entry)
                    norm_clean_id = clean_id.lower()
                    self.custom_models[norm_clean_id] = entry
                    save_custom_model_record(norm_clean_id, entry)
        except Exception:
            pass
        return results

    def get_catalogue(
        self,
        provider: str = "all",
        model_type: str = "all",
        query: Optional[str] = None,
        size_range: str = "all",
        quantization: str = "all",
        spec: str = "all",
    ) -> List[ModelInfo]:
        """
        Returns full catalogue: baseline frontier models + dynamic models + custom additions.
        """
        installed_ids = set(get_installed_model_ids())
        all_models_data = list(FRONTIER_BASELINE) + list(self.custom_models.values())

        # Also dynamically discover any unregistered files in MODELS_DIR
        try:
            for f in MODELS_DIR.glob("*.*"):
                if f.is_file() and f.suffix.lower() in [".gguf", ".bin"]:
                    stem = f.stem
                    if not any(m["id"] == stem for m in all_models_data):
                        all_models_data.append({
                            "id": stem,
                            "type": "stt" if f.suffix.lower() == ".bin" else "llm",
                            "provider": "Local Disk",
                            "family": "Custom",
                            "name": stem.replace("-", " ").title(),
                            "params": "Local",
                            "sizeBytes": f.stat().st_size,
                            "format": "GGUF" if f.suffix.lower() == ".gguf" else "GGML",
                            "quantization": "Q4_K_M",
                            "languages": ["EN"],
                            "execution": "local",
                            "requiresDownload": False,
                            "compatibility": {"level": "likely", "note": "Discovered on local storage"},
                            "hue": "accent",
                            "downloadUrl": None
                        })
        except Exception:
            pass

        models = []
        for d in all_models_data:
            if model_type != "all" and d.get("type") != model_type:
                continue
            if not _matches_provider(d, provider):
                continue
            if not _matches_size_range(d, size_range):
                continue
            if not _matches_quantization(d.get("quantization", ""), quantization):
                continue
            if not _matches_spec(d, spec):
                continue
            if not _matches_query(d, query):
                continue

            is_dl = d["id"] in installed_ids or not d.get("requiresDownload", True)
            file_ext = ".bin" if d.get("type") == "stt" else ".gguf"
            file_path = str(MODELS_DIR / f"{d['id']}{file_ext}") if is_dl else None
            caps = d.get("capabilities") or _derive_capabilities(d)

            models.append(
                ModelInfo(
                    id=d["id"],
                    type=d.get("type", "llm"),
                    provider=d.get("provider", "Hugging Face"),
                    family=d["family"],
                    name=d["name"],
                    params=d["params"],
                    sizeBytes=d["sizeBytes"],
                    format=d["format"],
                    quantization=d["quantization"],
                    languages=d["languages"],
                    execution=d.get("execution", "local"),
                    requiresDownload=d.get("requiresDownload", True),
                    compatibility=ModelCompatibility(**d["compatibility"]),
                    hue=d["hue"],
                    isDownloaded=is_dl,
                    filePath=file_path,
                    downloadUrl=d.get("downloadUrl"),
                    capabilities=caps,
                )
            )
        return models

    def get_state(self) -> ModelStateResponse:
        installed = get_installed_model_ids()
        sel = self.selected_model_id if self.selected_model_id in installed else (installed[0] if installed else None)
        return ModelStateResponse(installed=installed, selected=sel)

    async def select_model(self, model_id: str) -> None:
        validate_model_id(model_id)
        models_root = MODELS_DIR.resolve()
        model_file = (models_root / f"{model_id}.gguf").resolve()
        if not model_file.is_relative_to(models_root):
            raise ValueError(f"Path traversal detected: model ID '{model_id}' resolves outside models directory")

        self.selected_model_id = model_id
        with get_connection() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('selected_model', ?)",
                (model_id,)
            )
            conn.commit()

        # Switch local inference server to this model if it's installed
        if model_file.exists():
            await asyncio.to_thread(local_llm.ensure_server, model_id, model_file)

    def add_custom_model(self, model_data: Dict[str, Any]) -> Optional[ModelInfo]:
        mid = model_data.get("id", "").strip()
        validate_model_id(mid)
        norm_id = mid.lower()
        model_data["id"] = mid
        self.custom_models[norm_id] = model_data
        save_custom_model_record(norm_id, model_data)
        catalogue = self.get_catalogue()
        return next((m for m in catalogue if m.id.lower() == norm_id), None)

    def get_progress(self, model_id: str) -> Dict[str, Any]:
        validate_model_id(model_id)
        if model_id in self.download_state:
            return self.download_state[model_id]

        if model_id in get_installed_model_ids():
            return {"progress": 1.0, "status": "installed", "downloadedBytes": 0, "totalBytes": 0}

        return {"progress": 0.0, "status": "idle", "downloadedBytes": 0, "totalBytes": 0}

    async def download_model(self, model_id: str) -> bool:
        validate_model_id(model_id)
        meta = self.find_in_baseline(model_id)
        if not meta:
            raise ValueError(f"Unknown model ID: {model_id}")

        url = meta.get("downloadUrl")
        if not url:
            raise ValueError(f"No download URL configured for model {model_id}")

        models_root = MODELS_DIR.resolve()
        file_ext = ".bin" if meta.get("type") == "stt" else ".gguf"
        file_path = (models_root / f"{model_id}{file_ext}").resolve()
        tmp_path = (models_root / f"{model_id}{file_ext}.tmp").resolve()

        if not file_path.is_relative_to(models_root) or not tmp_path.is_relative_to(models_root):
            raise ValueError(f"Path traversal detected: model ID '{model_id}' resolves outside models directory")

        self.download_state[model_id] = {
            "progress": 0.01,
            "downloadedBytes": 0,
            "totalBytes": meta["sizeBytes"],
            "status": "downloading",
            "error": None
        }

        try:
            timeout = httpx.Timeout(connect=15.0, read=300.0, write=60.0, pool=15.0)
            headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) VoiceAssistant/1.0"}

            async with httpx.AsyncClient(follow_redirects=True, timeout=timeout) as client:
                async with client.stream("GET", url, headers=headers) as response:
                    if response.status_code != 200:
                        raise RuntimeError(f"Download server returned HTTP status {response.status_code}")

                    total = int(response.headers.get("content-length", 0)) or meta["sizeBytes"]
                    self.download_state[model_id]["totalBytes"] = total

                    downloaded = 0
                    last_update_time = time.time()

                    with open(tmp_path, "wb") as f:
                        async for chunk in response.aiter_bytes(chunk_size=128 * 1024):
                            if not chunk:
                                continue
                            f.write(chunk)
                            downloaded += len(chunk)

                            now = time.time()
                            if now - last_update_time >= 0.2:
                                p = min(0.99, downloaded / total) if total > 0 else 0.5
                                self.download_state[model_id]["progress"] = round(p, 3)
                                self.download_state[model_id]["downloadedBytes"] = downloaded
                                last_update_time = now

            if tmp_path.exists():
                if file_path.exists():
                    file_path.unlink()
                tmp_path.rename(file_path)

            actual_size = file_path.stat().st_size
            register_model_record(
                model_id=model_id,
                name=meta["name"],
                file_path=str(file_path),
                size_bytes=actual_size
            )

            self.download_state[model_id] = {
                "progress": 1.0,
                "downloadedBytes": actual_size,
                "totalBytes": actual_size,
                "status": "completed",
                "error": None
            }

            if meta.get("type") == "llm":
                if not self.selected_model_id or self.selected_model_id not in get_installed_model_ids():
                    await self.select_model(model_id)

            return True

        except Exception as e:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            self.download_state[model_id] = {
                "progress": 0.0,
                "downloadedBytes": 0,
                "totalBytes": meta["sizeBytes"],
                "status": "error",
                "error": str(e)
            }
            raise e

    def delete_model(self, model_id: str) -> None:
        validate_model_id(model_id)
        norm_id = model_id.lower().strip()
        models_root = MODELS_DIR.resolve()

        for ext in [".gguf", ".bin"]:
            fp = (models_root / f"{model_id}{ext}").resolve()
            tp = (models_root / f"{model_id}{ext}.tmp").resolve()
            if not fp.is_relative_to(models_root) or not tp.is_relative_to(models_root):
                raise ValueError(f"Path traversal detected: model ID '{model_id}' resolves outside models directory")
            if fp.exists():
                fp.unlink(missing_ok=True)
            if tp.exists():
                tp.unlink(missing_ok=True)

        delete_model_record(model_id)
        delete_custom_model_record(norm_id)
        self.custom_models.pop(norm_id, None)
        self.download_state.pop(model_id, None)

        if self.selected_model_id == model_id:
            local_llm.stop_server()
            installed = get_installed_model_ids()
            new_sel = installed[0] if installed else None
            self.selected_model_id = new_sel
            with get_connection() as conn:
                if new_sel:
                    conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('selected_model', ?)", (new_sel,))
                else:
                    conn.execute("DELETE FROM app_settings WHERE key = 'selected_model'")
                conn.commit()

    @staticmethod
    def get_available_bytes() -> int:
        try:
            total, used, free = shutil.disk_usage(str(DATA_DIR))
            return free
        except Exception:
            return 25 * (1024 ** 3)

model_manager = ModelManager()
