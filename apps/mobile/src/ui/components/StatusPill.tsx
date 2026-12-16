import type { SemanticStatusKey } from "@agentrail/design-tokens";
import { StyleSheet, Text, View } from "react-native";
import { dynamicTypeProps, radii, spacing, typography, useMobileTheme } from "../theme.ts";

export interface StatusPillProps {
  status: SemanticStatusKey;
  label: string;
  compact?: boolean;
}

/**
 * Semantic status pill honoring `@agentrail/design-tokens` and non-color-only
 * accessibility:
 * - `blocked` carries a dashed border and a square indicator
 * - `waiting` / `stale` use a hollow ring indicator
 * - `pass` / `running` / `fail` / `neutral` use solid/distinct markers alongside text
 */
export function StatusPill({ status, label, compact = false }: StatusPillProps) {
  const { colors } = useMobileTheme();
  const token = colors.status[status];
  const isDashed = status === "blocked";
  const isRing = status === "waiting" || status === "stale";
  const isSquare = status === "blocked" || status === "fail";

  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${label}`}
      style={[
        styles.pill,
        compact && styles.compact,
        {
          backgroundColor: token.bg,
          borderColor: token.border ?? (isDashed ? token.fg : "transparent"),
          borderWidth: isDashed || token.border ? 1 : 0,
          borderStyle: isDashed ? "dashed" : "solid",
        },
      ]}
    >
      <View
        accessible={false}
        style={[
          styles.dot,
          isSquare && styles.squareDot,
          isRing
            ? { backgroundColor: "transparent", borderWidth: 1.5, borderColor: token.fill }
            : { backgroundColor: token.fill },
        ]}
      />
      <Text
        {...dynamicTypeProps("caption")}
        numberOfLines={1}
        style={[styles.label, { color: token.fg }]}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: spacing[6],
    paddingHorizontal: spacing[8] + 2,
    paddingVertical: spacing[4],
    borderRadius: radii.mobile.pill,
  },
  compact: {
    paddingHorizontal: spacing[8],
    paddingVertical: spacing[2] + 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  squareDot: {
    borderRadius: 1.5,
  },
  label: {
    ...typography.caption,
    fontWeight: "600",
  },
});
