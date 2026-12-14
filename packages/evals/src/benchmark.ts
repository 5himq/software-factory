/**
 * Multi-variant Benchmark Suites & Pareto Frontier engine (ADR-0028).
 *
 * Compares 1–6 candidate configurations (model, router, harness, agent, profile) across pinned
 * cases and repetitions, computes quality/cost/latency statistics with repetition confidence
 * intervals, identifies the non-dominated Pareto frontier, and exposes a clean plug-in seam for
 * external evaluators (including AgentRail Evaluations).
 */
import type {
  AddBenchmarkCaseRequest,
  BenchmarkCaseOutcomeView,
  BenchmarkCaseSpec,
  BenchmarkRecommendationsView,
  BenchmarkReportView,
  BenchmarkSuite,
  BenchmarkVariant,
  BenchmarkVariantMetricsView,
  ParetoObjective,
  RunStatus,
  Sha256,
  Timestamp,
} from "@agentrail/contracts";
import { requestDigest } from "@agentrail/core";
import type { SimulationStep } from "@agentrail/workflow";

export type BenchmarkExecutionMode = "simulated" | "live";

export interface BenchmarkSimulation {
  readonly configDigest: Sha256;
  readonly status: RunStatus;
  readonly reason?: string;
  readonly path: readonly SimulationStep[];
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly unpricedAttempts: number;
  readonly assumedGates: readonly string[];
}

type BenchmarkCaseOutcome = BenchmarkCaseOutcomeView & {
  simulation?: BenchmarkSimulation;
  costComplete?: boolean;
};
type BenchmarkVariantMetrics = BenchmarkVariantMetricsView & {
  cases: BenchmarkCaseOutcome[];
  costComplete?: boolean;
};

export type BenchmarkReport = BenchmarkReportView & {
  executionMode: BenchmarkExecutionMode;
  variants: BenchmarkVariantMetrics[];
};

export interface BenchmarkObservation {
  readonly gateResults: Readonly<Record<string, "pass" | "fail">>;
  readonly costUsd: number;
  readonly latencyMs: number;
  readonly humanReviewMs?: number;
  readonly externalScores?: Readonly<Record<string, number>>;
  readonly simulation?: BenchmarkSimulation;
}

export interface BenchmarkExecuteInput {
  readonly suite: BenchmarkSuite;
  readonly variant: BenchmarkVariant;
  readonly benchCase: BenchmarkCaseSpec;
  readonly repetition: number;
}

export type BenchmarkExecutor = (
  input: BenchmarkExecuteInput,
) => Promise<BenchmarkObservation> | BenchmarkObservation;

/** Plug-in evaluator interface (e.g. AgentRail Evaluations for browser/computer-use scoring). */
export interface ExternalBenchmarkEvaluator {
  readonly provider: "agentrail_evaluations" | "custom";
  readonly id: string;
  evaluate(input: {
    suite: BenchmarkSuite;
    variant: BenchmarkVariant;
    benchCase: BenchmarkCaseSpec;
    repetition: number;
    observation: BenchmarkObservation;
  }): Promise<number> | number;
}

