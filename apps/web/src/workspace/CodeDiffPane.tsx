/**
 * A run's change: its files, the code, and the diff in three forms. Comments go on lines; they
 * wait in a list until the whole batch is sent to the agent.
 */
import type { DaemonPtySessionView } from "@agentrail/contracts";
import { Fragment, type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { Hash } from "../components/bits.tsx";
import { Button } from "../components/ui/button.tsx";
import { EmptyState } from "../components/ui/empty-state.tsx";
import { SegmentedControl } from "../components/ui/segmented-control.tsx";
import { toast } from "../components/ui/toaster.tsx";
import { type TreeNode, TreeView } from "../components/ui/tree-view.tsx";
import type { Capabilities, FactoryClient } from "../data/client.ts";
import { useCaps, useFactory, useRun, useRuns } from "../data/react.tsx";
import { safeHref } from "../model/links.ts";
import type { FileChange, RunDetail } from "../model/types.ts";
import {
  anchorOf,
  compareAttempts,
  type DiffAnnotationDraft,
  type DiffLine,
  diffLinesOf,
  draftsAt,
  type FileComparison,
  type FileNode,
  type FileVerdict,
  fileTree,
  highlight,
  interdiffStat,
  MAX_BODY,
  newSide,
  putDraft,
  type Side,
  sideBySide,
  toDiffLineComments,
  toGuidance,
  toPlanComments,
} from "./diff-model.ts";
import { sendFrame, type WorkspaceHost } from "./host.ts";

type View = "unified" | "side" | "interdiff" | "code";
const VIEWS: { value: View; label: string }[] = [
  { value: "unified", label: "Unified" },
  { value: "side", label: "Side by side" },
  { value: "interdiff", label: "Interdiff" },
  { value: "code", label: "Code" },
];

/** Where a batch goes, the most binding way first. */
export type Destination =
  | { kind: "request_changes"; hint: string }
  | { kind: "guide"; hint: string }
  | { kind: "session"; session: DaemonPtySessionView; hint: string }
  | { kind: "none"; hint: string };

export function destinationFor(
  run: RunDetail,
  caps: Pick<Capabilities, "decide" | "actions">,
  session?: DaemonPtySessionView,
): Destination {
  const open = run.approvalViews?.findLast((a) => a.status === "open");
  const decides = open ? open.viewer.canDecide : run.state === "awaiting_approval";
  if (caps.decide && run.artifact && decides)
    return {
      kind: "request_changes",
      hint: "Will be sent as a request for changes on this version.",
    };
  if (session && session.status !== "exited")
    return {
      kind: "session",
      session,
      hint: `Will be sent to ${session.title} as its next prompt.`,
    };
  if (caps.actions.has("guide"))
    return { kind: "guide", hint: "Will be sent to the run as guidance." };
  return { kind: "none", hint: "You can't send comments to this run." };
}

export async function sendAnnotations(input: {
  client: Pick<FactoryClient, "decide" | "act">;
  host?: WorkspaceHost;
  run: RunDetail;
  drafts: readonly DiffAnnotationDraft[];
  to: Destination;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { client, host, run, drafts, to } = input;
  const batch = toDiffLineComments(drafts);
  if (!batch.ok) return batch;
  const { comments } = batch;
  if (comments.length === 0) return { ok: false, error: "There is nothing to send" };
  const text = toGuidance(comments, drafts);
  if (to.kind === "session")
    return host
      ? sendFrame(host, { kind: "queue_prompt", sessionId: to.session.id, prompt: text })
      : { ok: false, error: "The session is gone" };
  if (to.kind === "guide") return client.act(run.id, { kind: "guide", text });
  if (to.kind === "none" || !run.artifact) return { ok: false, error: to.hint };
  const open = run.approvalViews?.findLast((a) => a.status === "open");
  return client.decide({
    runId: run.id,
    decision: "request_changes",
    artifactHash: run.artifact.hash,
    reason:
      comments.length === 1
        ? "Changes requested in a comment on the diff."
        : `Changes requested in ${comments.length} comments on the diff.`,
    comments: toPlanComments(comments),
    ...(open ? { approvalId: open.approvalId, bindsTo: open.bindsTo } : {}),
  });
}

export type CodeDiffPaneProps = {
  run: RunDetail;
  drafts: readonly DiffAnnotationDraft[];
  onDrafts: (drafts: DiffAnnotationDraft[]) => void;
  host?: WorkspaceHost;
  /** The session working on this run, when there is one on this computer. */
  session?: DaemonPtySessionView;
  selectedPath?: string;
  initialView?: View;
};

export function CodeDiffPane({
  run,
  drafts,
  onDrafts,
  host,
  session,
  selectedPath,
  initialView = "unified",
}: CodeDiffPaneProps) {
  const { client } = useFactory();
  const caps = useCaps(run.requesterId);
  const [view, setView] = useState<View>(initialView);
  const [path, setPath] = useState(selectedPath ?? run.files[0]?.path);
  const [composing, setComposing] = useState<DiffAnnotationDraft>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (selectedPath) setPath(selectedPath);
  }, [selectedPath]);

  const file = run.files.find((f) => f.path === path) ?? run.files[0];
  const hash = run.artifact?.hash;
  const to = destinationFor(run, caps, session);
  const older = drafts.filter((d) => d.artifactHash && d.artifactHash !== hash).length;

  // Seeing a file's lines is seeing this version's diff, as on the run's own page
  const seen = file?.diff !== undefined;
  useEffect(() => {
    if (hash && seen) void client.recordDiffViewed(run.id, hash);
  }, [client, run.id, hash, seen]);

  const send = async () => {
    setBusy(true);
    const result = await sendAnnotations({ client, run, drafts, to, ...(host ? { host } : {}) });
    setBusy(false);
    if (!result.ok) {
      toast.error("The comments were not sent", { description: result.error });
      return;
    }
    toast.success(drafts.length === 1 ? "Comment sent" : `${drafts.length} comments sent`);
    onDrafts([]);
    setComposing(undefined);
  };

  const comments: LineComments = {
    drafts,
    composing,
    onStart(filePath, line, anchor, extend) {
      const same = composing?.path === filePath && composing.side === anchor.side;
      if (extend && composing && same) {
        const [from, until] = [
          Math.min(composing.line, anchor.line),
          Math.max(composing.endLine ?? composing.line, anchor.line),
        ];
        setComposing({ ...composing, line: from, endLine: until });
        return;
      }
      setComposing({
        id: crypto.randomUUID(),
        path: filePath,
        ...anchor,
        body: "",
        snippet: line.text,
        ...(hash ? { artifactHash: hash } : {}),
      });
    },
    onEdit: setComposing,
    onCancel: () => setComposing(undefined),
    onSave(draft) {
      onDrafts(putDraft(drafts, draft));
      setComposing(undefined);
    },
  };

  return (
    <section className="ws-code" aria-label={`Changes in ${run.title}`}>
      <header className="ws-session__bar">
        <SegmentedControl<View>
          size="sm"
          options={VIEWS}
          value={view}
          onChange={setView}
          aria-label="Diff view"
        />
        {hash && <Hash value={hash} />}
        <span className="ws-grow" />
        {drafts.length > 0 && (
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDrafts([])}>
              Discard
            </Button>
            <Button
              size="sm"
              disabled={busy || to.kind === "none"}
              title={to.hint}
              onClick={() => void send()}
            >
              {`Send ${drafts.length} ${drafts.length === 1 ? "annotation" : "annotations"} to Agent`}
            </Button>
          </>
        )}
      </header>
      {drafts.length > 0 && (
        <p className="ws-code__note" role="status">
          {to.hint}
          {older > 0 &&
            ` ${older} ${older === 1 ? "was" : "were"} written on an earlier version; the lines may have moved.`}
        </p>
      )}
      <div className="ws-code__body">
        {run.files.length > 0 && (
          <FileTree files={run.files} drafts={drafts} selected={file?.path} onSelect={setPath} />
        )}
        <div className="ws-code__main">
          {view === "interdiff" ? (
            <Interdiff run={run} />
          ) : !file ? (
            <EmptyState bare title="No changed files" text="This run lists none." />
          ) : file.diff === undefined ? (
            <NoLines run={run} file={file} />
          ) : view === "side" ? (
            <SideBySide file={file} comments={comments} />
          ) : (
            <Unified file={file} comments={comments} code={view === "code"} />
          )}
        </div>
      </div>
    </section>
  );
}

