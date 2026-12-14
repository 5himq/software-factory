/**
 * OpenCode `opencode run --format json` → normalized events.
 *
 * Event types (OpenCode CLI docs, https://opencode.ai/docs/cli/, read 2026-11-25):
 * - `step_start`  → `session.started` (once per turn, on the first `sessionID`).
 * - `text`        → `message.completed` (`channel: "text"`).
 * - `reasoning`   → `message.completed` (`channel: "reasoning"`).
 * - `tool_use`    → `tool.started`, `tool.completed`, derived `command.executed`,
 *   `file.changed`, `plan.updated`, `question.asked`, and `permission.requested`.
 * - `step_finish` → accumulates per-step token usage and reported cost; terminates
 *   the turn when `part.reason` is not `"tool-calls"`.
 * - `error`       → terminal failure with classified `HarnessErrorCode`.
 *
 * Unknown event types return `{ known: false, events: [] }` so `TurnTracker` keeps
 * them as `raw` events and never crashes.
 */

import type {
  FileChangeKind,
  HarnessErrorCode,
  HarnessEventBody,
  ToolKind,
  ToolStatus,
  Usage,
} from "../events.ts";
import { addUsage, harnessError, ZERO_USAGE } from "../events.ts";
import type { MappedRecord, ProtocolMapper, Terminal } from "../turn.ts";
import { isRecord, num, opt, type Rec, str } from "./util.ts";

export interface OpenCodeMapperOptions {
  /** The factory `ask` tool name. Default `mcp__factory__ask`. */
  readonly askTool?: string;
  /** Tool output longer than this is truncated in events. Default 64 KiB. */
  readonly outputLimit?: number;
}

