import { StyleSheet, Text, View } from "react-native";
import { dynamicTypeProps, radii, spacing, typography, useMobileTheme } from "../theme.ts";
import { Button } from "./Button.tsx";
import { TabIcon, type TabIconName } from "./TabIcon.tsx";

export interface EmptyStateProps {
  icon: TabIconName;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function EmptyState({ icon, title, description, actionLabel, onAction }: EmptyStateProps) {
  const { colors } = useMobileTheme();

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.surface,
          borderColor: colors.border,
        },
      ]}
    >
      <View
        style={[
          styles.iconCircle,
          {
            backgroundColor: colors.sunken,
            borderColor: colors.border,
          },
        ]}
      >
        <TabIcon name={icon} size={24} color={colors.muted} />
      </View>
      <Text
        {...dynamicTypeProps("heading")}
        accessibilityRole="header"
        style={[styles.title, { color: colors.ink }]}
      >
        {title}
      </Text>
      <Text {...dynamicTypeProps("body")} style={[styles.description, { color: colors.muted }]}>
        {description}
      </Text>
      {actionLabel && onAction ? (
        <View style={styles.action}>
          <Button label={actionLabel} variant="secondary" onPress={onAction} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: spacing[32],
    paddingHorizontal: spacing[24],
    borderRadius: radii.mobile.xl,
    borderWidth: 1,
    gap: spacing[8],
  },
  iconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing[4],
  },
  title: {
    ...typography.heading,
    textAlign: "center",
  },
  description: {
    ...typography.body,
    textAlign: "center",
    maxWidth: 340,
  },
  action: {
    marginTop: spacing[8],
  },
});
