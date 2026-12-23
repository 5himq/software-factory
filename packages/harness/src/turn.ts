/**
 * The turn tracker: one per turn, shared by every exec driver. Mappers turn
 * one harness record into event bodies; the tracker stamps them, enforces the
 * ordering rules in events.ts, and decides how the turn ends.
 *
 * It is pure and synchronous: feed it lines and an outcome, get events. That
 * is what lets the same fixture produce the same events in a unit test and
 * through a real process.
 */

import type { PriceTable } from "./driver.ts";
import {
  type Cost,
  type HarnessError,
  type HarnessEvent,
  type HarnessEventBody,
  harnessError,
  type TurnStatus,
  UNKNOWN_COST,
  type Usage,
  ZERO_USAGE,
} from "./events.ts";
import { isBlank, OVERSIZED_LINE, parseJsonLine } from "./jsonl.ts";
import type { PermissionPolicy } from "./permission.ts";
import type { ProcessExit } from "./process.ts";

/** How the harness itself says the turn ended. */
export interface Terminal {
  readonly status: "completed" | "failed";
  readonly result?: string;
  readonly sessionId?: string;
  readonly usage?: Usage;
  /** Only when the harness reports cost itself. */
  readonly cost?: Cost;
  readonly model?: string;
  readonly error?: HarnessError;
}

export interface MappedRecord {
  /** False when the record's type is not one the mapper knows. Counted in diagnostics. */
  readonly known: boolean;
  readonly events: readonly HarnessEventBody[];
  readonly terminal?: Terminal;
}

/** Maps one harness record to event bodies. Stateful per turn; never throws on odd input. */
export interface ProtocolMapper {
  readonly emitUnknownRecords?: boolean;
  map(record: { readonly type: string } & Readonly<Record<string, unknown>>): MappedRecord;
  /** Harnesses that print text: gets every line as is (blank ones too) instead of `map` getting parsed JSON. */
  mapLine?(line: string): MappedRecord;
  /** For harnesses with no terminal record: how the turn ended, once the process exits with code 0. */
  end?(): MappedRecord;
}

export type TurnOutcome =
  /** The process exited on its own. */
  | { readonly kind: "exited"; readonly exit: ProcessExit }
  /** We interrupted it on request. */
  | { readonly kind: "interrupted"; readonly exit: ProcessExit }
  /** We killed it: stall, timeout, or a policy stop. */
  | { readonly kind: "killed"; readonly error: HarnessError; readonly exit: ProcessExit }
  | { readonly kind: "spawn_failed"; readonly message: string };

export interface TurnTrackerOptions {
  readonly turn: number;
  /** The seq of this turn's first event. */
  readonly firstSeq: number;
  readonly mapper: ProtocolMapper;
  readonly permissions: PermissionPolicy;
  readonly resumeSessionId?: string;
  readonly priceTable?: PriceTable;
  /** Model to price against when the harness does not name one. */
  readonly model?: string;
  /** At most this many `malformed_output` events per turn; the rest are only counted. */
  readonly maxMalformedEvents?: number;
}

export interface LineOutcome {
  readonly events: readonly HarnessEvent[];
  /** When set, the driver must stop the process; the turn fails with this error. */
  readonly stop?: HarnessError;
}

export interface TurnTracker {
  start(): readonly HarnessEvent[];
  line(line: string): LineOutcome;
  /** Interrupt requested: any terminal still to come ends the turn as `interrupted`. */
  markInterrupted(): void;
  finish(outcome: TurnOutcome): readonly HarnessEvent[];
  readonly state: TurnTrackerState;
}

export interface TurnTrackerState {
  readonly nextSeq: number;
  readonly eventCount: number;
  readonly sessionId: string | undefined;
  /** True once `turn.completed` has been emitted. */
  readonly done: boolean;
  readonly status: TurnStatus | undefined;
  readonly result: string | undefined;
  readonly usage: Usage;
  readonly cost: Cost;
  readonly error: HarnessError | undefined;
  readonly question: { readonly questionId: string; readonly text: string } | undefined;
  readonly malformedLines: number;
  readonly unknownLines: number;
  readonly linesAfterTerminal: number;
}

