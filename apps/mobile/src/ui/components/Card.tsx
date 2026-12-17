import type { ReactNode } from "react";
import { Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { radii, shadows, spacing, useMobileTheme } from "../theme.ts";

export interface CardProps {
  children: ReactNode;
  onPress?: () => void;
  selected?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}

export function Card({
  children,
  onPress,
  selected = false,
  accessibilityLabel,
  accessibilityHint,
  style,
}: CardProps) {
  const { colors, mode } = useMobileTheme();
  const shadow = mode === "light" ? shadows.native.card : shadows.native.none;
  const surfaceStyle: ViewStyle = {
    backgroundColor: selected ? colors.selectedBg : colors.surface,
    borderColor: selected ? colors.accent : colors.border,
    borderWidth: selected ? 1.5 : 1,
    ...shadow,
  };

  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ selected }}
        onPress={onPress}
        style={({ pressed }) => [styles.card, surfaceStyle, pressed && styles.pressed, style]}
      >
        {children}
      </Pressable>
    );
  }

  return <View style={[styles.card, surfaceStyle, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radii.mobile.xl,
    padding: spacing[16],
    gap: spacing[12],
  },
  pressed: {
    opacity: 0.82,
  },
});
