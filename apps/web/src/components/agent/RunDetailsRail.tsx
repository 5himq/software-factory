/**
 * Complementary "Run details" metadata rail (modeled on the Agentrail execution detail sidebar):
 * calm, scannable vertical key-value card keeping run metadata out of the main narrative flow.
 */
import { minutes, money, relative } from "../../lib/format.ts";
import { short } from "../../model/events.ts";
import { limitsLine } from "../../model/limits.ts";
import { safeHref } from "../../model/links.ts";
import type { Principal, RunDetail } from "../../model/types.ts";

export function RunDetailsRail({
  run,
  people,
  now = Date.now(),
  onOpenLimits,
}: {
  run: RunDetail;
  people: ReadonlyMap<string, Pick<Principal, "id" | "name">>;
  now?: number;
  onOpenLimits?: () => void;
}) {
  const limits = limitsLine(run);
  const fallbackRef =
    run.workItem.ref && run.workItem.ref !== run.workItem.id && !run.workItem.ref.startsWith("w_")
      ? run.workItem.ref
      : undefined;
  const repo =
    run.artifact?.repo ??
    run.request?.repo ??
    run.workItem.repo ??
    run.versions?.find((v) => v.repo)?.repo ??
    run.artifactViews?.find((a) => a.git?.repo)?.git?.repo ??
    fallbackRef;
  const requester = people.get(run.requesterId)?.name ?? run.requesterId;
  const attemptsCount = run.attempts.length || run.stageRuns?.length || 0;

  return (
    <aside className="sf-railcard" aria-label="Run details">
      <h3 className="sf-railcard__title">Run details</h3>
      <dl className="sf-railcard__list">
        <div className="sf-railcard__row">
          <dt>Workflow</dt>
          <dd>
            <code>
              {run.template.name} v{run.template.version}
            </code>
          </dd>
        </div>

        {repo && (
          <div className="sf-railcard__row">
            <dt>Repository</dt>
            <dd>
              {safeHref(run.artifact?.pr?.url) ? (
                <a href={safeHref(run.artifact?.pr?.url)} target="_blank" rel="noreferrer">
                  {repo}
                </a>
              ) : (
                <code>{repo}</code>
              )}
            </dd>
          </div>
        )}

        {run.artifact && (
          <div className="sf-railcard__row">
            <dt>Artifact</dt>
            <dd>
              <code>{short(run.artifact.hash)}</code>
              <span className="sf-muted"> · v{run.artifact.version}</span>
            </dd>
          </div>
        )}

        <div className="sf-railcard__row">
          <dt>Updated</dt>
          <dd>{relative(run.updatedAt, now)}</dd>
        </div>

        <div className="sf-railcard__row">
          <dt>Duration</dt>
          <dd className="sf-mono">
            {run.verifyOnly
              ? `${minutes(run.wallMinutes)} wall`
              : `${minutes(run.agentMinutes)} agent · ${minutes(run.wallMinutes)} wall`}
          </dd>
        </div>

        <div className="sf-railcard__row">
          <dt>Cost</dt>
          <dd className="sf-mono">{money(run.costUsd)}</dd>
        </div>

        {attemptsCount > 0 && (
          <div className="sf-railcard__row">
            <dt>Attempts</dt>
            <dd className="sf-mono">{attemptsCount}</dd>
          </div>
        )}

        {!run.verifyOnly && (
          <div className="sf-railcard__row">
            <dt>Requested by</dt>
            <dd>{requester}</dd>
          </div>
        )}

        {limits && (
          <div className="sf-railcard__row">
            <dt>Limits</dt>
            <dd>
              {onOpenLimits ? (
                <button
                  type="button"
                  className="sf-linkish sf-s"
                  data-s={
                    limits.state === "over"
                      ? "fail"
                      : limits.state === "near"
                        ? "waiting"
                        : "neutral"
                  }
                  onClick={onOpenLimits}
                >
                  {limits.text}
                </button>
              ) : (
                <span
                  className="sf-s"
                  data-s={
                    limits.state === "over"
                      ? "fail"
                      : limits.state === "near"
                        ? "waiting"
                        : "neutral"
                  }
                >
                  {limits.text}
                </span>
              )}
            </dd>
          </div>
        )}
      </dl>
    </aside>
  );
}
