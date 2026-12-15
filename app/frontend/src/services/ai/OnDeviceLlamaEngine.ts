import { LlamaRN, missingNativeReason, type LlamaChatMessage, type LlamaContext } from "@/src/services/native";

import type { AIEngine, AIRequest, AIResult } from "./AIEngine.interface";

let FS: any;
try {
  FS = require("expo-file-system/legacy");
} catch {
  FS = null;
}

const SYSTEM_PROMPT =
  "You are a concise, helpful on-device AI voice assistant running fully offline. " +
  "Give clear, direct answers without unnecessary fluff.";

const STOP_TOKENS = ["</s>", "<|im_end|>", "<|eot_id|>", "<|end|>"];
const COMPLETION_TIMEOUT_MS = 35000; // 35s timeout for on-device generation
const INIT_TIMEOUT_MS = 60000; // 60s timeout for GGUF initialization
const IDLE_UNLOAD_MS = 120000; // Auto-release model after 120s of inactivity

/** On-device LLM powered by llama.rn (llama.cpp). Loads the user's selected GGUF model. */
class OnDeviceLlamaEngine implements AIEngine {
  readonly id = "llama_rn";
  readonly isSimulated = false;

  private ctx: LlamaContext | null = null;
  private modelPath: string | null = null;
  private modelName = "On-device model";
  private loadedModelPath: string | null = null;
  private loadedContextLength: number | null = null;
  private loading: Promise<boolean> | null = null;
  private unloading: Promise<void> | null = null;
  private inFlightInit: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private contextLimitConfigured = false;
  private loadError: string | null = null;
  private isGenerating = false;

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    if (!this.ctx) return;
    this.idleTimer = setTimeout(() => {
      if (this.isGenerating) {
        this.resetIdleTimer();
      } else {
        void this.unload();
      }
    }, IDLE_UNLOAD_MS);
  }

  get name(): string {
    return this.modelName;
  }

  /** Native module present in this build. */
  available(): boolean {
    return LlamaRN !== null;
  }

  /** Point the engine at a downloaded GGUF file. Serializes and unloads any previously loaded model. */
  async setModel(path: string | null, name?: string): Promise<void> {
    if (name) this.modelName = name;
    if (path === this.modelPath) return;
    await this.unload();
    this.modelPath = path;
    this.loadError = null;
  }

  /** Why the on-device model can't answer right now, or null if it can (or may). */
  unavailableReason(): string | null {
    if (!this.modelPath) return "No model selected. Download a model in the Models tab.";
    const missing = missingNativeReason("llama");
    if (missing) return missing;
    if (this.loadError) return `Couldn't load ${this.modelName}: ${this.loadError}. Try re-downloading it or picking a smaller model.`;
    return null;
  }

  isReady(): boolean {
    return this.ctx !== null;
  }

  async ensureReady(contextLength?: number): Promise<boolean> {
    const targetCtx = Math.min(contextLength ?? 2048, 2048);

    // Await any pending unload operation to serialize lifecycle and prevent llama.cpp race conditions
    if (this.unloading) {
      await this.unloading;
    }

    if (this.loading) {
      await this.loading;
    }

    if (this.ctx) {
      const sameModel = this.loadedModelPath === this.modelPath;
      const sameCtx = contextLength === undefined || this.loadedContextLength === targetCtx;
      if (sameModel && sameCtx) {
        this.resetIdleTimer();
        return true;
      }
      // Context length or model path changed; unload cleanly before reloading
      await this.unload();
    }

    if (!LlamaRN || !this.modelPath) return false;

    const path = this.modelPath;
    this.loading = (async () => {
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      let cancelled = false;

      try {
        if (this.unloading) {
          await this.unloading;
        }
        // Wait for any previous timed-out native init/release to finish before starting a new one
        if (this.inFlightInit) {
          await this.inFlightInit;
        }

        // Verify file genuinely exists on disk before invoking native C++
        if (FS) {
          try {
            const info = await FS.getInfoAsync(path);
            if (!info.exists || (info.size ?? 0) < 1024 * 1024) {
              console.warn("[llama] Model file does not exist on disk:", path);
              this.loadError = "Model file does not exist on device disk. Download it in Models tab.";
              this.ctx = null;
              return false;
            }
          } catch {
            /* ignore FS check error */
          }
        }

        if (!this.contextLimitConfigured) {
          this.contextLimitConfigured = true;
          try {
            (LlamaRN as any).setContextLimit?.(1);
          } catch {
            /* ignore if unsupported */
          }
        }

        const cleanPath = path.startsWith("file://") ? path.slice(7) : path;

        // Mobile-safe thermal/RAM parameters: capped threads/context, q8 KV cache, no extra heap repacking
        const initPromise = LlamaRN.initLlama({
          model: cleanPath,
          n_ctx: targetCtx,
          n_batch: 256,
          n_ubatch: 256,
          n_parallel: 1,
          n_threads: 2,
          cpu_strict: false,
          cache_type_k: "q8_0",
          cache_type_v: "q8_0",
          state_cache_budget_mb: 0,
          no_extra_bufts: true,
          use_mmap: true,
          use_mlock: false,
          n_gpu_layers: 0,
          no_gpu_devices: true,
          devices: ["CPU"],
        } as any);

        const nativeCleanup = initPromise
          .then(async (lateCtx) => {
            if (cancelled && lateCtx) {
              try {
                await lateCtx.release();
              } catch {
                /* ignore */
              }
            }
          })
          .catch(() => {
            /* handled below */
          })
          .finally(() => {
            if (this.inFlightInit === nativeCleanup) {
              this.inFlightInit = null;
            }
          });
        this.inFlightInit = nativeCleanup;

        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            cancelled = true;
            reject(new Error("Llama model initialization timed out after 60s"));
          }, INIT_TIMEOUT_MS);
        });

        this.ctx = await Promise.race([initPromise, timeoutPromise]);
        this.loadedModelPath = path;
        this.loadedContextLength = targetCtx;
        this.loadError = null;
        this.resetIdleTimer();
        return true;
      } catch (e: any) {
        cancelled = true;
        console.warn("[llama] initLlama failed", e);
        this.loadError = e?.message || "unknown initialization error";
        this.ctx = null;
        this.loadedModelPath = null;
        this.loadedContextLength = null;
        return false;
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        this.loading = null;
      }
    })();
    return this.loading;
  }

  async generate(req: AIRequest & { maxTokens?: number }, onToken?: (token: string) => void): Promise<AIResult> {
    if (this.isGenerating) {
      await this.stop();
    }
    this.isGenerating = true;
    this.clearIdleTimer();

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      const ok = await this.ensureReady();
      if (!ok || !this.ctx) {
        return { text: "" };
      }

      const messages: LlamaChatMessage[] = [{ role: "system", content: SYSTEM_PROMPT }];
      for (const m of req.history.slice(-6)) {
        messages.push({ role: m.role === "assistant" ? "assistant" : "user", content: m.content });
      }
      messages.push({ role: "user", content: req.text });

      const maxPredict = Math.min(req.maxTokens ?? 160, 192);

      // Run completion with strict timeout guarantee
      const completionPromise = this.ctx.completion(
        { messages, n_predict: maxPredict, temperature: req.temperature ?? 0.7, stop: STOP_TOKENS },
        onToken ? (d) => onToken(d.token) : undefined
      );

      const timeoutPromise = new Promise<{ text: string }>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error("LLM generation timeout exceeded (35s)")),
          COMPLETION_TIMEOUT_MS
        );
      });

      const res = await Promise.race([completionPromise, timeoutPromise]);
      return { text: (res.text || "").trim() };
    } catch (e) {
      console.warn("[llama] completion error or timeout:", e);
      // Explicitly halt the C++ token loop so timed-out completions do not keep burning CPU
      await this.stop();
      return { text: "" };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      this.isGenerating = false;
      if (this.ctx) {
        this.resetIdleTimer();
      }
    }
  }

  async stop(): Promise<void> {
    this.isGenerating = false;
    if (this.ctx?.stopCompletion) {
      try {
        await this.ctx.stopCompletion();
      } catch {
        /* ignore */
      }
    }
  }

  async unload(): Promise<void> {
    this.clearIdleTimer();
    this.isGenerating = false;
    if (this.unloading) return this.unloading;

    const c = this.ctx;
    this.ctx = null;
    this.loadedModelPath = null;
    this.loadedContextLength = null;
    if (c) {
      this.unloading = (async () => {
        try {
          await c.release();
        } catch {
          /* ignore */
        } finally {
          this.unloading = null;
        }
      })();
      return this.unloading;
    }
  }
}

export const onDeviceLlama = new OnDeviceLlamaEngine();
