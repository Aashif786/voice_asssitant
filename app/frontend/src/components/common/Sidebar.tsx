import { APP_VERSION } from "@/src/constants/capabilities";
import { Icon, type IconName } from "@/src/components/common/Icon";
import { useTheme, makeStyles } from "@/src/theme";
import { usePathname, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  Animated,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

interface SidebarProps {
  visible: boolean;
  onClose: () => void;
}

const SIDEBAR_WIDTH = 280;

interface NavItem {
  label: string;
  icon: IconName;
  route: string;
}

const NAV_ITEMS: NavItem[] = [
  { label: "Assistant", icon: "sparkles-outline", route: "/(tabs)" },
  { label: "History", icon: "time-outline", route: "/(tabs)/history" },
  { label: "Personal Memory", icon: "bookmark-outline", route: "/memory" },
  { label: "Automations & Routines", icon: "calendar-outline", route: "/routines" },
];

const BOTTOM_ITEMS: NavItem[] = [
  { label: "Settings", icon: "settings-outline", route: "/(tabs)/settings" },
];

export function Sidebar({ visible, onClose }: SidebarProps) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pathname = usePathname();
  const { colors } = useTheme();
  const s = useStyles();

  // Initialize Animated values via useState factory to avoid accessing ref.current during render (React 19 / ESLint compliant)
  const [slideAnim] = useState(() => new Animated.Value(-SIDEBAR_WIDTH));
  const [backdropOpacity] = useState(() => new Animated.Value(0));
  const [prevVisible, setPrevVisible] = useState(visible);
  const [modalVisible, setModalVisible] = useState(visible);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setModalVisible(true);
    }
  }

  useEffect(() => {
    return () => {
      if (navTimerRef.current) {
        clearTimeout(navTimerRef.current);
        navTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (visible) {
      Animated.parallel([
        Animated.timing(slideAnim, {
          toValue: 0,
          duration: 240,
          useNativeDriver: true,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 240,
          useNativeDriver: true,
        }),
      ]).start();
    } else if (modalVisible) {
      Animated.parallel([
        Animated.timing(slideAnim, {
          toValue: -SIDEBAR_WIDTH,
          duration: 200,
          useNativeDriver: true,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 0,
          duration: 200,
          useNativeDriver: true,
        }),
      ]).start(({ finished }) => {
        if (finished) {
          setModalVisible(false);
        }
      });
    }
  }, [visible, modalVisible, slideAnim, backdropOpacity]);

  const isActive = (route: string) => {
    if (route === "/" || route === "/(tabs)") {
      return pathname === "/" || pathname === "/(tabs)" || pathname === "/index";
    }
    const normalized = route.replace("/(tabs)", "");
    return pathname === normalized || pathname.startsWith(`${normalized}/`);
  };

  const navigate = (route: string) => {
    if (isActive(route)) {
      onClose();
      return;
    }
    onClose();
    if (navTimerRef.current) {
      clearTimeout(navTimerRef.current);
    }
    navTimerRef.current = setTimeout(() => {
      navTimerRef.current = null;
      if (route.startsWith("/(tabs)")) {
        router.replace(route as any);
      } else {
        router.push(route as any);
      }
    }, 180);
  };

  const renderNavItem = (item: NavItem) => {
    const active = isActive(item.route);
    return (
      <Pressable
        key={item.route}
        onPress={() => navigate(item.route)}
        style={[s.navItem, active && s.navItemActive]}
        android_ripple={{ color: colors.surfaceTertiary }}
        accessibilityRole="button"
        accessibilityLabel={item.label}
        accessibilityState={{ selected: active }}
      >
        <Icon
          name={item.icon}
          size={22}
          color={active ? colors.accent : colors.muted}
        />
        <Text style={[s.navLabel, active && s.navLabelActive]}>
          {item.label}
        </Text>
      </Pressable>
    );
  };

  return (
    <Modal
      visible={modalVisible}
      transparent
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Backdrop */}
      <Animated.View
        style={[s.backdrop, { opacity: backdropOpacity }]}
        pointerEvents={visible ? "auto" : "none"}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close navigation menu"
        />
      </Animated.View>

      {/* Sidebar panel */}
      <Animated.View
        style={[
          s.sidebar,
          {
            paddingTop: insets.top + 16,
            paddingBottom: insets.bottom + 16,
            transform: [{ translateX: slideAnim }],
          },
        ]}
      >
        {/* Header */}
        <View style={s.header}>
          <View style={s.logoRow}>
            <Icon name="sparkles" size={28} color={colors.accent} />
            <Text style={s.appName}>Aria</Text>
          </View>
        </View>

        <ScrollView
          style={s.scroll}
          contentContainerStyle={s.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {/* Main nav items */}
          <View style={s.navSection}>
            {NAV_ITEMS.map(renderNavItem)}
          </View>

          {/* Divider */}
          <View style={s.divider} />

          {/* Bottom nav items */}
          <View style={s.navSection}>
            {BOTTOM_ITEMS.map(renderNavItem)}
          </View>
        </ScrollView>

        {/* Footer version */}
        <View style={s.footer}>
          <Text style={s.footerText}>Aria · v{APP_VERSION}</Text>
        </View>
      </Animated.View>
    </Modal>
  );
}

const useStyles = makeStyles((c) => ({
  backdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0, 0, 0, 0.55)",
  },
  sidebar: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: SIDEBAR_WIDTH,
    backgroundColor: c.surface,
    borderRightWidth: 1,
    borderRightColor: c.border,
    flexDirection: "column",
  },
  header: {
    paddingHorizontal: 20,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: c.border,
    marginBottom: 8,
  },
  logoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  appName: {
    color: c.onSurface,
    fontSize: 20,
    fontWeight: "700",
    letterSpacing: -0.4,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 12,
  },
  navSection: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  navItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 46,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 10,
    marginVertical: 1,
  },
  navItemActive: {
    backgroundColor: c.surfaceTertiary,
  },
  navLabel: {
    color: c.muted,
    fontSize: 15,
    fontWeight: "500",
    flexShrink: 1,
  },
  navLabelActive: {
    color: c.accent,
    fontWeight: "600",
  },
  divider: {
    height: 1,
    backgroundColor: c.divider,
    marginHorizontal: 20,
    marginVertical: 8,
  },
  footer: {
    paddingHorizontal: 20,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: c.divider,
  },
  footerText: {
    color: c.muted,
    fontSize: 12,
  },
}));
