import { terminalPalettes } from "@agentrail/design-tokens";
import { Redirect, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileSession } from "../../src/auth/context.tsx";
import { pairing } from "../../src/pairing/runtime.ts";
import { ChatView } from "../../src/sessions/ChatView.tsx";
import { Composer } from "../../src/sessions/Composer.tsx";
import { ControlPanel } from "../../src/sessions/ControlPanel.tsx";
import { MODE_LABELS } from "../../src/sessions/controller.ts";
import { createSessionDetail, type SessionView } from "../../src/sessions/detail.ts";
import { NotesDrawer } from "../../src/sessions/NotesDrawer.tsx";
import {
  confirmUser,
  type SessionsRuntime,
  useSessionsRuntime,
} from "../../src/sessions/runtime.ts";
import { TerminalInput, TerminalView } from "../../src/terminal/TerminalView.tsx";
import { Button, SegmentedControl, StatusPill } from "../../src/ui/components/index.ts";
import { dynamicTypeProps, spacing, useMobileTheme } from "../../src/ui/theme.ts";

const REFRESH_MS = 5_000;
const PREVIEW_LINES = 12;

export default function SessionRoute() {
  const { sessionId } = useLocalSearchParams<{ sessionId?: string }>();
  const { state } = useMobileSession();
  const runtime = useSessionsRuntime();
  const { colors, styles: base } = useMobileTheme();

  // The root layout doesn't guard this route, so it guards itself.
  if (state.status === "signed_out" || state.status === "restore_error") {
    return <Redirect href="/" />;
  }

  return (
    <>
      <Stack.Screen options={{ title: "Session" }} />
      {state.status === "hydrating" || state.status === "signing_in" ? (
        <View style={[base.screen, styles.padded]}>
          <ActivityIndicator color={colors.accent} accessibilityLabel="Restoring session" />
        </View>
      ) : runtime && typeof sessionId === "string" && sessionId ? (
        <SessionScreen key={sessionId} sessionKey={sessionId} runtime={runtime} />
      ) : (
        <View style={[base.screen, styles.padded]}>
          <Text accessibilityRole="alert" style={base.body}>
            {sessionId ? "Sign in to a workspace to see this session." : "This link is invalid."}
          </Text>
        </View>
      )}
    </>
  );
}

function SessionScreen({ sessionKey, runtime }: { sessionKey: string; runtime: SessionsRuntime }) {
  const { mode, colors, styles: base } = useMobileTheme();
  const detail = useMemo(
    () =>
      createSessionDetail({
        sessionKey,
        feed: runtime.feed,
        desktop: pairing,
        client: runtime.client,
        hosted: runtime.hosted,
        confirmUser,
      }),
    [sessionKey, runtime],
  );
  const state = useSyncExternalStore(detail.subscribe, detail.getSnapshot, detail.getSnapshot);
  const [notesOpen, setNotesOpen] = useState(false);

  useEffect(() => {
    detail.open();
    return () => detail.close();
  }, [detail]);

  useFocusEffect(
    useCallback(() => {
      void runtime.feed.refresh();
      const interval = setInterval(() => void runtime.feed.refresh(), REFRESH_MS);
      return () => clearInterval(interval);
    }, [runtime]),
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: The version says when the buffer changed.
  const lines = useMemo(
    () => detail.terminalLines(terminalPalettes[mode]),
    [detail, mode, state.terminalVersion],
  );
  const { session } = state;

  if (!session) {
    return (
      <View style={[base.screen, styles.padded]}>
        <ActivityIndicator color={colors.accent} accessibilityLabel="Loading session" />
        <Text {...dynamicTypeProps("callout")} style={base.muted}>
          Looking for this session. If it doesn’t appear, it has ended or its desktop is not
          connected.
        </Text>
      </View>
    );
  }

  const desktop = session.source === "desktop";
  const preview = desktop
    ? lines
        .slice(-PREVIEW_LINES)
        .map((line) => line.spans.map((span) => span.text).join(""))
        .join("\n")
        .trim()
    : undefined;

  return (
    <SafeAreaView style={base.screen} edges={["bottom", "left", "right"]}>
      <KeyboardAvoidingView
        style={base.grow}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={96}
      >
        <View style={styles.header}>
          <Text
            {...dynamicTypeProps("heading")}
            accessibilityRole="header"
            numberOfLines={2}
            style={base.heading}
          >
            {session.title}
          </Text>
          <View style={styles.row}>
            <StatusPill status={session.statusKey} label={session.statusLabel} compact />
            <Text
              {...dynamicTypeProps("monoSmall")}
              numberOfLines={1}
              style={[base.mono, base.grow, { color: colors.muted }]}
            >
              {[
                MODE_LABELS[session.mode],
                session.hostName,
                session.harness,
                session.branch ?? session.workflow,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            <Button label="Notes" variant="ghost" onPress={() => setNotesOpen(true)} />
          </View>
          <SegmentedControl<SessionView>
            accessibilityLabel="Session view"
            value={state.view}
            onChange={detail.setView}
            options={[
              { value: "chat", label: "Chat" },
              { value: "terminal", label: "Terminal" },
            ]}
          />
          {state.readOnlyReason ? (
            <Text
              {...dynamicTypeProps("caption")}
              accessibilityLiveRegion="polite"
              style={[styles.banner, { color: colors.ink, backgroundColor: colors.sunken }]}
            >
              {state.readOnlyReason}
            </Text>
          ) : null}
          {state.error ? (
            <Text {...dynamicTypeProps("caption")} accessibilityRole="alert" style={base.error}>
              {state.error}
            </Text>
          ) : null}
        </View>

        {state.view === "chat" ? (
          <>
            <View style={base.grow}>
              <ChatView cards={state.cards} notice={state.streamNotice} preview={preview} />
            </View>
            <Composer detail={detail} state={state} />
          </>
        ) : (
          <>
            <TerminalView
              lines={lines}
              fontSize={state.fontSize}
              onFontSize={detail.changeFontSize}
            />
            {desktop ? (
              <TerminalInput
                disabled={state.readOnlyReason !== undefined}
                onSend={(data) => void detail.sendTerminal(data)}
              />
            ) : (
              <ControlPanel detail={detail} state={state} />
            )}
          </>
        )}
      </KeyboardAvoidingView>
      <NotesDrawer visible={notesOpen} runtime={runtime} onClose={() => setNotesOpen(false)} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  padded: { padding: spacing[20], gap: spacing[12] },
  header: { paddingHorizontal: spacing[12], paddingTop: spacing[8], gap: spacing[8] },
  row: { flexDirection: "row", alignItems: "center", gap: spacing[8] },
  banner: { padding: spacing[8] },
});
