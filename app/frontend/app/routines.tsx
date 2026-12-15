import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { KeyboardAwareScrollView } from "@/src/components/common/SafeKeyboard";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/src/components/common/Icon";
import { Row, Section } from "@/src/components/common/Row";
import { ScreenHeader } from "@/src/components/common/ScreenHeader";
import { Sheet, SheetButton } from "@/src/components/common/Sheet";
import { DailyBriefingService } from "@/src/services/agent/DailyBriefingService";
import { RoutineRepository, type PersonalRoutine } from "@/src/services/storage/RoutineRepository";
import { speechSynthesis } from "@/src/services/voice";
import { useSettings } from "@/src/store/settings";
import { makeStyles, useTheme } from "@/src/theme";

export default function RoutinesScreen() {
  const s = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { settings } = useSettings();

  const [routines, setRoutines] = useState<PersonalRoutine[]>([]);
  const [briefingOutput, setBriefingOutput] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      speechSynthesis.stop();
    };
  }, []);

  const loadRoutines = useCallback(async () => {
    try {
      const list = await RoutineRepository.listRoutines();
      if (mountedRef.current) setRoutines(list);
    } catch {
      if (mountedRef.current) setRoutines([]);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadRoutines();
    }, [loadRoutines])
  );

  const handleToggle = async (id: string, enabled: boolean) => {
    try {
      await RoutineRepository.toggleRoutine(id, enabled);
      await loadRoutines();
    } catch {
      await loadRoutines();
    }
  };

  const speakBriefing = (text: string) => {
    setSpeaking(true);
    void speechSynthesis
      .speak(text, { rate: settings.speechRate, voice: settings.voice })
      .catch(() => {})
      .finally(() => {
        if (mountedRef.current) setSpeaking(false);
      });
  };

  const handleStopSpeaking = () => {
    speechSynthesis.stop();
    setSpeaking(false);
  };

  const handleDismissBriefing = () => {
    handleStopSpeaking();
    setBriefingOutput(null);
  };

  const handleRunBriefing = async () => {
    if (speaking) {
      handleStopSpeaking();
      return;
    }
    if (running) return;
    setRunning(true);
    try {
      const result = await DailyBriefingService.generateBriefing(settings.name);
      if (!mountedRef.current) return;
      setBriefingOutput(result);
      speakBriefing(result);
    } catch {
      if (!mountedRef.current) return;
      setBriefingOutput("Unable to generate daily briefing right now.");
    } finally {
      if (mountedRef.current) setRunning(false);
    }
  };

  return (
    <View style={s.root}>
      <ScreenHeader title="Automations & Routines" />
      <KeyboardAwareScrollView
        contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 24 }]}
        bottomOffset={24}
      >
        <View style={s.hero} testID="routines-hero">
          <View style={[s.bigDot, { backgroundColor: colors.brand }]} />
          <View style={{ flex: 1 }}>
            <Text style={s.heroTitle} testID="routines-title">Personal Routines</Text>
            <Text style={s.heroSub}>
              Automate morning briefings, evening summaries, and device actions on a scheduled or event-driven basis.
            </Text>
          </View>
        </View>

        {/* Quick Action: Trigger Briefing */}
        <Pressable
          style={[s.briefingCard, (running || speaking) && s.briefingCardActive]}
          onPress={handleRunBriefing}
          disabled={running}
          accessibilityRole="button"
          accessibilityLabel={
            running ? "Synthesizing briefing" : speaking ? "Stop daily briefing" : "Play Daily Briefing Now"
          }
          testID="trigger-briefing-button"
        >
          <View style={s.briefingIconBox}>
            <Icon name={speaking ? "stop" : "sunny"} size={24} color={speaking ? colors.error : colors.warning} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.briefingTitle}>
              {running
                ? "Synthesizing Briefing..."
                : speaking
                ? "Stop Daily Briefing"
                : "Play Daily Briefing Now"}
            </Text>
            <Text style={s.briefingSub}>
              {speaking
                ? "Speaking aloud · tap to stop playback."
                : "Combines clock, calendar agenda, battery status & reminders."}
            </Text>
          </View>
          <Icon name={speaking ? "volume-high" : "chevron-forward"} size={18} color={speaking ? colors.brand : colors.muted} />
        </Pressable>

        <Section title="Recurring Routines" footer="Routines run automatically in the background using Android AlarmManager & WorkManager.">
          {routines.map((r, idx) => (
            <Row
              key={r.id}
              icon={r.triggerType === "morning" ? "sunny-outline" : "moon-outline"}
              title={r.title}
              subtitle={`${r.timeSpec} · ${r.days}`}
              switchValue={r.enabled}
              onSwitch={(v) => handleToggle(r.id, v)}
              last={idx === routines.length - 1}
              testID={`routine-toggle-${r.id}`}
            />
          ))}
        </Section>
      </KeyboardAwareScrollView>

      {/* Spoken Briefing Preview Sheet */}
      <Sheet visible={briefingOutput !== null} onClose={handleDismissBriefing} title="Daily Briefing" testID="briefing-preview-sheet">
        <Text style={s.briefingBody}>{briefingOutput}</Text>
        {speaking ? (
          <SheetButton label="Stop speaking" tone="danger" onPress={handleStopSpeaking} testID="stop-briefing-speech" />
        ) : briefingOutput ? (
          <SheetButton label="Read aloud again" tone="ghost" onPress={() => speakBriefing(briefingOutput)} testID="replay-briefing-speech" />
        ) : null}
        <SheetButton label="Dismiss" tone="primary" onPress={handleDismissBriefing} testID="dismiss-briefing" />
      </Sheet>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  root: { flex: 1, backgroundColor: c.surface },
  content: { paddingHorizontal: 20, paddingTop: 8 },
  hero: { flexDirection: "row", gap: 14, alignItems: "flex-start", paddingVertical: 20, marginBottom: 8 },
  bigDot: { width: 14, height: 14, borderRadius: 7, marginTop: 4 },
  heroTitle: { fontSize: 18, fontWeight: "600", color: c.onSurface },
  heroSub: { fontSize: 13, color: c.muted, marginTop: 4, lineHeight: 18 },
  briefingCard: {
    backgroundColor: c.surfaceSecondary,
    borderRadius: 14,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: c.border,
  },
  briefingCardActive: { borderColor: c.brand },
  briefingIconBox: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: c.surfaceTertiary,
    alignItems: "center",
    justifyContent: "center",
  },
  briefingTitle: { fontSize: 15, fontWeight: "600", color: c.onSurface },
  briefingSub: { fontSize: 12, color: c.muted, marginTop: 2, lineHeight: 16 },
  briefingBody: { fontSize: 15, color: c.onSurface, lineHeight: 22, marginVertical: 14 },
}));
