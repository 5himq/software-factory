import { Redirect, Stack, Tabs } from "expo-router";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { useMobileSession } from "../../src/auth/context.tsx";
import { MobileInboxProvider, useMobileInbox } from "../../src/inbox/context.tsx";
import { computeInboxBadgeCount } from "../../src/model/navigation.ts";
import { TabIcon } from "../../src/ui/components/TabIcon.tsx";
import { tabularNums, useMobileTheme } from "../../src/ui/theme.ts";

function TabsNavigator() {
  const { state } = useMobileSession();
  const { inbox } = useMobileInbox();
  const { colors } = useMobileTheme();
  const workspaceId = state.status === "signed_in" ? (state.activeWorkspace?.id ?? null) : null;
  const currentInbox = inbox.workspaceId === workspaceId ? inbox : null;
  const inboxBadge = currentInbox ? computeInboxBadgeCount(currentInbox) : 0;
  const resolveColor = (color: unknown, focused: boolean) =>
    typeof color === "string" ? color : focused ? colors.accent : colors.muted;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarLabelPosition: "below-icon",
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          borderTopWidth: StyleSheet.hairlineWidth,
          paddingTop: 6,
          height: Platform.OS === "ios" ? 84 : 66,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: "600",
          marginBottom: Platform.OS === "ios" ? 2 : 6,
        },
        tabBarBadgeStyle: {
          ...tabularNums,
          backgroundColor: colors.status.fail.fill,
          color: "#FFFFFF",
          fontSize: 11,
          fontWeight: "700",
        },
        sceneStyle: { backgroundColor: colors.canvas },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Inbox",
          tabBarAccessibilityLabel:
            inboxBadge > 0 ? `Inbox, ${inboxBadge} items need attention` : "Inbox",
          ...(inboxBadge > 0 ? { tabBarBadge: inboxBadge > 99 ? "99+" : inboxBadge } : {}),
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="inbox" color={resolveColor(color, focused)} focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="sessions"
        options={{
          title: "Sessions",
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="sessions" color={resolveColor(color, focused)} focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="runs"
        options={{
          title: "Runs",
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="runs" color={resolveColor(color, focused)} focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="insights"
        options={{
          title: "Insights",
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="insights" color={resolveColor(color, focused)} focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: "Control",
          tabBarIcon: ({ color, focused }) => (
            <TabIcon name="control" color={resolveColor(color, focused)} focused={focused} />
          ),
        }}
      />
    </Tabs>
  );
}

export default function TabsLayout() {
  const { state } = useMobileSession();
  const { colors, styles } = useMobileTheme();

  if (state.status === "hydrating") {
    return (
      <View style={[styles.screen, { justifyContent: "center" }]}>
        <ActivityIndicator color={colors.accent} accessibilityLabel="Restoring session" />
      </View>
    );
  }
  if (state.status !== "signed_in") return <Redirect href="/(auth)/login" />;

  return (
    <MobileInboxProvider>
      <Stack.Screen options={{ headerShown: false }} />
      <TabsNavigator />
    </MobileInboxProvider>
  );
}
