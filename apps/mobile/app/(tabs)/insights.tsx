import type { LedgerEntry, LedgerOutcomeValue, RunSummary } from "@agentrail/contracts";
import type { SemanticStatusKey } from "@agentrail/design-tokens";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileSession } from "../../src/auth/context.tsx";
import { computeActiveSessionCount } from "../../src/model/navigation.ts";
import { Button, Card, EmptyState, StatusPill, TabIcon } from "../../src/ui/components/index.ts";
import {
  createMobileStyles,
  dynamicTypeProps,
  spacing,
  tabularNums,
  typography,
  useMobileStyles,
  useMobileTheme,
} from "../../src/ui/theme.ts";

function outcomeMeta(value: LedgerOutcomeValue): { label: string; status: SemanticStatusKey } {
  switch (value) {
    case "accepted_untouched":
      return { label: "Accepted", status: "pass" };
    case "accepted_after_edits":
      return { label: "Accepted (edited)", status: "pass" };
    case "pending":
      return { label: "Pending", status: "waiting" };
    case "rejected":
      return { label: "Rejected", status: "fail" };
    case "reverted":
      return { label: "Reverted", status: "fail" };
    case "abandoned":
      return { label: "Abandoned", status: "neutral" };
  }
}

function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount >= 1000) return `$${amount.toFixed(0)}`;
  return `$${amount.toFixed(2)}`;
}

