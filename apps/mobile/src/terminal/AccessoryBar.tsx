import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import {
  dynamicTypeProps,
  minTouchTarget,
  radii,
  spacing,
  typography,
  useMobileTheme,
} from "../ui/theme.ts";
import { type Modifiers, TERMINAL_KEYS, type TerminalKey } from "./model.ts";

/** The keys a touch keyboard lacks, pinned above it. */
export function AccessoryBar({
  modifiers,
  disabled,
  onKey,
}: {
  modifiers: Modifiers;
  disabled: boolean;
  onKey: (key: TerminalKey) => void;
}) {
  const { colors } = useMobileTheme();
  return (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="always"
      showsHorizontalScrollIndicator={false}
      style={[styles.bar, { borderTopColor: colors.border, backgroundColor: colors.surface }]}
      contentContainerStyle={styles.keys}
    >
      {TERMINAL_KEYS.map((key) => {
        const armed = "modifier" in key && modifiers[key.modifier];
        return (
          <Pressable
            key={key.id}
            accessibilityRole="button"
            accessibilityLabel={key.accessibilityLabel}
            accessibilityState={{ disabled, selected: armed }}
            disabled={disabled}
            onPress={() => onKey(key)}
            style={({ pressed }) => [
              styles.key,
              {
                backgroundColor: armed ? colors.primary : colors.sunken,
                borderColor: colors.border,
              },
              (pressed || disabled) && styles.dimmed,
            ]}
          >
            <Text
              {...dynamicTypeProps("mono")}
              style={[styles.label, { color: armed ? colors.onPrimary : colors.ink }]}
            >
              {key.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  bar: { flexGrow: 0, borderTopWidth: StyleSheet.hairlineWidth },
  keys: { gap: spacing[6], padding: spacing[6] },
  key: {
    minWidth: minTouchTarget,
    minHeight: minTouchTarget,
    paddingHorizontal: spacing[8],
    borderRadius: radii.mobile.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { ...typography.mono },
  dimmed: { opacity: 0.5 },
});
