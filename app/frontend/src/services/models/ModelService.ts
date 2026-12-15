import type { apiRequest as ApiRequestType, isBackendConfigured as IsBackendConfiguredType } from "@/src/services/api";
import type { storage as StorageType } from "@/src/utils/storage";

declare const require: any;

let FS: any;
try {
  FS = require("expo-file-system/legacy");
} catch {
  FS = { documentDirectory: "" };
}

let Paths: any;
try {
  Paths = require("expo-file-system").Paths;
} catch {
  Paths = { availableDiskSpace: null };
}

let Platform: any;
try {
  Platform = require("react-native").Platform;
} catch {
  Platform = { OS: "web" };
}

let apiRequest: typeof ApiRequestType = (() => Promise.resolve({ data: null, error: null })) as any;
let isBackendConfigured: typeof IsBackendConfiguredType = (() => false) as any;
let getBackendUrl: () => string | null = (() => null);
try {
  const api = require("@/src/services/api");
  apiRequest = api.apiRequest;
  isBackendConfigured = api.isBackendConfigured;
  getBackendUrl = api.getBackendUrl;
} catch {}

let nativeInference: any;
try {
  nativeInference = require("@/src/services/native").nativeInference;
} catch {}

let storage: typeof StorageType = {
  getItem: ((_k: any, fb: any) => Promise.resolve(fb)) as any,
  setItem: (() => Promise.resolve(true)) as any,
} as any;
try {
  storage = require("@/src/utils/storage").storage;
} catch {}

export type ModelType = "llm" | "stt";
export type ExecutionMode = "local" | "cloud" | "system";
export type ModelState = "available" | "downloading" | "installed" | "error" | "unavailable";
export type SizeRangeFilter = "all" | "lt500mb" | "500mb_2gb" | "gt2gb" | "none";
export type SpecFilter = "all" | "fast" | "reasoning" | "multilingual" | "local";
export type QuantFilter = "all" | "Q4" | "Q8" | "FP16";

export interface DiscoverFilters {
  query?: string;
  type?: ModelType | "all";
  provider?: string;
  sizeRange?: SizeRangeFilter;
  quantization?: QuantFilter | string;
  spec?: SpecFilter | string;
  limit?: number;
}

export interface ModelInfo {
  id: string;
  type: ModelType;
  provider: string;
  family: string;
  name: string;
  params: string;
  sizeBytes: number;
  format: string;
  quantization: string;
  languages: string[];
  execution: ExecutionMode;
  requiresDownload: boolean;
  compatibility: { level: "likely" | "unverified" | "unlikely"; note: string };
  hue: "brand" | "accent" | "success" | "warning" | "error";
  downloadUrl?: string;
  capabilities?: string[];
}

export interface ModelRegistryState {
  installed: string[];
  selectedLlm: string | null;
  selectedStt: string | null;
}

export interface ModelService {
  readonly isSimulated: boolean;
  catalogue(type?: ModelType): ModelInfo[];
  findModel(id: string): ModelInfo | null;
  pathFor(id: string): string;
  loadState(): Promise<ModelRegistryState>;
  saveState(s: Partial<ModelRegistryState>): Promise<void>;
  download(id: string, onProgress: (p: number) => void): Promise<void>;
  delete(id: string): Promise<void>;
  availableBytes(): number | null;
  syncFromBackend(): Promise<ModelInfo[]>;
  discoverFromProvider(queryOrFilters: string | DiscoverFilters, type?: ModelType): Promise<ModelInfo[]>;
}

const MB_BYTES = 1024 ** 2;
const GB_BYTES = 1024 ** 3;
const STATE_CACHE_TTL_MS = 5000;

const KNOWN_LANGUAGE_CODES = new Set([
  "en", "zh", "es", "fr", "de", "ja", "ko", "hi", "ar", "pt", "ru",
  "it", "nl", "pl", "tr", "vi", "th", "id", "sv", "da", "fi", "no",
  "cs", "uk", "he", "fa", "bn", "ta", "te", "ur", "mr",
]);

const PROVIDER_QUERY_ALIASES: Record<string, string> = {
  alibaba: "qwen",
  "alibaba (qwen)": "qwen",
  qwen: "qwen",
  deepseek: "deepseek",
  meta: "llama",
  microsoft: "phi",
  google: "gemma",
  openai: "whisper",
  "openai / whisper": "whisper",
  whisper: "whisper",
};

const PRESET_PROVIDER_KEYS = new Set([
  ...Object.keys(PROVIDER_QUERY_ALIASES),
  "all",
  "hugging face",
  "huggingface",
  "system / cloud",
  "system",
  "cloud",
]);

export function parseParamBillions(params: string): number | null {
  if (!params) return null;
  const match = params.match(/(\d+(?:\.\d+)?)\s*([bm])/i);
  if (match) {
    const val = parseFloat(match[1]);
    const unit = match[2].toLowerCase();
    return unit === "m" ? val / 1000 : val;
  }
  const low = params.toLowerCase();
  if (low.includes("tiny")) return 0.039;
  if (low.includes("base")) return 0.074;
  if (low.includes("small")) return 0.244;
  if (low.includes("medium")) return 0.769;
  return null;
}

export function parseParamsFromMeta(repoName: string, tags: string[] = []): string {
  const combined = `${repoName} ${tags.join(" ")}`;
  const match = combined.match(/(?:^|[^a-zA-Z0-9]|x)(\d+(?:\.\d+)?)\s*([bBmM])(?=$|[^a-zA-Z0-9])/);
  if (match) {
    return `${match[1]}${match[2].toUpperCase()}`;
  }
  const low = combined.toLowerCase();
  const namedSizes: [string, string][] = [
    ["tiny", "Tiny"],
    ["base", "Base"],
    ["small", "Small"],
    ["medium", "Medium"],
    ["large", "Large"],
  ];
  for (const [key, label] of namedSizes) {
    if (new RegExp(`(?:^|[^a-zA-Z0-9])${key}(?=$|[^a-zA-Z0-9])`).test(low)) {
      return label;
    }
  }
  return "Unknown";
}

