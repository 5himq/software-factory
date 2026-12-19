import type { ContextRecordKind, ContextSearchResponse } from "@agentrail/contracts";
import type { FactoryClient } from "@agentrail/sdk";
import { useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { Button, Card, NativeSheet, StatusPill } from "../ui/components/index.ts";
import { tabularNums, useMobileTheme } from "../ui/theme.ts";
import { budgetProgress, type InsightsData, recordContext, searchContext } from "./controller.ts";

export function availableTabs(data: InsightsData) {
  return (["Overview", "Budgets", "Benchmarks", "Context", "Workflows"] as const).filter((name) => {
    switch (name) {
      case "Overview":
        return true;
      case "Budgets":
        return !!data.budgets;
      case "Benchmarks":
        return !!data.benchmarks;
      case "Context":
        return !!data.context;
      default:
        return !!(data.workflows || data.config);
    }
  });
}
export type InsightsTab = ReturnType<typeof availableTabs>[number];

export function Sections({
  tab,
  data,
  client,
  reload,
}: {
  tab: InsightsTab;
  data: InsightsData;
  client: FactoryClient;
  reload: () => void;
}) {
  const { styles, colors } = useMobileTheme();
  if (tab === "Budgets")
    return data.budgets?.windows.length ? (
      data.budgets.windows.map((w) => {
        const { used, percent, label } = budgetProgress(w);
        return (
          <Card key={[w.scope.kind, label, w.window, w.from].join("/")}>
            <Text style={styles.subheading}>
              {w.window === "daily" ? "Daily" : "Monthly"} · {label}
            </Text>
            <Text style={[styles.body, tabularNums]}>
              ${used.toFixed(2)} of ${w.limitUsd.toFixed(2)}
            </Text>
            <View
              accessibilityRole="progressbar"
              accessibilityLabel={`${w.window} budget for ${label}`}
              accessibilityValue={{ min: 0, max: 100, now: Math.round(percent) }}
              style={{ backgroundColor: colors.sunken, borderRadius: 4, overflow: "hidden" }}
            >
              <View
                style={{
                  height: 8,
                  width: `${percent}%`,
                  backgroundColor: used > w.limitUsd ? colors.status.fail.fill : colors.accent,
                }}
              />
            </View>
            <Text style={[styles.muted, tabularNums]}>
              ${w.spentUsd.toFixed(2)} spent · ${w.reservedUsd.toFixed(2)} reserved
            </Text>
          </Card>
        );
      })
    ) : (
      <Text style={styles.muted}>No spend limits configured.</Text>
    );
  if (tab === "Benchmarks")
    return data.benchmarks?.suites.length ? (
      data.benchmarks.suites.map((suite) => {
        const report = suite.latestReport;
        return (
          <Card key={suite.name}>
            <Text style={styles.heading}>{suite.name}</Text>
            <Text style={styles.muted}>
              {suite.workflow} · {suite.caseCount} cases · {suite.variantCount} variants
            </Text>
            {report ? (
              <>
                <Text style={styles.label}>Pareto frontiers</Text>
                <Text style={styles.callout}>
                  Cost · {report.frontiers.costVsQuality.join(", ") || "—"}
                  {"\n"}Latency · {report.frontiers.latencyVsQuality.join(", ") || "—"}
                </Text>
                <Text style={styles.callout}>
                  Best quality · {report.recommendations.bestQuality ?? "—"}
                  {"\n"}Best value · {report.recommendations.bestValue ?? "—"}
                  {"\n"}Fastest passing · {report.recommendations.fastestPassing ?? "—"}
                </Text>
              </>
            ) : (
              <Text style={styles.muted}>No report yet.</Text>
            )}
          </Card>
        );
      })
    ) : (
      <Text style={styles.muted}>No benchmark suites.</Text>
    );
  if (tab === "Context" && data.context)
    return <ContextList client={client} context={data.context} reload={reload} />;
  if (tab === "Workflows")
    return (
      <>
        {data.workflows?.map((w) => (
          <Card key={w.digest}>
            <Text style={styles.heading}>
              {w.name} · v{w.version}
            </Text>
            {w.description && <Text style={styles.callout}>{w.description}</Text>}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {w.intake.map((i) => (
                <StatusPill
                  key={i.source + i.filter}
                  status="neutral"
                  label={`Intake · ${i.source}`}
                />
              ))}
            </View>
            <ScrollView horizontal contentContainerStyle={{ gap: 6 }}>
              {w.stages.map((stage, i) => (
                <StatusPill
                  key={stage.id}
                  status="running"
                  label={`${i + 1} · ${stage.id} (${stage.kind})`}
                />
              ))}
            </ScrollView>
            <Text style={styles.muted}>{w.source.path}</Text>
          </Card>
        ))}
        {!data.workflows?.length && <Text style={styles.muted}>No effective workflows.</Text>}
        {data.config && (
          <Card>
            <Text style={styles.subheading}>Configuration files</Text>
            {data.config.entries.map((e) => (
              <Text key={e.path} style={styles.muted}>
                {e.path} · {e.sizeBytes} bytes
              </Text>
            ))}
          </Card>
        )}
      </>
    );
  return null;
}

const kinds = ["note", "decision", "spec", "runbook", "convention"] as const;
function ContextList({
  client,
  context,
  reload,
}: {
  client: FactoryClient;
  context: ContextSearchResponse;
  reload: () => void;
}) {
  const { styles, colors } = useMobileTheme();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<ContextRecordKind>("note");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function create() {
    setBusy(true);
    const result = await recordContext(client, kind, title, body);
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setOpen(false);
    setTitle("");
    setBody("");
    setQuery("");
    reload();
  }
  const hits = searchContext(context.hits, query);
  return (
    <>
      <Button
        icon="plus"
        label="New Context Record"
        onPress={() => {
          setError("");
          setOpen(true);
        }}
      />
      <TextInput
        accessibilityLabel="Search Team Context"
        placeholder="Search title, tags or author"
        placeholderTextColor={colors.placeholder}
        style={styles.input}
        value={query}
        onChangeText={setQuery}
      />
      {!hits.length && <Text style={styles.muted}>No matching records.</Text>}
      {hits.map((hit) => (
        <Card key={hit.id}>
          <Text style={styles.subheading}>{hit.title}</Text>
          <Text style={styles.muted}>
            {hit.kind} · v{hit.revision} · {hit.status} · {hit.written.by}
          </Text>
          {hit.snippet && <Text style={styles.body}>{hit.snippet}</Text>}
          {!!hit.tags.length && <Text style={styles.muted}>{hit.tags.join(" · ")}</Text>}
        </Card>
      ))}
      <NativeSheet
        visible={open}
        title="New Context Record"
        subtitle="Visible to the team"
        onClose={() => setOpen(false)}
        dismissDisabled={busy}
      >
        <ScrollView horizontal contentContainerStyle={{ gap: 6 }}>
          {kinds.map((k) => (
            <Button
              key={k}
              label={k}
              disabled={busy}
              variant={kind === k ? "primary" : "secondary"}
              onPress={() => setKind(k)}
            />
          ))}
        </ScrollView>
        <TextInput
          accessibilityLabel="Record title"
          placeholder="Title"
          placeholderTextColor={colors.placeholder}
          style={styles.input}
          editable={!busy}
          value={title}
          onChangeText={setTitle}
        />
        <TextInput
          accessibilityLabel="Record details"
          placeholder="Details"
          placeholderTextColor={colors.placeholder}
          multiline
          style={[styles.input, { minHeight: 120 }]}
          editable={!busy}
          value={body}
          onChangeText={setBody}
        />
        {!!error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        <Button
          label="Save record"
          disabled={!title.trim() || !body.trim()}
          loading={busy}
          onPress={() => void create()}
        />
      </NativeSheet>
    </>
  );
}
