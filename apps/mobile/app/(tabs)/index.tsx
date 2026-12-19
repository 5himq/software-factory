import type { InboxItem, InboxItemKind, RunStatus } from "@agentrail/contracts";
import type { SemanticStatusKey } from "@agentrail/design-tokens";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import {
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileSession } from "../../src/auth/context.tsx";
import { useMobileInbox } from "../../src/inbox/context.tsx";
import { isSplitViewWidth } from "../../src/model/navigation.ts";
import { useMobileReviewRuntime } from "../../src/review/context.tsx";
import { RunReviewScreen } from "../../src/review/RunReviewScreen.tsx";
import {
  Card,
  EmptyState,
  NativeSheet,
  SegmentedControl,
  SplitView,
  StatusPill,
  TabIcon,
} from "../../src/ui/components/index.ts";
import {
  createMobileStyles,
  dynamicTypeProps,
  minTouchTarget,
  radii,
  spacing,
  typography,
  useMobileStyles,
  useMobileTheme,
} from "../../src/ui/theme.ts";

type InboxFilter = "needs_you" | "blocked" | "all";

const kindMeta: Record<InboxItemKind, { label: string; status: SemanticStatusKey }> = {
  approval: { label: "Approval requested", status: "waiting" },
  stale_approval: { label: "Artifact updated", status: "stale" },
  override_request: { label: "Override requested", status: "waiting" },
  question: { label: "Question from agent", status: "waiting" },
  inconclusive: { label: "Inconclusive gates", status: "waiting" },
  blocked: { label: "Blocked", status: "blocked" },
  returned: { label: "Changes returned", status: "blocked" },
};

const connectionMeta = {
  connecting: { label: "Connecting", status: "running" as SemanticStatusKey },
  live: { label: "Live", status: "pass" as SemanticStatusKey },
  reconnecting: { label: "Reconnecting", status: "running" as SemanticStatusKey },
  paused: { label: "Paused", status: "neutral" as SemanticStatusKey },
  unavailable: { label: "Offline", status: "waiting" as SemanticStatusKey },
  stopped: { label: "Stopped", status: "neutral" as SemanticStatusKey },
};

type Row = {
  id: string;
  runId: string;
  title: string;
  label: string;
  status: SemanticStatusKey;
  detail?: string;
};

function runStatusKey(status: RunStatus): SemanticStatusKey {
  if (status === "blocked") return "blocked";
  if (status === "awaiting_approval" || status === "awaiting_input") return "waiting";
  if (status === "failed" || status === "rejected") return "fail";
  if (status === "succeeded") return "pass";
  if (status === "running" || status === "verifying" || status === "queued") return "running";
  return "neutral";
}

function inboxRow(item: InboxItem): Row {
  const meta = kindMeta[item.kind];
  return {
    id: `inbox-${item.id}`,
    runId: item.run.id,
    title: item.title,
    label: meta.label,
    status: meta.status,
    detail: item.why,
  };
}

