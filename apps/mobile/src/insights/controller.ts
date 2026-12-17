import type {
  BudgetWindowView,
  ContextRecordCreate,
  ContextSearchHit,
  ContextWriteResponse,
  LedgerEntry,
  RunSummary,
} from "@agentrail/contracts";
import type { FactoryClient, Result } from "@agentrail/sdk";
import { optionalSections } from "../control/controller.ts";
import { computeActiveSessionCount } from "../model/navigation.ts";

type InsightsClient = Pick<
  FactoryClient,
  | "listLedger"
  | "listRuns"
  | "getBudgets"
  | "listBenchmarks"
  | "listFindingsReports"
  | "listContext"
  | "recordContext"
  | "listWorkflows"
  | "getConfigTree"
>;
export async function loadInsights(client: InsightsClient) {
  const { read, errors } = optionalSections();
  const [ledger, runs, budgets, benchmarks, findings, context, workflows, config] =
    await Promise.all([
      read("Ledger", client.listLedger()),
      read("Runs", client.listRuns()),
      read("Budgets", client.getBudgets()),
      read("Benchmarks", client.listBenchmarks()),
      read("Findings", client.listFindingsReports()),
      read("Context", client.listContext()),
      read("Workflows", client.listWorkflows()),
      read("Configuration", client.getConfigTree()),
    ]);
  return { ledger, runs, budgets, benchmarks, findings, context, workflows, config, errors };
}
export type InsightsData = Awaited<ReturnType<typeof loadInsights>>;

export function overview(ledger: LedgerEntry[] = [], runs: RunSummary[] = []) {
  const byRun = new Map(runs.map((run) => [run.id, run]));
  for (const entry of ledger) byRun.delete(entry.runId);
  const decided = ledger.filter((e) => e.outcome.value !== "pending");
  const accepted = decided.filter(
    (e) => e.outcome.value === "accepted_untouched" || e.outcome.value === "accepted_after_edits",
  );
  const ledgerSpend = ledger.reduce((sum, e) => sum + e.cost.usd, 0);
  const otherSpend = [...byRun.values()].reduce((sum, r) => sum + r.cost.usd, 0);
  return {
    totalRuns: new Set([...runs.map((r) => r.id), ...ledger.map((e) => e.runId)]).size,
    activeRuns: computeActiveSessionCount(runs),
    passRate: decided.length ? `${Math.round((100 * accepted.length) / decided.length)}%` : "—",
    accepted: accepted.length,
    decided: decided.length,
    ledgerSpend,
    otherSpend,
    totalSpend: ledgerSpend + otherSpend,
    recent: [...ledger].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 20),
  };
}

export function budgetProgress(window: BudgetWindowView) {
  const { spentUsd, reservedUsd, limitUsd, scope } = window;
  const used = spentUsd + reservedUsd;
  const percent = limitUsd > 0 ? (100 * used) / limitUsd : used > 0 ? 100 : 0;
  return {
    used,
    percent: Math.min(100, Math.max(0, percent)),
    label: scope.kind === "workflow" ? scope.name : scope.kind === "group" ? scope.id : scope.kind,
  };
}

export function searchContext(hits: ContextSearchHit[], query: string) {
  const text = query.trim().toLowerCase();
  return hits.filter((h) =>
    [h.title, h.id, h.snippet, h.kind, h.written.by, ...h.tags]
      .join(" ")
      .toLowerCase()
      .includes(text),
  );
}

export async function recordContext(
  client: Pick<InsightsClient, "recordContext">,
  kind: ContextRecordCreate["kind"],
  title: string,
  body: string,
): Promise<Result<ContextWriteResponse>> {
  if (!title.trim() || !body.trim())
    return { ok: false, error: { message: "Enter a title and details." } };
  return client.recordContext({
    kind,
    content: { scope: { level: "team" }, title: title.trim(), body: body.trim() },
  });
}
