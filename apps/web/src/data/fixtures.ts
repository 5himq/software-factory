/**
 * Seeded fixture generator for the prototype. Named scenarios follow docs/ui/mockups-v0.html;
 * filler runs, costs, hashes and the ledger come from the seed, so every load looks the same.
 *
 * Fake data only: names, hashes and numbers are made up.
 */
import type { LedgerEntry, LedgerGate, LedgerOutcomeValue } from "@agentrail/contracts";
import { summarizeGates } from "../model/events.ts";
import type {
  ApprovalPolicy,
  ArtifactRef,
  AttemptSummary,
  BlackboardNote,
  Candidate,
  Domain,
  ExclusionRule,
  FileChange,
  GateEvidence,
  Principal,
  RiskTier,
  RunDetail,
  RunState,
  StageSummary,
  TemplateRef,
  TimelineEntry,
  TraceNode,
} from "../model/types.ts";
import { createRng, type Rng } from "./rng.ts";

export type Fixtures = {
  me: string;
  people: Principal[];
  runs: RunDetail[];
  /** Eight weeks of ledger entries, in the shape GET /api/v0/ledger serves */
  ledger: LedgerEntry[];
  now: number;
};

export const PEOPLE: Principal[] = [
  { id: "u_avery", name: "Avery Lin", handle: "avery", kind: "user" },
  { id: "u_priya", name: "Priya Nair", handle: "priya", kind: "user" },
  { id: "u_marco", name: "Marco Rossi", handle: "marco", kind: "user" },
  { id: "u_jun", name: "Jun Kato", handle: "jun", kind: "user" },
  { id: "u_sam", name: "Sam Okafor", handle: "sam", kind: "user" },
  { id: "a_factory", name: "factory agent", handle: "agent", kind: "agent" },
];

const MIN = 60_000;
const HOUR = 60 * MIN;
const ALL_EXCLUDED: ExclusionRule[] = ["requester", "run_starter", "agent", "last_pusher"];

const DEV: TemplateRef = { name: "dev.issue-to-pr", version: 7 };

const sha = (rng: Rng, head = "", tail = "") =>
  `sha256:${head}${rng.hex(64 - head.length - tail.length)}${tail}`;
const gitSha = (rng: Rng, head = "") => `${head}${rng.hex(40 - head.length)}`;

type Ctx = { rng: Rng; now: number };

function card(
  hash: string,
  gate: string,
  kind: GateEvidence["kind"],
  enforcement: GateEvidence["enforcement"],
  result: GateEvidence["result"],
  summary: string,
  extra: Partial<GateEvidence> = {},
): GateEvidence {
  return { gate, kind, enforcement, result, summary, artifactHash: hash, ...extra };
}

/** The dev.issue-to-pr gate set (§3), all passing, for a given artifact. */
function devGates(hash: string, headSha: string, rng: Rng, f: FileChange[]): GateEvidence[] {
  const added = f.reduce((s, x) => s + x.added, 0);
  const removed = f.reduce((s, x) => s + x.removed, 0);
  const tests = rng.int(180, 640);
  return [
    card(
      hash,
      "required_checks",
      "external_check",
      "hard_mandatory",
      "pass",
      `CI 3/3 green on ${headSha.slice(0, 7)}`,
      {
        durationMs: rng.int(90, 400) * 1000,
      },
    ),
    card(hash, "tests", "command", "hard_mandatory", "pass", `${tests} passed · 0 flaky`, {
      durationMs: rng.int(40, 200) * 1000,
      detail: `$ bun run test\n✓ ${tests} tests passed\n`,
    }),
    card(
      hash,
      "fail_to_pass",
      "builtin.fail_to_pass",
      "soft_mandatory",
      "pass",
      "1 new test fails on base, passes on head",
      {
        durationMs: rng.int(30, 90) * 1000,
      },
    ),
    card(
      hash,
      "diff_limits",
      "builtin.diff_limits",
      "hard_mandatory",
      "pass",
      `+${added} −${removed} in ${f.length} file${f.length === 1 ? "" : "s"}`,
    ),
    card(
      hash,
      "protected_paths",
      "builtin.protected_paths",
      "hard_mandatory",
      "pass",
      "no protected files touched",
    ),
    card(hash, "secret_scan", "builtin.secret_scan", "hard_mandatory", "pass", "clean"),
    card(
      hash,
      "ai_review",
      "llm_judge",
      "advisory",
      "pass",
      "reviewer from another vendor · no findings",
      {
        findings: [],
      },
    ),
  ];
}

const devStages = (
  over: Partial<Record<string, StageSummary["state"]>>,
  notes: Record<string, string> = {},
): StageSummary[] =>
  (
    [
      ["triage", "agent"],
      ["plan", "agent"],
      ["implement", "agent"],
      ["verify", "gate"],
      ["review", "approval"],
      ["merge", "effect"],
      ["live", "verify_live"],
    ] as const
  ).map(([id, kind]) => {
    const s: StageSummary = { id, kind, state: over[id] ?? "pending" };
    if (notes[id]) s.note = notes[id];
    return s;
  });

function devPolicy(eligible: string[], ctx: Ctx, group = "CODEOWNERS"): ApprovalPolicy {
  return {
    groupLabel: group,
    eligible,
    required: 1,
    exclude: ALL_EXCLUDED,
    remindAt: ctx.now + 6 * HOUR,
    escalateAt: ctx.now + 40 * HOUR,
    expireAt: ctx.now + 6 * 24 * HOUR,
  };
}

/** A plausible trace tree for an agent run, sized by its cost. */
function traceFor(
  rng: Rng,
  title: string,
  totalCost: number,
  minutes: number,
  running = false,
): TraceNode {
  const span = minutes * MIN;
  const tri = Math.round(span * 0.08);
  const impl = Math.round(span * 0.7);
  const llm = (
    id: string,
    name: string,
    start: number,
    len: number,
    model: string,
    cost: number,
  ): TraceNode => ({
    id,
    name,
    kind: "llm",
    status: "done",
    start,
    end: start + len,
    model,
    detail: model,
    tokensIn: Math.round(cost * 180_000),
    tokensOut: Math.round(cost * 22_000),
    cost,
  });
  const tool = (
    id: string,
    name: string,
    start: number,
    len: number,
    detail: string,
    failed = false,
  ): TraceNode => ({
    id,
    name,
    kind: "tool",
    status: failed ? "failed" : "done",
    start,
    end: start + len,
    detail,
    ...(failed ? { error: "2 tests failed" } : {}),
  });
  const c = totalCost;
  const implStart = tri + 2000;
  const children: TraceNode[] = [
    {
      id: "triage",
      name: "triage",
      kind: "subagent",
      status: "done",
      start: 0,
      end: tri,
      children: [
        llm(
          "triage.classify",
          "Classify the issue",
          400,
          tri - 800,
          "Haiku 5.5",
          +(c * 0.03).toFixed(3),
        ),
      ],
    },
    {
      id: "implement",
      name: "implement",
      kind: "subagent",
      status: running ? "running" : "done",
      start: implStart,
      ...(running ? {} : { end: implStart + impl }),
      children: [
        llm(
          "impl.read",
          "Read the code around the bug",
          implStart + 500,
          Math.round(impl * 0.12),
          "Opus 5.5",
          +(c * 0.18).toFixed(3),
        ),
        tool("impl.grep", "grep", implStart + Math.round(impl * 0.13), 900, "export.ts"),
        llm(
          "impl.patch",
          "Write the patch and a test",
          implStart + Math.round(impl * 0.16),
          Math.round(impl * 0.3),
          "Opus 5.5",
          +(c * 0.36).toFixed(3),
        ),
        tool(
          "impl.test1",
          "run_tests",
          implStart + Math.round(impl * 0.48),
          Math.round(impl * 0.1),
          "bun run test",
          rng.chance(0.6),
        ),
        llm(
          "impl.fix",
          "Fix the failing tests",
          implStart + Math.round(impl * 0.6),
          Math.round(impl * 0.2),
          "Opus 5.5",
          +(c * 0.25).toFixed(3),
        ),
        tool(
          "impl.test2",
          "run_tests",
          implStart + Math.round(impl * 0.82),
          Math.round(impl * 0.1),
          "bun run test",
        ),
      ],
    },
  ];
  if (!running) {
    children.push({
      id: "verify",
      name: "verify (verifier sandbox)",
      kind: "tool",
      status: "done",
      start: implStart + impl + 3000,
      end: implStart + impl + 3000 + Math.round(span * 0.15),
      detail: "7 gates",
    });
    children.push(
      llm(
        "ai_review",
        "ai_review (other vendor)",
        implStart + impl + 6000,
        Math.round(span * 0.06),
        "GPT-6 Sol",
        +(c * 0.12).toFixed(3),
      ),
    );
  }
  return {
    id: "root",
    name: title,
    kind: "agent",
    status: running ? "running" : "done",
    start: 0,
    ...(running ? {} : { end: span }),
    children,
  };
}

