import { StyleSheet, View } from "react-native";
import { useMobileTheme } from "../theme.ts";

export interface BrandMarkProps {
  size?: number;
}

/**
 * Geometric AgentRail emblem on the brand `#050D24` Ink Navy squircle tile.
 * Built with pure React Native views so it renders crisply at any pixel density
 * with zero external SVG dependencies.
 */
export function BrandMark({ size = 48 }: BrandMarkProps) {
  const { colors } = useMobileTheme();
  const radius = Math.round(size * 0.24);
  const railHeight = Math.max(2, Math.round(size * 0.085));
  const railWidth = Math.round(size * 0.54);
  const nodeSize = Math.max(6, Math.round(size * 0.19));
  const trackGap = Math.max(4, Math.round(size * 0.14));

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel="AgentRail"
      style={[
        styles.tile,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: colors.brandTile,
          borderColor: colors.border,
        },
      ]}
    >
      <View style={[styles.stack, { gap: trackGap }]}>
        <View style={styles.railRow}>
          <View
            style={[
              styles.rail,
              { width: Math.round(railWidth * 0.68), height: railHeight, borderRadius: railHeight },
            ]}
          />
          <View
            style={[
              styles.node,
              {
                width: nodeSize,
                height: nodeSize,
                borderRadius: nodeSize / 2,
                backgroundColor: "#9FB0CF",
              },
            ]}
          />
        </View>
        <View
          style={[styles.rail, { width: railWidth, height: railHeight, borderRadius: railHeight }]}
        />
        <View style={styles.railRow}>
          <View
            style={[
              styles.node,
              {
                width: nodeSize,
                height: nodeSize,
                borderRadius: nodeSize / 2,
                backgroundColor: "#FFFFFF",
              },
            ]}
          />
          <View
            style={[
              styles.rail,
              { width: Math.round(railWidth * 0.68), height: railHeight, borderRadius: railHeight },
            ]}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  stack: {
    alignItems: "center",
    justifyContent: "center",
  },
  railRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  rail: {
    backgroundColor: "#FFFFFF",
  },
  node: {
    backgroundColor: "#FFFFFF",
  },
});
