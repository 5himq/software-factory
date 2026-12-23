import { describe, expect, it } from "vitest";
import {
  createAiderMapper,
  createTurnTracker,
  DEFAULT_PERMISSION_POLICY,
  type HarnessEvent,
  type ProcessExit,
} from "../src/index.ts";

const LINES = [
  "Aider v0.86.0",
  "Model: anthropic/claude-sonnet-5-5 with diff edit format",
  "",
  "x",
  "",
  "Tokens: 950 sent, 120 received. Cost: $0.0089 message, $0.0089 session.",
];

function finishWith(outcome: Parameters<ReturnType<typeof createTurnTracker>["finish"]>[0]) {
  const tracker = createTurnTracker({
    turn: 1,
    firstSeq: 1,
    mapper: createAiderMapper({ sessionId: "s" }),
    permissions: DEFAULT_PERMISSION_POLICY,
  });
  const events: HarnessEvent[] = [...tracker.start()];
  for (const l of LINES) events.push(...tracker.line(l).events);
  events.push(...tracker.finish(outcome));
  const done = events.find((e) => e.type === "turn.completed");
  if (done?.type !== "turn.completed") throw new Error("no turn.completed");
  return done;
}

describe("aider usage survives a bad exit", () => {
  it.each([
    ["exit 1", { kind: "exited", exit: { code: 1, signal: null } as ProcessExit }, "failed"],
    [
      "a signal",
      { kind: "exited", exit: { code: null, signal: "SIGKILL" } as ProcessExit },
      "failed",
    ],
  ] as const)("%s keeps its usage and cost", (_n, outcome, status) => {
    const done = finishWith(outcome);
    expect(done.status).toBe(status);
    expect(done.error?.code).toBe("harness_crashed");
    expect(done.usage.inputTokens).toBeGreaterThan(0);
    expect(done.cost.usd).toBeGreaterThan(0);
  });

  it("does not complete when the exit code was never confirmed", () => {
    const done = finishWith({ kind: "exited", exit: { code: null, signal: null } });
    expect(done.status).toBe("failed");
    expect(done.usage.inputTokens).toBeGreaterThan(0);
    expect(done.cost.usd).toBeGreaterThan(0);
  });

  it("completes on exit code 0", () => {
    expect(finishWith({ kind: "exited", exit: { code: 0, signal: null } }).status).toBe(
      "completed",
    );
  });
});
