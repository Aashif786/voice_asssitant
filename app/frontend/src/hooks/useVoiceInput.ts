import { useCallback, useEffect, useRef, useState } from "react";

import { audioCapture } from "@/src/services/audio/ExpoAudioCapture";
import { speechRecognition, wakeWordEngine } from "@/src/services/voice";
import { useSettings } from "@/src/store/settings";

export type VoiceStatus = "idle" | "requesting_permission" | "preparing" | "listening" | "processing" | "error" | "unavailable";

/**
 * Robust, unified voice input pipeline for both VoiceOrb and Composer mic button:
 * - Independent model checking (zero auto-downloading)
 * - Safe permission requesting & revocation handling
 * - Cancellation/double-tap race guard via monotonic sessionIdRef
 * - Live partial transcription display
 * - Silence VAD auto-commit (1.8s)
 * - 20s listening safety timeout (prevents stuck mic sessions)
 * - Guaranteed audio & wake-word resource release
 */
export function useVoiceInput(onAutoCommit?: (text: string) => void) {
  const { settings } = useSettings();
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [partial, setPartial] = useState("");
  const [error, setError] = useState<string | null>(null);

  const latest = useRef("");
  const isListeningRef = useRef(false);
  const finalizingSessionRef = useRef<number | null>(null);
  const sessionIdRef = useRef(0);
  const mountedRef = useRef(true);
  const silenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxSessionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoCommitRef = useRef(onAutoCommit);

  useEffect(() => {
    autoCommitRef.current = onAutoCommit;
  }, [onAutoCommit]);

  const clearTimers = () => {
    if (silenceTimer.current) {
      clearTimeout(silenceTimer.current);
      silenceTimer.current = null;
    }
    if (maxSessionTimer.current) {
      clearTimeout(maxSessionTimer.current);
      maxSessionTimer.current = null;
    }
  };

  /** Stop listening and return the final transcript. */
  const stop = useCallback(async (): Promise<string> => {
    clearTimers();
    if (!isListeningRef.current) {
      return finalizingSessionRef.current !== null ? latest.current.trim() : "";
    }
    isListeningRef.current = false;
    const stopSid = sessionIdRef.current;
    finalizingSessionRef.current = stopSid;
    if (mountedRef.current) setStatus("processing");

    try {
      await speechRecognition.stop();
    } catch {
      /* ignore */
    } finally {
      if (finalizingSessionRef.current === stopSid) {
        finalizingSessionRef.current = null;
      }
      if (sessionIdRef.current === stopSid) {
        sessionIdRef.current++;
      }
      await wakeWordEngine.resume?.().catch(() => {});
    }

    const text = latest.current.trim();
    if (mountedRef.current) {
      setStatus("idle");
      setPartial("");
    }
    return text;
  }, []);

  const cancel = useCallback(async () => {
    clearTimers();
    finalizingSessionRef.current = null;
    sessionIdRef.current++;
    isListeningRef.current = false;
    try {
      await speechRecognition.cancel();
    } catch {
      /* ignore */
    } finally {
      await wakeWordEngine.resume?.().catch(() => {});
    }
    latest.current = "";
    if (mountedRef.current) {
      setPartial("");
      setStatus("idle");
      setError(null);
    }
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    mountedRef.current = true;
    const sidRef = sessionIdRef;
    return () => {
      mountedRef.current = false;
      finalizingSessionRef.current = null;
      sidRef.current++;
      clearTimers();
      if (isListeningRef.current) {
        isListeningRef.current = false;
        void speechRecognition.cancel().finally(() => {
          void wakeWordEngine.resume?.().catch(() => {});
        });
      }
    };
  }, []);

  const start = useCallback(async () => {
    const sid = ++sessionIdRef.current;
    clearTimers();
    if (isListeningRef.current) {
      isListeningRef.current = false;
      try {
        await speechRecognition.cancel();
      } catch {
        /* ignore */
      }
      if (!mountedRef.current || sid !== sessionIdRef.current) return;
    }

    setError(null);
    setPartial("");
    latest.current = "";

    // 1. Request mic permission
    setStatus("requesting_permission");
    let perm: any;
    try {
      perm = await audioCapture.requestPermission();
    } catch (e: any) {
      if (!mountedRef.current || sid !== sessionIdRef.current) return;
      setStatus("error");
      setError(e?.message ?? "Microphone access failed.");
      return;
    }

    if (!mountedRef.current || sid !== sessionIdRef.current) return;

    if (!perm.granted) {
      setStatus("error");
      setError(
        perm.canAskAgain
          ? "Microphone permission is needed to talk."
          : "Microphone permission is permanently denied. Please enable it in system settings."
      );
      return;
    }

    // 2. Prepare STT engine (loads model state & pauses wake word before opening mic)
    setStatus("preparing");
    await wakeWordEngine.pause?.().catch(() => {});
    if (!mountedRef.current || sid !== sessionIdRef.current) {
      await wakeWordEngine.resume?.().catch(() => {});
      return;
    }

    const lang = settings?.language || "English (US)";
    const res = await speechRecognition.start(lang, (e) => {
      const activeSession =
        mountedRef.current &&
        sid === sessionIdRef.current &&
        (isListeningRef.current || finalizingSessionRef.current === sid);
      if (!activeSession) return;

      const wasListening = isListeningRef.current;
      if (e.text) {
        latest.current = e.text;
        if (wasListening) {
          setPartial(e.text);
        }

        if (silenceTimer.current) {
          clearTimeout(silenceTimer.current);
          silenceTimer.current = null;
        }

        if (e.isFinal) {
          if (wasListening && autoCommitRef.current) {
            void stop().then((t) => {
              if (t && autoCommitRef.current) autoCommitRef.current(t);
            });
          }
        } else if (wasListening && autoCommitRef.current && !speechRecognition.name.includes("Whisper")) {
          // Streaming recognizers (Android SpeechRecognizer) emit fast partials; Whisper has built-in PCM RMS VAD
          silenceTimer.current = setTimeout(() => {
            if (mountedRef.current && isListeningRef.current && sid === sessionIdRef.current) {
              void stop().then((t) => {
                if (t && autoCommitRef.current) autoCommitRef.current(t);
              });
            }
          }, 1800);
        }
      } else if (e.isFinal && wasListening) {
        // VAD or engine ended cleanly without recognizable speech
        void stop();
      }
    });

    if (!mountedRef.current || sid !== sessionIdRef.current) {
      isListeningRef.current = false;
      await speechRecognition.cancel().catch(() => {});
      await wakeWordEngine.resume?.().catch(() => {});
      return;
    }

    if (!res.ok) {
      clearTimers();
      isListeningRef.current = false;
      await wakeWordEngine.resume?.().catch(() => {});
      const reason = res.reason ?? "Could not start microphone listening.";
      const isUnavailable = /not configured|not downloaded|unavailable/i.test(reason);
      setStatus(isUnavailable ? "unavailable" : "error");
      setError(reason);
      return;
    }

    // 3. Only transition to listening & arm safety timer AFTER speechRecognition.start resolves { ok: true }
    isListeningRef.current = true;
    setStatus("listening");

    // Safety timeout: auto-stop after 20s if user speaks continuously without stopping
    maxSessionTimer.current = setTimeout(() => {
      if (mountedRef.current && isListeningRef.current && sid === sessionIdRef.current) {
        void stop().then((t) => {
          if (t && autoCommitRef.current) autoCommitRef.current(t);
        });
      }
    }, 20000);
  }, [stop, settings?.language]);

  return {
    status,
    partial,
    error,
    modelProgress: null,
    start,
    stop,
    cancel,
  };
}
