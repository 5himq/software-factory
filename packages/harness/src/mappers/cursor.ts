/**
 * Cursor CLI `--output-format stream-json` → normalized events.
 *
 * Record types from the Cursor CLI output-format reference
 * (https://cursor.com/docs/cli/reference/output-format, read 2026-12-15)
 * and the tool payloads that reference documents for the same stream
 * (`readToolCall`, `editToolCall`, `writeToolCall`, `shellToolCall`,
 * `grepToolCall`, `lsToolCall`):
 *
 * - `system` / `init` → `session.started`.
 * - `user` → nothing (the prompt echoed back).
 * - `assistant` with `timestamp_ms` and no `model_call_id` → `message.delta`
 *   (`--stream-partial-output`). The other two assistant shapes are duplicate
 *   flushes; the terminal `result.result` is the whole answer.
 * - `tool_call` `started` / `completed` → `tool.started` / `tool.completed`,
 *   plus `command.executed` or `file.changed` when the payload says so.
 *   `result.permissionDenied` is a denial, not a crash.
 * - `result` → the terminal. `is_error` or subtype `error` fails the turn.
 *   The published result example has no usage object; a `usage` object is
 *   mapped when the CLI sends one.
 *
 * None of this has been checked against a live `agent` process.
 */

import type { FileChangeKind, HarnessEventBody, ToolKind, ToolStatus, Usage } from "../events.ts";
import { type HarnessErrorCode, harnessError } from "../events.ts";
import type { MappedRecord, ProtocolMapper, Terminal } from "../turn.ts";
import { isRecord, num, opt, type Rec, str } from "./util.ts";

export interface CursorMapperOptions {
  /** The factory `ask` tool as the harness names it. Default `mcp__factory__ask`. */
  readonly askTool?: string;
  readonly outputLimit?: number;
}

const TOOL_NAMES: Readonly<Record<string, { name: string; kind: ToolKind }>> = {
  readToolCall: { name: "Read", kind: "file_read" },
  editToolCall: { name: "Edit", kind: "file_change" },
  writeToolCall: { name: "Write", kind: "file_change" },
  deleteToolCall: { name: "Delete", kind: "file_change" },
  shellToolCall: { name: "Shell", kind: "command" },
  grepToolCall: { name: "Grep", kind: "search" },
  lsToolCall: { name: "LS", kind: "search" },
};

