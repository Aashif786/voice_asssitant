import { Buffer } from "buffer";
import * as Haptics from "expo-haptics";
import { Stack, usePathname, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef } from "react";
import { AppState, type AppStateStatus, LogBox, PermissionsAndroid, Platform, StyleSheet, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { QueryClientProvider } from "@tanstack/react-query";

import { KeyboardProvider } from "@/src/components/common/SafeKeyboard";
import { ErrorBoundary } from "@/src/components/error-boundary";
import { queryClient } from "@/src/query-client";
import { onDeviceLlama } from "@/src/services/ai/OnDeviceLlamaEngine";
import { audioCapture } from "@/src/services/audio/ExpoAudioCapture";
import { wakeWordEngine } from "@/src/services/voice";
import { ModelsProvider } from "@/src/store/models";
import { SettingsProvider, useSettings } from "@/src/store/settings";
import { useTheme } from "@/src/theme";

if (typeof (globalThis as any).Buffer === "undefined") {
  (globalThis as any).Buffer = Buffer;
}

if (!__DEV__) {
  LogBox.ignoreAllLogs(true);
}

async function hasMicPermission(): Promise<boolean> {
  try {
    if (Platform.OS === "android") {
      return await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    }
    const perm = await audioCapture.getPermission();
    return perm.granted;
  } catch {
    return false;
  }
}

function AppLifecycleManager() {
  const { settings, ready } = useSettings();
  const router = useRouter();
  const pathname = usePathname();

  const pathnameRef = useRef(pathname);
  const settingsRef = useRef(settings);
  const prevAppState = useRef<AppStateStatus>((AppState.currentState as AppStateStatus) || "active");
  const lastWakeAtRef = useRef(0);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Synchronize wake-word foreground listener with user settings and mic permission
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;

    const syncWakeWord = async () => {
      if (!settings.handsFreeEnabled) {
        await wakeWordEngine.stop();
        return;
      }
      const granted = await hasMicPermission();
      if (cancelled) return;
      if (granted) {
        await wakeWordEngine.start({
          phrase: settings.wakePhrase,
          sensitivity: settings.wakeSensitivity,
        });
      } else {
        await wakeWordEngine.stop();
      }
    };

    void syncWakeWord();
    return () => {
      cancelled = true;
    };
  }, [ready, settings.handsFreeEnabled, settings.wakePhrase, settings.wakeSensitivity]);

  // Global wake-word detection handler
  useEffect(() => {
    if (!ready) return;

    const onWake = () => {
      const now = Date.now();
      if (now - lastWakeAtRef.current < 1500) return;
      lastWakeAtRef.current = now;

      try {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch {
        /* haptics optional */
      }

      const nonce = String(now);
      if (pathnameRef.current === "/conversation/new") {
        router.setParams({ fromVoice: "1", nonce });
      } else {
        router.push({
          pathname: "/conversation/[id]",
          params: { id: "new", fromVoice: "1", nonce },
        });
      }
    };

    const unsubscribeEngine = wakeWordEngine.onDetected(onWake);

    return () => {
      unsubscribeEngine();
    };
  }, [ready, router]);

  // Free heavy on-device LLM weights on background and re-sync wake word on foreground
  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState: AppStateStatus) => {
      const prev = prevAppState.current;
      prevAppState.current = nextState;

      if (nextState === "background" && prev !== "background") {
        void onDeviceLlama.unload();
      } else if (nextState === "active" && prev !== "active" && ready && settingsRef.current.handsFreeEnabled) {
        void hasMicPermission().then((granted) => {
          if (granted) {
            void wakeWordEngine.start({
              phrase: settingsRef.current.wakePhrase,
              sensitivity: settingsRef.current.wakeSensitivity,
            });
          } else {
            void wakeWordEngine.stop();
          }
        });
      }
    });

    return () => sub.remove();
  }, [ready]);

  return null;
}

function Shell() {
  const { scheme, colors } = useTheme();
  return (
    <View style={[styles.root, { backgroundColor: colors.surface }]}>
      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.surface } }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="conversation/[id]" />
        <Stack.Screen name="models" />
        <Stack.Screen name="diagnostics" />
        <Stack.Screen name="hands-free" />
        <Stack.Screen name="voice-security" />
        <Stack.Screen name="device-access" />
        <Stack.Screen name="memory" />
        <Stack.Screen name="routines" />
      </Stack>
    </View>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <KeyboardProvider>
            <SettingsProvider>
              <ModelsProvider>
                <AppLifecycleManager />
                <Shell />
              </ModelsProvider>
            </SettingsProvider>
          </KeyboardProvider>
        </QueryClientProvider>
      </ErrorBoundary>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
