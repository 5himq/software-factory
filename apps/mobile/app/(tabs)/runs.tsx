import type { RiskTier, RunStatus, RunSummary } from "@agentrail/contracts";
import type { SemanticStatusKey } from "@agentrail/design-tokens";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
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
import {
  Button,
  Card,
  EmptyState,
  NativeSheet,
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
  const { compose } = useLocalSearchParams<{ compose?: string }>();
  const { state } = useMobileSession();
  const { inbox, controller: inboxController } = useMobileInbox();
  const { colors, styles: baseStyles } = useMobileTheme();
  const { styles } = useMobileStyles(runsStyles);
  const router = useRouter();

  const [runs, setRuns] = useState<readonly RunSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [riskFilter, setRiskFilter] = useState<RiskFilter>("all");

  const [composerOpen, setComposerOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskBody, setTaskBody] = useState("");
  const [taskRepo, setTaskRepo] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string>();

  const session = state.status === "signed_in" ? state : null;
  const workspaceClient = session?.signingOut ? null : (session?.workspaceClient ?? null);
  const workspaceId = session?.activeWorkspace?.id ?? null;

  useEffect(() => {
    if (compose === "1") setComposerOpen(true);
  }, [compose]);

  const loadRuns = useCallback(async () => {
    if (!workspaceClient) {
      setRuns([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(undefined);
    const result = await workspaceClient.listRuns();
    if (result.ok) {
      setRuns(result.value);
    } else {
      setError("Couldn’t load runs. Pull down to retry.");
    }
    setLoading(false);
  }, [workspaceClient]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Keep full runs list synchronized with workspace changes and live SSE cursor updates.
  useEffect(() => {
    void loadRuns();
  }, [loadRuns, workspaceId, inbox.lastEventId]);

  const filteredRuns = useMemo(() => {
    const normalized = query.trim().toLowerCase();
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
  }, [runs, query, statusFilter, riskFilter]);

  if (!session) return null;

  async function submitNewTask() {
    if (!workspaceClient || creating) return;
    const title = taskTitle.trim();
    if (!title) {
      setCreateError("Enter a short task title.");
      return;
    }
    setCreating(true);
    setCreateError(undefined);
    const result = await workspaceClient.createWorkItem({
      title,
      ...(taskBody.trim() ? { body: taskBody.trim() } : {}),
      ...(taskRepo.trim() ? { repo: taskRepo.trim() } : {}),
    });
    setCreating(false);
    if (!result.ok) {
      setCreateError(
        result.error.status === 403
          ? "Your role or server policy doesn’t allow creating tasks from mobile yet."
          : result.error.message,
      );
      return;
    }
    setTaskTitle("");
    setTaskBody("");
    setTaskRepo("");
    setComposerOpen(false);
    void loadRuns();
    router.push({ pathname: "/runs/[runId]", params: { runId: result.value.runId } });
  }

  return (
    <SafeAreaView style={baseStyles.screen} edges={["top", "left", "right"]}>
      <FlatList
        data={filteredRuns}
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
                  setCreateError(undefined);
                  setComposerOpen(true);
                }}
              />
            </View>

            <TextInput
              accessibilityLabel="Search runs"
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
                  ? "No matching runs"
                  : "No runs yet"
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
        renderItem={({ item }) => (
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
        )}
      />

      <NativeSheet
        visible={composerOpen}
        title="New Task"
        {...(session.activeWorkspace?.name ? { subtitle: session.activeWorkspace.name } : {})}
        closeLabel="Cancel"
        dismissDisabled={creating}
        onClose={() => setComposerOpen(false)}
      >
        <View style={styles.formField}>
          <Text {...dynamicTypeProps("label")} style={baseStyles.label}>
            Title
          </Text>
          <TextInput
            accessibilityLabel="Task title"
            placeholder="Describe what should be built or fixed"
            placeholderTextColor={colors.placeholder}
            editable={!creating}
            value={taskTitle}
            onChangeText={setTaskTitle}
            style={baseStyles.input}
          />
        </View>
        <View style={styles.formField}>
          <Text {...dynamicTypeProps("label")} style={baseStyles.label}>
            Details (optional)
          </Text>
          <TextInput
            accessibilityLabel="Task details"
            placeholder="Acceptance criteria, context, or constraints"
            placeholderTextColor={colors.placeholder}
            editable={!creating}
            multiline
            value={taskBody}
            onChangeText={setTaskBody}
            style={[baseStyles.input, styles.multilineInput]}
          />
        </View>
        <View style={styles.formField}>
          <Text {...dynamicTypeProps("label")} style={baseStyles.label}>
            Repository (optional)
          </Text>
          <TextInput
            accessibilityLabel="Repository owner slash name"
            placeholder="owner/repository"
            placeholderTextColor={colors.placeholder}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!creating}
            value={taskRepo}
            onChangeText={setTaskRepo}
            style={baseStyles.input}
          />
        </View>
        {createError ? (
          <Text accessibilityRole="alert" style={baseStyles.error}>
            {createError}
          </Text>
        ) : null}
        <Button
          label={creating ? "Starting run…" : "Start Run"}
          variant="primary"
          loading={creating}
          disabled={!taskTitle.trim()}
          fullWidth
          onPress={() => void submitNewTask()}
        />
      </NativeSheet>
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
      minHeight: Math.max(36, minTouchTarget - 8),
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
    formField: {
      gap: spacing[6],
    },
    multilineInput: {
      minHeight: 112,
      textAlignVertical: "top",
      paddingTop: spacing[12],
    },
  }),
);
