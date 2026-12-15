import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { OptionSheet, type OptionPicker } from "@/src/components/common/OptionSheet";
import { Row, Section } from "@/src/components/common/Row";
import { Sheet, SheetButton } from "@/src/components/common/Sheet";
import { APP_VERSION } from "@/src/constants/capabilities";
import { usesNativeTabs } from "@/src/navigation";
import { conversationRepository } from "@/src/services/storage/SQLiteService";
import { useModels } from "@/src/store/models";
import { useSettings, type Settings } from "@/src/store/settings";
import { makeStyles, useTheme } from "@/src/theme";

const RECOGNITION_LANGUAGES = [
  "English (US)",
  "English (India)",
  "Hindi",
  "Spanish",
  "German",
  "French",
];

export default function SettingsScreen() {
  const s = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { settings, update } = useSettings();
  const { selectedLlm, selectedStt } = useModels();
  const [picker, setPicker] = useState<OptionPicker<any> | null>(null);
  const [sheet, setSheet] = useState<null | "clear" | "name" | "privacy">(null);
  const [name, setName] = useState(settings.name);
  const [conversationCount, setConversationCount] = useState<number | null>(null);
  const [clearError, setClearError] = useState<string | null>(null);

  const loadConversationCount = useCallback(async () => {
    try {
      const list = await conversationRepository.listConversations();
      setConversationCount(list.length);
    } catch {
      setConversationCount(null);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadConversationCount();
    }, [loadConversationCount])
  );

  const pick = <K extends keyof Settings>(key: K, title: string, options: { label: string; value: Settings[K]; note?: string }[]) =>
    setPicker({ title, options, current: settings[key], onPick: (v: Settings[K]) => update({ [key]: v } as Partial<Settings>) });

  const handleClearHistory = async () => {
    setClearError(null);
    try {
      await conversationRepository.clearAll();
      setConversationCount(0);
      setSheet(null);
    } catch {
      setClearError("Failed to clear conversation history. Please try again.");
    }
  };

  return (
    <View style={s.root}>
      {/* Fixed header leaves space for the floating hamburger button without overlapping scrolled sections */}
      <View style={[s.header, { paddingTop: insets.top + 12 }]}>
        <View style={{ width: 48 }} />
        <Text style={s.title}>Settings</Text>
      </View>

      <ScrollView
        contentContainerStyle={[
          s.content,
          { paddingTop: 8, paddingBottom: (usesNativeTabs ? insets.bottom : 0) + 24 },
        ]}
      >
        {/* 1. Profile & Speech */}
        <Section title="Profile & Speech">
          <Row
            icon="person-circle-outline"
            title="Your name"
            value={settings.name || "Not set"}
            onPress={() => {
              setName(settings.name);
              setSheet("name");
            }}
            testID="settings-name"
          />
          <Row
            icon="language-outline"
            title="Recognition language"
            value={settings.language}
            onPress={() =>
              pick(
                "language",
                "Recognition language",
                RECOGNITION_LANGUAGES.map((l) => ({ label: l, value: l }))
              )
            }
            testID="settings-language"
          />
          <Row
            icon="person-outline"
            title="Assistant voice"
            value={settings.voice}
            onPress={() =>
              pick(
                "voice",
                "Assistant voice",
                ["Aria · neutral", "Leo · warm", "Nova · bright"].map((l) => ({
                  label: l,
                  value: l,
                  note: "Uses your device's text-to-speech voice",
                }))
              )
            }
            testID="settings-voice"
          />
          <Row
            icon="speedometer-outline"
            title="Speech speed"
            value={`${settings.speechRate}×`}
            onPress={() =>
              pick(
                "speechRate",
                "Speech speed",
                [0.75, 1, 1.25, 1.5].map((v) => ({ label: `${v}×`, value: v }))
              )
            }
            testID="settings-speech-rate"
          />
          <Row
            icon="volume-high-outline"
            title="Auto-play responses"
            subtitle="Speak replies aloud using on-device TTS"
            switchValue={settings.autoPlayback}
            onSwitch={(v) => update({ autoPlayback: v })}
            last
            testID="settings-auto-playback"
          />
        </Section>

        {/* 2. Hands-Free & Voice Security */}
        <Section
          title="Hands-Free & Voice Security"
          footer="Configure always-on wake-word listening and owner-only biometric speaker verification."
        >
          <Row
            icon="ear-outline"
            title="Hands-free & wake word"
            subtitle={`Phrase: "${settings.wakePhrase}" · Sensitivity: ${settings.wakeSensitivity}`}
            value={settings.handsFreeEnabled ? `On · "${settings.wakePhrase}"` : "Off"}
            onPress={() => router.push("/hands-free")}
            testID="settings-hands-free"
          />
          <Row
            icon="shield-checkmark-outline"
            title="Voice security"
            value={settings.voiceEnrolled ? "Enrolled" : "Setup needed"}
            subtitle={`Owner-only: ${settings.ownerOnlyMode ? "On" : "Off"} · ${
              settings.voiceEnrolled ? "Keystore encrypted" : "Enroll your voice profile"
            }`}
            onPress={() => router.push("/voice-security" as any)}
            last
            testID="settings-voice-security"
          />
        </Section>

        {/* 3. AI Models & Inference */}
        <Section title="AI Models & Inference">
          <Row
            icon="hardware-chip-outline"
            title="Reasoning model (LLM)"
            subtitle={selectedLlm ? `${selectedLlm.quantization} · ${selectedLlm.params}` : "No model selected · Tap to choose"}
            value={selectedLlm?.name.split(" ").slice(0, 3).join(" ") ?? "None selected"}
            onPress={() => router.push("/models?tab=llm" as any)}
            testID="settings-active-llm"
          />
          <Row
            icon="mic-circle-outline"
            title="Speech model (STT)"
            subtitle={selectedStt ? `${selectedStt.quantization} · ${selectedStt.params}` : "No STT selected · Tap to choose"}
            value={selectedStt?.name.split(" ").slice(0, 2).join(" ") ?? "No STT configured"}
            onPress={() => router.push("/models?tab=stt" as any)}
            testID="settings-active-stt"
          />
          <Row
            icon="thermometer-outline"
            title="Temperature"
            value={String(settings.temperature)}
            onPress={() =>
              pick(
                "temperature",
                "Temperature",
                [0.2, 0.5, 0.7, 1].map((v) => ({ label: String(v), value: v }))
              )
            }
            testID="settings-temperature"
          />
          <Row
            icon="layers-outline"
            title="Context length"
            value={`${settings.contextLength}`}
            onPress={() =>
              pick(
                "contextLength",
                "Context length",
                [1024, 2048, 4096].map((v) => ({ label: `${v} tokens`, value: v }))
              )
            }
            last
            testID="settings-context"
          />
        </Section>

        {/* 4. Device & Permissions */}
        <Section title="Device & Permissions">
          <Row
            icon="call-outline"
            title="Calling mode"
            value={settings.callMode === "direct" ? "Direct call" : "Safe dialer"}
            subtitle={settings.callMode === "direct" ? "Places phone calls directly" : "Pre-fills number in Android dialer"}
            onPress={() =>
              pick("callMode", "Calling mode", [
                { label: "Safe dialer (Recommended)", value: "dialer", note: "Opens Android dialer for one-tap confirmation" },
                { label: "Direct call", value: "direct", note: "Places calls immediately (requires permission)" },
              ])
            }
            testID="settings-call-mode"
          />
          <Row
            icon="shield-outline"
            title="Permissions & system access"
            subtitle="Microphone, contacts, phone, notifications"
            onPress={() => router.push("/device-access" as any)}
            last
            testID="settings-device-access"
          />
        </Section>

        {/* 5. Data & Privacy */}
        <Section title="Data & Privacy" footer="All processing happens on-device. No data leaves your phone.">
          <Row
            icon="shield-checkmark-outline"
            title="Local processing"
            onPress={() => setSheet("privacy")}
            testID="settings-local-processing"
          />
          <Row
            icon="time-outline"
            title="Keep conversations"
            value={{ forever: "Forever", "30d": "30 days", "7d": "7 days" }[settings.conversationRetention]}
            onPress={() =>
              pick("conversationRetention", "Keep conversations", [
                { label: "Forever", value: "forever" },
                { label: "30 days", value: "30d", note: "Older chats removed on launch" },
                { label: "7 days", value: "7d", note: "Older chats removed on launch" },
              ])
            }
            testID="settings-conversation-retention"
          />
          <Row
            icon="trash-outline"
            title="Clear conversation history"
            subtitle={
              conversationCount === 0
                ? "No conversations stored on this device"
                : "Permanently remove all saved chats"
            }
            value={
              conversationCount === null
                ? undefined
                : conversationCount === 0
                ? "Empty"
                : `${conversationCount} saved`
            }
            danger
            onPress={() => {
              setClearError(null);
              setSheet("clear");
            }}
            last
            testID="settings-clear-history"
          />
        </Section>

        {/* 6. App & Diagnostics */}
        <Section title="App & Diagnostics">
          <Row
            icon="contrast-outline"
            title="Appearance"
            value={{ system: "System", dark: "Dark", light: "Light" }[settings.theme]}
            onPress={() =>
              pick("theme", "Appearance", [
                { label: "Dark", value: "dark" },
                { label: "Light", value: "light" },
                { label: "System", value: "system" },
              ])
            }
            testID="settings-theme"
          />
          <Row
            icon="pulse-outline"
            title="Diagnostics & capabilities"
            onPress={() => router.push("/diagnostics")}
            testID="settings-diagnostics"
          />
          <Row
            icon="information-circle-outline"
            title="Version"
            value={APP_VERSION}
            last
            testID="settings-version"
          />
        </Section>
      </ScrollView>

      <OptionSheet picker={picker} onClose={() => setPicker(null)} />
      <Sheet visible={sheet === "clear"} onClose={() => setSheet(null)} title="Clear all conversations?" testID="clear-history-sheet">
        <Text style={s.sheetText}>
          {conversationCount === 0
            ? "There are currently no conversations stored on this device."
            : "Every conversation and message stored on this device will be permanently deleted."}
        </Text>
        {clearError ? <Text style={s.errorText}>{clearError}</Text> : null}
        <SheetButton label="Clear history" tone="danger" testID="clear-history-confirm" onPress={handleClearHistory} />
        <SheetButton label="Cancel" tone="ghost" testID="clear-history-cancel" onPress={() => setSheet(null)} />
      </Sheet>
      <Sheet visible={sheet === "name"} onClose={() => setSheet(null)} title="Your name" testID="name-sheet">
        <TextInput value={name} onChangeText={setName} placeholder="Used in greetings" placeholderTextColor={colors.muted} style={s.input} autoFocus maxLength={30} testID="name-input" />
        <SheetButton label="Save" testID="name-save-button" onPress={() => { update({ name: name.trim() }); setSheet(null); }} />
      </Sheet>
      <Sheet visible={sheet === "privacy"} onClose={() => setSheet(null)} title="Local processing" testID="privacy-sheet">
        <Text style={s.sheetText}>Conversations are stored in a local database on this device. No cloud AI is used, audio is never uploaded, and nothing is synced. Online search, when it arrives, will always ask first. The microphone is only used after you tap it or explicitly enable hands-free mode.</Text>
        <SheetButton label="Got it" testID="privacy-close" onPress={() => setSheet(null)} />
      </Sheet>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  root: { flex: 1, backgroundColor: c.surface },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingBottom: 12,
    backgroundColor: c.surface,
    minHeight: 56,
  },
  content: { paddingHorizontal: 20 },
  title: { color: c.onSurface, fontSize: 30, fontWeight: "700", letterSpacing: -0.8 },
  sheetText: { color: c.onSurfaceTertiary, fontSize: 15, lineHeight: 22 },
  errorText: { color: c.error, fontSize: 13.5, lineHeight: 19 },
  input: { height: 52, borderRadius: 14, backgroundColor: c.surfaceTertiary, color: c.onSurface, paddingHorizontal: 16, fontSize: 16, borderWidth: 1, borderColor: c.border },
}));
