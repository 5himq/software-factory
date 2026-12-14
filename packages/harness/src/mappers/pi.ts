/**
 * Pi (`pi --mode json -p`) → normalized events.
 *
 * Event types (`@mariozechner/pi-coding-agent` / `@earendil-works/pi-coding-agent`,
 * https://pi.dev/docs and https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/json.md,
 * read 2026-11-25):
 * - `session`              → `session.started` (`id`, `cwd`).
 * - `agent_start`, `turn_start`, `turn_end`, `tool_execution_update`,
 *   `auto_compaction_start`, `auto_compaction_end`, `auto_retry_end` → lifecycle markers.
 * - `auto_retry_start`     → non-fatal retryable `error`.
 * - `message_start`        → tracks assistant message id and model.
 * - `message_update`       → `message.delta` for `text_delta` and `thinking_delta`.
 * - `message_end`          → `message.completed` for assistant `text` and `thinking`
 *   blocks; accumulates per-step `usage` and reported `cost.total`; records error stop reasons.
 * - `tool_execution_start` → `tool.started` (and `question.asked` for the ask tool).
 * - `tool_execution_end`   → `tool.completed`, plus derived `command.executed` and `file.changed`.
 * - `agent_end`            → terminal event for the turn (`completed` or `failed`).
 *
 * Unknown event types (and unknown `assistantMessageEvent` types) return
 * `{ known: false, events: [] }` so `TurnTracker` keeps them raw and never crashes.
 */

import type {
  FileChangeKind,
  HarnessErrorCode,
  HarnessEventBody,
  ToolKind,
  Usage,
} from "../events.ts";
import { addUsage, harnessError, ZERO_USAGE } from "../events.ts";
import type { MappedRecord, ProtocolMapper, Terminal } from "../turn.ts";
import { isRecord, num, opt, type Rec, str } from "./util.ts";

export interface PiMapperOptions {
  /** The factory `ask` tool name. Default `mcp__factory__ask`. */
  readonly askTool?: string;
  /** Tool output longer than this is truncated in events. Default 64 KiB. */
  readonly outputLimit?: number;
}

const IGNORED_EVENTS = new Set([
  "agent_start",
  "turn_start",
  "turn_end",
  "tool_execution_update",
  "auto_compaction_start",
  "auto_compaction_end",
  "auto_retry_end",
]);

const IGNORED_DELTA_TYPES = new Set([
  "start",
  "text_start",
  "text_end",
  "thinking_start",
  "thinking_end",
  "toolcall_start",
  "toolcall_delta",
  "toolcall_end",
  "done",
  "error",
]);

