/**
 * Inbox ("Needs you"): a queue of decisions, not a chat list (docs/ui/mockups-v0.html, frame 1).
 * Keyboard triage: J/K move, A approve, O open, X select. Bulk approve is guarded by model/bulk.ts.
 */
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FindingsReportRow } from "@/components/agent/FindingsReport";
import { ReasonInput } from "@/components/agent/ReasonInput";
import { RetryEffectBody, RetryEffectFooter } from "@/components/agent/RetryEffect";
import { GateSummary, RiskBadge, RunStateBadge, StageRail } from "@/components/bits";
import { SetupChecklist } from "@/components/SetupChecklist";
import { ConnectDialog } from "@/components/team/ConnectDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { TextArea } from "@/components/ui/text-area";
import { toast } from "@/components/ui/toaster";
import { type ConnectionState, NOT_AVAILABLE, type RunAction } from "@/data/client";
import {
  useCapsFor,
  useConnection,
  useFactory,
  useFindingsReports,
  useInbox,
  useMe,
  useNode,
  useNow,
  usePeople,
  useRuns,
  useViewer,
} from "@/data/react";
import { canStartHostedWork } from "@/hosted/client";
import { useHosted } from "@/hosted/context";
import { minutes, money, plural, relative } from "@/lib/format";
import { mayCreateWork } from "@/model/access";
import { frictionFor } from "@/model/approval";
import { checkBulkApprove } from "@/model/bulk";
import {
  type Availability,
  MIN_REASON,
  rowAnswer,
  rowDecision,
  rowDecisionInput,
  webChannelRestriction,
} from "@/model/decisions";
import { isFailedTerminalRun } from "@/model/failure";
import { newestReport, showsReport } from "@/model/findings";
import {
  filterScope,
  groupInbox,
  keyToTriage,
  moveCursor,
  reconcileCursor,
  sectionLabel,
  toggleSelected,
  triageOrder,
} from "@/model/inbox";
import { type EffectKey, effectKeyOf, phaseOf } from "@/model/phase";
import { computeSetupProgress } from "@/model/setup";
import { BLOCKED } from "@/model/states";
import type { InboxItem, Principal, RunSummary, SemanticState } from "@/model/types";
import { usePrefs } from "@/theme/prefs";

type Prompt =
  | { kind: "answer" | "guide"; item: InboxItem }
  | { kind: "request_changes" | "reject"; item: InboxItem }
  | { kind: "retry_effect"; item: InboxItem }
  | { kind: "connect"; item: InboxItem }
  | null;

/** Typing in a field or working in a dialog must never trigger triage keys. */
function keysBelongElsewhere(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (
    t?.closest(
      "input:not([type='checkbox']), textarea, select, [contenteditable='true'], [role='grid'], [role='listbox']",
    )
  )
    return true;
  return document.querySelector("dialog[open]") !== null;
}

function reviewInRun(item: InboxItem) {
  return (
    Boolean(
      item.approval?.plan ||
        item.approval?.friction?.reason ||
        item.approval?.friction?.viewArtifact,
    ) || !frictionFor(item.risk).oneClick
  );
}

