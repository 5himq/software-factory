/**
 * Review queue (thin): spot audits of auto-approved runs, in the ReviewCenter component. An audit
 * decision here doesn't change the run (it already merged); it feeds promotion and demotion.
 */
import { useState } from "react";
import { ReviewCenter, type ReviewItem } from "../components/ui/review-center.tsx";
import { toast } from "../components/ui/toaster.tsx";
import { useNow } from "../data/react.tsx";
import { plural } from "../lib/format.ts";

const H = 3_600_000;
const REVIEWED = 11;

function items(now: number): ReviewItem[] {
  return [
    {
      id: "audit-1",
      title: "Auto-merged: Bump zod to 4.1.3",
      agent: "dev.issue-to-pr",
      model: "auto mode",
      type: "Spot audit · deps",
      risk: "low",
      confidence: 0.94,
      createdAt: now - 3 * H,
      reasoning: "Patch bump; lockfile and manifest only; all 7 gates passed.",
      files: [
        {
          path: "package.json",
          added: 1,
          removed: 1,
          diff: '-    "zod": "^4.1.2",\n+    "zod": "^4.1.3",',
        },
      ],
    },
    {
      id: "audit-2",
      title: "Auto-merged: Fix broken link in docs/setup.md",
      agent: "dev.issue-to-pr",
      model: "auto mode",
      type: "Spot audit · docs",
      risk: "low",
      confidence: 0.97,
      createdAt: now - 5 * H,
      files: [
        {
          path: "docs/setup.md",
          added: 1,
          removed: 1,
          diff: "-See [the guide](./guide.md).\n+See [the guide](./getting-started.md).",
        },
      ],
    },
    {
      id: "judge-1",
      title: "Judge calibration: ai_review flagged #468",
      agent: "ai_review",
      model: "GPT-6 Sol",
      type: "Judge calibration",
      risk: "medium",
      confidence: 0.58,
      createdAt: now - 26 * 60_000,
      reasoning:
        "Finding: the retry loop has no upper bound. Agree or disagree; your answer calibrates the judge.",
      fields: [
        {
          label: "Verdict",
          value: [
            { text: "request_changes", note: "The judge is advisory; it didn't block the run." },
          ],
        },
      ],
    },
    {
      id: "audit-3",
      title: "Shadow mode: would auto-approve #474 Bump eslint",
      agent: "dev.issue-to-pr",
      model: "shadow",
      type: "Shadow comparison",
      risk: "low",
      confidence: 0.9,
      createdAt: now - 50 * 60_000,
      reasoning:
        "A person approved it; auto mode would have too. Agreement counts toward promotion.",
    },
  ];
}

export function ReviewQueueScreen() {
  const now = useNow(60_000);
  const [decided, setDecided] = useState<string[]>([]);
  const queue = items(now);
  const pending = queue.filter((item) => !decided.includes(item.id));
  return (
    <div className="sf-page">
      <header className="sf-page__head">
        <h1>Review queue</h1>
      </header>
      <div className="sf-ops-strip">
        <ul className="sf-ops-counts" aria-label="Review queue counts">
          <li>
            {plural(
              pending.filter((item) => item.type?.startsWith("Spot audit")).length,
              "spot audit",
            )}
          </li>
          <li>
            {plural(
              pending.filter((item) => item.type === "Judge calibration").length,
              "judge calibration",
            )}
          </li>
          <li>
            {plural(
              pending.filter((item) => item.type === "Shadow comparison").length,
              "shadow comparison",
            )}
          </li>
          <li>{REVIEWED + decided.length} reviewed</li>
        </ul>
        <p className="sf-ops-detail sf-muted">
          Spot audits don't change already-merged runs — agreeing counts toward promoting low-risk
          tasks to auto mode; disagreeing demotes or recalibrates the judge.
        </p>
      </div>
      <ReviewCenter
        title="Audits"
        items={queue}
        reviewed={REVIEWED}
        reasons={["Should have asked", "Wrong change", "Judge wrong", "Other"]}
        onUndo={(item) => setDecided((ids) => ids.filter((id) => id !== item.id))}
        onDecide={(item, result) => {
          setDecided((ids) => [...ids, item.id]);
          toast(result.decision === "approved" ? "Agreed" : "Disagreed", {
            description:
              result.decision === "approved"
                ? `${item.title}: counts toward promotion`
                : `${item.title}: counts toward demotion`,
          });
        }}
      />
    </div>
  );
}
