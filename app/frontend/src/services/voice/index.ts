import * as Speech from "expo-speech";
import { Buffer } from "buffer";
import { Platform } from "react-native";

let FS: any;
try {
  FS = require("expo-file-system/legacy");
} catch {
  FS = null;
}

import { getBackendUrl, isBackendConfigured } from "@/src/services/api";
import {
  LiveAudioStream,
  WhisperRN,
  missingNativeReason,
  nativeInference,
  type WhisperContext,
} from "@/src/services/native";
import { AndroidAssistant } from "@/modules/android-assistant";
import { modelService } from "@/src/services/models/ModelService";

import type { SpeechRecognitionEngine, TranscriptEvent } from "./SpeechRecognition.interface";
import type { SpeechSynthesisEngine } from "./SpeechSynthesis.interface";
import type { WakeWordEngine } from "./WakeWordEngine.interface";
import { nativeWakeWordEngine } from "./NativeWakeWordEngine";

const SAMPLE_RATE = 16000; // Whisper expects 16 kHz mono
const BYTES_PER_SEC = SAMPLE_RATE * 2; // PCM16
const MAX_SECONDS = 30; // Whisper's native window
const PARTIAL_EVERY_MS = 3500;
const MAX_PARTIAL_BYTES = BYTES_PER_SEC * 4; // Bounded 4s tail slice for live partials
const MIN_AUDIO_BYTES = BYTES_PER_SEC / 4; // 250ms minimum to capture short commands
const WHISPER_IDLE_RELEASE_MS = 120000;
const VAD_SILENCE_COMMIT_MS = 1500;
const VAD_SPEECH_RMS_MIN = 240;

const WHISPER_NOISE_MARKER_RE =
  /\[(?:BLANK_AUDIO|Silence|silence|inaudible|INAUDIBLE|Music|music|Applause|Laughter|Noise|noise)\]|\((?:silence|inaudible|music|clicking|buzzing|coughing|laughter|applause|sighs)\)/gi;

export function cleanWhisperTranscript(raw: string): string {
  const cleaned = (raw || "").replace(WHISPER_NOISE_MARKER_RE, " ").replace(/\s+/g, " ").trim();
  if (/^[\[(][^\])\n]{1,40}[\])]$/.test(cleaned)) {
    return "";
  }
  return cleaned;
}

function computePcm16Rms(buf: Buffer): number {
  const sampleCount = Math.floor(buf.length / 2);
  if (sampleCount <= 0) return 0;
  let sumSq = 0;
  let counted = 0;
  for (let i = 0; i < sampleCount; i += 4) {
    const s = buf.readInt16LE(i * 2);
    sumSq += s * s;
    counted++;
  }
  return counted > 0 ? Math.sqrt(sumSq / counted) : 0;
}

const LANGUAGE_MAP: Record<string, { whisper: string; bcp47: string }> = {
  "english (us)": { whisper: "en", bcp47: "en-US" },
  "english (uk)": { whisper: "en", bcp47: "en-GB" },
  "english (india)": { whisper: "en", bcp47: "en-IN" },
  english: { whisper: "en", bcp47: "en-US" },
  hindi: { whisper: "hi", bcp47: "hi-IN" },
  spanish: { whisper: "es", bcp47: "es-ES" },
  german: { whisper: "de", bcp47: "de-DE" },
  french: { whisper: "fr", bcp47: "fr-FR" },
};

/** Map UI language names or BCP-47 tags to Whisper ISO-639-1 language codes. */
export function toWhisperLang(language: string): string {
  const raw = (language || "en").trim();
  const mapped = LANGUAGE_MAP[raw.toLowerCase()];
  if (mapped) return mapped.whisper;
  const iso = raw.split(/[-_]/)[0].trim().toLowerCase();
  return /^[a-z]{2,3}$/.test(iso) ? iso : "en";
}

