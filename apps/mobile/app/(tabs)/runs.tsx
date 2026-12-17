import type { RiskTier, RunStatus, RunSummary, WorkItemsResponse } from "@agentrail/contracts";
import type { SemanticStatusKey } from "@agentrail/design-tokens";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileSession } from "../../src/auth/context.tsx";
import { useMobileInbox } from "../../src/inbox/context.tsx";
import { createRunsController, type RunsData } from "../../src/runs/controller.ts";
import { TaskSheet } from "../../src/runs/TaskSheet.tsx";
import {
  Button,
  Card,
  EmptyState,
  SegmentedControl,
  StatusPill,
  TabIcon,
} from "../../src/ui/components/index.ts";
import {
  createMobileStyles,
  dynamicTypeProps,
  minTouchTarget,
  radii,
  spacing,
  tabularNums,
  typography,
  useMobileStyles,
  useMobileTheme,
} from "../../src/ui/theme.ts";

type StatusFilter = "all" | "running" | "waiting" | "blocked" | "pass" | "fail";
type RiskFilter = "all" | RiskTier;

const STATUS_FILTERS: readonly { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "running", label: "Running" },
  { value: "waiting", label: "Waiting" },
  { value: "blocked", label: "Blocked" },
  { value: "pass", label: "Passed" },
  { value: "fail", label: "Failed" },
];

