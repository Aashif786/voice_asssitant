import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect, useIsFocused, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ElementRef } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "@/src/components/common/SafeKeyboard";
import Animated, { FadeIn, FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Composer } from "@/src/components/assistant/Composer";
import { VoiceOrb } from "@/src/components/assistant/VoiceOrb";
import { Icon } from "@/src/components/common/Icon";
import { useVoiceInput } from "@/src/hooks/useVoiceInput";
import { usesNativeTabs } from "@/src/navigation";
import { conversationRepository } from "@/src/services/storage/SQLiteService";
import { wakeWordEngine } from "@/src/services/voice";
import { useModels } from "@/src/store/models";
import { useSettings } from "@/src/store/settings";
import { makeStyles, useTheme } from "@/src/theme";
import type { AssistantState, Conversation } from "@/src/types";
import { formatRelative, greeting } from "@/src/utils/format";

const SUGGESTIONS = [
  "What time is it?",
  "Plan my day",
  "Remind me to call Rahul at 5 PM",
  "Open WhatsApp and send Aashif a hi message",
];

export default function AssistantHome() {
  const s = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const isFocused = useIsFocused();
  const { settings } = useSettings();
  const { selectedLlm, selectedStt, installed } = useModels();
  const [text, setText] = useState("");
  const [state, setState] = useState<AssistantState>("idle");
  const [recent, setRecent] = useState<Conversation | null>(null);
  const inputRef = useRef<ElementRef<typeof TextInput>>(null);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navigatingRef = useRef(false);
  const bottomChrome = usesNativeTabs ? insets.bottom : 0;

  const clearNavTimer = useCallback(() => {
    if (navTimerRef.current) {
      clearTimeout(navTimerRef.current);
      navTimerRef.current = null;
    }
    navigatingRef.current = false;
  }, []);

  useEffect(() => {
    return () => {
      clearNavTimer();
    };
  }, [clearNavTimer]);

  const ask = useCallback(
    (q: string, fromVoice = false) => {
      const t = q.trim();
      if (!t || navigatingRef.current) return;
      navigatingRef.current = true;
      setState("processing");
      setText("");
      navTimerRef.current = setTimeout(() => {
        navTimerRef.current = null;
        router.push({
          pathname: "/conversation/[id]",
          params: { id: "new", q: t, fromVoice: fromVoice ? "1" : "0", nonce: String(Date.now()) },
        });
      }, 220);
    },
    [router]
  );

  const handleVoiceCommit = useCallback(
    (spokenText: string) => {
      if (spokenText.trim()) {
        ask(spokenText, true);
      } else {
        setState("idle");
      }
    },
    [ask]
  );

  const voice = useVoiceInput(handleVoiceCommit);
  const voiceRef = useRef(voice);
  useEffect(() => {
    voiceRef.current = voice;
  }, [voice]);
  const isListening = voice.status === "listening";

  useFocusEffect(
    useCallback(() => {
      clearNavTimer();
      setState("idle");
      conversationRepository
        .listConversations()
        .then((l) => setRecent(l[0] ?? null))
        .catch(() => setRecent(null));
      return () => {
        clearNavTimer();
        void voiceRef.current.cancel();
      };
    }, [clearNavTimer])
  );

  const toggleListening = async () => {
    if (navigatingRef.current) return;
    if (voice.status === "listening") {
      const spoken = await voice.stop();
      if (spoken.trim()) {
        ask(spoken, true);
      } else {
        setState("idle");
      }
    } else {
      await voice.start();
    }
  };

  const displayState: AssistantState = isListening ? "listening" : voice.error ? "error" : state;

  const headline = isListening
    ? voice.partial || "Listening… speak now"
    : voice.error
    ? voice.error
    : state === "processing"
    ? "Thinking…"
    : `How can I help\nyou today?`;

  const wakeActive = settings.handsFreeEnabled && wakeWordEngine.isAvailable();
  const llmReady = Boolean(selectedLlm && (selectedLlm.execution !== "local" || installed.includes(selectedLlm.id)));
  const sttReady = Boolean(selectedStt && (selectedStt.execution !== "local" || installed.includes(selectedStt.id)));

  const modelStatusText = selectedLlm
    ? llmReady
      ? `${selectedLlm.name.split(" ").slice(0, 3).join(" ")} · ${
          selectedStt ? selectedStt.name.split(" ").slice(0, 2).join(" ") : "No STT"
        }`
      : `${selectedLlm.name.split(" ").slice(0, 2).join(" ")} (not installed)`
    : "No model — open Models";

  return (
    <View style={s.root}>
      <LinearGradient colors={["transparent", colors.glow]} style={s.bottomGlow} pointerEvents="none" />
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <View style={[s.top, { paddingTop: insets.top + 12 }]}>
          <View style={{ width: 44, flexShrink: 0 }} />
          <Pressable
            onPress={() => router.push("/models")}
            style={s.status}
            testID="assistant-status"
            accessibilityRole="button"
            accessibilityLabel="Open Model Manager"
          >
            <View
              style={[
                s.dot,
                { backgroundColor: llmReady && sttReady ? colors.success : colors.warning },
              ]}
            />
            <Text style={s.statusText} numberOfLines={1}>
              {modelStatusText}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => router.push("/hands-free")}
            style={s.wakeBtn}
            testID="wake-word-shortcut"
            accessibilityRole="button"
            accessibilityLabel="Hands-free settings"
          >
            <Icon name="ear-outline" size={19} color={colors.onSurface} />
            {settings.handsFreeEnabled ? (
              <View style={[s.wakeDot, { backgroundColor: wakeActive ? colors.success : colors.warning }]} />
            ) : null}
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <Pressable
            onPress={toggleListening}
            testID="voice-orb"
            accessibilityRole="button"
            accessibilityLabel={isListening ? "Stop listening" : "Talk to assistant"}
            style={s.orb}
          >
            <VoiceOrb state={displayState} size={230} paused={!isFocused} />
          </Pressable>
          <Animated.Text entering={FadeIn.delay(100)} style={s.hello} testID="greeting-text">
            {greeting()}
            {settings.name ? `, ${settings.name}` : ""}
          </Animated.Text>
          <Animated.Text
            entering={FadeInDown.delay(180)}
            style={[
              s.headline,
              isListening && { color: colors.accent },
              voice.error && { color: colors.warning, fontSize: 16, lineHeight: 22, paddingHorizontal: 20 },
            ]}
            numberOfLines={3}
          >
            {headline}
          </Animated.Text>

          <Pressable
            onPress={() => router.push("/hands-free")}
            style={s.handsFree}
            testID="hands-free-status"
            accessibilityRole="button"
          >
            {settings.handsFreeEnabled ? (
              wakeActive ? (
                <Text style={s.handsFreeText}>
                  Listening for <Text style={s.phrase}>&ldquo;{settings.wakePhrase}&rdquo;</Text>
                </Text>
              ) : (
                <Text style={s.handsFreeText}>Enabled · engine not installed</Text>
              )
            ) : (
              <Text style={s.handsFreeText}>Hands-free off</Text>
            )}
            <Icon name="chevron-forward" size={14} color={colors.muted} />
          </Pressable>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={s.chipsRow}
            contentContainerStyle={s.chips}
            keyboardShouldPersistTaps="handled"
          >
            {SUGGESTIONS.map((q, i) => (
              <Pressable
                key={q}
                onPress={() => ask(q)}
                style={({ pressed }) => [s.chip, pressed && { opacity: 0.7 }]}
                testID={`suggestion-chip-${i}`}
              >
                <Text style={s.chipText}>{q}</Text>
              </Pressable>
            ))}
          </ScrollView>

          {recent ? (
            <Pressable
              onPress={() => router.push({ pathname: "/conversation/[id]", params: { id: recent.id } })}
              style={s.recent}
              testID="recent-conversation"
            >
              <View style={{ flex: 1 }}>
                <Text style={s.recentKicker}>Continue · {formatRelative(recent.updatedAt)}</Text>
                <Text style={s.recentTitle} numberOfLines={1}>
                  {recent.title}
                </Text>
                <Text style={s.recentPreview} numberOfLines={1}>
                  {recent.lastMessage}
                </Text>
              </View>
              <Icon name="arrow-forward" size={18} color={colors.onSurfaceTertiary} />
            </Pressable>
          ) : null}
        </ScrollView>

        <View style={[s.composer, { paddingBottom: bottomChrome + 12 }]}>
          <Composer
            ref={inputRef}
            value={text}
            onChangeText={setText}
            onSend={() => ask(text)}
            onMic={toggleListening}
            isListening={isListening}
            disabled={state === "processing"}
            placeholder={isListening ? "Listening… speak now" : "Ask anything…"}
          />
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  root: { flex: 1, backgroundColor: c.surface },
  bottomGlow: { position: "absolute", left: 0, right: 0, bottom: 0, height: 320, opacity: 0.55 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 16, gap: 8 },
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: c.border,
    flexShrink: 1,
    minWidth: 0,
  },
  dot: { width: 7, height: 7, borderRadius: 4, flexShrink: 0 },
  statusText: { color: c.onSurfaceTertiary, fontSize: 13, fontWeight: "500", flexShrink: 1 },
  wakeBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: c.borderStrong,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  wakeDot: { position: "absolute", top: 9, right: 10, width: 7, height: 7, borderRadius: 4 },
  scroll: { alignItems: "center", paddingTop: 16, paddingBottom: 16 },
  orb: { marginBottom: 20 },
  hello: { color: c.onSurfaceTertiary, fontSize: 17, marginBottom: 10 },
  headline: {
    color: c.onSurface,
    fontSize: 34,
    lineHeight: 40,
    fontWeight: "600",
    letterSpacing: -1,
    textAlign: "center",
  },
  handsFree: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 18, minHeight: 44, paddingHorizontal: 12 },
  handsFreeText: { color: c.muted, fontSize: 13.5 },
  phrase: { color: c.onBrandTertiary, fontWeight: "600" },
  chipsRow: { height: 56, flexGrow: 0, alignSelf: "stretch", marginTop: 8 },
  chips: { gap: 8, paddingHorizontal: 20, alignItems: "center" },
  chip: {
    height: 36,
    flexShrink: 0,
    borderRadius: 18,
    paddingHorizontal: 14,
    justifyContent: "center",
    backgroundColor: c.surfaceTertiary,
  },
  chipText: { color: c.onSurfaceSecondary, fontSize: 13.5 },
  recent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    alignSelf: "stretch",
    marginHorizontal: 20,
    marginTop: 16,
    paddingVertical: 14,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: c.divider,
  },
  recentKicker: { color: c.muted, fontSize: 11.5, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" },
  recentTitle: { color: c.onSurface, fontSize: 15.5, fontWeight: "600", marginTop: 3 },
  recentPreview: { color: c.onSurfaceTertiary, fontSize: 13.5, marginTop: 2 },
  composer: { paddingHorizontal: 20, paddingTop: 8 },
}));