/** Map UI language names or ISO codes to BCP-47 locales for system speech recognizers. */
export function toBcp47Locale(language: string): string {
  const raw = (language || "en-US").trim();
  const mapped = LANGUAGE_MAP[raw.toLowerCase()];
  if (mapped) return mapped.bcp47;
  const normalized = raw.replace(/_/g, "-");
  if (/^[a-z]{2,3}-[a-zA-Z]{2,4}$/.test(normalized)) {
    const [lang, region] = normalized.split("-");
    return `${lang.toLowerCase()}-${region.toUpperCase()}`;
  }
  if (/^[a-z]{2,3}$/i.test(normalized)) {
    const lower = normalized.toLowerCase();
    const byIso = Object.values(LANGUAGE_MAP).find((v) => v.whisper === lower);
    return byIso ? byIso.bcp47 : lower;
  }
  return "en-US";
}

/**
 * On-device Whisper STT (whisper.rn >= 0.7).
 * Raw mic PCM is streamed with @fugood/react-native-audio-pcm-stream,
 * periodically transcribed on a bounded 4s sliding window for live partials,
 * and transcribed once on stop for the final text.
 */
class WhisperSpeechRecognition implements SpeechRecognitionEngine {
  readonly name = "Whisper (on-device)";

  private ctx: WhisperContext | null = null;
  private modelPath: string | null = null;
  private loading: Promise<boolean> | null = null;

