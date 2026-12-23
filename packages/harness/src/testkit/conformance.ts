/**
 * The harness driver conformance suite. Every driver must pass it before the
 * coordinator may use it.
 *
 * A driver author supplies a `ConformanceSubject`: for each scenario, a driver
 * and a session spec wired to something that behaves that way (for exec
 * drivers, the fake harness with the right knobs; for a server driver, a fake
 * server). The suite then checks behaviour only through `HarnessDriver`.
 *
 * Usage, in a `*.test.ts` file:
 *
 *     import { describe, expect, it } from "vitest";
 *     import { runHarnessConformance } from "@agentrail/harness/testkit";
 *     runHarnessConformance(mySubject, { describe, it, expect });
 *
 * Pass the test file's own `describe`, `it` and `expect`. Under `bun test`, a
 * shared module's imported `describe` registers into whichever test file
 * loaded the module first, so a second file using the kit would silently run
 * nothing. Uses only the test API both Vitest and `bun test` support.
 */

import * as vitest from "vitest";
import type { HarnessDriver, HarnessSession, ResumeBundle, SessionSpec } from "../driver.ts";
import type { HarnessEvent } from "../events.ts";
import { checkEventInvariants, runOneTurn } from "./invariants.ts";

export type ConformanceScenario =
  /** One turn with a final text answer and usage. */
  | "simple"
  /** One turn with several tool calls, including a file change and a command. */
  | "tools"
  /** Two turns in one native session; turn 2 must resume turn 1's session. */
  | "multi_turn"
  /** Emits `session.started`, then never ends on its own. */
  | "hang"
  /** As `hang`, and ignores SIGINT and SIGTERM (or the protocol's polite stop). */
  | "hang_ignoring_signals"
  /** Dies mid-stream, without a terminal record, with a non-zero exit. */
  | "crash"
  /** Writes garbage lines between valid records, then ends normally. */
  | "malformed"
  /** Goes silent, and the spec's idle timeout is short. */
  | "stall"
  /** The harness itself reports the turn failed (auth, rate limit, …). */
  | "error_result";

export interface ScenarioSetup {
  readonly driver: HarnessDriver;
  readonly spec: SessionSpec;
  /** One prompt per turn. */
  readonly prompts: readonly string[];
  /** Expected final text per turn, where the scenario has one. */
  readonly expectedResults?: readonly (string | undefined)[];
  readonly cleanup?: () => void | Promise<void>;
}

export interface ConformanceSubject {
  readonly name: string;
  /** False for a harness that never runs commands (aider only edits files): the `tools` scenario then expects no `command.executed`. */
  readonly emitsCommands?: boolean;
  setup(scenario: ConformanceScenario): Promise<ScenarioSetup>;
  readonly bounds?: {
    /** Interrupt to `turn.completed`. Default 5000 ms. */
    readonly interruptMs?: number;
    /** Per test. Default 30 000 ms. */
    readonly testTimeoutMs?: number;
  };
}

/** The slice of the test API the suite uses. */
export interface TestApi {
  readonly describe: (name: string, fn: () => void) => void;
  readonly it: (name: string, fn: () => Promise<unknown> | unknown, timeoutMs?: number) => void;
  readonly expect: typeof vitest.expect;
}

let expect: typeof vitest.expect = vitest.expect;

async function startSession(setup: ScenarioSetup): Promise<HarnessSession> {
  const started = await setup.driver.start(setup.spec);
  if (!started.ok) throw new Error(`start failed: ${started.error.code}: ${started.error.message}`);
  return started.value;
}

function prompt(setup: ScenarioSetup, i: number): string {
  const p = setup.prompts[i];
  if (p === undefined) throw new Error(`scenario setup has no prompt ${i + 1}`);
  return p;
}

function ofType<T extends HarnessEvent["type"]>(events: readonly HarnessEvent[], type: T) {
  return events.filter((e): e is Extract<HarnessEvent, { type: T }> => e.type === type);
}

function terminal(events: readonly HarnessEvent[]) {
  const t = ofType(events, "turn.completed");
  expect(t).toHaveLength(1);
  return t[0] as Extract<HarnessEvent, { type: "turn.completed" }>;
}

/** Checks the stream is self-consistent; a failure lists every violation. */
function expectInvariants(events: readonly HarnessEvent[]): void {
  expect(checkEventInvariants(events)).toEqual([]);
}

async function withSetup<T>(
  subject: ConformanceSubject,
  scenario: ConformanceScenario,
  fn: (setup: ScenarioSetup) => Promise<T>,
): Promise<T> {
  const setup = await subject.setup(scenario);
  try {
    return await fn(setup);
  } finally {
    await setup.cleanup?.();
  }
}

