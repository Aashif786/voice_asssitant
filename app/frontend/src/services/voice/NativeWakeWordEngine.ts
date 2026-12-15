import { AndroidAssistant } from "@/src/services/android/AndroidAssistant";
import type { WakeWordConfig, WakeWordEngine, WakeWordStatus } from "./WakeWordEngine.interface";

type ForegroundPauseExtension = typeof AndroidAssistant & {
  pauseForegroundListening?: () => Promise<{ ok: boolean; message?: string }>;
  resumeForegroundListening?: () => Promise<{ ok: boolean; message?: string }>;
};

export class NativeWakeWordEngine implements WakeWordEngine {
  readonly name = "Native Android Wake Word";

  private currentStatus: WakeWordStatus = "stopped";
  private listeners: Set<() => void> = new Set();
  private wakeWordSub: { remove: () => void } | null = null;
  private desiredEnabled = false;
  private paused = false;
  private lastConfig: WakeWordConfig | null = null;

  private ensureWakeWordSubscription(): void {
    if (this.wakeWordSub) return;
    this.wakeWordSub = AndroidAssistant.onWakeWordDetected(() => {
      if (!this.paused && this.desiredEnabled) {
        this.triggerDetection();
      }
    });
  }

  private removeWakeWordSubscription(): void {
    if (this.wakeWordSub) {
      try {
        this.wakeWordSub.remove();
      } catch {
        /* ignore */
      }
      this.wakeWordSub = null;
    }
  }

  getStatus(): WakeWordStatus {
    return this.currentStatus;
  }

  isAvailable(): boolean {
    return AndroidAssistant.isAvailable();
  }

  async start(config: WakeWordConfig): Promise<{ ok: boolean; reason?: string }> {
    const configUnchanged =
      this.lastConfig?.phrase === config.phrase &&
      this.lastConfig?.sensitivity === config.sensitivity;

    this.desiredEnabled = true;
    this.lastConfig = { ...config };

    if (this.currentStatus === "listening" && !this.paused && configUnchanged) {
      this.ensureWakeWordSubscription();
      return { ok: true };
    }

    try {
      this.ensureWakeWordSubscription();
      const res = await AndroidAssistant.startForegroundListening(config.phrase, config.sensitivity);
      if (res.ok) {
        this.paused = false;
        this.currentStatus = "listening";
        return { ok: true };
      }
      this.desiredEnabled = false;
      this.paused = false;
      this.currentStatus = "error";
      return { ok: false, reason: res.message || "Failed to start wake word detector." };
    } catch (e: any) {
      this.desiredEnabled = false;
      this.paused = false;
      this.currentStatus = "error";
      return { ok: false, reason: e?.message || "Wake-word startup failure." };
    }
  }

  async pause(): Promise<void> {
    if (!this.desiredEnabled || this.paused) return;
    this.paused = true;
    try {
      const assistant = AndroidAssistant as ForegroundPauseExtension;
      if (typeof assistant.pauseForegroundListening === "function") {
        await assistant.pauseForegroundListening();
      } else {
        await AndroidAssistant.stopForegroundListening();
      }
      if (this.desiredEnabled) {
        this.currentStatus = "paused";
      }
    } catch {
      /* ignore pause failures */
    }
  }

  async resume(): Promise<void> {
    if (!this.desiredEnabled || !this.paused) return;
    this.paused = false;
    try {
      this.ensureWakeWordSubscription();
      const assistant = AndroidAssistant as ForegroundPauseExtension;
      let res: { ok: boolean; message?: string } | undefined;
      if (typeof assistant.resumeForegroundListening === "function") {
        res = await assistant.resumeForegroundListening();
      } else if (this.lastConfig) {
        res = await AndroidAssistant.startForegroundListening(
          this.lastConfig.phrase,
          this.lastConfig.sensitivity
        );
      }
      if (res && !res.ok) {
        this.currentStatus = "error";
      } else if (this.desiredEnabled) {
        this.currentStatus = "listening";
      }
    } catch {
      if (this.desiredEnabled) {
        this.currentStatus = "error";
      }
    }
  }

  async stop(): Promise<void> {
    this.desiredEnabled = false;
    this.paused = false;
    this.removeWakeWordSubscription();
    try {
      await AndroidAssistant.stopForegroundListening();
    } catch {
      // ignore
    } finally {
      this.currentStatus = "stopped";
    }
  }

  onDetected(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  /** Triggers detection callbacks (called by native event listener or verification). */
  triggerDetection(): void {
    this.listeners.forEach((cb) => {
      try {
        cb();
      } catch (e) {
        console.warn("[WakeWordEngine] listener error", e);
      }
    });
  }
}

export const nativeWakeWordEngine = new NativeWakeWordEngine();
export default nativeWakeWordEngine;
