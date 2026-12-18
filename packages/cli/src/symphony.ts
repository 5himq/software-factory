/**
 * Reads an OpenAI Symphony WORKFLOW.md (YAML front matter, then a Liquid prompt template) and
 * maps it to what `factory import-symphony` writes. The format is Symphony's SPEC.md, §5:
 * https://github.com/openai/symphony/blob/main/SPEC.md
 *
 * Everything in the file ends up either in the result or in `warnings`. A warning names the
 * field and never repeats its value: `tracker.provider`, a hook or a command can hold a credential.
 */
import { isMap, LineCounter, parseDocument } from "yaml";

export interface SymphonyWarning {
  /** The front matter field (`tracker.kind`), or `prompt`. */
  field: string;
  message: string;
  /** 1-based line in WORKFLOW.md, for a prompt warning. */
  line?: number;
}

export interface SymphonyImport {
  /** The prompt with its issue variables rewritten. Undefined when the file has none. */
  prompt: string | undefined;
  /** "owner/name", when a GitHub tracker names one. */
  repo: string | undefined;
  label: string | undefined;
  maxConcurrentRuns: number | undefined;
  maxTurns: number | undefined;
  /** "openai/<model>", when the Codex command names one. */
  model: string | undefined;
  warnings: SymphonyWarning[];
}

export type SymphonyParsed = { ok: true; value: SymphonyImport } | { ok: false; error: string };

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isEmpty = (v: unknown) =>
  v === null ||
  v === undefined ||
  v === "" ||
  (Array.isArray(v) && v.length === 0) ||
  (isFields(v) && Object.keys(v).length === 0);

/** The most turns agent.schema.json lets an attempt take. */
const MAX_TURNS = 200;

const HOOK = "hooks aren't imported. Put toolchain and dependency setup in the runner image";
const TIMEOUT =
  "Codex timeouts aren't imported; limits.max_minutes in workflows/dev.issue-to-pr.yaml bounds a run";
const SANDBOX =
  "not imported. The factory runs the agent in its own sandbox; see runners/default.yaml and the agent's `permissions`";

/** Fields Symphony defines that `.factory/` has no equivalent for, and what to do instead. */
const UNMAPPED: Record<string, string> = {
  "tracker.active_states":
    "tracker states aren't imported. An issue starts a run when it gets the intake label",
  "tracker.terminal_states":
    "tracker states aren't imported. Cancel a run in the web app to stop its work",
  "polling.interval_ms": "not imported. The factory sets its own polling interval",
  "workspace.root": "not imported. Each attempt gets a fresh sandbox instead of a local directory",
  "hooks.after_create": `${HOOK}, and steps that run in each checkout in runners/default.yaml (setup)`,
  "hooks.before_run": `${HOOK}, and steps that run in each checkout in runners/default.yaml (setup)`,
  "hooks.after_run": `${HOOK}, and checks on the result in gates/`,
  "hooks.before_remove": `${HOOK}. Sandboxes are discarded, so cleanup isn't needed`,
  "hooks.timeout_ms": "not imported, because hooks aren't",
  "agent.max_retry_backoff_ms": "not imported. The factory sets its own retry backoff",
  "agent.max_concurrent_agents_by_state":
    "not imported. Concurrency is per factory and per pool in factory.yaml, not per tracker state",
  "codex.approval_policy": SANDBOX,
  "codex.thread_sandbox": SANDBOX,
  "codex.turn_sandbox_policy": SANDBOX,
  "codex.turn_timeout_ms": TIMEOUT,
  "codex.read_timeout_ms": TIMEOUT,
  "codex.stall_timeout_ms": TIMEOUT,
  "server.port": "not imported. Set the web app's port with `factory up --port`",
  "worker.ssh_hosts": "not imported. Add an ssh pool to spec.pools in factory.yaml",
  "worker.max_concurrent_agents_per_host":
    "not imported. Set max_concurrent_runs on an ssh pool in factory.yaml",
};