export default function InboxScreen() {
  const { state, controller: auth } = useMobileSession();
  const { inbox, controller } = useMobileInbox();
  const runtime = useMobileReviewRuntime();
  const { colors, styles: baseStyles } = useMobileTheme();
  const { styles } = useMobileStyles(inboxStyles);
  const { width } = useWindowDimensions();
  const wide = isSplitViewWidth(width);
  const router = useRouter();

  const [filter, setFilter] = useState<InboxFilter>("needs_you");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [showWorkspaces, setShowWorkspaces] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string>();

  const session = state.status === "signed_in" ? state : null;
  const workspaceId = session?.activeWorkspace?.id ?? null;
  const currentInbox = inbox.workspaceId === workspaceId ? inbox : null;
  const connection = currentInbox?.connection ?? "connecting";

  const needsReviewRows = useMemo(
    () => currentInbox?.needsReview.map(inboxRow) ?? [],
    [currentInbox?.needsReview],
  );
  const blockedRows = useMemo(
    () => currentInbox?.blocked.map(inboxRow) ?? [],
    [currentInbox?.blocked],
  );
  const runningRows = useMemo<Row[]>(
    () =>
      currentInbox?.running.map((run) => ({
        id: `run-${run.id}`,
        runId: run.id,
        title: run.workItem.title,
        label: run.status.replaceAll("_", " "),
        status: runStatusKey(run.status),
        ...(run.detail ? { detail: run.detail } : {}),
      })) ?? [],
    [currentInbox?.running],
  );

  const sections = useMemo(() => {
    const all: { title: string; empty: string; data: Row[] }[] = [];
    if (filter === "needs_you" || filter === "all") {
      all.push({
        title: "Needs your review",
        empty: "No decisions waiting for you.",
        data: needsReviewRows,
      });
    }
    if (filter === "blocked" || filter === "all") {
      all.push({
        title: "Blocked",
        empty: "No blocked or returned runs.",
        data: blockedRows,
      });
    }
    if (filter === "all") {
      all.push({
        title: "Active runs",
        empty: "No active runs.",
        data: runningRows,
      });
    }
    return all;
  }, [filter, needsReviewRows, blockedRows, runningRows]);

  if (!session) return null;

  async function selectWorkspace(id: string) {
    setSelecting(true);
    setWorkspaceError(undefined);
    const result = await auth.selectWorkspace(id);
    setSelecting(false);
    if (result.ok) {
      setSelectedRunId(null);
      setShowWorkspaces(false);
    } else {
      setWorkspaceError(result.error.message);
    }
  }

  function openRun(runId: string) {
    if (wide && runtime) {
      setSelectedRunId(runId);
      return;
    }
    router.push({ pathname: "/runs/[runId]", params: { runId } });
  }

  const totalVisible = sections.reduce((sum, s) => sum + s.data.length, 0);
  const conn = connectionMeta[connection];

  const master = (
    <SafeAreaView style={baseStyles.screen} edges={["top", "left", "right"]}>
      <SectionList
        sections={workspaceId ? sections : []}
        stickySectionHeadersEnabled={false}
        keyExtractor={(row) => row.id}
        contentContainerStyle={[styles.listContent, !wide && styles.centeredList]}
        refreshControl={
          workspaceId ? (
            <RefreshControl
              refreshing={currentInbox?.refreshing ?? true}
              onRefresh={() => void controller.resumeStream()}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          ) : undefined
        }
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.headerTopRow}>
              <Text
                {...dynamicTypeProps("largeTitle")}
                accessibilityRole="header"
                style={baseStyles.largeTitle}
              >
                Inbox
              </Text>
              <StatusPill status={conn.status} label={conn.label} compact />
            </View>
            {session.activeWorkspace ? (
              <Pressable
                accessibilityLabel={`Switch workspace, current workspace ${session.activeWorkspace.name}`}
                accessibilityRole="button"
                disabled={session.signingOut}
                onPress={() => {
                  setWorkspaceError(undefined);
                  setShowWorkspaces(true);
                }}
                style={({ pressed }) => [styles.workspaceButton, pressed && baseStyles.pressed]}
              >
                <View style={styles.workspaceInfo}>
                  <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                    Workspace
                  </Text>
                  <Text
                    {...dynamicTypeProps("subheading")}
                    numberOfLines={1}
                    style={baseStyles.subheading}
                  >
                    {session.activeWorkspace.name}
                  </Text>
                </View>
                <StatusPill status="neutral" label={session.activeWorkspace.role} compact />
                <TabIcon name="chevron" size={16} color={colors.muted} />
              </Pressable>
            ) : (
              <EmptyState
                icon="inbox"
                title="No workspaces yet"
                description="Your account does not belong to any workspaces on this server yet."
              />
            )}
            {workspaceId ? (
              <SegmentedControl<InboxFilter>
                accessibilityLabel="Filter inbox items"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "needs_you", label: "Needs You", count: needsReviewRows.length },
                  { value: "blocked", label: "Blocked", count: blockedRows.length },
                  {
                    value: "all",
                    label: "All",
                    count: needsReviewRows.length + blockedRows.length + runningRows.length,
                  },
                ]}
              />
            ) : null}
            {currentInbox?.error ? (
              <Text accessibilityRole="alert" style={baseStyles.error}>
                {currentInbox.error}
              </Text>
            ) : null}
          </View>
        }
        ListFooterComponent={
          workspaceId && totalVisible === 0 && !currentInbox?.refreshing && !currentInbox?.error ? (
            <View style={styles.emptyWrap}>
              <EmptyState
                icon="inbox"
                title={filter === "blocked" ? "No blocked runs" : "All caught up"}
                description={
                  filter === "blocked"
                    ? "Runs that hit a block or returned changes will surface here."
                    : "Decisions waiting for your review will appear here in real time."
                }
              />
            </View>
          ) : undefined
        }
        renderSectionHeader={({ section }) =>
          filter === "all" ? (
            <View style={styles.sectionHeader}>
              <Text
                {...dynamicTypeProps("subheading")}
                accessibilityRole="header"
                style={styles.sectionTitle}
              >
                {section.title}
              </Text>
              {section.data.length === 0 && !currentInbox?.refreshing && !currentInbox?.error ? (
                <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                  {section.empty}
                </Text>
              ) : null}
            </View>
          ) : null
        }
        renderItem={({ item }) => (
          <Card
            onPress={() => openRun(item.runId)}
            selected={wide && selectedRunId === item.runId}
            accessibilityHint="Opens run review"
            style={styles.rowCard}
          >
            <View style={styles.rowHeader}>
              <StatusPill status={item.status} label={item.label} compact />
              <TabIcon name="chevron" size={16} color={colors.muted} />
            </View>
            <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
              {item.title}
            </Text>
            {item.detail ? (
              <Text {...dynamicTypeProps("callout")} numberOfLines={2} style={styles.detail}>
                {item.detail}
              </Text>
            ) : null}
          </Card>
        )}
      />
      <NativeSheet
        visible={showWorkspaces}
        title="Switch Workspace"
        subtitle={session.serverOrigin}
        onClose={() => setShowWorkspaces(false)}
        dismissDisabled={selecting}
      >
        <View style={styles.sheetList}>
          {session.workspaces.map((workspace) => {
            const selected = workspace.id === workspaceId;
            return (
              <Pressable
                key={workspace.id}
                accessibilityRole="button"
                accessibilityState={{ selected, disabled: selecting }}
                disabled={selecting}
                onPress={() => void selectWorkspace(workspace.id)}
                style={({ pressed }) => [
                  styles.workspaceRow,
                  selected && styles.workspaceRowSelected,
                  pressed && baseStyles.pressed,
                ]}
              >
                <View style={baseStyles.grow}>
                  <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                    {workspace.name}
                  </Text>
                  <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                    {workspace.slug}
                  </Text>
                </View>
                <StatusPill
                  status={selected ? "running" : "neutral"}
                  label={workspace.role}
                  compact
                />
              </Pressable>
            );
          })}
        </View>
        {workspaceError ? (
          <Text accessibilityRole="alert" style={baseStyles.error}>
            {workspaceError}
          </Text>
        ) : null}
      </NativeSheet>
    </SafeAreaView>
  );

  const detail =
    selectedRunId && runtime ? (
      <RunReviewScreen key={selectedRunId} runId={selectedRunId} runtime={runtime} />
    ) : (
      <SafeAreaView style={styles.detailEmpty} edges={["top", "bottom", "right"]}>
        <EmptyState
          icon="inbox"
          title="Select a decision"
          description="Choose a run from the Decision Inbox to inspect verification gates, diffs, and approval controls."
        />
      </SafeAreaView>
    );

  return <SplitView master={master} detail={detail} />;
}