export function createPiJsonMapper(options: PiMapperOptions = {}): ProtocolMapper {
  const askTool = options.askTool ?? "mcp__factory__ask";
  const outputLimit = options.outputLimit ?? 64 * 1024;
  const tools = new Map<string, { name: string; kind: ToolKind; args: Rec }>();
  let sessionId: string | undefined;
  let model: string | undefined;
  let messageSeq = 0;
  let currentMessageId = "msg_0";
  let lastText: string | undefined;
  let lastError: { message: string; stopReason?: string } | undefined;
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

  const mapSession = (rec: Rec): MappedRecord => {
    const id = str(rec.id) ?? str(rec.sessionId);
    if (!id) return known([]);
    sessionId = id;
    return known([
      {
        type: "session.started",
        sessionId: id,
        ...opt("cwd", str(rec.cwd)),
      },
    ]);
  };

  const mapMessageStart = (rec: Rec): MappedRecord => {
    const message = isRecord(rec.message) ? rec.message : undefined;
    if (message?.role === "assistant") {
      messageSeq += 1;
      currentMessageId = str(message.id) ?? `msg_${messageSeq}`;
      const m = str(message.model);
      if (m) model = m;
    }
    return known([]);
  };

  const mapMessageUpdate = (rec: Rec): MappedRecord => {
    const delta = isRecord(rec.assistantMessageEvent) ? rec.assistantMessageEvent : undefined;
    if (!delta) return known([]);
    const deltaType = str(delta.type);
    if (!deltaType) return known([]);
    const index = num(delta.contentIndex) ?? 0;
    const messageId = `${currentMessageId}#${index}`;
    if (deltaType === "text_delta") {
      const text = str(delta.delta) ?? "";
      return known(text ? [{ type: "message.delta", messageId, channel: "text", text }] : []);
    }
    if (deltaType === "thinking_delta") {
      const text = str(delta.delta) ?? "";
      return known(text ? [{ type: "message.delta", messageId, channel: "reasoning", text }] : []);
    }
    if (IGNORED_DELTA_TYPES.has(deltaType)) return known([]);
    return { known: false, events: [] };
  };

  const mapMessageEnd = (rec: Rec): MappedRecord => {
    const message = isRecord(rec.message) ? rec.message : undefined;
    if (message?.role !== "assistant") return known([]);
    const m = str(message.model);
    if (m) model = m;
    const msgId = str(message.id) ?? currentMessageId;
    const events: HarnessEventBody[] = [];
    const content = Array.isArray(message.content) ? message.content : [];
    content.forEach((block, index) => {
      if (!isRecord(block)) return;
      const id = `${msgId}#${index}`;
      if (block.type === "text") {
        const text = str(block.text) ?? "";
        if (text) {
          lastText = text;
          events.push({ type: "message.completed", messageId: id, channel: "text", text });
        }
      } else if (block.type === "thinking") {
        const text = str(block.thinking) ?? str(block.text) ?? "";
        if (text) {
          events.push({ type: "message.completed", messageId: id, channel: "reasoning", text });
        }
      }
    });

    if (isRecord(message.usage)) {
      hasUsage = true;
      totalUsage = addUsage(totalUsage, piUsage(message.usage));
      const costObj = isRecord(message.usage.cost) ? message.usage.cost : undefined;
      const stepCost = num(costObj?.total);
      if (stepCost !== undefined) {
        hasReportedCost = true;
        totalCostUsd += stepCost;
      }
    }

    const stopReason = str(message.stopReason);
    const errorMessage = str(message.errorMessage);
    if (stopReason === "error" || stopReason === "aborted" || errorMessage) {
      lastError = {
        message: errorMessage ?? `pi assistant message stopped with ${stopReason ?? "error"}`,
        ...(stopReason ? { stopReason } : {}),
      };
    }

    return known(events);
  };

  const mapToolStart = (rec: Rec): MappedRecord => {
    const callId = str(rec.toolCallId);
    const name = str(rec.toolName);
    if (!callId || !name) return known([]);
    const args = isRecord(rec.args) ? rec.args : {};
    const kind: ToolKind = name === askTool ? "question" : classifyPiTool(name);
    tools.set(callId, { name, kind, args });
    const events: HarnessEventBody[] = [
      {
        type: "tool.started",
        callId,
        name,
        kind,
        input: rec.args ?? {},
      },
    ];
    if (kind === "question") {
      events.push({
        type: "question.asked",
        questionId: callId,
        text: str(args.question) ?? str(args.text) ?? JSON.stringify(args),
      });
    }
    return known(events);
  };

  const mapToolEnd = (rec: Rec): MappedRecord => {
    const callId = str(rec.toolCallId);
    if (!callId) return known([]);
    const tool = tools.get(callId);
    const name = str(rec.toolName) ?? tool?.name ?? "unknown";
    const isError = rec.isError === true;
    const output = piToolResultText(rec.result);
    const details =
      isRecord(rec.result) && isRecord(rec.result.details) ? rec.result.details : undefined;
    const events: HarnessEventBody[] = [
      {
        type: "tool.completed",
        callId,
        name,
        status: isError ? "error" : "ok",
        ...clip(output),
      },
    ];

    if (tool?.kind === "command") {
      const exitCode = num(details?.exitCode) ?? num(details?.exit_code) ?? null;
      events.push({
        type: "command.executed",
        callId,
        command: str(tool.args.command) ?? "",
        exitCode,
        status: isError || (exitCode !== null && exitCode !== 0) ? "failed" : "completed",
      });
    }

    if (tool?.kind === "file_change" && !isError) {
      const path = str(tool.args.path) ?? str(tool.args.file_path) ?? str(tool.args.filePath);
      if (path) {
        events.push({
          type: "file.changed",
          callId,
          path,
          kind: piFileChangeKind(name),
        });
      }
    }

    return known(events);
  };

  const mapAutoRetryStart = (rec: Rec): MappedRecord => {
    const message = str(rec.errorMessage) ?? str(rec.reason) ?? "pi retrying model request";
    const code = piErrorCode(message);
    return known([
      {
        type: "error",
        error: harnessError(code, message, { fatal: false, retryable: true }),
      },
    ]);
  };

  const mapAgentEnd = (rec: Rec): MappedRecord => {
    // Fallback check if an error appeared only in agent_end.messages.
    if (!lastError && Array.isArray(rec.messages)) {
      const lastMsg = [...rec.messages]
        .reverse()
        .find((m) => isRecord(m) && m.role === "assistant");
      if (isRecord(lastMsg)) {
        const stopReason = str(lastMsg.stopReason);
        const errorMessage = str(lastMsg.errorMessage);
        if (stopReason === "error" || errorMessage) {
          lastError = {
            message: errorMessage ?? "pi agent failed",
            ...(stopReason ? { stopReason } : {}),
          };
        }
      }
    }

    const base = {
      ...(hasUsage ? { usage: totalUsage } : {}),
      ...(hasReportedCost ? { cost: { usd: totalCostUsd, source: "reported" as const } } : {}),
      ...opt("model", model),
      ...opt("sessionId", sessionId),
    };

    if (lastError) {
      const code = piErrorCode(lastError.message);
      return known([], {
        status: "failed",
        ...base,
        error: harnessError(code, lastError.message, {
          retryable: code === "rate_limited" || code === "api_error",
        }),
      });
    }

    return known([], {
      status: "completed",
      ...base,
      ...opt("result", lastText),
    });
  };

  return {
    emitUnknownRecords: true,
    map(rec) {
      switch (rec.type) {
        case "session":
          return mapSession(rec);
        case "message_start":
          return mapMessageStart(rec);
        case "message_update":
          return mapMessageUpdate(rec);
        case "message_end":
          return mapMessageEnd(rec);
        case "tool_execution_start":
          return mapToolStart(rec);
        case "tool_execution_end":
          return mapToolEnd(rec);
        case "auto_retry_start":
          return mapAutoRetryStart(rec);
        case "agent_end":
          return mapAgentEnd(rec);
        default:
          return IGNORED_EVENTS.has(rec.type) ? known([]) : { known: false, events: [] };
      }
    },
  };
}

