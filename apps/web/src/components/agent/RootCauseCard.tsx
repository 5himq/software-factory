/**
 * Structured Root Cause & Diagnostic Checks card (modeled on the Agentrail execution prototype):
 * lists the confirmed failure signal first and ruled-out / passing checks below, with clickable
 * navigation to the relevant detail tab.
 */
import type {
  DiagnosticCheck,
  DiagnosticStatus,
  RunFailureDiagnosis,
} from "../../model/failure.ts";

const STATUS_LABEL: Record<DiagnosticStatus, string> = {
  confirmed: "Confirmed",
  failed: "Failed",
  ruled_out: "Ruled out",
  passed: "Passed",
  skipped: "Skipped",
};

export function RootCauseCard({
  diagnosis,
  onInspectTab,
}: {
  diagnosis: RunFailureDiagnosis;
  onInspectTab?: (tab: "gates" | "trace" | "sandbox" | "timeline") => void;
}) {
  if (diagnosis.checks.length === 0) return null;

  return (
    <section className="sf-diag" aria-label="Root cause">
      <header className="sf-diag__head">
        <h3>Root cause</h3>
        <div className="sf-diag__tally">
          {diagnosis.confirmedCount > 0 && (
            <span className="sf-diag__tally-bad">
              <strong>{diagnosis.confirmedCount}</strong> confirmed
            </span>
          )}
          {diagnosis.ruledOutCount > 0 && (
            <span className="sf-muted">
              <strong>{diagnosis.ruledOutCount}</strong> ruled out
            </span>
          )}
        </div>
      </header>

      {diagnosis.failedStage && (
        <div className="sf-diag__row sf-diag__row--lead">
          <span className="sf-diag__icon sf-s" data-s="fail" aria-hidden="true">
            ✕
          </span>
          <div className="sf-diag__body">
            <div className="sf-diag__title">{diagnosis.headline}</div>
            <div className="sf-diag__sub sf-muted">
              <code>stage/{diagnosis.failedStage.id}</code>
              {diagnosis.failedStage.note ? ` · ${diagnosis.failedStage.note}` : ""}
            </div>
          </div>
          <span className="sf-diag__pill" data-status="failed">
            Failed
          </span>
        </div>
      )}

      <div className="sf-diag__divider">
        Checked {diagnosis.checks.length} {diagnosis.checks.length === 1 ? "signal" : "signals"}
      </div>

      <ul className="sf-diag__list">
        {diagnosis.checks.map((check) => (
          <CheckRow key={check.id} check={check} onInspectTab={onInspectTab} />
        ))}
      </ul>
    </section>
  );
}

function CheckRow({
  check,
  onInspectTab,
}: {
  check: DiagnosticCheck;
  onInspectTab?: (tab: "gates" | "trace" | "sandbox" | "timeline") => void;
}) {
  const isBad = check.status === "confirmed" || check.status === "failed";
  const isGood = check.status === "ruled_out" || check.status === "passed";
  const inner = (
    <>
      <span
        className="sf-diag__icon sf-s"
        data-s={isBad ? "fail" : isGood ? "pass" : "neutral"}
        aria-hidden="true"
      >
        {isBad ? "!" : isGood ? "✓" : "–"}
      </span>
      <div className="sf-diag__body">
        <div className="sf-diag__title">{check.title}</div>
        <div className="sf-diag__sub sf-muted">
          <code>{check.target}</code> · {check.detail}
        </div>
      </div>
      <span className="sf-diag__pill" data-status={check.status}>
        {STATUS_LABEL[check.status]}
      </span>
    </>
  );

  const tab = check.tab;
  return (
    <li className="sf-diag__item" data-check-status={check.status}>
      {tab && onInspectTab ? (
        <button
          type="button"
          className="sf-diag__row sf-diag__row--btn"
          onClick={() => onInspectTab(tab)}
        >
          {inner}
        </button>
      ) : (
        <div className="sf-diag__row">{inner}</div>
      )}
    </li>
  );
}