function NoLines({ run, file }: { run: RunDetail; file: FileChange }) {
  const href = safeHref(run.versions?.find((v) => v.prUrl)?.prUrl);
  return (
    <EmptyState
      bare
      title={`${file.path}: +${file.added} −${file.removed}`}
      text="This server sends the list of changed files without their lines, so there is nothing to comment on here."
      action={
        href ? (
          <a className="ws-link" href={href} target="_blank" rel="noreferrer">
            Read the diff on the pull request
          </a>
        ) : undefined
      }
    />
  );
}

function FileTree({
  files,
  drafts,
  selected,
  onSelect,
}: {
  files: readonly FileChange[];
  drafts: readonly DiffAnnotationDraft[];
  selected?: string;
  onSelect: (path: string) => void;
}) {
  const { items, folders } = useMemo(() => {
    const open: string[] = [];
    const item = ({ id, label, children, file }: FileNode): TreeNode => {
      if (children) {
        open.push(id);
        return { id, label, children: children.map(item) };
      }
      const n = drafts.filter((d) => d.path === id).length;
      return {
        id,
        label,
        meta: (
          <span className="ws-count">
            {n > 0 && <b title={`${n} comments`}>{n}</b>} +{file?.added ?? 0} −{file?.removed ?? 0}
          </span>
        ),
      };
    };
    return { items: fileTree(files).map(item), folders: open };
  }, [files, drafts]);
  return (
    <nav className="ws-code__files" aria-label="Changed files">
      <TreeView
        key={folders.join("\n")}
        items={items}
        defaultExpanded={folders}
        selected={selected ?? null}
        onSelect={(id, node) => {
          if (!node.children) onSelect(id);
        }}
        aria-label="Changed files"
      />
    </nav>
  );
}

