import type { ReactNode } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { isSplitViewWidth } from "../../model/navigation.ts";
import { useMobileTheme } from "../theme.ts";

export interface SplitViewProps {
  master: ReactNode;
  detail: ReactNode;
  masterWidth?: number;
}

/**
 * Adaptive iPadOS / wide-tablet master-detail Split View.
 * Renders two columns side-by-side at `width >= 768pt` and collapses cleanly
 * to the master column on compact phones.
 */
export function SplitView({ master, detail, masterWidth = 360 }: SplitViewProps) {
  const { width } = useWindowDimensions();
  const { colors } = useMobileTheme();
  const wide = isSplitViewWidth(width);

  if (!wide) {
    return <View style={styles.single}>{master}</View>;
  }

  return (
    <View style={[styles.split, { backgroundColor: colors.canvas }]}>
      <View
        style={[
          styles.masterPane,
          {
            width: Math.min(masterWidth, Math.round(width * 0.42)),
            borderRightColor: colors.border,
          },
        ]}
      >
        {master}
      </View>
      <View style={styles.detailPane}>{detail}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  single: {
    flex: 1,
  },
  split: {
    flex: 1,
    flexDirection: "row",
  },
  masterPane: {
    borderRightWidth: 1,
  },
  detailPane: {
    flex: 1,
  },
});
