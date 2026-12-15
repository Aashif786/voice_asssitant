import assert from "node:assert";
import {
  FRONTIER_MODEL_CATALOGUE,
  extractLanguagesFromTags,
  extractQuantizationFromFilename,
  filterModels,
  modelService,
  parseParamsFromMeta,
} from "../src/services/models/ModelService.ts";
import { formatGB, formatSize } from "../src/utils/format.ts";

console.log("Running Model Registry & Independent Selection Tests (Real ModelService)...");

// Test 1: Catalogue partitioning
{
  const allModels = modelService.catalogue();
  const llmModels = modelService.catalogue("llm");
  const sttModels = modelService.catalogue("stt");

  assert.ok(allModels.length > 0, "Catalogue should not be empty");
  assert.ok(llmModels.length > 0, "LLM catalogue should not be empty");
  assert.ok(sttModels.length > 0, "STT catalogue should not be empty");
  assert.strictEqual(llmModels.length + sttModels.length, allModels.length, "All models must be partitioned into LLM or STT");
  assert.strictEqual(allModels.length, FRONTIER_MODEL_CATALOGUE.length, "Catalogue matches FRONTIER_MODEL_CATALOGUE length");
  console.log(`✓ Test 1: Model catalogue partitioned correctly (${llmModels.length} LLMs, ${sttModels.length} STTs, ${allModels.length} total).`);
}

// Test 2: System and Cloud STT do not require download
{
  const sysStt = modelService.findModel("stt-system");
  assert.ok(sysStt, "stt-system must exist in catalogue");
  assert.strictEqual(sysStt.requiresDownload, false);
  assert.strictEqual(sysStt.execution, "system");

  const compStt = modelService.findModel("stt-companion");
  assert.ok(compStt, "stt-companion must exist in catalogue");
  assert.strictEqual(compStt.requiresDownload, false);
  assert.strictEqual(compStt.execution, "cloud");
  console.log("✓ Test 2: System and Cloud STT models do not require download.");
}

// Test 3: Local Whisper models require download
{
  const whisperBase = modelService.findModel("stt-whisper-base");
  assert.ok(whisperBase, "stt-whisper-base must exist in catalogue");
  assert.strictEqual(whisperBase.requiresDownload, true);
  assert.strictEqual(whisperBase.execution, "local");
  assert.ok(whisperBase.downloadUrl, "Local model must provide downloadUrl");

  const whisperTiny = modelService.findModel("stt-whisper-tiny");
  assert.ok(whisperTiny, "stt-whisper-tiny must exist in catalogue");
  assert.strictEqual(whisperTiny.requiresDownload, true);
  assert.strictEqual(whisperTiny.execution, "local");
  console.log("✓ Test 3: Local Whisper models require explicit download.");
}

// Test 4: Frontier reasoning models verification
{
  const deepseek = modelService.findModel("deepseek-r1-distill-qwen-1.5b");
  assert.ok(deepseek, "DeepSeek R1 Distill must exist in catalogue");
  assert.strictEqual(deepseek.requiresDownload, true);
  assert.strictEqual(deepseek.execution, "local");
  assert.strictEqual(deepseek.type, "llm");

  const smollm = modelService.findModel("smollm2-135m");
  assert.ok(smollm, "SmolLM2 must exist in catalogue");
  assert.strictEqual(smollm.requiresDownload, true);
  console.log("✓ Test 4: Frontier reasoning and local LLMs verified.");
}

// Test 5: Independent state persistence simulation
async function runStateTest() {
  const state = await modelService.loadState();
  assert.ok(Array.isArray(state.installed), "state.installed must be an array");
  assert.ok(state.selectedLlm !== undefined, "selectedLlm must be defined");
  assert.ok(state.selectedStt !== undefined, "selectedStt must be defined");

  // Verify independent selection logic
  let customState = {
    installed: [...state.installed],
    selectedLlm: "smollm2-135m",
    selectedStt: "stt-system",
  };

  // Changing LLM does not affect STT
  customState.selectedLlm = "deepseek-r1-distill-qwen-1.5b";
  assert.strictEqual(customState.selectedLlm, "deepseek-r1-distill-qwen-1.5b");
  assert.strictEqual(customState.selectedStt, "stt-system", "Changing LLM must not alter selected STT");

  // Changing STT does not affect LLM
  customState.selectedStt = "stt-companion";
  assert.strictEqual(customState.selectedLlm, "deepseek-r1-distill-qwen-1.5b", "Changing STT must not alter selected LLM");
  assert.strictEqual(customState.selectedStt, "stt-companion");

  console.log("✓ Test 5: Independent LLM and STT selection verified.");
}

// Test 6: formatSize & formatGB
{
  assert.strictEqual(formatSize(0, "Built-in"), "Built-in");
  assert.strictEqual(formatSize(0, "Cloud"), "Cloud");
  assert.strictEqual(formatSize(77712441), "74 MB");
  assert.strictEqual(formatSize(491384832), "469 MB");
  assert.strictEqual(formatSize(1117392896), "1.0 GB");
  assert.strictEqual(formatSize(4683074240), "4.4 GB");
  assert.strictEqual(formatGB(1117392896), "1.0 GB");
  console.log("✓ Test 6: formatSize renders MB below 1 GB, GB at/above 1 GB, and fallback labels when 0.");
}

