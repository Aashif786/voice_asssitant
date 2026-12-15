import os
import sys
from pathlib import Path
import pytest
from fastapi.testclient import TestClient

# Add project root to sys.path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from backend.app.main import app

client = TestClient(app)

def test_health_check():
    response = client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "online"
    assert data["service"] == "Offline Voice AI Assistant"

def test_chat_greeting():
    response = client.post("/api/chat/generate", json={
        "text": "Hello there!",
        "history": []
    })
    assert response.status_code == 200
    data = response.json()
    assert "Hello" in data["text"]
    assert data["tool"] is None

def test_chat_time_tool():
    response = client.post("/api/chat/generate", json={
        "text": "What time is it right now?",
        "history": []
    })
    assert response.status_code == 200
    data = response.json()
    assert data["tool"] is not None
    assert data["tool"]["tool"] == "get_time"
    assert data["tool"]["status"] == "completed"
    assert "It is currently" in data["text"]

def test_chat_reminder_confirmation():
    response = client.post("/api/chat/generate", json={
        "text": "Remind me to call the dentist tomorrow at 10am",
        "history": []
    })
    assert response.status_code == 200
    data = response.json()
    assert data["tool"] is not None
    assert data["tool"]["tool"] == "create_reminder"
    assert data["tool"]["status"] == "pending_confirmation"
    assert "dentist" in data["tool"]["params"]["task"].lower()

def test_chat_tool_confirmation_approval():
    tool_payload = {
        "tool": "create_reminder",
        "status": "pending_confirmation",
        "params": {"task": "Buy groceries", "time": "6:00 PM"},
        "summary": "Buy groceries · 6:00 PM"
    }
    response = client.post("/api/chat/resolve-tool", json={
        "tool": tool_payload,
        "approved": True
    })
    assert response.status_code == 200
    data = response.json()
    assert data["tool"]["status"] == "completed"
    assert "Reminder set" in data["text"]

def test_chat_tool_confirmation_cancellation():
    tool_payload = {
        "tool": "create_reminder",
        "status": "pending_confirmation",
        "params": {"task": "Buy groceries", "time": "6:00 PM"},
        "summary": "Buy groceries · 6:00 PM"
    }
    response = client.post("/api/chat/resolve-tool", json={
        "tool": tool_payload,
        "approved": False
    })
    assert response.status_code == 200
    data = response.json()
    assert data["tool"]["status"] == "cancelled"
    assert "cancelled" in data["text"].lower()

def test_calendar_tool():
    response = client.post("/api/tools/execute", json={
        "tool": "read_calendar",
        "params": {"range": "today"}
    })
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "completed"
    assert "agenda" in data["message"].lower()

def test_search_files_tool():
    response = client.post("/api/tools/execute", json={
        "tool": "search_files",
        "params": {"query": "config"}
    })
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "completed"

def test_native_device_tools():
    # 1. Open app tool
    app_res = client.post("/api/tools/execute", json={
        "tool": "open_app",
        "params": {"app_name": "WhatsApp"}
    })
    assert app_res.status_code == 200
    assert app_res.json()["status"] == "completed"

    # 2. Call contact tool
    call_res = client.post("/api/tools/execute", json={
        "tool": "call_contact",
        "params": {"contact_name": "Zoro", "mode": "dialer"}
    })
    assert call_res.status_code == 200
    assert call_res.json()["status"] == "completed"

    # 3. Device control (flashlight)
    dev_res = client.post("/api/tools/execute", json={
        "tool": "device_control",
        "params": {"setting": "flashlight", "value": "on"}
    })
    assert dev_res.status_code == 200
    assert dev_res.json()["status"] == "completed"

    # 4. Daily Briefing
    brief_res = client.post("/api/tools/execute", json={
        "tool": "daily_briefing",
        "params": {}
    })
    assert brief_res.status_code == 200
    assert brief_res.json()["status"] == "completed"

    # 5. Personal Memory
    mem_res = client.post("/api/tools/execute", json={
        "tool": "manage_memory",
        "params": {"action": "add", "fact": "coffee preference is oat latte"}
    })
    assert mem_res.status_code == 200
    assert mem_res.json()["status"] == "completed"

    # 6. Read notifications
    notif_res = client.post("/api/tools/execute", json={
        "tool": "read_notifications",
        "params": {"limit": 5}
    })
    assert notif_res.status_code == 200
    assert notif_res.json()["status"] == "completed"