  private listening = false;
  private listenerAttached = false;
  private chunks: Buffer[] = [];
  private totalBytes = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<string> | null = null;
  private currentJobStop: (() => Promise<void>) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private language = "en";
  private englishOnlyModel = false;
  private onTranscript: ((e: TranscriptEvent) => void) | null = null;
  private lastText = "";
  private speechDetected = false;
  private lastSpeechAt = 0;
  private noiseFloorRms = 120;
  private vadStopping = false;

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
      if (this.listening || this.busy) {
        this.resetIdleTimer();
      } else {
        void this.release();
      }
    }, WHISPER_IDLE_RELEASE_MS);
  }

  async release(): Promise<void> {
    this.clearIdleTimer();
    if (this.currentJobStop) {
      try {
        await this.currentJobStop();
      } catch {
        /* ignore */
      }
      this.currentJobStop = null;
    }
    const old = this.ctx;
    this.ctx = null;
    if (old) {
      await old.release().catch(() => {});
    }
  }

  setModel(path: string | null, englishOnly = false): void {
    this.englishOnlyModel = englishOnly;
    if (path === this.modelPath) return;
    this.modelPath = path;
    void this.release();
  }

  isAvailable(): boolean {
    return nativeInference.whisperAvailable && Boolean(this.modelPath);
  }

  reason(): string | null {
    const missing = missingNativeReason("whisper");
    if (missing) return missing;
    if (!this.modelPath) return "Speech model not downloaded. Select and download one in the Models tab.";
    return null;
  }

  private async ensureContext(): Promise<boolean> {
    if (this.ctx) {
      this.resetIdleTimer();
      return true;
    }
    if (!WhisperRN || !this.modelPath) return false;
    if (this.loading) return this.loading;

    const rawPath = this.modelPath.replace(/^file:\/\//, "");
    if (FS?.getInfoAsync) {
      try {
        const info = await FS.getInfoAsync(this.modelPath);
        if (!info.exists) {
          console.warn(`[whisper] model file does not exist on disk: ${this.modelPath}`);
          return false;
        }
      } catch (err) {
        console.warn("[whisper] error checking file existence:", err);
      }
    }

    this.loading = (async () => {
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      try {
        const initPromise = WhisperRN.initWhisper({ filePath: rawPath, useGpu: false } as any);
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error("Whisper initialization timed out after 45s")), 45000);
        });
        this.ctx = await Promise.race([initPromise, timeoutPromise]);
        this.resetIdleTimer();
        return true;
      } catch (e) {
        console.warn("[whisper] initWhisper failed", e);
        this.ctx = null;
        return false;
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        this.loading = null;
      }
    })();
    return this.loading;
  }

  private attachListener() {
    if (this.listenerAttached || !LiveAudioStream) return;
    this.listenerAttached = true;
    LiveAudioStream.on("data", (b64) => {
      if (!this.listening) return;
      const buf = Buffer.from(b64, "base64");
      this.chunks.push(buf);
      this.totalBytes += buf.length;
      const max = BYTES_PER_SEC * MAX_SECONDS;
      while (this.totalBytes - (this.chunks[0]?.length ?? 0) >= max && this.chunks.length > 1) {
        this.totalBytes -= this.chunks.shift()!.length;
      }

      const rms = computePcm16Rms(buf);
      const now = Date.now();
      const threshold = Math.max(VAD_SPEECH_RMS_MIN, this.noiseFloorRms * 2.5);
      if (rms >= threshold) {
        this.speechDetected = true;
        this.lastSpeechAt = now;
      } else {
        if (!this.speechDetected || this.chunks.length <= 6) {
          this.noiseFloorRms = this.noiseFloorRms * 0.8 + Math.min(rms, 600) * 0.2;
        }
        if (
          this.speechDetected &&
          !this.vadStopping &&
          this.totalBytes >= MIN_AUDIO_BYTES &&
          now - this.lastSpeechAt >= VAD_SILENCE_COMMIT_MS
        ) {
          this.vadStopping = true;
          void this.stop();
        }
      }
    });
  }

  private snapshot(maxBytes?: number): ArrayBuffer | null {
    if (this.totalBytes < MIN_AUDIO_BYTES) return null;
    let merged: Uint8Array = Buffer.concat(this.chunks, this.totalBytes);
    if (maxBytes && merged.length > maxBytes) {
      merged = merged.subarray(merged.length - maxBytes);
    }
    const len = merged.length - (merged.length % 2);
    if (len < MIN_AUDIO_BYTES) return null;
    const out = new ArrayBuffer(len);
    new Uint8Array(out).set(merged.subarray(0, len));
    return out;
  }

  private transcribeNow(partialOnly: boolean): Promise<string> {
    if (this.busy) return this.busy;
    const audio = this.snapshot(partialOnly ? MAX_PARTIAL_BYTES : undefined);
    if (!audio || !this.ctx) return Promise.resolve(this.lastText);
    const ctx = this.ctx;
    this.busy = (async () => {
      let jobStop: (() => Promise<void>) | null = null;
      try {
        const { stop, promise } = ctx.transcribeData(audio, {
          language: this.language,
          maxThreads: 2,
        });
        jobStop = stop;
        this.currentJobStop = stop;
        const res = await promise;
        const text = cleanWhisperTranscript(res.result || "");
        if (text && !partialOnly) {
          this.lastText = text;
        }
        return text || (partialOnly ? "" : this.lastText);
      } catch (e) {
        console.warn("[whisper] transcribe failed", e);
        return this.lastText;
      } finally {
        if (this.currentJobStop === jobStop) {
          this.currentJobStop = null;
        }
        this.busy = null;
      }
    })();
    return this.busy;
  }

  async start(language: string, onTranscript: (e: TranscriptEvent) => void): Promise<{ ok: boolean; reason?: string }> {
    this.clearIdleTimer();
    const why = this.reason();
    if (why) return { ok: false, reason: why };
    const ready = await this.ensureContext();
    if (!ready || !this.ctx) return { ok: false, reason: "Could not load speech model. Re-download it in Models." };
    if (!LiveAudioStream) return { ok: false, reason: missingNativeReason("whisper") ?? "Microphone stream unavailable." };

    this.language = this.englishOnlyModel ? "en" : toWhisperLang(language);
    this.onTranscript = onTranscript;
    this.chunks = [];
    this.totalBytes = 0;
    this.lastText = "";
    this.speechDetected = false;
    this.lastSpeechAt = Date.now();
    this.noiseFloorRms = 120;
    this.vadStopping = false;

    try {
      await LiveAudioStream.init({
        sampleRate: SAMPLE_RATE,
        channels: 1,
        bitsPerSample: 16,
        audioSource: 1, // MediaRecorder.AudioSource.MIC for consistent Android mic gain
        bufferSize: 2048,
        wavFile: "",
      });
      this.attachListener();
      this.listening = true;
      LiveAudioStream.start();
    } catch (e: any) {
      this.listening = false;
      this.resetIdleTimer();
      return { ok: false, reason: e?.message || "Microphone capture failed." };
    }

    this.timer = setInterval(() => {
      if (!this.listening || this.busy || !this.speechDetected) return;
      void this.transcribeNow(true).then((text) => {
        if (this.listening && text) this.onTranscript?.({ text, isFinal: false });
      });
    }, PARTIAL_EVERY_MS);
    return { ok: true };
  }

  async stop(): Promise<void> {
    if (!this.listening) return;
    this.listening = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try {
      await LiveAudioStream?.stop();
    } catch {
      /* ignore */
    }
    if (this.currentJobStop) {
      try {
        await this.currentJobStop();
      } catch {
        /* ignore */
      }
      this.currentJobStop = null;
    }
    if (this.busy) {
      await this.busy.catch(() => "");
    }
    const text = await this.transcribeNow(false);
    this.onTranscript?.({ text, isFinal: true });
    this.onTranscript = null;
    this.chunks = [];
    this.totalBytes = 0;
    this.resetIdleTimer();
  }

  async cancel(): Promise<void> {
    this.listening = false;
    this.onTranscript = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try {
      await LiveAudioStream?.stop();
    } catch {
      /* ignore */
    }
    if (this.currentJobStop) {
      try {
        await this.currentJobStop();
      } catch {
        /* ignore */
      }
      this.currentJobStop = null;
    }
    this.chunks = [];
    this.totalBytes = 0;
    this.resetIdleTimer();
  }
}

