/**
 * "Changed since you approved" on the Decision tab: the approved version beside the current one,
 * why it changed, which files differ, and which checks ran again on the new version. Built by
 * model/since-approval.ts from what the server already sends (evidence cards per version, the
 * `approval.invalidated` events), so it works over the API, not only on fixtures.
 */
import { DiffView, Hash, Section } from "../../components/bits.tsx";
import { toast } from "../../components/ui/toaster.tsx";
import { plural } from "../../lib/format.ts";
import { short } from "../../model/events.ts";
import { safeHref } from "../../model/links.ts";
import {
  type FileDelta,
  type Recheck,
  type SinceApproval,
  shortSha,
} from "../../model/since-approval.ts";
import { semanticOfGate } from "../../model/states.ts";
import type { ArtifactVersion, GateResult, Principal } from "../../model/types.ts";
import { EvidenceLinks } from "./GatesTab.tsx";

const HOW: Record<Recheck["how"], string> = {
  ran_again: "ran again",
  reused: "reused (inputs unchanged)",
  waiting: "waiting",
  not_run: "not run",
  waived: "waived",
  new_gate: "new on this version",
  missing: "no result on this version",
};

const CHANGE: Record<FileDelta["change"], string> = {
  changed: "differs",
  added: "new in the change",
  dropped: "no longer in the change",
  same: "same diff",
  same_counts: "same line counts",
};

const RESULT_LABEL: Partial<Record<GateResult, string>> = { not_run: "not run" };

function Result({
  result,
  enforcement,
}: {
  result: GateResult;
  enforcement: Recheck["enforcement"];
}) {
  return (
    <span className="sf-s" data-s={semanticOfGate(result, enforcement)}>
      {RESULT_LABEL[result] ?? result}
    </span>
  );
}

const counts = (c?: { added: number; removed: number }) => (c ? `+${c.added} −${c.removed}` : "—");

function Revision({ v }: { v: ArtifactVersion }) {
  return (
    <>
      {v.version !== undefined && <span className="sf-muted">version {v.version} · </span>}
      <Hash value={v.hash} />
      {v.headSha && (
        <>
          {" "}
          <span className="sf-muted">head</span>{" "}
          <code title={v.headSha}>{shortSha(v.headSha)}</code>
        </>
      )}
      {v.base && (
        <>
          {" "}
          <span className="sf-muted">on</span>{" "}
          <code title={v.base.sha}>
            {v.base.ref} @ {shortSha(v.base.sha)}
          </code>
        </>
      )}
    </>
  );
}

function CopyCommand({ command }: { command: string }) {
  return (
    <div className="sf-since__command">
      <code>{command}</code>
      <button
        type="button"
        className="sf-hash__copy"
        aria-label="Copy the git command"
        onClick={() => {
          navigator.clipboard?.writeText(command).then(
            () => toast.success("Copied", { description: "Run it in a clone of the repository" }),
            () => toast.error("Couldn't copy"),
          );
        }}
      >
        ⧉
      </button>
    </div>
  );
}

/** One line: how many checks ran again, were reused, still wait, or have no result. */
export function recheckHeadline(checks: readonly Recheck[]): string {
  const n = (how: Recheck["how"]) => checks.filter((c) => c.how === how).length;
  const changed = checks.filter(
    (c) => c.before !== undefined && c.before !== c.after && c.how !== "waiting",
  ).length;
  const parts = [
    `${n("ran_again") + n("new_gate")} ran again`,
    n("reused") ? `${n("reused")} reused` : "",
    n("waiting") ? `${n("waiting")} waiting` : "",
    n("not_run") + n("missing") ? `${n("not_run") + n("missing")} without a result` : "",
    n("waived") ? `${n("waived")} waived` : "",
    changed ? `${plural(changed, "result")} changed` : "",
  ];
  return parts.filter(Boolean).join(" · ");
}

