import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState, type AppStateStatus, Linking, PermissionsAndroid, Platform, Pressable, Text, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "@/src/components/common/SafeKeyboard";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/src/components/common/Icon";
import { Row, Section } from "@/src/components/common/Row";
import { ScreenHeader } from "@/src/components/common/ScreenHeader";
import { Sheet, SheetButton } from "@/src/components/common/Sheet";
import { useMicPermission } from "@/src/hooks/useMicPermission";
import { AndroidAssistant } from "@/src/services/android/AndroidAssistant";
import { wakeWordEngine } from "@/src/services/voice";
import { useSettings, type Settings } from "@/src/store/settings";
import { makeStyles, useTheme } from "@/src/theme";

const needsNotificationPermission =
  Platform.OS === "android" && Number(Platform.Version) >= 33 && Boolean(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);

export default function HandsFreeScreen() {
  const s = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { settings, update } = useSettings();
  const { perm, refresh, request } = useMicPermission();
  const [consent, setConsent] = useState(false);
  const [permError, setPermError] = useState<string | null>(null);
  const [phraseDraft, setPhraseDraft] = useState<string | null>(null);
  const phrase = phraseDraft ?? settings.wakePhrase;
  const [fgsRunning, setFgsRunning] = useState(false);
  const [notifGranted, setNotifGranted] = useState(!needsNotificationPermission);
  const [engineStatus, setEngineStatus] = useState(() => wakeWordEngine.getStatus?.() ?? "stopped");

  const trimmedPhrase = phrase.trim();
  const words = trimmedPhrase.split(/\s+/).filter(Boolean).length;
  const phraseError = words < 2 || words > 4 ? "Use 2–4 words for reliable detection." : null;
  const phraseDirty = trimmedPhrase !== settings.wakePhrase;

  const refreshReadiness = useCallback(async () => {
    await refresh();
    setEngineStatus(wakeWordEngine.getStatus?.() ?? "stopped");
    try {
      const running = await AndroidAssistant.isForegroundServiceRunning();
      setFgsRunning(running);
    } catch {
      setFgsRunning(false);
    }
    if (needsNotificationPermission) {
      try {
        const granted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
        setNotifGranted(granted);
      } catch {
        setNotifGranted(false);
      }
    }
  }, [refresh]);

  useFocusEffect(
    useCallback(() => {
      void refreshReadiness();
    }, [refreshReadiness])
  );

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state: AppStateStatus) => {
      if (state === "active") {
        void refreshReadiness();
      }
    });
    return () => sub.remove();
  }, [refreshReadiness]);

  const engineAvailable = wakeWordEngine.isAvailable();
  const listening = engineStatus === "listening" || fgsRunning;

  const requestRequiredPermissions = async (): Promise<{ ok: boolean; error?: string }> => {
    const micPerm = await request();
    if (!micPerm.granted) {
      return {
        ok: false,
        error: micPerm.canAskAgain
          ? "Microphone permission (RECORD_AUDIO) is required for hands-free listening."
          : "Microphone permission is blocked. Open Android App Settings to allow it.",
      };
    }

    if (needsNotificationPermission) {
      try {
        const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
        const granted = res === PermissionsAndroid.RESULTS.GRANTED;
        setNotifGranted(granted);
        if (!granted) {
          return {
            ok: false,
            error: "Notification permission is required on Android 13+ for the foreground listening indicator.",
          };
        }
      } catch {
        return {
          ok: false,
          error: "Could not request notification permission.",
        };
      }
    }

    return { ok: true };
  };

  const handleEnableAccept = async () => {
    setPermError(null);
    const permRes = await requestRequiredPermissions();
    if (!permRes.ok) {
      setPermError(permRes.error ?? "Required permissions were not granted.");
      await refreshReadiness();
      return;
    }

    update({ handsFreeEnabled: true });
    setConsent(false);
    await wakeWordEngine.start({ phrase: settings.wakePhrase, sensitivity: settings.wakeSensitivity });
    await refreshReadiness();
  };

  const handleToggleHandsFree = async (next: boolean) => {
    if (next) {
      setPermError(null);
      setConsent(true);
      return;
    }
    update({ handsFreeEnabled: false });
    await wakeWordEngine.stop();
    await refreshReadiness();
  };

  const handleSavePhrase = async () => {
    if (phraseError || !trimmedPhrase) return;
    update({ wakePhrase: trimmedPhrase });
    setPhraseDraft(null);
    if (settings.handsFreeEnabled) {
      await wakeWordEngine.start({ phrase: trimmedPhrase, sensitivity: settings.wakeSensitivity });
      await refreshReadiness();
    }
  };

  const handleSensitivityChange = async (sensitivity: Settings["wakeSensitivity"]) => {
    update({ wakeSensitivity: sensitivity });
    if (settings.handsFreeEnabled) {
      await wakeWordEngine.start({ phrase: settings.wakePhrase, sensitivity });
      await refreshReadiness();
    }
  };

  const handleMicRowPress = async () => {
    if (perm && !perm.granted && !perm.canAskAgain) {
      await Linking.openSettings();
      return;
    }
    await request();
    await refreshReadiness();
  };

  const engineValue = !engineAvailable
    ? "Unavailable"
    : engineStatus === "listening"
    ? "Listening"
    : engineStatus === "error"
    ? "Error"
    : "Stopped";

  const fgsValue = !AndroidAssistant.isAvailable()
    ? "Unavailable"
    : fgsRunning
    ? "Running"
    : "Stopped";

  return (
    <View style={s.root}>
      <ScreenHeader title="Hands-free" />
      <KeyboardAwareScrollView contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 24 }]} bottomOffset={24}>
        <View style={s.hero} testID="hands-free-hero">
          <View style={[s.bigDot, { backgroundColor: listening ? colors.success : colors.muted }]} />
          <View style={{ flex: 1 }}>
            <Text style={s.heroTitle} testID="hands-free-listening-status">
              {listening ? "Listening" : settings.handsFreeEnabled ? "Enabled · Standby" : "Not listening"}
            </Text>
            <Text style={s.heroSub}>
              {listening
                ? `Active in background for "${settings.wakePhrase}".`
                : settings.handsFreeEnabled
                ? engineAvailable
                  ? "Hands-free is enabled. Start or restart detection if permissions or native service were updated."
                  : "Enabled in preferences. Native wake-word engine requires an Android development build."
                : "Hands-free is off. Your microphone is only used when you tap it."}
            </Text>
          </View>
        </View>

        <Section title="Activation">
          <Row
            icon="power-outline"
            title="Enable hands-free"
            subtitle="You can turn this off at any time"
            switchValue={settings.handsFreeEnabled}
            onSwitch={handleToggleHandsFree}
            testID="hands-free-toggle"
          />
          <View style={s.phraseBox}>
            <Text style={s.label}>Wake phrase</Text>
            <View style={s.phraseRow}>
              <TextInput
                value={phrase}
                onChangeText={setPhraseDraft}
                onSubmitEditing={handleSavePhrase}
                style={[s.input, { flex: 1 }]}
                placeholder="Hey Assistant"
                placeholderTextColor={colors.muted}
                maxLength={40}
                returnKeyType="done"
                testID="wake-phrase-input"
              />
              <Pressable
                onPress={handleSavePhrase}
                disabled={Boolean(phraseError) || !phraseDirty}
                style={[
                  s.saveBtn,
                  (Boolean(phraseError) || !phraseDirty) && s.saveBtnDisabled,
                ]}
                accessibilityRole="button"
                accessibilityLabel="Save wake phrase"
                testID="wake-phrase-save"
              >
                <Text
                  style={[
                    s.saveBtnText,
                    (Boolean(phraseError) || !phraseDirty) && s.saveBtnTextDisabled,
                  ]}
                >
                  Save
                </Text>
              </Pressable>
            </View>
            {phraseError ? (
              <Text style={s.err} testID="wake-phrase-error">{phraseError}</Text>
            ) : (
              <Text style={s.hint}>
                {phraseDirty
                  ? `Unsaved changes · tap Save to apply "${trimmedPhrase}"`
                  : `Saved as "${settings.wakePhrase}".`}
              </Text>
            )}
            <Text style={[s.label, { marginTop: 14 }]}>Sensitivity</Text>
            <View style={s.seg}>
              {(["low", "medium", "high"] as Settings["wakeSensitivity"][]).map((k) => (
                <Pressable
                  key={k}
                  onPress={() => handleSensitivityChange(k)}
                  style={[s.segBtn, settings.wakeSensitivity === k && s.segActive]}
                  accessibilityRole="button"
                  accessibilityLabel={`Sensitivity ${k}`}
                  accessibilityState={{ selected: settings.wakeSensitivity === k }}
                  testID={`sensitivity-${k}`}
                >
                  <Text style={[s.segText, settings.wakeSensitivity === k && s.segTextActive]}>{k}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        </Section>

        <Section title="Readiness">
          <Row
            icon="mic-outline"
            title="Microphone permission"
            value={perm ? (perm.granted ? "Granted" : perm.canAskAgain ? "Allow" : "Blocked") : "…"}
            onPress={handleMicRowPress}
            testID="readiness-mic"
          />
          {needsNotificationPermission ? (
            <Row
              icon="notifications-outline"
              title="Notification permission"
              subtitle="Required on Android 13+ for foreground indicator"
              value={notifGranted ? "Granted" : "Allow"}
              onPress={async () => {
                const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
                if (res === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
                  await Linking.openSettings();
                }
                await refreshReadiness();
              }}
              testID="readiness-notifications"
            />
          ) : null}
          <Row
            icon="radio-outline"
            title="Wake-word engine"
            subtitle={wakeWordEngine.name}
            value={engineValue}
            testID="readiness-engine"
          />
          <Row
            icon="pulse-outline"
            title="Foreground service"
            subtitle="Persistent microphone notification while listening"
            value={fgsValue}
            last
            testID="readiness-service"
          />
        </Section>

        <Section title="Background & battery" footer="Android shows a privacy indicator whenever the microphone is active. This app will never hide it or get around system restrictions.">
          <Row
            icon="battery-charging-outline"
            title="Battery optimisation"
            subtitle="Exempting the assistant from optimisation keeps detection reliable. Open app settings to adjust."
            onPress={() => Linking.openSettings()}
            testID="battery-settings"
          />
          <Row
            icon="speedometer-outline"
            title="Expected battery use"
            subtitle="Low-power wake-word models typically use a few % per day on supported devices."
            last
            testID="battery-info"
          />
        </Section>
      </KeyboardAwareScrollView>

      <Sheet
        visible={consent}
        onClose={() => {
          setConsent(false);
          setPermError(null);
        }}
        title="Enable hands-free listening?"
        testID="hands-free-consent-sheet"
      >
        {[
          "The microphone listens locally only for your wake phrase.",
          "Audio is processed on-device and never uploaded or stored.",
          "A persistent notification shows while listening. Turn it off here at any time.",
        ].map((t) => (
          <View key={t} style={s.bullet}>
            <Icon name="checkmark" size={16} color={colors.accent} />
            <Text style={s.bulletText}>{t}</Text>
          </View>
        ))}
        {permError ? (
          <Text style={s.err} testID="hands-free-perm-error">
            {permError}
          </Text>
        ) : null}
        <SheetButton label="Allow & enable" testID="hands-free-consent-accept" onPress={handleEnableAccept} />
        {permError ? (
          <SheetButton label="Open App Settings" tone="ghost" testID="hands-free-open-settings" onPress={() => Linking.openSettings()} />
        ) : null}
        <SheetButton
          label="Not now"
          tone="ghost"
          testID="hands-free-consent-cancel"
          onPress={() => {
            setConsent(false);
            setPermError(null);
          }}
        />
      </Sheet>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  root: { flex: 1, backgroundColor: c.surface },
  content: { paddingHorizontal: 20, paddingTop: 8 },
  hero: { flexDirection: "row", gap: 14, alignItems: "flex-start", paddingVertical: 20, marginBottom: 8 },
  bigDot: { width: 12, height: 12, borderRadius: 6, marginTop: 10 },
  heroTitle: { color: c.onSurface, fontSize: 26, fontWeight: "700", letterSpacing: -0.6 },
  heroSub: { color: c.onSurfaceTertiary, fontSize: 14.5, lineHeight: 21, marginTop: 4 },
  phraseBox: { padding: 14, borderTopWidth: 1, borderTopColor: c.divider },
  label: { color: c.muted, fontSize: 12, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 8 },
  phraseRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  input: { height: 50, borderRadius: 14, backgroundColor: c.surfaceTertiary, color: c.onSurface, paddingHorizontal: 14, fontSize: 16 },
  saveBtn: {
    height: 50,
    paddingHorizontal: 18,
    borderRadius: 14,
    backgroundColor: c.brandPrimary,
    alignItems: "center",
    justifyContent: "center",
  },
  saveBtnDisabled: { backgroundColor: c.surfaceTertiary, borderWidth: 1, borderColor: c.border },
  saveBtnText: { color: c.onBrandPrimary, fontSize: 14, fontWeight: "600" },
  saveBtnTextDisabled: { color: c.muted },
  hint: { color: c.muted, fontSize: 12.5, marginTop: 6 },
  err: { color: c.error, fontSize: 12.5, marginTop: 6 },
  seg: { flexDirection: "row", backgroundColor: c.surfaceTertiary, borderRadius: 12, padding: 3 },
  segBtn: { flex: 1, minHeight: 44, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  segActive: { backgroundColor: c.surfaceSecondary, borderWidth: 1, borderColor: c.borderStrong },
  segText: { color: c.onSurfaceTertiary, fontWeight: "600", textTransform: "capitalize" },
  segTextActive: { color: c.onSurface },
  bullet: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  bulletText: { color: c.onSurfaceTertiary, fontSize: 14.5, lineHeight: 21, flex: 1 },
}));