export function InboxScreen() {
  const inbox = useInbox();
  // The weekly findings report sits beside the run rows: it names no run (P2-44)
  const reports = useFindingsReports();
  const report = newestReport(reports.data ?? []);
  const runs = useRuns();
  const me = useMe();
  const viewer = useViewer();
  const node = useNode();
  const hosted = useHosted();
  const people = usePeople();
  const { scope } = usePrefs();
  const navigate = useNavigate();
  const now = useNow(1000);
  const connection = useConnection();
  const [hideSetup, setHideSetup] = useState(false);

  const { client } = useFactory();
  const items = useMemo(
    () => filterScope(inbox.data ?? [], scope, me.id, client.ownerId),
    [inbox.data, scope, me.id, client.ownerId],
  );
  // Runs in the states Wave 8 added: nothing to decide here, but worth knowing about
  const watching = useMemo(
    () =>
      (runs.data ?? [])
        .filter((r) => phaseOf(r) !== undefined)
        .filter(
          (r) =>
            scope === "team" ||
            me.id === client.ownerId ||
            r.requesterId === me.id ||
            r.waitingOnId === me.id,
        )
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [runs.data, scope, me.id, client.ownerId],
  );
  // Recently failed runs so failures never vanish silently from the operator's view
  const recentFailures = useMemo(
    () =>
      (runs.data ?? [])
        .filter((r) => isFailedTerminalRun(r))
        .filter(
          (r) =>
            scope === "team" ||
            me.id === client.ownerId ||
            r.requesterId === me.id ||
            r.startedById === me.id,
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 5),
    [runs.data, scope, me.id, client.ownerId],
  );
  const setupProgress = hosted
    ? computeSetupProgress(hosted.workspace, { hasRuns: (runs.data?.length ?? 0) > 0 })
    : null;
  const canStartWork =
    client.capabilities.workItems &&
    mayCreateWork(viewer, node) &&
    (!hosted || canStartHostedWork(hosted.workspace.role));
  const groups = useMemo(() => groupInbox(items), [items]);
  const order = useMemo(() => triageOrder(groups), [groups]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [prompt, setPrompt] = useState<Prompt>(null);
  const prevOrder = useRef<string[]>([]);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());

  // biome-ignore lint/correctness/useExhaustiveDependencies: reconcile only when the order changes
  useEffect(() => {
    setCursor((c) => reconcileCursor(order, c, prevOrder.current));
    setSelected((s) => new Set([...s].filter((id) => order.includes(id))));
    prevOrder.current = order;
  }, [order.join("|")]);

  useEffect(() => {
    if (cursor) rowRefs.current.get(cursor)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  // What this viewer may do on each row's run: their role (team mode) and this node (a replica
  // takes no action). Solo mode: the client's capabilities, unchanged.
  const capsFor = useCapsFor();
  const requesters = useMemo(
    () => new Map((runs.data ?? []).map((r) => [r.id, r.requesterId])),
    [runs.data],
  );
  const rowCaps = useCallback(
    (item: InboxItem) => capsFor(requesters.get(item.runId)),
    [capsFor, requesters],
  );
  const caps = client.capabilities;
  const open = useCallback(
    (item: InboxItem) =>
      // A plan is reviewed on its own screen
      item.approval?.plan
        ? navigate({ to: "/runs/$runId/plan", params: { runId: item.runId } })
        : navigate({
            to: "/runs/$runId",
            params: { runId: item.runId },
            search: { tab: tabFor(item) },
          }),
    [navigate],
  );

  const approve = useCallback(
    async (item: InboxItem) => {
      if (item.section !== "approvals") {
        open(item);
        return;
      }
      const mayDecide = rowCaps(item);
      if (!mayDecide.decide) {
        toast.info("You can't approve this here", {
          description: mayDecide.why?.decide ?? NOT_AVAILABLE,
        });
        return;
      }
      if (item.approval) {
        // An agent run's approval: the server said whether this viewer may decide, and why not
        const can = rowDecision(item, "approve", mayDecide);
        if (!can.enabled) {
          toast.info("You can't approve this", { description: can.reason });
          return;
        }
        // A plan is read before it is approved, and anything above low risk is decided in the run
        if (reviewInRun(item)) {
          open(item);
          return;
        }
        const input = rowDecisionInput(item, { decision: "approve", comment: "" });
        if (!input) return;
        const r = await client.decide(input);
        if (r.ok)
          toast.success("Approved", {
            description: `${item.title} · bound to ${item.approval.bindsTo.map((b) => b.hash.slice(7, 11)).join(", ")}…`,
          });
        else toast.error("Can't approve", { description: r.error });
        return;
      }
      const friction = frictionFor(item.risk);
      if (!friction.oneClick) {
        toast.info(`${item.risk === "high" ? "High" : "Medium"} risk: decide in the run`, {
          description:
            item.risk === "high"
              ? "Open the diff, type a reason; a second person must approve."
              : "Open the diff of this version first.",
        });
        open(item);
        return;
      }
      if (!item.artifactHash) return;
      const r = await client.decide({
        runId: item.runId,
        decision: "approve",
        artifactHash: item.artifactHash,
      });
      if (r.ok)
        toast.success("Approved", {
          description: `${item.title} · bound to ${item.artifactHash.slice(7, 11)}…`,
        });
      else toast.error("Can't approve", { description: r.error });
    },
    [client, open, rowCaps],
  );

  const runAction = useCallback(
    async (item: InboxItem) => {
      if (item.section === "inconclusive" || item.section === "overrides") {
        const r = await client.act(
          item.runId,
          item.gate ? { kind: "rerun_gate", gate: item.gate.name } : { kind: "rerun_gate" },
        );
        if (r.ok) toast.success(`Re-running ${item.gate?.name ?? "the gates"}`);
        else toast.error(r.error);
        return;
      }
      if (item.section === "questions") return setPrompt({ kind: "answer", item });
      if (item.section === "stale") return open(item);
      if (item.section !== "blocked" || !item.blocked) return open(item);
      const action = BLOCKED[item.blocked.reason].action.id;
      if (action === "guide") return setPrompt({ kind: "guide", item });
      // ADR-0018: the effect's own key, looked up first; the dialog sends only the key it showed
      if (action === "retry" && item.blocked.reason === "outcome_unknown")
        return setPrompt({ kind: "retry_effect", item });
      // P2-24: say how to connect the server the run names, then offer a check now (retry)
      if (action === "connect") return setPrompt({ kind: "connect", item });
      if (action === "rerun_gate" || action === "reroute") {
        const r = await client.act(
          item.runId,
          action === "reroute" ? { kind: "reroute", pool: "laptop" } : { kind: "rerun_gate" },
        );
        if (r.ok)
          toast.success(action === "reroute" ? "Re-routed to pool laptop" : "Gate re-running");
        else toast.error(r.error);
        return;
      }
      open(item);
    },
    [client, open],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (keysBelongElsewhere(e)) return;
      const action = keyToTriage(e);
      if (!action) return;
      // Arrow keys and Enter keep their normal job on buttons and links
      if (
        (e.key === "Enter" || e.key.startsWith("Arrow")) &&
        (e.target as HTMLElement).closest("button, a")
      )
        return;
      e.preventDefault();
      const item = cursor ? byId.get(cursor) : undefined;
      switch (action) {
        case "next":
          return setCursor((c) => moveCursor(order, c, 1));
        case "prev":
          return setCursor((c) => moveCursor(order, c, -1));
        case "select":
          if (item) setSelected((s) => toggleSelected(s, item.id));
          return;
        case "open":
          if (item) open(item);
          return;
        case "approve":
          if (item) approve(item);
          return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cursor, order, byId, open, approve]);

  const selectedItems = [...selected]
    .map((id) => byId.get(id))
    .filter((i): i is InboxItem => i !== undefined);
  const bulk = useMemo(() => {
    if (!caps.bulkApprove) return { ok: false as const, reasons: [NOT_AVAILABLE], rowProblems: {} };
    const rows = selectedItems
      .filter((i) => i.section === "approvals")
      .map((i) => runs.data?.find((r) => r.id === i.runId))
      .filter((r) => r !== undefined);
    if (rows.length !== selectedItems.length) {
      return {
        ok: false as const,
        reasons: ["Only approvals can be bulk approved"],
        rowProblems: {},
      };
    }
    if (
      selectedItems.some(
        (i) => i.approval && (reviewInRun(i) || !rowDecision(i, "approve", caps).enabled),
      )
    )
      return { ok: false as const, reasons: ["Open each approval to decide"], rowProblems: {} };
    return checkBulkApprove(rows, me);
  }, [selectedItems, runs.data, me, caps]);

  const bulkApprove = async () => {
    const r = await client.bulkApprove(
      selectedItems.map((i) => ({ runId: i.runId, artifactHash: i.artifactHash ?? "" })),
    );
    if (r.ok) {
      toast.success(`Approved ${plural(r.value.approved.length, "run")}`);
      setSelected(new Set());
    } else toast.error("Bulk approve refused", { description: r.error });
  };

  return (
    <div className="sf-page sf-inbox">
      <header className="sf-page__head">
        <h1>Needs you</h1>
        <span className="sf-muted">
          {scope === "team" ? "Everything the team must decide" : "What you must decide"}
        </span>
      </header>

      {setupProgress && !setupProgress.ready && !hideSetup && (
        <SetupChecklist
          progress={setupProgress}
          onSelectSection={() => navigate({ to: "/setup" })}
          onStartTask={() => navigate({ to: "/work-items/new" })}
          onHide={() => setHideSetup(true)}
          canStartWork={canStartWork}
        />
      )}

      {report && showsReport(report, scope) && <FindingsReportRow item={report} now={now} />}

      {selected.size > 0 && (
        <section className="sf-bulkbar" aria-label="Selection">
          <span>{plural(selected.size, "item")} selected</span>
          <Button size="sm" variant="primary" disabled={!bulk.ok} onClick={bulkApprove}>
            Approve {selected.size}
          </Button>
          <span className="sf-muted sf-bulkbar__why">
            {bulk.ok ? "Same template, low risk, every gate passing" : bulk.reasons.join(" · ")}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </section>
      )}

      {inbox.error && !inbox.data ? (
        <EmptyState title="Couldn't load the Inbox" text={inbox.error} tall />
      ) : inbox.loading ? (
        <div className="sf-stack">
          <Skeleton height={44} />
          <Skeleton height={44} />
          <Skeleton height={44} />
        </div>
      ) : groups.length === 0 ? (
        <EmptyState
          title="Nothing needs you"
          text={
            scope === "mine"
              ? "Switch to Team to see what others are deciding, or start a new work item."
              : "Every run is moving on its own. Start a new work item or check active runs."
          }
          action={
            canStartWork ? (
              <Link to="/work-items/new" className="sf-linkbutton">
                New work item →
              </Link>
            ) : (
              <Link to="/runs" className="sf-linkbutton">
                View all runs →
              </Link>
            )
          }
          tall={watching.length === 0 && recentFailures.length === 0}
        />
      ) : (
        groups.map((g) => (
          <section
            key={g.section}
            className="sf-inbox__section"
            aria-labelledby={`sec-${g.section}`}
          >
            <h2 id={`sec-${g.section}`} className="sf-h sf-inbox__sechead">
              {sectionLabel(g.section, scope)} · {g.items.length}
            </h2>
            <ul className="sf-inbox__list">
              {g.items.map((item) => (
                <InboxRow
                  key={item.id}
                  ref={(el) => {
                    if (el) rowRefs.current.set(item.id, el);
                    else rowRefs.current.delete(item.id);
                  }}
                  item={item}
                  me={me}
                  people={people}
                  now={now}
                  active={item.id === cursor}
                  selected={selected.has(item.id)}
                  onFocus={() => setCursor(item.id)}
                  onToggle={() => setSelected((s) => toggleSelected(s, item.id))}
                  onApprove={() => approve(item)}
                  onOpen={() => open(item)}
                  onAction={() => runAction(item)}
                  onSendBack={(kind) => {
                    if (item.approval?.friction?.reason) open(item);
                    else setPrompt({ kind, item });
                  }}
                  decisions={
                    item.approval
                      ? {
                          approve: rowDecision(item, "approve", rowCaps(item)),
                          request_changes: rowDecision(item, "request_changes", rowCaps(item)),
                          reject: rowDecision(item, "reject", rowCaps(item)),
                        }
                      : undefined
                  }
                  answer={
                    item.section === "questions" && item.actions
                      ? rowAnswer(item, rowCaps(item), { id: me.id, ownerId: client.ownerId })
                      : undefined
                  }
                  canAct={actionAllowed(item, rowCaps(item).actions, rowCaps(item).decide)}
                  // The client could, but this viewer's role or this node can't: no button
                  hideAction={
                    actionAllowed(item, caps.actions, caps.decide) &&
                    !actionAllowed(item, rowCaps(item).actions, rowCaps(item).decide)
                  }
                />
              ))}
            </ul>
          </section>
        ))
      )}

      {watching.length > 0 && <Watching runs={watching} now={now} />}
      {recentFailures.length > 0 && <RecentFailures runs={recentFailures} now={now} />}

      <footer className="sf-keys">
        <span>
          <Kbd>J</Kbd> <Kbd>K</Kbd> move
        </span>
        <span>
          <Kbd>A</Kbd> approve
        </span>
        <span>
          <Kbd>O</Kbd> open
        </span>
        <span>
          <Kbd>X</Kbd> select
        </span>
        <span>
          <Kbd keys={["mod", "K"]} /> commands
        </span>
        <span className="sf-keys__live">
          {CONNECTION[connection]} · synced{" "}
          {inbox.syncedAt ? `${Math.max(0, Math.round((now - inbox.syncedAt) / 1000))}s ago` : "…"}
        </span>
      </footer>

      {prompt?.kind === "retry_effect" && (
        <RetryEffectDialog
          item={prompt.item}
          onClose={() => setPrompt(null)}
          onSend={async (effect) => {
            const r = await client.act(prompt.item.runId, { kind: "retry", effect });
            if (r.ok) {
              toast.success("Checking first, then retrying", {
                description: `Under the same key: ${effect}`,
              });
              setPrompt(null);
            } else toast.error("Not retried", { description: r.error });
          }}
        />
      )}

      {prompt?.kind === "connect" && (
        <ConnectDialog
          item={prompt.item}
          onClose={() => setPrompt(null)}
          onCheck={async () => {
            const r = await client.act(prompt.item.runId, { kind: "retry" });
            if (r.ok) {
              toast.success("Checking the connections again", {
                description: "The run continues once every connection it needs is there.",
              });
              setPrompt(null);
            } else toast.error("Not checked", { description: r.error });
          }}
        />
      )}

      {prompt && prompt.kind !== "retry_effect" && prompt.kind !== "connect" && (
        <PromptDialog
          prompt={prompt}
          onClose={() => setPrompt(null)}
          onSend={async (text) => {
            if (prompt.kind === "request_changes" || prompt.kind === "reject") {
              const input = rowDecisionInput(prompt.item, { decision: prompt.kind, comment: text });
              if (!input) return;
              const d = await client.decide(input);
              if (d.ok) {
                toast.success(
                  prompt.kind === "reject"
                    ? "Rejected; the run has ended"
                    : "Sent back to the agent",
                );
                setPrompt(null);
              } else toast.error("Not recorded", { description: d.error });
              return;
            }
            const r = await client.act(
              prompt.item.runId,
              prompt.kind === "answer"
                ? { kind: "answer", text, questionId: prompt.item.question?.questionId }
                : { kind: "guide", text },
            );
            if (r.ok) {
              toast.success(
                prompt.kind === "answer"
                  ? "Answer sent; the run resumes"
                  : "Guidance sent: one more attempt",
              );
              setPrompt(null);
            } else toast.error(r.error);
          }}
        />
      )}
    </div>
  );
}

type RowProps = {
  item: InboxItem;
  me: Principal;
  people: Map<string, Principal>;
  now: number;
  active: boolean;
  selected: boolean;
  onFocus: () => void;
  onToggle: () => void;
  onApprove: () => void;
  onOpen: () => void;
  onAction: () => void;
  /** The client can carry out the row's main action */
  canAct: boolean;
  /** The client could, but not for this viewer's role or on this node: the button isn't shown */
  hideAction?: boolean;
  /** Agent-run approvals: request changes or reject from the row, with a comment */
  onSendBack: (kind: "request_changes" | "reject") => void;
  /** Agent-run approvals: what the server lets this viewer do, each with its reason when not */
  decisions?: Record<"approve" | "request_changes" | "reject", Availability>;
  /** Agent-run questions: whether this viewer is the one asked */
  answer?: Availability;
  ref: (el: HTMLLIElement | null) => void;
};

const ICON: Record<InboxItem["section"], { glyph: string; s: SemanticState }> = {
  approvals: { glyph: "●", s: "waiting" },
  stale: { glyph: "↻", s: "stale" },
  questions: { glyph: "?", s: "running" },
  overrides: { glyph: "⚑", s: "waiting" },
  inconclusive: { glyph: "?", s: "waiting" },
  blocked: { glyph: "✕", s: "blocked" },
};

const CONNECTION: Record<ConnectionState, string> = {
  live: "live",
  connecting: "connecting",
  reconnecting: "reconnecting",
  offline: "offline",
};

const RUN_HERE: ReadonlySet<string> = new Set(["guide", "rerun_gate", "reroute", "retry"]);

/** Gate asks open on the Gates tab; everything else on the decision view. */
function tabFor(item: InboxItem): "gates" | "decision" {
  return item.section === "inconclusive" || item.section === "overrides" || item.gate
    ? "gates"
    : "decision";
}

/** Can this client carry out the row's main action? Rows whose action it can't do are disabled. */
function actionAllowed(
  item: InboxItem,
  actions: ReadonlySet<RunAction["kind"]>,
  decide: boolean,
): boolean {
  switch (item.section) {
    case "approvals":
      return decide;
    case "stale":
      return true;
    case "questions":
      return actions.has("answer");
    case "overrides":
    case "inconclusive":
      return actions.has("rerun_gate");
    case "blocked": {
      if (!item.blocked) return false;
      // guide, rerun_gate, reroute and retry run here, and connect is a retry once the server is
      // connected (P2-24); any other action opens the run
      const action = BLOCKED[item.blocked.reason].action.id;
      const id = action === "connect" ? "retry" : action;
      return !RUN_HERE.has(id) || actions.has(id as RunAction["kind"]);
    }
  }
}

function InboxRow({
  item,
  me,
  people,
  now,
  active,
  selected,
  onFocus,
  onToggle,
  onApprove,
  onOpen,
  onAction,
  canAct,
  hideAction = false,
  onSendBack,
  decisions,
  answer,
  ref,
}: RowProps) {
  // On an agent run's row the server says whether the viewer may decide (and why not)
  const hasAction = (id: "approve" | "request_changes" | "reject") =>
    item.actions?.some((a) => a.id === id) ?? false;
  const available = (["approve", "request_changes", "reject"] as const)
    .filter(hasAction)
    .map((id) => decisions?.[id]);
  const mine = decisions
    ? item.mine || available.some((a) => a?.enabled)
    : item.assigneeIds.includes(me.id);
  const channel = webChannelRestriction(item.approval?.friction?.channels);
  const refused = available.find((a) => a?.enabled === false);
  const cant = channel ?? (!mine && refused?.enabled === false ? refused.reason : undefined);
  const icon =
    item.section === "blocked" && item.blocked
      ? { glyph: BLOCKED[item.blocked.reason].glyph, s: "blocked" as const }
      : ICON[item.section];
  const riskState: SemanticState =
    item.risk === "high" ? "fail" : item.risk === "medium" ? "waiting" : "pass";
  const others = item.assigneeIds
    .filter((id) => id !== me.id)
    .map((id) => people.get(id)?.handle ?? id);
  const oneClick = !reviewInRun(item);
  return (
    <li
      ref={ref}
      className="sf-row"
      data-active={active || undefined}
      data-selected={selected || undefined}
      onFocus={onFocus}
    >
      <Checkbox
        aria-label={`Select ${item.title}`}
        checked={selected}
        onChange={onToggle}
        className="sf-row__check"
      />
      <span
        className="sf-row__icon sf-s"
        data-s={item.section === "approvals" ? riskState : icon.s}
        aria-hidden="true"
      >
        {icon.glyph}
      </span>
      <div className="sf-row__body">
        <Link
          to="/runs/$runId"
          params={{ runId: item.runId }}
          search={{ tab: tabFor(item) }}
          className="sf-row__title"
        >
          {item.section === "questions" && item.question ? `“${item.question.text}”` : item.title}
        </Link>
        <div className="sf-row__meta">
          <code>
            {item.template.name} v{item.template.version}
          </code>
          {item.section === "approvals" && (
            <>
              <RiskBadge risk={item.risk} />
              <StageRail stages={item.stages} />
              <GateSummary gates={item.gates} />
              <span className="sf-mono">
                {money(item.costUsd)} · {minutes(item.agentMinutes)}
              </span>
              {item.quorum && item.quorum.need > 1 && (
                <span>
                  {item.quorum.need} of {"{"}
                  {item.quorum.group}
                  {"}"} ·{" "}
                  {mine
                    ? `you + ${Math.max(0, item.quorum.need - item.quorum.have - 1)} more`
                    : `${item.quorum.have}/${item.quorum.need}`}
                </span>
              )}
              {item.escalateAt && <span>escalates {relative(item.escalateAt, now)}</span>}
              {!mine && <span className="sf-muted">for {others.join(", ") || "others"}</span>}
              {item.approval?.plan && <span>plan review</span>}
              {item.why && item.approval && <span className="sf-muted">{item.why}</span>}
              {cant && (
                <span className="sf-s" data-s="waiting" data-cant-decide>
                  You can't decide this: {cant}
                </span>
              )}
            </>
          )}
          {item.section === "stale" && item.interdiff && (
            <>
              <span className="sf-s" data-s="stale">
                your approval went stale: {item.interdiff.why}
              </span>
              <span className="sf-mono">
                +{item.interdiff.added} −{item.interdiff.removed} in{" "}
                {plural(item.interdiff.files, "file")}
              </span>
            </>
          )}
          {(item.section === "inconclusive" || item.section === "overrides") && item.gate && (
            <>
              <code className="sf-s" data-s="waiting">
                {item.gate.name}: {item.gate.result}
              </code>
              <span>{item.gate.summary}</span>
              {item.why && <span className="sf-muted">{item.why}</span>}
            </>
          )}
          {item.section === "questions" && item.question && (
            <span>
              {item.title} · asked {relative(item.question.askedAt, now)} · run is waiting
            </span>
          )}
          {item.section === "blocked" && item.blocked && (
            <>
              <code className="sf-s" data-s="blocked">
                {item.blocked.reason}
              </code>
              <span>{item.blocked.detail}</span>
              <span className="sf-muted">
                owner{" "}
                {mine ? "you" : (people.get(item.blocked.ownerId)?.handle ?? item.blocked.ownerId)}
              </span>
            </>
          )}
        </div>
      </div>
      <div className="sf-row__actions">
        {item.section === "approvals" &&
          !channel &&
          !hideAction &&
          (!decisions || hasAction("approve")) && (
            <Button
              size="sm"
              variant={oneClick && mine && canAct ? "primary" : "secondary"}
              onClick={onApprove}
              disabled={(decisions ? !decisions.approve.enabled : !mine) || !canAct}
              title={canAct ? undefined : NOT_AVAILABLE}
            >
              {item.approval?.plan ? "Review plan" : oneClick ? "Approve" : "Decide"} <Kbd>A</Kbd>
            </Button>
          )}
        {item.section === "approvals" &&
          decisions &&
          !channel &&
          (["request_changes", "reject"] as const).filter(hasAction).map((id) => {
            const decision = decisions[id];
            return (
              <Button
                key={id}
                size="sm"
                variant={id === "reject" ? "ghost" : "secondary"}
                onClick={() => onSendBack(id)}
                disabled={!decision.enabled}
                title={decision.enabled ? undefined : decision.reason}
              >
                {id === "reject" ? "Reject" : "Request changes"}
              </Button>
            );
          })}
        {item.section === "stale" && (
          <Button size="sm" variant="secondary" onClick={onAction}>
            Review interdiff
          </Button>
        )}
        {item.section === "questions" && (
          <Button
            size="sm"
            variant="secondary"
            onClick={onAction}
            disabled={answer ? !answer.enabled : !mine || !canAct}
            title={answer && !answer.enabled ? answer.reason : undefined}
          >
            Answer
          </Button>
        )}
        {(item.section === "inconclusive" || item.section === "overrides") && !hideAction && (
          <Button size="sm" variant="secondary" onClick={onAction} disabled={!canAct}>
            Re-run gate
          </Button>
        )}
        {item.section === "blocked" && item.blocked && !hideAction && (
          <Button size="sm" variant="secondary" onClick={onAction} disabled={!mine || !canAct}>
            {BLOCKED[item.blocked.reason].action.label}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onOpen}>
          {item.approval &&
          item.actions?.find((action) => action.id === "open")?.label === "Withdraw request"
            ? "Withdraw request"
            : "Open"}{" "}
          <Kbd>O</Kbd>
        </Button>
      </div>
    </li>
  );
}

/**
 * Retry an effect whose outcome is unknown (ADR-0018): what happened, the effect's key, what the
 * retry does and the duplicate it can't rule out. The key isn't on the Inbox row; it comes from
 * the run, fetched when the dialog opens, and the dialog sends exactly that key. If the run can't
 * be fetched, or has moved off this block, there is no key and the button stays disabled.
 */
function RetryEffectDialog({
  item,
  onClose,
  onSend,
}: {
  item: InboxItem;
  onClose: () => void;
  onSend: (effect: string) => void;
}) {
  const { client } = useFactory();
  const [effect, setEffect] = useState<EffectKey>({ state: "loading" });
  useEffect(() => {
    let alive = true;
    client.getRun(item.runId).then(
      (run) => alive && setEffect(effectKeyOf(run)),
      () => alive && setEffect(effectKeyOf(undefined, true)),
    );
    return () => {
      alive = false;
    };
  }, [client, item.runId]);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Check, then retry"
      description={`${item.title}: ${item.blocked?.detail ?? ""}`}
      footer={<RetryEffectFooter effect={effect} onClose={onClose} onSend={onSend} />}
    >
      <RetryEffectBody effect={effect} />
    </Dialog>
  );
}

type TextPrompt = Exclude<NonNullable<Prompt>, { kind: "retry_effect" | "connect" }>;

const PROMPT: Record<
  TextPrompt["kind"],
  { title: string; label: string; hint: string; send: string; min: number }
> = {
  answer: {
    title: "Answer the agent",
    label: "Your answer",
    hint: "It's recorded with the run, so the question isn't asked again.",
    send: "Send answer",
    min: 1,
  },
  guide: {
    title: "Guide the next attempt",
    label: "What should the agent try?",
    hint: "Goes to the agent as one more attempt, in a fresh sandbox.",
    send: "Send guidance",
    min: 1,
  },
  request_changes: {
    title: "Request changes",
    label: "What should change?",
    hint: "Goes to the agent, which works on a new version. It comes back to you when it's ready.",
    send: "Send back to the agent",
    min: 1,
  },
  reject: {
    title: "Reject",
    label: "Why are you rejecting it?",
    hint: "Ends the run; nothing is merged.",
    send: "Reject and end the run",
    min: MIN_REASON,
  },
};

function PromptDialog({
  prompt,
  onClose,
  onSend,
}: {
  prompt: TextPrompt;
  onClose: () => void;
  onSend: (text: string) => void;
}) {
  const [text, setText] = useState("");
  const p = PROMPT[prompt.kind];
  const ready = text.trim().length >= p.min;
  const binds = prompt.item.approval?.bindsTo ?? [];
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={p.title}
      description={
        prompt.kind === "answer"
          ? prompt.item.question?.text
          : prompt.kind === "guide"
            ? `${prompt.item.title}: ${prompt.item.blocked?.detail ?? ""}`
            : `${prompt.item.title} · binds to ${binds.map((b) => `${b.name} ${b.hash.slice(7, 17)}`).join(", ")}`
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={prompt.kind === "reject" ? "destructive" : "primary"}
            disabled={!ready}
            onClick={() => onSend(text.trim())}
          >
            {p.send}
          </Button>
        </>
      }
    >
      {prompt.kind === "answer" && (prompt.item.question?.options?.length ?? 0) > 0 && (
        <fieldset className="sf-row-actions sf-options">
          <legend className="sf-sr">Suggested answers</legend>
          {prompt.item.question?.options?.map((o) => (
            <Button key={o} size="sm" variant="secondary" onClick={() => setText(o)}>
              {o}
            </Button>
          ))}
        </fieldset>
      )}
      {prompt.kind === "reject" ? (
        <ReasonInput
          label={p.label}
          hint={p.hint}
          value={text}
          onChange={setText}
          min={p.min}
          onSubmitShortcut={onSend}
        />
      ) : (
        <TextArea
          label={p.label}
          hint={p.hint}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onSubmitShortcut={(v) => v.trim().length >= p.min && onSend(v.trim())}
          minRows={3}
          data-autofocus
        />
      )}
    </Dialog>
  );
}

/**
 * Runs in the states Wave 8 added, which need no decision here: a stalled run (the factory runs
 * it again when a worker is free), a merge in the merge queue, post-merge CI being watched, and a
 * rollback whose revert pull request waits for review on the forge.
 */
function Watching({ runs, now }: { runs: RunSummary[]; now: number }) {
  return (
    <section className="sf-inbox__section sf-inbox__watching" aria-labelledby="sec-watching">
      <h2 id="sec-watching" className="sf-h sf-inbox__sechead">
        Moving on its own · {runs.length}
      </h2>
      <ul className="sf-inbox__list">
        {runs.map((r) => {
          const phase = phaseOf(r);
          if (!phase) return null;
          return (
            <li key={r.id} className="sf-row" data-phase-row={phase.kind}>
              <span className="sf-row__icon sf-s" data-s={phase.s} aria-hidden="true">
                {phase.kind === "rolling_back" ? "↶" : phase.kind === "stalled" ? "⏸" : "●"}
              </span>
              <div className="sf-row__body">
                <Link to="/runs/$runId" params={{ runId: r.id }} className="sf-row__title">
                  {r.title}
                </Link>
                <div className="sf-row__meta">
                  <code>
                    {r.template.name} v{r.template.version}
                  </code>
                  <RunStateBadge state={r.state} phase={phase} />
                  <span>{phase.headline}</span>
                  {phase.detail && <span className="sf-muted">{phase.detail}</span>}
                  <span className="sf-muted">{relative(r.updatedAt, now)}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Recently failed or rolled-back runs so failures never disappear silently into the Finished column.
 */
function RecentFailures({ runs, now }: { runs: RunSummary[]; now: number }) {
  return (
    <section className="sf-inbox__section sf-inbox__failures" aria-labelledby="sec-failures">
      <h2 id="sec-failures" className="sf-h sf-inbox__sechead">
        Failed runs · {runs.length}
      </h2>
      <ul className="sf-inbox__list">
        {runs.map((r) => (
          <li key={r.id} className="sf-row sf-row--failure" data-failed-row={r.id}>
            <span className="sf-row__icon sf-s" data-s="fail" aria-hidden="true">
              ✕
            </span>
            <div className="sf-row__body">
              <Link to="/runs/$runId" params={{ runId: r.id }} className="sf-row__title">
                {r.title}
              </Link>
              <div className="sf-row__meta">
                <code>
                  {r.template.name} v{r.template.version}
                </code>
                <RunStateBadge state={r.state} />
                {r.statusDetail && <span>{r.statusDetail}</span>}
                <GateSummary gates={r.gates} />
                <span className="sf-muted">{relative(r.updatedAt, now)}</span>
              </div>
            </div>
            <div className="sf-row__actions">
              <Link to="/runs/$runId" params={{ runId: r.id }} className="sf-link">
                Inspect failure →
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
