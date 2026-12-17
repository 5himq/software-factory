import type {
  ContextSearchHit,
  RunSummary,
  SessionVaultHit,
  WorktreeHookConfig,
} from "@agentrail/contracts";

// ─── Session Vault Merging, Filtering & Ranking ────────────────────────────────────────────────

export type VaultSourceFilter = "all" | "run" | "pty" | "context";

export type VaultMergeOptions = {
  query?: string;
  source?: VaultSourceFilter;
  harness?: string;
  repo?: string;
  limit?: number;
  nowMs?: number;
};

export type RankedVaultHit = SessionVaultHit & {
  score: number;
};

export type HighlightSegment = {
  text: string;
  matched: boolean;
};

function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

function parseTimestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function runToVaultHit(run: RunSummary): SessionVaultHit {
  const snippetParts = [
    run.detail,
    `${run.workflow.name} v${run.workflow.version}`,
    `status: ${run.status}`,
    run.currentStage ? `stage: ${run.currentStage}` : undefined,
    `gates ${run.gates.passed}/${run.gates.total}`,
  ].filter((part): part is string => Boolean(part && part.trim().length > 0));

  return {
    id: run.id,
    source: "run",
    title: run.workItem.title,
    snippet: snippetParts.join(" · "),
    ...(run.artifact?.git?.repo ? { repo: run.artifact.git.repo } : {}),
    runId: run.id,
    updatedAt: run.updatedAt,
  };
}

function contextToVaultHit(hit: ContextSearchHit): SessionVaultHit {
  const snippet =
    hit.snippet?.trim() ||
    [hit.kind, hit.tags.length > 0 ? hit.tags.map((t) => `#${t}`).join(" ") : undefined]
      .filter(Boolean)
      .join(" · ");
  const repo = hit.scope.level === "team" ? undefined : hit.scope.repository;

  return {
    id: hit.id,
    source: "context",
    title: hit.title,
    snippet,
    ...(repo ? { repo } : {}),
    ...(hit.runId ? { runId: hit.runId } : {}),
    updatedAt: hit.written.at,
  };
}

function dedupeKey(hit: SessionVaultHit): string {
  if (hit.source === "run" && hit.runId) return `run:${hit.runId}`;
  if (hit.source === "pty" && hit.sessionId) return `pty:${hit.sessionId}`;
  return `${hit.source}:${hit.id}`;
}

function mergeTwoHits(existing: SessionVaultHit, incoming: SessionVaultHit): SessionVaultHit {
  const existingMs = parseTimestampMs(existing.updatedAt);
  const incomingMs = parseTimestampMs(incoming.updatedAt);
  const newer = incomingMs >= existingMs ? incoming : existing;
  const older = incomingMs >= existingMs ? existing : incoming;
  return {
    ...older,
    ...newer,
    snippet: newer.snippet.length >= older.snippet.length ? newer.snippet : older.snippet,
    ...((newer.harness ?? older.harness) ? { harness: newer.harness ?? older.harness } : {}),
    ...((newer.repo ?? older.repo) ? { repo: newer.repo ?? older.repo } : {}),
    ...((newer.runId ?? older.runId) ? { runId: newer.runId ?? older.runId } : {}),
    ...((newer.sessionId ?? older.sessionId)
      ? { sessionId: newer.sessionId ?? older.sessionId }
      : {}),
  };
}

function scoreVaultHit(hit: SessionVaultHit, tokens: readonly string[], nowMs: number): number {
  const titleLower = hit.title.toLowerCase();
  const snippetLower = hit.snippet.toLowerCase();
  const metaLower = [hit.repo ?? "", hit.harness ?? "", hit.runId ?? "", hit.sessionId ?? ""]
    .join(" ")
    .toLowerCase();

  let relevance = 0;
  if (tokens.length > 0) {
    for (const token of tokens) {
      let matchedToken = false;
      if (titleLower === token) {
        relevance += 40;
        matchedToken = true;
      } else if (titleLower.includes(token)) {
        relevance += 22;
        matchedToken = true;
      }
      if (snippetLower.includes(token)) {
        relevance += 12;
        matchedToken = true;
      }
      if (metaLower.includes(token)) {
        relevance += 8;
        matchedToken = true;
      }
      // Require all search terms to match somewhere in the record
      if (!matchedToken) return -1;
    }
  } else {
    relevance = 10;
  }

  // Smooth recency bonus (0..15 points decaying over ~30 days)
  const ageHours = Math.max(0, (nowMs - parseTimestampMs(hit.updatedAt)) / 3_600_000);
  const recencyBonus = 15 / (1 + ageHours / 24);
  return Math.round((relevance + recencyBonus) * 100) / 100;
}