function tl(
  runId: string,
  rows: [at: number, kind: TimelineEntry["kind"], actor: string, text: string, detail?: string][],
): TimelineEntry[] {
  return rows.map(([at, kind, actor, text, detail], i) => ({
    id: `${runId}:t${i + 1}`,
    at,
    kind,
    actor,
    text,
    ...(detail ? { detail } : {}),
    event: `${kind}.recorded`,
  }));
}

type BaseArgs = {
  id: string;
  template: TemplateRef;
  domain: Domain;
  title: string;
  ref: string;
  source?: string;
  state: RunState;
  risk: RiskTier;
  requesterId: string;
  startedById?: string;
  lastPusherId?: string;
  stages: StageSummary[];
  costUsd: number;
  agentMinutes: number;
  wallMinutes: number;
  autonomy?: RunDetail["autonomy"];
  ctx: Ctx;
};

function base(a: BaseArgs): RunDetail {
  return {
    id: a.id,
    template: a.template,
    domain: a.domain,
    title: a.title,
    workItem: { id: `w_${a.id.slice(2)}`, source: a.source ?? "github", ref: a.ref },
    state: a.state,
    risk: a.risk,
    requesterId: a.requesterId,
    startedById: a.startedById ?? a.requesterId,
    ...(a.lastPusherId ? { lastPusherId: a.lastPusherId } : {}),
    stages: a.stages,
    gates: { passed: 0, total: 0, advisoryFindings: 0, failing: 0 },
    costUsd: a.costUsd,
    agentMinutes: a.agentMinutes,
    wallMinutes: a.wallMinutes,
    startedAt: a.ctx.now - a.wallMinutes * MIN,
    updatedAt: a.ctx.now - a.ctx.rng.int(1, 30) * MIN,
    autonomy: a.autonomy ?? "approve",
    evidence: [],
    claims: [],
    files: [],
    attempts: [],
    approvals: [],
    timeline: [],
  };
}

/** Fills the derived fields: gate counts and the list-view copies of hash and approvers. */
function finish(run: RunDetail): RunDetail {
  const hash = run.artifact?.hash;
  return {
    ...run,
    gates: summarizeGates(run.evidence, hash),
    ...(hash ? { artifactHash: hash } : {}),
    ...(run.policy ? { eligibleApproverIds: run.policy.eligible } : {}),
  };
}

/* ------------------------------------------------------------------ named scenarios */

const EXPORT_DIFF = `@@ -41,12 +41,18 @@ export function exportInvoices(rows: Invoice[]): Row[] {
   return rows.map((invoice) => {
-    const name = invoice.customer.name;
-    const vat = invoice.customer.vatId;
+    // Deleted accounts keep their invoices but lose the customer record
+    const customer = invoice.customer;
+    if (customer == null) {
+      return { ...base(invoice), customer: "(deleted account)", vat: "" };
+    }
+    const name = customer.name;
+    const vat = customer.vatId ?? "";
     return {
       ...base(invoice),
       customer: name,
-      vat: vat.toUpperCase(),
+      vat: vat.toUpperCase(),
     };
   });
 }`;

const EXPORT_TEST_DIFF = `@@ -88,3 +88,10 @@ describe("exportInvoices", () => {
+  it("export_handles_null_customer", () => {
+    const rows = exportInvoices([invoice({ customer: null })]);
+    expect(rows[0]?.customer).toBe("(deleted account)");
+    expect(rows[0]?.vat).toBe("");
+  });
+});`;

function invoiceExport(ctx: Ctx): RunDetail {
  const { rng, now } = ctx;
  const head = gitSha(rng, "7c2e1d4");
  const hash = sha(rng, "a3f9", "0e1c");
  const firstHash = sha(rng, "51bd");
  const files: FileChange[] = [
    { path: "billing/export.ts", added: 31, removed: 6, diff: EXPORT_DIFF },
    { path: "billing/export.test.ts", added: 7, removed: 0, diff: EXPORT_TEST_DIFF },
  ];
  const run = base({
    id: "r_8f2c",
    template: DEV,
    domain: "software",
    title: "#482 Fix null check in invoice export",
    ref: "acme/billing#482",
    state: "awaiting_approval",
    risk: "low",
    requesterId: "u_marco",
    lastPusherId: "a_factory",
    stages: devStages(
      { triage: "done", plan: "skipped", implement: "done", verify: "done", review: "waiting" },
      { plan: "skipped (low)", implement: "×2" },
    ),
    costUsd: 2.1,
    agentMinutes: 14,
    wallMinutes: 180,
    autonomy: "shadow",
    ctx,
  });
  const evidence = devGates(hash, head, rng, files).map((e) => {
    if (e.gate === "tests") return { ...e, summary: "412 passed · 0 flaky" };
    if (e.gate === "fail_to_pass")
      return { ...e, summary: "export_handles_null_customer fails on base, passes on head" };
    if (e.gate === "ai_review")
      return {
        ...e,
        summary: "advisory · reviewer from another vendor · 1 finding",
        findings: [
          {
            severity: "low" as const,
            message: "Log when customer is null, so deleted-account exports can be traced",
            path: "billing/export.ts",
            line: 41,
          },
        ],
      };
    return e;
  });
  return finish({
    ...run,
    artifact: {
      type: "git/pull_request",
      hash,
      patchId: rng.hex(40),
      pr: { number: 913, headSha: head },
      base: { ref: "main", sha: gitSha(rng, "91b0c2f") },
      version: 2,
    },
    evidence: [
      ...evidence,
      card(firstHash, "tests", "command", "hard_mandatory", "fail", "410 passed · 2 failed", {
        detail:
          "✕ export > keeps VAT ids upper-case\n✕ export > handles empty batches\n$ bun run test billing/export.test.ts",
      }),
    ],
    claims: [
      {
        text: "Root cause: customer is null for deleted accounts; export assumed it was always set.",
      },
      { text: "No other caller of exportInvoices relies on the old behaviour." },
    ],
    files,
    attempts: [
      {
        n: 1,
        outcome: "failed_gates",
        failedGates: ["tests"],
        summary: "tests: 2 failures",
        feedbackSent: true,
      },
      { n: 2, outcome: "passed", summary: "passed all gates" },
    ],
    policy: devPolicy(["u_avery", "u_priya"], ctx, "CODEOWNERS /billing"),
    trace: traceFor(rng, "#482 Fix null check in invoice export", 2.1, 14),
    timeline: tl("r_8f2c", [
      [now - 180 * MIN, "system", "intake", "Issue acme/billing#482 labeled factory by marco"],
      [
        now - 178 * MIN,
        "stage",
        "triage",
        "Classified as bugfix-small, low risk",
        "billing/ is CODEOWNERS-owned but not protected",
      ],
      [now - 177 * MIN, "stage", "plan", "Skipped: low risk"],
      [now - 176 * MIN, "agent", "implement", "Attempt 1 started in sandbox lease l_31"],
      [now - 170 * MIN, "gate", "verifier", "tests: fail", "2 failures in billing/export.test.ts"],
      [now - 169 * MIN, "system", "coordinator", "Feedback sent to implement (round 1 of 2)"],
      [now - 166 * MIN, "agent", "implement", "Attempt 2 pushed 7c2e1d4"],
      [now - 160 * MIN, "gate", "verifier", "7 gates: 6 pass, ai_review advisory with 1 finding"],
      [
        now - 159 * MIN,
        "approval",
        "coordinator",
        "Waiting for CODEOWNERS /billing (1 of avery, priya)",
      ],
    ]),
    sandbox: {
      runner: "default (devcontainer, 4 CPU / 8 GB)",
      pool: "laptop",
      lease: "released (paused)",
      heldBy: "none",
    },
  });
}

