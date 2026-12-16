/**
 * Run detail (docs/architecture-plan.md §5.10 item 4): a calm header with back link, stage rail,
 * prominent failure/block recovery hero when needed, then tabs.
 * Decision, Gates, Timeline and Trace are complete; Artifact, Approvals and Sandbox are thinner.
 * perf.optimize runs get a Fanout tab with the live search. Verify-only runs (a PR checked by the
 * gates, no agent, no approval) open on Gates, and the tabs that don't apply say so.
 */
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { RetryEffectBody, RetryEffectFooter } from "@/components/agent/RetryEffect";
import { RunFailureHero } from "@/components/agent/RunFailureHero";
import { RunPhaseNote } from "@/components/agent/RunPhase";
import { RiskBadge, RunStateBadge, StageRail } from "@/components/bits";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { TextArea } from "@/components/ui/text-area";
import { toast } from "@/components/ui/toaster";
import {
  useCaps,
  useFactory,
  useMe,
  useNode,
  useNow,
  usePeople,
  useRun,
  useViewer,
} from "@/data/react";
import { minutes, money, relative } from "@/lib/format";
import { mayCreateWork } from "@/model/access";
import { currentEvidence, quorumStatus } from "@/model/approval";
import { mayConnect, neededScope } from "@/model/connections";
import { approvalAvailability, openApprovalOf, quorumOf } from "@/model/decisions";
import { diagnoseRun, type FailureAction } from "@/model/failure";
import { limitsLine } from "@/model/limits";
import { safeHref } from "@/model/links";
import { effectKeyOf, phaseOf, retryActionOf } from "@/model/phase";
import type { RunDetail } from "@/model/types";
import { AgentDecisionTab } from "./run/AgentDecisionTab.tsx";
import { DecisionTab } from "./run/DecisionTab.tsx";
import { GatesTab } from "./run/GatesTab.tsx";
import { RUN_TABS, type RunTab } from "./run/tabs.ts";

export { RUN_TABS, type RunTab } from "./run/tabs.ts";

const ApprovalsTab = lazy(() =>
  import("./run/ApprovalsTab.tsx").then((m) => ({ default: m.ApprovalsTab })),
);
const ArtifactTab = lazy(() =>
  import("./run/ArtifactTab.tsx").then((m) => ({ default: m.ArtifactTab })),
);
const FanoutTab = lazy(() => import("./run/FanoutTab.tsx").then((m) => ({ default: m.FanoutTab })));
const SandboxTab = lazy(() =>
  import("./run/SandboxTab.tsx").then((m) => ({ default: m.SandboxTab })),
);
const TimelineTab = lazy(() =>
  import("./run/TimelineTab.tsx").then((m) => ({ default: m.TimelineTab })),
);
const TraceTab = lazy(() => import("./run/TraceTab.tsx").then((m) => ({ default: m.TraceTab })));

/** Verify-only runs: what applies first, then the tabs that don't apply. */
const VERIFY_ONLY_TABS: readonly RunTab[] = [
  "gates",
  "artifact",
  "timeline",
  "decision",
  "approvals",
  "sandbox",
  "trace",
];

/** Tabs that have nothing to show on a verify-only run, and why. */
export const NOT_FOR_VERIFY_ONLY: Partial<Record<RunTab, string>> = {
  decision:
    "Nobody approves a verify-only run here: the factory only checks the pull request, and its evidence card goes to the PR as a check run. Whoever merges the PR decides, on GitHub.",
  approvals:
    "A verify-only run has no approval stage, so there is no quorum, policy or audit trail of decisions.",
  sandbox:
    "No agent works on a verify-only run, so no sandbox is leased. The gates run in a separate verifier sandbox, listed on the Gates tab.",
  trace:
    "There are no agent steps to trace: no tokens and no model cost. Gate durations are on the Gates tab.",
};

type HeroModal = "guide" | "cancel" | "retry_effect" | null;

