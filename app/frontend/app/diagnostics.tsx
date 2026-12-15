import * as Device from "expo-device";
import { useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { VoiceOrb } from "@/src/components/assistant/VoiceOrb";
import { CapabilityStatus } from "@/src/components/common/CapabilityStatus";
import { Row, Section } from "@/src/components/common/Row";
import { ScreenHeader } from "@/src/components/common/ScreenHeader";
import { CAPABILITIES } from "@/src/constants/capabilities";
import { useMicPermission } from "@/src/hooks/useMicPermission";
import { AndroidAssistant } from "@/src/services/android/AndroidAssistant";
import { modelService } from "@/src/services/models/ModelService";
import { isExpoGo, nativeInference } from "@/src/services/native";
import { NetworkService, type NetworkInfo } from "@/src/services/network/NetworkService";
import { conversationRepository } from "@/src/services/storage/SQLiteService";
import { speechRecognition, speechSynthesis, wakeWordEngine } from "@/src/services/voice";
import { useModels } from "@/src/store/models";
import { makeStyles } from "@/src/theme";
import type { AssistantState } from "@/src/types";
import { formatGB } from "@/src/utils/format";

const STATES: AssistantState[] = ["idle", "wake", "listening", "processing", "executing", "speaking", "error"];

export default function DiagnosticsScreen() {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const { perm } = useMicPermission();
  const { selectedLlm, selectedStt } = useModels();
  const [net, setNet] = useState<NetworkInfo | null>(null);
  const [systemAvailable, setSystemAvailable] = useState(false);
  const [preview, setPreview] = useState<AssistantState>("idle");
  const free = modelService.availableBytes();

  useEffect(() => {
    void NetworkService.get().then(setNet);
    void AndroidAssistant.isSystemSpeechAvailable()
      .then(setSystemAvailable)
      .catch(() => setSystemAvailable(false));
  }, []);

  const wakeAvailable = wakeWordEngine.isAvailable();
  const wakeStatus = wakeWordEngine.getStatus();
  const sttRuntimeAvailable =
    nativeInference.whisperAvailable || systemAvailable || speechRecognition.isAvailable();
  const llmRuntimeAvailable = nativeInference.llamaAvailable;

  return (
    <View style={s.root}>
      <ScreenHeader title="Diagnostics" />
      <ScrollView contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 24 }]}>
        <Section title="Device">
          <Row title="Platform" value={Platform.OS} testID="diag-platform" />
          <Row title={Platform.OS === "android" ? "Android version" : "OS version"} value={Device.osVersion ?? String(Platform.Version ?? "n/a")} testID="diag-os-version" />
          <Row title="Device" value={Device.modelName ?? "Unknown"} testID="diag-device" />
          <Row title="Network" value={net ? (net.connected === null ? "Unknown" : net.connected ? `Online · ${net.type}` : "Offline") : "Checking…"} testID="diag-network" />
          <Row title="Free storage" value={free ? formatGB(free) : "Unavailable here"} last testID="diag-storage" />
        </Section>

        <Section title="Voice pipeline" footer="Working = available in this build. Native pending = requires an Android development or release build.">
          <Row
            title="Microphone permission"
            value={perm ? (perm.granted ? "Granted" : perm.canAskAgain ? "Not granted" : "Blocked") : "…"}
            status={perm?.granted ? "implemented" : undefined}
            testID="diag-mic"
          />
          <Row
            title="Wake-word engine"
            value={wakeAvailable ? `${wakeWordEngine.name} · ${wakeStatus}` : `${wakeWordEngine.name} (unavailable)`}
            status={wakeAvailable ? "implemented" : "planned"}
            testID="diag-wake"
          />
          <Row
            title="App runtime"
            value={isExpoGo ? "Expo Go (no native AI)" : "Development / release build"}
            testID="diag-runtime"
          />
          <Row
            title="Speech recognition"
            value={
              nativeInference.whisperAvailable
                ? speechRecognition.name
                : systemAvailable
                ? "System speech recognizer"
                : speechRecognition.isAvailable()
                ? speechRecognition.name
                : "Unavailable in this build"
            }
            status={sttRuntimeAvailable ? "implemented" : "planned"}
            testID="diag-stt"
          />
          <Row
            title="LLM runtime"
            value={llmRuntimeAvailable ? "On-device · llama.rn" : "llama.rn not in this build"}
            status={llmRuntimeAvailable ? "implemented" : "planned"}
            testID="diag-llm"
          />
          <Row
            title="Selected LLM"
            value={selectedLlm?.name ?? "None selected"}
            status={
              selectedLlm
                ? selectedLlm.execution === "local" && !llmRuntimeAvailable
                  ? "planned"
                  : "implemented"
                : undefined
            }
            testID="diag-model"
          />
          <Row
            title="Selected STT"
            value={selectedStt?.name ?? "None selected"}
            status={
              selectedStt
                ? selectedStt.requiresDownload && !nativeInference.whisperAvailable
                  ? "planned"
                  : "implemented"
                : undefined
            }
            testID="diag-stt-model"
          />
          <Row title="Speech synthesis" value={speechSynthesis.name} status="implemented" testID="diag-tts" />
          <Row title="Local database" value={conversationRepository.backend === "sqlite" ? "SQLite" : "Web KV fallback"} status="implemented" testID="diag-db" />
          <Row title="Backend API" value="Optional · on-device default" status="implemented" last testID="diag-backend" />
        </Section>

        <Section title="Capabilities" footer="Online capabilities need an internet connection. Offline capabilities work without one once their assets are installed.">
          {CAPABILITIES.map((c, i) => (
            <View key={c.key} style={[s.cap, i < CAPABILITIES.length - 1 && s.capDivider]} testID={`capability-${c.key}`}>
              <View style={s.capHead}>
                <Text style={s.capTitle}>{c.label}</Text>
                <CapabilityStatus mode={c.mode} status={c.status} />
              </View>
              <Text style={s.capDetail}>{c.detail}</Text>
            </View>
          ))}
        </Section>

        <Section title="Orb state preview">
          <View style={s.preview}>
            <VoiceOrb state={preview} size={150} testID="diag-orb" />
            <View style={s.chips}>
              {STATES.map((st) => (
                <Pressable
                  key={st}
                  onPress={() => setPreview(st)}
                  style={[s.chip, preview === st && s.chipActive]}
                  accessibilityRole="button"
                  accessibilityLabel={`Preview ${st} orb state`}
                  accessibilityState={{ selected: preview === st }}
                  testID={`orb-state-${st}`}
                >
                  <Text style={[s.chipText, preview === st && s.chipTextActive]}>{st}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        </Section>
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  root: { flex: 1, backgroundColor: c.surface },
  content: { paddingHorizontal: 20, paddingTop: 8 },
  cap: { padding: 14, gap: 6 },
  capDivider: { borderBottomWidth: 1, borderBottomColor: c.divider },
  capHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  capTitle: { color: c.onSurface, fontSize: 15, fontWeight: "500", flex: 1 },
  capDetail: { color: c.muted, fontSize: 12.5, lineHeight: 18 },
  preview: { alignItems: "center", paddingVertical: 20, gap: 16 },
  chips: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8, paddingHorizontal: 10 },
  chip: { minHeight: 44, paddingHorizontal: 14, borderRadius: 22, justifyContent: "center", alignItems: "center", borderWidth: 1, borderColor: c.border },
  chipActive: { borderColor: c.accent },
  chipText: { color: c.onSurfaceTertiary, fontSize: 13, textTransform: "capitalize" },
  chipTextActive: { color: c.accent },
}));