export function extractLanguagesFromTags(
  tags: string[] = [],
  cardLangs: string[] = [],
  repoName = ""
): string[] {
  const found: string[] = [];
  let isMulti = false;

  const add = (raw: string) => {
    let c = raw.trim().toLowerCase();
    if (c.startsWith("language:")) c = c.slice("language:".length);
    if (c === "multilingual") {
      isMulti = true;
      return;
    }
    if (KNOWN_LANGUAGE_CODES.has(c)) {
      const up = c.toUpperCase();
      if (!found.includes(up)) found.push(up);
    }
  };

  for (const lang of cardLangs) {
    if (typeof lang === "string") add(lang);
  }
  for (const tag of tags) {
    if (typeof tag === "string") add(tag);
  }

  const lowName = repoName.toLowerCase();
  if (lowName.includes("multilingual") || lowName.includes("multi")) {
    isMulti = true;
  }
  if (found.length === 0 && (lowName.includes(".en") || lowName.includes("-en-") || lowName.endsWith("-en"))) {
    found.push("EN");
  }

  if (found.length > 3) {
    return [found[0], found[1], `+${found.length - 2}`];
  }
  if (found.length >= 1) {
    return isMulti && found.length === 1 ? [found[0], "Multi"] : found;
  }
  if (isMulti) return ["EN", "Multi"];
  return ["EN"];
}

export function extractQuantizationFromFilename(filename: string, defaultQuant = "Dynamic"): string {
  const match = filename.match(/(Q\d+_K_[MSL]|Q\d+_\d+|IQ\d+_[A-Z]+|BF16|FP16|F16|INT8|INT4|Q16)/i);
  return match ? match[1].toUpperCase() : defaultQuant;
}

export function matchesQuantization(quantStr: string, quantFilter: string): boolean {
  const qf = (quantFilter || "all").trim().toUpperCase();
  if (!qf || qf === "ALL") return true;
  const q = (quantStr || "").toUpperCase();
  if (qf === "Q4") return q.includes("Q4") || q.includes("INT4");
  if (qf === "Q8") return q.includes("Q8") || q.includes("INT8");
  if (qf === "FP16") return q.includes("FP16") || q.includes("F16") || q.includes("Q16");
  return q.includes(qf);
}

export function matchesProvider(m: ModelInfo, provider: string): boolean {
  const p = (provider || "all").trim().toLowerCase();
  if (!p || p === "all") return true;
  const prov = m.provider.toLowerCase();
  const fam = m.family.toLowerCase();
  const name = m.name.toLowerCase();
  const note = m.compatibility.note.toLowerCase();
  const dl = (m.downloadUrl ?? "").toLowerCase();

  if (p === "alibaba" || p === "alibaba (qwen)" || p === "qwen") {
    return prov.includes("alibaba") || fam.includes("qwen") || name.includes("qwen");
  }
  if (p === "deepseek") {
    return prov.includes("deepseek") || fam.includes("deepseek") || name.includes("deepseek");
  }
  if (p === "meta") {
    return prov.includes("meta") || fam.includes("llama") || name.includes("llama");
  }
  if (p === "microsoft") {
    return prov.includes("microsoft") || fam.includes("phi") || name.includes("phi");
  }
  if (p === "google") {
    return prov.includes("google") || fam.includes("gemini") || fam.includes("gemma");
  }
  if (p === "hugging face" || p === "huggingface") {
    return prov.includes("hugging face") || m.id.startsWith("hf-");
  }
  if (p === "openai" || p === "openai / whisper" || p === "whisper") {
    return prov.includes("openai") || fam.includes("whisper") || name.includes("whisper");
  }
  if (p === "system / cloud" || p === "system" || p === "cloud") {
    return m.execution === "system" || m.execution === "cloud" || prov.includes("system") || prov.includes("companion");
  }
  return prov.includes(p) || dl.includes(`/${p}/`) || note.includes(p);
}

export function matchesSizeRange(m: Pick<ModelInfo, "sizeBytes" | "requiresDownload">, sizeRange: SizeRangeFilter | string): boolean {
  const sr = (sizeRange || "all").trim().toLowerCase();
  if (!sr || sr === "all") return true;
  if (sr === "none") return !m.requiresDownload || m.sizeBytes <= 0;
  if (!m.requiresDownload || m.sizeBytes <= 0) return false;
  if (sr === "lt500mb") return m.sizeBytes < 500 * MB_BYTES;
  if (sr === "500mb_2gb") return m.sizeBytes >= 500 * MB_BYTES && m.sizeBytes <= 2 * GB_BYTES;
  if (sr === "gt2gb") return m.sizeBytes > 2 * GB_BYTES;
  return true;
}

export function matchesSpec(m: ModelInfo, spec: SpecFilter | string): boolean {
  const sp = (spec || "all").trim().toLowerCase();
  if (!sp || sp === "all") return true;
  const text = `${m.id} ${m.name} ${m.family} ${m.compatibility.note}`.toLowerCase();

  if (sp === "fast") {
    if (m.execution === "system" || m.params === "Built-in" || m.params === "Cloud/LAN") return true;
    const billions = parseParamBillions(m.params);
    return billions !== null && billions < 1.5;
  }
  if (sp === "reasoning") {
    if (m.type === "stt") return false;
    if (["reasoning", "r1", "think", "distill", "phi", "gemini"].some((k) => text.includes(k))) {
      return true;
    }
    const billions = parseParamBillions(m.params);
    return billions !== null && billions >= 1.5;
  }
  if (sp === "multilingual") {
    const spoken = m.languages.filter((l) => l.toLowerCase() !== "code");
    return spoken.length > 1 || spoken.some((l) => l.includes("+") || l.toLowerCase().includes("multi"));
  }
  if (sp === "local") {
    return m.execution === "local" || m.execution === "system";
  }
  return true;
}