export function RunDetailScreen() {
  const { runId } = useParams({ from: "/runs/$runId" });
  const search = useSearch({ from: "/runs/$runId" });
  const navigate = useNavigate();
  const { client } = useFactory();
  const { data: run, loading, error } = useRun(runId);
  const people = usePeople();
  const me = useMe();
  const viewer = useViewer();
  const node = useNode();
  const caps = useCaps(run?.requesterId);
  const now = useNow(30_000);
  const [heroModal, setHeroModal] = useState<HeroModal>(null);
  const [heroText, setHeroText] = useState("");
  const [heroBusy, setHeroBusy] = useState(false);

  if (loading) {
    return (
      <div className="sf-page">
        <Skeleton height={28} width="40%" />
        <Skeleton height={200} />
      </div>
    );
  }
  if (!run && error) {
    return (
      <div className="sf-page">
        <EmptyState
          title="Couldn't load this run"
          text={error}
          action={<Link to="/runs">All runs</Link>}
        />
      </div>
    );
  }
  if (!run) {
    return (
      <div className="sf-page">
        <EmptyState
          title="No such run"
          text={`There is no run ${runId}.`}
          action={<Link to="/runs">All runs</Link>}
        />
      </div>
    );
  }

  const verifyOnly = run.verifyOnly === true;
  const defaultTab: RunTab = verifyOnly
    ? "gates"
    : run.fanout && run.state === "running"
      ? "fanout"
      : "decision";
  const tab = search.tab && (search.tab !== "fanout" || run.fanout) ? search.tab : defaultTab;
  const setTab = (t: RunTab) =>
    navigate({ to: "/runs/$runId", params: { runId }, search: { tab: t }, replace: true });

  const gatesCount = run.artifact ? currentEvidence(run.evidence, run.artifact.hash).length : 0;
  const q =
    run.policy && run.artifact
      ? quorumStatus(run, run.policy, run.approvals, run.artifact, people)
      : null;
  // Agent runs: the server says who may decide, and its approval carries the quorum
  const serverApproval = run.approvalViews?.at(-1);
  const openApproval = openApprovalOf(run);
  const serverQuorum = serverApproval
    ? quorumOf(serverApproval).reduce(
        (sum, g) => ({ have: sum.have + g.have, need: sum.need + g.need }),
        { have: 0, need: 0 },
      )
    : null;
  const waitingOn = openApproval
    ? `awaiting ${approvalAvailability(openApproval, caps).enabled ? "you" : "approvers"} (${openApproval.policy.replace(/_/g, " ")})`
    : run.policy && run.state === "awaiting_approval"
      ? `awaiting ${run.policy.eligible.includes(me.id) && run.requesterId !== me.id ? "you" : "approvers"} (${run.policy.groupLabel})`
      : null;

  const phase = phaseOf(run);
  const limits = limitsLine(run);
  const canConnect = mayConnect(viewer, node, "own") || mayConnect(viewer, node, "team");
  const canCreateWork = client.capabilities.workItems && mayCreateWork(viewer, node);
  const diagnosis = diagnoseRun(run, caps.actions, { canCreateWork, canConnect });

  const handleHeroAction = async (action: FailureAction) => {
    if (action.id === "gates") return setTab("gates");
    if (action.id === "trace") return setTab("trace");
    if (action.id === "sandbox") return setTab("sandbox");
    if (action.id === "waive") return setTab("gates");
    if (action.id === "new_run") return navigate({ to: "/work-items/new" });
    if (action.id === "connect" && run.blocked?.connection) {
      const scope = neededScope(run.blocked);
      return navigate({
        to: "/connections",
        search: {
          connect: run.blocked.connection,
          ...(scope ? { scope } : {}),
        },
      });
    }
    if (action.id === "guide") {
      setHeroText("");
      return setHeroModal("guide");
    }
    if (action.id === "cancel") {
      setHeroText("");
      return setHeroModal("cancel");
    }
    if (action.id === "retry") {
      if (run.blocked?.reason === "outcome_unknown") {
        return setHeroModal("retry_effect");
      }
      const retry = retryActionOf(run);
      if (!retry) return;
      setHeroBusy(true);
      const r = await client.act(run.id, retry);
      setHeroBusy(false);
      if (r.ok) {
        toast.success(
          run.blocked?.reason === "needs_connection"
            ? "Checking the connections again"
            : "Queued to try again",
        );
      } else {
        toast.error("Not done", { description: r.error });
      }
    }
  };

  const tabs = verifyOnly ? VERIFY_ONLY_TABS : RUN_TABS.filter((t) => t !== "fanout" || run.fanout);
  const options = tabs.map((t) => ({
    value: t,
    controls: `tab-${t}`,
    label:
      t === "gates"
        ? `Gates ${run.gates.passed}/${gatesCount}`
        : t === "approvals" && (serverQuorum ?? q)
          ? `Approvals ${(serverQuorum ?? q)?.have}/${(serverQuorum ?? q)?.need}`
          : t.charAt(0).toUpperCase() + t.slice(1),
  }));

  const effectKey = heroModal === "retry_effect" ? effectKeyOf(run) : undefined;

  return (
    <div className="sf-page sf-run">
      <nav className="sf-crumbs" aria-label="Breadcrumb">
        <Link to="/runs">← All runs</Link> <span aria-hidden="true">/</span> <code>{run.id}</code>
      </nav>
      <header className="sf-run__head">
        <div className="sf-run__title-row">
          <h1>{run.title}</h1>
          <RunStateBadge state={run.state} phase={phase} />
          <RiskBadge risk={run.risk} long />
          {verifyOnly && (
            <Badge tone="info" data-verify-only>
              verify-only
            </Badge>
          )}
        </div>
        <div className="sf-run__meta">
          <code>
            {run.template.name} v{run.template.version}
          </code>
          {waitingOn && <span>· {waitingOn}</span>}
          {!verifyOnly && <span>· autonomy: {run.autonomy}</span>}
          <span className="sf-mono">
            ·{" "}
            {verifyOnly
              ? `${money(run.costUsd)} · ${minutes(run.wallMinutes)} wall`
              : `${money(run.costUsd)} · ${minutes(run.agentMinutes)} agent / ${minutes(run.wallMinutes)} wall`}
          </span>
          {limits && (
            <button
              type="button"
              className="sf-linkish sf-s"
              data-s={
                limits.state === "over" ? "fail" : limits.state === "near" ? "waiting" : "neutral"
              }
              data-limits-line={limits.state}
              title="Spend against this run's limits"
              onClick={() => setTab("sandbox")}
            >
              · limits: {limits.text}
            </button>
          )}
          <span className="sf-muted">
            ·{" "}
            {verifyOnly
              ? `${run.artifact?.label ?? run.workItem.ref}${run.artifact?.repo ? ` · ${run.artifact.repo}` : ""}`
              : `requested by ${people.get(run.requesterId)?.name ?? run.requesterId} · ${run.workItem.ref}`}
          </span>
          {client.benchmarks && (
            <button
              type="button"
              className="sf-linkish"
              onClick={async () => {
                const bench = client.benchmarks;
                if (!bench) return;
                const listed = await bench.list();
                if (!listed.ok || listed.value.suites.length === 0) {
                  toast.info("Create a benchmark suite in Config Studio first.");
                  return;
                }
                const suiteName = listed.value.suites[0]!.name;
                const expectedGates: Record<string, "pass" | "fail"> = {};
                for (const g of run.evidence) {
                  expectedGates[g.gate] = "pass";
                }
                if (Object.keys(expectedGates).length === 0) expectedGates.unit_tests = "pass";
                const added = await bench.addCase(suiteName, {
                  title: run.title,
                  sourceRunId: run.id,
                  riskTier: run.risk,
                  expectedGates,
                });
                if (added.ok) {
                  toast.success(`Added ${run.id} to benchmark suite ${suiteName}`);
                } else {
                  toast.error(added.error);
                }
              }}
            >
              · Add to benchmark
            </button>
          )}
        </div>
        {verifyOnly && <ForgeStatus run={run} />}
        {phase && !diagnosis && <RunPhaseNote phase={phase} now={now} />}
        <StageRail stages={run.stages} labeled />
      </header>

      {diagnosis && (
        <RunFailureHero diagnosis={diagnosis} busy={heroBusy} onAction={handleHeroAction} />
      )}

      <SegmentedControl<RunTab>
        kind="tabs"
        variant="underline"
        aria-label="Run detail"
        value={tab}
        onChange={setTab}
        options={options}
      />
      <div id={`tab-${tab}`} role="tabpanel" className="sf-run__panel">
        <Suspense
          fallback={
            <Loading label={`Loading ${tab} tab`}>
              <Skeleton height={200} />
            </Loading>
          }
        >
          <TabBody tab={tab} run={run} onTab={setTab} />
        </Suspense>
      </div>

      {heroModal === "guide" && (
        <Dialog
          open
          onOpenChange={(o) => !o && setHeroModal(null)}
          title="Guide the agent"
          footer={
            <>
              <Button variant="secondary" onClick={() => setHeroModal(null)}>
                Back
              </Button>
              <Button
                variant="primary"
                disabled={heroBusy || heroText.trim().length === 0}
                onClick={async () => {
                  setHeroBusy(true);
                  const r = await client.act(run.id, { kind: "guide", text: heroText.trim() });
                  setHeroBusy(false);
                  if (r.ok) {
                    toast.success("Guidance sent: one more attempt");
                    setHeroModal(null);
                  } else toast.error("Not done", { description: r.error });
                }}
              >
                Send guidance
              </Button>
            </>
          }
        >
          <TextArea
            label="What should it do differently?"
            hint="Goes to the agent as one more attempt. It doesn't use up a gate retry."
            value={heroText}
            onChange={(e) => setHeroText(e.target.value)}
            minRows={3}
            data-autofocus
          />
        </Dialog>
      )}

      {heroModal === "cancel" && (
        <Dialog
          open
          onOpenChange={(o) => !o && setHeroModal(null)}
          title="Cancel this run"
          footer={
            <>
              <Button variant="secondary" onClick={() => setHeroModal(null)}>
                Back
              </Button>
              <Button
                variant="destructive"
                disabled={heroBusy}
                onClick={async () => {
                  setHeroBusy(true);
                  const r = await client.act(
                    run.id,
                    heroText.trim()
                      ? { kind: "cancel", reason: heroText.trim() }
                      : { kind: "cancel" },
                  );
                  setHeroBusy(false);
                  if (r.ok) {
                    toast.success("Run canceled");
                    setHeroModal(null);
                  } else toast.error("Not done", { description: r.error });
                }}
              >
                Cancel the run
              </Button>
            </>
          }
        >
          <TextArea
            label="Why? (optional)"
            hint="The run ends. Its branch and evidence stay."
            value={heroText}
            onChange={(e) => setHeroText(e.target.value)}
            minRows={3}
            data-autofocus
          />
        </Dialog>
      )}

      {heroModal === "retry_effect" && effectKey && (
        <Dialog
          open
          onOpenChange={(o) => !o && setHeroModal(null)}
          title="Check, then retry"
          description={run.title}
          footer={
            <RetryEffectFooter
              effect={effectKey}
              onClose={() => setHeroModal(null)}
              onSend={async (key) => {
                if (heroBusy) return;
                setHeroBusy(true);
                const r = await client.act(run.id, { kind: "retry", effect: key });
                setHeroBusy(false);
                if (r.ok) {
                  toast.success("Checking first, then retrying", {
                    description: `Under the same key: ${key}`,
                  });
                  setHeroModal(null);
                } else toast.error("Not retried", { description: r.error });
              }}
            />
          }
        >
          <RetryEffectBody effect={effectKey} />
        </Dialog>
      )}
    </div>
  );
}

