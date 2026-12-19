import type { DaemonPtySessionView, DaemonSessionMode, RunSummary } from "@agentrail/contracts";

export type HarnessId = "claude" | "codex" | "gemini" | "opencode" | "pi" | "acp";

export type FleetExecutionMode = "sandbox" | "local_byos";

export type HarnessModelOption = {
  id: string;
  label: string;
  estimatedCostPerRunUsd: number;
};

export type HarnessCatalogEntry = {
  id: HarnessId;
  displayName: string;
  provider: string;
  summary: string;
  supportedModes: readonly FleetExecutionMode[];
  defaultMode: FleetExecutionMode;
  defaultModel: string;
  models: readonly HarnessModelOption[];
  capabilities: {
    supportsMcp: boolean;
    supportsResume: boolean;
    supportsStreaming: boolean;
    supportsSteering: boolean;
    supportsQueuedPrompts: boolean;
    supportsSubagents: boolean;
  };
};

export const AGENT_CATALOG: readonly HarnessCatalogEntry[] = [
  {
    id: "claude",
    displayName: "Claude",
    provider: "anthropic",
    summary: "Structured planning, tool execution, and multi-file edits over JSONL streams.",
    supportedModes: ["sandbox", "local_byos"],
    defaultMode: "sandbox",
    defaultModel: "claude-sonnet-4-6",
    models: [
      { id: "claude-sonnet-4-6", label: "Sonnet 4.6", estimatedCostPerRunUsd: 0.85 },
      { id: "claude-opus-4-6", label: "Opus 4.6", estimatedCostPerRunUsd: 2.1 },
      { id: "claude-haiku-4-5", label: "Haiku 4.5", estimatedCostPerRunUsd: 0.25 },
    ],
    capabilities: {
      supportsMcp: true,
      supportsResume: true,
      supportsStreaming: true,
      supportsSteering: true,
      supportsQueuedPrompts: true,
      supportsSubagents: true,
    },
  },
  {
    id: "codex",
    displayName: "Codex",
    provider: "openai",
    summary: "Fast autonomous coding and test-driven iteration via exec JSONL protocol.",
    supportedModes: ["sandbox", "local_byos"],
    defaultMode: "sandbox",
    defaultModel: "gpt-5.3-codex",
    models: [
      { id: "gpt-5.3-codex", label: "GPT-5.3 Codex", estimatedCostPerRunUsd: 0.9 },
      { id: "gpt-5.3-codex-mini", label: "GPT-5.3 Codex Mini", estimatedCostPerRunUsd: 0.3 },
    ],
    capabilities: {
      supportsMcp: true,
      supportsResume: true,
      supportsStreaming: true,
      supportsSteering: true,
      supportsQueuedPrompts: true,
      supportsSubagents: true,
    },
  },
  {
    id: "gemini",
    displayName: "Gemini",
    provider: "google",
    summary: "Large-context codebase analysis and UI/backend synthesis.",
    supportedModes: ["sandbox", "local_byos"],
    defaultMode: "sandbox",
    defaultModel: "gemini-2.5-pro",
    models: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", estimatedCostPerRunUsd: 0.7 },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", estimatedCostPerRunUsd: 0.2 },
    ],
    capabilities: {
      supportsMcp: true,
      supportsResume: true,
      supportsStreaming: true,
      supportsSteering: true,
      supportsQueuedPrompts: true,
      supportsSubagents: true,
    },
  },
  {
    id: "opencode",
    displayName: "OpenCode",
    provider: "multi",
    summary: "Provider-agnostic open harness supporting custom model proxies.",
    supportedModes: ["sandbox", "local_byos"],
    defaultMode: "sandbox",
    defaultModel: "opencode-default",
    models: [
      { id: "opencode-default", label: "Workspace Default", estimatedCostPerRunUsd: 0.6 },
      { id: "opencode-fast", label: "Fast Reasoning", estimatedCostPerRunUsd: 0.25 },
    ],
    capabilities: {
      supportsMcp: true,
      supportsResume: true,
      supportsStreaming: true,
      supportsSteering: true,
      supportsQueuedPrompts: true,
      supportsSubagents: false,
    },
  },
  {
    id: "pi",
    displayName: "Pi",
    provider: "multi",
    summary: "Lightweight, low-overhead terminal agent tuned for tight edit loops.",
    supportedModes: ["sandbox", "local_byos"],
    defaultMode: "sandbox",
    defaultModel: "pi-standard",
    models: [
      { id: "pi-standard", label: "Pi Standard", estimatedCostPerRunUsd: 0.45 },
      { id: "pi-lite", label: "Pi Lite", estimatedCostPerRunUsd: 0.18 },
    ],
    capabilities: {
      supportsMcp: true,
      supportsResume: true,
      supportsStreaming: true,
      supportsSteering: false,
      supportsQueuedPrompts: true,
      supportsSubagents: false,
    },
  },
  {
    id: "acp",
    displayName: "ACP",
    provider: "acp",
    summary: "Agent Client Protocol bridge for external compliant agent runtimes.",
    supportedModes: ["sandbox", "local_byos"],
    defaultMode: "sandbox",
    defaultModel: "acp-auto",
    models: [{ id: "acp-auto", label: "ACP Negotiated", estimatedCostPerRunUsd: 0.75 }],
    capabilities: {
      supportsMcp: true,
      supportsResume: true,
      supportsStreaming: true,
      supportsSteering: true,
      supportsQueuedPrompts: true,
      supportsSubagents: true,
    },
  },
] as const;