/**
 * System Speech Recognition (built-in Android SpeechRecognizer / Web Speech API).
 * Zero model download required, fully native.
 */
class SystemSpeechRecognition implements SpeechRecognitionEngine {
  readonly name = "System Speech Recognizer";

  private listening = false;
  private lastText = "";
  private onTranscript: ((e: TranscriptEvent) => void) | null = null;
  private subPartial: any = null;
  private subFinal: any = null;
  private subError: any = null;
  private webRecognition: any = null;

  setModel(_path: string | null): void {}

  isAvailable(): boolean {
    if (Platform.OS === "android") return true;
    if (Platform.OS === "web" && typeof window !== "undefined") {
      return Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
    }
    return false;
  }

  reason(): string | null {
    if (this.isAvailable()) return null;
    return "System speech recognizer is not available on this platform.";
  }

  async start(language: string, onTranscript: (e: TranscriptEvent) => void): Promise<{ ok: boolean; reason?: string }> {
    this.listening = true;
    this.lastText = "";
    this.onTranscript = onTranscript;

    // Web platform
    if (Platform.OS === "web" && typeof window !== "undefined") {
      const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SpeechRec) {
        try {
          const rec = new SpeechRec();
          rec.continuous = true;
          rec.interimResults = true;
          rec.lang = toBcp47Locale(language);

          rec.onresult = (event: any) => {
            let interim = "";
            let final = "";
            for (let i = event.resultIndex; i < event.results.length; ++i) {
              if (event.results[i].isFinal) {
                final += event.results[i][0].transcript;
              } else {
                interim += event.results[i][0].transcript;
              }
            }
            const current = (final || interim).trim();
            if (current) {
              this.lastText = current;
              this.onTranscript?.({ text: current, isFinal: Boolean(final) });
            }
          };

          rec.start();
          this.webRecognition = rec;
          return { ok: true };
        } catch (e: any) {
          this.listening = false;
          return { ok: false, reason: e?.message || "Web Speech initialization failed." };
        }
      }
    }

