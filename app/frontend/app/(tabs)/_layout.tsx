import { Stack } from "expo-router";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Sidebar } from "@/src/components/common/Sidebar";
import { Icon } from "@/src/components/common/Icon";
import { useTheme } from "@/src/theme";

export default function TabLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();

  return (
    <View style={{ flex: 1 }}>
      <Stack screenOptions={{ headerShown: false }} />
      {/* Hamburger button floating top-left with >=44x44pt touch target */}
      <Pressable
        onPress={() => setSidebarOpen(true)}
        hitSlop={6}
        style={({ pressed }) => ({
          position: "absolute",
          top: insets.top + 12,
          left: 16,
          width: 44,
          height: 44,
          borderRadius: 22,
          backgroundColor: colors.surfaceSecondary,
          borderWidth: 1,
          borderColor: colors.borderStrong,
          alignItems: "center",
          justifyContent: "center",
          zIndex: 50,
          elevation: 4,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.16,
          shadowRadius: 4,
          opacity: pressed ? 0.75 : 1,
        })}
        testID="hamburger-menu"
        accessibilityRole="button"
        accessibilityLabel="Open navigation menu"
      >
        <Icon name="menu-outline" size={22} color={colors.onSurface} />
      </Pressable>
      <Sidebar visible={sidebarOpen} onClose={() => setSidebarOpen(false)} />
    </View>
  );
}