function rdsBump(ctx: Ctx): RunDetail {
  const { rng, now } = ctx;
  const hash = sha(rng, "c07d");
  const run = base({
    id: "r_d41a",
    template: { name: "devops.plan-apply", version: 3 },
    domain: "devops",
    title: "Bump RDS instance class (orders-db)",
    ref: "acme/infra#211",
    state: "awaiting_approval",
    risk: "high",
    requesterId: "u_priya",
    stages: [
      { id: "plan", kind: "agent", state: "done" },
      { id: "review", kind: "approval", state: "waiting", note: "2 of platform" },
      { id: "apply", kind: "effect", state: "pending" },
    ],
    costUsd: 0.84,
    agentMinutes: 6,
    wallMinutes: 26 * 60,
    ctx,
  });
  return finish({
    ...run,
    artifact: {
      type: "iac/plan",
      hash,
      base: { ref: "main", sha: gitSha(rng, "e4a1b07") },
      version: 1,
    },
    evidence: [
      card(
        hash,
        "terraform_validate",
        "command",
        "hard_mandatory",
        "pass",
        "plan JSON valid · 2 to change",
      ),
      card(hash, "opa", "policy", "hard_mandatory", "pass", "12 policies, 0 denials"),
      card(hash, "checkov", "command", "hard_mandatory", "pass", "0 failed checks"),
      card(
        hash,
        "change_window",
        "policy",
        "hard_mandatory",
        "pass",
        "inside Tue–Thu 10:00–16:00 window",
      ),
      card(
        hash,
        "base_unchanged_since_plan",
        "builtin.base_unchanged_since_plan",
        "soft_mandatory",
        "pass",
        "main unchanged since plan (e4a1b07)",
      ),
      card(
        hash,
        "infracost_budget",
        "external_check",
        "advisory",
        "fail",
        "+$412/month, above the $300 advisory line",
        {
          findings: [{ severity: "medium", message: "Monthly cost rises from $690 to $1,102" }],
        },
      ),
    ],
    claims: [
      {
        text: "CPU on orders-db averaged 84% over 14 days; xlarge gives headroom for the Q4 peak.",
      },
    ],
    plan: [
      {
        resource: "aws_db_instance.orders",
        action: "update",
        detail: "instance_class: db.r6g.large → db.r6g.xlarge (in place, ~4 min failover)",
      },
      {
        resource: "aws_cloudwatch_metric_alarm.orders_cpu",
        action: "update",
        detail: "threshold: 80 → 70",
      },
    ],
    files: [
      {
        path: "infra/rds/orders.tf",
        added: 2,
        removed: 2,
        protected: true,
        diff: `@@ -12,7 +12,7 @@ resource "aws_db_instance" "orders" {\n-  instance_class = "db.r6g.large"\n+  instance_class = "db.r6g.xlarge"\n@@ -40,3 +40,3 @@ resource "aws_cloudwatch_metric_alarm" "orders_cpu" {\n-  threshold = 80\n+  threshold = 70`,
      },
    ],
    attempts: [{ n: 1, outcome: "passed", summary: "plan passed all mandatory gates" }],
    policy: {
      groupLabel: "platform",
      eligible: ["u_avery", "u_jun", "u_sam", "u_priya"],
      required: 2,
      exclude: ALL_EXCLUDED,
      remindAt: now + 2 * HOUR,
      escalateAt: now + 22 * HOUR,
      expireAt: now + 3 * 24 * HOUR,
    },
    trace: traceFor(rng, "Bump RDS instance class", 0.84, 6),
    timeline: tl("r_d41a", [
      [now - 26 * 60 * MIN, "system", "intake", "Request acme/infra#211 from priya"],
      [
        now - 26 * 60 * MIN + 2 * MIN,
        "agent",
        "plan",
        "terraform plan: 2 to change, 0 to add, 0 to destroy",
      ],
      [now - 26 * 60 * MIN + 8 * MIN, "gate", "verifier", "6 gates: 5 pass, infracost advisory"],
      [
        now - 26 * 60 * MIN + 9 * MIN,
        "approval",
        "coordinator",
        "High risk: needs 2 of platform; requester excluded",
      ],
    ]),
    sandbox: { runner: "infra-tools", pool: "cloud", lease: "released", heldBy: "none" },
  });
}

function webhookRetry(ctx: Ctx): RunDetail {
  const { rng, now } = ctx;
  const oldHash = sha(rng, "9e12");
  const hash = sha(rng, "4b7a");
  const head = gitSha(rng, "d3f0a11");
  const files: FileChange[] = [
    {
      path: "webhooks/deliver.ts",
      added: 42,
      removed: 9,
      diff: `@@ -10,9 +10,42 @@\n-export async function deliver(hook: Hook, body: string) {\n-  await post(hook.url, body);\n+export async function deliver(hook: Hook, body: string, opts = DEFAULTS) {\n+  for (let attempt = 1; ; attempt++) {\n+    const res = await post(hook.url, body);\n+    if (res.ok || attempt >= opts.maxAttempts) return res;\n+    await sleep(backoff(attempt, opts));\n+  }`,
    },
    { path: "webhooks/deliver.test.ts", added: 28, removed: 0 },
  ];
  const run = base({
    id: "r_471b",
    template: DEV,
    domain: "software",
    title: "#471 Retry webhook delivery with backoff",
    ref: "acme/api#471",
    state: "awaiting_approval",
    risk: "medium",
    requesterId: "u_marco",
    lastPusherId: "a_factory",
    stages: devStages({
      triage: "done",
      plan: "done",
      implement: "done",
      verify: "done",
      review: "waiting",
    }),
    costUsd: 4.35,
    agentMinutes: 31,
    wallMinutes: 9 * 60,
    ctx,
  });
  return finish({
    ...run,
    artifact: {
      type: "git/pull_request",
      hash,
      patchId: rng.hex(40),
      pr: { number: 902, headSha: head },
      base: { ref: "main", sha: gitSha(rng, "77c1e9a") },
      version: 2,
      rebase: { fromHash: oldHash, clean: false },
    },
    evidence: [
      ...devGates(oldHash, gitSha(rng, "a0b1c2d"), rng, files),
      ...devGates(hash, head, rng, files),
    ],
    claims: [
      {
        text: "Backoff is capped at 30s with full jitter, so retries don't stampede a recovering endpoint.",
      },
    ],
    files,
    attempts: [{ n: 1, outcome: "passed", summary: "passed all gates" }],
    approvals: [
      {
        id: "ap_471_1",
        approverId: "u_avery",
        decision: "approve",
        artifactHash: oldHash,
        at: now - 5 * HOUR,
        channel: "web",
      },
    ],
    interdiff: {
      fromHash: oldHash,
      toHash: hash,
      added: 4,
      removed: 1,
      files: 1,
      why: "rebased with new code: main changed webhooks/deliver.ts, and the agent added a jitter cap",
      diff: `--- webhooks/deliver.ts (approved)\n+++ webhooks/deliver.ts (now)\n@@ -24,3 +24,6 @@ function backoff(attempt: number, opts: Opts) {\n-  return opts.baseMs * 2 ** attempt;\n+  const exp = opts.baseMs * 2 ** attempt;\n+  const capped = Math.min(exp, opts.maxMs);\n+  // full jitter\n+  return Math.random() * capped;\n }`,
    },
    // What the evidence cards recorded for each version: version 1 was approved on an older main;
    // main then changed webhooks/deliver.ts, and the change was rebuilt on it (literal SHAs, so
    // the seeded values above stay where they are)
    versions: [
      {
        hash,
        version: 2,
        headSha: head,
        prUrl: "https://github.com/acme/api/pull/902",
        files,
      },
      {
        hash: oldHash,
        version: 1,
        headSha: "a0b1c2d4e5f60718293a4b5c6d7e8f9012345678",
        base: { ref: "main", sha: "5e2d9b1c0a8f7e6d5c4b3a29180716f5e4d3c2b1" },
        patchId: "0f9e8d7c6b5a49382716051f2e3d4c5b6a798877",
        repo: "acme/api",
        prUrl: "https://github.com/acme/api/pull/902",
        files: [
          { path: "webhooks/deliver.ts", added: 38, removed: 9 },
          { path: "webhooks/deliver.test.ts", added: 28, removed: 0 },
        ],
      },
    ],
    policy: {
      ...devPolicy(["u_avery", "u_priya"], ctx, "CODEOWNERS /webhooks"),
      escalateAt: now + 18 * HOUR,
    },
    trace: traceFor(rng, "#471 Retry webhook delivery", 4.35, 31),
    timeline: tl("r_471b", [
      [now - 9 * 60 * MIN, "system", "intake", "Issue acme/api#471 labeled factory by marco"],
      [now - 8 * 60 * MIN, "human", "Priya Nair", "Approved the spec (medium risk)"],
      [now - 6 * 60 * MIN, "gate", "verifier", "7 gates pass on version 1"],
      [now - 5 * 60 * MIN, "approval", "Avery Lin", "approved version 1"],
      [
        now - 3 * 60 * MIN,
        "system",
        "coordinator",
        "main moved; rebase did not apply cleanly, agent resolved it",
      ],
      [
        now - 2 * 60 * MIN,
        "agent",
        "implement",
        "New artifact version 2: +4 −1 in 1 file",
        "the rebase needed conflict resolution, so the approval was struck out",
      ],
      [now - 100 * MIN, "gate", "verifier", "7 gates pass on version 2"],
    ]),
    sandbox: { runner: "default", pool: "laptop", lease: "released (paused)", heldBy: "none" },
  });
}