export function matchesQuery(m: ModelInfo, query?: string): boolean {
  const q = (query ?? "").trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    m.name,
    m.id,
    m.family,
    m.provider,
    m.quantization,
    m.format,
    m.languages.join(" "),
    m.compatibility.note,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

export function deriveCapabilities(m: ModelInfo): string[] {
  if (m.capabilities && m.capabilities.length > 0) return m.capabilities;
  const caps: string[] = [m.type === "stt" ? "Speech-to-Text" : "Text Generation"];
  if (matchesSpec(m, "reasoning")) caps.push("Reasoning");
  if (m.languages.some((l) => l.toLowerCase() === "code")) caps.push("Code");
  if (matchesSpec(m, "multilingual")) caps.push("Multilingual");
  caps.push(m.execution === "cloud" ? "Cloud API" : "Offline");
  return caps;
}

export function filterModels(models: ModelInfo[], filters: DiscoverFilters): ModelInfo[] {
  return models.filter((m) => {
    if (filters.type && filters.type !== "all" && m.type !== filters.type) return false;
    if (filters.provider && !matchesProvider(m, filters.provider)) return false;
    if (filters.sizeRange && !matchesSizeRange(m, filters.sizeRange)) return false;
    if (filters.quantization && !matchesQuantization(m.quantization, filters.quantization)) return false;
    if (filters.spec && !matchesSpec(m, filters.spec)) return false;
    if (filters.query && !matchesQuery(m, filters.query)) return false;
    return true;
  });
}

const MODELS_DIR = (FS.documentDirectory ?? "") + "models/";

const SELECTED_LLM_KEY = "ova_selected_llm_model";
const SELECTED_STT_KEY = "ova_selected_stt_model";
const LEGACY_SELECTED_KEY = "ova_selected_model_v2";
const DYNAMIC_MODELS_KEY = "ova_dynamic_models_v1";

export const FRONTIER_MODEL_CATALOGUE: ModelInfo[] = [
  // ======================== Frontier LLM Models ========================
  {
    id: "deepseek-r1-distill-qwen-1.5b",
    type: "llm",
    provider: "DeepSeek",
    family: "DeepSeek",
    name: "DeepSeek R1 Distill Qwen 1.5B",
    params: "1.5B",
    sizeBytes: 1117392896,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN", "ZH", "+20"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "Frontier reasoning model · Fits 3 GB RAM" },
    hue: "accent",
    downloadUrl: "https://huggingface.co/bartowski/DeepSeek-R1-Distill-Qwen-1.5B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf",
  },
  {
    id: "deepseek-r1-distill-qwen-7b",
    type: "llm",
    provider: "DeepSeek",
    family: "DeepSeek",
    name: "DeepSeek R1 Distill Qwen 7B",
    params: "7B",
    sizeBytes: 4683074240,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN", "ZH", "+20"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "unverified", note: "Deep reasoning powerhouse · Needs 6–8 GB RAM" },
    hue: "warning",
    downloadUrl: "https://huggingface.co/bartowski/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf",
  },
  {
    id: "smollm2-135m",
    type: "llm",
    provider: "Hugging Face",
    family: "SmolLM",
    name: "SmolLM2 135M Instruct",
    params: "135M",
    sizeBytes: 105487360,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "Smallest footprint · instant offline replies" },
    hue: "accent",
    downloadUrl: "https://huggingface.co/prithivMLmods/SmolLM2-135M-Instruct-GGUF/resolve/main/SmolLM2-135M-Instruct.Q4_K_M.gguf",
  },
  {
    id: "qwen2.5-0.5b",
    type: "llm",
    provider: "Alibaba",
    family: "Qwen",
    name: "Qwen 2.5 0.5B Instruct",
    params: "0.5B",
    sizeBytes: 491384832,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN", "ZH", "+27"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "High precision · fits 2 GB RAM" },
    hue: "success",
    downloadUrl: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf",
  },
  {
    id: "qwen2.5-1.5b",
    type: "llm",
    provider: "Alibaba",
    family: "Qwen",
    name: "Qwen 2.5 1.5B Instruct",
    params: "1.5B",
    sizeBytes: 1117392896,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN", "ZH", "+27"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "Balanced reasoning · fits 4 GB RAM" },
    hue: "success",
    downloadUrl: "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf",
  },
  {
    id: "qwen2.5-coder-1.5b",
    type: "llm",
    provider: "Alibaba",
    family: "Qwen",
    name: "Qwen 2.5 Coder 1.5B",
    params: "1.5B",
    sizeBytes: 1117392896,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN", "Code"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "Code, tool calling & structured action specialist" },
    hue: "brand",
    downloadUrl: "https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF/resolve/main/qwen2.5-coder-1.5b-instruct-q4_k_m.gguf",
  },
  {
    id: "llama3.2-1b",
    type: "llm",
    provider: "Meta",
    family: "Llama",
    name: "Llama 3.2 1B Instruct",
    params: "1B",
    sizeBytes: 807759872,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN", "DE", "FR", "HI", "+4"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "Meta's compact model · fast replies" },
    hue: "brand",
    downloadUrl: "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf",
  },
  {
    id: "llama3.2-3b",
    type: "llm",
    provider: "Meta",
    family: "Llama",
    name: "Llama 3.2 3B Instruct",
    params: "3B",
    sizeBytes: 2019448832,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN", "DE", "FR", "HI", "+4"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "unverified", note: "Needs ~4 GB free RAM · deep reasoning" },
    hue: "warning",
    downloadUrl: "https://huggingface.co/bartowski/Llama-3.2-3B-Instruct-GGUF/resolve/main/Llama-3.2-3B-Instruct-Q4_K_M.gguf",
  },
  {
    id: "phi3.5-mini",
    type: "llm",
    provider: "Microsoft",
    family: "Phi",
    name: "Phi-3.5 Mini Instruct",
    params: "3.8B",
    sizeBytes: 2393231360,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN", "+20"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "unverified", note: "High reasoning · needs 4–6 GB RAM" },
    hue: "warning",
    downloadUrl: "https://huggingface.co/bartowski/Phi-3.5-mini-instruct-GGUF/resolve/main/Phi-3.5-mini-instruct-Q4_K_M.gguf",
  },
  {
    id: "phi4-mini-3.8b",
    type: "llm",
    provider: "Microsoft",
    family: "Phi",
    name: "Phi-4 Mini 3.8B Instruct",
    params: "3.8B",
    sizeBytes: 2490000000,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN", "+20"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "unverified", note: "Microsoft's latest frontier small language model" },
    hue: "warning",
    downloadUrl: "https://huggingface.co/bartowski/microsoft_phi-4-mini-instruct-GGUF/resolve/main/microsoft_phi-4-mini-instruct-Q4_K_M.gguf",
  },
  {
    id: "tinyllama-1.1b",
    type: "llm",
    provider: "TheBloke",
    family: "TinyLlama",
    name: "TinyLlama 1.1B Chat",
    params: "1.1B",
    sizeBytes: 668782592,
    format: "GGUF",
    quantization: "Q4_K_M",
    languages: ["EN"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "Fast chat engine · fits 3 GB RAM" },
    hue: "brand",
    downloadUrl: "https://huggingface.co/TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF/resolve/main/tinyllama-1.1b-chat-v1.0.Q4_K_M.gguf",
  },
  {
    id: "llm-companion",
    type: "llm",
    provider: "Companion Server",
    family: "Remote LLM",
    name: "Companion Backend LLM",
    params: "Cloud/LAN",
    sizeBytes: 0,
    format: "FastAPI",
    quantization: "Server-side",
    languages: ["EN", "Multi"],
    execution: "cloud",
    requiresDownload: false,
    compatibility: { level: "likely", note: "Delegates reasoning to companion server · 0 MB local storage" },
    hue: "brand",
  },
  {
    id: "gemini-2.5-flash",
    type: "llm",
    provider: "Google Cloud",
    family: "Gemini",
    name: "Gemini 2.5 Flash",
    params: "Frontier Cloud",
    sizeBytes: 0,
    format: "Cloud API",
    quantization: "FP16",
    languages: ["EN", "Multi (+100)"],
    execution: "cloud",
    requiresDownload: false,
    compatibility: { level: "likely", note: "Google frontier multimodal model via companion API" },
    hue: "brand",
  },

  // ======================== Frontier STT Models ========================
  {
    id: "stt-system",
    type: "stt",
    provider: "System Native",
    family: "System STT",
    name: "System Speech Recognizer",
    params: "Built-in",
    sizeBytes: 0,
    format: "Native API",
    quantization: "Native",
    languages: ["EN", "Multi"],
    execution: "system",
    requiresDownload: false,
    compatibility: { level: "likely", note: "On-device system speech recognizer · No download required" },
    hue: "success",
  },
  {
    id: "stt-whisper-tiny",
    type: "stt",
    provider: "OpenAI / whisper.cpp",
    family: "Whisper",
    name: "Whisper Tiny (English)",
    params: "39M",
    sizeBytes: 77712441,
    format: "GGML",
    quantization: "Q16",
    languages: ["EN"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "Ultra-compact offline STT · 74 MB download" },
    hue: "accent",
    downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin",
  },
  {
    id: "stt-whisper-base",
    type: "stt",
    provider: "OpenAI / whisper.cpp",
    family: "Whisper",
    name: "Whisper Base (English)",
    params: "74M",
    sizeBytes: 147951465,
    format: "GGML",
    quantization: "Q16",
    languages: ["EN"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "Private, high accuracy offline STT · 141 MB download" },
    hue: "brand",
    downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin",
  },
  {
    id: "stt-whisper-small",
    type: "stt",
    provider: "OpenAI / whisper.cpp",
    family: "Whisper",
    name: "Whisper Small (Multilingual)",
    params: "244M",
    sizeBytes: 487951465,
    format: "GGML",
    quantization: "Q16",
    languages: ["EN", "Multi (+99)"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "High-accuracy multilingual STT · ~465 MB" },
    hue: "brand",
    downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
  },
  {
    id: "stt-whisper-medium",
    type: "stt",
    provider: "OpenAI / whisper.cpp",
    family: "Whisper",
    name: "Whisper Medium (English)",
    params: "769M",
    sizeBytes: 1530000000,
    format: "GGML",
    quantization: "Q16",
    languages: ["EN"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "High-accuracy English STT · ~1.5 GB" },
    hue: "brand",
    downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.en.bin",
  },
  {
    id: "stt-whisper-large-v3-turbo",
    type: "stt",
    provider: "OpenAI / whisper.cpp",
    family: "Whisper Frontier",
    name: "Whisper Large v3 Turbo",
    params: "809M",
    sizeBytes: 1620000000,
    format: "GGML",
    quantization: "Q16",
    languages: ["EN", "Multi (+100)"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "OpenAI's latest frontier Whisper model · 8x faster" },
    hue: "accent",
    downloadUrl: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
  },
  {
    id: "stt-distil-whisper-large-v3",
    type: "stt",
    provider: "Hugging Face",
    family: "Distil-Whisper",
    name: "Distil-Whisper Large v3",
    params: "756M",
    sizeBytes: 1510000000,
    format: "GGML",
    quantization: "Q16",
    languages: ["EN"],
    execution: "local",
    requiresDownload: true,
    compatibility: { level: "likely", note: "6x faster than Whisper-large in GGML format · ~1.5 GB" },
    hue: "success",
    downloadUrl: "https://huggingface.co/distil-whisper/distil-large-v3-ggml/resolve/main/ggml-distil-large-v3.bin",
  },
  {
    id: "stt-moonshine-base",
    type: "stt",
    provider: "Useful Sensors",
    family: "Moonshine",
    name: "Moonshine Base STT",
    params: "100M",
    sizeBytes: 0,
    format: "ONNX",
    quantization: "INT8",
    languages: ["EN"],
    execution: "cloud",
    requiresDownload: false,
    compatibility: {
      level: "unlikely",
      note: "Requires companion ONNX runtime · not supported natively by mobile whisper.rn",
    },
    hue: "brand",
  },
  {
    id: "stt-companion",
    type: "stt",
    provider: "Companion Server",
    family: "Remote STT",
    name: "Companion Faster-Whisper",
    params: "Cloud/LAN",
    sizeBytes: 0,
    format: "FastAPI Whisper",
    quantization: "INT8/FP16",
    languages: ["EN", "Multi"],
    execution: "cloud",
    requiresDownload: false,
    compatibility: { level: "likely", note: "Server-side faster-whisper transcription · No local storage used" },
    hue: "brand",
  },
];