export function createOpenCodeJsonMapper(options: OpenCodeMapperOptions = {}): ProtocolMapper {
  const askTool = options.askTool ?? "mcp__factory__ask";
  const outputLimit = options.outputLimit ?? 64 * 1024;
  const startedTools = new Set<string>();
  const completedTools = new Set<string>();
  let sessionId: string | undefined;
  let sessionEmitted = false;
  let lastText: string | undefined;
  let hasUsage = false;
  let totalUsage: Usage = ZERO_USAGE;
  let hasReportedCost = false;
  let totalCostUsd = 0;

  const known = (events: HarnessEventBody[], terminal?: Terminal): MappedRecord =>
    terminal ? { known: true, events, terminal } : { known: true, events };

  const clip = (text: string): { output: string; truncated?: true } =>
    text.length > outputLimit
      ? { output: text.slice(0, outputLimit), truncated: true }
      : { output: text };

  const noteSession = (rec: Rec, events: HarnessEventBody[]): void => {
    const part = isRecord(rec.part) ? rec.part : undefined;
    const id = str(rec.sessionID) ?? str(part?.sessionID);
    if (!id) return;
    sessionId ??= id;
    if (!sessionEmitted) {
      sessionEmitted = true;
      events.push({ type: "session.started", sessionId: id });
    }
  };

  const mapStepStart = (rec: Rec): MappedRecord => {
    const events: HarnessEventBody[] = [];
    noteSession(rec, events);
    return known(events);
  };

  const mapText = (rec: Rec, channel: "text" | "reasoning"): MappedRecord => {
    const events: HarnessEventBody[] = [];
    noteSession(rec, events);
    const part = isRecord(rec.part) ? rec.part : undefined;
    const text = str(part?.text) ?? str(rec.text) ?? "";
    const messageId = str(part?.id) ?? str(part?.messageID) ?? channel;
    if (text) {
      if (channel === "text") lastText = text;
      events.push({ type: "message.completed", messageId, channel, text });
    }
    return known(events);
  };

  const mapToolUse = (rec: Rec): MappedRecord => {
    const events: HarnessEventBody[] = [];
    noteSession(rec, events);
    const part = isRecord(rec.part) ? rec.part : undefined;
    if (!part) return known(events);
    const callId = str(part.callID) ?? str(part.id) ?? "unknown";
    const name = str(part.tool) ?? "unknown";
    const state = isRecord(part.state) ? part.state : {};
    const input = isRecord(state.input) ? state.input : (state.input ?? {});
    const inputRec = isRecord(state.input) ? state.input : {};
    const metadata = isRecord(state.metadata) ? state.metadata : undefined;
    const kind: ToolKind =
      name === askTool || name === "question" ? "question" : classifyOpenCodeTool(name, metadata);

    if (!startedTools.has(callId)) {
      startedTools.add(callId);
      events.push({ type: "tool.started", callId, name, kind, input });
      if (kind === "question") {
        events.push({
          type: "question.asked",
          questionId: callId,
          text: str(inputRec.question) ?? str(inputRec.text) ?? JSON.stringify(input),
        });
      }
      if (name === "todowrite" && Array.isArray(inputRec.todos)) {
        events.push({
          type: "plan.updated",
          items: inputRec.todos.filter(isRecord).map((t) => ({
            text: str(t.content) ?? str(t.text) ?? "",
            done: t.status === "completed" || t.completed === true,
          })),
        });
      }
    }

    const status = str(state.status);
    const isTerminalTool = status === "completed" || status === "error" || status === "denied";
    if (!isTerminalTool || completedTools.has(callId)) return known(events);
    completedTools.add(callId);

    const errorText = str(state.error);
    const outputText = str(state.output);
    const denied = status === "denied" || (status === "error" && isPermissionDenial(errorText));
    const exitCode =
      num(metadata?.exit) ?? num(metadata?.exitCode) ?? num(metadata?.exit_code) ?? null;
    const toolStatus: ToolStatus = denied
      ? "denied"
      : status === "completed" && (kind !== "command" || (exitCode ?? 0) === 0)
        ? "ok"
        : "error";

    events.push({
      type: "tool.completed",
      callId,
      name,
      status: toolStatus,
      ...clip(status === "completed" ? (outputText ?? "") : (errorText ?? outputText ?? "")),
    });

    if (denied) {
      events.push({
        type: "permission.requested",
        requestId: callId,
        tool: name,
        input,
        resolution: {
          decision: "deny",
          decidedBy: "harness",
          reason: errorText ?? "denied by permission rules set at spawn",
        },
      });
    }

    if (kind === "command") {
      events.push({
        type: "command.executed",
        callId,
        command: str(inputRec.command) ?? "",
        exitCode,
        status: denied ? "declined" : toolStatus === "ok" ? "completed" : "failed",
      });
    }

    if (kind === "file_change" && toolStatus === "ok") {
      const files = Array.isArray(metadata?.files) ? metadata.files.filter(isRecord) : [];
      if (files.length > 0) {
        for (const f of files) {
          const path = str(f.filePath) ?? str(f.path);
          if (path) {
            events.push({
              type: "file.changed",
              callId,
              path,
              kind: opencodeFileChangeKind(name, str(f.type) ?? str(f.kind)),
            });
          }
        }
      } else {
        const path = str(inputRec.filePath) ?? str(inputRec.file_path) ?? str(inputRec.path);
        if (path) {
          events.push({
            type: "file.changed",
            callId,
            path,
            kind: opencodeFileChangeKind(name, str(metadata?.kind)),
          });
        }
      }
    }

    return known(events);
  };

  const mapStepFinish = (rec: Rec): MappedRecord => {
    const events: HarnessEventBody[] = [];
    noteSession(rec, events);
    const part = isRecord(rec.part) ? rec.part : undefined;
    if (part && isRecord(part.tokens)) {
      hasUsage = true;
      totalUsage = addUsage(totalUsage, opencodeUsage(part.tokens));
    }
    const stepCost = part ? num(part.cost) : undefined;
    if (stepCost !== undefined) {
      hasReportedCost = true;
      totalCostUsd += stepCost;
    }

    const reason = str(part?.reason);
    if (reason === "tool-calls" || reason === "tool_calls") {
      return known(events);
    }

    const base = {
      ...(hasUsage ? { usage: totalUsage } : {}),
      ...(hasReportedCost ? { cost: { usd: totalCostUsd, source: "reported" as const } } : {}),
      ...opt("sessionId", sessionId),
    };

    if (reason === "error") {
      return known(events, {
        status: "failed",
        ...base,
        error: harnessError("harness_error", "opencode step finished with error"),
      });
    }

    return known(events, {
      status: "completed",
      ...base,
      ...opt("result", lastText),
    });
  };

  const mapError = (rec: Rec): MappedRecord => {
    const events: HarnessEventBody[] = [];
    noteSession(rec, events);
    const errObj = isRecord(rec.error) ? rec.error : undefined;
    const data = errObj && isRecord(errObj.data) ? errObj.data : undefined;
    const name = str(errObj?.name) ?? "";
    const statusCode = num(data?.statusCode) ?? num(errObj?.statusCode);
    const message =
      str(data?.message) ??
      str(errObj?.message) ??
      (typeof rec.error === "string" ? rec.error : undefined) ??
      str(rec.message) ??
      "opencode reported an error";
    const code = opencodeErrorCode(name, statusCode, message);
    const retryable = data?.isRetryable === true || code === "rate_limited" || code === "api_error";
    return known(events, {
      status: "failed",
      ...(hasUsage ? { usage: totalUsage } : {}),
      ...(hasReportedCost ? { cost: { usd: totalCostUsd, source: "reported" as const } } : {}),
      ...opt("sessionId", sessionId),
      error: harnessError(code, message, {
        retryable,
        ...(statusCode !== undefined ? { status: statusCode } : {}),
      }),
    });
  };

  return {
    emitUnknownRecords: true,
    map(rec) {
      switch (rec.type) {
        case "step_start":
          return mapStepStart(rec);
        case "text":
          return mapText(rec, "text");
        case "reasoning":
          return mapText(rec, "reasoning");
        case "tool_use":
          return mapToolUse(rec);
        case "step_finish":
          return mapStepFinish(rec);
        case "error":
          return mapError(rec);
        default:
          return { known: false, events: [] };
      }
    },
  };
}

