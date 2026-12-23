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

const ERR = "litellm.AuthenticationError: example";
const RETRY = "Retrying in 0.2 seconds...";

describe("aider model calls", () => {
  it("fails when the last call prints an answer without a usage report", () => {
    const { done } = run([...BANNER, "first", "", TOKENS, "second"]);
    expect(done).toMatchObject({
      status: "failed",
      usage: { inputTokens: 950, outputTokens: 120 },
      cost: { usd: 0.0089 },
      error: { code: "harness_error" },
    });
  });

  it("completes when only edit notifications follow the usage report", () => {
    const { done } = run([...BANNER, "first", "", TOKENS, "", "a.ts", "Applied edit to a.ts"]);
    expect(done).toMatchObject({ status: "completed", result: "first" });
  });

  it.each([
    ["a path with a space", ["", "docs/my file.md", "Applied edit to docs/my file.md"]],
    [
      "a best-practice warning",
      [
        "Warning: it's best to only add files that need changes to the chat.",
        "https://aider.chat/x",
        "Applied edit to a.ts",
      ],
    ],
    ["a gitignore skip", ["Skipping edits to x.log that matches gitignore spec."]],
    ["a summarization failure", ["Summarization failed for model m: boom"]],
    ["a bad patch format", ["Response does not appear to be in patch format."]],
  ])("completes after %s follows the usage report", (_n, after) => {
    const { done } = run([...BANNER, "first", "", TOKENS, ...after]);
    expect(done).toMatchObject({ status: "completed", result: "first" });
  });

  it.each([
    ["a git error", ["Git error: boom"]],
    ["a create failure", ["Unable to create x, skipping edits."]],
    ["an API error before an edit", [ERR, "Applied edit to a.ts"]],
  ])("fails when %s follows the usage report", (_n, after) => {
    const { done } = run([...BANNER, "first", "", TOKENS, ...after]);
    expect(done).toMatchObject({ status: "failed" });
  });

  const SUMMARY_FAIL = [
    "litellm.APIConnectionError: boom",
    "The API provider is not able to authenticate you.",
    RETRY,
  ];

  it.each([
    ["an API error with a retry", SUMMARY_FAIL],
    ["a retry that works", [SUMMARY_FAIL[0] as string, SUMMARY_FAIL[2] as string]],
    ["a summarizer failure", ["summarizer unexpectedly failed for all models"]],
    ["after several edits", ["Applied edit to b.ts", ...SUMMARY_FAIL]],
  ])("completes when the history summary call fails (%s)", (_n, after) => {
    const { done, events } = run([
      ...BANNER,
      "first",
      "",
      TOKENS,
      "",
      "a.ts",
      "Applied edit to a.ts",
      ...after,
    ]);
    expect(done).toMatchObject({
      status: "completed",
      result: "first",
      usage: { inputTokens: 950, outputTokens: 120 },
      cost: { usd: 0.0089 },
    });
    expect(JSON.stringify(events)).not.toMatch(/litellm|authenticate|summarizer|Retrying/);
  });

  it.each([
    ["an API error before an edit", [...BANNER, "first", "", TOKENS, ERR, "Applied edit to a.ts"]],
    [
      "a second answer",
      [...BANNER, "first", "", TOKENS, "Applied edit to a.ts", "second", ERR, RETRY],
    ],
    ["a second answer without an edit", [...BANNER, "first", "", TOKENS, "second", ERR, RETRY]],
    [
      "a git error after an edit",
      [...BANNER, "first", "", TOKENS, "Applied edit to a.ts", "Git error: boom"],
    ],
    [
      "a create failure after an edit",
      [
        ...BANNER,
        "first",
        "",
        TOKENS,
        "Applied edit to a.ts",
        "Unable to create x, skipping edits.",
      ],
    ],
  ])("fails on %s", (_n, lines) => {
    expect(run(lines).done).toMatchObject({ status: "failed" });
  });

  it("keeps a quoted API error in the answer when the call succeeds", () => {
    const { done } = run([...BANNER, "before", ERR, "after", "", TOKENS]);
    expect(done).toMatchObject({ status: "completed", result: `before\n${ERR}\nafter` });
  });

  it("drops the error lines when a retry confirms the error", () => {
    const { done } = run([...BANNER, "before", ERR, "detail", RETRY, "answer", "", TOKENS]);
    expect(done).toMatchObject({ status: "completed", result: "answer" });
  });

  it("a new error after a retry replaces the old one", () => {
    const { done } = run([
      ...BANNER,
      "litellm.RateLimitError: rate limited you",
      RETRY,
      "litellm.BadRequestError: invalid parameter",
    ]);
    expect(done).toMatchObject({
      status: "failed",
      error: { code: "api_error", retryable: false },
    });
  });

  it("fails on a one-word second answer after a blank, keeping the earlier usage", () => {
    const { done } = run([...BANNER, "first", "", TOKENS, "", "second"]);
    expect(done).toMatchObject({ status: "failed", usage: { inputTokens: 950 } });
  });

  it.each([[["a.ts"]], [["a.ts", "b.ts"]]])("completes after paths %j and edits", (paths) => {
    const lines = [...BANNER, "first", "", TOKENS];
    for (const p of paths) lines.push("", p);
    for (const p of paths) lines.push(`Applied edit to ${p}`);
    const { done, events } = run(lines);
    expect(done).toMatchObject({ status: "completed" });
    const text = JSON.stringify(events.filter((e) => e.type.startsWith("message.")));
    for (const p of paths) expect(text).not.toContain(p);
  });

  it("keeps a higher total when a quoted session cost is lower", () => {
    const quoted = "Cost: $0.0001 message, $0.0001 session.";
    for (const lines of [
      [...BANNER, "first", "", TOKENS, "", "more text", quoted],
      [...BANNER, "first", "", TOKENS, "", "more text", quoted, "", "Tokens: 1 sent, 1 received."],
    ]) {
      expect(run(lines).done).toMatchObject({ cost: { usd: 0.0089 } });
    }
  });

  it("ignores a lower inline cost on a later report", () => {
    const low = "Tokens: 1 sent, 1 received. Cost: $0.0001 message, $0.0001 session.";
    expect(run([...BANNER, "first", "", TOKENS, "second", "", low]).done).toMatchObject({
      cost: { usd: 0.0089 },
    });
  });

  it("counts a separate Cost line after a token report", () => {
    const { done } = run([
      ...BANNER,
      "first",
      "",
      "Tokens: 950 sent, 100 cache hit, 120 received.",
      "Cost: $0.0200 message, $0.0300 session.",
    ]);
    expect(done).toMatchObject({ status: "completed", cost: { usd: 0.03 } });
  });
});