export function getHarnessEntry(id: string): HarnessCatalogEntry | undefined {
  return AGENT_CATALOG.find((entry) => entry.id === id);
}

export const MAX_FLEET_VARIANTS = 8;
export const MIN_FLEET_VARIANTS = 1;

export type FleetVariantInput = {
  label: string;
  harness: HarnessId;
  model?: string;
  mode?: FleetExecutionMode;
};

export type FleetDispatchInput = {
  prompt: string;
  repo: string;
  baseBranch: string;
  variants: readonly FleetVariantInput[];
  copyCaches?: boolean;
};

export type FleetVariantPlan = {
  index: number;
  label: string;
  harness: HarnessId;
  model: string;
  mode: FleetExecutionMode;
  branch: string;
  worktreeSlug: string;
  estimatedCostUsd: number;
};

export type FleetDispatchPlan = {
  prompt: string;
  repo: string;
  baseBranch: string;
  copyCaches: boolean;
  variants: readonly FleetVariantPlan[];
  estimatedTotalUsd: number;
  hasDirectLocal: boolean;
  warnings: readonly string[];
};

export type FleetDispatchResult =
  | { ok: true; plan: FleetDispatchPlan }
  | { ok: false; errors: readonly string[] };

function isSafeGitRef(ref: string): boolean {
  if (!ref || ref.length > 256) return false;
  if (ref === "@" || ref === "HEAD" || ref.startsWith("-") || ref.endsWith(".")) return false;
  if (ref.includes("..") || ref.includes("@{") || /[\s~^:?*[\\]/.test(ref)) return false;
  for (let i = 0; i < ref.length; i += 1) {
    const code = ref.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return ref
    .split("/")
    .every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"));
}

export function slugifyBranchSegment(raw: string, maxLen = 32): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  return cleaned || "task";
}

export function buildFleetDispatchPlan(input: FleetDispatchInput): FleetDispatchResult {
  const errors: string[] = [];
  const prompt = input.prompt.trim();
  const repo = input.repo.trim();
  const baseBranch = input.baseBranch.trim();

  if (!prompt) errors.push("Task prompt is required.");
  if (prompt.length > 16_384) errors.push("Task prompt must be at most 16,384 characters.");
  if (!repo || repo.length > 512) errors.push("Repository is required.");
  if (!isSafeGitRef(baseBranch)) {
    errors.push("Base branch must be a valid Git branch reference.");
  }

  if (input.variants.length < MIN_FLEET_VARIANTS) {
    errors.push(`Select at least ${MIN_FLEET_VARIANTS} agent variant to launch.`);
  }
  if (input.variants.length > MAX_FLEET_VARIANTS) {
    errors.push(`A parallel fleet supports at most ${MAX_FLEET_VARIANTS} variants.`);
  }

  const seenLabels = new Set<string>();
  const seenBranches = new Set<string>();
  const taskSlug = slugifyBranchSegment(prompt.split("\n")[0] ?? "fleet", 28);
  const variants: FleetVariantPlan[] = [];
  let hasDirectLocal = false;

  for (let i = 0; i < input.variants.length; i += 1) {
    const v = input.variants[i];
    if (!v) continue;
    const label = v.label.trim();
    if (!label || label.length > 80) {
      errors.push(`Variant #${i + 1} requires a label (1–80 characters).`);
      continue;
    }
    const labelKey = label.toLowerCase();
    if (seenLabels.has(labelKey)) {
      errors.push(`Duplicate variant label "${label}". Labels must be unique.`);
      continue;
    }
    seenLabels.add(labelKey);

    const catalogEntry = getHarnessEntry(v.harness);
    if (!catalogEntry) {
      errors.push(`Unknown harness "${String(v.harness)}" on variant "${label}".`);
      continue;
    }

    const mode: FleetExecutionMode = v.mode ?? catalogEntry.defaultMode;
    if (!catalogEntry.supportedModes.includes(mode)) {
      errors.push(`Harness "${catalogEntry.id}" does not support execution mode "${mode}".`);
      continue;
    }
    if (mode === "local_byos") {
      hasDirectLocal = true;
    }

    const modelId = (v.model ?? catalogEntry.defaultModel).trim();
    const matchedModel = catalogEntry.models.find((m) => m.id === modelId);
    const estimatedCostUsd =
      mode === "local_byos"
        ? 0
        : (matchedModel?.estimatedCostPerRunUsd ??
          catalogEntry.models[0]?.estimatedCostPerRunUsd ??
          0.5);

    const variantSlug = slugifyBranchSegment(`${catalogEntry.id}-${label}`, 36);
    let branch = `fleet/${taskSlug}/${variantSlug}`;
    if (seenBranches.has(branch)) {
      branch = `fleet/${taskSlug}/${variantSlug}-${i + 1}`;
    }
    seenBranches.add(branch);

    variants.push({
      index: i,
      label,
      harness: catalogEntry.id,
      model: modelId || catalogEntry.defaultModel,
      mode,
      branch,
      worktreeSlug: `${taskSlug}-${variantSlug}`,
      estimatedCostUsd,
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const warnings: string[] = [];
  if (hasDirectLocal) {
    warnings.push(
      "Direct Local (BYOS) is selected for one or more variants: the Rule of Two is NOT enforced. A worktree isolates files, not privileges; agents run on the host under your local CLI login.",
    );
  }

  const estimatedTotalUsd =
    Math.round(variants.reduce((sum, v) => sum + v.estimatedCostUsd, 0) * 100) / 100;

  return {
    ok: true,
    plan: {
      prompt,
      repo,
      baseBranch,
      copyCaches: input.copyCaches ?? true,
      variants,
      estimatedTotalUsd,
      hasDirectLocal,
      warnings,
    },
  };
}

// ─── Coordinator DAG ───────────────────────────────────────────────────────────────────────────

export type CoordinatorGateSummary = {
  passed: number;
  total: number;
  failed: number;
  status: "pass" | "fail" | "running" | "pending";
};

export type CoordinatorTreeNode = {
  id: string;
  kind: "run" | "session";
  title: string;
  runId?: string;
  parentRunId?: string;
  mode: DaemonSessionMode;
  status: string;
  activeStage?: string;
  harness?: string;
  branch?: string;
  ownCostUsd: number;
  aggregatedCostUsd: number;
  gates: CoordinatorGateSummary;
  aggregatedGates: {
    passed: number;
    total: number;
    failed: number;
    allPassed: boolean;
  };
  unreadCount: number;
  queuedPrompts: number;
  attachedSessions: readonly DaemonPtySessionView[];
  depth: number;
  children: readonly CoordinatorTreeNode[];
};

export type CoordinatorDag = {
  roots: readonly CoordinatorTreeNode[];
  totalNodes: number;
  totalCostUsd: number;
  totalUnread: number;
  activeCount: number;
};

const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "running",
  "verifying",
  "applying",
  "awaiting_approval",
  "awaiting_input",
]);

function gateStatusOf(run: RunSummary): CoordinatorGateSummary {
  const { passed, total, failed, error } = run.gates;
  const bad = failed + error;
  const status: CoordinatorGateSummary["status"] =
    total === 0 ? "pending" : bad > 0 ? "fail" : passed >= total ? "pass" : "running";
  return { passed, total, failed: bad, status };
}

function roundUsd(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Builds a parent/child coordinator + sub-agent delegation tree from Software Factory runs and
 * `factoryd` PTY sessions, aggregating cost, gate pass status, unread counts, and queued prompts.
 */
export function buildCoordinatorDag(
  runs: readonly RunSummary[],
  sessions: readonly DaemonPtySessionView[],
): CoordinatorDag {
  const runsById = new Map<string, RunSummary>();
  for (const run of runs) runsById.set(run.id, run);

  const sessionsByRunId = new Map<string, DaemonPtySessionView[]>();
  const standaloneSessions: DaemonPtySessionView[] = [];
  for (const session of sessions) {
    if (session.runId && runsById.has(session.runId)) {
      const list = sessionsByRunId.get(session.runId) ?? [];
      list.push(session);
      sessionsByRunId.set(session.runId, list);
    } else {
      standaloneSessions.push(session);
    }
  }

  const childrenMap = new Map<string, Set<string>>();
  for (const run of runs) {
    if (run.parentRunId && runsById.has(run.parentRunId) && run.parentRunId !== run.id) {
      const set = childrenMap.get(run.parentRunId) ?? new Set<string>();
      set.add(run.id);
      childrenMap.set(run.parentRunId, set);
    }
    for (const childId of run.childRunIds ?? []) {
      if (runsById.has(childId) && childId !== run.id) {
        const set = childrenMap.get(run.id) ?? new Set<string>();
        set.add(childId);
        childrenMap.set(run.id, set);
      }
    }
  }

  const childIds = new Set<string>();
  for (const kids of childrenMap.values()) {
    for (const id of kids) childIds.add(id);
  }

  const buildRunNode = (
    runId: string,
    depth: number,
    ancestors: Set<string>,
  ): CoordinatorTreeNode => {
    const run = runsById.get(runId);
    if (!run) {
      throw new Error(`Unexpected missing run: ${runId}`);
    }
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(runId);

    const attached = sessionsByRunId.get(run.id) ?? [];
    const childRunIds = [...(childrenMap.get(run.id) ?? [])].filter(
      (cid) => !nextAncestors.has(cid),
    );
    const children = childRunIds.map((cid) => buildRunNode(cid, depth + 1, nextAncestors));

    const ownGates = gateStatusOf(run);
    const aggPassed =
      ownGates.passed + children.reduce((sum, c) => sum + c.aggregatedGates.passed, 0);
    const aggTotal = ownGates.total + children.reduce((sum, c) => sum + c.aggregatedGates.total, 0);
    const aggFailed =
      ownGates.failed + children.reduce((sum, c) => sum + c.aggregatedGates.failed, 0);

    const ownUnread = attached.reduce((sum, s) => sum + Math.max(0, s.unreadCount), 0);
    const totalUnread = ownUnread + children.reduce((sum, c) => sum + c.unreadCount, 0);

    const ownQueued = attached.reduce((sum, s) => sum + Math.max(0, s.queuedPrompts), 0);
    const totalQueued = ownQueued + children.reduce((sum, c) => sum + c.queuedPrompts, 0);

    const ownCostUsd = roundUsd(run.cost.usd);
    const aggregatedCostUsd = roundUsd(
      ownCostUsd + children.reduce((sum, c) => sum + c.aggregatedCostUsd, 0),
    );

    const primarySession = attached[0];
    const mode: DaemonSessionMode = primarySession?.mode ?? "sandbox";
    const activeStage =
      run.currentStage ??
      run.stages.find((st) => st.state === "running" || st.state === "waiting")?.id;

    return {
      id: run.id,
      kind: "run",
      title: run.workItem.title,
      runId: run.id,
      ...(run.parentRunId ? { parentRunId: run.parentRunId } : {}),
      mode,
      status: run.status,
      ...(activeStage ? { activeStage } : {}),
      ...(primarySession?.harness ? { harness: primarySession.harness } : {}),
      ...(primarySession?.branch ? { branch: primarySession.branch } : {}),
      ownCostUsd,
      aggregatedCostUsd,
      gates: ownGates,
      aggregatedGates: {
        passed: aggPassed,
        total: aggTotal,
        failed: aggFailed,
        allPassed: aggTotal > 0 && aggFailed === 0 && aggPassed >= aggTotal,
      },
      unreadCount: totalUnread,
      queuedPrompts: totalQueued,
      attachedSessions: attached,
      depth,
      children,
    };
  };

  const rootRunIds = runs.filter((r) => !childIds.has(r.id)).map((r) => r.id);
  // If every run is part of a cycle, fall back to deterministic root selection
  const visitedInRoots = new Set<string>();
  const collectVisited = (node: CoordinatorTreeNode) => {
    visitedInRoots.add(node.id);
    for (const c of node.children) collectVisited(c);
  };

  const runRoots: CoordinatorTreeNode[] = [];
  for (const id of rootRunIds) {
    const tree = buildRunNode(id, 0, new Set());
    collectVisited(tree);
    runRoots.push(tree);
  }
  for (const run of runs) {
    if (!visitedInRoots.has(run.id)) {
      const tree = buildRunNode(run.id, 0, new Set());
      collectVisited(tree);
      runRoots.push(tree);
    }
  }

  const sessionRoots: CoordinatorTreeNode[] = standaloneSessions.map((session) => ({
    id: `session:${session.id}`,
    kind: "session",
    title: session.title,
    mode: session.mode,
    status: session.status,
    ...(session.harness ? { harness: session.harness } : {}),
    ...(session.branch ? { branch: session.branch } : {}),
    ownCostUsd: 0,
    aggregatedCostUsd: 0,
    gates: { passed: 0, total: 0, failed: 0, status: "pending" },
    aggregatedGates: { passed: 0, total: 0, failed: 0, allPassed: false },
    unreadCount: Math.max(0, session.unreadCount),
    queuedPrompts: Math.max(0, session.queuedPrompts),
    attachedSessions: [session],
    depth: 0,
    children: [],
  }));

  const roots = [...runRoots, ...sessionRoots];
  let totalNodes = 0;
  let activeCount = 0;
  const countTree = (node: CoordinatorTreeNode) => {
    totalNodes += 1;
    if (
      (node.kind === "run" && ACTIVE_RUN_STATUSES.has(node.status)) ||
      (node.kind === "session" &&
        (node.status === "running" ||
          node.status === "starting" ||
          node.status === "waiting_input"))
    ) {
      activeCount += 1;
    }
    for (const c of node.children) countTree(c);
  };
  for (const root of roots) countTree(root);

  return {
    roots,
    totalNodes,
    totalCostUsd: roundUsd(roots.reduce((sum, r) => sum + r.aggregatedCostUsd, 0)),
    totalUnread: roots.reduce((sum, r) => sum + r.unreadCount, 0),
    activeCount,
  };
}

// ─── Harness Switch & Context Handoff ──────────────────────────────────────────────────────────

export type SessionHistoryMessage = {
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  at?: string;
  toolName?: string;
};

export type HarnessSwitchPlan = {
  sessionId: string;
  fromHarness: string;
  toHarness: HarnessId;
  toModel: string;
  mode: DaemonSessionMode;
  worktreePath: string;
  branch?: string;
  preservedMessageCount: number;
  omittedMessageCount: number;
  handoffMarkdown: string;
};

export type HarnessSwitchResult =
  | { ok: true; plan: HarnessSwitchPlan }
  | { ok: false; error: string };

function redactInlineSecrets(text: string): string {
  return text
    .replace(/\b(?:sk|pk|ghp|gho|ghu|ghs|xoxb|xoxp|sfrun)_[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}/gi, "$1[REDACTED]");
}

/**
 * Builds a normalized context handoff summary so switching a live session's backing agent
 * preserves conversation history and worktree context cleanly without leaking credentials.
 */
export function switchSessionHarness(
  session: DaemonPtySessionView,
  nextHarness: HarnessId,
  history: readonly SessionHistoryMessage[],
  options?: { nextModel?: string; maxMessages?: number },
): HarnessSwitchResult {
  const target = getHarnessEntry(nextHarness);
  if (!target) {
    return { ok: false, error: `Unknown target harness "${String(nextHarness)}".` };
  }
  const fromHarness = session.harness ?? "unknown";
  if (fromHarness === nextHarness && !options?.nextModel) {
    return {
      ok: false,
      error: `Session "${session.id}" is already running on harness "${nextHarness}".`,
    };
  }

  const maxMessages = Math.max(1, Math.min(options?.maxMessages ?? 24, 100));
  const nonEmpty = history.filter((m) => m.text.trim().length > 0);
  const kept = nonEmpty.slice(-maxMessages);
  const omittedMessageCount = Math.max(0, nonEmpty.length - kept.length);

  const lines: string[] = [
    `# Context Handoff: ${fromHarness} → ${target.displayName}`,
    "",
    `- **Session:** \`${session.id}\` (${session.title})`,
    `- **Worktree:** \`${session.worktreePath}\``,
    ...(session.branch ? [`- **Branch:** \`${session.branch}\``] : []),
    `- **Execution mode:** \`${session.mode}\``,
    `- **Target model:** \`${options?.nextModel ?? target.defaultModel}\``,
  ];

  if (omittedMessageCount > 0) {
    lines.push(`- **History note:** ${omittedMessageCount} earlier messages condensed.`);
  }

  lines.push("", "## Preserved Conversation Transcript", "");
  if (kept.length === 0) {
    lines.push("_No prior messages recorded._");
  } else {
    for (const msg of kept) {
      const label =
        msg.role === "tool" && msg.toolName ? `TOOL (${msg.toolName})` : msg.role.toUpperCase();
      const body = redactInlineSecrets(msg.text.trim()).slice(0, 800);
      lines.push(`- **${label}:** ${body.replace(/\r?\n/g, " ")}`);
    }
  }

  return {
    ok: true,
    plan: {
      sessionId: session.id,
      fromHarness,
      toHarness: target.id,
      toModel: options?.nextModel ?? target.defaultModel,
      mode: session.mode,
      worktreePath: session.worktreePath,
      ...(session.branch ? { branch: session.branch } : {}),
      preservedMessageCount: kept.length,
      omittedMessageCount,
      handoffMarkdown: lines.join("\n"),
    },
  };
}

// ─── Account Failover Policy ───────────────────────────────────────────────────────────────────

export type AccountProfile = {
  id: string;
  label: string;
  provider: string;
  harness?: HarnessId;
  /** Lower number = higher selection priority. */
  priority: number;
  enabled: boolean;
  /** Non-secret hint such as "org-primary" or "backup-seat-2". Never stores keys/tokens. */
  accountHint?: string;
  cooldownUntilMs?: number;
  lastRateLimitedAtMs?: number;
};

export type FailoverAuditEvent = {
  id: string;
  atMs: number;
  provider: string;
  fromProfileId: string;
  toProfileId?: string;
  reason: "rate_limited" | "quota_exhausted";
  cooldownUntilMs: number;
  outcome: "switched" | "exhausted" | "blocked_by_limit";
};

export type AccountFailoverPolicy = {
  enabled: boolean;
  defaultCooldownMs: number;
  maxFailoversPerHour: number;
  auditLog: readonly FailoverAuditEvent[];
};

export const DEFAULT_ACCOUNT_FAILOVER_POLICY: AccountFailoverPolicy = {
  enabled: true,
  defaultCooldownMs: 15 * 60_000,
  maxFailoversPerHour: 12,
  auditLog: [],
};

export type AccountFailoverResult =
  | {
      ok: true;
      selectedProfile: AccountProfile;
      updatedProfiles: AccountProfile[];
      auditEvent: FailoverAuditEvent;
    }
  | {
      ok: false;
      reason: "disabled" | "profile_not_found" | "no_available_backup" | "failover_limit_reached";
      updatedProfiles: AccountProfile[];
      auditEvent?: FailoverAuditEvent;
    };

/**
 * Deterministic rate-limit failover across configured backup provider/subscription profiles.
 * Updates cooldown windows and emits a secret-free audit trail entry.
 */
export function selectNextAccountProfile(
  profiles: readonly AccountProfile[],
  rateLimitedId: string,
  nowMs: number,
  policy: AccountFailoverPolicy = DEFAULT_ACCOUNT_FAILOVER_POLICY,
  reason: FailoverAuditEvent["reason"] = "rate_limited",
): AccountFailoverResult {
  const limited = profiles.find((p) => p.id === rateLimitedId);
  if (!limited) {
    return { ok: false, reason: "profile_not_found", updatedProfiles: [...profiles] };
  }

  const cooldownMs = Math.max(1_000, policy.defaultCooldownMs);
  const cooldownUntilMs = nowMs + cooldownMs;

  const updatedProfiles: AccountProfile[] = profiles.map((p): AccountProfile => {
    if (p.id === rateLimitedId) {
      return { ...p, cooldownUntilMs, lastRateLimitedAtMs: nowMs };
    }
    // Clear expired cooldowns so state stays tidy and deterministic
    if (p.cooldownUntilMs !== undefined && p.cooldownUntilMs <= nowMs) {
      const { cooldownUntilMs: _expired, ...rest } = p;
      return rest;
    }
    return { ...p };
  });

  if (!policy.enabled) {
    return { ok: false, reason: "disabled", updatedProfiles };
  }

  const recentHourStart = nowMs - 3_600_000;
  const recentSwitches = policy.auditLog.filter(
    (entry) => entry.outcome === "switched" && entry.atMs >= recentHourStart,
  ).length;

  const auditId = `fo_${nowMs.toString(36)}_${rateLimitedId}`;

  if (recentSwitches >= policy.maxFailoversPerHour) {
    const auditEvent: FailoverAuditEvent = {
      id: auditId,
      atMs: nowMs,
      provider: limited.provider,
      fromProfileId: limited.id,
      reason,
      cooldownUntilMs,
      outcome: "blocked_by_limit",
    };
    return { ok: false, reason: "failover_limit_reached", updatedProfiles, auditEvent };
  }

  const candidates = updatedProfiles
    .filter(
      (p) =>
        p.id !== limited.id &&
        p.enabled &&
        p.provider === limited.provider &&
        (p.cooldownUntilMs === undefined || p.cooldownUntilMs <= nowMs),
    )
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  const next = candidates[0];
  if (!next) {
    const auditEvent: FailoverAuditEvent = {
      id: auditId,
      atMs: nowMs,
      provider: limited.provider,
      fromProfileId: limited.id,
      reason,
      cooldownUntilMs,
      outcome: "exhausted",
    };
    return { ok: false, reason: "no_available_backup", updatedProfiles, auditEvent };
  }

  const auditEvent: FailoverAuditEvent = {
    id: auditId,
    atMs: nowMs,
    provider: limited.provider,
    fromProfileId: limited.id,
    toProfileId: next.id,
    reason,
    cooldownUntilMs,
    outcome: "switched",
  };

  return {
    ok: true,
    selectedProfile: next,
    updatedProfiles,
    auditEvent,
  };
}

// ─── Prompt Queue Reducer ──────────────────────────────────────────────────────────────────────

export type QueuedPromptItem = {
  id: string;
  text: string;
  enqueuedAt: string;
};

export type PromptQueueState = {
  items: readonly QueuedPromptItem[];
  lastDispatched?: QueuedPromptItem;
  interruptedCount: number;
};

export function createPromptQueue(items: readonly QueuedPromptItem[] = []): PromptQueueState {
  return {
    items: [...items],
    interruptedCount: 0,
  };
}

export function enqueuePrompt(
  state: PromptQueueState,
  item: { id: string; text: string; enqueuedAt?: string },
): PromptQueueState {
  const text = item.text.trim();
  if (!text) return state;
  if (state.items.some((existing) => existing.id === item.id)) return state;
  return {
    ...state,
    items: [
      ...state.items,
      { id: item.id, text, enqueuedAt: item.enqueuedAt ?? new Date().toISOString() },
    ],
  };
}

export function removeQueuedPrompt(state: PromptQueueState, id: string): PromptQueueState {
  const next = state.items.filter((item) => item.id !== id);
  if (next.length === state.items.length) return state;
  return { ...state, items: next };
}

export function reorderQueuedPrompt(
  state: PromptQueueState,
  fromIndex: number,
  toIndex: number,
): PromptQueueState {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= state.items.length ||
    toIndex >= state.items.length
  ) {
    return state;
  }
  const copy = [...state.items];
  const [moved] = copy.splice(fromIndex, 1);
  if (!moved) return state;
  copy.splice(toIndex, 0, moved);
  return { ...state, items: copy };
}

export function popNextForIdle(state: PromptQueueState): {
  state: PromptQueueState;
  next?: QueuedPromptItem;
} {
  const [next, ...rest] = state.items;
  if (!next) return { state };
  return {
    next,
    state: {
      ...state,
      items: rest,
      lastDispatched: next,
    },
  };
}

export function flushWithInterrupt(state: PromptQueueState): {
  state: PromptQueueState;
  flushed: readonly QueuedPromptItem[];
  combinedPrompt: string;
} {
  if (state.items.length === 0) {
    return { state, flushed: [], combinedPrompt: "" };
  }
  const flushed = [...state.items];
  const combinedPrompt = flushed.map((item) => item.text).join("\n\n");
  const last = flushed[flushed.length - 1];
  return {
    flushed,
    combinedPrompt,
    state: {
      items: [],
      ...(last ? { lastDispatched: last } : {}),
      interruptedCount: state.interruptedCount + 1,
    },
  };
}