// ---- lines ------------------------------------------------------------------------------

type Anchor = { side: Side; line: number };
type LineComments = {
  drafts: readonly DiffAnnotationDraft[];
  composing?: DiffAnnotationDraft;
  /** `extend`: Shift was held, so the comment grows to this line. */
  onStart: (path: string, line: DiffLine, anchor: Anchor, extend: boolean) => void;
  onEdit: (draft: DiffAnnotationDraft) => void;
  onCancel: () => void;
  onSave: (draft: DiffAnnotationDraft) => void;
};

function Code({ text }: { text: string }) {
  return (
    <code>
      {highlight(text).map((t, i) =>
        t.kind === "text" ? (
          t.text
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a line's tokens have only their place
          <span key={i} data-token={t.kind}>
            {t.text}
          </span>
        ),
      )}
      {text === "" && " "}
    </code>
  );
}

/** One side of one line. The number is the button; a click on the code does the same. */
function Line({
  path,
  line,
  anchor,
  numbers,
  comments,
}: {
  path: string;
  line: DiffLine;
  anchor?: Anchor;
  numbers: ReactNode;
  comments: LineComments;
}) {
  const start = (extend: boolean) => anchor && comments.onStart(path, line, anchor, extend);
  const { composing } = comments;
  const covered =
    anchor !== undefined &&
    composing?.path === path &&
    composing.side === anchor.side &&
    anchor.line >= composing.line &&
    anchor.line <= (composing.endLine ?? composing.line);
  return (
    <div className="ws-line" data-kind={line.kind} data-covered={covered || undefined}>
      {anchor ? (
        <button
          type="button"
          className="ws-line__no"
          aria-label={`Comment on ${anchor.side === "old" ? "removed " : ""}line ${anchor.line}`}
          onClick={(e) => start(e.shiftKey)}
        >
          {numbers}
        </button>
      ) : (
        <span className="ws-line__no" />
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the button before it is for the keyboard */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: as above */}
      <span
        className="ws-line__code"
        onClick={(e) => {
          // Selecting text to copy is not asking to comment
          if (e.shiftKey || window.getSelection()?.isCollapsed !== false) start(e.shiftKey);
        }}
      >
        <Code text={line.text} />
      </span>
    </div>
  );
}

/** The comments under a line, and the box to write one. */
function Notes({
  path,
  anchor,
  comments,
}: {
  path: string;
  anchor?: Anchor;
  comments: LineComments;
}) {
  if (!anchor) return null;
  const { composing } = comments;
  const here = draftsAt(comments.drafts, path, anchor).filter((d) => d.id !== composing?.id);
  const writing = composing && draftsAt([composing], path, anchor).length > 0;
  if (here.length === 0 && !writing) return null;
  return (
    <div className="ws-notes">
      {here.map((draft) => (
        <div key={draft.id} className="ws-note">
          <p>{draft.body}</p>
          <div className="ws-note__actions">
            <Button size="sm" variant="ghost" onClick={() => comments.onEdit(draft)}>
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => comments.onSave({ ...draft, body: "" })}
            >
              Remove
            </Button>
          </div>
        </div>
      ))}
      {writing && <Composer draft={composing} comments={comments} />}
    </div>
  );
}