/**
 * A verify-only run (Milestone 1a): a PR opened by another coding agent, matched by its label.
 * No agent stage and no approval: the factory runs its gates in a verifier sandbox and posts the
 * evidence card as a check run.
 */
export const VERIFY_RUN_ID = "r_v913";

function verifyOnlyPr(ctx: Ctx): RunDetail {
  const { rng, now } = ctx;
  const head = gitSha(rng, "4be81a0");
  const baseSha = gitSha(rng, "c03f9d2");
  const hash = sha(rng, "9d41", "77a0");
  const files: FileChange[] = [
    { path: "src/cache/lru.ts", added: 64, removed: 18, status: "modified" },
    { path: "src/cache/lru.test.ts", added: 41, removed: 0, status: "added" },
    { path: "docs/cache.md", added: 6, removed: 2, status: "modified" },
  ];
  const link = (kind: "log" | "junit" | "check_run" | "findings", label: string) => ({
    hash: sha(rng),
    kind,
    label,
  });
  const run = base({
    id: VERIFY_RUN_ID,
    template: { name: "verify.pull_request", version: 1 },
    domain: "software",
    title: "PR #934 Evict LRU entries by byte size",
    ref: "acme/api#934",
    source: "github.pull_request_labeled",
    state: "succeeded",
    risk: "low",
    requesterId: "a_factory",
    stages: [{ id: "verify", kind: "gate", state: "done" }],
    costUsd: 0.18,
    agentMinutes: 0,
    wallMinutes: 7,
    ctx,
  });
  // `factory gate run` re-runs every gate of the PR's workflow; it has no per-gate flag.
  const reproduce = "factory gate run --pr 934 --repo acme/api";
  const evidence: GateEvidence[] = [
    card(hash, "required_checks", "external_check", "hard_mandatory", "pass", "CI 4/4 green", {
      durationMs: 2_000,
      cached: true,
      evidence: [link("check_run", "GitHub checks on 4be81a0")],
    }),
    card(
      hash,
      "diff_limits",
      "builtin.diff_limits",
      "hard_mandatory",
      "pass",
      "+111 −20 in 3 files",
      {
        durationMs: 300,
        cached: true,
      },
    ),
    card(
      hash,
      "protected_paths",
      "builtin.protected_paths",
      "hard_mandatory",
      "pass",
      "no protected files touched",
      {
        durationMs: 200,
        cached: true,
      },
    ),
    card(hash, "secret_scan", "builtin.secret_scan", "hard_mandatory", "pass", "clean", {
      durationMs: 4_100,
      reproduce,
      evidence: [link("findings", "Scanner report")],
    }),
    card(hash, "tests", "command", "hard_mandatory", "pass", "538 passed · 1 flaky", {
      durationMs: 148_000,
      flaky: true,
      detail:
        "$ bun run test\n✓ 538 tests passed\n↻ cache > evicts under memory pressure: failed, then passed on rerun",
      reproduce: "bun run test src/cache",
      findings: [
        {
          severity: "info",
          message: "Failed once, passed on the automatic rerun",
          test: "cache > evicts under memory pressure",
          path: "src/cache/lru.test.ts",
        },
      ],
      evidence: [link("junit", "JUnit report"), link("log", "Test log")],
    }),
    card(
      hash,
      "fail_to_pass",
      "builtin.fail_to_pass",
      "soft_mandatory",
      "pass",
      "3 new tests fail on base, pass on head",
      {
        durationMs: 96_000,
        reproduce,
        evidence: [link("junit", "Base and head JUnit")],
      },
    ),
    card(hash, "ai_review", "llm_judge", "advisory", "fail", "advisory · 2 findings", {
      durationMs: 41_000,
      judge: { model: "openai/gpt-6.2-sol", confidence: 0.71 },
      findings: [
        {
          severity: "medium",
          message: "Byte size ignores the key's own length, so the cap can be exceeded",
          path: "src/cache/lru.ts",
          line: 57,
        },
        { severity: "low", message: "docs/cache.md still says entries are counted, not sized" },
      ],
    }),
  ];
  // Verify-only runs aren't risk-classified: nobody approves them here
  delete run.risk;
  return finish({
    ...run,
    artifact: {
      type: "git/pull_request",
      hash,
      patchId: rng.hex(40),
      pr: { number: 934, headSha: head },
      base: { ref: "main", sha: baseSha },
      repo: "acme/api",
      label: "PR #934",
      version: 1,
    },
    verifyOnly: true,
    evidence,
    files,
    diffStat: { files: 3, added: 111, removed: 20 },
    verifier: { isolation: "container", pool: "laptop" },
    evidenceHash: sha(rng, "e5c0"),
    verifiedAt: now - 2 * MIN,
    attachments: [link("check_run", "Evidence card on GitHub")],
    timeline: tl(VERIFY_RUN_ID, [
      [
        now - 9 * MIN,
        "system",
        "intake",
        "PR acme/api#934 labeled factory:verify (author: a coding agent)",
      ],
      [now - 9 * MIN, "system", "coordinator", "Verify-only run: no agent stage, no approval"],
      [
        now - 8 * MIN,
        "gate",
        "verifier",
        "Gate pass started on 4be81a0 (base c03f9d2) in a container",
      ],
      [now - 8 * MIN, "gate", "verifier", "required_checks, diff_limits, protected_paths: cached"],
      [now - 6 * MIN, "gate", "verifier", "tests: pass", "538 passed · 1 flaky"],
      [
        now - 4 * MIN,
        "gate",
        "verifier",
        "fail_to_pass: pass",
        "3 new tests fail on base, pass on head",
      ],
      [now - 3 * MIN, "gate", "verifier", "ai_review: fail (advisory)", "2 findings"],
      [now - 2 * MIN, "effect", "github", "Evidence card posted as check run factory/verify"],
      [now - 2 * MIN, "system", "coordinator", "Run is succeeded"],
    ]),
  });
}

function specQuestion(ctx: Ctx): RunDetail {
  const { rng, now } = ctx;
  const run = base({
    id: "r_pm01",
    template: { name: "pm.spec", version: 2 },
    domain: "pm",
    title: "Spec: invoice export filters",
    ref: "acme/billing#479",
    state: "awaiting_input",
    risk: "medium",
    requesterId: "u_avery",
    stages: [
      { id: "draft", kind: "agent", state: "waiting" },
      { id: "lint", kind: "gate", state: "pending" },
      { id: "review", kind: "approval", state: "pending" },
      { id: "create_issues", kind: "effect", state: "pending" },
    ],
    costUsd: 0.62,
    agentMinutes: 4,
    wallMinutes: 140,
    ctx,
  });
  return finish({
    ...run,
    question: {
      text: "Should exports include archived invoices?",
      askedAt: now - 2 * HOUR,
      askedBy: "a_factory",
    },
    claims: [
      { text: "The ticket says 'all invoices' but the current export skips archived ones." },
    ],
    trace: traceFor(rng, "Spec: invoice export filters", 0.62, 4, true),
    timeline: tl("r_pm01", [
      [now - 140 * MIN, "system", "intake", "Feature request acme/billing#479 from avery"],
      [
        now - 125 * MIN,
        "agent",
        "draft",
        "Drafted 6 EARS requirements, 1 marked [NEEDS CLARIFICATION]",
      ],
      [now - 120 * MIN, "agent", "draft", 'Asked: "Should exports include archived invoices?"'],
    ]),
  });
}