/** Splits the file as Symphony does: front matter only when the first line is `---`. */
function split(text: string): { yaml: string; body: string; bodyLine: number } | undefined {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trimEnd() !== "---") return { yaml: "", body: lines.join("\n"), bodyLine: 1 };
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === "---");
  if (end === -1) return undefined;
  return {
    yaml: lines.slice(1, end).join("\n"),
    body: lines.slice(end + 1).join("\n"),
    bodyLine: end + 2,
  };
}

/** The issue fields a factory work item also carries, and what the prompt calls them instead. */
const ISSUE_FIELDS: Record<string, string> = {
  identifier: "identifier",
  title: "title",
  description: "description",
  url: "URL",
  labels: "labels",
};

/**
 * Agent instructions aren't a template: the factory gives the agent the work item separately. So
 * `{{ issue.title }}` becomes `[work item title]`. Any other Liquid stays as it is, with a warning.
 */
function convertPrompt(body: string, bodyLine: number, warnings: SymphonyWarning[]): string {
  const converted = body.replace(/\{\{-?\s*issue\.([a-z_]+)\s*-?\}\}/g, (whole, field: string) =>
    Object.hasOwn(ISSUE_FIELDS, field) ? `[work item ${ISSUE_FIELDS[field]}]` : whole,
  );
  converted.split("\n").forEach((line, i) => {
    if (/\{\{|\{%/.test(line))
      warnings.push({
        field: "prompt",
        line: bodyLine + i,
        message:
          "Liquid template syntax isn't evaluated in agents/implement.md. Rewrite this line as plain instructions",
      });
  });
  return converted.trim();
}

/** Splits a command line into arguments: quotes and backslashes, but no expansion. */
function shellWords(command: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quote = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i] as string;
    if (c === "\\" && quote !== "'" && i + 1 < command.length) word = (word ?? "") + command[++i];
    else if (quote !== "") {
      if (c === quote) quote = "";
      else word = (word ?? "") + c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else if (/\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? "") + c;
  }
  if (word !== undefined) words.push(word);
  return words;
}

/** The model in a Codex command: `-m x`, `--model x`, or `-c`/`--config` with the key `model`. */
function codexModel(command: string): string | undefined {
  const words = shellWords(command);
  let model: string | undefined;
  for (let i = 0; i < words.length; i++) {
    const [, flag, inline] = /^(--[a-z-]+)=(.*)$/s.exec(words[i] as string) ?? [];
    const name = flag ?? words[i];
    if (!["-m", "--model", "-c", "--config"].includes(name as string)) continue;
    const value = inline ?? words[++i] ?? "";
    if (name === "-m" || name === "--model") model = value;
    else model = /^\s*model\s*=\s*["']?([^"']*)["']?\s*$/.exec(value)?.[1] ?? model;
  }
  return model !== undefined && /^[A-Za-z0-9][A-Za-z0-9.:_-]*$/.test(model)
    ? `openai/${model}`
    : undefined;
}

export function parseSymphony(text: string): SymphonyParsed {
  const parts = split(text);
  if (!parts) return { ok: false, error: "the front matter has no closing `---` line" };

  const lineCounter = new LineCounter();
  const doc = parseDocument(parts.yaml, { lineCounter, prettyErrors: false });
  const problem = doc.errors[0];
  if (problem) {
    // The opening `---` is line 1 of the file. The parser's message can quote the source, so only
    // its code is shown.
    const line = lineCounter.linePos(problem.pos[0]).line + 1;
    return {
      ok: false,
      error: `the front matter is not valid YAML (line ${line}: ${problem.code})`,
    };
  }
  if (doc.contents !== null && !isMap(doc.contents))
    return { ok: false, error: "the front matter is not a YAML mapping" };
  let config: Fields;
  try {
    config = (doc.toJS() ?? {}) as Fields;
  } catch {
    return { ok: false, error: "the front matter has YAML aliases that can't be resolved" };
  }

  const warnings: SymphonyWarning[] = [];
  const warn = (field: string, message: string) => warnings.push({ field, message });
  const out: SymphonyImport = {
    prompt: undefined,
    repo: undefined,
    label: undefined,
    maxConcurrentRuns: undefined,
    maxTurns: undefined,
    model: undefined,
    warnings,
  };
  const positiveInteger = (field: string, value: unknown): number | undefined => {
    if (Number.isSafeInteger(value) && (value as number) > 0) return value as number;
    warn(field, "not imported: it isn't a positive integer");
    return undefined;
  };

  const tracker = isFields(config.tracker) ? config.tracker : {};
  const github = tracker.kind === "github";

  /** Handles one set field. Returns false for a field Symphony doesn't define. */
  const take = (field: string, value: unknown): boolean => {
    switch (field) {
      case "tracker.kind":
        if (value === "linear")
          warn(
            field,
            "Linear intake needs your organization and app ids, so factory.yaml starts runs from GitHub issues instead. To use Linear, see docs/team-quickstart.md (linear.agent_session_created)",
          );
        else if (!github)
          warn(
            field,
            "this tracker has no importer, so factory.yaml starts runs from GitHub issues instead",
          );
        return true;
      case "tracker.required_labels": {
        const labels = Array.isArray(value) ? value : [value];
        const usable = labels.filter(
          (l): l is string => typeof l === "string" && /^[^\p{Cc}]*\S[^\p{Cc}]*$/u.test(l),
        );
        out.label = usable[0]?.trim();
        if (usable.length !== labels.length)
          warn(field, "a label that is blank or isn't plain text was not imported");
        if (usable.length > 1)
          warn(
            field,
            "Symphony requires every label, but an intake source matches any one of its labels. Only the first is imported, so an issue with just that label starts a run",
          );
        return true;
      }
      case "agent.max_concurrent_agents":
        out.maxConcurrentRuns = positiveInteger(field, value);
        return true;
      case "agent.max_turns": {
        const turns = positiveInteger(field, value);
        if (turns !== undefined && turns > MAX_TURNS)
          warn(field, `lowered to ${MAX_TURNS}, the most an agent file allows`);
        out.maxTurns = turns && Math.min(turns, MAX_TURNS);
        return true;
      }
      case "codex.command": {
        const command = typeof value === "string" ? value.trim() : "";
        out.model = codexModel(command);
        if (command !== "codex app-server")
          warn(
            field,
            `the factory starts Codex itself, so ${out.model ? "only the model is" : "the command is not"} imported. Other flags and --config values need their own settings in agents/implement.md`,
          );
        return true;
      }
      default: {
        const message = Object.hasOwn(UNMAPPED, field) ? UNMAPPED[field] : undefined;
        if (message) warn(field, message);
        return message !== undefined;
      }
    }
  };

  for (const [section, value] of Object.entries(config)) {
    if (isEmpty(value)) continue;
    if (!isFields(value)) {
      warn(section, "not a field this importer knows; not imported");
      continue;
    }
    for (const [key, entry] of Object.entries(value)) {
      const field = `${section}.${key}`;
      if (isEmpty(entry)) continue;
      if (field === "tracker.provider" && isFields(entry)) {
        for (const [name, setting] of Object.entries(entry)) {
          if (
            github &&
            ["repo", "repository"].includes(name) &&
            typeof setting === "string" &&
            /^[\w.-]+\/[\w.-]+$/.test(setting)
          )
            out.repo = setting;
          else if (!isEmpty(setting))
            warn(
              `${field}.${name}`,
              "tracker adapter setting, not imported. Credentials belong in the factory's credential store, never in .factory/",
            );
        }
      } else if (!take(field, entry)) warn(field, "not a field this importer knows; not imported");
    }
  }
  if (out.label === undefined)
    warn(
      "tracker.required_labels",
      "no label to import. Symphony takes every active issue; the factory starts a run only for an issue labelled `factory`. Change the label in factory.yaml",
    );

  const prompt = convertPrompt(parts.body, parts.bodyLine, warnings);
  if (prompt === "")
    warn("prompt", "the file has no prompt, so agents/implement.md has the default instructions");
  else {
    out.prompt = prompt;
    warn(
      "prompt",
      "review agents/implement.md. The agent can't push, merge or update the tracker; the factory does that after the gates and the approval",
    );
  }
  return { ok: true, value: out };
}