export function SinceApprovalPanel({
  since,
  people,
}: {
  since: SinceApproval;
  people: ReadonlyMap<string, Pick<Principal, "name">>;
}) {
  const names = since.approverIds.map((id) => people.get(id)?.name ?? id);
  const shown = since.files?.filter((f) => f.change !== "same" && f.change !== "same_counts") ?? [];
  const sameCounts = since.files?.filter((f) => f.change === "same_counts").length ?? 0;
  const same = since.files?.filter((f) => f.change === "same").length ?? 0;
  const compareHref = safeHref(since.compareUrl);
  return (
    <Section title={since.mine ? "Changed since you approved" : "Changed since an approval"}>
      <div className="sf-interdiff sf-since" data-change={since.change}>
        <p>
          <span className="sf-s" data-s="stale">
            ↻ {names.length > 0 ? `${names.join(", ")}'s approval` : "The approval"} of{" "}
            <code>{short(since.from.hash)}</code> no longer counts.
          </span>{" "}
          {since.why}
        </p>
        {since.note && <p className="sf-muted">{since.note}</p>}

        <dl className="sf-kv sf-kv--wide sf-since__revs">
          <dt>Approved</dt>
          <dd>
            <Revision v={since.from} />
          </dd>
          <dt>Now</dt>
          <dd>
            <Revision v={since.to} />
          </dd>
          {since.from.patchId && since.to.patchId && (
            <>
              <dt>Patch</dt>
              <dd>
                {since.samePatch
                  ? "Same patch-id: the code change itself is identical."
                  : "Different patch-id: the code change differs."}
              </dd>
            </>
          )}
        </dl>

        {since.files && !since.samePatch && (
          <div className="sf-since__files">
            <p>
              <strong>
                {since.differing === 0
                  ? "No file's line counts changed"
                  : `${plural(since.differing, "file")} differ${since.differing === 1 ? "s" : ""}`}
              </strong>
              {sameCounts > 0 && (
                <span className="sf-muted">
                  {" "}
                  · {plural(sameCounts, "file")} with the same line counts, which doesn't prove the
                  same content
                </span>
              )}
              {same > 0 && <span className="sf-muted"> · {plural(same, "file")} unchanged</span>}
            </p>
            {shown.length > 0 && (
              <div className="sf-scroll-x">
                <table className="sf-table sf-since__table">
                  <thead>
                    <tr>
                      <th scope="col">File</th>
                      <th scope="col">Approved</th>
                      <th scope="col">Now</th>
                      <th scope="col">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((f) => (
                      <tr key={f.path} data-change={f.change}>
                        <td>
                          <code>{f.path}</code>
                          {f.protected && <span className="sf-muted"> · protected</span>}
                        </td>
                        <td className="sf-mono">{counts(f.before)}</td>
                        <td className="sf-mono">{counts(f.after)}</td>
                        <td>{CHANGE[f.change]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {since.diff && <DiffView diff={since.diff} />}

        {(compareHref || since.command) && (
          <div className="sf-since__compare">
            {compareHref && (
              <p>
                <a href={compareHref} target="_blank" rel="noreferrer">
                  Compare the two heads on GitHub
                </a>
                {since.compareIncludesBase && (
                  <span className="sf-muted">
                    {" "}
                    · also shows the commits the base gained in between
                  </span>
                )}
              </p>
            )}
            {since.command && (
              <>
                <p className="sf-muted">
                  {since.compareIncludesBase
                    ? "Exactly what changed in the change itself, without the base's commits:"
                    : "Exactly what changed between the two versions:"}
                </p>
                <CopyCommand command={since.command} />
              </>
            )}
          </div>
        )}

        <div className="sf-since__checks">
          <p>
            <strong>Checks on the new version</strong>
            {since.to.headSha && (
              <span className="sf-muted">
                {" "}
                · head <code>{shortSha(since.to.headSha)}</code>
              </span>
            )}
            {since.checks.length > 0 && (
              <span className="sf-muted"> · {recheckHeadline(since.checks)}</span>
            )}
          </p>
          {since.checks.length === 0 ? (
            <p className="sf-muted">No check has a result on either version yet.</p>
          ) : (
            <div className="sf-scroll-x">
              <table className="sf-table sf-since__table">
                <thead>
                  <tr>
                    <th scope="col">Check</th>
                    <th scope="col">Approved</th>
                    <th scope="col">Now</th>
                    <th scope="col">How</th>
                  </tr>
                </thead>
                <tbody>
                  {since.checks.map((c) => (
                    <tr
                      key={c.gate}
                      data-how={c.how}
                      data-moved={
                        c.before !== undefined && c.before !== c.after && c.how !== "waiting"
                          ? "true"
                          : undefined
                      }
                    >
                      <td>
                        <code>{c.gate}</code>
                        <div className="sf-muted sf-since__summary">{c.summary}</div>
                        {c.evidence && (
                          <EvidenceLinks links={c.evidence} label={`Evidence for ${c.gate}`} />
                        )}
                      </td>
                      <td>
                        {c.before ? (
                          <Result result={c.before} enforcement={c.enforcement} />
                        ) : (
                          <span className="sf-muted">—</span>
                        )}
                      </td>
                      <td>
                        <Result result={c.after} enforcement={c.enforcement} />
                      </td>
                      <td>{HOW[c.how]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}