function auditLog(ctx: Ctx): RunDetail {
  const { rng, now } = ctx;
  const hash = sha(rng, "e0c4");
  const head = gitSha(rng, "be41c09");
  const files: FileChange[] = [
    { path: "audit/log.ts", added: 54, removed: 12 },
    { path: "audit/log.test.ts", added: 19, removed: 0 },
  ];
  const run = base({
    id: "r_477c",
    template: DEV,
    domain: "software",
    title: "#477 Paginate audit log",
    ref: "acme/api#477",
    state: "blocked",
    risk: "low",
    requesterId: "u_avery",
    lastPusherId: "a_factory",
    stages: devStages(
      { triage: "done", plan: "skipped", implement: "done", verify: "failed" },
      { plan: "skipped (low)", implement: "×3" },
    ),
    costUsd: 6.8,
    agentMinutes: 47,
    wallMinutes: 5 * 60,
    ctx,
  });
  const evidence = devGates(hash, head, rng, files).map((e) =>
    e.gate === "fail_to_pass"
      ? {
          ...e,
          result: "fail" as const,
          summary: "new test already passes on base",
          detail:
            "audit_log_paginates_after_cursor passes on base 3a9f01c, so it doesn't prove the fix.\n$ factory gate run fail_to_pass --base 3a9f01c",
        }
      : e,
  );
  return finish({
    ...run,
    blocked: {
      reason: "gate_failed",
      ownerId: "u_avery",
      detail: "fail_to_pass: new test already passes on base · 2/2 retries used",
    },
    artifact: {
      type: "git/pull_request",
      hash,
      patchId: rng.hex(40),
      pr: { number: 908, headSha: head },
      base: { ref: "main", sha: gitSha(rng, "3a9f01c") },
      version: 3,
    },
    evidence,
    files,
    attempts: [
      {
        n: 1,
        outcome: "failed_gates",
        failedGates: ["fail_to_pass"],
        summary: "fail_to_pass: test passes on base",
        feedbackSent: true,
      },
      {
        n: 2,
        outcome: "failed_gates",
        failedGates: ["fail_to_pass"],
        summary: "same fingerprint",
        feedbackSent: true,
      },
      {
        n: 3,
        outcome: "failed_gates",
        failedGates: ["fail_to_pass"],
        summary: "same fingerprint twice: stopped early",
      },
    ],
    claims: [{ text: "The pagination bug only shows with more than 500 rows." }],
    trace: traceFor(rng, "#477 Paginate audit log", 6.8, 47),
    timeline: tl("r_477c", [
      [now - 300 * MIN, "system", "intake", "Issue acme/api#477 assigned to the bot by avery"],
      [now - 240 * MIN, "gate", "verifier", "fail_to_pass: fail", "new test passes on base"],
      [now - 200 * MIN, "gate", "verifier", "fail_to_pass: fail (same fingerprint)"],
      [
        now - 150 * MIN,
        "system",
        "coordinator",
        "Retries used up: blocked (gate_failed), owner avery",
      ],
    ]),
    sandbox: {
      runner: "default",
      pool: "laptop",
      lease: "held for take-over (expires in 3h)",
      heldBy: "none",
    },
  });
}

function sreLatency(ctx: Ctx): RunDetail {
  const { rng, now } = ctx;
  const run = base({
    id: "r_sre1",
    template: { name: "sre.investigate", version: 2 },
    domain: "sre",
    title: "Checkout latency p99",
    ref: "PD-88213",
    source: "pagerduty",
    state: "blocked",
    risk: "medium",
    requesterId: "u_jun",
    stages: [
      { id: "investigate", kind: "agent", state: "waiting" },
      { id: "propose", kind: "agent", state: "pending" },
      { id: "approve", kind: "approval", state: "pending" },
      { id: "act", kind: "effect", state: "pending" },
      { id: "confirm", kind: "verify_live", state: "pending" },
    ],
    costUsd: 0.37,
    agentMinutes: 3,
    wallMinutes: 22,
    ctx,
  });
  return finish({
    ...run,
    blocked: {
      reason: "needs_connection",
      ownerId: "u_avery",
      detail: "Sentry isn't connected for this team",
      connection: "sentry",
      connectionScope: "team",
    },
    hypotheses: [
      {
        id: "h1",
        text: "Connection pool exhaustion on payments-db after the 14:02 deploy",
        confidence: "medium",
        citations: ["datadog:q/7f1a", "logs:q/22c9"],
      },
      {
        id: "h2",
        text: "A slow third-party tax API call on the checkout path",
        confidence: "low",
        citations: ["datadog:q/91b0"],
      },
    ],
    claims: [{ text: "p99 rose from 480ms to 2.1s at 14:05; p50 is unchanged." }],
    trace: traceFor(rng, "Checkout latency p99", 0.37, 3, true),
    timeline: tl("r_sre1", [
      [now - 22 * MIN, "system", "intake", "PagerDuty incident PD-88213 triggered"],
      [now - 20 * MIN, "agent", "investigate", "Queried Datadog: p99 2.1s since 14:05"],
      [now - 15 * MIN, "agent", "investigate", "Wanted Sentry traces for checkout; no grant"],
      [now - 15 * MIN, "system", "coordinator", "Blocked: needs_connection (sentry), owner avery"],
    ]),
  });
}

function pgDriver(ctx: Ctx): RunDetail {
  const { now } = ctx;
  const run = base({
    id: "r_486d",
    template: DEV,
    domain: "software",
    title: "#486 Upgrade pg driver",
    ref: "acme/api#486",
    state: "blocked",
    risk: "low",
    requesterId: "u_priya",
    stages: devStages({ triage: "done", plan: "skipped" }, { plan: "skipped (low)" }),
    costUsd: 0.09,
    agentMinutes: 1,
    wallMinutes: 18,
    ctx,
  });
  return finish({
    ...run,
    blocked: {
      reason: "no_capacity",
      ownerId: "u_avery",
      detail: "pool=cloud is full (4/4) · next slot ≈ 9m",
    },
    timeline: tl("r_486d", [
      [now - 18 * MIN, "system", "intake", "Renovate PR acme/api#486"],
      [now - 16 * MIN, "system", "scheduler", "No worker in pool cloud (4/4 leased)"],
    ]),
  });
}

function csvExportGateError(ctx: Ctx): RunDetail {
  const { rng, now } = ctx;
  const hash = sha(rng, "77aa");
  const head = gitSha(rng, "c19e2f0");
  const files: FileChange[] = [{ path: "reports/csv.ts", added: 88, removed: 4 }];
  const run = base({
    id: "r_490e",
    template: DEV,
    domain: "software",
    title: "#490 Add CSV export to reports",
    ref: "acme/web#490",
    state: "blocked",
    risk: "low",
    requesterId: "u_marco",
    lastPusherId: "a_factory",
    stages: devStages(
      { triage: "done", plan: "skipped", implement: "done", verify: "failed" },
      { plan: "skipped (low)" },
    ),
    costUsd: 3.2,
    agentMinutes: 21,
    wallMinutes: 75,
    ctx,
  });
  const evidence = devGates(hash, head, rng, files).map((e) =>
    e.gate === "tests"
      ? {
          ...e,
          result: "error" as const,
          summary: "verifier sandbox died twice (OOM) · retried once",
          detail: "exit 137 after 4m12s\nretry: exit 137 after 4m09s",
        }
      : e,
  );
  return finish({
    ...run,
    blocked: {
      reason: "gate_error",
      ownerId: "u_sam",
      detail: "tests: the verifier ran out of memory twice; the workflow maintainer owns this",
    },
    artifact: {
      type: "git/pull_request",
      hash,
      patchId: rng.hex(40),
      pr: { number: 915, headSha: head },
      base: { ref: "main", sha: gitSha(rng) },
      version: 1,
    },
    evidence,
    files,
    attempts: [
      {
        n: 1,
        outcome: "failed_gates",
        failedGates: ["tests"],
        summary: "tests: gate error (not counted against retries)",
      },
    ],
    trace: traceFor(rng, "#490 Add CSV export", 3.2, 21),
    timeline: tl("r_490e", [
      [now - 75 * MIN, "system", "intake", "Issue acme/web#490 labeled factory by marco"],
      [now - 40 * MIN, "gate", "verifier", "tests: error (OOM)"],
      [now - 32 * MIN, "gate", "verifier", "tests: error again after one retry"],
      [
        now - 31 * MIN,
        "system",
        "coordinator",
        "Blocked: gate_error, owner sam (workflow maintainer)",
      ],
    ]),
  });
}

