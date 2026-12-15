import { useLocalSearchParams } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  LayoutAnimation,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/src/components/common/Icon";
import { CircleButton, ScreenHeader } from "@/src/components/common/ScreenHeader";
import { ModelRow } from "@/src/components/models/ModelRow";
import {
  filterModels,
  modelService,
  type DiscoverFilters,
  type ModelType,
  type QuantFilter,
  type SizeRangeFilter,
  type SpecFilter,
} from "@/src/services/models/ModelService";
import { useModels } from "@/src/store/models";
import { makeStyles, useTheme } from "@/src/theme";
import { formatSize } from "@/src/utils/format";

type TabKey = "llm" | "stt" | "installed";
type TypeFilter = "all" | ModelType;

const PROVIDER_OPTIONS = [
  "All",
  "Alibaba (Qwen)",
  "DeepSeek",
  "Meta",
  "Microsoft",
  "Google",
  "Hugging Face",
  "OpenAI / Whisper",
  "System / Cloud",
] as const;

const SIZE_OPTIONS: { key: SizeRangeFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "lt500mb", label: "< 500 MB" },
  { key: "500mb_2gb", label: "500 MB – 2 GB" },
  { key: "gt2gb", label: "> 2 GB" },
  { key: "none", label: "No Download" },
];

const SPEC_OPTIONS: { key: SpecFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "fast", label: "Fast (<1.5B)" },
  { key: "reasoning", label: "Reasoning" },
  { key: "multilingual", label: "Multilingual" },
  { key: "local", label: "Local Only" },
];

const QUANT_OPTIONS: { key: QuantFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "Q4", label: "Q4" },
  { key: "Q8", label: "Q8" },
  { key: "FP16", label: "FP16" },
];

function resolveInitialTab(tabParam?: string): TabKey {
  if (tabParam === "stt" || tabParam === "installed" || tabParam === "llm") return tabParam;
  return "llm";
}