function round(n: number, digits = 6): number {
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function ci95HalfWidth(samples: readonly number[]): number {
  if (samples.length <= 1) return 0;
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const variance = samples.reduce((acc, x) => acc + (x - mean) ** 2, 0) / (samples.length - 1);
  const se = Math.sqrt(variance / samples.length);
  return round(Math.min(1, 1.96 * se), 4);
}

/**
 * Computes the non-dominated Pareto-optimal frontier for either `cost_vs_quality` or
 * `latency_vs_quality`, returning variant IDs ordered by ascending X (cost or latency).
 */
export function computeParetoFrontier(
  variants: readonly Pick<
    BenchmarkVariantMetricsView,
    "id" | "qualityScore" | "medianCostUsd" | "medianLatencyMs"
  >[],
  objective: ParetoObjective,
): string[] {
  const xOf = (v: Pick<BenchmarkVariantMetricsView, "medianCostUsd" | "medianLatencyMs">) =>
    objective === "cost_vs_quality" ? v.medianCostUsd : v.medianLatencyMs;

  const dominated = new Set<string>();
  for (const a of variants) {
    for (const b of variants) {
      if (a.id === b.id) continue;
      const bBetterOrEqualX = xOf(b) <= xOf(a);
      const bBetterOrEqualY = b.qualityScore >= a.qualityScore;
      const bStrictlyBetter = xOf(b) < xOf(a) || b.qualityScore > a.qualityScore;
      if (bBetterOrEqualX && bBetterOrEqualY && bStrictlyBetter) {
        dominated.add(a.id);
        break;
      }
    }
  }

  return variants
    .filter((v) => !dominated.has(v.id))
    .sort((a, b) => xOf(a) - xOf(b) || b.qualityScore - a.qualityScore || a.id.localeCompare(b.id))
    .map((v) => v.id);
}

/** Computes concrete variant recommendations from aggregated metrics and Pareto frontier. */
export function recommendBenchmarkVariants(
  variants: readonly (BenchmarkVariantMetricsView & { costComplete?: boolean })[],
): BenchmarkRecommendationsView {
  if (variants.length === 0) {
    return { bestQuality: null, bestValue: null, fastestPassing: null };
  }
  const byQuality = [...variants].sort(
    (a, b) =>
      b.qualityScore - a.qualityScore ||
      Number(a.costComplete === false) - Number(b.costComplete === false) ||
      a.medianCostUsd - b.medianCostUsd ||
      a.medianLatencyMs - b.medianLatencyMs ||
      a.id.localeCompare(b.id),
  );
  const bestQuality = byQuality[0]?.id ?? null;

  // Best value: Pareto-optimal on cost_vs_quality closest to utopia (minCost, maxQuality).
  const paretoCandidates = variants.filter((v) => v.paretoCostQuality && v.qualityScore > 0);
  let bestValue: string | null = null;
  if (paretoCandidates.length === 1) {
    bestValue = paretoCandidates[0]!.id;
  } else if (paretoCandidates.length > 1) {
    const costs = paretoCandidates.map((v) => v.medianCostUsd);
    const quals = paretoCandidates.map((v) => v.qualityScore);
    const minC = Math.min(...costs);
    const maxC = Math.max(...costs);
    const minQ = Math.min(...quals);
    const maxQ = Math.max(...quals);
    const spanC = maxC - minC || 1;
    const spanQ = maxQ - minQ || 1;
    const ranked = [...paretoCandidates].sort((a, b) => {
      const da = Math.hypot((a.medianCostUsd - minC) / spanC, (maxQ - a.qualityScore) / spanQ);
      const db = Math.hypot((b.medianCostUsd - minC) / spanC, (maxQ - b.qualityScore) / spanQ);
      return da - db || b.qualityScore - a.qualityScore || a.id.localeCompare(b.id);
    });
    bestValue = ranked[0]?.id ?? null;
  }

  // Fastest passing: lowest median latency among variants within 90% of top quality.
  const topQuality = byQuality[0]?.qualityScore ?? 0;
  const threshold = topQuality * 0.9;
  const qualified = variants.filter((v) => v.qualityScore >= threshold && v.qualityScore > 0);
  const fastestPassing =
    [...qualified].sort(
      (a, b) =>
        a.medianLatencyMs - b.medianLatencyMs ||
        b.qualityScore - a.qualityScore ||
        a.id.localeCompare(b.id),
    )[0]?.id ?? bestQuality;

  return { bestQuality, bestValue, fastestPassing };
}

/** Executes a declarative BenchmarkSuite across all variants, cases, and repetitions. */
export async function runBenchmarkSuite(input: {
  suite: BenchmarkSuite;
  execute: BenchmarkExecutor;
  evaluators?: readonly ExternalBenchmarkEvaluator[];
  now?: string;
  executionMode?: BenchmarkExecutionMode;
}): Promise<BenchmarkReport> {
  const { suite, execute } = input;
  const repetitions = suite.spec.repetitions ?? 1;
  const cases = suite.spec.cases ?? [];
  const externalEvaluators = input.evaluators ?? [];
  const configuredEvaluators = suite.spec.evaluators ?? [];
  const evaluatorWeightByProvider = new Map<string, number>();
  for (const ev of configuredEvaluators) {
    evaluatorWeightByProvider.set(ev.provider, ev.weight ?? 0.25);
  }
  const evaluatorsUsed = new Set<string>(["builtin_gates"]);

  const rawVariants: BenchmarkVariantMetrics[] = [];

  for (const variant of suite.spec.variants) {
    const allCosts: number[] = [];
    const allLatencies: number[] = [];
    const allReviewMs: number[] = [];
    const gateFailures: Record<string, number> = {};
    const repPassRates: number[] = [];
    let costComplete = true;
    const perCaseAgg = new Map<
      string,
      {
        benchCase: BenchmarkCaseSpec;
        scores: number[];
        possible: number;
        passes: number;
        costs: number[];
        latencies: number[];
        lastGates: Record<string, "pass" | "fail">;
        externalScores: Record<string, number[]>;
        simulation?: BenchmarkSimulation;
        costComplete: boolean;
      }
    >();

    for (let rep = 0; rep < repetitions; rep++) {
      let repPassed = 0;
      for (const benchCase of cases) {
        const obs = await execute({ suite, variant, benchCase, repetition: rep });
        const expectedEntries = Object.entries(benchCase.expected_gates);
        let matched = 0;
        for (const [gate, expected] of expectedEntries) {
          const actual = obs.gateResults[gate];
          if (actual === expected) {
            matched++;
          } else {
            gateFailures[gate] = (gateFailures[gate] ?? 0) + 1;
          }
        }
        const gatePossible = expectedEntries.length;
        const gatePassedAll = gatePossible > 0 && matched === gatePossible;

        // Optional external evaluators (e.g. AgentRail Evaluations).
        const mergedExternal: Record<string, number> = { ...(obs.externalScores ?? {}) };
        for (const ext of externalEvaluators) {
          const s = await ext.evaluate({
            suite,
            variant,
            benchCase,
            repetition: rep,
            observation: obs,
          });
          mergedExternal[ext.id] = Math.max(0, Math.min(1, s));
          evaluatorsUsed.add(ext.provider);
        }

        const gateRatio = gatePossible > 0 ? matched / gatePossible : 0;
        let combinedRatio = gateRatio;
        const extVals = Object.values(mergedExternal);
        if (extVals.length > 0) {
          const extMean = extVals.reduce((a, b) => a + b, 0) / extVals.length;
          const extWeight =
            evaluatorWeightByProvider.get("agentrail_evaluations") ??
            evaluatorWeightByProvider.get("custom") ??
            0.25;
          combinedRatio = gateRatio * (1 - extWeight) + extMean * extWeight;
        }
        if (gatePassedAll) repPassed++;

        allCosts.push(obs.costUsd);
        if (obs.simulation?.unpricedAttempts) costComplete = false;
        allLatencies.push(obs.latencyMs);
        if (obs.humanReviewMs !== undefined) allReviewMs.push(obs.humanReviewMs);

        let agg = perCaseAgg.get(benchCase.id);
        if (!agg) {
          agg = {
            benchCase,
            scores: [],
            possible: gatePossible,
            passes: 0,
            costs: [],
            latencies: [],
            lastGates: {},
            externalScores: {},
            costComplete: true,
          };
          perCaseAgg.set(benchCase.id, agg);
        }
        agg.scores.push(combinedRatio * gatePossible);
        if (gatePassedAll) agg.passes++;
        agg.costs.push(obs.costUsd);
        agg.latencies.push(obs.latencyMs);
        agg.lastGates = { ...obs.gateResults };
        if (obs.simulation) agg.simulation = obs.simulation;
        if (obs.simulation?.unpricedAttempts) agg.costComplete = false;
        for (const [k, v] of Object.entries(mergedExternal)) {
          const arr = agg.externalScores[k] ?? [];
          arr.push(v);
          agg.externalScores[k] = arr;
        }
      }
      repPassRates.push(cases.length > 0 ? repPassed / cases.length : 0);
    }

    const caseOutcomes: BenchmarkCaseOutcome[] = [...perCaseAgg.values()].map((agg) => {
      const avgScore =
        agg.scores.length > 0 ? agg.scores.reduce((a, b) => a + b, 0) / agg.scores.length : 0;
      const extAvg: Record<string, number> = {};
      for (const [k, vals] of Object.entries(agg.externalScores)) {
        extAvg[k] = round(vals.reduce((a, b) => a + b, 0) / vals.length, 4);
      }
      return {
        caseId: agg.benchCase.id,
        title: agg.benchCase.title,
        split: agg.benchCase.split ?? "test",
        passed: agg.passes > repetitions / 2,
        score: round(avgScore, 4),
        possible: agg.possible,
        costUsd: round(median(agg.costs), 4),
        latencyMs: Math.round(median(agg.latencies)),
        gateResults: agg.lastGates,
        ...(agg.simulation ? { simulation: agg.simulation } : {}),
        ...(!agg.costComplete ? { costComplete: false } : {}),
        ...(Object.keys(extAvg).length > 0 ? { externalScores: extAvg } : {}),
      };
    });

    const casesPassed = caseOutcomes.filter((c) => c.passed).length;
    const qualityScore =
      repPassRates.length > 0
        ? round(repPassRates.reduce((a, b) => a + b, 0) / repPassRates.length, 4)
        : 0;
    const totalCost = allCosts.reduce((a, b) => a + b, 0);
    const totalAccepted = [...perCaseAgg.values()].reduce((acc, a) => acc + a.passes, 0);

    rawVariants.push({
      id: variant.id,
      label: variant.label ?? variant.id,
      baseline: variant.baseline === true,
      ...(variant.harness === undefined ? {} : { harness: variant.harness }),
      ...(variant.model === undefined ? {} : { model: variant.model }),
      ...(variant.router === undefined ? {} : { router: variant.router }),
      ...(variant.agent === undefined ? {} : { agent: variant.agent }),
      ...(variant.profile === undefined ? {} : { profile: variant.profile }),
      repetitions,
      casesEvaluated: cases.length,
      casesPassed,
      qualityScore,
      qualityCiHalfWidth: ci95HalfWidth(repPassRates),
      medianCostUsd: round(median(allCosts), 4),
      p95CostUsd: round(percentile(allCosts, 0.95), 4),
      medianLatencyMs: Math.round(median(allLatencies)),
      p95LatencyMs: Math.round(percentile(allLatencies, 0.95)),
      medianHumanReviewMs: allReviewMs.length > 0 ? Math.round(median(allReviewMs)) : null,
      costPerAcceptedUsd: totalAccepted > 0 ? round(totalCost / totalAccepted, 4) : null,
      ...(!costComplete ? { costComplete } : {}),
      paretoCostQuality: false,
      paretoLatencyQuality: false,
      gateFailures,
      cases: caseOutcomes,
    });
  }

  const costFrontier = computeParetoFrontier(
    rawVariants.filter((variant) => variant.costComplete !== false),
    "cost_vs_quality",
  );
  const latencyFrontier = computeParetoFrontier(rawVariants, "latency_vs_quality");
  const costSet = new Set(costFrontier);
  const latencySet = new Set(latencyFrontier);

  const variants = rawVariants.map((v) => ({
    ...v,
    paretoCostQuality: costSet.has(v.id),
    paretoLatencyQuality: latencySet.has(v.id),
  }));

  const recommendations = recommendBenchmarkVariants(variants);
  const generatedAt = (input.now ?? new Date().toISOString()) as Timestamp;
  const payload = {
    suite: suite.metadata.name,
    executionMode: input.executionMode ?? "simulated",
    workflow: suite.spec.workflow,
    repetitions,
    totalCases: cases.length,
    variants,
    frontiers: { costVsQuality: costFrontier, latencyVsQuality: latencyFrontier },
    recommendations,
    evaluatorsUsed: [...evaluatorsUsed].sort(),
  };
  const reportDigest = requestDigest(payload) as Sha256;

  return {
    ...payload,
    generatedAt,
    reportDigest,
  };
}

function slugifyCaseId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/([a-z0-9])[^a-z0-9]+$/, "$1")
    .slice(0, 60);
  return slug.length >= 2 ? slug : `case-${Date.now().toString(36)}`;
}