/**
 * Merges and deduplicates Session Vault hits across `factoryd` PTY sessions, Software Factory
 * runs, and Team Context records, filtered and ranked by relevance + recency.
 */
export function mergeVaultSources(
  daemonHits: readonly SessionVaultHit[],
  runs: readonly RunSummary[],
  contextHits: readonly ContextSearchHit[],
  options: VaultMergeOptions = {},
): RankedVaultHit[] {
  const deduped = new Map<string, SessionVaultHit>();
  const allRaw: SessionVaultHit[] = [
    ...daemonHits,
    ...runs.map(runToVaultHit),
    ...contextHits.map(contextToVaultHit),
  ];

  for (const hit of allRaw) {
    const key = dedupeKey(hit);
    const prev = deduped.get(key);
    deduped.set(key, prev ? mergeTwoHits(prev, hit) : hit);
  }

  const tokens = tokenizeQuery(options.query ?? "");
  const sourceFilter = options.source ?? "all";
  const harnessFilter = options.harness?.trim().toLowerCase();
  const repoFilter = options.repo?.trim().toLowerCase();
  const nowMs = options.nowMs ?? Date.now();

  const ranked: RankedVaultHit[] = [];
  for (const hit of deduped.values()) {
    if (sourceFilter !== "all" && hit.source !== sourceFilter) continue;
    if (harnessFilter && (hit.harness ?? "").toLowerCase() !== harnessFilter) continue;
    if (repoFilter && (hit.repo ?? "").toLowerCase() !== repoFilter) continue;

    const score = scoreVaultHit(hit, tokens, nowMs);
    if (score < 0) continue;
    ranked.push({ ...hit, score });
  }

  ranked.sort(
    (a, b) =>
      b.score - a.score ||
      parseTimestampMs(b.updatedAt) - parseTimestampMs(a.updatedAt) ||
      a.id.localeCompare(b.id),
  );

  if (options.limit !== undefined && options.limit >= 0) {
    return ranked.slice(0, options.limit);
  }
  return ranked;
}

/**
 * Splits a text snippet into plain and matched segments for safe React highlighting without HTML injection.
 */
export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const tokens = [...new Set(tokenizeQuery(query))].sort((a, b) => b.length - a.length);
  if (!text || tokens.length === 0) {
    return [{ text, matched: false }];
  }

  const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = text.split(regex).filter((p) => p.length > 0);
  return parts.map((part) => ({
    text: part,
    matched: tokens.some((t) => part.toLowerCase() === t),
  }));
}

// ─── Skills, Agent Guides, Hooks, Plugins & Connectors ─────────────────────────────────────────

export type SkillSourceKind = "repo_skills" | "agents_md" | "factory_agents";

export type SkillEntry = {
  id: string;
  name: string;
  path: string;
  description: string;
  source: SkillSourceKind;
  triggers?: readonly string[];
  previewMarkdown?: string;
  updatedAt?: string;
};

export type HookPhase = "postCreate" | "preRemove" | "envCopy" | "sharedCaches";

export type HookTrustState = "committed_head" | "approved_digest" | "untrusted_working_tree";

export type HookEntry = {
  id: string;
  phase: HookPhase;
  sourcePath: string;
  commands: readonly string[];
  trust: HookTrustState;
  contentDigest?: string;
  executionTarget: "sandbox" | "host_requires_consent";
  description?: string;
};