function Composer({ draft, comments }: { draft: DiffAnnotationDraft; comments: LineComments }) {
  const id = useId();
  const [body, setBody] = useState(draft.body);
  const save = () => {
    if (body.trim()) comments.onSave({ ...draft, body });
  };
  const lines = draft.endLine ? `lines ${draft.line} to ${draft.endLine}` : `line ${draft.line}`;
  return (
    <form
      className="ws-note"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label htmlFor={id}>
        Comment on {draft.side === "old" ? "removed " : ""}
        {lines}
      </label>
      <textarea
        id={id}
        // It opens because the person clicked a line to write there
        // biome-ignore lint/a11y/noAutofocus: as above
        autoFocus
        rows={2}
        maxLength={MAX_BODY}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") comments.onCancel();
          else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
        }}
      />
      <div className="ws-note__actions">
        <span className="sf-muted">Shift-click another line to cover several.</span>
        <Button size="sm" variant="ghost" type="button" onClick={comments.onCancel}>
          Cancel
        </Button>
        <Button size="sm" type="submit" disabled={!body.trim()}>
          Add annotation
        </Button>
      </div>
    </form>
  );
}

export function Unified({
  file,
  comments,
  code = false,
}: {
  file: FileChange;
  comments: LineComments;
  /** The new code only, without markers for what changed. */
  code?: boolean;
}) {
  const lines = useMemo(() => {
    const all = diffLinesOf(file.diff ?? "");
    return code ? newSide(all) : all;
  }, [file.diff, code]);
  return (
    <figure className="ws-diff" data-view={code ? "code" : "unified"}>
      <figcaption>
        {file.path}
        {code && <span className="sf-muted"> Read-only, and only the parts the diff shows.</span>}
      </figcaption>
      {lines.map((line, i) => {
        const key = `${line.kind}${line.old ?? ""}:${line.new ?? ""}:${i}`;
        if (line.kind === "hunk")
          return (
            <div key={key} className="ws-hunk">
              {line.text}
            </div>
          );
        const anchor = anchorOf(line);
        return (
          <Fragment key={key}>
            <Line
              path={file.path}
              line={line}
              anchor={anchor}
              comments={comments}
              numbers={
                code ? (
                  <span>{line.new}</span>
                ) : (
                  <>
                    <span>{line.old}</span>
                    <span>{line.new}</span>
                  </>
                )
              }
            />
            <Notes path={file.path} anchor={anchor} comments={comments} />
          </Fragment>
        );
      })}
    </figure>
  );
}