export function createCursorStreamJsonMapper(options: CursorMapperOptions = {}): ProtocolMapper {
  const askTool = options.askTool ?? "mcp__factory__ask";
  const outputLimit = options.outputLimit ?? 64 * 1024;
  const started = new Set<string>();
  let deltaCount = 0;

  const known = (events: HarnessEventBody[], terminal?: Terminal): MappedRecord =>
    terminal ? { known: true, events, terminal } : { known: true, events };

  const clip = (text: string): { output: string; truncated?: true } =>
    text.length > outputLimit
      ? { output: text.slice(0, outputLimit), truncated: true }
      : { output: text };

  const mapSystem = (rec: Rec): MappedRecord => {
    if (str(rec.subtype) !== "init") return { known: false, events: [] };
    const sessionId = str(rec.session_id);
    if (!sessionId) return known([]);
    return known([
      {
        type: "session.started",
        sessionId,
        ...opt("model", str(rec.model)),
        ...opt("cwd", str(rec.cwd)),
        ...opt("permissionMode", str(rec.permissionMode)),
      },
    ]);
  };

  const mapAssistant = (rec: Rec): MappedRecord => {
    // Real deltas are the only assistant lines that carry new text.
    if (rec.timestamp_ms === undefined || rec.model_call_id !== undefined) return known([]);
    const text = messageText(rec.message);
    if (!text) return known([]);
    deltaCount += 1;
    return known([
      { type: "message.delta", messageId: `delta#${deltaCount}`, channel: "text", text },
    ]);
  };

  const mapTool = (rec: Rec): MappedRecord => {
    const call = toolPayload(rec.tool_call);
    if (!call) return known([]);
    const callId = str(rec.call_id) ?? str(call.args.toolCallId);
    if (!callId) return known([]);
    const named = toolName(call.key, call.args, askTool);
    const events: HarnessEventBody[] = [];
    if (!started.has(callId)) {
      started.add(callId);
      events.push({
        type: "tool.started",
        callId,
        name: named.name,
        kind: named.kind,
        input: call.args,
      });
      if (named.kind === "question") {
        events.push({
          type: "question.asked",
          questionId: callId,
          text: str(call.args.question) ?? str(call.args.text) ?? JSON.stringify(call.args),
        });
      }
    }
    if (str(rec.subtype) !== "completed") return known(events);

    const outcome = toolOutcome(call.key, call.args, call.body);
    events.push({
      type: "tool.completed",
      callId,
      name: named.name,
      status: outcome.status,
      ...clip(outcome.output),
    });
    if (named.kind === "command") {
      events.push({
        type: "command.executed",
        callId,
        command: str(call.args.command) ?? outcome.command ?? "",
        exitCode: outcome.exitCode,
        status:
          outcome.status === "denied"
            ? "declined"
            : outcome.status === "ok"
              ? "completed"
              : "failed",
      });
    }
    if (named.kind === "file_change" && outcome.status === "ok" && outcome.path) {
      events.push({
        type: "file.changed",
        callId,
        path: outcome.path,
        kind: outcome.fileKind ?? "update",
      });
    }
    if (outcome.status === "denied") {
      events.push({
        type: "permission.requested",
        requestId: callId,
        tool: named.name,
        input: call.args,
        resolution: {
          decision: "deny",
          decidedBy: "harness",
          reason: "denied under the permission mode set at spawn",
        },
      });
    }
    return known(events);
  };

  const mapResult = (rec: Rec): MappedRecord => {
    const text = str(rec.result);
    const usage = isRecord(rec.usage) ? cursorUsage(rec.usage) : undefined;
    const sessionId = str(rec.session_id);
    const failed = rec.is_error === true || str(rec.subtype) === "error";
    const events: HarnessEventBody[] = [];
    if (text) {
      events.push({ type: "message.completed", messageId: "result", channel: "text", text });
    }
    const base = {
      ...(usage ? { usage } : {}),
      ...opt("sessionId", sessionId),
    };
    if (!failed) {
      return known(events, { status: "completed", ...base, ...opt("result", text) });
    }
    const message = text ?? "cursor result error";
    const code = cursorErrorCode(message);
    return known(events, {
      status: "failed",
      ...base,
      error: harnessError(code, message, {
        retryable: code === "rate_limited",
      }),
    });
  };

  return {
    map(rec) {
      switch (rec.type) {
        case "system":
          return mapSystem(rec);
        case "user":
          return known([]);
        case "assistant":
          return mapAssistant(rec);
        case "tool_call":
          return mapTool(rec);
        case "result":
          return mapResult(rec);
        default:
          return { known: false, events: [] };
      }
    },
  };
}

function messageText(message: unknown): string {
  if (!isRecord(message) || !Array.isArray(message.content)) return "";
  return message.content
    .filter(isRecord)
    .map((block) => (block.type === "text" ? (str(block.text) ?? "") : ""))
    .join("");
}

function toolPayload(value: unknown): { key: string; args: Rec; body: Rec } | undefined {
  if (!isRecord(value)) return undefined;
  const key = Object.keys(value).find((name) => name.endsWith("ToolCall") || name === "function");
  if (!key) return undefined;
  const body = value[key];
  if (!isRecord(body)) return undefined;
  if (key === "function") {
    const args = parseArguments(body.arguments);
    return { key, args: { ...args, ...(str(body.name) ? { name: str(body.name) } : {}) }, body };
  }
  return { key, args: isRecord(body.args) ? body.args : {}, body };
}