function perfFanout(ctx: Ctx): RunDetail {
  const { rng, now } = ctx;
  const t0 = now - 95 * MIN;
  const g1: Candidate[] = [
    ["a1", "Precompute delimiter positions", 1.12, 0.04, 66],
    ["a2", "Reuse row buffers", 1.18, 0.03, 48],
    ["a3", "Inline field splitter", 1.09, 0.05, 30],
    ["a4", "Lazy quote handling", 1.15, 0.04, 52],
    ["a5", "Avoid regex in the hot loop", 1.21, 0.03, 35],
    ["a6", "Parallel chunk parse", 1.02, 0.09, 140],
  ].map(([id, idea, speedup, ci, diff], i) => ({
    id: id as string,
    generation: 1,
    idea: idea as string,
    status: (["a5", "a2", "a4"].includes(id as string) ? "kept" : "passed") as Candidate["status"],
    speedup: speedup as number,
    ci: ci as number,
    gatesPassed: 5,
    gatesTotal: 5,
    diffLines: diff as number,
    costUsd: +(0.8 + rng.next()).toFixed(2),
    startMs: i * 40_000,
    endMs: 22 * MIN + i * 50_000,
  }));
  const g2: Candidate[] = [
    {
      id: "b2",
      generation: 2,
      idea: "Arena allocator for row buffers",
      status: "kept",
      speedup: 1.34,
      ci: 0.05,
      gatesPassed: 5,
      gatesTotal: 5,
      diffLines: 91,
      costUsd: 1.42,
    },
    {
      id: "b6",
      generation: 2,
      idea: "Lookup table for delimiters",
      status: "kept",
      speedup: 1.29,
      ci: 0.03,
      gatesPassed: 5,
      gatesTotal: 5,
      diffLines: 40,
      costUsd: 0.97,
    },
    {
      id: "b1",
      generation: 2,
      idea: "SIMD scan for quotes",
      status: "kept",
      speedup: 1.21,
      ci: 0.03,
      gatesPassed: 5,
      gatesTotal: 5,
      diffLines: 84,
      costUsd: 1.6,
    },
    {
      id: "b4",
      generation: 2,
      idea: "Branchless field compare",
      status: "passed",
      speedup: 1.06,
      ci: 0.04,
      gatesPassed: 5,
      gatesTotal: 5,
      diffLines: 22,
      costUsd: 0.71,
    },
    {
      id: "b5",
      generation: 2,
      idea: "Batch UTF-8 validation",
      status: "running",
      gatesPassed: 3,
      gatesTotal: 5,
      diffLines: 57,
      runner: "mini-2",
      costUsd: 0.88,
    },
    {
      id: "b3",
      generation: 2,
      idea: "Memoize tokenizer",
      status: "disqualified",
      gatesPassed: 3,
      gatesTotal: 5,
      diffLines: 63,
      disqualifiedBy: { gate: "differential_test", reason: "output differs on seed 9137" },
      costUsd: 0.64,
    },
    {
      id: "b7",
      generation: 2,
      idea: "Cache parsed fixture",
      status: "disqualified",
      speedup: 2.9,
      gatesPassed: 0,
      gatesTotal: 5,
      diffLines: 12,
      disqualifiedBy: { gate: "protected_paths", reason: "edited bench/" },
      costUsd: 0.33,
    },
  ].map(
    (c, i) =>
      ({
        ...c,
        startMs: 30 * MIN + i * 30_000,
        ...(c.status === "running" ? {} : { endMs: 58 * MIN + i * 70_000 }),
      }) as Candidate,
  );
  const g3: Candidate[] = ["c1", "c2", "c3", "c4", "c5", "c6"].map((id) => ({
    id,
    generation: 3,
    idea: "waiting for generation 2",
    status: "queued",
    gatesPassed: 0,
    gatesTotal: 5,
    diffLines: 0,
    costUsd: 0,
  }));
  const notes: BlackboardNote[] = [
    {
      id: "n1",
      candidateId: "b3",
      text: "memoizing breaks on multi-byte quotes; don't retry",
      at: now - 30 * MIN,
    },
    {
      id: "n2",
      candidateId: "b1",
      text: "profile: 61% of time in quote scanning",
      at: now - 26 * MIN,
    },
    {
      id: "n3",
      candidateId: "b2",
      text: "allocations drop 9× with the arena; peak RSS +3%",
      at: now - 18 * MIN,
    },
  ];
  const run = base({
    id: "r_perf",
    template: { name: "perf.optimize", version: 1 },
    domain: "perf",
    title: "Speed up CSV parser (parse_rows)",
    ref: "acme/ingest#301",
    state: "running",
    risk: "medium",
    requesterId: "u_jun",
    stages: [
      { id: "frame", kind: "agent", state: "done", note: "yardstick approved" },
      { id: "baseline", kind: "gate", state: "done", note: "A/A ±0.8%" },
      { id: "search", kind: "loop", state: "running", note: "gen 2 of 4" },
      { id: "confirm", kind: "gate", state: "pending" },
      { id: "review", kind: "approval", state: "pending" },
      { id: "merge", kind: "effect", state: "pending" },
      { id: "live", kind: "verify_live", state: "pending" },
    ],
    costUsd: 11.4,
    agentMinutes: 212,
    wallMinutes: 95,
    ctx,
  });
  const spans: TraceNode = {
    id: "root",
    name: "perf.optimize r_perf",
    kind: "agent",
    status: "running",
    start: 0,
    children: [
      {
        id: "frame",
        name: "frame: benchmark spec",
        kind: "subagent",
        status: "done",
        start: 0,
        end: 12 * MIN,
        children: [
          {
            id: "frame.llm",
            name: "Write harness + oracle",
            kind: "llm",
            status: "done",
            start: 30_000,
            end: 10 * MIN,
            model: "Opus 5.5",
            tokensIn: 88_000,
            tokensOut: 12_400,
            cost: 1.12,
          },
        ],
      },
      {
        id: "baseline",
        name: "baseline: A/A on bench pool",
        kind: "tool",
        status: "done",
        start: 13 * MIN,
        end: 22 * MIN,
        detail: "mini-1 · 40 reps",
      },
      {
        id: "gen1",
        name: "generation 1 (6 candidates)",
        kind: "subagent",
        status: "done",
        start: 22 * MIN,
        end: 58 * MIN,
        children: g1.map((c) => ({
          id: `t.${c.id}`,
          name: `${c.id}: ${c.idea}`,
          kind: "llm" as const,
          status: "done" as const,
          start: 22 * MIN + (c.startMs ?? 0),
          end: 22 * MIN + (c.endMs ?? 0),
          model: "Sonnet 5.5",
          cost: c.costUsd,
          tokensIn: Math.round(c.costUsd * 140_000),
          tokensOut: Math.round(c.costUsd * 20_000),
        })),
      },
      {
        id: "gen2",
        name: "generation 2 (7 candidates)",
        kind: "subagent",
        status: "running",
        start: 58 * MIN,
        children: g2.map((c) => ({
          id: `t.${c.id}`,
          name: `${c.id}: ${c.idea}`,
          kind: "llm" as const,
          status:
            c.status === "running"
              ? ("running" as const)
              : c.status === "disqualified"
                ? ("failed" as const)
                : ("done" as const),
          start: 58 * MIN + (c.startMs ?? 0) - 30 * MIN,
          ...(c.endMs ? { end: 58 * MIN + c.endMs - 30 * MIN } : {}),
          model: "Sonnet 5.5",
          cost: c.costUsd,
          ...(c.disqualifiedBy
            ? { error: `${c.disqualifiedBy.gate}: ${c.disqualifiedBy.reason}` }
            : {}),
        })),
      },
    ],
  };
  return finish({
    ...run,
    fanout: {
      generation: 2,
      maxGenerations: 4,
      width: 6,
      baselineNoisePct: 0.8,
      minEffectPct: 3,
      guard: "peak RSS +10% at most",
      candidates: [...g1, ...g2, ...g3],
      blackboard: notes,
      selection: "Pareto on quick_bench speedup vs diff lines, keep 3",
    },
    claims: [{ text: "b2 + b6 together should compound to about 1.6×." }],
    trace: spans,
    timeline: tl("r_perf", [
      [t0, "system", "intake", "Target: minimize wall time of parse_rows on the large workload"],
      [
        t0 + 12 * MIN,
        "approval",
        "Jun Kato",
        "Approved the yardstick (harness, oracle, held-out inputs)",
      ],
      [t0 + 22 * MIN, "gate", "bench", "A/A noise ±0.8% < min effect / 2 (1.5%)"],
      [t0 + 58 * MIN, "stage", "search", "Generation 1 done: kept a5, a2, a4"],
      [t0 + 61 * MIN, "gate", "verifier", "b7 disqualified: protected_paths (edited bench/)"],
      [t0 + 70 * MIN, "gate", "verifier", "b3 disqualified: differential_test (seed 9137)"],
    ]),
    sandbox: {
      runner: "bench (exclusive, pinned CPUs)",
      pool: "bench",
      lease: "mini-2 · b5",
      heldBy: "agent",
    },
  });
}

