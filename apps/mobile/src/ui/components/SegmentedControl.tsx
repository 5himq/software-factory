import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  dynamicTypeProps,
  minTouchTarget,
  radii,
  shadows,
  spacing,
  tabularNums,
  typography,
  useMobileTheme,
} from "../theme.ts";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly count?: number;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}

/**
 * Apple HIG segmented control with high-contrast elevated thumb, tabular
 * counts, and minimum accessible touch height.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
  accessibilityLabel,
}: SegmentedControlProps<T>) {
  const { colors, mode } = useMobileTheme();
  const thumbShadow = mode === "light" ? shadows.native.card : shadows.native.none;

  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.track,
        {
          backgroundColor: colors.sunken,
          borderColor: colors.border,
        },
        disabled && styles.disabled,
      ]}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => {
              if (!selected) onChange(option.value);
            }}
            style={({ pressed }) => [
              styles.segment,
              selected && [
                styles.selectedSegment,
                {
                  backgroundColor: mode === "dark" ? colors.elevated : colors.surface,
                  borderColor: colors.border,
                },
                thumbShadow,
              ],
              pressed && !disabled && !selected && styles.pressed,
            ]}
          >
            <Text
              {...dynamicTypeProps("label")}
              numberOfLines={1}
              style={[
                styles.label,
                { color: selected ? colors.ink : colors.muted },
                selected && styles.selectedLabel,
              ]}
            >
              {option.label}
            </Text>
            {typeof option.count === "number" && (
              <Text
                {...dynamicTypeProps("caption")}
                style={[
                  styles.count,
                  tabularNums,
                  {
                    color: selected ? colors.accent : colors.muted,
                    backgroundColor: selected ? colors.selectedBg : "transparent",
                  },
                ]}
              >
                {option.count}
              </Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: "row",
    alignItems: "center",
    padding: 3,
    borderRadius: radii.mobile.lg,
    borderWidth: 1,
    gap: 3,
  },
  segment: {
    flex: 1,
    minHeight: Math.max(38, minTouchTarget - 6),
    borderRadius: radii.mobile.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing[8],
    paddingVertical: spacing[6],
    gap: spacing[6],
  },
  selectedSegment: {
    borderWidth: StyleSheet.hairlineWidth,
  },
  label: {
    ...typography.label,
    textAlign: "center",
  },
  selectedLabel: {
    fontWeight: "700",
  },
  count: {
    ...typography.caption,
    fontWeight: "700",
    paddingHorizontal: spacing[6],
    paddingVertical: 1,
    borderRadius: radii.mobile.pill,
    overflow: "hidden",
  },
  disabled: {
    opacity: 0.48,
  },
  pressed: {
    opacity: 0.72,
  },
});
