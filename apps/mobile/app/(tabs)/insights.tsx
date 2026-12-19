import type { LedgerOutcomeValue } from "@agentrail/contracts";
import type { SemanticStatusKey } from "@agentrail/design-tokens";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileSession } from "../../src/auth/context.tsx";
import { type InsightsData, loadInsights, overview } from "../../src/insights/controller.ts";
import { availableTabs, type InsightsTab, Sections } from "../../src/insights/Sections.tsx";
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
  return state.status === "signed_in" && !state.signingOut ? (
    <WorkspaceInsights key={`${state.deviceSessionId}/${state.activeWorkspace?.id}`} />
  ) : null;
}
function WorkspaceInsights() {
  const { state } = useMobileSession();
  const { colors, styles: baseStyles } = useMobileTheme();
  const { styles } = useMobileStyles(insightStyles);
  const router = useRouter();

  const [data, setData] = useState<InsightsData>();
  const [tab, setTab] = useState<InsightsTab>("Overview");
  const [loading, setLoading] = useState(true);
  const version = useRef(0);
  const session = state.status === "signed_in" ? state : null;
  const client = session?.workspaceClient;
  const refresh = useCallback(async () => {
    if (!client) {
      setLoading(false);
      return;
    }
    const current = ++version.current;
    setLoading(true);
    const next = await loadInsights(client);
    if (current !== version.current) return;
    setData(next);
    setTab((t) => (availableTabs(next).includes(t) ? t : "Overview"));
    setLoading(false);
  }, [client]);
  useEffect(() => {
    void refresh();
    return () => {
      version.current++;
    };
  }, [refresh]);
  const error = data?.errors.join("\n");
  const metrics = useMemo(() => overview(data?.ledger, data?.runs), [data]);
  if (!session) return null;

  return (
    <SafeAreaView style={baseStyles.screen} edges={["top", "left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => void refresh()}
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
            <Button label="Retry" variant="secondary" onPress={() => void refresh()} />
          </Card>
        ) : null}

        {data && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 6 }}
          >
            {availableTabs(data).map((t) => (
              <Button
                key={t}
                label={t}
                variant={tab === t ? "primary" : "secondary"}
                onPress={() => setTab(t)}
              />
            ))}
          </ScrollView>
        )}
        {tab !== "Overview" && data && client && (
          <Sections tab={tab} data={data} client={client} reload={refresh} />
        )}
        {tab === "Overview" && data && (
          <>
            {(data.ledger || data.runs) && (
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
                    {data.runs ? metrics.activeRuns : "—"}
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
            )}
            {data.ledger && (
              <Card>
                <Text style={baseStyles.callout}>
                  {metrics.accepted} of {metrics.decided} decided runs accepted
                </Text>
                <Text style={[baseStyles.muted, tabularNums]}>
                  {formatUsd(metrics.ledgerSpend)} in ledger · {formatUsd(metrics.otherSpend)}{" "}
                  outside ledger
                </Text>
              </Card>
            )}
            {data.findings && (
              <>
                <Text style={styles.sectionTitle}>Weekly Findings Reports</Text>
                {!data.findings.length && <Text style={baseStyles.muted}>No reports yet.</Text>}
                {data.findings.map((report) => (
                  <Card key={report.id}>
                    <Text style={baseStyles.subheading}>{report.title}</Text>
                    <Text style={baseStyles.callout}>{report.why}</Text>
                    <Text style={baseStyles.muted}>
                      {new Date(report.since).toLocaleDateString()}
                    </Text>
                  </Card>
                ))}
              </>
            )}
            {!data.ledger && !data.runs && !data.findings && (
              <Text style={baseStyles.muted}>Overview unavailable in this workspace.</Text>
            )}
            {data.ledger && (
              <>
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
                            router.push({
                              pathname: "/runs/[runId]",
                              params: { runId: entry.runId },
                            })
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
              </>
            )}
          </>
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
