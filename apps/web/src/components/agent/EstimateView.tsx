/**
 * The cost estimate: a range with its most likely value, where the numbers come from, and the
 * stages that make it up. With `spentUsd`, also how the run's spend compares.
 */
import type { CostEstimate } from "@agentrail/contracts";
import {
  basisText,
  costRange,
  likelyCost,
  likelyTime,
  spendAgainst,
  timeRange,
} from "../../model/estimate.ts";

export function EstimateView({
  estimate,
  spentUsd,
}: {
  estimate: CostEstimate;
  spentUsd?: number;
}) {
  const spend = spentUsd === undefined ? undefined : spendAgainst(spentUsd, estimate);
  const basis = basisText(estimate.basis);
  return (
    <div className="sf-est" data-basis={estimate.basis.kind}>
      <dl className="sf-est__ranges">
        <div>
          <dt>Cost</dt>
          <dd>
            <strong className="sf-mono">{costRange(estimate.usd)}</strong>
            <span className="sf-muted"> · most likely {likelyCost(estimate.usd)}</span>
          </dd>
        </div>
        <div>
          <dt>Time</dt>
          <dd>
            <strong className="sf-mono">{timeRange(estimate.minutes)}</strong>
            <span className="sf-muted"> · most likely {likelyTime(estimate.minutes)}</span>
          </dd>
        </div>
      </dl>
      <p className="sf-muted sf-est__basis">
        {basis.endsWith(".") ? basis : `${basis}.`} An estimate, not a limit: the run's budget is
        what stops it.
      </p>
      {spend && (
        <p
          className="sf-s"
          data-s={spend.state === "over" ? "fail" : "pass"}
          data-spend={spend.state}
        >
          {spend.text}
        </p>
      )}
      {estimate.byStage.length > 0 && (
        <table className="sf-table sf-est__stages">
          <caption className="sf-sr">Expected cost and time by stage</caption>
          <thead>
            <tr>
              <th scope="col">Stage</th>
              <th scope="col">Cost</th>
              <th scope="col">Time</th>
            </tr>
          </thead>
          <tbody>
            {estimate.byStage.map((s) => (
              <tr key={s.stage}>
                <td>
                  <code>{s.stage}</code>
                </td>
                <td className="sf-mono">${s.usd.toFixed(2)}</td>
                <td className="sf-mono">{Math.round(s.minutes)} min</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