export function SideBySide({ file, comments }: { file: FileChange; comments: LineComments }) {
  const rows = useMemo(() => sideBySide(diffLinesOf(file.diff ?? "")), [file.diff]);
  return (
    <figure className="ws-diff" data-view="side">
      <figcaption>{file.path}</figcaption>
      {rows.map(({ hunk, left, right }, i) => {
        const key = `${left?.old ?? ""}:${right?.new ?? ""}:${i}`;
        if (hunk !== undefined)
          return (
            <div key={key} className="ws-hunk">
              {hunk}
            </div>
          );
        const was = left?.old === undefined ? undefined : { side: "old" as const, line: left.old };
        const is = right && anchorOf(right);
        return (
          <Fragment key={key}>
            <div className="ws-pair">
              {left ? (
                <Line
                  path={file.path}
                  line={left}
                  anchor={was}
                  comments={comments}
                  numbers={<span>{left.old}</span>}
                />
              ) : (
                <div className="ws-line" data-kind="none" />
              )}
              {right ? (
                <Line
                  path={file.path}
                  line={right}
                  anchor={is}
                  comments={comments}
                  numbers={<span>{right.new}</span>}
                />
              ) : (
                <div className="ws-line" data-kind="none" />
              )}
            </div>
            <Notes path={file.path} anchor={was} comments={comments} />
            <Notes path={file.path} anchor={is} comments={comments} />
          </Fragment>
        );
      })}
    </figure>
  );
}

/** Lines to read only: what changed between two versions or two attempts. */
function PlainDiff({ lines }: { lines: readonly DiffLine[] }) {
  return (
    <div className="ws-diff">
      {lines.map((line, i) =>
        line.kind === "hunk" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: diff lines are positional
          <div key={i} className="ws-hunk">
            {line.text}
          </div>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: diff lines are positional
          <div key={i} className="ws-line" data-kind={line.kind}>
            <span className="ws-line__code">
              <Code text={line.text} />
            </span>
          </div>
        ),
      )}
    </div>
  );
}

function Interdiff({ run }: { run: RunDetail }) {
  const { interdiff } = run;
  if (!interdiff)
    return (
      <EmptyState
        bare
        title="Nothing to compare with"
        text="The interdiff shows what changed after someone approved an earlier version."
      />
    );
  return (
    <div className="ws-interdiff">
      <p>
        Since <Hash value={interdiff.fromHash} /> was approved: +{interdiff.added} −
        {interdiff.removed} in {interdiff.files} {interdiff.files === 1 ? "file" : "files"}.{" "}
        {interdiff.why}
      </p>
      {interdiff.diff ? (
        <PlainDiff lines={diffLinesOf(interdiff.diff)} />
      ) : (
        <p className="sf-muted">The server did not send the lines.</p>
      )}
    </div>
  );
}

// ---- two attempts -----------------------------------------------------------------------

const VERDICT: Record<FileVerdict, string> = {
  same: "Same change",
  different: "Different",
  "left-only": "Only in A",
  "right-only": "Only in B",
  unknown: "Same size; lines not sent",
};