export function classifyOpenCodeTool(name: string, metadata?: Rec): ToolKind {
  if (metadata?.mcp === true || name.startsWith("mcp__") || name.startsWith("mcp_")) return "mcp";
  switch (name.toLowerCase()) {
    case "bash":
      return "command";
    case "read":
      return "file_read";
    case "write":
    case "edit":
    case "multiedit":
    case "patch":
    case "apply_patch":
      return "file_change";
    case "glob":
    case "grep":
    case "list":
    case "ls":
    case "find":
      return "search";
    case "webfetch":
    case "websearch":
      return "web";
    case "task":
    case "subagent":
      return "subagent";
    case "todowrite":
    case "todoread":
      return "plan";
    case "question":
      return "question";
    default:
      return "other";
  }
}

/**
 * OpenCode reports non-cached `input` separately from `cache.read` and `cache.write`,
 * and `reasoning` separately from `output`. We fold cache into `inputTokens` and
 * reasoning into `outputTokens` to match `Usage`'s normalized contract.
 */
export function opencodeUsage(tokens: Rec): Usage {
  const input = num(tokens.input) ?? 0;
  const output = num(tokens.output) ?? 0;
  const reasoning = num(tokens.reasoning) ?? 0;
  const cache = isRecord(tokens.cache) ? tokens.cache : undefined;
  const cacheRead = num(cache?.read) ?? 0;
  const cacheWrite = num(cache?.write) ?? 0;
  return {
    inputTokens: input + cacheRead + cacheWrite,
    outputTokens: output + reasoning,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    reasoningTokens: reasoning,
  };
}

function opencodeFileChangeKind(toolName: string, metaKind: string | undefined): FileChangeKind {
  if (metaKind === "add" || metaKind === "create") return "add";
  if (metaKind === "delete" || metaKind === "remove") return "delete";
  if (metaKind === "update" || metaKind === "modify") return "update";
  return toolName.toLowerCase() === "write" ? "add" : "update";
}

function isPermissionDenial(message: string | undefined): boolean {
  if (!message) return false;
  return (
    /rejected permission|denied by permission|not permitted/i.test(message) ||
    message.split(/[\r\n\u2028\u2029]/).some((line) => {
      const permission = line.search(/permission/i);
      return permission !== -1 && /denied/i.test(line.slice(permission + "permission".length));
    })
  );
}

function opencodeErrorCode(
  name: string,
  statusCode: number | undefined,
  message: string,
): HarnessErrorCode {
  if (name === "ProviderAuthError" || statusCode === 401 || statusCode === 403) {
    return "auth_failed";
  }
  if (statusCode === 429) return "rate_limited";
  if (statusCode !== undefined && statusCode >= 500) return "api_error";
  const m = message.toLowerCase();
  const lines = m.split(/[\r\n\u2028\u2029]/);
  if (
    /\b401\b|\b403\b|unauthorized|authenticat/.test(m) ||
    lines.some((line) => {
      const invalid = line.indexOf("invalid");
      return invalid !== -1 && /api.?key/.test(line.slice(invalid + "invalid".length));
    })
  )
    return "auth_failed";
  if (/\b429\b|rate.?limit|quota|usage limit/.test(m)) return "rate_limited";
  if (name === "APIError" || /\b5\d\d\b|overloaded|service unavailable/.test(m)) return "api_error";
  return "harness_error";
}