    // Android native platform
    if (Platform.OS === "android" && AndroidAssistant.isAvailable()) {
      try {
        await AndroidAssistant.cancelSystemSpeech();
      } catch {}

      this.subPartial?.remove();
      this.subFinal?.remove();
      this.subError?.remove();

      this.subPartial = AndroidAssistant.onSpeechPartial((text) => {
        if (!this.listening) return;
        this.lastText = text;
        this.onTranscript?.({ text, isFinal: false });
      });

      this.subFinal = AndroidAssistant.onSpeechFinal((text) => {
        if (!this.listening) return;
        this.listening = false;
        this.lastText = text;
        this.onTranscript?.({ text, isFinal: true });
        this.cleanupListeners();
      });

      this.subError = AndroidAssistant.onSpeechError((err) => {
        console.warn("[SystemSpeech] error:", err);
        if (!this.listening) return;
        this.listening = false;
        // If we captured partial results before the error, yield them
        const resultText = this.lastText.trim();
        this.onTranscript?.({ text: resultText, isFinal: true });
        this.cleanupListeners();
      });

      const res = await AndroidAssistant.startSystemSpeech(toBcp47Locale(language));
      if (res && res.ok) {
        return { ok: true };
      }
      this.listening = false;
      this.cleanupListeners();
      return { ok: false, reason: "System speech recognition failed to start." };
    }

    this.listening = false;
    return { ok: false, reason: "System speech recognition is unavailable." };
  }

  async stop(): Promise<void> {
    if (!this.listening) return;
    this.listening = false;

    if (this.webRecognition) {
      try {
        this.webRecognition.stop();
      } catch {}
      this.webRecognition = null;
    }

    if (Platform.OS === "android" && AndroidAssistant.isAvailable()) {
      await AndroidAssistant.stopSystemSpeech();
    }

    if (this.lastText) {
      this.onTranscript?.({ text: this.lastText, isFinal: true });
    }
    this.cleanupListeners();
  }

  async cancel(): Promise<void> {
    this.listening = false;
    this.lastText = "";

    if (this.webRecognition) {
      try {
        this.webRecognition.abort();
      } catch {}
      this.webRecognition = null;
    }

    if (Platform.OS === "android" && AndroidAssistant.isAvailable()) {
      await AndroidAssistant.cancelSystemSpeech();
    }
    this.cleanupListeners();
  }

  private cleanupListeners() {
    this.subPartial?.remove();
    this.subFinal?.remove();
    this.subError?.remove();
    this.subPartial = null;
    this.subFinal = null;
    this.subError = null;
    this.onTranscript = null;
  }
}

/**
 * Companion Backend Speech Recognition.
 * Records audio using expo-audio and POSTs to /api/voice/transcribe.
 */
class BackendSpeechRecognition implements SpeechRecognitionEngine {
  readonly name = "Companion Backend STT";
  private listening = false;
  private lastText = "";
  private onTranscript: ((e: TranscriptEvent) => void) | null = null;
  private recorder: any = null;

  setModel(_path: string | null): void {}

  isAvailable(): boolean {
    return isBackendConfigured();
  }

  reason(): string | null {
    if (this.isAvailable()) return null;
    return "Companion backend server is not connected (EXPO_PUBLIC_BACKEND_URL).";
  }