def test_models_lifecycle(monkeypatch):
    from backend.app.config import MODELS_DIR
    from backend.app.services.model_service import model_manager
    from backend.app.services.database import register_model_record

    # 1. Catalogue
    cat_res = client.get("/api/models/catalogue")
    assert cat_res.status_code == 200
    models = cat_res.json()
    assert len(models) >= 5

    # Mock download_model so test runs instantly without downloading 800 MB
    async def mock_download(mid: str):
        register_model_record(mid, "Gemma 3 1B IT", str(MODELS_DIR / f"{mid}.gguf"), 800000000)
        return True

    monkeypatch.setattr(model_manager, "download_model", mock_download)

    # 2. Download a model (background scheduling returns HTTP 202)
    target_id = "gemma3-1b"
    dl_res = client.post(f"/api/models/download/{target_id}")
    assert dl_res.status_code == 202
    assert dl_res.json()["status"] == "accepted"

    # Deduplication check
    dl_dup = client.post(f"/api/models/download/{target_id}")
    assert dl_dup.status_code == 202

    # 2b. Progress check
    prog_res = client.get(f"/api/models/progress/{target_id}")
    assert prog_res.status_code == 200
    assert prog_res.json()["status"] in ["completed", "downloading", "installed", "idle"]

    # Manually ensure record for state check
    register_model_record(target_id, "Gemma 3 1B IT", str(MODELS_DIR / f"{target_id}.gguf"), 800000000)

    # 3. State check
    state_res = client.get("/api/models/state")
    assert state_res.status_code == 200
    assert target_id in state_res.json()["installed"]

    # 4. Select model
    sel_res = client.post(f"/api/models/select/{target_id}")
    assert sel_res.status_code == 200
    assert sel_res.json()["selected"] == target_id

    # 5. Storage check
    st_res = client.get("/api/models/storage")
    assert st_res.status_code == 200
    assert st_res.json()["availableBytes"] > 0

    # 6. Delete model
    del_res = client.delete(f"/api/models/{target_id}")
    assert del_res.status_code == 200

def test_system_diagnostics():
    response = client.get("/api/diagnostics/system")
    assert response.status_code == 200
    data = response.json()
    assert data["cpuCount"] >= 1
    assert data["memoryTotalGB"] > 0
    assert data["storageFreeGB"] > 0


def test_catalogue_multi_faceted_filters():
    # Fast (<1.5B) must include 0.5B and 1.1B, and exclude 1.5B / 3B / 7B
    fast_res = client.get("/api/models/catalogue", params={"type": "llm", "spec": "fast"})
    assert fast_res.status_code == 200
    fast_ids = {m["id"] for m in fast_res.json()}
    assert "qwen2.5-0.5b" in fast_ids
    assert "tinyllama-1.1b" in fast_ids
    assert "smollm2-135m" in fast_ids
    assert "qwen2.5-1.5b" not in fast_ids
    assert "deepseek-r1-distill-qwen-7b" not in fast_ids

    # Size range < 500 MB
    lt500_res = client.get("/api/models/catalogue", params={"sizeRange": "lt500mb"})
    assert lt500_res.status_code == 200
    lt500 = lt500_res.json()
    assert len(lt500) > 0
    assert all(m["requiresDownload"] and 0 < m["sizeBytes"] < 500 * 1024 * 1024 for m in lt500)

    # Size range none (Built-in / Cloud)
    none_res = client.get("/api/models/catalogue", params={"sizeRange": "none"})
    assert none_res.status_code == 200
    none_ids = {m["id"] for m in none_res.json()}
    assert "stt-system" in none_ids
    assert "llm-companion" in none_ids
    assert "qwen2.5-0.5b" not in none_ids

    # Provider filter: Alibaba (Qwen)
    qwen_res = client.get("/api/models/catalogue", params={"provider": "Alibaba (Qwen)"})
    assert qwen_res.status_code == 200
    assert len(qwen_res.json()) >= 3
    assert all("qwen" in m["name"].lower() or "alibaba" in m["provider"].lower() for m in qwen_res.json())

    # Multilingual excludes EN+Code only
    multi_res = client.get("/api/models/catalogue", params={"type": "llm", "spec": "multilingual"})
    assert multi_res.status_code == 200
    multi_ids = {m["id"] for m in multi_res.json()}
    assert "qwen2.5-0.5b" in multi_ids
    assert "qwen2.5-coder-1.5b" not in multi_ids

    # Quantization filter
    q4_res = client.get("/api/models/catalogue", params={"type": "llm", "quantization": "Q4"})
    assert q4_res.status_code == 200
    assert all("Q4" in m["quantization"].upper() for m in q4_res.json())