async function ensureDir(): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const dir = MODELS_DIR.endsWith("/") ? MODELS_DIR.slice(0, -1) : MODELS_DIR;
    const info = await FS.getInfoAsync(dir);
    if (!info.exists) await FS.makeDirectoryAsync(MODELS_DIR, { intermediates: true });
  } catch {
    /* ignore */
  }
}

class HybridModelService implements ModelService {
  readonly isSimulated = false;
  private dynamicModels: ModelInfo[] = [];
  private stateCache: { value: ModelRegistryState; expiresAt: number } | null = null;
  private inFlightState: Promise<ModelRegistryState> | null = null;

  private dynamicHydrated = false;

  private invalidateStateCache(): void {
    this.stateCache = null;
  }

  private mergeDynamicModels(incoming: ModelInfo[]): void {
    for (const item of incoming) {
      if (!item?.id) continue;
      if (FRONTIER_MODEL_CATALOGUE.some((m) => m.id === item.id)) continue;
      const idx = this.dynamicModels.findIndex((m) => m.id === item.id);
      if (idx >= 0) {
        this.dynamicModels[idx] = item;
      } else {
        this.dynamicModels.push(item);
      }
    }
  }

  private async ensureDynamicHydrated(): Promise<void> {
    if (this.dynamicHydrated) return;
    this.dynamicHydrated = true;
    try {
      const saved = await storage.getItem<ModelInfo[]>(DYNAMIC_MODELS_KEY, []);
      if (Array.isArray(saved) && saved.length > 0) {
        this.mergeDynamicModels(saved);
      }
    } catch {
      /* ignore */
    }
  }

