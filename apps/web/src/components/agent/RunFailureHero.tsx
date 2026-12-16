/**
 * Failed / blocked run hero banner (modeled on the Agentrail execution detail prototype):
 * tinted alert surface with immediate plain-English summary, what to do next, and the exact
 * primary recovery action the factory accepts.
 */
import type { FailureAction, FailureActionId, RunFailureDiagnosis } from "../../model/failure.ts";
import { safeHref } from "../../model/links.ts";
import { Button } from "../ui/button.tsx";

export function RunFailureHero({
  diagnosis,
  busy = false,
  onAction,
}: {
  diagnosis: RunFailureDiagnosis;
  busy?: boolean;
  onAction: (action: FailureAction) => void;
}) {
  const renderAction = (action: FailureAction, isPrimary: boolean) => {
    if (action.href) {
      // Defense in depth: diagnoseRun only builds http(s) links, but never render anything else.
      const href = safeHref(action.href);
      if (!href) return null;
      return (
        <a
          key={action.id}
          href={href}
          target="_blank"
          rel="noreferrer"
          className={isPrimary ? "sf-linkbutton" : "sf-failhero__link"}
          data-recovery-action={action.id}
          title={action.hint}
        >
          {action.label} →
        </a>
      );
    }
    if (isPrimary) {
      return (
        <Button
          key={action.id}
          size="sm"
          variant="primary"
          disabled={busy}
          title={action.hint}
          data-recovery-action={action.id}
          onClick={() => onAction(action)}
        >
          {action.label}
        </Button>
      );
    }
    return (
      <button
        key={action.id}
        type="button"
        className="sf-failhero__link"
        disabled={busy}
        title={action.hint}
        data-recovery-action={action.id}
        onClick={() => onAction(action)}
      >
        {action.label}
        {needsArrow(action.id) ? " →" : ""}
      </button>
    );
  };

  return (
    <section
      className="sf-failhero"
      data-tone={diagnosis.tone}
      data-diagnosis-kind={diagnosis.kind}
      aria-label={diagnosis.headline}
    >
      <div className="sf-failhero__content">
        <div className="sf-failhero__eyebrow">
          <span className="sf-failhero__dot" aria-hidden="true" />
          <h2>{diagnosis.headline}</h2>
        </div>
        <p className="sf-failhero__summary">{diagnosis.summary}</p>
        <p className="sf-failhero__next">{diagnosis.nextStep}</p>
        {diagnosis.noRetryNote && (
          <p className="sf-failhero__note" data-hero-no-retry>
            {diagnosis.noRetryNote}
          </p>
        )}
        {(diagnosis.primaryAction || diagnosis.secondaryActions.length > 0) && (
          <div className="sf-failhero__actions">
            {diagnosis.primaryAction && renderAction(diagnosis.primaryAction, true)}
            {diagnosis.secondaryActions.map((a) => renderAction(a, false))}
          </div>
        )}
      </div>
      <div className="sf-failhero__pattern" aria-hidden="true" />
    </section>
  );
}

function needsArrow(id: FailureActionId): boolean {
  return (
    id === "gates" || id === "trace" || id === "sandbox" || id === "new_run" || id === "connect"
  );
}
