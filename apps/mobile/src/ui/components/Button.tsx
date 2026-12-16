import {
  ActivityIndicator,
  Pressable,
  type StyleProp,
  StyleSheet,
  Text,
  type ViewStyle,
} from "react-native";
import {
  dynamicTypeProps,
  minTouchTarget,
  radii,
  spacing,
  typography,
  useMobileTheme,
} from "../theme.ts";
import { TabIcon, type TabIconName } from "./TabIcon.tsx";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "destructive";

export interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  icon?: TabIconName;
  disabled?: boolean;
  loading?: boolean;
  fullWidth?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}

export function Button({
  label,
  onPress,
  variant = "primary",
  icon,
  disabled = false,
  loading = false,
  fullWidth = false,
  accessibilityLabel,
  accessibilityHint,
  style,
}: ButtonProps) {
  const { colors } = useMobileTheme();
  const isDisabled = disabled || loading;

  const containerColors: Record<ButtonVariant, ViewStyle> = {
    primary: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
      borderWidth: 1,
    },
    secondary: {
      backgroundColor: colors.sunken,
      borderColor: colors.border,
      borderWidth: 1,
    },
    ghost: {
      backgroundColor: "transparent",
      borderColor: "transparent",
      borderWidth: 1,
    },
    destructive: {
      backgroundColor: colors.status.fail.bg,
      borderColor: colors.status.fail.border ?? colors.status.fail.fg,
      borderWidth: 1,
    },
  };

  const labelColors: Record<ButtonVariant, string> = {
    primary: colors.onPrimary,
    secondary: colors.ink,
    ghost: colors.accent,
    destructive: colors.status.fail.fg,
  };

  const fg = labelColors[variant];

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        containerColors[variant],
        fullWidth && styles.fullWidth,
        isDisabled && styles.disabled,
        pressed && !isDisabled && styles.pressed,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} size="small" />
      ) : (
        <>
          {icon && <TabIcon name={icon} size={17} color={fg} />}
          <Text
            {...dynamicTypeProps("subheading")}
            numberOfLines={1}
            style={[styles.label, { color: fg }]}
          >
            {label}
          </Text>
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: minTouchTarget,
    paddingHorizontal: spacing[16],
    paddingVertical: spacing[8],
    borderRadius: radii.mobile.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing[8],
  },
  fullWidth: {
    width: "100%",
  },
  label: {
    ...typography.subheading,
    textAlign: "center",
  },
  disabled: {
    opacity: 0.48,
  },
  pressed: {
    opacity: 0.78,
  },
});