  private async persistDynamicModels(): Promise<void> {
    try {
      await storage.setItem(DYNAMIC_MODELS_KEY, this.dynamicModels.slice(-50));
    } catch {
      /* ignore */
    }
  }

  catalogue(type?: ModelType): ModelInfo[] {
    const combined = [...FRONTIER_MODEL_CATALOGUE];
    for (const d of this.dynamicModels) {
      if (!combined.some((m) => m.id === d.id)) {
        combined.push(d);
      }
    }
    if (!type) return combined;
    return combined.filter((m) => m.type === type);
  }

  findModel(id: string): ModelInfo | null {
    return this.catalogue().find((m) => m.id === id) ?? null;
  }

  pathFor(id: string): string {
    const m = this.findModel(id);
    if (m?.type === "stt") {
      return `${MODELS_DIR}${id}.bin`;
    }
    return `${MODELS_DIR}${id}.gguf`;
  }

  async syncFromBackend(): Promise<ModelInfo[]> {
    this.invalidateStateCache();
    await this.ensureDynamicHydrated();
    if (!isBackendConfigured()) return this.catalogue();
    try {
      const res = await apiRequest<ModelInfo[]>("api/models/catalogue");
      if (res.data && Array.isArray(res.data)) {
        this.mergeDynamicModels(res.data);
        await this.persistDynamicModels();
        return this.catalogue();
      }
    } catch {
      /* ignore */
    }
    return this.catalogue();
  }

  private getSiblingSize(sibling: any): number {
    const direct = Number(sibling?.size ?? 0);
    if (Number.isFinite(direct) && direct > 0) return direct;
    const lfs = Number(sibling?.lfs?.size ?? 0);
    if (Number.isFinite(lfs) && lfs > 0) return lfs;
    return 0;
  }