export default function InsightsScreen() {
  const { state } = useMobileSession();
  const { colors, styles: baseStyles } = useMobileTheme();
  const { styles } = useMobileStyles(insightStyles);
  const router = useRouter();

  const [ledger, setLedger] = useState<readonly LedgerEntry[]>([]);
  const [runs, setRuns] = useState<readonly RunSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  const session = state.status === "signed_in" ? state : null;
  const workspaceClient = session?.signingOut ? null : (session?.workspaceClient ?? null);
  const workspaceId = session?.activeWorkspace?.id ?? null;

  const loadInsights = useCallback(async () => {
    if (!workspaceClient) {
      setLedger([]);
      setRuns([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(undefined);
    const [ledgerRes, runsRes] = await Promise.all([
      workspaceClient.listLedger(),
      workspaceClient.listRuns(),
    ]);
    if (ledgerRes.ok) setLedger(ledgerRes.value);
    if (runsRes.ok) setRuns(runsRes.value);
    if (!ledgerRes.ok && !runsRes.ok) {
      setError("Couldn’t load workspace insights. Pull down to retry.");
    }
    setLoading(false);
  }, [workspaceClient]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload metrics whenever the active workspace changes.
  useEffect(() => {
    void loadInsights();
  }, [loadInsights, workspaceId]);

  const metrics = useMemo(() => {
    const ledgerByRun = new Map(ledger.map((entry) => [entry.runId, entry]));
    const totalRuns = Math.max(runs.length, ledger.length);
    const activeRuns = computeActiveSessionCount(runs);

    const decided = ledger.filter((entry) => entry.outcome.value !== "pending");
    const accepted = decided.filter(
      (entry) =>
        entry.outcome.value === "accepted_untouched" ||
        entry.outcome.value === "accepted_after_edits",
    );
    const passRate =
      decided.length > 0 ? `${Math.round((accepted.length / decided.length) * 100)}%` : "—";

    let totalSpend = 0;
    for (const entry of ledger) totalSpend += entry.cost.usd;
    for (const run of runs) {
      if (!ledgerByRun.has(run.id)) totalSpend += run.cost.usd;
    }

    const recent = [...ledger].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20);
    return { totalRuns, activeRuns, passRate, totalSpend, recent };
  }, [ledger, runs]);

  if (!session) return null;

  return (
    <SafeAreaView style={baseStyles.screen} edges={["top", "left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => void loadInsights()}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        <View style={styles.header}>
          <Text
            {...dynamicTypeProps("largeTitle")}
            accessibilityRole="header"
            style={baseStyles.largeTitle}
          >
            Insights
          </Text>
          {session.activeWorkspace ? (
            <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
              {session.activeWorkspace.name} · Verification & spend overview
            </Text>
          ) : null}
        </View>

        {error ? (
          <Card>
            <Text accessibilityRole="alert" style={baseStyles.error}>
              {error}
            </Text>
            <Button label="Retry" variant="secondary" onPress={() => void loadInsights()} />
          </Card>
        ) : null}

        <View style={styles.kpiGrid}>
          <Card style={styles.kpiTile}>
            <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
              Total Runs
            </Text>
            <Text {...dynamicTypeProps("metric")} style={[baseStyles.metric, tabularNums]}>
              {metrics.totalRuns}
            </Text>
          </Card>
          <Card style={styles.kpiTile}>
            <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
              Pass Rate
            </Text>
            <Text
              {...dynamicTypeProps("metric")}
              style={[baseStyles.metric, tabularNums, { color: colors.status.pass.fg }]}
            >
              {metrics.passRate}
            </Text>
          </Card>
          <Card style={styles.kpiTile}>
            <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
              Active Runs
            </Text>
            <Text
              {...dynamicTypeProps("metric")}
              style={[baseStyles.metric, tabularNums, { color: colors.accent }]}
            >
              {metrics.activeRuns}
            </Text>
          </Card>
          <Card style={styles.kpiTile}>
            <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
              Total Spend
            </Text>
            <Text {...dynamicTypeProps("metric")} style={[baseStyles.metric, tabularNums]}>
              {formatUsd(metrics.totalSpend)}
            </Text>
          </Card>
        </View>

        <View style={styles.sectionHeader}>
          <Text
            {...dynamicTypeProps("label")}
            accessibilityRole="header"
            style={styles.sectionTitle}
          >
            Recent Ledger Outcomes
          </Text>
        </View>

        {metrics.recent.length === 0 && !loading ? (
          <EmptyState
            icon="insights"
            title="No completed ledger entries yet"
            description="Once runs complete verification and review, pass rates, latency, and spend summaries will appear here."
          />
        ) : (
          <View style={styles.ledgerList}>
            {metrics.recent.map((entry) => {
              const meta = outcomeMeta(entry.outcome.value);
              const passedGates = entry.gates.filter((g) => g.result === "pass").length;
              return (
                <Card
                  key={entry.id}
                  onPress={() =>
                    router.push({ pathname: "/runs/[runId]", params: { runId: entry.runId } })
                  }
                  accessibilityHint="Opens run details"
                  style={styles.ledgerCard}
                >
                  <View style={styles.rowTop}>
                    <StatusPill status={meta.status} label={meta.label} compact />
                    <Text
                      {...dynamicTypeProps("monoSmall")}
                      style={[styles.monoMuted, tabularNums]}
                    >
                      {formatUsd(entry.cost.usd)}
                    </Text>
                  </View>
                  <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                    {entry.workItem.title ?? entry.runId}
                  </Text>
                  <View style={styles.rowBottom}>
                    <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                      {entry.workflow.name} · {entry.taskKind.value}
                    </Text>
                    <View style={styles.rowRight}>
                      <Text
                        {...dynamicTypeProps("monoSmall")}
                        style={[styles.monoMuted, tabularNums]}
                      >
                        {passedGates}/{entry.gates.length} gates
                      </Text>
                      <TabIcon name="chevron" size={14} color={colors.muted} />
                    </View>
                  </View>
                </Card>
              );
            })}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const insightStyles = createMobileStyles((colors) =>
  StyleSheet.create({
    content: {
      padding: spacing[16],
      paddingBottom: spacing[32],
      gap: spacing[16],
      width: "100%",
      maxWidth: 720,
      alignSelf: "center",
    },
    header: {
      gap: spacing[4],
    },
    kpiGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing[12],
    },
    kpiTile: {
      flexBasis: "47%",
      flexGrow: 1,
      gap: spacing[6],
      paddingVertical: spacing[16],
    },
    sectionHeader: {
      paddingTop: spacing[4],
    },
    sectionTitle: {
      ...typography.label,
      color: colors.muted,
      textTransform: "uppercase",
      letterSpacing: 0.6,
    },
    ledgerList: {
      gap: spacing[8],
    },
    ledgerCard: {
      gap: spacing[8],
    },
    rowTop: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing[8],
    },
    rowBottom: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing[8],
    },
    rowRight: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[4],
    },
    monoMuted: {
      ...typography.monoSmall,
      color: colors.muted,
    },
  }),
);