/**
 * Starts a turn, waits for `session.started`, interrupts, and measures how
 * long `interrupt()` took to produce the terminal event.
 */
async function interruptAfterStart(session: HarnessSession, text: string) {
  const run = session.sendTurn({ prompt: text });
  if (!run.ok) throw new Error(`sendTurn failed: ${run.error.code}`);
  const iterator = run.value.events[Symbol.asyncIterator]();
  const events: HarnessEvent[] = [];
  for (;;) {
    const next = await iterator.next();
    if (next.done) throw new Error("stream ended before session.started");
    events.push(next.value);
    if (next.value.type === "session.started") break;
  }
  const t0 = Date.now();
  await session.interrupt();
  const elapsedMs = Date.now() - t0;
  for (;;) {
    const next = await iterator.next();
    if (next.done) break;
    events.push(next.value);
  }
  const result = await run.value.result;
  return { events, result, elapsedMs, run: run.value };
}

export function runHarnessConformance(subject: ConformanceSubject, api?: TestApi): void {
  const { describe, it } = api ?? vitest;
  expect = api?.expect ?? vitest.expect;
  const interruptMs = subject.bounds?.interruptMs ?? 5000;
  const timeout = subject.bounds?.testTimeoutMs ?? 30_000;

  describe(`harness conformance: ${subject.name}`, () => {
    it(
      "states the capabilities a factory relies on",
      () =>
        withSetup(subject, "simple", async ({ driver }) => {
          const caps = driver.capabilities();
          expect(caps.driver).toBe(driver.id);
          expect(caps.harness).toBe(driver.harness);
          // A factory run must be stoppable and resumable, and must say when a turn ended.
          expect(caps.turns.supportsInterrupt).toBe(true);
          expect(caps.sessions.supportsResume).toBe(true);
          expect(caps.turns.terminalStatusQuality).not.toBe("none");
          // Never blocking on a permission prompt means the policy is enforced without a human.
          expect(["native", "whole-tool", "driver"]).toContain(caps.approvals.enforcement);
        }),
      timeout,
    );

    it(
      "simple turn: ordered events, final result, usage",
      () =>
        withSetup(subject, "simple", async (setup) => {
          const session = await startSession(setup);
          const { events, result } = await runOneTurn(session, prompt(setup, 0));
          expectInvariants(events);
          expect(events[0]?.seq).toBe(1);
          expect(events.every((e) => e.turn === 1)).toBe(true);
          const done = terminal(events);
          expect(done.status).toBe("completed");
          expect(result.status).toBe("completed");
          expect(result.turn).toBe(1);
          const expected = setup.expectedResults?.[0];
          if (expected !== undefined) expect(result.result).toBe(expected);
          expect(ofType(events, "session.started")).toHaveLength(1);
          expect(result.sessionId).toBe(ofType(events, "session.started")[0]?.sessionId);
          expect(session.sessionId).toBe(result.sessionId);
          expect(ofType(events, "message.completed").length).toBeGreaterThan(0);
          // Usage is reported, once, before the terminal event, and matches it.
          const usage = ofType(events, "usage");
          expect(usage).toHaveLength(1);
          expect(result.usage.outputTokens).toBeGreaterThan(0);
          expect(result.usage.inputTokens).toBeGreaterThan(0);
          expect(session.usage().usage).toEqual(result.usage);
          expect(session.usage().turns).toBe(1);
          const costMode = setup.driver.capabilities().usage.costUsd;
          if (costMode === "reported") expect(result.cost.source).toBe("reported");
          if (costMode === "estimated")
            expect(["estimated", "unknown"]).toContain(result.cost.source);
          if (costMode === "none") expect(result.cost.source).toBe("unknown");
          if (result.cost.source === "unknown") expect(result.cost.usd).toBeNull();
          else expect(result.cost.usd).toBeGreaterThanOrEqual(0);
          await session.close();
        }),
      timeout,
    );

    it(
      "tool calls open and close in order, with derived file and command facts",
      () =>
        withSetup(subject, "tools", async (setup) => {
          const session = await startSession(setup);
          const { events, result } = await runOneTurn(session, prompt(setup, 0));
          expectInvariants(events);
          expect(result.status).toBe("completed");
          const startedTools = ofType(events, "tool.started");
          expect(startedTools.length).toBeGreaterThan(1);
          expect(ofType(events, "tool.completed")).toHaveLength(startedTools.length);
          expect(ofType(events, "file.changed").length).toBeGreaterThan(0);
          if (subject.emitsCommands !== false)
            expect(ofType(events, "command.executed").length).toBeGreaterThan(0);
          await session.close();
        }),
      timeout,
    );

    it(
      "the same input gives the same events",
      () =>
        withSetup(subject, "tools", async (setup) => {
          const a = await startSession(setup);
          const first = await runOneTurn(a, prompt(setup, 0));
          await a.close();
          const b = await startSession(setup);
          const second = await runOneTurn(b, prompt(setup, 0));
          await b.close();
          expect(second.events).toEqual(first.events);
        }),
      timeout,
    );

    it(
      "a follow-up turn continues the same native session",
      () =>
        withSetup(subject, "multi_turn", async (setup) => {
          const session = await startSession(setup);
          const one = await runOneTurn(session, prompt(setup, 0));
          const two = await runOneTurn(session, prompt(setup, 1));
          expectInvariants([...one.events, ...two.events]);
          expect(one.result.status).toBe("completed");
          expect(two.result.status).toBe("completed");
          expect(two.result.turn).toBe(2);
          expect(two.events.every((e) => e.turn === 2)).toBe(true);
          const started = ofType(two.events, "turn.started")[0];
          expect(started?.resumeSessionId).toBe(one.result.sessionId);
          expect(two.result.sessionId).toBe(one.result.sessionId);
          const expected = setup.expectedResults?.[1];
          if (expected !== undefined) expect(two.result.result).toBe(expected);
          expect(session.usage().turns).toBe(2);
          expect(session.usage().usage.outputTokens).toBe(
            one.result.usage.outputTokens + two.result.usage.outputTokens,
          );
          await session.close();
        }),
      timeout,
    );

    it(
      "resume from an exported bundle continues the session in a new driver session",
      () =>
        withSetup(subject, "multi_turn", async (setup) => {
          const first = await startSession(setup);
          const one = await runOneTurn(first, prompt(setup, 0));
          const exported = first.exportSession();
          expect(exported.ok).toBe(true);
          if (!exported.ok) return;
          const bundle = exported.value;
          await first.close();
          // The bundle is plain JSON: it survives the event log.
          const restored = JSON.parse(JSON.stringify(bundle)) as ResumeBundle;
          expect(restored.sessionId).toBe(one.result.sessionId);
          expect(restored.turns).toBe(1);
          expect(restored.harness).toBe(setup.driver.harness);

          const resumed = await setup.driver.resume(restored, setup.spec);
          expect(resumed.ok).toBe(true);
          if (!resumed.ok) return;
          const session = resumed.value;
          expect(session.sessionId).toBe(bundle.sessionId);
          const two = await runOneTurn(session, prompt(setup, 1));
          expectInvariants(two.events);
          expect(two.result.status).toBe("completed");
          expect(two.result.turn).toBe(2);
          expect(two.events[0]?.type).toBe("turn.started");
          expect(ofType(two.events, "turn.started")[0]?.resumeSessionId).toBe(bundle.sessionId);
          expect(two.result.sessionId).toBe(bundle.sessionId);
          // Usage carries over from before the resume.
          expect(session.usage().usage.outputTokens).toBe(
            bundle.usage.outputTokens + two.result.usage.outputTokens,
          );
          expect(session.usage().turns).toBe(2);
          await session.close();
        }),
      timeout,
    );

    it(
      "resume refuses a bundle from another driver, and export needs a session id",
      () =>
        withSetup(subject, "simple", async (setup) => {
          const fresh = await startSession(setup);
          const early = fresh.exportSession();
          expect(early.ok).toBe(false);
          await fresh.close();
          const foreign: ResumeBundle = {
            version: 1,
            harness: setup.driver.harness === "codex" ? "claude-code" : "codex",
            driver: "some-other-driver",
            runId: setup.spec.runId,
            stageId: setup.spec.stageId,
            sessionId: "not-a-session-of-this-driver",
            turns: 1,
            cwd: setup.spec.cwd,
            stateFiles: [],
            usage: {
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              reasoningTokens: 0,
            },
            cost: { usd: 0, source: "reported" },
          };
          const resumed = await setup.driver.resume(foreign, setup.spec);
          expect(resumed.ok).toBe(false);
          if (!resumed.ok) expect(resumed.error.code).toBe("resume_mismatch");
        }),
      timeout,
    );

    it(
      `interrupt ends a running turn within ${interruptMs} ms`,
      () =>
        withSetup(subject, "hang", async (setup) => {
          const session = await startSession(setup);
          const { events, result, elapsedMs } = await interruptAfterStart(
            session,
            prompt(setup, 0),
          );
          expect(elapsedMs).toBeLessThan(interruptMs);
          expectInvariants(events);
          expect(terminal(events).status).toBe("interrupted");
          expect(result.status).toBe("interrupted");
          expect(result.error).toBeUndefined();
          // The session stays usable for a follow-up after an interrupt.
          expect(session.sessionId).toBeDefined();
          await session.close();
        }),
      timeout,
    );

    it(
      `interrupt still completes within ${interruptMs} ms when the harness ignores signals`,
      () =>
        withSetup(subject, "hang_ignoring_signals", async (setup) => {
          const session = await startSession(setup);
          const { events, result, elapsedMs } = await interruptAfterStart(
            session,
            prompt(setup, 0),
          );
          expect(elapsedMs).toBeLessThan(interruptMs);
          expectInvariants(events);
          expect(result.status).toBe("interrupted");
          await session.close();
        }),
      timeout,
    );

    it(
      "refuses a second turn while one runs instead of queuing it",
      () =>
        withSetup(subject, "hang", async (setup) => {
          const session = await startSession(setup);
          const run = session.sendTurn({ prompt: prompt(setup, 0) });
          expect(run.ok).toBe(true);
          const second = session.sendTurn({ prompt: prompt(setup, 0) });
          expect(second.ok).toBe(false);
          if (!second.ok) expect(second.error.code).toBe("turn_in_progress");
          const exported = session.exportSession();
          expect(exported.ok).toBe(false);
          await session.interrupt();
          if (run.ok) await run.value.result;
          await session.close();
        }),
      timeout,
    );

    it(
      "close stops a running turn and refuses new ones",
      () =>
        withSetup(subject, "hang", async (setup) => {
          const session = await startSession(setup);
          const run = session.sendTurn({ prompt: prompt(setup, 0) });
          if (!run.ok) throw new Error(run.error.message);
          const t0 = Date.now();
          await session.close();
          expect(Date.now() - t0).toBeLessThan(interruptMs);
          const result = await run.value.result;
          expect(result.status).toBe("interrupted");
          const after = session.sendTurn({ prompt: prompt(setup, 0) });
          expect(after.ok).toBe(false);
          if (!after.ok) expect(after.error.code).toBe("session_closed");
        }),
      timeout,
    );

    it(
      "a crash mid-stream becomes a fatal error event and a failed turn",
      () =>
        withSetup(subject, "crash", async (setup) => {
          const session = await startSession(setup);
          const { events, result } = await runOneTurn(session, prompt(setup, 0));
          expectInvariants(events);
          expect(result.status).toBe("failed");
          expect(result.error?.code).toBe("harness_crashed");
          expect(result.error?.fatal).toBe(true);
          const errors = ofType(events, "error");
          expect(errors.at(-1)?.error.code).toBe("harness_crashed");
          // No usage was reported, so the error comes right before the terminal event.
          expect(events.at(-2)?.type).toBe("error");
          expect(result.cost.source).toBe("unknown");
          await session.close();
        }),
      timeout,
    );

    it(
      "malformed output becomes a non-fatal error, not a crash",
      () =>
        withSetup(subject, "malformed", async (setup) => {
          const session = await startSession(setup);
          const { events, result } = await runOneTurn(session, prompt(setup, 0));
          expectInvariants(events);
          const malformed = ofType(events, "error").filter(
            (e) => e.error.code === "malformed_output",
          );
          expect(malformed.length).toBeGreaterThan(0);
          expect(malformed.every((e) => !e.error.fatal)).toBe(true);
          expect(result.status).toBe("completed");
          expect(result.diagnostics.malformedLines).toBe(malformed.length);
          await session.close();
        }),
      timeout,
    );

    it(
      "a stalled harness is stopped and the turn fails",
      () =>
        withSetup(subject, "stall", async (setup) => {
          const session = await startSession(setup);
          const { events, result } = await runOneTurn(session, prompt(setup, 0));
          expectInvariants(events);
          expect(result.status).toBe("failed");
          expect(result.error?.code).toBe("harness_stalled");
          await session.close();
        }),
      timeout,
    );

    it(
      "a failure the harness reports is a failed turn with an error",
      () =>
        withSetup(subject, "error_result", async (setup) => {
          const session = await startSession(setup);
          const { events, result } = await runOneTurn(session, prompt(setup, 0));
          expectInvariants(events);
          expect(result.status).toBe("failed");
          expect(result.error).toBeDefined();
          expect(result.error?.fatal).toBe(true);
          expect(terminal(events).error).toEqual(result.error);
          await session.close();
        }),
      timeout,
    );
  });
}