  private selectWeightSibling(
    siblings: any[],
    mType: ModelType,
    quantization = "all",
    sizeRange: SizeRangeFilter | string = "all"
  ): any | null {
    const defaultQuant = mType === "stt" ? "Q16" : "Dynamic";
    let candidates =
      mType === "llm"
        ? siblings.filter((s) => String(s?.rfilename || "").toLowerCase().endsWith(".gguf"))
        : siblings.filter((s) => {
            const name = String(s?.rfilename || "").toLowerCase();
            return name.endsWith(".bin") && !name.endsWith(".mlmodelc.zip");
          });

    if (candidates.length === 0) return null;

    if (quantization && quantization.toLowerCase() !== "all") {
      candidates = candidates.filter((s) =>
        matchesQuantization(extractQuantizationFromFilename(String(s?.rfilename || ""), defaultQuant), quantization)
      );
      if (candidates.length === 0) return null;
    }

    if (sizeRange && sizeRange !== "all" && sizeRange !== "none") {
      const sized = candidates.filter((s) => this.getSiblingSize(s) > 0);
      if (sized.length > 0) {
        const matchingSize = sized.filter((s) =>
          matchesSizeRange({ sizeBytes: this.getSiblingSize(s), requiresDownload: true }, sizeRange)
        );
        if (matchingSize.length === 0) return null;
        candidates = matchingSize;
      }
    }

    const prefOrder = ["q4_k_m", "q4_0", "q4_1", "q5_k_m", "q5_0", "q8_0", "f16", "fp16"];
    for (const pref of prefOrder) {
      const match = candidates.find((s) => String(s?.rfilename || "").toLowerCase().includes(pref));
      if (match) return match;
    }
    return candidates[0];
  }

  async discoverFromProvider(queryOrFilters: string | DiscoverFilters, type?: ModelType): Promise<ModelInfo[]> {
    const filters: DiscoverFilters =
      typeof queryOrFilters === "string"
        ? { query: queryOrFilters, type: type ?? "all" }
        : { ...queryOrFilters, type: queryOrFilters.type ?? type ?? "all" };

    if (filters.sizeRange === "none") {
      return [];
    }

    const queryText = (filters.query ?? "").trim();
    const targetType = filters.type ?? "all";
    const limit = Math.min(Math.max(filters.limit ?? 25, 1), 40);

    if (isBackendConfigured()) {
      try {
        const params = new URLSearchParams({
          query: queryText || (targetType === "stt" ? "whisper" : "gguf"),
          type: targetType,
          limit: String(limit),
          provider: filters.provider || "all",
          sizeRange: filters.sizeRange || "all",
          quantization: filters.quantization || "all",
          spec: filters.spec || "all",
        });
        const res = await apiRequest<ModelInfo[]>(`api/models/discover?${params.toString()}`);
        if (!res.error && res.data && Array.isArray(res.data)) {
          if (res.data.length > 0) {
            for (const item of res.data) {
              if (!this.dynamicModels.some((m) => m.id === item.id)) {
                this.dynamicModels.push(item);
              }
            }
            this.invalidateStateCache();
            return res.data;
          }
        }
      } catch {
        /* fall back to direct HF API */
      }
    }

    // Client-side Hugging Face API discovery
    const provNorm = (filters.provider || "all").trim().toLowerCase();
    const aliasKw = PROVIDER_QUERY_ALIASES[provNorm];
    let effectiveQuery = queryText;
    if (aliasKw && !effectiveQuery.toLowerCase().includes(aliasKw)) {
      effectiveQuery = effectiveQuery && effectiveQuery !== "gguf" ? `${effectiveQuery} ${aliasKw}` : aliasKw;
    }
    if (!effectiveQuery) {
      effectiveQuery = targetType === "stt" ? "whisper" : "gguf";
    }

    const hfParams = new URLSearchParams({
      search: effectiveQuery,
      sort: "downloads",
      direction: "-1",
      limit: String(limit),
      blobs: "true",
      full: "true",
    });
    hfParams.append("expand[]", "siblings");
    hfParams.append("expand[]", "tags");
    if (targetType === "stt") {
      hfParams.set("pipeline_tag", "automatic-speech-recognition");
    } else if (targetType === "llm") {
      hfParams.set("pipeline_tag", "text-generation");
      hfParams.set("filter", "gguf");
    }
    if (provNorm && !PRESET_PROVIDER_KEYS.has(provNorm) && filters.provider) {
      hfParams.set("author", filters.provider.trim());
    }

    const hfRes = await fetch(`https://huggingface.co/api/models?${hfParams.toString()}`);
    if (!hfRes.ok) {
      throw new Error(`Hugging Face API error (HTTP ${hfRes.status})`);
    }
    const items = await hfRes.json();
    if (!Array.isArray(items)) return [];

    const candidates: { it: any; mType: ModelType; siblings: any[] }[] = [];
    for (const it of items) {
      const mid = it?.id || "";
      if (!mid) continue;
      const lowId = mid.toLowerCase();
      const pipelineTag = it?.pipeline_tag || "";
      const isStt =
        targetType === "stt" ||
        pipelineTag === "automatic-speech-recognition" ||
        lowId.includes("whisper") ||
        lowId.includes("speech");
      const mType: ModelType = isStt ? "stt" : "llm";
      if ((targetType === "llm" || targetType === "stt") && mType !== targetType) continue;

      const siblings: any[] = Array.isArray(it.siblings) ? it.siblings : [];
      if (!this.selectWeightSibling(siblings, mType, filters.quantization || "all", "all")) {
        continue;
      }
      candidates.push({ it, mType, siblings });
    }

    const enriched = await Promise.all(
      candidates.slice(0, 15).map(async ({ it, mType, siblings }) => {
        const hasSizes = siblings.some((s) => this.getSiblingSize(s) > 0);
        if (hasSizes) return { it, mType, siblings, cardData: it.cardData ?? null };
        try {
          const detailRes = await fetch(`https://huggingface.co/api/models/${it.id}?blobs=true`);
          if (detailRes.ok) {
            const detail = await detailRes.json();
            return {
              it: { ...it, tags: detail.tags || it.tags || [] },
              mType,
              siblings: Array.isArray(detail.siblings) ? detail.siblings : siblings,
              cardData: detail.cardData ?? null,
            };
          }
        } catch {
          /* keep partial metadata */
        }
        return { it, mType, siblings, cardData: null };
      })
    );

    const discovered: ModelInfo[] = [];
    for (const { it, mType, siblings, cardData } of enriched) {
      const chosen = this.selectWeightSibling(
        siblings,
        mType,
        filters.quantization || "all",
        filters.sizeRange || "all"
      );
      if (!chosen) continue;

      const mid: string = it.id;
      const repoName = mid.split("/").pop() || mid;
      const author = it.author || mid.split("/")[0] || "Hugging Face";
      const targetFile = String(chosen.rfilename || "");
      if (!targetFile) continue;

      const defaultQuant = mType === "stt" ? "Q16" : "Dynamic";
      const quant = extractQuantizationFromFilename(targetFile, defaultQuant);
      const sizeBytes = this.getSiblingSize(chosen);
      const tags: string[] = Array.isArray(it.tags) ? it.tags : [];
      const rawCardLangs = cardData?.language;
      const cardLangs = Array.isArray(rawCardLangs)
        ? rawCardLangs
        : typeof rawCardLangs === "string"
        ? [rawCardLangs]
        : [];
      const languages = extractLanguagesFromTags(tags, cardLangs, repoName);
      const params = parseParamsFromMeta(repoName, tags);
      const cleanId = `hf-${repoName.toLowerCase()}-${quant.toLowerCase()}`
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-|-$/g, "");

      const entry: ModelInfo = {
        id: cleanId,
        type: mType,
        provider: author,
        family: repoName.split("-")[0].toUpperCase(),
        name: repoName.replace(/-/g, " ") + (quant !== "Dynamic" ? ` (${quant})` : ""),
        params,
        sizeBytes,
        format: mType === "llm" ? "GGUF" : "GGML",
        quantization: quant,
        languages,
        execution: "local",
        requiresDownload: true,
        compatibility: { level: "likely", note: `Hugging Face repository: ${mid}` },
        hue: "accent",
        downloadUrl: `https://huggingface.co/${mid}/resolve/main/${targetFile}`,
      };
      entry.capabilities = deriveCapabilities(entry);

      const filtered = filterModels([entry], { ...filters, query: undefined });
      if (filtered.length === 0) continue;

      discovered.push(entry);
      if (!this.dynamicModels.some((m) => m.id === entry.id)) {
        this.dynamicModels.push(entry);
      }
    }