/** Pure helper: appends a pinned run case to a BenchmarkSuite document. */
export function appendCaseToBenchmarkSuite(
  suite: BenchmarkSuite,
  req: AddBenchmarkCaseRequest,
): { ok: true; suite: BenchmarkSuite; caseSpec: BenchmarkCaseSpec } | { ok: false; error: string } {
  const id = (req.id?.trim() || slugifyCaseId(req.title)).slice(0, 63);
  if (!/^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/.test(id)) {
    return { ok: false, error: `Invalid benchmark case id ${JSON.stringify(id)}` };
  }
  const existing = suite.spec.cases ?? [];
  if (existing.some((c) => c.id === id)) {
    return { ok: false, error: `Benchmark case ${JSON.stringify(id)} already exists in suite` };
  }
  if (Object.keys(req.expectedGates).length === 0) {
    return { ok: false, error: "At least one expected gate is required" };
  }
  const caseSpec: BenchmarkCaseSpec = {
    id,
    title: req.title.trim().slice(0, 200),
    ...(req.sourceRunId ? { source_run_id: req.sourceRunId } : {}),
    ...(req.repo ? { repo: req.repo } : {}),
    ...(req.baseSha ? { base_sha: req.baseSha } : {}),
    ...(req.riskTier ? { risk_tier: req.riskTier } : {}),
    split: req.split ?? "test",
    expected_gates: { ...req.expectedGates },
    ...(req.successCriteria ? { success_criteria: req.successCriteria } : {}),
  };
  return {
    ok: true,
    caseSpec,
    suite: {
      ...suite,
      spec: {
        ...suite.spec,
        cases: [...existing, caseSpec],
      },
    },
  };
}
