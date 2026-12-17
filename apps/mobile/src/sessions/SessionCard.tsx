import { StyleSheet, Text, View } from "react-native";
import { Card, StatusPill } from "../ui/components/index.ts";
import {
  dynamicTypeProps,
  radii,
  spacing,
  tabularNums,
  typography,
  useMobileTheme,
} from "../ui/theme.ts";
import { type LiveSession, MODE_LABELS } from "./controller.ts";

export function SessionCard({ session, onPress }: { session: LiveSession; onPress: () => void }) {
  const { colors, styles: base } = useMobileTheme();
  const context = [session.hostName, session.harness, session.branch ?? session.workflow]
    .filter(Boolean)
    .join(" · ");
  return (
    <Card
      onPress={onPress}
      accessibilityLabel={`${session.unread ? "Unread. " : ""}${session.title}. ${session.statusLabel}. ${MODE_LABELS[session.mode]}. ${session.hostName}`}
      accessibilityHint="Opens the session"
      style={styles.card}
    >
      <View style={styles.row}>
        <StatusPill status={session.statusKey} label={session.statusLabel} compact />
        <Text
          {...dynamicTypeProps("caption")}
          style={[
            styles.mode,
            {
              color: session.mode === "sandbox" ? colors.muted : colors.warning,
              borderColor: session.mode === "sandbox" ? colors.border : colors.warning,
            },
          ]}
        >
          {MODE_LABELS[session.mode]}
        </Text>
        <View style={base.grow} />
        {session.unread ? <View style={[styles.dot, { backgroundColor: colors.accent }]} /> : null}
      </View>
      <Text {...dynamicTypeProps("subheading")} numberOfLines={2} style={base.subheading}>
        {session.title}
      </Text>
      {session.detail ? (
        <Text {...dynamicTypeProps("callout")} numberOfLines={2} style={base.muted}>
          {session.detail}
        </Text>
      ) : null}
      <View style={styles.row}>
        <Text
          {...dynamicTypeProps("monoSmall")}
          numberOfLines={1}
          style={[styles.context, { color: colors.muted }]}
        >
          {context}
        </Text>
        {session.queuedPrompts > 0 ? (
          <Text {...dynamicTypeProps("caption")} style={[base.muted, tabularNums]}>
            {session.queuedPrompts} queued
          </Text>
        ) : null}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing[8] },
  row: { flexDirection: "row", alignItems: "center", gap: spacing[8] },
  mode: {
    ...typography.caption,
    borderWidth: 1,
    borderRadius: radii.mobile.pill,
    paddingHorizontal: spacing[8],
    overflow: "hidden",
  },
  dot: { width: 9, height: 9, borderRadius: 5 },
  context: { ...typography.monoSmall, flex: 1 },
});