def test_discover_hf_real_metadata_and_filtering(monkeypatch):
    import httpx
    from backend.app.services.model_service import model_manager

    mock_list_items = [
        {
            "id": "Qwen/Qwen2.5-0.5B-Instruct-GGUF",
            "author": "Qwen",
            "pipeline_tag": "text-generation",
            "tags": ["gguf", "en", "zh", "text-generation"],
            "siblings": [
                {"rfilename": "README.md"},
                {"rfilename": "qwen2.5-0.5b-instruct-q4_k_m.gguf"},
                {"rfilename": "qwen2.5-0.5b-instruct-q8_0.gguf"},
            ],
        },
        {
            "id": "example/No-GGUF-Repo",
            "author": "example",
            "pipeline_tag": "text-generation",
            "tags": ["safetensors", "en"],
            "siblings": [
                {"rfilename": "model.safetensors", "size": 999999999},
            ],
        },
    ]

    mock_detail = {
        "id": "Qwen/Qwen2.5-0.5B-Instruct-GGUF",
        "tags": ["gguf", "en", "zh"],
        "cardData": {"language": ["en", "zh"]},
        "siblings": [
            {"rfilename": "qwen2.5-0.5b-instruct-q4_k_m.gguf", "size": 491384832, "lfs": {"size": 491384832}},
            {"rfilename": "qwen2.5-0.5b-instruct-q8_0.gguf", "size": 675710464, "lfs": {"size": 675710464}},
        ],
    }

    class MockResponse:
        def __init__(self, status_code, payload):
            self.status_code = status_code
            self._payload = payload

        def json(self):
            return self._payload

    class MockAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url, params=None):
            if url == "https://huggingface.co/api/models":
                return MockResponse(200, mock_list_items)
            if url == "https://huggingface.co/api/models/Qwen/Qwen2.5-0.5B-Instruct-GGUF":
                return MockResponse(200, mock_detail)
            return MockResponse(404, {})

    monkeypatch.setattr(httpx, "AsyncClient", MockAsyncClient)

    res = client.get(
        "/api/models/discover",
        params={"query": "qwen", "type": "llm", "quantization": "Q8", "sizeRange": "500mb_2gb"},
    )
    assert res.status_code == 200
    items = res.json()
    # Skips No-GGUF-Repo, picks Q8_0 sibling (~644 MB) instead of Q4_K_M (<500 MB)
    assert len(items) == 1
    item = items[0]
    assert item["sizeBytes"] == 675710464
    assert item["params"] == "0.5B"
    assert item["quantization"] == "Q8_0"
    assert item["languages"] == ["EN", "ZH"]
    assert item["downloadUrl"].endswith("qwen2.5-0.5b-instruct-q8_0.gguf")

    # Clean up injected custom model
    model_manager.custom_models.pop(item["id"].lower(), None)
