import { useEffect, useRef } from "react";
import { ActivityIndicator, AppState, Linking, Text, View } from "react-native";

import { Sheet, SheetButton } from "@/src/components/common/Sheet";
import { useMicPermission } from "@/src/hooks/useMicPermission";
import { useVoiceInput } from "@/src/hooks/useVoiceInput";
import { makeStyles, useTheme } from "@/src/theme";

/**
 * Real on-device voice capture. Records nothing to the cloud: audio is transcribed locally
 * by Whisper and the final text is handed back via onResult.
 */
export function MicSheet({
  visible,
  onClose,
  onUseKeyboard,
  onResult,
}: {
  visible: boolean;
  onClose: () => void;
  onUseKeyboard?: () => void;
  onResult?: (text: string) => void;
}) {
  const s = useStyles();
  const { colors } = useTheme();
  const { perm, refresh } = useMicPermission();
  const voice = useVoiceInput();
  const { cancel: cancelVoice } = voice;
  const wasVisibleRef = useRef(false);

  useEffect(() => {
    if (visible) {
      wasVisibleRef.current = true;
      void refresh();
    } else if (wasVisibleRef.current) {
      wasVisibleRef.current = false;
      void cancelVoice();
    }
  }, [visible, refresh, cancelVoice]);

  useEffect(() => {
    if (!visible) return;
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        void refresh();
      }
    });
    return () => sub.remove();
  }, [visible, refresh]);

  const close = () => {
    wasVisibleRef.current = false;
    void cancelVoice();
    onClose();
  };

  const stopAndSend = async () => {
    wasVisibleRef.current = false;
    const text = await voice.stop();
    onClose();
    if (text) {
      onResult?.(text);
    } else {
      onUseKeyboard?.();
    }
  };

  const fallbackButton = onUseKeyboard ? (
    <SheetButton
      label="Type instead"
      tone="ghost"
      testID="mic-sheet-use-keyboard"
      onPress={() => {
        close();
        onUseKeyboard();
      }}
    />
  ) : (
    <SheetButton label="Close" tone="ghost" testID="mic-sheet-close" onPress={close} />
  );

  let body;
  if (!perm) {
    body = <ActivityIndicator color={colors.accent} />;
  } else if (perm.granted === false && !perm.canAskAgain) {
    body = (
      <>
        <Text style={s.text} testID="mic-sheet-blocked-text">
          Microphone access is blocked. Turn it on in system settings{onUseKeyboard ? ", or type instead" : ""}.
        </Text>
        <SheetButton label="Open Settings" testID="mic-sheet-open-settings" onPress={() => void Linking.openSettings()} />
        {fallbackButton}
      </>
    );
  } else if (voice.status === "unavailable") {
    body = (
      <>
        <Text style={s.text} testID="mic-sheet-unavailable">
          {voice.error}
        </Text>
        {fallbackButton}
      </>
    );
  } else if (voice.status === "requesting_permission") {
    body = (
      <View style={s.center}>
        <ActivityIndicator color={colors.accent} />
        <Text style={s.text} testID="mic-sheet-requesting-permission">
          Requesting microphone permission…
        </Text>
      </View>
    );
  } else if (voice.status === "preparing") {
    body = (
      <View style={s.center}>
        <ActivityIndicator color={colors.accent} />
        <Text style={s.text}>
          Downloading the on-device speech model… {Math.round((voice.modelProgress ?? 0) * 100)}%
        </Text>
        <Text style={s.hint}>One-time download. After this, speech works fully offline.</Text>
      </View>
    );
  } else if (voice.status === "processing") {
    body = (
      <View style={s.center}>
        <ActivityIndicator color={colors.accent} />
        <Text style={s.text} testID="mic-sheet-processing">
          Finishing transcription…
        </Text>
      </View>
    );
  } else if (voice.status === "listening") {
    body = (
      <>
        <View style={s.listening}>
          <View style={[s.pulse, { backgroundColor: colors.accent }]} />
          <Text style={s.text} numberOfLines={4}>
            {voice.partial || "Listening… speak now."}
          </Text>
        </View>
        <SheetButton label={onResult ? "Stop & send" : "Stop"} testID="mic-sheet-stop" onPress={stopAndSend} />
        <SheetButton label="Cancel" tone="ghost" testID="mic-sheet-cancel-listening" onPress={close} />
      </>
    );
  } else if (voice.status === "error") {
    body = (
      <>
        <Text style={[s.text, { color: colors.error }]} testID="mic-sheet-error">
          {voice.error}
        </Text>
        <SheetButton label="Try again" testID="mic-sheet-retry" onPress={() => void voice.start()} />
        {fallbackButton}
      </>
    );
  } else {
    body = (
      <>
        <Text style={s.text} testID="mic-sheet-idle">
          Tap to talk. Your voice is transcribed on-device and never uploaded.
        </Text>
        <SheetButton label="Start listening" testID="mic-sheet-start" onPress={() => void voice.start()} />
        {fallbackButton}
      </>
    );
  }

  return (
    <Sheet visible={visible} onClose={close} title="Voice input" testID="mic-sheet">
      <View style={s.wrap}>{body}</View>
    </Sheet>
  );
}

const useStyles = makeStyles((c) => ({
  wrap: { gap: 14 },
  center: { alignItems: "center", gap: 12, paddingVertical: 8 },
  text: { color: c.onSurfaceTertiary, fontSize: 15, lineHeight: 22 },
  hint: { color: c.muted, fontSize: 12.5, lineHeight: 18, textAlign: "center" },
  listening: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60 },
  pulse: { width: 12, height: 12, borderRadius: 6 },
}));
