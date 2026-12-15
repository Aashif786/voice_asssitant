import { Buffer } from "buffer";
import { File } from "expo-file-system";
import { Platform } from "react-native";

import { LiveAudioStream } from "@/src/services/native";
import { wakeWordEngine } from "@/src/services/voice";

export type AudioFormat = "pcm16" | "m4a" | "webm" | "unknown";

export interface AudioCaptureResult {
  base64Audio: string;
  durationSec: number;
  uri?: string;
  format: AudioFormat;
  isRawPcm: boolean;
}

type CaptureEngine = "live_pcm" | "expo_audio" | "web_media" | null;

class RealVoiceCaptureServiceImpl {
  private isRecording = false;
  private recorder: any = null;
  private pcmChunks: Buffer[] = [];
  private startTime = 0;
  private liveListenerAttached = false;
  private activeEngine: CaptureEngine = null;
  private sessionCounter = 0;

  /**
   * Ensures the LiveAudioStream 'data' event listener is registered exactly once
   * to prevent duplicate chunk ingestion across consecutive recording sessions.
   */
  private ensureLiveAudioListener() {
    if (this.liveListenerAttached || !LiveAudioStream) return;
    this.liveListenerAttached = true;
    LiveAudioStream.on("data", (b64: string) => {
      if (this.isRecording && this.activeEngine === "live_pcm") {
        this.pcmChunks.push(Buffer.from(b64, "base64"));
      }
    });
  }

  async start(): Promise<{ ok: boolean; reason?: string }> {
    if (this.isRecording) {
      await this.cancel();
    }
    const sid = ++this.sessionCounter;
    this.isRecording = true;
    this.pcmChunks = [];
    this.startTime = Date.now();
    this.activeEngine = null;

    // Pause background wake-word listener before opening the microphone
    await wakeWordEngine.pause?.().catch(() => {});
    if (sid !== this.sessionCounter || !this.isRecording) {
      return { ok: false, reason: "Capture cancelled." };
    }

    // 1. LiveAudioStream (Raw 16kHz 16-bit mono PCM stream via @fugood/react-native-audio-pcm-stream)
    if (LiveAudioStream) {
      try {
        await LiveAudioStream.init({
          sampleRate: 16000,
          channels: 1,
          bitsPerSample: 16,
          audioSource: 1, // MIC (consistent hardware gain)
          bufferSize: 2048,
          wavFile: "",
        });
        if (sid !== this.sessionCounter || !this.isRecording) {
          await wakeWordEngine.resume?.().catch(() => {});
          return { ok: false, reason: "Capture cancelled." };
        }
        this.ensureLiveAudioListener();
        this.activeEngine = "live_pcm";
        LiveAudioStream.start();
        return { ok: true };
      } catch (e: any) {
        this.activeEngine = null;
        console.warn("[RealVoiceCapture] LiveAudioStream init failed, falling back to expo-audio:", e);
      }
    }

    // 2. expo-audio (AudioModule.AudioRecorder fallback -> outputs compressed .m4a container)
    if (Platform.OS !== "web") {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { AudioModule, RecordingPresets } = require("expo-audio");
        const recorder = new AudioModule.AudioRecorder(RecordingPresets.HIGH_QUALITY);
        await recorder.prepareToRecordAsync();
        if (sid !== this.sessionCounter || !this.isRecording) {
          try {
            await recorder.stop();
          } catch {}
          await wakeWordEngine.resume?.().catch(() => {});
          return { ok: false, reason: "Capture cancelled." };
        }
        recorder.record();
        this.recorder = recorder;
        this.activeEngine = "expo_audio";
        return { ok: true };
      } catch (e: any) {
        this.isRecording = false;
        this.activeEngine = null;
        await wakeWordEngine.resume?.().catch(() => {});
        return { ok: false, reason: e?.message || "Failed to start microphone recording." };
      }
    }

