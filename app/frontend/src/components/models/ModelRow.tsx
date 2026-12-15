import { useState } from "react";
import { LayoutAnimation, Platform, Pressable, Text, UIManager, View } from "react-native";

import { Icon } from "@/src/components/common/Icon";
import { deriveCapabilities, type ModelInfo, type ModelState } from "@/src/services/models/ModelService";
import { makeStyles, useTheme } from "@/src/theme";
import { formatSize } from "@/src/utils/format";

if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

type Props = {
  m: ModelInfo;
  state: ModelState;
  progress?: number;
  error?: string;
  selected: boolean;
  onDownload: () => void;
  onSelect: () => void;
  onDelete: () => void;
};

export function ModelRow({ m, state, progress = 0, error, selected, onDownload, onSelect, onDelete }: Props) {
  const s = useStyles();
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(false);

  const toggleExpand = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpanded((prev) => !prev);
  };

  const sizeLabel = formatSize(
    m.sizeBytes,
    m.execution === "system" ? "Built-in" : m.execution === "cloud" ? "Cloud" : ""
  );
  const capabilities = deriveCapabilities(m);
  const pct = Math.round(progress * 100);

  return (
    <View
      style={[s.row, (selected || expanded) && { borderColor: colors.borderStrong }]}
      testID={`model-row-${m.id}`}
    >
      <Pressable
        onPress={toggleExpand}
        style={({ pressed }) => [s.header, pressed && { opacity: 0.78 }]}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
      >
        <View style={s.headerLeft}>
          {selected && <View style={[s.statusDot, { backgroundColor: colors.onSurface }]} />}
          {state === "downloading" && !selected && (
            <View style={[s.statusDot, { backgroundColor: colors.onSurfaceTertiary }]} />
          )}
          <Text style={s.name} numberOfLines={1}>
            {m.name}
          </Text>
          {selected ? (
            <View style={s.activeTag}>
              <Text style={s.activeTagText}>Active</Text>
            </View>
          ) : state === "downloading" ? (
            <Text style={s.pctInline}>{pct}%</Text>
          ) : null}
        </View>

        <View style={s.headerRight}>
          {sizeLabel ? <Text style={s.sizeText}>{sizeLabel}</Text> : null}
          <Icon
            name={expanded ? "chevron-up" : "chevron-down"}
            size={16}
            color={colors.onSurfaceTertiary}
          />
        </View>
      </Pressable>

      {expanded && (
        <View style={s.details}>
          <View style={s.specsGrid}>
            <View style={s.specItem}>
              <Text style={s.specLabel}>Provider</Text>
              <Text style={s.specValue} numberOfLines={1}>
                {m.provider}
              </Text>
            </View>
            <View style={s.specItem}>
              <Text style={s.specLabel}>Parameters</Text>
              <Text style={s.specValue} numberOfLines={1}>
                {m.params}
              </Text>
            </View>
            <View style={s.specItem}>
              <Text style={s.specLabel}>Format</Text>
              <Text style={s.specValue} numberOfLines={1}>
                {m.quantization} · {m.format}
              </Text>
            </View>
            <View style={s.specItem}>
              <Text style={s.specLabel}>Execution</Text>
              <Text style={s.specValue} numberOfLines={1}>
                {m.execution}
              </Text>
            </View>
            <View style={s.specItem}>
              <Text style={s.specLabel}>Languages</Text>
              <Text style={s.specValue} numberOfLines={1}>
                {m.languages.join(", ")}
              </Text>
            </View>
            <View style={s.specItem}>
              <Text style={s.specLabel}>Capabilities</Text>
              <Text style={s.specValue} numberOfLines={1}>
                {capabilities.join(", ")}
              </Text>
            </View>
          </View>

          <Text
            style={[s.note, error ? { color: colors.error } : null]}
            testID={`model-compat-${m.id}`}
          >
            {error ?? m.compatibility.note}
          </Text>

          {state === "downloading" && (
            <View style={s.progressWrap} testID={`model-progress-${m.id}`}>
              <View style={s.progressHeader}>
                <Text style={s.progressLabel}>Downloading…</Text>
                <Text style={s.progressLabel}>
                  {m.sizeBytes > 0
                    ? `${formatSize(m.sizeBytes * progress)} / ${formatSize(m.sizeBytes)} (${pct}%)`
                    : `${pct}%`}
                </Text>
              </View>
              <View style={s.progressTrack}>
                <View style={[s.progressFill, { width: `${Math.min(100, Math.max(2, pct))}%` }]} />
              </View>
            </View>
          )}

          {state !== "downloading" && (
            <View style={s.actions}>
              {state === "installed" ? (
                <>
                  <Pressable
                    onPress={onSelect}
                    disabled={selected}
                    style={[
                      s.actionBtn,
                      selected ? s.actionBtnSelected : s.actionBtnPrimary,
                    ]}
                    testID={`model-select-${m.id}`}
                    accessibilityLabel={`Select ${m.name}`}
                  >
                    <Icon
                      name={selected ? "checkmark" : "radio-button-off"}
                      size={15}
                      color={selected ? colors.onSurfaceSecondary : colors.onSurfaceInverse}
                    />
                    <Text
                      style={[
                        s.actionBtnText,
                        selected ? s.actionBtnTextSelected : s.actionBtnTextPrimary,
                      ]}
                    >
                      {selected ? "Active" : "Select"}
                    </Text>
                  </Pressable>
                  {m.requiresDownload ? (
                    <Pressable
                      onPress={onDelete}
                      style={[s.actionBtn, s.actionBtnSecondary]}
                      testID={`model-delete-${m.id}`}
                      accessibilityLabel="Delete model"
                    >
                      <Icon name="trash-outline" size={15} color={colors.onSurfaceSecondary} />
                      <Text style={s.actionBtnTextSecondary}>Delete</Text>
                    </Pressable>
                  ) : null}
                </>
              ) : (
                <Pressable
                  onPress={onDownload}
                  style={[s.actionBtn, s.actionBtnPrimary]}
                  testID={`model-download-${m.id}`}
                  accessibilityLabel={state === "error" ? "Retry" : "Download"}
                >
                  <Icon
                    name={state === "error" ? "refresh" : "arrow-down"}
                    size={15}
                    color={colors.onSurfaceInverse}
                  />
                  <Text style={s.actionBtnTextPrimary}>
                    {state === "error" ? "Retry" : "Download"}
                  </Text>
                </Pressable>
              )}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  row: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.surfaceSecondary,
    marginBottom: 8,
    overflow: "hidden",
  },
  header: {
    minHeight: 52,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  headerLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  name: {
    flexShrink: 1,
    color: c.onSurface,
    fontSize: 15,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  activeTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: c.surfaceTertiary,
    borderWidth: 1,
    borderColor: c.borderStrong,
  },
  activeTagText: {
    color: c.onSurfaceSecondary,
    fontSize: 11,
    fontWeight: "600",
  },
  pctInline: {
    color: c.onSurfaceTertiary,
    fontSize: 12,
    fontWeight: "600",
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sizeText: {
    color: c.onSurfaceTertiary,
    fontSize: 13,
    fontWeight: "500",
  },
  details: {
    borderTopWidth: 1,
    borderTopColor: c.divider,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  specsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 8,
    columnGap: 12,
  },
  specItem: {
    width: "47%",
    gap: 2,
  },
  specLabel: {
    color: c.muted,
    fontSize: 11,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.3,
  },
  specValue: {
    color: c.onSurfaceSecondary,
    fontSize: 13,
    fontWeight: "500",
  },
  note: {
    color: c.onSurfaceTertiary,
    fontSize: 12.5,
    lineHeight: 18,
  },
  progressWrap: {
    gap: 6,
  },
  progressHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  progressLabel: {
    color: c.onSurfaceSecondary,
    fontSize: 12,
    fontWeight: "500",
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: c.surfaceTertiary,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 3,
    backgroundColor: c.onSurface,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 2,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 8,
  },
  actionBtnPrimary: {
    backgroundColor: c.surfaceInverse,
  },
  actionBtnSelected: {
    backgroundColor: c.surfaceTertiary,
    borderWidth: 1,
    borderColor: c.borderStrong,
  },
  actionBtnSecondary: {
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: c.borderStrong,
  },
  actionBtnText: {
    fontSize: 13,
    fontWeight: "600",
  },
  actionBtnTextPrimary: {
    color: c.onSurfaceInverse,
    fontSize: 13,
    fontWeight: "600",
  },
  actionBtnTextSelected: {
    color: c.onSurfaceSecondary,
  },
  actionBtnTextSecondary: {
    color: c.onSurfaceSecondary,
    fontSize: 13,
    fontWeight: "600",
  },
}));