export function classifyPiTool(name: string): ToolKind {
  if (name.startsWith("mcp__")) return "mcp";
  switch (name.toLowerCase()) {
    case "bash":
      return "command";
    case "read":
      return "file_read";
    case "write":
    case "edit":
      return "file_change";
    case "grep":
    case "find":
    case "ls":
      return "search";
    default:
      return "other";
  }
}

/**
 * Pi (`pi-ai`) reports non-cached `input` separately from `cacheRead` and `cacheWrite`.
 * We fold cache reads and writes into `inputTokens` to match `Usage`'s normalized contract.
 */
export function piUsage(u: Rec): Usage {
  const input = num(u.input) ?? 0;
  const cacheRead = num(u.cacheRead) ?? 0;
  const cacheWrite = num(u.cacheWrite) ?? 0;
  return {
    inputTokens: input + cacheRead + cacheWrite,
    outputTokens: num(u.output) ?? 0,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    reasoningTokens: num(u.reasoning) ?? 0,
  };
}

function piFileChangeKind(name: string): FileChangeKind {
  return name.toLowerCase() === "write" ? "add" : "update";
}

function piToolResultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!isRecord(result)) return "";
  if (typeof result.text === "string") return result.text;
  if (!Array.isArray(result.content)) return "";
  return result.content
    .filter(isRecord)
    .map((part) =>
      part.type === "text" ? (str(part.text) ?? "") : `[${str(part.type) ?? "part"}]`,
    )
    .join("\n");
}

function piErrorCode(message: string): HarnessErrorCode {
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
  if (
    /\b5\d\d\b|overloaded|service unavailable|stream/.test(m) ||
    lines.some((line) => {
      const connection = line.indexOf("connection");
      return connection !== -1 && line.includes("reset", connection + "connection".length);
    })
  )
    return "api_error";
  return "harness_error";
}