export function createTurnTracker(options: TurnTrackerOptions): TurnTracker {
  const maxMalformedEvents = options.maxMalformedEvents ?? 20;
  let seq = options.firstSeq;
  let eventCount = 0;
  let sessionId = options.resumeSessionId;
  let done = false;
  let interrupted = false;
  let status: TurnStatus | undefined;
  let result: string | undefined;
  let usage: Usage = ZERO_USAGE;
  let cost: Cost = UNKNOWN_COST;
  let error: HarnessError | undefined;
  let question: { questionId: string; text: string } | undefined;
  let heldTerminal: Terminal | undefined;
  let policyFailure: HarnessError | undefined;
  let malformedLines = 0;
  let unknownLines = 0;
  let linesAfterTerminal = 0;
  const openTools = new Map<string, string>();

  const stamp = (body: HarnessEventBody): HarnessEvent => {
    eventCount += 1;
    return { ...body, seq: seq++, turn: options.turn } as HarnessEvent;
  };

  /** Applies one mapped body: bookkeeping, then the stamped event. */
  const accept = (body: HarnessEventBody, out: HarnessEvent[]): void => {
    switch (body.type) {
      case "session.started":
        if (options.resumeSessionId !== undefined && body.sessionId !== options.resumeSessionId) {
          policyFailure ??= harnessError(
            "resume_mismatch",
            `asked to resume session ${options.resumeSessionId} but the harness started ${body.sessionId}`,
          );
        }
        sessionId = body.sessionId;
        break;
      case "tool.started":
        openTools.set(body.callId, body.name);
        break;
      case "tool.completed":
        if (!openTools.has(body.callId)) {
          // A completion with no start: synthesize the start so the order rule holds.
          out.push(
            stamp({
              type: "tool.started",
              callId: body.callId,
              name: body.name,
              kind: "other",
              input: null,
            }),
          );
        }
        openTools.delete(body.callId);
        break;
      case "question.asked":
        question = { questionId: body.questionId, text: body.text };
        break;
      case "permission.requested":
        if (body.resolution.decision === "deny" && options.permissions.onDenied === "fail-turn") {
          policyFailure ??= harnessError(
            "permission_denied",
            `tool ${body.tool} was denied and the policy fails the turn on denial`,
          );
        }
        break;
      default:
        break;
    }
    out.push(stamp(body));
  };

  const closeOpenTools = (out: HarnessEvent[]): void => {
    for (const [callId, name] of openTools) {
      out.push(stamp({ type: "tool.completed", callId, name, status: "cancelled" }));
    }
    openTools.clear();
  };

  const complete = (
    out: HarnessEvent[],
    final: {
      status: TurnStatus;
      result?: string | undefined;
      usage?: Usage | undefined;
      cost?: Cost | undefined;
      model?: string | undefined;
      error?: HarnessError | undefined;
    },
  ): void => {
    closeOpenTools(out);
    if (final.error) out.push(stamp({ type: "error", error: final.error }));
    usage = final.usage ?? ZERO_USAGE;
    cost =
      final.cost ?? estimateCost(final.usage, final.model ?? options.model, options.priceTable);
    if (final.usage) {
      const model = final.model ?? options.model;
      out.push(stamp({ type: "usage", usage, cost, ...(model ? { model } : {}) }));
    }
    status = final.status;
    result = final.result;
    error = final.error;
    out.push(
      stamp({
        type: "turn.completed",
        status: final.status,
        usage,
        cost,
        ...(final.result !== undefined ? { result: final.result } : {}),
        ...(sessionId !== undefined ? { sessionId } : {}),
        ...(final.error ? { error: final.error } : {}),
        ...(question ? { question } : {}),
      }),
    );
    done = true;
  };

  const completeFromTerminal = (terminal: Terminal, out: HarnessEvent[]): void => {
    if (policyFailure) {
      complete(out, { ...terminal, status: "failed", error: policyFailure });
      return;
    }
    complete(out, terminal);
  };

  return {
    start() {
      const body: HarnessEventBody =
        options.resumeSessionId === undefined
          ? { type: "turn.started" }
          : { type: "turn.started", resumeSessionId: options.resumeSessionId };
      return [stamp(body)];
    },

    line(line) {
      const mapLine = options.mapper.mapLine;
      if (!mapLine && isBlank(line)) return { events: [] };
      if (done) {
        linesAfterTerminal += 1;
        return { events: [] };
      }
      const out: HarnessEvent[] = [];
      const parsed = mapLine && line !== OVERSIZED_LINE ? undefined : parseJsonLine(line);
      if (parsed && !parsed.ok) {
        malformedLines += 1;
        if (malformedLines <= maxMalformedEvents) {
          out.push(
            stamp({
              type: "error",
              error: harnessError(
                "malformed_output",
                `harness wrote a line that is ${parsed.reason}: ${JSON.stringify(parsed.preview)}`,
                { fatal: false },
              ),
            }),
          );
        }
        return { events: out };
      }
      let mapped: MappedRecord;
      try {
        mapped = parsed
          ? options.mapper.map(parsed.value)
          : (options.mapper.mapLine?.(line) ?? { known: false, events: [] });
      } catch (cause) {
        // A mapper bug must not take the run down; report it like bad input.
        malformedLines += 1;
        out.push(
          stamp({
            type: "error",
            error: harnessError(
              "malformed_output",
              `could not map a ${parsed ? parsed.value.type : "text"} record: ${cause instanceof Error ? cause.message : String(cause)}`,
              { fatal: false },
            ),
          }),
        );
        return { events: out };
      }
      if (!mapped.known) {
        unknownLines += 1;
        if (parsed && options.mapper.emitUnknownRecords && mapped.events.length === 0) {
          accept({ type: "raw", rawType: parsed.value.type, payload: parsed.value }, out);
        }
      }
      for (const body of mapped.events) accept(body, out);
      if (mapped.terminal) {
        if (mapped.terminal.sessionId !== undefined) sessionId = mapped.terminal.sessionId;
        if (interrupted) heldTerminal = mapped.terminal;
        else completeFromTerminal(mapped.terminal, out);
        return { events: out };
      }
      if (policyFailure && !interrupted) return { events: out, stop: policyFailure };
      return { events: out };
    },

    markInterrupted() {
      interrupted = true;
    },

    finish(outcome) {
      const out: HarnessEvent[] = [];
      if (done) return out;
      // What the harness reported before it died still counts; the status never comes from here.
      const reported = (): { usage?: Usage | undefined; cost?: Cost | undefined } => {
        const t = options.mapper.end?.()?.terminal;
        return { usage: t?.usage, cost: t?.cost };
      };
      switch (outcome.kind) {
        case "interrupted": {
          const late = heldTerminal ? undefined : reported();
          complete(out, {
            status: "interrupted",
            usage: heldTerminal?.usage ?? late?.usage,
            cost: heldTerminal?.cost ?? late?.cost,
            model: heldTerminal?.model,
            result: heldTerminal?.result,
          });
          break;
        }
        case "killed":
          complete(out, { status: "failed", error: outcome.error, ...reported() });
          break;
        case "spawn_failed":
          complete(out, {
            status: "failed",
            error: harnessError("spawn_failed", `could not start the harness: ${outcome.message}`),
          });
          break;
        case "exited": {
          const { code, signal } = outcome.exit;
          const crashed = signal !== null || (code !== null && code !== 0);
          const own = options.mapper.end?.();
          // A null code means the sandbox never confirmed the exit.
          if (own?.terminal && code === 0 && signal === null) {
            for (const body of own.events) accept(body, out);
            completeFromTerminal(own.terminal, out);
            break;
          }
          complete(out, {
            status: "failed",
            usage: own?.terminal?.usage,
            cost: own?.terminal?.cost,
            error: crashed
              ? harnessError(
                  "harness_crashed",
                  `harness exited ${signal ? `on ${signal}` : `with code ${code}`} before a terminal event`,
                  { retryable: true },
                )
              : harnessError(
                  "no_terminal_event",
                  "harness exited cleanly without a terminal event",
                  {
                    retryable: true,
                  },
                ),
          });
          break;
        }
      }
      return out;
    },

    get state(): TurnTrackerState {
      return {
        nextSeq: seq,
        eventCount,
        sessionId,
        done,
        status,
        result,
        usage,
        cost,
        error,
        question,
        malformedLines,
        unknownLines,
        linesAfterTerminal,
      };
    },
  };
}

/** Prices usage with the caller's table. Unknown model or no usage: cost unknown, never zero. */
export function estimateCost(
  usage: Usage | undefined,
  model: string | undefined,
  table: PriceTable | undefined,
): Cost {
  if (!usage || !model || !table) return UNKNOWN_COST;
  const price = table[model];
  if (!price) return UNKNOWN_COST;
  const cacheRead = price.cacheReadPerMTok ?? price.inputPerMTok;
  const cacheWrite = price.cacheWritePerMTok ?? price.inputPerMTok;
  const fresh = Math.max(0, usage.inputTokens - usage.cacheReadTokens - usage.cacheWriteTokens);
  const usd =
    (fresh * price.inputPerMTok +
      usage.cacheReadTokens * cacheRead +
      usage.cacheWriteTokens * cacheWrite +
      usage.outputTokens * price.outputPerMTok) /
    1_000_000;
  return { usd, source: "estimated" };
}
