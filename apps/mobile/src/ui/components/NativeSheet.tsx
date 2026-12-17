import type { ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  dynamicTypeProps,
  minTouchTarget,
  radii,
  spacing,
  typography,
  useMobileTheme,
} from "../theme.ts";

export interface NativeSheetProps {
  visible: boolean;
  title: string;
  subtitle?: string;
  closeLabel?: string;
  dismissDisabled?: boolean;
  onClose: () => void;
  children: ReactNode;
  scrollable?: boolean;
}

/**
 * Native iOS `pageSheet` / Android bottom sheet modal with grabber handle,
 * safe-area insets, accessible header bar, and keyboard avoidance.
 */
export function NativeSheet({
  visible,
  title,
  subtitle,
  closeLabel = "Done",
  dismissDisabled = false,
  onClose,
  children,
  scrollable = true,
}: NativeSheetProps) {
  const { colors } = useMobileTheme();
  const isIos = Platform.OS === "ios";

  const sheetBody = (
    <SafeAreaView
      edges={isIos ? ["bottom", "left", "right"] : ["bottom", "left", "right"]}
      style={[
        styles.sheet,
        {
          backgroundColor: colors.surface,
          borderColor: colors.border,
        },
        !isIos && styles.androidSheet,
      ]}
    >
      <View style={styles.grabberRow} accessible={false}>
        <View style={[styles.grabber, { backgroundColor: colors.borderStrong }]} />
      </View>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.headerText}>
          <Text
            {...dynamicTypeProps("heading")}
            accessibilityRole="header"
            numberOfLines={1}
            style={[styles.title, { color: colors.ink }]}
          >
            {title}
          </Text>
          {subtitle ? (
            <Text
              {...dynamicTypeProps("caption")}
              numberOfLines={2}
              style={[styles.subtitle, { color: colors.muted }]}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={closeLabel}
          accessibilityState={{ disabled: dismissDisabled }}
          disabled={dismissDisabled}
          onPress={onClose}
          style={({ pressed }) => [
            styles.closeButton,
            dismissDisabled && styles.disabled,
            pressed && !dismissDisabled && styles.pressed,
          ]}
        >
          <Text
            {...dynamicTypeProps("subheading")}
            style={[styles.closeLabel, { color: colors.accent }]}
          >
            {closeLabel}
          </Text>
        </Pressable>
      </View>
      <KeyboardAvoidingView
        style={styles.bodyContainer}
        behavior={isIos ? "padding" : undefined}
        keyboardVerticalOffset={isIos ? 24 : 0}
      >
        {scrollable ? (
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>
        ) : (
          <View style={styles.scrollContent}>{children}</View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );

  if (isIos) {
    return (
      <Modal
        visible={visible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => {
          if (!dismissDisabled) onClose();
        }}
      >
        <View
          accessibilityViewIsModal
          style={[styles.iosRoot, { backgroundColor: colors.surface }]}
        >
          {sheetBody}
        </View>
      </Modal>
    );
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={() => {
        if (!dismissDisabled) onClose();
      }}
    >
      <View
        accessibilityViewIsModal
        style={[styles.androidOverlay, { backgroundColor: colors.scrim }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss sheet"
          style={styles.backdrop}
          disabled={dismissDisabled}
          onPress={() => {
            if (!dismissDisabled) onClose();
          }}
        />
        {sheetBody}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  iosRoot: {
    flex: 1,
  },
  androidOverlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    flex: 1,
  },
  sheet: {
    flex: 1,
    width: "100%",
  },
  androidSheet: {
    flex: 0,
    maxHeight: "88%",
    borderTopLeftRadius: radii.mobile.xl,
    borderTopRightRadius: radii.mobile.xl,
    borderTopWidth: 1,
    overflow: "hidden",
  },
  grabberRow: {
    alignItems: "center",
    paddingTop: spacing[8],
    paddingBottom: spacing[4],
  },
  grabber: {
    width: 38,
    height: 4,
    borderRadius: 2,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing[12],
    paddingHorizontal: spacing[16],
    paddingVertical: spacing[12],
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerText: {
    flex: 1,
    gap: spacing[2],
  },
  title: {
    ...typography.heading,
  },
  subtitle: {
    ...typography.caption,
  },
  closeButton: {
    minHeight: minTouchTarget,
    minWidth: minTouchTarget,
    alignItems: "flex-end",
    justifyContent: "center",
    paddingHorizontal: spacing[4],
  },
  closeLabel: {
    ...typography.subheading,
  },
  bodyContainer: {
    flex: 1,
  },
  scrollContent: {
    padding: spacing[16],
    gap: spacing[16],
  },
  disabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.72,
  },
});