const inboxStyles = createMobileStyles((colors) =>
  StyleSheet.create({
    listContent: {
      padding: spacing[16],
      paddingBottom: spacing[32],
      gap: spacing[8],
    },
    centeredList: {
      width: "100%",
      maxWidth: 720,
      alignSelf: "center",
    },
    header: {
      gap: spacing[12],
      marginBottom: spacing[8],
    },
    headerTopRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing[12],
    },
    workspaceButton: {
      minHeight: minTouchTarget,
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[8],
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: radii.mobile.lg,
      paddingHorizontal: spacing[12],
      paddingVertical: spacing[8],
    },
    workspaceInfo: {
      flex: 1,
      gap: 2,
    },
    sectionHeader: {
      paddingTop: spacing[12],
      paddingBottom: spacing[4],
      gap: spacing[4],
    },
    sectionTitle: {
      ...typography.label,
      color: colors.muted,
      textTransform: "uppercase",
      letterSpacing: 0.6,
    },
    rowCard: {
      marginBottom: spacing[8],
      gap: spacing[8],
    },
    rowHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing[8],
    },
    detail: {
      ...typography.callout,
      color: colors.muted,
    },
    emptyWrap: {
      marginTop: spacing[12],
    },
    sheetList: {
      gap: spacing[8],
    },
    workspaceRow: {
      minHeight: minTouchTarget,
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[12],
      paddingHorizontal: spacing[12],
      paddingVertical: spacing[12],
      borderRadius: radii.mobile.lg,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.canvas,
    },
    workspaceRowSelected: {
      borderColor: colors.accent,
      backgroundColor: colors.selectedBg,
    },
    detailEmpty: {
      flex: 1,
      justifyContent: "center",
      padding: spacing[24],
      backgroundColor: colors.canvas,
    },
  }),
);