const RISK_FILTERS: readonly { value: RiskFilter; label: string }[] = [
  { value: "all", label: "All risk" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

function runSemanticStatus(status: RunStatus): SemanticStatusKey {
  if (status === "running" || status === "verifying" || status === "queued") return "running";
  if (status === "awaiting_approval" || status === "awaiting_input") return "waiting";
  if (status === "blocked") return "blocked";
  if (status === "succeeded") return "pass";
  if (status === "failed" || status === "rejected" || status === "rolled_back") return "fail";
  return "neutral";
}

function riskStatusKey(risk?: RiskTier): SemanticStatusKey {
  if (risk === "low") return "pass";
  if (risk === "medium") return "waiting";
  if (risk === "high") return "fail";
  return "neutral";
}

export default function RunsScreen() {
  const { state } = useMobileSession();
  return state.status === "signed_in" && !state.signingOut ? (
    <WorkspaceRuns key={`${state.deviceSessionId}/${state.activeWorkspace?.id}`} />
  ) : null;
}
function WorkspaceRuns() {
  const { compose } = useLocalSearchParams<{ compose?: string }>();
  const { state } = useMobileSession();
  const { inbox, controller: inboxController } = useMobileInbox();
  const { colors, styles: baseStyles } = useMobileTheme();
  const { styles } = useMobileStyles(runsStyles);
  const router = useRouter();

  const [data, setData] = useState<RunsData>();
  const [view, setView] = useState<"runs" | "items">("runs");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [riskFilter, setRiskFilter] = useState<RiskFilter>("all");

  const [composerOpen, setComposerOpen] = useState(false);
  const session = state.status === "signed_in" ? state : null;
  const workspaceClient = session?.signingOut ? null : (session?.workspaceClient ?? null);
  const controller = useMemo(
    () => workspaceClient && createRunsController(workspaceClient),
    [workspaceClient],
  );
  const version = useRef(0);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      version.current++;
    };
  }, []);
  useEffect(() => {
    if (compose === "1" && controller) {
      setComposerOpen(true);
      router.setParams({ compose: undefined });
    }
  }, [compose, controller, router]);

  const loadRuns = useCallback(async () => {
    const current = ++version.current;
    if (!controller) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const next = await controller.load();
    if (current !== version.current) return;
    setData(next);
    if (!next.itemsAvailable) setView("runs");
    setError(next.error);
    setLoading(false);
  }, [controller]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Keep full runs list synchronized with workspace changes and live SSE cursor updates.
  useEffect(() => {
    void loadRuns();
  }, [loadRuns, inbox.lastEventId]);

  const rows = useMemo<(RunSummary | WorkItemsResponse[number])[]>(() => {
    const runs = data?.runs ?? [];
    const normalized = query.trim().toLowerCase();
    if (view === "items") {
      const byId = new Map(runs.map((run) => [run.id, run]));
      return (data?.workItems ?? []).filter(({ workItem: w, runIds }) => {
        const linked = runIds.map((id) => byId.get(id)).filter((r) => !!r);
        const matches = linked.some(
          (r) =>
            (statusFilter === "all" || runSemanticStatus(r.status) === statusFilter) &&
            (riskFilter === "all" || (r.riskTier ?? w.riskTier) === riskFilter),
        );
        if (
          linked.length
            ? !matches
            : statusFilter !== "all" || (riskFilter !== "all" && w.riskTier !== riskFilter)
        )
          return false;
        return [
          w.title,
          w.id,
          w.body,
          w.repo,
          w.source.externalId,
          ...runIds,
          ...linked.map((r) => r.workflow.name),
        ]
          .join(" ")
          .toLowerCase()
          .includes(normalized);
      });
    }
    return runs.filter((run) => {
      if (statusFilter !== "all" && runSemanticStatus(run.status) !== statusFilter) return false;
      if (riskFilter !== "all" && run.riskTier !== riskFilter) return false;
      if (!normalized) return true;
      return (
        run.workItem.title.toLowerCase().includes(normalized) ||
        run.id.toLowerCase().includes(normalized) ||
        run.workflow.name.toLowerCase().includes(normalized) ||
        (run.workItem.externalId?.toLowerCase().includes(normalized) ?? false)
      );
    });
  }, [data, view, query, statusFilter, riskFilter]);

  if (!session) return null;

  return (
    <SafeAreaView style={baseStyles.screen} edges={["top", "left", "right"]}>
      <FlatList<RunSummary | WorkItemsResponse[number]>
        data={rows}
        keyExtractor={(run) => ("runIds" in run ? run.workItem.id : run.id)}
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
              <Text
                {...dynamicTypeProps("largeTitle")}
                accessibilityRole="header"
                style={baseStyles.largeTitle}
              >
                Runs
              </Text>
              <Button
                label="New Task"
                icon="plus"
                variant="primary"
                disabled={!workspaceClient}
                onPress={() => {
                  setComposerOpen(true);
                }}
              />
            </View>

            {data?.itemsAvailable && (
              <SegmentedControl
                value={view}
                onChange={setView}
                options={[
                  { value: "runs", label: "Runs", count: data.runs.length },
                  { value: "items", label: "Work Items", count: data.workItems.length },
                ]}
              />
            )}
            <TextInput
              accessibilityLabel={view === "runs" ? "Search runs" : "Search work items"}
              placeholder="Search title, run ID, or workflow…"
              placeholderTextColor={colors.placeholder}
              value={query}
              onChangeText={setQuery}
              autoCapitalize="none"
              autoCorrect={false}
              clearButtonMode="while-editing"
              style={baseStyles.input}
            />

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterStrip}
            >
              {STATUS_FILTERS.map((item) => {
                const selected = statusFilter === item.value;
                return (
                  <Pressable
                    key={item.value}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => setStatusFilter(item.value)}
                    style={[styles.chip, selected && styles.chipSelected]}
                  >
                    <Text
                      {...dynamicTypeProps("caption")}
                      style={[styles.chipText, selected && styles.chipTextSelected]}
                    >
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterStrip}
            >
              {RISK_FILTERS.map((item) => {
                const selected = riskFilter === item.value;
                return (
                  <Pressable
                    key={item.value}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => setRiskFilter(item.value)}
                    style={[styles.chip, selected && styles.chipSelected]}
                  >
                    <Text
                      {...dynamicTypeProps("caption")}
                      style={[styles.chipText, selected && styles.chipTextSelected]}
                    >
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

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
              icon="runs"
              title={
                query || statusFilter !== "all" || riskFilter !== "all"
                  ? "No matches"
                  : view === "runs"
                    ? "No runs yet"
                    : "No work items yet"
              }
              description={
                query || statusFilter !== "all" || riskFilter !== "all"
                  ? "Try clearing your search or adjusting the status and risk filters."
                  : "Create a new task to kick off a verified software factory run."
              }
              actionLabel={
                query || statusFilter !== "all" || riskFilter !== "all"
                  ? "Clear filters"
                  : "New Task"
              }
              onAction={() => {
                if (query || statusFilter !== "all" || riskFilter !== "all") {
                  setQuery("");
                  setStatusFilter("all");
                  setRiskFilter("all");
                } else {
                  setComposerOpen(true);
                }
              }}
            />
          ) : undefined
        }
        renderItem={({ item }) =>
          "runIds" in item ? (
            <Card>
              <Text style={baseStyles.subheading}>{item.workItem.title}</Text>
              <Text style={baseStyles.muted}>
                {[
                  item.workItem.id,
                  item.workItem.repo,
                  item.workItem.source.type,
                  item.workItem.riskTier,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              {item.workItem.body && (
                <Text numberOfLines={4} style={baseStyles.callout}>
                  {item.workItem.body}
                </Text>
              )}
              {item.runIds.map((runId) => {
                const run = data?.runs.find((r) => r.id === runId);
                return (
                  <Button
                    key={runId}
                    label={[runId, run?.status.replaceAll("_", " "), run?.riskTier]
                      .filter(Boolean)
                      .join(" · ")}
                    variant="secondary"
                    onPress={() => router.push({ pathname: "/runs/[runId]", params: { runId } })}
                  />
                );
              })}
            </Card>
          ) : (
            <Card
              onPress={() => router.push({ pathname: "/runs/[runId]", params: { runId: item.id } })}
              accessibilityHint="Opens run review"
              style={styles.runCard}
            >
              <View style={styles.cardTop}>
                <View style={styles.badgeRow}>
                  <StatusPill
                    status={runSemanticStatus(item.status)}
                    label={item.status.replaceAll("_", " ")}
                    compact
                  />
                  {item.riskTier ? (
                    <StatusPill
                      status={riskStatusKey(item.riskTier)}
                      label={`${item.riskTier} risk`}
                      compact
                    />
                  ) : null}
                </View>
                <TabIcon name="chevron" size={16} color={colors.muted} />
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
                <Text {...dynamicTypeProps("monoSmall")} style={[styles.monoMuted, tabularNums]}>
                  {item.id} · {item.workflow.name}
                </Text>
                <Text {...dynamicTypeProps("monoSmall")} style={[styles.monoMuted, tabularNums]}>
                  {item.gates.passed}/{item.gates.total} gates · ${item.cost.usd.toFixed(2)}
                </Text>
              </View>
            </Card>
          )
        }
      />

      {composerOpen && controller && (
        <TaskSheet
          controller={controller}
          workspace={session.activeWorkspace?.name ?? ""}
          commands={data?.commands ?? []}
          onClose={() => setComposerOpen(false)}
          onCreated={(created) => {
            if (!active.current) return;
            setComposerOpen(false);
            void loadRuns();
            router.push({ pathname: "/runs/[runId]", params: { runId: created.runId } });
            if (created.duplicate)
              Alert.alert(
                "Opened existing run",
                "An open task already has this title and repository.",
              );
          }}
        />
      )}
    </SafeAreaView>
  );
}

const runsStyles = createMobileStyles((colors) =>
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
    filterStrip: {
      flexDirection: "row",
      gap: spacing[8],
      paddingVertical: 2,
    },
    chip: {
      minHeight: minTouchTarget,
      justifyContent: "center",
      paddingHorizontal: spacing[12],
      paddingVertical: spacing[6],
      borderRadius: radii.mobile.pill,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    chipSelected: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    chipText: {
      ...typography.caption,
      fontWeight: "600",
      color: colors.muted,
    },
    chipTextSelected: {
      color: colors.onPrimary,
    },
    runCard: {
      gap: spacing[8],
    },
    cardTop: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing[8],
    },
    badgeRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing[6],
      flex: 1,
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
    monoMuted: {
      ...typography.monoSmall,
      color: colors.muted,
    },
  }),
);