export function hooksFromWorktreeConfig(
  config: WorktreeHookConfig,
  meta: {
    sourcePath?: string;
    trust: HookTrustState;
    contentDigest?: string;
    executionTarget?: HookEntry["executionTarget"];
  },
): HookEntry[] {
  const sourcePath = meta.sourcePath ?? ".factory/worktree.yaml";
  const executionTarget = meta.executionTarget ?? "sandbox";
  const entries: HookEntry[] = [];

  if (config.postCreate && config.postCreate.length > 0) {
    entries.push({
      id: `${sourcePath}:postCreate`,
      phase: "postCreate",
      sourcePath,
      commands: [...config.postCreate],
      trust: meta.trust,
      ...(meta.contentDigest ? { contentDigest: meta.contentDigest } : {}),
      executionTarget,
      description: "Runs after a worktree is created to bootstrap dependencies or generated code.",
    });
  }
  if (config.preRemove && config.preRemove.length > 0) {
    entries.push({
      id: `${sourcePath}:preRemove`,
      phase: "preRemove",
      sourcePath,
      commands: [...config.preRemove],
      trust: meta.trust,
      ...(meta.contentDigest ? { contentDigest: meta.contentDigest } : {}),
      executionTarget,
      description: "Runs before a worktree is removed to clean up temporary services.",
    });
  }
  if (config.envCopy && config.envCopy.length > 0) {
    entries.push({
      id: `${sourcePath}:envCopy`,
      phase: "envCopy",
      sourcePath,
      commands: config.envCopy.map((file) => `copy ${file}`),
      trust: meta.trust,
      ...(meta.contentDigest ? { contentDigest: meta.contentDigest } : {}),
      executionTarget,
      description: "Declared non-secret template files copied into new worktrees.",
    });
  }
  if (config.sharedCaches && config.sharedCaches.length > 0) {
    entries.push({
      id: `${sourcePath}:sharedCaches`,
      phase: "sharedCaches",
      sourcePath,
      commands: config.sharedCaches.map((cache) => `${cache.strategy ?? "cow"} ${cache.path}`),
      trust: meta.trust,
      ...(meta.contentDigest ? { contentDigest: meta.contentDigest } : {}),
      executionTarget,
      description: "Shared build caches cloned copy-on-write or linked across worktrees.",
    });
  }

  return entries;
}

export type PluginCapability =
  | "mcp.tools"
  | "mcp.resources"
  | "ui.panel"
  | "ui.inspector"
  | "intake.webhook";

export const ALLOWED_PLUGIN_CAPABILITIES: readonly PluginCapability[] = [
  "mcp.tools",
  "mcp.resources",
  "ui.panel",
  "ui.inspector",
  "intake.webhook",
] as const;

export type PluginMcpTransport = "stdio_sandbox" | "http_loopback" | "http_tls";
export type PluginPanelSlot = "workspace_tab" | "sidebar" | "inspector";

export type PluginManifestView = {
  id: string;
  name: string;
  version: string;
  description: string;
  capabilities: readonly PluginCapability[];
  mcpServer?: {
    name: string;
    transport: PluginMcpTransport;
    endpoint?: string;
  };
  panel?: {
    slot: PluginPanelSlot;
    title: string;
  };
  enabled?: boolean;
};

export type PluginManifestValidationResult =
  | { ok: true; manifest: PluginManifestView }
  | { ok: false; errors: readonly string[] };

const PLUGIN_TOP_REQUIRED = ["id", "name", "version", "description", "capabilities"] as const;
const PLUGIN_TOP_OPTIONAL = ["mcpServer", "panel", "enabled"] as const;
const FORBIDDEN_HOST_EXEC_KEYS = new Set([
  "shell",
  "exec",
  "command",
  "commands",
  "script",
  "scripts",
  "bin",
  "spawn",
  "postInstall",
  "hostCommand",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateClosedKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  context: string,
  errors: string[],
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of required) {
    if (!Object.hasOwn(record, key)) {
      errors.push(`${context}: missing required field "${key}".`);
    }
  }
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_HOST_EXEC_KEYS.has(key)) {
      errors.push(
        `${context}: forbidden host execution field "${key}" is not allowed in declarative plugin manifests.`,
      );
    } else if (!allowed.has(key)) {
      errors.push(`${context}: unknown field "${key}".`);
    }
  }
}

function isSafeEndpoint(endpoint: unknown, transport: PluginMcpTransport): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 2048) return false;
  if (/[\s\\]/.test(endpoint) || !URL.canParse(endpoint)) return false;
  const parsed = new URL(endpoint);
  if (parsed.username || parsed.password) return false;
  if (transport === "http_loopback") {
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "[::1]")
    );
  }
  if (transport === "http_tls") {
    return parsed.protocol === "https:" && parsed.hostname.includes(".");
  }
  return false;
}

/**
 * Strict closed-record validator for declarative workspace plugin manifests.
 * Rejects arbitrary host shell execution fields and requires explicit MCP/panel capabilities.
 */