function parseArguments(value: unknown): Rec {
  if (isRecord(value)) return value;
  if (typeof value !== "string" || value === "") return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function toolName(key: string, args: Rec, askTool: string): { name: string; kind: ToolKind } {
  if (key === "function") {
    const name = str(args.name) ?? "unknown";
    return { name, kind: name === askTool ? "question" : "other" };
  }
  if (key === "mcpToolCall") {
    const name = `mcp__${str(args.server) ?? "unknown"}__${str(args.tool) ?? str(args.name) ?? "unknown"}`;
    return { name, kind: name === askTool ? "question" : "mcp" };
  }
  const knownTool = TOOL_NAMES[key];
  if (!knownTool) return { name: key, kind: "other" };
  if (knownTool.name === askTool) return { name: knownTool.name, kind: "question" };
  return knownTool;
}

function fileKindOf(key: string, success: Rec): FileChangeKind | undefined {
  if (key === "deleteToolCall") return "delete";
  if (key === "writeToolCall") return "add";
  if (key === "editToolCall") return (num(success.linesRemoved) ?? 0) > 0 ? "update" : "add";
  return undefined;
}

function toolOutcome(
  key: string,
  args: Rec,
  body: Rec,
): {
  status: ToolStatus;
  output: string;
  exitCode: number | null;
  command?: string;
  path?: string;
  fileKind?: FileChangeKind;
} {
  const result = isRecord(body.result) ? body.result : {};
  if (isRecord(result.permissionDenied)) {
    const command = str(result.permissionDenied.command);
    return {
      status: "denied",
      output: str(result.permissionDenied.errorMessage) ?? "permission denied",
      exitCode: null,
      ...(command !== undefined ? { command } : {}),
    };
  }
  if (isRecord(result.error)) {
    return {
      status: "error",
      output: str(result.error.errorMessage) ?? "tool error",
      exitCode: null,
    };
  }
  const success = isRecord(result.success) ? result.success : {};
  const exitCode = num(success.exitCode) ?? null;
  const path = str(success.path) ?? str(args.path);
  const fileKind = fileKindOf(key, success);
  const command = str(success.command);
  return {
    status: exitCode !== null && exitCode !== 0 ? "error" : "ok",
    output: toolOutput(key, success),
    exitCode,
    ...(command !== undefined ? { command } : {}),
    ...(path !== undefined ? { path } : {}),
    ...(fileKind !== undefined ? { fileKind } : {}),
  };
}

function toolOutput(key: string, success: Rec): string {
  if (key === "shellToolCall") {
    const stdout = str(success.stdout) ?? "";
    const stderr = str(success.stderr) ?? "";
    return stderr ? `${stdout}${stdout && !stdout.endsWith("\n") ? "\n" : ""}${stderr}` : stdout;
  }
  if (key === "readToolCall") return str(success.content) ?? "";
  if (key === "editToolCall" || key === "writeToolCall") {
    return str(success.diffString) ?? str(success.resultForModel) ?? "";
  }
  return str(success.content) ?? str(success.resultForModel) ?? "";
}

/** `input_tokens` is the uncached count; cache reads and writes are added in, as with Claude. */
export function cursorUsage(usage: Rec): Usage | undefined {
  const input = num(usage.input_tokens);
  const output = num(usage.output_tokens);
  if (input === undefined && output === undefined) return undefined;
  const cacheRead = num(usage.cache_read_input_tokens) ?? 0;
  const cacheWrite = num(usage.cache_creation_input_tokens) ?? 0;
  return {
    inputTokens: (input ?? 0) + cacheRead + cacheWrite,
    outputTokens: output ?? 0,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    reasoningTokens: num(usage.reasoning_tokens) ?? 0,
  };
}

function cursorErrorCode(message: string): HarnessErrorCode {
  const text = message.toLowerCase();
  if (text.includes("rate limit") || text.includes("429")) return "rate_limited";
  if (
    text.includes("auth") ||
    text.includes("api key") ||
    text.includes("not authenticated") ||
    text.includes("unauthenticated")
  ) {
    return "auth_failed";
  }
  return "harness_error";
}