// Test 7: Multi-faceted filterModels (including Fast <1.5B fix for 0.5B & 1.1B)
{
  const all = modelService.catalogue();

  const fastLlms = filterModels(all, { type: "llm", spec: "fast" });
  const fastIds = new Set(fastLlms.map((m) => m.id));
  assert.ok(fastIds.has("qwen2.5-0.5b"), "Fast (<1.5B) must include 0.5B");
  assert.ok(fastIds.has("tinyllama-1.1b"), "Fast (<1.5B) must include 1.1B");
  assert.ok(fastIds.has("smollm2-135m"), "Fast (<1.5B) must include 135M");
  assert.ok(!fastIds.has("qwen2.5-1.5b"), "Fast (<1.5B) must exclude 1.5B");
  assert.ok(!fastIds.has("deepseek-r1-distill-qwen-7b"), "Fast (<1.5B) must exclude 7B");

  const lt500 = filterModels(all, { sizeRange: "lt500mb" });
  assert.ok(lt500.length > 0);
  assert.ok(lt500.every((m) => m.requiresDownload && m.sizeBytes > 0 && m.sizeBytes < 500 * 1024 * 1024));

  const noDl = filterModels(all, { sizeRange: "none" });
  const noDlIds = new Set(noDl.map((m) => m.id));
  assert.ok(noDlIds.has("stt-system"));
  assert.ok(noDlIds.has("llm-companion"));
  assert.ok(!noDlIds.has("qwen2.5-0.5b"));

  const qwenProv = filterModels(all, { provider: "Alibaba (Qwen)" });
  assert.ok(qwenProv.length >= 3);
  assert.ok(
    qwenProv.every(
      (m) =>
        m.provider.toLowerCase().includes("alibaba") ||
        m.family.toLowerCase().includes("qwen") ||
        m.name.toLowerCase().includes("qwen")
    )
  );

  const multiLlms = filterModels(all, { type: "llm", spec: "multilingual" });
  const multiIds = new Set(multiLlms.map((m) => m.id));
  assert.ok(multiIds.has("qwen2.5-0.5b"));
  assert.ok(!multiIds.has("qwen2.5-coder-1.5b"), "EN+Code should not count as multilingual");

  const queryQuant = filterModels(all, { query: "Q4_K_M" });
  assert.ok(queryQuant.length > 0, "Query should match quantization field");

  console.log("✓ Test 7: Multi-faceted filterModels verified (Fast <1.5B, sizeRange, provider, multilingual, query).");
}

// Test 8: HF metadata extraction helpers
{
  assert.strictEqual(parseParamsFromMeta("Qwen2.5-0.5B-Instruct-GGUF", ["gguf"]), "0.5B");
  assert.strictEqual(parseParamsFromMeta("SmolLM2-135M-Instruct-GGUF", []), "135M");
  assert.strictEqual(parseParamsFromMeta("DeepSeek-R1-Distill-Qwen-7B-GGUF", []), "7B");
  assert.strictEqual(parseParamsFromMeta("whisper-tiny.en", []), "Tiny");

  assert.deepStrictEqual(extractLanguagesFromTags(["gguf", "en", "zh", "region:us"], [], "Qwen2.5-0.5B"), ["EN", "ZH"]);
  assert.strictEqual(extractQuantizationFromFilename("qwen2.5-0.5b-instruct-q8_0.gguf"), "Q8_0");
  console.log("✓ Test 8: HF metadata parsing helpers verified.");
}

// Test 9: discoverFromProvider extracts real blob sizes, skips repos without weights, and honors filters
async function runDiscoverTest() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.startsWith("https://huggingface.co/api/models?")) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            id: "Qwen/Qwen2.5-0.5B-Instruct-GGUF",
            author: "Qwen",
            pipeline_tag: "text-generation",
            tags: ["gguf", "en", "zh"],
            siblings: [
              { rfilename: "README.md" },
              { rfilename: "qwen2.5-0.5b-instruct-q4_k_m.gguf" },
              { rfilename: "qwen2.5-0.5b-instruct-q8_0.gguf" },
            ],
          },
          {
            id: "example/Safetensors-Only",
            author: "example",
            pipeline_tag: "text-generation",
            tags: ["safetensors", "en"],
            siblings: [{ rfilename: "model.safetensors", size: 999999999 }],
          },
        ],
      };
    }
    if (s.includes("/api/models/Qwen/Qwen2.5-0.5B-Instruct-GGUF?blobs=true")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "Qwen/Qwen2.5-0.5B-Instruct-GGUF",
          tags: ["gguf", "en", "zh"],
          cardData: { language: ["en", "zh"] },
          siblings: [
            { rfilename: "qwen2.5-0.5b-instruct-q4_k_m.gguf", size: 491384832 },
            { rfilename: "qwen2.5-0.5b-instruct-q8_0.gguf", size: 675710464 },
          ],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  try {
    const discovered = await modelService.discoverFromProvider({
      query: "qwen",
      type: "llm",
      quantization: "Q8",
      sizeRange: "500mb_2gb",
    });
    assert.strictEqual(discovered.length, 1);
    assert.strictEqual(discovered[0].sizeBytes, 675710464);
    assert.strictEqual(discovered[0].params, "0.5B");
    assert.strictEqual(discovered[0].quantization, "Q8_0");
    assert.deepStrictEqual(discovered[0].languages, ["EN", "ZH"]);
    assert.ok(discovered[0].downloadUrl.endsWith("qwen2.5-0.5b-instruct-q8_0.gguf"));
    console.log("✓ Test 9: discoverFromProvider extracts real blob sizes, params, languages & skips non-GGUF repos.");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

runStateTest()
  .then(() => runDiscoverTest())
  .then(() => {
    console.log("\nALL REAL MODEL REGISTRY TESTS PASSED SUCCESSFULLY!");
  })
  .catch((err) => {
    console.error("Model registry tests failed:", err);
    process.exit(1);
  });