export function validatePluginManifest(value: unknown): PluginManifestValidationResult {
  if (!isPlainRecord(value)) {
    return { ok: false, errors: ["Plugin manifest must be a plain JSON object."] };
  }

  const errors: string[] = [];
  validateClosedKeys(value, PLUGIN_TOP_REQUIRED, PLUGIN_TOP_OPTIONAL, "manifest", errors);

  const id = value.id;
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(id)) {
    errors.push('manifest.id must be 2–64 lowercase alphanumeric, ".", "_", or "-" characters.');
  }

  const name = value.name;
  if (typeof name !== "string" || name.trim().length === 0 || name.trim().length > 80) {
    errors.push("manifest.name must be 1–80 characters.");
  }

  const version = value.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) {
    errors.push("manifest.version must be valid SemVer (e.g. 1.0.0).");
  }

  const description = value.description;
  if (
    typeof description !== "string" ||
    description.trim().length === 0 ||
    description.trim().length > 400
  ) {
    errors.push("manifest.description must be 1–400 characters.");
  }

  const rawCaps = value.capabilities;
  const capabilities: PluginCapability[] = [];
  if (!Array.isArray(rawCaps) || rawCaps.length === 0 || rawCaps.length > 8) {
    errors.push("manifest.capabilities must be a non-empty array of 1–8 explicit capabilities.");
  } else {
    const seen = new Set<string>();
    for (const cap of rawCaps) {
      if (
        typeof cap !== "string" ||
        !(ALLOWED_PLUGIN_CAPABILITIES as readonly string[]).includes(cap)
      ) {
        errors.push(`manifest.capabilities contains unsupported capability "${String(cap)}".`);
      } else if (seen.has(cap)) {
        errors.push(`manifest.capabilities contains duplicate capability "${cap}".`);
      } else {
        seen.add(cap);
        capabilities.push(cap as PluginCapability);
      }
    }
  }

  const needsMcp = capabilities.includes("mcp.tools") || capabilities.includes("mcp.resources");
  const needsPanel = capabilities.includes("ui.panel") || capabilities.includes("ui.inspector");

  let mcpServer: PluginManifestView["mcpServer"];
  if (Object.hasOwn(value, "mcpServer")) {
    const rawMcp = value.mcpServer;
    if (!isPlainRecord(rawMcp)) {
      errors.push("manifest.mcpServer must be a plain object.");
    } else {
      validateClosedKeys(rawMcp, ["name", "transport"], ["endpoint"], "manifest.mcpServer", errors);
      const srvName = rawMcp.name;
      const transport = rawMcp.transport;
      if (typeof srvName !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(srvName)) {
        errors.push("manifest.mcpServer.name must be a valid lowercase identifier.");
      }
      if (
        transport !== "stdio_sandbox" &&
        transport !== "http_loopback" &&
        transport !== "http_tls"
      ) {
        errors.push(
          'manifest.mcpServer.transport must be "stdio_sandbox", "http_loopback", or "http_tls".',
        );
      } else {
        if (transport === "stdio_sandbox") {
          if (Object.hasOwn(rawMcp, "endpoint")) {
            errors.push('manifest.mcpServer.endpoint must not be set for "stdio_sandbox".');
          }
        } else if (!isSafeEndpoint(rawMcp.endpoint, transport)) {
          errors.push(`manifest.mcpServer.endpoint is invalid for transport "${transport}".`);
        }
        if (typeof srvName === "string") {
          mcpServer = {
            name: srvName,
            transport,
            ...(typeof rawMcp.endpoint === "string" ? { endpoint: rawMcp.endpoint } : {}),
          };
        }
      }
    }
  } else if (needsMcp) {
    errors.push("manifest.mcpServer is required when declaring mcp.tools or mcp.resources.");
  }

  let panel: PluginManifestView["panel"];
  if (Object.hasOwn(value, "panel")) {
    const rawPanel = value.panel;
    if (!isPlainRecord(rawPanel)) {
      errors.push("manifest.panel must be a plain object.");
    } else {
      validateClosedKeys(rawPanel, ["slot", "title"], [], "manifest.panel", errors);
      const slot = rawPanel.slot;
      const title = rawPanel.title;
      if (slot !== "workspace_tab" && slot !== "sidebar" && slot !== "inspector") {
        errors.push('manifest.panel.slot must be "workspace_tab", "sidebar", or "inspector".');
      }
      if (typeof title !== "string" || title.trim().length === 0 || title.trim().length > 64) {
        errors.push("manifest.panel.title must be 1–64 characters.");
      }
      if (
        (slot === "workspace_tab" || slot === "sidebar" || slot === "inspector") &&
        typeof title === "string"
      ) {
        panel = { slot, title: title.trim() };
      }
    }
  } else if (needsPanel) {
    errors.push("manifest.panel is required when declaring ui.panel or ui.inspector.");
  }

  let enabled: boolean | undefined;
  if (Object.hasOwn(value, "enabled")) {
    if (typeof value.enabled !== "boolean") {
      errors.push("manifest.enabled must be a boolean.");
    } else {
      enabled = value.enabled;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    manifest: {
      id: id as string,
      name: (name as string).trim(),
      version: version as string,
      description: (description as string).trim(),
      capabilities,
      ...(mcpServer ? { mcpServer } : {}),
      ...(panel ? { panel } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
    },
  };
}

// ─── Connectors Catalog ────────────────────────────────────────────────────────────────────────

export type ConnectorCategory = "forge" | "issue_tracker" | "messaging" | "incident";

export type ConnectorId =
  | "github"
  | "gitlab"
  | "bitbucket"
  | "linear"
  | "jira"
  | "slack"
  | "teams"
  | "sentry"
  | "pagerduty"
  | "discord"
  | "telegram"
  | "lark";

export type ConnectorHealth = "connected" | "disconnected" | "degraded" | "needs_auth";

export type ConnectorStatusView = {
  id: ConnectorId;
  name: string;
  category: ConnectorCategory;
  status: ConnectorHealth;
  description: string;
  scope?: "own" | "team";
  connectedAt?: string;
  lastCheckedAt?: string;
  error?: string;
};

export const CONNECTOR_CATALOG: readonly ConnectorStatusView[] = [
  {
    id: "github",
    name: "GitHub",
    category: "forge",
    status: "disconnected",
    description: "Pull requests, check runs, reviews, and repository webhooks.",
  },
  {
    id: "gitlab",
    name: "GitLab",
    category: "forge",
    status: "disconnected",
    description: "Merge requests, CI pipelines, and issue intake.",
  },
  {
    id: "bitbucket",
    name: "Bitbucket",
    category: "forge",
    status: "disconnected",
    description: "Repositories, pull requests, and build statuses.",
  },
  {
    id: "linear",
    name: "Linear",
    category: "issue_tracker",
    status: "disconnected",
    description: "Issue intake, state synchronization, and run links.",
  },
  {
    id: "jira",
    name: "Jira",
    category: "issue_tracker",
    status: "disconnected",
    description: "Enterprise ticket intake, transitions, and approval references.",
  },
  {
    id: "slack",
    name: "Slack",
    category: "messaging",
    status: "disconnected",
    description: "Approval prompts, agent question replies, and channel digests.",
  },
  {
    id: "teams",
    name: "Microsoft Teams",
    category: "messaging",
    status: "disconnected",
    description: "Adaptive card approvals and run status notifications.",
  },
  {
    id: "sentry",
    name: "Sentry",
    category: "incident",
    status: "disconnected",
    description: "Error cluster intake and automated regression triage.",
  },
  {
    id: "pagerduty",
    name: "PagerDuty",
    category: "incident",
    status: "disconnected",
    description: "Incident alert intake and on-call escalation links.",
  },
  {
    id: "discord",
    name: "Discord",
    category: "messaging",
    status: "disconnected",
    description: "Channel notifications and interactive approval threads.",
  },
  {
    id: "telegram",
    name: "Telegram",
    category: "messaging",
    status: "disconnected",
    description: "Direct operator alerts and quick approvals.",
  },
  {
    id: "lark",
    name: "Lark",
    category: "messaging",
    status: "disconnected",
    description: "Team approval cards and run status broadcasts.",
  },
] as const;

export function mergeConnectorStatuses(
  overrides: readonly Partial<ConnectorStatusView>[],
): ConnectorStatusView[] {
  const byId = new Map<ConnectorId, Partial<ConnectorStatusView>>();
  for (const item of overrides) {
    if (item.id) byId.set(item.id, item);
  }
  return CONNECTOR_CATALOG.map((base) => {
    const patch = byId.get(base.id);
    if (!patch) return { ...base };
    return {
      ...base,
      ...patch,
      id: base.id,
      name: base.name,
      category: base.category,
    };
  });
}
