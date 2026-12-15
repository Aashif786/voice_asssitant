import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ElementRef } from "react";
import { FlatList, type NativeScrollEvent, type NativeSyntheticEvent, Pressable, Text, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "@/src/components/common/SafeKeyboard";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Composer } from "@/src/components/assistant/Composer";
import { VoiceOrb } from "@/src/components/assistant/VoiceOrb";
import { Icon } from "@/src/components/common/Icon";
import { CircleButton, ScreenHeader } from "@/src/components/common/ScreenHeader";
import { MessageItem } from "@/src/components/conversation/MessageItem";
import { useConversation } from "@/src/hooks/useConversation";
import { useVoiceInput } from "@/src/hooks/useVoiceInput";
import { useSettings } from "@/src/store/settings";
import { makeStyles, useTheme } from "@/src/theme";
import type { AssistantState } from "@/src/types";

const STATE_LABEL: Partial<Record<AssistantState, string>> = {
  listening: "Listening… speak now",
  processing: "Thinking on-device…",
  executing: "Running action…",
  speaking: "Speaking…",
  error: "Something went wrong. Try again.",
};
const STARTERS = ["Summarize notes", "Plan my day", "Set reminder", "Draft reply"];

function ConversationSession({
  id,
  q,
  fromVoice,
  nonce,
  onStartNew,
}: {
  id: string;
  q?: string;
  fromVoice?: string;
  nonce?: string;
  onStartNew: () => void;
}) {
  const s = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const { settings } = useSettings();
  const c = useConversation(id === "new" ? null : id);
  const [text, setText] = useState("");
  const listRef = useRef<FlatList>(null);
  const inputRef = useRef<ElementRef<typeof TextInput>>(null);
  const sentInitial = useRef(false);
  const lastInitialKeyRef = useRef<string>("");
  const lastVoiceKeyRef = useRef<string>("");
  const nearBottomRef = useRef(true);
  const prevMsgCountRef = useRef(0);
  const prevLastContentLenRef = useRef(0);

  const handleVoiceCommit = useCallback(
    (spokenText: string) => {
      if (spokenText.trim()) {
        c.send(spokenText.trim(), { isVoice: true });
      }
    },
    [c]
  );

  const voice = useVoiceInput(handleVoiceCommit);
  const isListening = voice.status === "listening";

  const initialKey = `${id}|${q ?? ""}|${nonce ?? ""}`;

  useEffect(() => {
    sentInitial.current = false;
  }, [id, q, nonce]);

  useEffect(() => {
    if (q && !sentInitial.current && !c.loading && lastInitialKeyRef.current !== initialKey) {
      lastInitialKeyRef.current = initialKey;
      sentInitial.current = true;
      c.send(q, { isVoice: fromVoice === "1" });
    }
  }, [q, fromVoice, c, initialKey]);

  // Auto-start voice capture when opened via hands-free wake word (fromVoice === "1" without q)
  useEffect(() => {
    if (!q && fromVoice === "1" && !c.loading && lastVoiceKeyRef.current !== initialKey) {
      lastVoiceKeyRef.current = initialKey;
      if (voice.status === "idle" && c.state === "idle") {
        void voice.start();
      }
    }
  }, [q, fromVoice, c.loading, c.state, initialKey, voice]);

  // Auto-scroll only when near bottom and messages/content grow
  useEffect(() => {
    const count = c.messages.length;
    const lastContentLen = count > 0 ? c.messages[count - 1].content.length : 0;
    const grew = count > prevMsgCountRef.current || lastContentLen > prevLastContentLenRef.current;
    prevMsgCountRef.current = count;
    prevLastContentLenRef.current = lastContentLen;

    if (grew && nearBottomRef.current) {
      listRef.current?.scrollToEnd({ animated: true });
    }
  }, [c.messages]);

  const handleScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    nearBottomRef.current = layoutMeasurement.height + contentOffset.y >= contentSize.height - 80;
  }, []);

  const submit = () => {
    const t = text.trim();
    if (t) {
      setText("");
      nearBottomRef.current = true;
      c.send(t, { isVoice: false });
    }
  };

  const toggleListening = async () => {
    if (voice.status === "listening") {
      const spoken = await voice.stop();
      if (spoken.trim()) {
        nearBottomRef.current = true;
        c.send(spoken.trim(), { isVoice: true });
      }
    } else {
      await voice.start();
    }
  };

  const displayState: AssistantState = isListening ? "listening" : voice.error ? "error" : c.state;
  const hasError = c.state === "error" || Boolean(voice.error);
  const label = isListening
    ? voice.partial
      ? `Listening: "${voice.partial}"`
      : "Listening… speak now"
    : voice.error
    ? voice.error
    : STATE_LABEL[c.state];
  const empty = !c.loading && c.messages.length === 0 && !q;

  const headerIconColor = hasError
    ? colors.error
    : isListening || c.state === "speaking"
    ? colors.accent
    : c.state === "executing"
    ? colors.warning
    : colors.brandPrimary;

  return (
    <View style={s.root} testID="conversation-screen">
      <ScreenHeader
        center={
          <View style={s.titleRow}>
            <Icon name="sparkles" size={16} color={headerIconColor} />
            <Text style={s.title} numberOfLines={1} testID="conversation-title">
              {empty ? "Chat with Assistant" : c.title}
            </Text>
          </View>
        }
        right={
          <CircleButton
            icon="create-outline"
            label="New conversation"
            testID="new-conversation-button"
            onPress={onStartNew}
          />
        }
      />
      <KeyboardAvoidingView style={{ flex: 1 }}>
        {empty ? (
          <View style={s.empty} testID="conversation-empty">
            <Pressable
              onPress={toggleListening}
              accessibilityRole="button"
              accessibilityLabel={isListening ? "Stop listening" : "Start speaking"}
            >
              <VoiceOrb state={displayState} size={190} paused={!isFocused} />
            </Pressable>
            <Text style={s.hi}>Hi{settings.name ? `, ${settings.name}` : ""}</Text>
            <Text style={s.start}>{isListening ? voice.partial || "Listening to your voice…" : "Where should we start?"}</Text>
            <View style={s.starters}>
              {STARTERS.map((t, i) => (
                <Pressable key={t} onPress={() => c.send(t)} style={s.starter} testID={`starter-chip-${i}`}>
                  <Text style={s.starterText}>{t}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : (
          <FlatList
            ref={listRef}
            data={c.messages}
            keyExtractor={(m) => m.id}
            contentContainerStyle={s.list}
            onScroll={handleScroll}
            scrollEventThrottle={100}
            onContentSizeChange={() => {
              if (nearBottomRef.current) {
                listRef.current?.scrollToEnd({ animated: true });
              }
            }}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => (
              <MessageItem
                m={item}
                speaking={c.speakingId === item.id}
                onSpeak={() => c.speak(item)}
                onStop={c.stopSpeaking}
                onResolve={(ok) => c.resolveTool(item.id, ok)}
              />
            )}
          />
        )}
        {label ? (
          <View style={s.stateBar} testID="assistant-state-indicator">
            <Text
              style={[s.stateText, hasError && { color: colors.error }, isListening && { color: colors.accent }]}
              numberOfLines={2}
            >
              {label}
            </Text>
            {c.state === "speaking" ? (
              <Pressable onPress={c.stopSpeaking} style={s.stop} testID="stop-speaking-button" accessibilityRole="button">
                <Icon name="stop" size={14} color={colors.onSurface} />
                <Text style={s.stopText}>Stop</Text>
              </Pressable>
            ) : null}
            {isListening ? (
              <Pressable onPress={toggleListening} style={s.stop} testID="stop-listening-button" accessibilityRole="button">
                <Icon name="checkmark" size={14} color={colors.onSurface} />
                <Text style={s.stopText}>Done</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        <View style={[s.composer, { paddingBottom: insets.bottom + 12 }]}>
          <Composer
            ref={inputRef}
            value={text}
            onChangeText={setText}
            onSend={submit}
            onMic={toggleListening}
            isListening={isListening}
            placeholder={isListening ? "Listening… speak now" : "Ask me anything…"}
            disabled={c.state === "processing" || c.state === "executing"}
          />
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

export default function ConversationScreen() {
  const router = useRouter();
  const { id = "new", q, fromVoice, nonce } = useLocalSearchParams<{
    id: string;
    q?: string;
    fromVoice?: string;
    nonce?: string;
  }>();
  const [resetCount, setResetCount] = useState(0);

  const handleStartNew = useCallback(() => {
    const nextNonce = String(Date.now());
    setResetCount((n) => n + 1);
    router.replace({ pathname: "/conversation/[id]", params: { id: "new", nonce: nextNonce } });
  }, [router]);

  const sessionKey = `${id}-${resetCount}`;

  return (
    <ConversationSession
      key={sessionKey}
      id={id}
      q={q}
      fromVoice={fromVoice}
      nonce={nonce}
      onStartNew={handleStartNew}
    />
  );
}

const useStyles = makeStyles((c) => ({
  root: { flex: 1, backgroundColor: c.surface },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: "100%" },
  title: { color: c.onSurface, fontSize: 16.5, fontWeight: "600", flexShrink: 1 },
  list: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24 },
  hi: { color: c.onSurfaceTertiary, fontSize: 16, marginTop: 20 },
  start: { color: c.onSurface, fontSize: 26, fontWeight: "600", letterSpacing: -0.6, marginTop: 6 },
  starters: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8, marginTop: 22 },
  starter: { height: 36, borderRadius: 18, paddingHorizontal: 14, justifyContent: "center", backgroundColor: c.surfaceTertiary },
  starterText: { color: c.onSurfaceSecondary, fontSize: 13.5 },
  stateBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 22,
    minHeight: 40,
    paddingVertical: 4,
    gap: 10,
  },
  stateText: { flex: 1, color: c.accent, fontSize: 13, fontWeight: "500" },
  stop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: c.surfaceTertiary,
    flexShrink: 0,
  },
  stopText: { color: c.onSurface, fontSize: 13, fontWeight: "600" },
  composer: { paddingHorizontal: 16, paddingTop: 6 },
}));