  async start(_language: string, onTranscript: (e: TranscriptEvent) => void): Promise<{ ok: boolean; reason?: string }> {
    this.listening = true;
    this.lastText = "";
    this.onTranscript = onTranscript;

    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { AudioModule, RecordingPresets } = require("expo-audio");
      const recorder = new AudioModule.AudioRecorder(RecordingPresets.HIGH_QUALITY);
      await recorder.prepareToRecordAsync();
      recorder.record();
      this.recorder = recorder;
      return { ok: true };
    } catch (e: any) {
      this.listening = false;
      return { ok: false, reason: e?.message || "Audio recording initialization failed." };
    }
  }

  async stop(): Promise<void> {
    if (!this.listening) return;
    this.listening = false;

    if (this.recorder) {
      try {
        await this.recorder.stop();
        const uri = this.recorder.uri;
        if (uri && isBackendConfigured()) {
          const formData = new FormData();
          formData.append("file", {
            uri,
            name: "audio.m4a",
            type: "audio/m4a",
          } as any);

          const backendUrl = getBackendUrl();
          const res = await fetch(`${backendUrl}/api/voice/transcribe`, {
            method: "POST",
            body: formData,
          });
          if (res.ok) {
            const json = await res.json();
            if (json.text) {
              this.lastText = json.text.trim();
              this.onTranscript?.({ text: this.lastText, isFinal: true });
            } else {
              this.onTranscript?.({ text: "", isFinal: true });
            }
          } else {
            this.onTranscript?.({ text: "", isFinal: true });
          }
        } else {
          this.onTranscript?.({ text: "", isFinal: true });
        }
      } catch (e) {
        console.warn("[backend-stt] stop/transcribe error", e);
        this.onTranscript?.({ text: "", isFinal: true });
      } finally {
        this.recorder = null;
        this.onTranscript = null;
      }
    }
  }

  async cancel(): Promise<void> {
    this.listening = false;
    this.lastText = "";
    this.onTranscript = null;
    if (this.recorder) {
      try {
        await this.recorder.stop();
      } catch {}
      this.recorder = null;
    }
  }
}

/**
 * Intelligent SpeechRecognition router that routes to the user's selected STT model:
 * - "stt-system": SystemSpeechRecognition
 * - "stt-whisper-base" | "stt-whisper-tiny": WhisperSpeechRecognition
 * - "stt-companion": BackendSpeechRecognition
 */
class DynamicSpeechRecognition implements SpeechRecognitionEngine {
  private whisper = new WhisperSpeechRecognition();
  private system = new SystemSpeechRecognition();
  private backend = new BackendSpeechRecognition();
  private activeModelId: string | null = null;
  private runningEngine: SpeechRecognitionEngine | null = null;

  setModel(path: string | null): void {
    this.whisper.setModel(path);
  }

  setActiveModelId(id: string | null): void {
    this.activeModelId = id;
  }

  private resolveWhisperConfig(id: string | null): { isWhisper: boolean; englishOnly: boolean } {
    if (!id) return { isWhisper: false, englishOnly: false };
    const meta = modelService.findModel(id);
    if (meta) {
      const isWhisper =
        meta.type === "stt" &&
        meta.requiresDownload &&
        meta.execution === "local" &&
        meta.format.toUpperCase() === "GGML";
      const englishOnly =
        Boolean(meta.downloadUrl?.includes(".en.bin")) ||
        (meta.languages.length === 1 && meta.languages[0].toUpperCase() === "EN");
      return { isWhisper, englishOnly };
    }
    const isWhisper = id.startsWith("stt-whisper") || id.startsWith("stt-distil");
    return { isWhisper, englishOnly: false };
  }