    if (discovered.length > 0) {
      await this.persistDynamicModels();
      this.invalidateStateCache();
    }
    return discovered;
  }

  private async isModelInstalledOnDisk(m: ModelInfo): Promise<boolean> {
    if (!m.requiresDownload) return true;
    if (Platform.OS === "web") return false;
    try {
      const info = await FS.getInfoAsync(this.pathFor(m.id));
      return Boolean(info.exists && (info.size ?? 0) > 1024 * 1024);
    } catch {
      return false;
    }
  }

  async loadState(): Promise<ModelRegistryState> {
    const now = Date.now();
    if (this.stateCache && now < this.stateCache.expiresAt) {
      return this.stateCache.value;
    }
    if (this.inFlightState) {
      return this.inFlightState;
    }

    this.inFlightState = (async () => {
      await this.ensureDynamicHydrated();
      // Try syncing catalogue and installed state from backend
      let backendInstalled: string[] = [];
      let backendSelected: string | null = null;
      if (isBackendConfigured()) {
        try {
          const [stateRes, catRes] = await Promise.all([
            apiRequest<{ installed: string[]; selected: string | null }>("api/models/state"),
            apiRequest<ModelInfo[]>("api/models/catalogue"),
          ]);
          if (stateRes.data) {
            backendInstalled = stateRes.data.installed || [];
            backendSelected = stateRes.data.selected || null;
          }
          if (catRes.data && Array.isArray(catRes.data)) {
            this.mergeDynamicModels(catRes.data);
            await this.persistDynamicModels();
          }
        } catch {
          /* ignore */
        }
      }

      // On native platforms (Android/iOS), a local model is installed IF AND ONLY IF its weights exist on disk.
      // Built-in system or cloud models do not require download.
      // On Web, model execution delegates to companion backend, so backendInstalled applies.
      const catalogueModels = this.catalogue();
      const installedChecks = await Promise.all(
        catalogueModels.map(async (m) => {
          if (!m.requiresDownload) return m.id;
          if (Platform.OS === "web") {
            return backendInstalled.includes(m.id) ? m.id : null;
          }
          return (await this.isModelInstalledOnDisk(m)) ? m.id : null;
        })
      );
      const installed = installedChecks.filter((id): id is string => id !== null);

      // Load persisted selections
      let selectedLlm = await storage.getItem<string | null>(SELECTED_LLM_KEY, null);
      if (!selectedLlm) {
        selectedLlm = backendSelected || (await storage.getItem<string | null>(LEGACY_SELECTED_KEY, null));
      }

      const installedLlms = installed.filter((id) => this.findModel(id)?.type === "llm");
      if (!selectedLlm || (!installed.includes(selectedLlm) && selectedLlm !== "llm-companion")) {
        selectedLlm = installedLlms[0] ?? null;
      }

      let selectedStt = await storage.getItem<string | null>(SELECTED_STT_KEY, null);
      if (!selectedStt || (!installed.includes(selectedStt) && selectedStt !== "stt-system" && selectedStt !== "stt-companion")) {
        selectedStt = "stt-system";
      }

      const result: ModelRegistryState = {
        installed,
        selectedLlm,
        selectedStt,
      };
      this.stateCache = { value: result, expiresAt: Date.now() + STATE_CACHE_TTL_MS };
      return result;
    })();

    try {
      return await this.inFlightState;
    } finally {
      this.inFlightState = null;
    }
  }

  async saveState(s: Partial<ModelRegistryState>): Promise<void> {
    this.invalidateStateCache();
    if (s.selectedLlm !== undefined) {
      await storage.setItem(SELECTED_LLM_KEY, s.selectedLlm);
      await storage.setItem(LEGACY_SELECTED_KEY, s.selectedLlm);
      if (s.selectedLlm && isBackendConfigured()) {
        try {
          await apiRequest(`api/models/select/${s.selectedLlm}`, { method: "POST" });
        } catch {
          /* ignore */
        }
      }
    }
    if (s.selectedStt !== undefined) {
      await storage.setItem(SELECTED_STT_KEY, s.selectedStt);
      if (s.selectedStt && isBackendConfigured() && s.selectedStt.startsWith("stt-whisper")) {
        try {
          await apiRequest(`api/voice/select/${s.selectedStt.replace("stt-whisper-", "")}`, { method: "POST" });
        } catch {
          /* ignore */
        }
      }
    }
  }

  async download(id: string, onProgress: (p: number) => void): Promise<void> {
    this.invalidateStateCache();
    const model = this.findModel(id);
    if (!model) throw new Error("Unknown model ID");
    if (!model.requiresDownload) {
      onProgress(1.0);
      return;
    }

    onProgress(0.02);

    // On Web, native offline models cannot run in-browser; delegate download to companion backend
    if (Platform.OS === "web") {
      if (!isBackendConfigured()) {
        throw new Error("Local model downloads on Web require the Companion Backend to be running.");
      }
      try {
        const startRes = await apiRequest<{ status: string; message?: string }>(`api/models/download/${id}`, {
          method: "POST",
        });
        if (startRes.error) {
          throw new Error(startRes.error);
        }

        const maxPollAttempts = 1200;
        for (let i = 0; i < maxPollAttempts; i++) {
          await new Promise((r) => setTimeout(r, 800));
          const progRes = await apiRequest<{ progress: number; status: string; error?: string }>(
            `api/models/progress/${id}`
          );
          if (progRes.data) {
            onProgress(progRes.data.progress);
            if (
              progRes.data.status === "completed" ||
              progRes.data.status === "installed" ||
              progRes.data.progress >= 1.0
            ) {
              onProgress(1.0);
              this.invalidateStateCache();
              return;
            }
            if (progRes.data.status === "error") {
              this.invalidateStateCache();
              throw new Error(progRes.data.error || "Download failed on backend");
            }
          }
        }
        onProgress(1.0);
        this.invalidateStateCache();
        return;
      } catch (err: any) {
        throw err;
      }
    }

    // On Native mobile (Android / iOS): Model weights MUST be downloaded into local device storage
    await ensureDir();
    const dest = this.pathFor(id);
    onProgress(0.02);

    // High-speed transfer: Check if companion backend is running and already has the model file
    let downloadSourceUrl = model.downloadUrl;
    if (isBackendConfigured()) {
      try {
        const backendBase = getBackendUrl();
        if (backendBase) {
          const checkRes = await fetch(`${backendBase}/api/models/file/${id}`, { method: "HEAD" });
          if (checkRes.ok) {
            downloadSourceUrl = `${backendBase}/api/models/file/${id}`;
          }
        }
      } catch {
        /* fallback to model.downloadUrl */
      }
    }

    if (!downloadSourceUrl) {
      throw new Error("No download URL available for this model");
    }

    const resumable = FS.createDownloadResumable(downloadSourceUrl, dest, {}, (p: any) => {
      if (p.totalBytesExpectedToWrite > 0) {
        onProgress(Math.min(0.99, Math.max(0.02, p.totalBytesWritten / p.totalBytesExpectedToWrite)));
      }
    });

    try {
      const result = await resumable.downloadAsync();
      if (!result) throw new Error("Download did not complete");

      // Verify file is genuinely on disk and has non-trivial size
      const info = await FS.getInfoAsync(dest);
      if (!info.exists || (info.size ?? 0) < 1024 * 1024) {
        throw new Error("Downloaded model file is incomplete or corrupted");
      }
      onProgress(1.0);
      this.invalidateStateCache();
    } catch (e) {
      this.invalidateStateCache();
      await FS.deleteAsync(dest, { idempotent: true }).catch(() => {});
      throw e;
    }
  }

  async delete(id: string): Promise<void> {
    this.invalidateStateCache();
    const model = this.findModel(id);
    if (!model || !model.requiresDownload) return;

    if (isBackendConfigured()) {
      try {
        await apiRequest(`api/models/${id}`, { method: "DELETE" });
      } catch {
        /* ignore */
      }
    }

    if (Platform.OS !== "web") {
      await FS.deleteAsync(this.pathFor(id), { idempotent: true }).catch(() => {});
    }
  }

  availableBytes(): number | null {
    try {
      const b = Paths.availableDiskSpace;
      return typeof b === "number" && b > 0 ? b : null;
    } catch {
      return null;
    }
  }
}

export const modelService: ModelService = new HybridModelService();

export const speechModel = {
  get path() {
    return modelService.pathFor("stt-whisper-base");
  },
  sizeBytes: 147951465,
  nativeAvailable(): boolean {
    return nativeInference.whisperAvailable;
  },
  async isInstalled(): Promise<boolean> {
    const state = await modelService.loadState();
    return state.installed.includes("stt-whisper-base");
  },
  async download(onProgress: (p: number) => void): Promise<void> {
    return modelService.download("stt-whisper-base", onProgress);
  },
  async remove(): Promise<void> {
    return modelService.delete("stt-whisper-base");
  },
};
