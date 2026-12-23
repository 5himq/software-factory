import { describe, expect, it } from "vitest";
import {
  createAiderMapper,
  createTurnTracker,
  DEFAULT_PERMISSION_POLICY,
  type HarnessEvent,
  type ProcessExit,
} from "../src/index.ts";

const OK: ProcessExit = { code: 0, signal: null };
const BANNER = ["Aider v0.86.0", "Model: m with diff edit format", ""];
const TOKENS = "Tokens: 950 sent, 120 received. Cost: $0.0089 message, $0.0089 session.";
const STOP = "Only 3 reflections allowed, stopping.";

function run(lines: readonly string[]) {
  const tracker = createTurnTracker({
    turn: 1,
    firstSeq: 1,
    mapper: createAiderMapper({ sessionId: "factory-r1-s1" }),
    permissions: DEFAULT_PERMISSION_POLICY,
  });
  const events: HarnessEvent[] = [...tracker.start()];
  const early: HarnessEvent[] = [];
  for (const l of lines) {
    const r = tracker.line(l).events;
    events.push(...r);
    early.push(...r.filter((e) => e.type === "turn.completed"));
  }
  events.push(...tracker.finish({ kind: "exited", exit: OK }));
  const done = events.find((e) => e.type === "turn.completed");
  return { done, early, events };
}

describe("aider stop message in answer text", () => {
  it("does not end the turn early", () => {
    const { done, early } = run([...BANNER, "quoting:", STOP, "more", "", TOKENS]);
    expect(early).toEqual([]);
    expect(done).toMatchObject({ status: "completed", result: expect.stringContaining("more") });
  });

  it("keeps the quoted stop line in one message", () => {
    const { events } = run([...BANNER, "quoting:", STOP, "more", "", TOKENS]);
    const done = events.flatMap((e) => (e.type === "message.completed" ? [e] : []));
    expect(done).toHaveLength(1);
    expect(JSON.stringify(done[0])).toContain(`quoting:\\n${STOP}\\nmore`);
  });

  it("a real stop still fails", () => {
    const { done } = run([...BANNER, "x", "", TOKENS, STOP]);
    expect(done).toMatchObject({ status: "failed" });
  });

  it("an API error after a quoted stop line is the reported error", () => {
    const { done } = run([
      ...BANNER,
      "x",
      "",
      TOKENS,
      "quoting:",
      STOP,
      "litellm.RateLimitError: AnthropicException - rate limited you",
    ]);
    expect(done).toMatchObject({
      status: "failed",
      error: { code: "rate_limited", retryable: true },
    });
    expect(JSON.stringify(done)).not.toContain("three reflections");
  });
});