  private resolveEngine(): { engine: SpeechRecognitionEngine | null; error?: string } {
    const id = this.activeModelId;
    if (!id) {
      if (this.system.isAvailable()) return { engine: this.system };
      if (this.backend.isAvailable()) return { engine: this.backend };
      return { engine: null, error: "No Speech-to-Text model configured. Open Models tab to choose one." };
    }

    if (id === "stt-system") {
      if (this.system.isAvailable()) return { engine: this.system };
      if (this.backend.isAvailable()) return { engine: this.backend };
      return { engine: null, error: "System speech recognition is not available." };
    }

    if (id === "stt-companion") {
      if (this.backend.isAvailable()) {
        return { engine: this.backend };
      }
      if (this.system.isAvailable()) {
        return { engine: this.system };
      }
      return { engine: null, error: "Companion backend is not configured for remote STT." };
    }

    const { isWhisper } = this.resolveWhisperConfig(id);
    if (isWhisper) {
      if (this.whisper.isAvailable()) {
        return { engine: this.whisper };
      }
      // Resilient fallback: If on-device Whisper native binary is absent or un-downloaded, use companion backend
      if (this.backend.isAvailable()) {
        return { engine: this.backend };
      }
      if (this.system.isAvailable()) {
        return { engine: this.system };
      }
      return { engine: null, error: "The selected Whisper model is not downloaded. Please download it in the Models tab." };
    }

    if (this.backend.isAvailable()) return { engine: this.backend };
    if (this.system.isAvailable()) return { engine: this.system };
    return { engine: null, error: "No available speech recognition engine." };
  }

  get name(): string {
    const { engine } = this.resolveEngine();
    return engine?.name ?? "Speech Recognition (Unconfigured)";
  }

  isAvailable(): boolean {
    const { engine } = this.resolveEngine();
    return engine !== null && engine.isAvailable();
  }

  reason(): string | null {
    const { engine, error } = this.resolveEngine();
    if (error) return error;
    return engine?.reason() ?? null;
  }

  async start(language: string, onTranscript: (e: TranscriptEvent) => void): Promise<{ ok: boolean; reason?: string }> {
    if (this.runningEngine) {
      await this.cancel();
    }

    // Sync current model selection from state (supports built-in & fetched hf-* GGML models)
    try {
      const state = await modelService.loadState();
      this.activeModelId = state.selectedStt;
      const { isWhisper, englishOnly } = this.resolveWhisperConfig(state.selectedStt);
      if (isWhisper && state.selectedStt) {
        this.whisper.setModel(modelService.pathFor(state.selectedStt), englishOnly);
      } else {
        this.whisper.setModel(null);
      }
    } catch {
      /* ignore */
    }

    const { engine, error } = this.resolveEngine();
    if (!engine) {
      return { ok: false, reason: error ?? "Speech recognition is unavailable." };
    }

    // Pause wake-word foreground listener before opening the microphone to prevent dual-mic contention
    await wakeWordEngine.pause?.().catch(() => {});

    const res = await engine.start(language, onTranscript);
    if (!res.ok) {
      console.warn(`[speech] ${engine.name} failed to start (${res.reason}), attempting fallback...`);
      const fallback =
        engine !== this.system && this.system.isAvailable()
          ? this.system
          : engine !== this.backend && this.backend.isAvailable()
          ? this.backend
          : null;

      if (fallback) {
        console.info(`[speech] Falling back to ${fallback.name}`);
        const fallbackRes = await fallback.start(language, onTranscript);
        if (fallbackRes.ok) {
          this.runningEngine = fallback;
          return fallbackRes;
        }
      }
      await wakeWordEngine.resume?.().catch(() => {});
      return res;
    }

    this.runningEngine = engine;
    return res;
  }

  async stop(): Promise<void> {
    const active = this.runningEngine || this.resolveEngine().engine;
    this.runningEngine = null;
    try {
      if (active) await active.stop();
    } finally {
      await wakeWordEngine.resume?.().catch(() => {});
    }
  }

  async cancel(): Promise<void> {
    const active = this.runningEngine || this.resolveEngine().engine;
    this.runningEngine = null;
    try {
      if (active) await active.cancel();
    } finally {
      await wakeWordEngine.resume?.().catch(() => {});
    }
  }
}

/** Native TTS via expo-speech with safety timeout, wake-word pausing, and voice/pitch matching. */
class ExpoSpeechSynthesis implements SpeechSynthesisEngine {
  readonly name = "System TTS (on-device)";
  readonly isSimulated = false;

  private cachedVoices: Speech.Voice[] | null = null;
  private activeSession = 0;
  private activeDone: (() => void) | null = null;

