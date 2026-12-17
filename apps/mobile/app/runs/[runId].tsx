import { MOBILE_RUN_ID_PATTERN } from "@agentrail/contracts";
import { Redirect, Stack, useLocalSearchParams } from "expo-router";
import { ActivityIndicator, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileSession } from "../../src/auth/context.tsx";
import { useMobileReviewRuntime } from "../../src/review/context.tsx";
import { RunReviewScreen } from "../../src/review/RunReviewScreen.tsx";
import { useMobileTheme } from "../../src/ui/theme.ts";

export default function RunRoute() {
  const { runId } = useLocalSearchParams<{ runId?: string }>();
  const runtime = useMobileReviewRuntime();
  const { state } = useMobileSession();
  const { colors, styles } = useMobileTheme();
  const validRun = typeof runId === "string" && MOBILE_RUN_ID_PATTERN.test(runId);

  if (state.status === "signed_out" || state.status === "restore_error") {
    return <Redirect href="/(auth)/login" />;
  }

  return (
    <>
      <Stack.Screen options={{ title: "Run details" }} />
      {state.status === "hydrating" || state.status === "signing_in" ? (
        <SafeAreaView edges={["bottom", "left", "right"]} style={[styles.screen, { padding: 20 }]}>
          <ActivityIndicator color={colors.accent} accessibilityLabel="Restoring session" />
        </SafeAreaView>
      ) : validRun && runtime ? (
        <RunReviewScreen
          key={[runtime.deviceSessionId, runtime.workspaceId, runId].join("/")}
          runId={runId}
          runtime={{
            ...runtime,
            role: state.status === "signed_in" ? state.activeWorkspace?.role : undefined,
          }}
        />
      ) : (
        <SafeAreaView edges={["bottom", "left", "right"]} style={[styles.screen, { padding: 20 }]}>
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.body}>
            {validRun ? "Sign in to a workspace to review this run." : "This run link is invalid."}
          </Text>
        </SafeAreaView>
      )}
    </>
  );
}