/**
 * Where a verify-only run's pull request stands on GitHub, in one plain sentence. There is no
 * factory approval for these runs: a person merging the PR on GitHub is the approval, and
 * `change.resolved` ends the run (docs/phase-1/plan.md, Wave 2 decisions).
 */
export function ForgeStatus({ run, now = Date.now() }: { run: RunDetail; now?: number }) {
  const pr = run.artifact?.pr;
  const prText = pr ? `PR #${pr.number}` : (run.artifact?.label ?? "the pull request");
  const prLink = (url: string | undefined) =>
    safeHref(url) ? (
      <a href={safeHref(url)} target="_blank" rel="noreferrer">
        {prText}
      </a>
    ) : (
      prText
    );
  const r = run.resolution;
  if (r) {
    const by = r.by ? ` by ${r.by}` : "";
    return (
      <p className="sf-run__forge" data-forge-status={r.reverted ? "reverted" : r.kind}>
        {r.kind === "merged" ? (
          <>
            {prLink(r.url ?? pr?.url)} was merged on GitHub{by}{" "}
            <time dateTime={new Date(r.at).toISOString()}>{relative(r.at, now)}</time>.
            {r.reverted && (
              <>
                {" "}
                It was reverted
                {r.reverted.by ? ` by ${r.reverted.by}` : ""}{" "}
                <time dateTime={new Date(r.reverted.at).toISOString()}>
                  {relative(r.reverted.at, now)}
                </time>
                .
              </>
            )}
          </>
        ) : (
          <>
            {prLink(r.url ?? pr?.url)} was closed on GitHub without merging{by}{" "}
            <time dateTime={new Date(r.at).toISOString()}>{relative(r.at, now)}</time>.
          </>
        )}
      </p>
    );
  }
  if (run.state === "awaiting_approval") {
    return (
      <p className="sf-run__forge" data-forge-status="awaiting_merge">
        The gates passed. Waiting for someone to merge {prLink(pr?.url)} on GitHub: for a
        verify-only run, that merge is the approval.
      </p>
    );
  }
  return null;
}

function TabBody({ tab, run, onTab }: { tab: RunTab; run: RunDetail; onTab: (t: RunTab) => void }) {
  const notApplicable = run.verifyOnly ? NOT_FOR_VERIFY_ONLY[tab] : undefined;
  if (notApplicable)
    return (
      <EmptyState
        title={`${tab.charAt(0).toUpperCase()}${tab.slice(1)} doesn't apply to verify-only runs`}
        text={notApplicable}
        icon={null}
        data-not-applicable={tab}
      />
    );
  switch (tab) {
    case "decision":
      // An agent run's approvals come from the server with the viewer's rights
      return run.approvalViews ? (
        <AgentDecisionTab run={run} onTab={onTab} />
      ) : (
        <DecisionTab run={run} onTab={onTab} />
      );
    case "fanout":
      return <FanoutTab run={run} />;
    case "artifact":
      return <ArtifactTab run={run} />;
    case "gates":
      return <GatesTab run={run} />;
    case "approvals":
      return <ApprovalsTab run={run} />;
    case "timeline":
      return <TimelineTab run={run} />;
    case "trace":
      return <TraceTab run={run} />;
    case "sandbox":
      return <SandboxTab run={run} />;
  }
}