function metaImprove(ctx: Ctx): RunDetail {
  const { rng, now } = ctx;
  const hash = sha(rng, "f1e0");
  const head = gitSha(rng, "aa31f09");
  const files: FileChange[] = [
    {
      path: ".factory/profiles/bugfix-small.yaml",
      added: 4,
      removed: 0,
      protected: true,
      diff: `@@ -8,6 +8,10 @@ resources:\n   skills:\n     - repo-conventions@3\n+  prechecks:\n+    # Run the new test on base before submitting; it must fail there.\n+    - id: fail_to_pass_local\n+      run: "factory gate run fail_to_pass --local"`,
    },
    {
      path: ".factory/context/conventions/fail-to-pass.md",
      added: 12,
      removed: 0,
      protected: true,
      diff: `@@ -0,0 +1,12 @@\n+# Prove the bug before fixing it\n+\n+Write the test first and run it on the base commit. If it passes there,\n+it doesn't reproduce the issue: change the test, not the fix.`,
    },
  ];
  const run = base({
    id: "r_meta",
    template: { name: "meta.improve", version: 1 },
    domain: "meta",
    title: "Add a fail_to_pass pre-check to bugfix-small",
    ref: "finding mf_0912",
    source: "ledger",
    state: "awaiting_approval",
    risk: "medium",
    requesterId: "a_factory",
    startedById: "a_factory",
    lastPusherId: "a_factory",
    stages: [
      { id: "mine", kind: "agent", state: "done", note: "9 runs in 7 days" },
      { id: "propose", kind: "agent", state: "done" },
      { id: "evaluate", kind: "gate", state: "done", note: "replay eval" },
      { id: "approve", kind: "approval", state: "waiting", note: "CODEOWNERS .factory/" },
      { id: "apply", kind: "effect", state: "pending" },
      { id: "watch", kind: "verify_live", state: "pending" },
    ],
    costUsd: 3.9,
    agentMinutes: 18,
    wallMinutes: 7 * 60,
    ctx,
  });
  return finish({
    ...run,
    artifact: {
      type: "git/pull_request",
      hash,
      patchId: rng.hex(40),
      pr: { number: 921, headSha: head },
      base: { ref: "main", sha: gitSha(rng, "0d9e44b") },
      version: 1,
    },
    evidence: [
      card(
        hash,
        "replay_eval",
        "command",
        "hard_mandatory",
        "pass",
        "first-try gate pass rate 71% → 78% on 120 held-out cases (95% CI +3.1 to +10.9)",
        {
          detail:
            "candidate vs current config, same models, held-out ledger cases\nrevert rate: unchanged · review minutes: −4% · cost per accepted: −6%",
        },
      ),
      card(
        hash,
        "no_loosening",
        "policy",
        "hard_mandatory",
        "pass",
        "no gate removed or lowered, no approver reduced, no budget raised",
      ),
      card(
        hash,
        "factory_validate",
        "command",
        "hard_mandatory",
        "pass",
        "factory validate: 0 errors",
      ),
      card(
        hash,
        "protected_paths",
        "builtin.protected_paths",
        "hard_mandatory",
        "pass",
        ".factory/ change: needs CODEOWNERS of .factory/ (never auto-approved)",
      ),
    ],
    claims: [
      {
        text: "Seen 9 times in 7 days: fail_to_pass fails because the new test already passes on base.",
      },
      { text: "Agents that run the test on base first fix the test instead of the code." },
    ],
    files,
    attempts: [{ n: 1, outcome: "passed", summary: "proposal 1 of 2 this week" }],
    policy: {
      ...devPolicy(["u_avery", "u_sam"], ctx, "CODEOWNERS .factory/"),
      escalateAt: now + 30 * HOUR,
    },
    trace: traceFor(rng, "meta.improve proposal", 3.9, 18),
    timeline: tl("r_meta", [
      [
        now - 7 * 60 * MIN,
        "system",
        "mine",
        "Fingerprint fail_to_pass/passes-on-base seen 9× in 7 days",
      ],
      [
        now - 6 * 60 * MIN,
        "agent",
        "propose",
        "One change: a pre-check and a convention for bugfix-small",
      ],
      [
        now - 3 * 60 * MIN,
        "gate",
        "replay_eval",
        "Pass: +7 pts first-try pass rate on held-out cases",
      ],
      [
        now - 3 * 60 * MIN + MIN,
        "approval",
        "coordinator",
        "Waiting for CODEOWNERS of .factory/ (never auto-approved)",
      ],
    ]),
  });
}

/* ------------------------------------------------------------------ seeded filler */

const FILLER_TITLES = [
  ["Bump vitest to 5.1.2", "deps"],
  ["Bump @types/node to 24.3", "deps"],
  ["Fix typo in the billing README", "docs"],
  ["Update CONTRIBUTING links", "docs"],
  ["Handle 429 from the tax API", "bugfix"],
  ["Remove the unused legacy flag", "chore"],
  ["Add index on invoices.customer_id", "perf"],
  ["Flaky test: orders > refunds race", "test"],
  ["Cache exchange rates for 5 minutes", "feature"],
  ["Retry S3 uploads once", "bugfix"],
  ["Bump biome to 2.6.9", "deps"],
  ["Log request ids in the worker", "chore"],
  ["Fix timezone in weekly digest", "bugfix"],
  ["Upgrade react-dom types", "deps"],
] as const;

const FILLER_STATES: RunState[] = [
  "awaiting_approval",
  "awaiting_approval",
  "awaiting_approval",
  "awaiting_approval",
  "succeeded",
  "succeeded",
  "running",
  "verifying",
  "queued",
  "failed",
  "succeeded",
  "applying",
  "rejected",
  "no_op",
];

function filler(ctx: Ctx, i: number): RunDetail {
  const { rng, now } = ctx;
  const [title, kind] = FILLER_TITLES[i % FILLER_TITLES.length] as readonly [string, string];
  const state = FILLER_STATES[i % FILLER_STATES.length] as RunState;
  const number = 430 + i * 3;
  const id = `r_${(0x1a00 + i * 37).toString(16)}`;
  // The fourth one is the requester's own run: it shows up for others, never for its requester
  const requesterId = i === 3 ? "u_avery" : rng.pick(["u_marco", "u_priya", "u_jun"]);
  const files: FileChange[] = [
    {
      path:
        kind === "docs"
          ? "README.md"
          : kind === "deps"
            ? "package.json"
            : `src/${kind}/${rng.pick(["index", "worker", "client"])}.ts`,
      added: rng.int(1, 40),
      removed: rng.int(0, 12),
      diff:
        kind === "deps"
          ? `@@ -14,7 +14,7 @@\n-    "${title.split(" ")[1]}": "^5.1.1",\n+    "${title.split(" ")[1]}": "^5.1.2",`
          : undefined,
    },
  ];
  const done = ["succeeded", "applying", "no_op"].includes(state);
  const stageState = (id: string): StageSummary["state"] => {
    const order = ["triage", "plan", "implement", "verify", "review", "merge", "live"];
    const at =
      state === "queued"
        ? 0
        : state === "running"
          ? 2
          : state === "verifying"
            ? 3
            : state === "awaiting_approval"
              ? 4
              : state === "applying"
                ? 5
                : 7;
    const k = order.indexOf(id);
    if (id === "plan") return "skipped";
    if (state === "failed" && id === "verify") return "failed";
    if (state === "rejected" && id === "review") return "failed";
    if (k < at) return "done";
    if (k === at)
      return ["running", "verifying", "applying"].includes(state)
        ? "running"
        : state === "awaiting_approval"
          ? "waiting"
          : "pending";
    return "pending";
  };
  const stages = devStages(
    Object.fromEntries(
      ["triage", "plan", "implement", "verify", "review", "merge", "live"].map((s) => [
        s,
        stageState(s),
      ]),
    ),
    {
      plan: "skipped (low)",
    },
  );
  const cost = +(0.3 + rng.next() * 4).toFixed(2);
  const minutes = rng.int(3, 40);
  const run = base({
    id,
    template: DEV,
    domain: "software",
    title: `#${number} ${title}`,
    ref: `acme/${rng.pick(["api", "web", "billing"])}#${number}`,
    state,
    risk: "low",
    requesterId,
    lastPusherId: "a_factory",
    stages,
    costUsd: cost,
    agentMinutes: minutes,
    wallMinutes: minutes + rng.int(10, 300),
    autonomy: kind === "deps" || kind === "docs" ? "shadow" : "approve",
    ctx,
  });
  if (state === "queued") return finish(run);
  const head = gitSha(rng);
  const hash = sha(rng);
  const artifact: ArtifactRef = {
    type: "git/pull_request",
    hash,
    patchId: rng.hex(40),
    pr: { number: 900 + i, headSha: head },
    base: { ref: "main", sha: gitSha(rng) },
    version: 1,
  };
  let evidence = devGates(hash, head, rng, files);
  if (state === "running") evidence = [];
  if (state === "verifying")
    evidence = evidence.map((e, k) =>
      k > 2 ? { ...e, result: "running" as const, summary: "running" } : e,
    );
  if (state === "failed")
    evidence = evidence.map((e) =>
      e.gate === "tests"
        ? { ...e, result: "fail" as const, summary: "3 failed after 2 retries" }
        : e,
    );
  const attempts: AttemptSummary[] = [
    {
      n: 1,
      outcome: state === "running" ? "running" : state === "failed" ? "failed_gates" : "passed",
      summary: state === "failed" ? "tests failed" : "passed all gates",
    },
  ];
  return finish({
    ...run,
    artifact,
    evidence,
    files,
    attempts,
    claims: [{ text: `${title}: small, mechanical change.` }],
    policy: devPolicy(
      ["u_avery", "u_priya", "u_marco"].filter((p) => p !== requesterId),
      ctx,
    ),
    ...(done
      ? {
          approvals: [
            {
              id: `ap_${id}`,
              approverId: rng.pick(["u_priya", "u_marco"].filter((p) => p !== requesterId)),
              decision: "approve" as const,
              artifactHash: hash,
              at: now - rng.int(10, 200) * MIN,
              channel: "web" as const,
            },
          ],
        }
      : {}),
    trace: traceFor(rng, `#${number} ${title}`, cost, minutes, state === "running"),
    timeline: tl(id, [
      [run.startedAt, "system", "intake", `Issue ${run.workItem.ref} labeled factory`],
      [run.startedAt + 2 * MIN, "stage", "triage", `Classified as ${kind}, low risk`],
      [run.startedAt + 5 * MIN, "agent", "implement", "Attempt 1 started"],
    ]),
  });
}

