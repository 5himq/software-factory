import type { RunStatus, RunSummary } from "@agentrail/contracts";
import type { SemanticStatusKey } from "@agentrail/design-tokens";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, RefreshControl, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileSession } from "../../src/auth/context.tsx";
import { useMobileInbox } from "../../src/inbox/context.tsx";
import { isTerminalRunStatus } from "../../src/model/navigation.ts";
import {
  Button,
  Card,
  EmptyState,
  NativeSheet,
  SegmentedControl,
  StatusPill,
  TabIcon,
} from "../../src/ui/components/index.ts";
import {
  createMobileStyles,
  dynamicTypeProps,
  radii,
  spacing,
  tabularNums,
  typography,
  useMobileStyles,
  useMobileTheme,
} from "../../src/ui/theme.ts";

type SessionFilter = "active" | "needs_input" | "all";

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  const totalMinutes = Math.floor(ms / 60_000);
  if (totalMinutes < 1) return "<1m";
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function sessionStatusMeta(status: RunStatus): { label: string; key: SemanticStatusKey } {
  switch (status) {
    case "running":
      return { label: "Running", key: "running" };
    case "verifying":
      return { label: "Verifying", key: "running" };
    case "queued":
      return { label: "Queued", key: "neutral" };
    case "awaiting_approval":
      return { label: "Needs approval", key: "waiting" };
    case "awaiting_input":
      return { label: "Needs input", key: "waiting" };
    case "blocked":
      return { label: "Blocked", key: "blocked" };
    case "succeeded":
      return { label: "Succeeded", key: "pass" };
    case "failed":
    case "rejected":
      return { label: status === "failed" ? "Failed" : "Rejected", key: "fail" };
    default:
      return { label: status.replaceAll("_", " "), key: "neutral" };
  }
}

function needsHumanInput(status: RunStatus): boolean {
  return status === "awaiting_input" || status === "awaiting_approval" || status === "blocked";
}