export function ComparePane({
  left,
  right,
  onChange,
}: {
  left?: string;
  right?: string;
  onChange: (left?: string, right?: string) => void;
}) {
  const runs = useRuns();
  const withCode = (runs.data ?? []).filter((r) => !r.verifyOnly);
  const pick = (label: string, value: string | undefined, set: (id?: string) => void) => (
    <label>
      {label}
      <select value={value ?? ""} onChange={(e) => set(e.target.value || undefined)}>
        <option value="">Choose a run</option>
        {withCode.map((r) => (
          <option key={r.id} value={r.id}>
            {r.title} · {r.id}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section className="ws-code" aria-label="Compare attempts">
      <header className="ws-session__bar ws-compare__pick">
        {pick("A", left, (id) => onChange(id, right))}
        {pick("B", right, (id) => onChange(left, id))}
        <Button size="sm" variant="ghost" onClick={() => onChange(right, left)}>
          Swap
        </Button>
      </header>
      {left && right ? (
        <LoadedComparison key={`${left} ${right}`} left={left} right={right} />
      ) : (
        <EmptyState
          bare
          title="Compare two attempts"
          text="Choose two runs that worked on the same task to see where their changes differ."
        />
      )}
    </section>
  );
}

function LoadedComparison({ left, right }: { left: string; right: string }) {
  const a = useRun(left);
  const b = useRun(right);
  const problem = a.error ?? b.error;
  if (problem)
    return (
      <p className="ws-problem" role="alert">
        {problem}
      </p>
    );
  if (a.data === null || b.data === null)
    return <EmptyState bare title="Run not found" text="It may have been removed." />;
  if (!a.data || !b.data) return <p className="sf-muted ws-pad">Loading both changes…</p>;
  return <Comparison left={a.data} right={b.data} />;
}

type Attempt = Pick<RunDetail, "id" | "title" | "files" | "gates" | "costUsd">;

export function Comparison({ left, right }: { left: Attempt; right: Attempt }) {
  const { files, counts } = useMemo(
    () => compareAttempts(left.files, right.files),
    [left.files, right.files],
  );
  const summary = (attempt: Attempt, name: string) => (
    <div className="ws-attempt">
      <h3>
        {name}: {attempt.title}
      </h3>
      <p className="sf-muted">
        {attempt.files.length} {attempt.files.length === 1 ? "file" : "files"} · +
        {attempt.files.reduce((n, f) => n + f.added, 0)} −
        {attempt.files.reduce((n, f) => n + f.removed, 0)} · {attempt.gates.passed}/
        {attempt.gates.total} checks · ${attempt.costUsd.toFixed(2)}
      </p>
    </div>
  );
  return (
    <div className="ws-compare">
      <div className="ws-pair">
        {summary(left, "A")}
        {summary(right, "B")}
      </div>
      <p className="ws-pad">
        {counts.same} the same · {counts.different} different · {counts["left-only"]} only in A ·{" "}
        {counts["right-only"]} only in B{counts.unknown > 0 && ` · ${counts.unknown} unknown`}
      </p>
      {files.map((file) => (
        <ComparedFile key={file.path} file={file} />
      ))}
    </div>
  );
}

function ComparedFile({ file }: { file: FileComparison }) {
  const [between, setBetween] = useState(false);
  const stat = file.interdiff && interdiffStat(file.interdiff);
  const side = (change: FileChange | undefined, name: string) =>
    change === undefined ? (
      <p className="sf-muted ws-pad">{name} doesn't change this file.</p>
    ) : change.diff === undefined ? (
      <p className="sf-muted ws-pad">
        +{change.added} −{change.removed}. The server did not send the lines.
      </p>
    ) : (
      <PlainDiff lines={diffLinesOf(change.diff)} />
    );
  return (
    <details className="ws-compared" open={file.verdict !== "same"} data-verdict={file.verdict}>
      <summary>
        <code>{file.path}</code> <span className="ws-pill">{VERDICT[file.verdict]}</span>
      </summary>
      {file.interdiff && stat && (
        <p className="ws-pad">
          B adds {stat.added} and drops {stat.removed} of A's changed lines.{" "}
          <button type="button" className="ws-link" onClick={() => setBetween(!between)}>
            {between ? "Show both changes" : "Show only the difference"}
          </button>
        </p>
      )}
      {between && file.interdiff ? (
        <PlainDiff lines={file.interdiff} />
      ) : (
        <div className="ws-pair">
          <div>{side(file.left, "A")}</div>
          <div>{side(file.right, "B")}</div>
        </div>
      )}
    </details>
  );
}