/* ------------------------------------------------------------------ ledger */

const KINDS = ["bugfix", "deps", "docs", "feature", "perf", "test"] as const;
const WEEK_MS = 7 * 24 * 3600_000;
const DIGEST = `sha256:${"7e".repeat(32)}`;

/** Failures that recur, so the fixture Insights has fingerprints and flaky tests to list. */
const FIXTURE_FAILURES: { gate: string; kind: LedgerGate["kind"]; fingerprint: string }[] = [
  { gate: "tests", kind: "command", fingerprint: "tests:billing/invoice.test.ts:rounds_half_up" },
  {
    gate: "fail_to_pass",
    kind: "builtin.fail_to_pass",
    fingerprint: "fail_to_pass:passes_on_base",
  },
  { gate: "diff_limits", kind: "builtin.diff_limits", fingerprint: "diff_limits:over_400_lines" },
];

const gateRow = (
  gate: string,
  kind: LedgerGate["kind"],
  over: Partial<LedgerGate> = {},
): LedgerGate => ({
  gate,
  kind,
  enforcement: "hard_mandatory",
  result: "pass",
  executions: 1,
  failures: 0,
  fingerprints: [],
  flaky: false,
  ...over,
});

/**
 * Ledger entries for the agent runs of the last `weeks` weeks (`dev.issue-to-pr`, `perf.optimize`),
 * valid against ledger-entry.schema.json. Week `weeks` is the one ending at `now`.
 */
function ledger(rng: Rng, weeks: number, now: number): LedgerEntry[] {
  const rows: LedgerEntry[] = [];
  for (let w = 1; w <= weeks; w++) {
    const n = rng.int(18, 30);
    for (let i = 0; i < n; i++) {
      const taskKind = rng.pick(KINDS);
      const autoShare = taskKind === "deps" || taskKind === "docs" ? 0.15 + w * 0.06 : 0;
      const decidedBy: LedgerEntry["outcome"]["decidedBy"] = rng.chance(0.08)
        ? "none"
        : rng.chance(autoShare)
          ? "auto"
          : "human";
      const r = rng.next();
      const value: LedgerOutcomeValue =
        decidedBy === "none"
          ? rng.chance(0.5)
            ? "rejected"
            : "abandoned"
          : r < 0.62
            ? "accepted_untouched"
            : r < 0.88
              ? "accepted_after_edits"
              : r < 0.95
                ? "rejected"
                : "reverted";
      const costBase = { bugfix: 3.2, deps: 0.6, docs: 0.4, feature: 7.5, perf: 14, test: 2.1 }[
        taskKind
      ];
      const usd = +(costBase * (0.5 + rng.next())).toFixed(2);
      const latencyMin = decidedBy === "human" ? Math.round(20 + rng.next() * 300 - w * 12) : 0;
      const reviewMin = decidedBy === "human" ? rng.int(2, 25) : 0;
      const failure = rng.chance(0.2) ? rng.pick(FIXTURE_FAILURES) : undefined;
      const flaky = rng.chance(0.1);
      const agentMs = rng.int(6, 40) * 60_000;
      const wallMs = agentMs + Math.max(0, latencyMin) * 60_000 + rng.int(5, 60) * 60_000;
      const finished = now - (weeks - w) * WEEK_MS - Math.round(((i + 0.5) / n) * WEEK_MS);
      const id = `L${w}x${i}`;
      const at = new Date(finished).toISOString();
      const gates: LedgerGate[] = [
        gateRow("protected_paths", "builtin.protected_paths"),
        gateRow("tests", "command", {
          ...(flaky ? { flaky: true, flakyTests: ["web/e2e/checkout.spec.ts"] } : {}),
        }),
      ];
      if (failure) {
        const row = gates.find((g) => g.gate === failure.gate);
        const failed = {
          executions: 2,
          failures: 1,
          fingerprints: [{ fingerprint: failure.fingerprint, count: 1 }],
        };
        if (row) Object.assign(row, failed);
        else gates.push(gateRow(failure.gate, failure.kind, failed));
        gates.sort((a, b) => (a.gate < b.gate ? -1 : 1));
      }
      rows.push({
        id: `le_${id}`,
        version: 12,
        runId: `r_${id}`,
        workItem: { id: `w_${id}`, title: `${taskKind} task ${w}.${i}` },
        workflow: {
          name: taskKind === "perf" ? "perf.optimize" : "dev.issue-to-pr",
          version: 1,
          digest: DIGEST,
        },
        taskKind: { value: taskKind, basis: "work_item_class" },
        source: { kind: "harness", harness: "claude-code", models: ["anthropic/claude-opus-5-5"] },
        outcome: {
          value,
          basis:
            value === "reverted"
              ? "change_reverted"
              : value === "abandoned"
                ? "run_status"
                : decidedBy === "none"
                  ? "change_closed"
                  : "approval",
          determinedAt: at,
          edits: value === "accepted_after_edits" ? 1 : 0,
          decidedBy,
          ...(value === "reverted" ? { acceptedAs: "accepted_untouched" as const } : {}),
          ...(value === "abandoned" ? { reason: "no_op" } : {}),
        },
        gates,
        attempts: { agent: failure ? 2 : 1, gatePasses: failure ? 2 : 1, retries: failure ? 1 : 0 },
        cost: { usd, byModel: [{ model: "anthropic/claude-opus-5-5", usd }] },
        time: {
          agentActiveMs: agentMs,
          wallClockMs: wallMs,
          ...(decidedBy === "human" ? { approvalLatencyMs: Math.max(1, latencyMin) * 60_000 } : {}),
          ...(reviewMin > 0 ? { humanReviewMs: reviewMin * 60_000 } : {}),
        },
        createdAt: new Date(finished - wallMs).toISOString(),
        finishedAt: at,
        updatedAt: at,
        provenance: { kind: "coordinator", node: "fixtures" },
      });
    }
  }
  return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/* ------------------------------------------------------------------ entry point */

export type FixtureOptions = { seed?: number; now?: number; fillers?: number; weeks?: number };

export const DEFAULT_SEED = 482;

export function generateFixtures(opts: FixtureOptions = {}): Fixtures {
  const now = opts.now ?? Date.UTC(2026, 10, 24, 15, 0, 0);
  const rng = createRng(opts.seed ?? DEFAULT_SEED);
  const ctx: Ctx = { rng, now };
  const runs = [
    invoiceExport(ctx),
    rdsBump(ctx),
    webhookRetry(ctx),
    specQuestion(ctx),
    auditLog(ctx),
    sreLatency(ctx),
    pgDriver(ctx),
    csvExportGateError(ctx),
    perfFanout(ctx),
    metaImprove(ctx),
    verifyOnlyPr(ctx),
  ];
  const fillers = opts.fillers ?? 14;
  for (let i = 0; i < fillers; i++) runs.push(filler(ctx, i));
  return { me: "u_avery", people: PEOPLE, runs, ledger: ledger(rng, opts.weeks ?? 8, now), now };
}
