import type { GateRow } from "@agentrail/contracts";
import type { SemanticStatusKey } from "@agentrail/design-tokens";
import type { Result } from "@agentrail/sdk";
import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Card, StatusPill } from "../ui/components/index.ts";
import {
  createMobileStyles,
  dynamicTypeProps,
  minTouchTarget,
  radii,
  spacing,
  typography,
  useMobileStyles,
} from "../ui/theme.ts";
import type { TextPreview } from "./diff-parser.ts";

type LoadLog = (hash: string) => Promise<Result<TextPreview>>;

export function GateEvidenceList({
  gates,
  loadLog,
  actions,
}: {
  gates: readonly GateRow[];
  loadLog: LoadLog;
  actions?: (gate: GateRow) => ReactNode;
}) {
  const { styles } = useMobileStyles(reviewStyles);
  return gates.length ? (
    <View style={styles.list}>
      {gates.map((gate) => (
        <GateCard
          key={`${gate.name}:${gate.artifactHash}`}
          gate={gate}
          loadLog={loadLog}
          actions={actions?.(gate)}
        />
      ))}
    </View>
  ) : (
    <Text {...dynamicTypeProps("callout")} style={styles.body}>
      No verification results for this revision yet.
    </Text>
  );
}

function gateStatus(gate: GateRow): { label: string; status: SemanticStatusKey } {
  if (gate.result === "pass") return { label: "Pass", status: "pass" };
  if (gate.result === "waived") return { label: "Waived", status: "waiting" };
  if (gate.result === "inconclusive") return { label: "Inconclusive", status: "waiting" };
  if (gate.result === "error") return { label: "Error", status: "fail" };
  if (gate.result === "fail")
    return gate.enforcement === "advisory" || gate.enforcement === "shadow"
      ? { label: "Warning", status: "waiting" }
      : { label: "Fail", status: "fail" };
  return gate.state === "running"
    ? { label: "Running", status: "running" }
    : { label: "Pending", status: "neutral" };
}

function GateCard({
  gate,
  loadLog,
  actions,
}: {
  gate: GateRow;
  loadLog: LoadLog;
  actions: ReactNode;
}) {
  const { styles } = useMobileStyles(reviewStyles);
  const [expanded, setExpanded] = useState(false);
  const logs = new Map(
    gate.evidence?.filter(({ kind }) => kind === "log").map((log) => [log.hash, log]),
  );
  const status = gateStatus(gate);
  return (
    <Card style={styles.card}>
      <View style={styles.header}>
        <Text {...dynamicTypeProps("subheading")} style={styles.title}>
          {gate.name}
        </Text>
        <StatusPill status={status.status} label={status.label} compact />
      </View>
      {gate.summary && (
        <Text {...dynamicTypeProps("callout")} style={styles.body}>
          {gate.summary}
        </Text>
      )}
      {actions}
      {logs.size > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${expanded ? "Hide" : "Show"} logs for ${gate.name}`}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={styles.control}
        >
          <Text {...dynamicTypeProps("label")} style={styles.action}>
            {expanded ? "Hide logs" : "Show logs"}
          </Text>
        </Pressable>
      )}
      {expanded &&
        [...logs.values()].map(({ hash, label }) => (
          <LogPreview key={hash} hash={hash} label={label} loadLog={loadLog} />
        ))}
    </Card>
  );
}

function LogPreview({
  hash,
  label,
  loadLog,
}: {
  hash: string;
  label?: string | undefined;
  loadLog: LoadLog;
}) {
  const { colors, styles } = useMobileStyles(reviewStyles);
  const [result, setResult] = useState<Result<TextPreview>>();
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry fetches the same hash again.
  useEffect(() => {
    let active = true;
    void loadLog(hash)
      .then((value) => {
        if (active) setResult(value);
      })
      .catch(() => {
        if (active) setResult({ ok: false, error: { message: "Could not load gate log." } });
      });
    return () => {
      active = false;
    };
  }, [hash, loadLog, attempt]);

  if (!result)
    return <ActivityIndicator color={colors.accent} accessibilityLabel="Loading log preview" />;
  if (!result.ok)
    return (
      <View>
        <Text
          {...dynamicTypeProps("callout")}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={styles.error}
        >
          {result.error.message}
        </Text>
        <Pressable
          accessibilityRole="button"
          style={styles.control}
          onPress={() => {
            setResult(undefined);
            setAttempt(attempt + 1);
          }}
        >
          <Text {...dynamicTypeProps("label")} style={styles.action}>
            Retry log
          </Text>
        </Pressable>
      </View>
    );

  return (
    <View style={styles.log}>
      {label && (
        <Text {...dynamicTypeProps("label")} style={styles.title}>
          {label}
        </Text>
      )}
      {result.value.truncated && <StatusPill status="waiting" label="Log truncated" compact />}
      <Text {...dynamicTypeProps("mono")} style={styles.code} selectable>
        {result.value.text || "Empty log"}
      </Text>
    </View>
  );
}

const reviewStyles = createMobileStyles((colors) =>
  StyleSheet.create({
    list: { gap: spacing[8] },
    card: {
      gap: spacing[8],
    },
    header: {
      flexDirection: "row",
      gap: spacing[8],
      alignItems: "center",
      justifyContent: "space-between",
      flexWrap: "wrap",
    },
    title: { ...typography.subheading, color: colors.ink },
    control: {
      minHeight: minTouchTarget,
      alignSelf: "flex-start",
      justifyContent: "center",
      paddingRight: spacing[12],
    },
    body: { ...typography.callout, color: colors.muted },
    error: { ...typography.callout, color: colors.status.fail.fg },
    action: { ...typography.label, color: colors.accent },
    log: {
      gap: spacing[8],
      backgroundColor: colors.sunken,
      borderRadius: radii.mobile.md,
      padding: spacing[12],
    },
    code: { ...typography.mono, color: colors.ink },
  }),
);