    // 3. Web MediaRecorder fallback -> outputs compressed audio/webm container
    if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.mediaDevices) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (sid !== this.sessionCounter || !this.isRecording) {
          stream.getTracks().forEach((t: any) => t.stop());
          await wakeWordEngine.resume?.().catch(() => {});
          return { ok: false, reason: "Capture cancelled." };
        }
        const MediaRec = (window as any).MediaRecorder;
        const mr = new MediaRec(stream);
        const webChunks: Blob[] = [];
        mr.ondataavailable = (e: any) => {
          if (e.data && e.data.size > 0) webChunks.push(e.data);
        };
        mr.start(100);
        this.recorder = {
          mr,
          stream,
          webChunks,
        };
        this.activeEngine = "web_media";
        return { ok: true };
      } catch (e: any) {
        this.isRecording = false;
        this.activeEngine = null;
        await wakeWordEngine.resume?.().catch(() => {});
        return { ok: false, reason: e?.message || "Web microphone access failed." };
      }
    }

    this.isRecording = false;
    this.activeEngine = null;
    await wakeWordEngine.resume?.().catch(() => {});
    return { ok: false, reason: "No supported audio recording engine available." };
  }

  async stop(): Promise<AudioCaptureResult | null> {
    if (!this.isRecording) return null;
    this.sessionCounter++;
    this.isRecording = false;
    const durationSec = Math.max(0.5, (Date.now() - this.startTime) / 1000);
    const engine = this.activeEngine;
    this.activeEngine = null;

    // 1. LiveAudioStream stop (Raw 16 kHz 16-bit mono PCM)
    if (engine === "live_pcm" && LiveAudioStream) {
      try {
        await LiveAudioStream.stop();
      } catch {}
      const combined = Buffer.concat(this.pcmChunks);
      this.pcmChunks = [];
      await wakeWordEngine.resume?.().catch(() => {});
      return {
        base64Audio: combined.toString("base64"),
        durationSec,
        format: "pcm16",
        isRawPcm: true,
      };
    }

    // 2. expo-audio recorder stop (Compressed .m4a fallback container)
    if (engine === "expo_audio" && this.recorder && typeof this.recorder.stop === "function") {
      try {
        await this.recorder.stop();
        const uri = this.recorder.uri;
        if (uri) {
          const file = new File(uri);
          const buf = await file.arrayBuffer();
          const base64 = Buffer.from(buf).toString("base64");
          return {
            base64Audio: base64,
            durationSec,
            uri,
            format: "m4a",
            isRawPcm: false,
          };
        }
      } catch (e) {
        console.warn("[RealVoiceCapture] expo-audio stop error:", e);
      } finally {
        this.recorder = null;
        await wakeWordEngine.resume?.().catch(() => {});
      }
      return null;
    }

    // 3. Web MediaRecorder stop (Compressed audio/webm fallback container)
    if (engine === "web_media" && this.recorder?.mr) {
      const { mr, stream, webChunks } = this.recorder;
      this.recorder = null;
      return new Promise<AudioCaptureResult | null>((resolve) => {
        mr.onstop = async () => {
          try {
            stream.getTracks().forEach((t: any) => t.stop());
            const blob = new Blob(webChunks, { type: "audio/webm" });
            const arrayBuf = await blob.arrayBuffer();
            const base64 = Buffer.from(arrayBuf).toString("base64");
            resolve({
              base64Audio: base64,
              durationSec,
              format: "webm",
              isRawPcm: false,
            });
          } catch {
            resolve(null);
          } finally {
            await wakeWordEngine.resume?.().catch(() => {});
          }
        };
        try {
          mr.stop();
        } catch {
          try {
            stream.getTracks().forEach((t: any) => t.stop());
          } catch {}
          void wakeWordEngine.resume?.().catch(() => {});
          resolve(null);
        }
      });
    }

    this.pcmChunks = [];
    await wakeWordEngine.resume?.().catch(() => {});
    return null;
  }

  async cancel(): Promise<void> {
    this.sessionCounter++;
    const prevEngine = this.activeEngine;
    this.isRecording = false;
    this.activeEngine = null;
    this.pcmChunks = [];
    try {
      if (prevEngine === "live_pcm" && LiveAudioStream) {
        try {
          await LiveAudioStream.stop();
        } catch {}
      }
      if (this.recorder?.stop) {
        try {
          await this.recorder.stop();
        } catch {}
      }
      if (this.recorder?.mr) {
        try {
          this.recorder.mr.stop();
        } catch {}
      }
      if (this.recorder?.stream) {
        try {
          this.recorder.stream.getTracks().forEach((t: any) => t.stop());
        } catch {}
      }
      this.recorder = null;
    } finally {
      await wakeWordEngine.resume?.().catch(() => {});
    }
  }
}

export const RealVoiceCaptureService = new RealVoiceCaptureServiceImpl();