export default function SessionsScreen() {
  const { state } = useMobileSession();
  const { inbox, controller: inboxController } = useMobileInbox();
  const { colors, styles: baseStyles } = useMobileTheme();
  const { styles } = useMobileStyles(sessionStyles);
  const router = useRouter();

  const [filter, setFilter] = useState<SessionFilter>("active");
  const [runs, setRuns] = useState<readonly RunSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [showPairingSheet, setShowPairingSheet] = useState(false);

  const session = state.status === "signed_in" ? state : null;
  const workspaceClient = session?.signingOut ? null : (session?.workspaceClient ?? null);
  const workspaceId = session?.activeWorkspace?.id ?? null;

  const loadRuns = useCallback(async () => {
    if (!workspaceClient) {
      setRuns([]);
      return;
    }
    setLoading(true);
    setError(undefined);
    const result = await workspaceClient.listRuns();
    if (result.ok) {
      setRuns(result.value);
    } else {
      setError("Couldn’t load active sessions. Pull down to retry.");
    }
    setLoading(false);
  }, [workspaceClient]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload sessions whenever the workspace or live event cursor advances.
  useEffect(() => {
    void loadRuns();
  }, [loadRuns, workspaceId, inbox.lastEventId]);

  const activeRuns = useMemo(() => runs.filter((run) => !isTerminalRunStatus(run.status)), [runs]);

  const needsInputRuns = useMemo(
    () => activeRuns.filter((run) => needsHumanInput(run.status)),
    [activeRuns],
  );

  const visibleRuns = useMemo(() => {
    if (filter === "active") return activeRuns.filter((run) => !needsHumanInput(run.status));
    if (filter === "needs_input") return needsInputRuns;
    return activeRuns;
  }, [filter, activeRuns, needsInputRuns]);

  if (!session) return null;

  return (
    <SafeAreaView style={baseStyles.screen} edges={["top", "left", "right"]}>
      <FlatList
        data={visibleRuns}
        keyExtractor={(run) => run.id}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => {
              void loadRuns();
              void inboxController.resumeStream();
            }}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.headerRow}>
              <View style={baseStyles.grow}>
                <Text
                  {...dynamicTypeProps("largeTitle")}
                  accessibilityRole="header"
                  style={baseStyles.largeTitle}
                >
                  Sessions
                </Text>
                <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                  Live agent sessions and paired fleets
                </Text>
              </View>
              <StatusPill
                status={activeRuns.length > 0 ? "running" : "neutral"}
                label={`${activeRuns.length} live`}
                compact
              />
            </View>

            <Card
              onPress={() => setShowPairingSheet(true)}
              accessibilityLabel="Pair Desktop via QR"
              accessibilityHint="Opens local desktop pairing instructions"
              style={styles.pairCard}
            >
              <View style={styles.pairIconBox}>
                <TabIcon name="qr" size={22} color={colors.accent} />
              </View>
              <View style={baseStyles.grow}>
                <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                  Pair Desktop via QR
                </Text>
                <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                  End-to-end encrypted local factory session over LAN or relay
                </Text>
              </View>
              <TabIcon name="chevron" size={16} color={colors.muted} />
            </Card>

            <SegmentedControl<SessionFilter>
              accessibilityLabel="Filter live sessions"
              value={filter}
              onChange={setFilter}
              options={[
                {
                  value: "active",
                  label: "Active",
                  count: activeRuns.length - needsInputRuns.length,
                },
                { value: "needs_input", label: "Needs Input", count: needsInputRuns.length },
                { value: "all", label: "All", count: activeRuns.length },
              ]}
            />

            {error ? (
              <Text accessibilityRole="alert" style={baseStyles.error}>
                {error}
              </Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          !loading ? (
            <EmptyState
              icon="sessions"
              title={filter === "needs_input" ? "No sessions waiting on you" : "No live sessions"}
              description={
                filter === "needs_input"
                  ? "Agent runs paused for human input or approvals will appear here."
                  : "Start a new task from the Runs tab or pair a local desktop to watch live agent execution."
              }
              actionLabel="Open Runs"
              onAction={() => router.push("/(tabs)/runs")}
            />
          ) : undefined
        }
        renderItem={({ item }) => {
          const meta = sessionStatusMeta(item.status);
          const stageLabel =
            item.currentStage ?? item.stages.find((s) => s.state === "running")?.id;
          return (
            <Card
              onPress={() => router.push({ pathname: "/runs/[runId]", params: { runId: item.id } })}
              accessibilityHint="Opens run details"
              style={styles.sessionCard}
            >
              <View style={styles.cardTop}>
                <StatusPill status={meta.key} label={meta.label} compact />
                <Text {...dynamicTypeProps("monoSmall")} style={[styles.metaMono, tabularNums]}>
                  {item.id}
                </Text>
              </View>
              <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                {item.workItem.title}
              </Text>
              {item.detail ? (
                <Text {...dynamicTypeProps("callout")} numberOfLines={2} style={styles.detail}>
                  {item.detail}
                </Text>
              ) : null}
              <View style={styles.metaRow}>
                <View style={styles.metaChip}>
                  <TabIcon name="terminal" size={14} color={colors.muted} />
                  <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                    {stageLabel ? `${item.workflow.name} · ${stageLabel}` : item.workflow.name}
                  </Text>
                </View>
                <Text {...dynamicTypeProps("monoSmall")} style={[styles.metaMono, tabularNums]}>
                  {item.gates.passed}/{item.gates.total} gates ·{" "}
                  {formatDuration(item.time.activeMs)}
                </Text>
              </View>
            </Card>
          );
        }}
      />

      <NativeSheet
        visible={showPairingSheet}
        title="Pair Local Desktop"
        subtitle="Encrypted desktop pairing (ADR-0031)"
        onClose={() => setShowPairingSheet(false)}
      >
        <Card style={styles.sheetInfoCard}>
          <View style={baseStyles.row}>
            <TabIcon name="shield" size={20} color={colors.accent} />
            <Text
              {...dynamicTypeProps("subheading")}
              style={[baseStyles.subheading, baseStyles.grow]}
            >
              Zero-trust Noise pairing
            </Text>
          </View>
          <Text {...dynamicTypeProps("body")} style={styles.detail}>
            Scan a one-time QR code shown by your local AgentRail desktop daemon to establish an
            end-to-end encrypted X25519 + ChaCha20-Poly1305 session. Camera permission is requested
            only when you launch the scanner, with a manual one-time code fallback.
          </Text>
          <StatusPill status="running" label="QR scanner ships with desktop pairing" compact />
        </Card>
        <Button
          label="Got it"
          variant="primary"
          fullWidth
          onPress={() => setShowPairingSheet(false)}
        />
      </NativeSheet>
    </SafeAreaView>
  );
}

const sessionStyles = createMobileStyles((colors) =>
  StyleSheet.create({
    listContent: {
      padding: spacing[16],
      paddingBottom: spacing[32],
      gap: spacing[12],
      width: "100%",
      maxWidth: 720,
      alignSelf: "center",
    },
    header: {
      gap: spacing[12],
      marginBottom: spacing[4],
    },
    headerRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing[12],
    },
    pairCard: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[12],
    },
    pairIconBox: {
      width: 40,
      height: 40,
      borderRadius: radii.mobile.md,
      backgroundColor: colors.selectedBg,
      alignItems: "center",
      justifyContent: "center",
    },
    sessionCard: {
      gap: spacing[8],
    },
    cardTop: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing[8],
    },
    detail: {
      ...typography.callout,
      color: colors.muted,
    },
    metaRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      flexWrap: "wrap",
      gap: spacing[8],
      paddingTop: spacing[4],
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
    },
    metaChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[6],
    },
    metaMono: {
      ...typography.monoSmall,
      color: colors.muted,
    },
    sheetInfoCard: {
      gap: spacing[12],
      backgroundColor: colors.canvas,
    },
  }),
);