  private async getVoices(): Promise<Speech.Voice[]> {
    if (this.cachedVoices) return this.cachedVoices;
    try {
      const voices = await Speech.getAvailableVoicesAsync();
      this.cachedVoices = Array.isArray(voices) ? voices : [];
      return this.cachedVoices;
    } catch {
      return [];
    }
  }

  private async resolveVoiceOptions(voice: string): Promise<{ pitch: number; voiceId?: string }> {
    const lower = (voice || "").toLowerCase();
    const pitch = lower.includes("leo") ? 0.9 : lower.includes("nova") ? 1.1 : 1.0;

    const voices = await this.getVoices();
    if (voices.length === 0) return { pitch };

    // Direct identifier/name match first
    const exact = voices.find((v) => v.identifier === voice || v.name === voice);
    if (exact) return { pitch, voiceId: exact.identifier };

    const enVoices = voices.filter((v) => v.language?.toLowerCase().startsWith("en"));
    const pool = enVoices.length > 0 ? enVoices : voices;

    let pattern: RegExp;
    let fallbackIndex = 0;
    if (lower.includes("leo")) {
      pattern = /\b(leo|male|man|daniel|alex|arthur|oliver|ryan|matthew)\b|[-_](iom|iol|tpd|x-.*d)\b/i;
      fallbackIndex = Math.min(1, pool.length - 1);
    } else if (lower.includes("nova")) {
      pattern = /\b(nova|samantha|karen|victoria|serena|ava|emma|female|woman)\b|[-_](iob|tpf|sfg)\b/i;
      fallbackIndex = Math.min(2, pool.length - 1);
    } else {
      pattern = /\b(aria|neutral|female|samantha|allison|susan|default)\b|[-_](sfg|x-sfg)\b/i;
      fallbackIndex = 0;
    }

    const matched = pool.find((v) => pattern.test(`${v.name} ${v.identifier}`)) ?? pool[fallbackIndex];
    return { pitch, voiceId: matched?.identifier };
  }

  speak(text: string, { rate, voice }: { rate: number; voice: string }): Promise<void> {
    this.stop();
    const session = ++this.activeSession;

    return new Promise<void>((resolve) => {
      let resolved = false;
      let timeoutId: ReturnType<typeof setTimeout> | null = null;

      const done = () => {
        if (!resolved) {
          resolved = true;
          if (timeoutId) clearTimeout(timeoutId);
          if (this.activeDone === done) {
            this.activeDone = null;
          }
          if (session === this.activeSession) {
            void wakeWordEngine.resume?.().catch(() => {});
          }
          resolve();
        }
      };

      this.activeDone = done;
      const safetyMs = Math.max(15000, Math.min(60000, text.length * 120));
      timeoutId = setTimeout(done, safetyMs);

      void (async () => {
        try {
          await wakeWordEngine.pause?.().catch(() => {});
          if (resolved || session !== this.activeSession) {
            done();
            return;
          }
          const { pitch, voiceId } = await this.resolveVoiceOptions(voice);
          if (resolved || session !== this.activeSession) {
            done();
            return;
          }
          Speech.speak(text, {
            rate: rate || 1.0,
            pitch,
            ...(voiceId ? { voice: voiceId } : {}),
            onDone: done,
            onStopped: done,
            onError: done,
          });
        } catch {
          done();
        }
      })();
    });
  }

  stop(): void {
    try {
      Speech.stop();
    } catch {
      /* ignore */
    }
    this.activeDone?.();
  }
}

export const speechRecognition: SpeechRecognitionEngine = new DynamicSpeechRecognition();
export const wakeWordEngine: WakeWordEngine = nativeWakeWordEngine;
export const speechSynthesis: SpeechSynthesisEngine = new ExpoSpeechSynthesis();

export const sttAvailable = () => speechRecognition.isAvailable();
export { nativeInference };