export default function ModelsScreen() {
  const s = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const m = useModels();
  const { tab: tabParam } = useLocalSearchParams<{ tab?: string }>();

  const [tabState, setTabState] = useState<{ param?: string; value: TabKey }>(() => ({
    param: tabParam,
    value: resolveInitialTab(tabParam),
  }));
  const tab: TabKey = tabState.param === tabParam ? tabState.value : resolveInitialTab(tabParam);
  const setTab = useCallback(
    (next: TabKey) => setTabState({ param: tabParam, value: next }),
    [tabParam]
  );
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [provider, setProvider] = useState<string>("All");
  const [customAuthor, setCustomAuthor] = useState("");
  const [sizeRange, setSizeRange] = useState<SizeRangeFilter>("all");
  const [spec, setSpec] = useState<SpecFilter>("all");
  const [quantization, setQuantization] = useState<QuantFilter>("all");
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [isDiscovering, setIsDiscovering] = useState(false);
  const [discoverStatus, setDiscoverStatus] = useState<{ count?: number; error?: string } | null>(null);

  const activeProvider = customAuthor.trim() || (provider === "All" ? "all" : provider);
  const effectiveType: TypeFilter = tab === "installed" ? typeFilter : tab;

  const activeFilterCount =
    (activeProvider !== "all" ? 1 : 0) +
    (sizeRange !== "all" ? 1 : 0) +
    (spec !== "all" ? 1 : 0) +
    (quantization !== "all" ? 1 : 0) +
    (tab === "installed" && typeFilter !== "all" ? 1 : 0);

  const data = useMemo(() => {
    const base =
      tab === "installed"
        ? m.models.filter((x) => m.installed.includes(x.id))
        : tab === "stt"
        ? m.sttModels
        : m.llmModels;

    return filterModels(base, {
      query: search,
      type: tab === "installed" ? typeFilter : "all",
      provider: activeProvider,
      sizeRange,
      quantization,
      spec,
    });
  }, [m.models, m.installed, m.llmModels, m.sttModels, tab, typeFilter, search, activeProvider, sizeRange, quantization, spec]);

  const used = useMemo(
    () =>
      m.models
        .filter((x) => m.installed.includes(x.id) && x.requiresDownload)
        .reduce((a, x) => a + x.sizeBytes, 0),
    [m.models, m.installed]
  );
  const free = modelService.availableBytes();

  const resetFilters = () => {
    setTypeFilter("all");
    setProvider("All");
    setCustomAuthor("");
    setSizeRange("all");
    setSpec("all");
    setQuantization("all");
  };

  const toggleFilters = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setFiltersOpen((v) => !v);
  };

  const handleSelectType = (nextType: TypeFilter) => {
    if (tab === "installed") {
      setTypeFilter(nextType);
    } else if (nextType === "llm" || nextType === "stt") {
      setTab(nextType);
      setDiscoverStatus(null);
    } else {
      setTypeFilter("all");
    }
  };

  const handleDiscover = async () => {
    setIsDiscovering(true);
    setDiscoverStatus(null);
    try {
      const filters: DiscoverFilters = {
        query: search.trim() || (effectiveType === "stt" ? "whisper" : "gguf"),
        type: effectiveType,
        provider: activeProvider,
        sizeRange,
        quantization,
        spec,
        limit: 25,
      };
      const results = await m.discover(filters);
      setDiscoverStatus({ count: results.length });
    } catch (err: any) {
      setDiscoverStatus({ error: err?.message || "Failed to fetch models from provider" });
    } finally {
      setIsDiscovering(false);
    }
  };

  return (
    <View style={s.root}>
      <ScreenHeader
        title="Model Manager"
        right={
          <CircleButton
            icon="sync-outline"
            label="Sync models"
            testID="sync-models-button"
            onPress={() => m.refreshCatalogue()}
          />
        }
      />
      <FlatList
        data={data}
        keyExtractor={(x) => x.id}
        contentContainerStyle={s.list}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={s.headerSection}>
            {/* Compact Active Selection Bar */}
            <View style={s.activeBar}>
              <View style={s.activeRow}>
                <Text style={s.activeLabel}>Active LLM</Text>
                <Text style={s.activeValue} numberOfLines={1}>
                  {m.selectedLlm?.name ?? "None selected"}
                </Text>
              </View>
              <View style={s.activeDivider} />
              <View style={s.activeRow}>
                <Text style={s.activeLabel}>Active STT</Text>
                <Text style={s.activeValue} numberOfLines={1}>
                  {m.selectedStt?.name ?? "None selected"}
                </Text>
              </View>
            </View>

            {/* Clean Segmented Tabs */}
            <View style={s.seg}>
              {(
                [
                  { key: "llm", label: `LLM (${m.llmModels.length})` },
                  { key: "stt", label: `STT (${m.sttModels.length})` },
                  { key: "installed", label: `Installed (${m.installed.length})` },
                ] as const
              ).map(({ key, label }) => {
                const active = tab === key;
                return (
                  <Pressable
                    key={key}
                    onPress={() => {
                      setTab(key);
                      setDiscoverStatus(null);
                    }}
                    style={[s.segBtn, active && s.segActive]}
                    testID={`models-tab-${key}`}
                  >
                    <Text style={[s.segText, active && s.segTextActive]}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>

            {/* Search & Action Row */}
            <View style={s.searchRow}>
              <View style={s.searchInputWrap}>
                <Icon name="search" size={16} color={colors.onSurfaceTertiary} />
                <TextInput
                  style={s.searchInput}
                  placeholder="Search models, specs, providers…"
                  placeholderTextColor={colors.onSurfaceTertiary}
                  value={search}
                  onChangeText={setSearch}
                  returnKeyType="search"
                  onSubmitEditing={handleDiscover}
                />
                {search.length > 0 && (
                  <Pressable onPress={() => setSearch("")} hitSlop={8} accessibilityLabel="Clear search">
                    <Icon name="close-circle" size={16} color={colors.onSurfaceTertiary} />
                  </Pressable>
                )}
              </View>

              <Pressable
                onPress={toggleFilters}
                style={[s.filterToggleBtn, (filtersOpen || activeFilterCount > 0) && s.filterToggleBtnActive]}
                accessibilityLabel="Toggle filters"
              >
                <Icon
                  name="options-outline"
                  size={16}
                  color={filtersOpen || activeFilterCount > 0 ? colors.onSurfaceInverse : colors.onSurfaceSecondary}
                />
                <Text
                  style={[
                    s.filterToggleText,
                    (filtersOpen || activeFilterCount > 0) && s.filterToggleTextActive,
                  ]}
                >
                  {activeFilterCount > 0 ? `Filters (${activeFilterCount})` : "Filters"}
                </Text>
              </Pressable>

              <Pressable
                style={[s.fetchBtn, isDiscovering && { opacity: 0.65 }]}
                onPress={handleDiscover}
                disabled={isDiscovering}
                accessibilityLabel="Fetch from Hugging Face"
              >
                {isDiscovering ? (
                  <ActivityIndicator size="small" color={colors.onSurfaceInverse} />
                ) : (
                  <Text style={s.fetchBtnText}>Fetch HF</Text>
                )}
              </Pressable>
            </View>

            {/* Collapsible Filters Panel */}
            {filtersOpen && (
              <View style={s.filtersPanel}>
                {/* Type */}
                <View style={s.filterGroup}>
                  <Text style={s.filterGroupLabel}>Type</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.pillRow} keyboardShouldPersistTaps="handled">
                    {(["all", "llm", "stt"] as const).map((t) => {
                      const selected =
                        tab === "installed" ? typeFilter === t : t === tab;
                      return (
                        <Pressable
                          key={t}
                          onPress={() => handleSelectType(t)}
                          style={[s.pill, selected && s.pillActive]}
                        >
                          <Text style={[s.pillText, selected && s.pillTextActive]}>
                            {t === "all" ? "All" : t.toUpperCase()}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>

                {/* Provider / Author */}
                <View style={s.filterGroup}>
                  <Text style={s.filterGroupLabel}>Provider / Author</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.pillRow} keyboardShouldPersistTaps="handled">
                    {PROVIDER_OPTIONS.map((p) => {
                      const selected = !customAuthor.trim() && provider === p;
                      return (
                        <Pressable
                          key={p}
                          onPress={() => {
                            setCustomAuthor("");
                            setProvider(p);
                          }}
                          style={[s.pill, selected && s.pillActive]}
                        >
                          <Text style={[s.pillText, selected && s.pillTextActive]}>{p}</Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                  <TextInput
                    style={s.authorInput}
                    placeholder="Or enter Hugging Face author handle (e.g. bartowski)"
                    placeholderTextColor={colors.muted}
                    value={customAuthor}
                    onChangeText={setCustomAuthor}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>

                {/* Size Range */}
                <View style={s.filterGroup}>
                  <Text style={s.filterGroupLabel}>Size Range</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.pillRow} keyboardShouldPersistTaps="handled">
                    {SIZE_OPTIONS.map(({ key, label }) => {
                      const selected = sizeRange === key;
                      return (
                        <Pressable
                          key={key}
                          onPress={() => setSizeRange(key)}
                          style={[s.pill, selected && s.pillActive]}
                        >
                          <Text style={[s.pillText, selected && s.pillTextActive]}>{label}</Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>

                {/* Specs & Capabilities */}
                <View style={s.filterGroup}>
                  <Text style={s.filterGroupLabel}>Specs & Capabilities</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.pillRow} keyboardShouldPersistTaps="handled">
                    {SPEC_OPTIONS.map(({ key, label }) => {
                      const selected = spec === key;
                      return (
                        <Pressable
                          key={key}
                          onPress={() => setSpec(key)}
                          style={[s.pill, selected && s.pillActive]}
                        >
                          <Text style={[s.pillText, selected && s.pillTextActive]}>{label}</Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>

                {/* Quantization */}
                <View style={s.filterGroup}>
                  <Text style={s.filterGroupLabel}>Quantization</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.pillRow} keyboardShouldPersistTaps="handled">
                    {QUANT_OPTIONS.map(({ key, label }) => {
                      const selected = quantization === key;
                      return (
                        <Pressable
                          key={key}
                          onPress={() => setQuantization(key)}
                          style={[s.pill, selected && s.pillActive]}
                        >
                          <Text style={[s.pillText, selected && s.pillTextActive]}>{label}</Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>

                {activeFilterCount > 0 && (
                  <Pressable onPress={resetFilters} style={s.resetBtn}>
                    <Text style={s.resetBtnText}>Reset filters</Text>
                  </Pressable>
                )}
              </View>
            )}

            {/* Honest Discovery Feedback */}
            {discoverStatus && (
              <View
                style={[
                  s.feedbackBar,
                  discoverStatus.error ? { borderLeftColor: colors.error } : { borderLeftColor: colors.borderStrong },
                ]}
              >
                <Text style={[s.feedbackText, discoverStatus.error ? { color: colors.error } : null]}>
                  {discoverStatus.error
                    ? discoverStatus.error
                    : `Found ${discoverStatus.count ?? 0} matching ${discoverStatus.count === 1 ? "model" : "models"}`}
                </Text>
              </View>
            )}
          </View>
        }
        ListEmptyComponent={
          <View style={s.emptyWrap}>
            <Text style={s.empty} testID="models-empty">
              {tab === "installed"
                ? "No installed models match your current filters."
                : search || activeFilterCount > 0
                ? "No local matches found. Adjust filters or tap 'Fetch HF' to search Hugging Face."
                : "No models available in this category."}
            </Text>
            <View style={s.emptyActions}>
              {activeFilterCount > 0 && (
                <Pressable style={s.emptyActionBtn} onPress={resetFilters}>
                  <Text style={s.emptyActionText}>Reset filters</Text>
                </Pressable>
              )}
              {tab !== "installed" && (
                <Pressable style={s.emptyActionBtn} onPress={handleDiscover}>
                  <Icon name="cloud-download-outline" size={15} color={colors.onSurfaceSecondary} />
                  <Text style={s.emptyActionText}>Fetch from Hugging Face</Text>
                </Pressable>
              )}
            </View>
          </View>
        }
        renderItem={({ item }) => (
          <ModelRow
            m={item}
            state={m.stateOf(item.id)}
            progress={m.progress[item.id]}
            error={m.errors[item.id]}
            selected={m.selectedLlm?.id === item.id || m.selectedStt?.id === item.id}
            onDownload={() => m.download(item.id)}
            onSelect={() => m.select(item.id)}
            onDelete={() => m.remove(item.id)}
          />
        )}
      />
      <View style={[s.footer, { paddingBottom: insets.bottom + 12 }]}>
        <View style={s.storage} testID="models-storage">
          <Text style={s.storageText}>
            Downloaded: <Text style={s.bold}>{formatSize(used)}</Text>
          </Text>
          <View style={s.storageDivider} />
          <Text style={s.storageText}>
            <Text style={s.bold}>{free ? formatSize(free) : "n/a"}</Text> available
          </Text>
        </View>
      </View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  root: { flex: 1, backgroundColor: c.surface },
  list: { paddingHorizontal: 16, paddingBottom: 16 },
  headerSection: { gap: 10, paddingBottom: 10 },
  activeBar: {
    backgroundColor: c.surfaceSecondary,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.border,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  },
  activeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  activeLabel: {
    color: c.onSurfaceTertiary,
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.3,
  },
  activeValue: {
    flex: 1,
    textAlign: "right",
    color: c.onSurface,
    fontSize: 13.5,
    fontWeight: "600",
  },
  activeDivider: { height: 1, backgroundColor: c.divider },
  seg: {
    flexDirection: "row",
    backgroundColor: c.surfaceSecondary,
    borderRadius: 10,
    padding: 3,
    borderWidth: 1,
    borderColor: c.border,
  },
  segBtn: {
    flex: 1,
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  segActive: { backgroundColor: c.surfaceInverse },
  segText: { color: c.onSurfaceTertiary, fontWeight: "600", fontSize: 12.5 },
  segTextActive: { color: c.onSurfaceInverse },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  searchInputWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 40,
    borderRadius: 10,
    backgroundColor: c.surfaceSecondary,
    borderWidth: 1,
    borderColor: c.border,
    paddingHorizontal: 10,
  },
  searchInput: {
    flex: 1,
    color: c.onSurface,
    fontSize: 13.5,
    paddingVertical: 0,
  },
  filterToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 40,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: c.surfaceSecondary,
    borderWidth: 1,
    borderColor: c.border,
  },
  filterToggleBtnActive: {
    backgroundColor: c.surfaceInverse,
    borderColor: c.surfaceInverse,
  },
  filterToggleText: {
    color: c.onSurfaceSecondary,
    fontSize: 12.5,
    fontWeight: "600",
  },
  filterToggleTextActive: {
    color: c.onSurfaceInverse,
  },
  fetchBtn: {
    height: 40,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: c.surfaceInverse,
    alignItems: "center",
    justifyContent: "center",
    minWidth: 74,
  },
  fetchBtnText: {
    color: c.onSurfaceInverse,
    fontSize: 12.5,
    fontWeight: "600",
  },
  filtersPanel: {
    backgroundColor: c.surfaceSecondary,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.border,
    padding: 12,
    gap: 12,
  },
  filterGroup: { gap: 6 },
  filterGroupLabel: {
    color: c.muted,
    fontSize: 11,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  pillRow: { gap: 6 },
  pill: {
    height: 30,
    paddingHorizontal: 11,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.surfaceTertiary,
    borderWidth: 1,
    borderColor: c.border,
  },
  pillActive: {
    backgroundColor: c.surfaceInverse,
    borderColor: c.surfaceInverse,
  },
  pillText: {
    color: c.onSurfaceSecondary,
    fontSize: 12,
    fontWeight: "500",
  },
  pillTextActive: {
    color: c.onSurfaceInverse,
    fontWeight: "600",
  },
  authorInput: {
    height: 36,
    borderRadius: 8,
    backgroundColor: c.surfaceTertiary,
    borderWidth: 1,
    borderColor: c.border,
    paddingHorizontal: 10,
    color: c.onSurface,
    fontSize: 12.5,
  },
  resetBtn: {
    alignSelf: "flex-start",
    paddingVertical: 4,
  },
  resetBtnText: {
    color: c.onSurfaceSecondary,
    fontSize: 12.5,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  feedbackBar: {
    backgroundColor: c.surfaceSecondary,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: c.border,
    borderLeftWidth: 3,
  },
  feedbackText: {
    color: c.onSurfaceSecondary,
    fontSize: 12.5,
    fontWeight: "500",
  },
  emptyWrap: { alignItems: "center", paddingVertical: 28, gap: 12 },
  empty: { color: c.muted, textAlign: "center", fontSize: 13.5, paddingHorizontal: 12 },
  emptyActions: { flexDirection: "row", gap: 8, flexWrap: "wrap", justifyContent: "center" },
  emptyActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: c.surfaceSecondary,
    borderWidth: 1,
    borderColor: c.borderStrong,
  },
  emptyActionText: {
    color: c.onSurfaceSecondary,
    fontSize: 13,
    fontWeight: "600",
  },
  footer: { paddingHorizontal: 16, paddingTop: 8 },
  storage: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 44,
    borderRadius: 12,
    paddingHorizontal: 16,
    backgroundColor: c.surfaceSecondary,
    borderWidth: 1,
    borderColor: c.border,
  },
  storageText: { color: c.onSurfaceTertiary, fontSize: 13 },
  bold: { color: c.onSurface, fontWeight: "600" },
  storageDivider: { width: 1, height: 14, backgroundColor: c.divider },
}));
