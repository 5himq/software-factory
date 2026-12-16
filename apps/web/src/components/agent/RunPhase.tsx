/**
 * Where a run stands in one of the states Wave 8's engine added (stalled, verifying live,
 * rolling back, a queued merge): what is happening and what comes next, then the server's own
 * sentence, the link to look at and when the wait ends. Used in the run header, on Runs cards
 * and in the Inbox.
 */
import { relative } from "../../lib/format.ts";
import { safeHref } from "../../model/links.ts";
import type { RunPhase } from "../../model/phase.ts";

export function RunPhaseNote({
  phase,
  now = Date.now(),
  compact = false,
}: {
  phase: RunPhase;
  now?: number;
  /** One line for cards and rows: the server's sentence, else the headline */
  compact?: boolean;
}) {
  if (compact)
    return (
      <span className="sf-phase sf-phase--compact" data-phase={phase.kind}>
        <span className="sf-s" data-s={phase.s}>
          {phase.label}
        </span>{" "}
        <span className="sf-muted">{phase.detail ?? phase.headline}</span>
      </span>
    );
  return (
    <div className="sf-phase" data-phase={phase.kind} role="status">
      <p>
        <span className="sf-s" data-s={phase.s}>
          {phase.label}
        </span>{" "}
        {phase.headline}
      </p>
      {phase.detail && phase.detail !== phase.headline && (
        <p className="sf-muted" data-phase-detail>
          {phase.detail}
        </p>
      )}
      {(phase.link || phase.until !== undefined) && (
        <p className="sf-muted">
          {phase.link &&
            (safeHref(phase.link.url) ? (
              <a href={safeHref(phase.link.url)} target="_blank" rel="noreferrer">
                {phase.link.label}
              </a>
            ) : (
              phase.link.label
            ))}
          {phase.link && phase.until !== undefined && " · "}
          {phase.until !== undefined && (
            <>
              {phase.until > now ? "the window closes " : "the window closed "}
              <time dateTime={new Date(phase.until).toISOString()}>
                {relative(phase.until, now)}
              </time>
            </>
          )}
        </p>
      )}
    </div>
  );
}
