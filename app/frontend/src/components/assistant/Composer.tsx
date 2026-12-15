import { forwardRef, type ElementRef } from "react";
import { Pressable, TextInput, View } from "react-native";

import { Icon } from "@/src/components/common/Icon";
import { makeStyles, useTheme } from "@/src/theme";

type Props = {
  value: string;
  onChangeText: (t: string) => void;
  onSend: () => void;
  onMic: () => void;
  isListening?: boolean;
  placeholder?: string;
  disabled?: boolean;
};

export type ComposerRef = ElementRef<typeof TextInput>;

/** Pill composer: text fallback + manual microphone entry point. */
export const Composer = forwardRef<ComposerRef, Props>(function Composer(
  { value, onChangeText, onSend, onMic, isListening = false, placeholder = "Ask anything…", disabled },
  ref
) {
  const s = useStyles();
  const { colors } = useTheme();
  const hasText = value.trim().length > 0;
  const isDisabled = Boolean(disabled);
  const micDisabled = isDisabled && !isListening;

  return (
    <View style={[s.pill, isListening && { borderColor: colors.info }]}>
      <TextInput
        ref={ref}
        value={value}
        onChangeText={onChangeText}
        placeholder={isListening ? "Listening… speak now" : placeholder}
        placeholderTextColor={isListening ? colors.info : colors.onSurfaceTertiary}
        style={s.input}
        onSubmitEditing={isDisabled ? undefined : onSend}
        returnKeyType="send"
        submitBehavior="blurAndSubmit"
        testID="composer-input"
        editable={!isDisabled && !isListening}
      />
      {hasText && !isListening ? (
        <Pressable
          onPress={onSend}
          disabled={isDisabled}
          testID="composer-send-button"
          accessibilityRole="button"
          accessibilityLabel="Send"
          accessibilityState={{ disabled: isDisabled }}
          style={({ pressed }) => [s.send, (pressed || isDisabled) && { opacity: 0.55 }]}
        >
          <Icon name="arrow-up" size={20} color={colors.onBrandPrimary} />
        </Pressable>
      ) : (
        <Pressable
          onPress={onMic}
          disabled={micDisabled}
          testID="composer-mic-button"
          accessibilityRole="button"
          accessibilityLabel={isListening ? "Stop listening and send" : "Speak"}
          accessibilityState={{ disabled: micDisabled }}
          style={({ pressed }) => [
            s.mic,
            isListening && { backgroundColor: colors.info },
            (pressed || micDisabled) && { opacity: 0.55 },
          ]}
        >
          <Icon
            name={isListening ? "stop" : "mic-outline"}
            size={22}
            color={isListening ? colors.onInfo : colors.onSurface}
          />
        </Pressable>
      )}
    </View>
  );
});

const useStyles = makeStyles((c) => ({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 60,
    borderRadius: 30,
    paddingLeft: 22,
    paddingRight: 8,
    backgroundColor: c.brandTertiary,
    borderWidth: 1,
    borderColor: c.brandSecondary,
  },
  input: { flex: 1, color: c.onSurface, fontSize: 16.5, paddingVertical: 14 },
  send: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: c.brandPrimary,
    alignItems: "center",
    justifyContent: "center",
  },
  mic: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.brandSecondary,
  },
}));
