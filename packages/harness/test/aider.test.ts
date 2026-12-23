import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  aiderProtocol,
  createAiderMapper,
  createExecDriver,
  createTurnTracker,
  DEFAULT_PERMISSION_POLICY,
  findRawCredentials,
  type HarnessEvent,
  MODEL_PROXY_PLACEHOLDER_KEY as KEY,
  type PermissionPolicy,
  type ProcessExit,
  type ProcessRunner,
  type SessionSpec,
  type SpawnSpec,
  UNKNOWN_COST,
  ZERO_USAGE,
} from "../src/index.ts";
import { createSecretGuard } from "../src/secrets.ts";
import { checkEventInvariants, collect, runOneTurn } from "../src/testkit/index.ts";

const OK: ProcessExit = { code: 0, signal: null };
const BANNER = [
  "Aider v0.86.0",
  "Model: anthropic/claude-sonnet-5-5 with diff edit format",
  "Git repo: .git with 12 files",
  "Repo-map: using 4096 tokens, auto refresh",
  "",
];
const TOKENS = "Tokens: 950 sent, 120 received. Cost: $0.0089 message, $0.0089 session.";
const AUTH = [
  "litellm.AuthenticationError: AnthropicException - invalid x-api-key",
  "The API provider is not able to authenticate you. Check your API key.",
];
const RATE = [
  "litellm.RateLimitError: AnthropicException - rate limit",
  "The API provider has rate limited you. Try again later or check your quotas.",
];
const DOWN = [
  "litellm.InternalServerError: boom",
  "The API provider's servers are down or overloaded.",
];
const RETRY = "Retrying in 0.2 seconds...";
const SAFETY =
  `--yes-always --no-pretty --stream --no-auto-commits --no-dirty-commits --no-gitignore
 --no-check-update --no-analytics --no-show-release-notes --no-detect-urls
 --no-suggest-shell-commands --no-auto-lint --no-auto-test --no-show-model-warnings
 --no-notifications`.split(/\s+/);

const ofType = <T extends HarnessEvent["type"]>(events: readonly HarnessEvent[], type: T) =>
  events.filter((e) => e.type === type) as Extract<HarnessEvent, { type: T }>[];

function run(lines: readonly string[], exit: ProcessExit = OK) {
  const tracker = createTurnTracker({
    turn: 1,
    firstSeq: 1,
    mapper: createAiderMapper({ sessionId: "factory-r1-s1" }),
    permissions: DEFAULT_PERMISSION_POLICY,
  });
  const events = [...tracker.start()];
  for (const l of lines) events.push(...tracker.line(l).events);
  events.push(...tracker.finish({ kind: "exited", exit }));
  expect(checkEventInvariants(events)).toEqual([]);
  const done = ofType(events, "turn.completed")[0];
  if (!done) throw new Error("no turn.completed");
  return { events, done };
}

const pol = (p: Partial<PermissionPolicy>): PermissionPolicy => ({
  mode: "sandbox-boundary",
  allowTools: [],
  denyTools: [],
  onDenied: "continue",
  ...p,
});
const allow = (...allowTools: string[]) => pol({ mode: "allowlist", allowTools });
const spec = (over: Partial<SessionSpec> = {}): SessionSpec => ({
  runId: "r1",
  stageId: "s1",
  cwd: "/workspace/repo",
  env: { PATH: "/usr/bin" },
  permissions: pol({}),
  model: "claude-sonnet-5-5",
  modelProxy: { baseUrl: "http://proxy:1/anthropic" },
  isolation: { configDir: "/run/aider" },
  ...over,
});
const inv = (over: Partial<SessionSpec> = {}, prompt = "do it", resumeSessionId?: string) =>
  aiderProtocol().invocation({
    spec: spec(over),
    prompt,
    ...(resumeSessionId ? { resumeSessionId } : {}),
  });
const sent = (i: { args: readonly string[] }) =>
  i.args.find((a) => a.startsWith("--message="))?.slice("--message=".length) ?? "";
const after = (args: readonly string[], flag: string) => args[args.indexOf(flag) + 1];

describe("aider invocation", () => {
  it.each([
    ["boundary, nothing denied", pol({}), false],
    ["boundary, unrelated deny", pol({ denyTools: ["Bash(git push *)"] }), false],
    ["Edit denied", pol({ denyTools: ["Edit"] }), true],
    ["Write denied", pol({ denyTools: ["Write"] }), true],
    ["Edit denied by pattern denies the tool", pol({ denyTools: ["Edit(src/**)"] }), true],
    ["deny *", pol({ denyTools: ["*"] }), true],
    ["empty allowlist", allow(), true],
    ["default read-only allowlist", DEFAULT_PERMISSION_POLICY, true],
    ["allow Edit only", allow("Edit"), true],
    ["allow Write only", allow("Write"), true],
    ["allow Edit and Write", allow("Edit", "Write"), false],
    ["allow *", allow("*"), false],
    ["path-scoped allows only", allow("Edit(src/**)", "Write(src/**)"), true],
    ["deny beats allow", { ...allow("Edit", "Write"), denyTools: ["Write"] }, true],
  ])("edit permission: %s", (_n, permissions, readOnly) => {
    expect(after(inv({ permissions }).args, "--chat-mode") === "ask").toBe(readOnly);
  });

  it("pins every safety flag, passes the prompt as --message, makes lines unwrappable", () => {
    const i = inv({}, "secret-ish prompt");
    expect(i.args).toEqual(expect.arrayContaining(SAFETY));
    expect(sent(i)).toBe("secret-ish prompt");
    expect(i.stdin).toBe("");
    expect(Number(i.env.COLUMNS)).toBeGreaterThanOrEqual(10000);
    expect(findRawCredentials(i.env)).toEqual([]);
  });

  it.each([
    ["claude-sonnet-5-5", "http://proxy:1/anthropic", "anthropic/claude-sonnet-5-5"],
    ["gpt-5", "http://proxy:1/openai/v1", "openai/gpt-5"],
    ["openrouter/x-y", "http://proxy:1/anthropic", "anthropic/openrouter/x-y"],
  ])("model %s via %s is pinned as %s with only the placeholder key", (model, baseUrl, full) => {
    const { args } = inv({ model, modelProxy: { baseUrl } });
    expect([after(args, "--model"), after(args, "--weak-model")]).toEqual([full, full]);
    if (full.startsWith("openai/")) {
      expect(after(args, "--openai-api-base")).toBe(baseUrl);
      expect(after(args, "--api-key")).toBe(`openai=${KEY}`);
    } else if (full.startsWith("anthropic/")) {
      expect(after(args, "--set-env")).toBe(`ANTHROPIC_API_BASE=${baseUrl}`);
      expect(after(args, "--api-key")).toBe(`anthropic=${KEY}`);
    }
    expect(args.join("\n")).not.toMatch(/sk-[A-Za-z0-9]/);
  });

  it("derives a safe session id, history files in the run dir, and resume flags", () => {
    const fresh = inv({ runId: "run/1 x", stageId: "s.t" });
    expect(after(fresh.args, "--chat-history-file")).toBe("/run/aider/factory-run-1-x-s-t.md");
    expect(after(fresh.args, "--input-history-file")).toBe("/run/aider/input.history");
    expect(fresh.args).not.toContain("--restore-chat-history");
    const resumed = inv({}, "go on", "factory-old-1");
    expect(after(resumed.args, "--chat-history-file")).toBe("/run/aider/factory-old-1.md");
    expect(resumed.args).toContain("--restore-chat-history");
    expect(aiderProtocol().stateFiles("factory-old-1", spec())).toEqual(["factory-old-1.md"]);
  });

  // biome-ignore format: dense table
  it.each([
    ["!rm -rf /", true], ["/run make", true], [" !x", true], ["\n/drop", true],
    ["  /add secrets", true], ["!", true], ["/", true],
    ["\u0085!id", true], ["\x1c/run id", true], ["\x1f!x", true], [" \u0085 !x", true],
    ["fix the bug", false], ["  indented", false], ["see a/b !x", false], ["-dash", false], ["l1\n/l2", false],
  ])("prompt %j: aider-command neutralised=%s, otherwise untouched", (prompt, risky) => {
    const message = sent(inv({}, prompt));
    if (!risky) return expect(message).toBe(prompt);
    expect("/!").not.toContain(message[0] ?? "x");
    expect("/!").not.toContain(message.trimStart()[0] ?? "x");
    expect(message).toBe(`Task: ${prompt}`);
  });
});

describe("aider output mapping", () => {
  it("ignores what aider prints before its banner", () => {
    const { done } = run([
      "",
      "Update git name with: git config user.name",
      ...BANNER,
      "hi",
      TOKENS,
    ]);
    expect(done.result).toBe("hi");
  });

  it("reads the banner, keeps markdown and inner blank lines, trims the edges", () => {
    // biome-ignore format: dense table
    const answer = ["# Plan", "", "    indented  ", "<<<<<<< SEARCH", "a", "=======", "b", ">>>>>>> REPLACE"];
    const { events, done } = run([...BANNER, "", ...answer, "", TOKENS]);
    expect(ofType(events, "session.started")).toMatchObject([
      { sessionId: "factory-r1-s1", harnessVersion: "0.86.0" },
    ]);
    expect(done).toMatchObject({ status: "completed", result: answer.join("\n") });
    expect(ofType(events, "message.completed").map((e) => e.text)).toEqual([answer.join("\n")]);
    const deltas = ofType(events, "message.delta");
    expect(deltas.every((e) => e.channel === "text")).toBe(true);
    expect(
      deltas
        .map((e) => e.text)
        .join("")
        .replace(/\s/g, ""),
    ).toBe(answer.join("").replace(/\s/g, ""));
  });

  it("consumes the extra banner lines and keeps the resume notice out of the answer", () => {
    const lines = [
      "Aider v0.86.0",
      "Main model: a/b with diff edit format",
      "Weak model: a/b",
      "Git repo: .git with 2,000 files",
      "Warning: For large repos, consider using --subtree-only and .aiderignore",
      "Repo-map: disabled because map_tokens == 0",
      "Restored previous conversation history.",
      "",
      "Done.",
      "",
      TOKENS,
    ];
    expect(run(lines).done.result).toBe("Done.");
  });

  const cost = (m: string, s = m) => `Cost: $${m} message, $${s} session.`;
  // biome-ignore format: dense table
  it.each([
    ["plain", ["Tokens: 950 sent, 120 received."], [950, 120, 0, 0], null],
    ["k units", [`Tokens: 2.3k sent, 12k received. ${cost("0.0089")}`], [2300, 12000, 0, 0], 0.0089],
    ["cache hit", [`Tokens: 2.3k sent, 1.1k cache hit, 120 received. ${cost("0.02")}`], [2300, 120, 1100, 0], 0.02],
    ["cache write", [`Tokens: 2.3k sent, 1.1k cache write, 120 received. ${cost("0.02")}`], [2300, 120, 0, 1100], 0.02],
    ["cost on own line", ["Tokens: 2.3k sent, 1.1k cache write, 5 cache hit, 120 received.", cost("0.0089")], [2300, 120, 5, 1100], 0.0089],
  ])("usage line: %s", (_n, lines, [i, o, r, w], usd) => {
    const { done } = run([...BANNER, "hi", ...lines]);
    expect(done.result).toBe("hi");
    expect(done.usage).toMatchObject({
      inputTokens: i,
      outputTokens: o,
      cacheReadTokens: r,
      cacheWriteTokens: w,
    });
    if (usd === null) expect(done.cost.usd).toBeNull();
    else expect(done.cost).toMatchObject({ source: "reported", usd: expect.closeTo(usd, 6) });
  });

  it("cache counts never exceed input", () => {
    const { done } = run([
      ...BANNER,
      "hi",
      "Tokens: 100 sent, 5k cache write, 7k cache hit, 10 received.",
    ]);
    expect(done.usage.cacheReadTokens).toBeLessThanOrEqual(done.usage.inputTokens);
    expect(done.usage.cacheWriteTokens).toBeLessThanOrEqual(done.usage.inputTokens);
  });

  it.each([cost(".", "."), cost("1.2.3", "1.2.3")])("malformed cost %s never yields NaN", (bad) => {
    for (const lines of [[bad], ["Tokens: 10 sent, 5 received.", bad]]) {
      const { done } = run([...BANNER, "hi", ...lines]);
      expect(Number.isNaN(done.cost.usd)).toBe(false);
      expect(done.cost.usd).toBeNull();
    }
    const { done } = run([...BANNER, "hi", `Tokens: 10 sent, 5 received. ${bad}`]);
    expect(done.cost.usd).toBeNull();
  });

  it("reflections: usage summed once, cost is the last session total, result the last answer", () => {
    const t = (sent: string, out: number, m: string, s: string) =>
      `Tokens: ${sent} sent, ${out} received. ${cost(m, s)}`;
    // biome-ignore format: dense table
    const { done, events } = run([
      ...BANNER, "first", "", t("950", 100, "0.01", "0.01"), "Applied edit to a.ts",
      "second", "", t("1.5k", 200, "0.02", "0.03"), "third", "", t("12k", 300, "0.03", "0.06"),
    ]);
    expect(done).toMatchObject({ status: "completed", result: "third" });
    expect(done.usage).toMatchObject({ inputTokens: 14450, outputTokens: 600 });
    expect(done.cost.usd).toBeCloseTo(0.06, 6);
    expect(ofType(events, "message.completed")).toHaveLength(3);
  });

  it("the path aider prints before an edit is neither the result nor an unfinished call", () => {
    const lines = ["the answer", "", TOKENS, "", "src/new.ts", "Applied edit to src/new.ts"];
    expect(run([...BANNER, ...lines]).done).toMatchObject({
      status: "completed",
      result: "the answer",
    });
    // Without the edit line the path is indistinguishable from a one-word answer.
    expect(run([...BANNER, ...lines.slice(0, -1)]).done.status).toBe("failed");
    const reflected = ["the answer", "", TOKENS, "", "src/a.ts", "second answer", TOKENS];
    expect(run([...BANNER, ...reflected]).done.result).toBe("second answer");
  });

  it("edits become tool and file events with unique call ids, even for the same path", () => {
    const paths = ["src/a.ts", "src/a.ts", "src/my file ü.ts"];
    const { events } = run([...BANNER, "ok", TOKENS, ...paths.map((p) => `Applied edit to ${p}`)]);
    const started = ofType(events, "tool.started");
    expect(started.map((e) => [e.name, e.kind, e.input])).toEqual(
      paths.map((p) => ["edit", "file_change", { file_path: p }]),
    );
    expect(new Set(started.map((e) => e.callId)).size).toBe(3);
    expect(ofType(events, "tool.completed").every((e) => e.status === "ok")).toBe(true);
    expect(ofType(events, "file.changed").map((e) => [e.path, e.kind])).toEqual(
      paths.map((p) => [p, "update"]),
    );
  });
});

describe("aider failures are never reported as success", () => {
  const trace = ["Traceback (most recent call last):", '  File "x.py", line 1', "KeyError: 'x'"];
  it.each([
    ["authentication", AUTH, "auth_failed", false],
    ["rate limit, retries exhausted", [...RATE, RETRY, ...RATE], "rate_limited", true],
    ["only the friendly line", [AUTH[1] as string], "auth_failed", false],
    ["server down", DOWN, "api_error", true],
    ["unknown model", ["litellm.NotFoundError: no such model"], "api_error", false],
    [
      "a token limit",
      [TOKENS, "", "Model a/b has hit a token limit!", "Token counts below are approximate."],
      "api_error",
      false,
    ],
    ["unexplained traceback", trace, "harness_error", false],
    ["no output at all", [], "harness_error", false],
  ])("exit 0 after %s", (_n, lines, code, retryable) => {
    const { done, events } = run([...BANNER, "partial answer", ...lines]);
    expect(done.status).toBe("failed");
    expect(done.error).toMatchObject({ code, retryable });
    expect(
      ofType(events, "message.completed")
        .map((e) => e.text)
        .join(),
    ).not.toContain("litellm");
  });

  it("an error glued to a partial answer line (no newline) is still a rate-limit failure", () => {
    const { done } = run([...BANNER, `half an answer ${RATE[0]}`]);
    expect(done).toMatchObject({ status: "failed", error: { code: "rate_limited" } });
  });

  it("keeps every line of a multi-line API error out of the messages", () => {
    const { events } = run([
      ...BANNER,
      AUTH[0] as string,
      '{"type": "invalid key"}',
      "more detail",
    ]);
    expect(ofType(events, "message.completed")).toEqual([]);
  });

  it("a retried answer drops the partial one; a litellm name in an answer is just text", () => {
    const answer = "Catch litellm.APIError here";
    const { done } = run([...BANNER, `Part ${DOWN[0]}`, DOWN[1] as string, RETRY, answer, TOKENS]);
    expect(done).toMatchObject({ status: "completed", result: answer });
  });

  it("a retry that succeeds clears the error and keeps error lines out of the answer", () => {
    const { done } = run([...BANNER, ...RATE, RETRY, "the answer", "", TOKENS]);
    expect(done).toMatchObject({ status: "completed", result: "the answer" });
  });

  it.each([
    ["a later reflection fails after an earlier success", ["first", "", TOKENS, "second", ...AUTH]],
    ["the reflection limit is hit", ["x", "", TOKENS, "Only 3 reflections allowed, stopping."]],
  ])("%s", (_n, lines) => {
    expect(run([...BANNER, ...lines]).done.status).toBe("failed");
  });

  it.each([
    ["exit 1 after a usage line", { code: 1, signal: null }],
    ["a signal", { code: null, signal: "SIGKILL" }],
  ])("%s is a crash", (_n, exit) => {
    const { done } = run([...BANNER, "x", "", TOKENS], exit);
    expect(done).toMatchObject({ status: "failed", error: { code: "harness_crashed" } });
  });

  it("never throws, and keeps the event invariants, on arbitrary text", () => {
    // biome-ignore format: dense table
    const known = [
      ...BANNER, TOKENS, ...AUTH, ...RATE, RETRY, "Applied edit to ", "Applied edit to x", "Tokens: 1 sent",
      "Tokens: NaNk sent, -1 received. Cost: $x message", "Only 3 reflections allowed, stopping.", "\u0000", "\r",
    ];
    fc.assert(
      fc.property(
        fc.array(fc.oneof(fc.string(), fc.constantFrom(...known), fc.string({ unit: "binary" }))),
        fc.constantFrom<ProcessExit>(
          OK,
          { code: 2, signal: null },
          { code: null, signal: "SIGTERM" },
        ),
        (lines, exit) => {
          const { done } = run(lines, exit);
          for (const v of Object.values(done.usage)) expect(Number.isFinite(v)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });
});

const enc = new TextEncoder();
const none = (async function* () {})();
const timing = { signalGraceMs: 10, exitGraceMs: 50 };
function fakeRunner(
  output: string,
  exit: ProcessExit,
  size?: number,
  calls: SpawnSpec[] = [],
): ProcessRunner {
  return {
    async spawn(s) {
      calls.push(s);
      const bytes = enc.encode(output);
      const n = size ?? bytes.length;
      const stdout = (async function* () {
        for (let i = 0; i < bytes.length; i += n) yield bytes.slice(i, i + n);
      })();
      return {
        ok: true,
        process: { stdout, stderr: none, exit: Promise.resolve(exit), kill() {} },
      };
    },
  };
}
async function turn(runner: ProcessRunner, prompt = "go", extra = {}) {
  const driver = createExecDriver({ protocol: aiderProtocol(), runner, timing, ...extra });
  const started = await driver.start(spec());
  if (!started.ok) throw new Error(started.error.message);
  return runOneTurn(started.value, prompt);
}

describe("aider through the exec driver", () => {
  it("resumes under the bundle's session id, not the one derived from the spec", async () => {
    const driver = createExecDriver({
      protocol: aiderProtocol(),
      runner: fakeRunner(`${BANNER.join("\n")}\nhi\n${TOKENS}\n`, OK),
      timing,
    });
    const resumed = await driver.resume(
      {
        version: 1,
        harness: "aider",
        driver: "aider-exec",
        runId: "r",
        stageId: "s",
        sessionId: "factory-old-1",
        turns: 1,
        cwd: "/work",
        stateFiles: [],
        usage: ZERO_USAGE,
        cost: UNKNOWN_COST,
      },
      spec(),
    );
    if (!resumed.ok) throw new Error(resumed.error.message);
    const { events, result } = await runOneTurn(resumed.value, "go on");
    expect(result.status).toBe("completed");
    expect(ofType(events, "session.started")).toMatchObject([{ sessionId: "factory-old-1" }]);
  });

  const out = [
    ...BANNER,
    "Grüße 🎉",
    "",
    "second para",
    "",
    TOKENS,
    "Applied edit to src/ü.ts",
    "",
  ].join("\n");

  it("gives identical events however stdout is chunked", async () => {
    const whole = await turn(fakeRunner(out, OK));
    expect(whole.result.status).toBe("completed");
    expect(whole.result.result).toBe("Grüße 🎉\n\nsecond para");
    expect(checkEventInvariants(whole.events)).toEqual([]);
    for (const size of [1, 2, 3, 7]) {
      expect((await turn(fakeRunner(out, OK, size))).events).toEqual(whole.events);
    }
  });

  it("spawns aider with the prompt and reports a nonzero exit as a failed turn", async () => {
    const calls: SpawnSpec[] = [];
    const runner = fakeRunner(
      `${BANNER.join("\n")}\nhi\n${TOKENS}\n`,
      { code: 1, signal: null },
      undefined,
      calls,
    );
    const { result } = await turn(runner, "!danger");
    expect(sent(calls[0] as SpawnSpec)).toBe("Task: !danger");
    expect(result).toMatchObject({ status: "failed", error: { code: "harness_crashed" } });
  });

  it("redacts a credential echoed in the answer", async () => {
    const guard = createSecretGuard();
    guard.addCredential("test-token-abcdef123456");
    const text = `${BANNER.join("\n")}\nkey is test-token-abcdef123456\n${TOKENS}\n`;
    const { events, result } = await turn(fakeRunner(text, OK, 5), "go", { secretGuard: guard });
    expect(JSON.stringify([events, result])).not.toContain("test-token-abcdef123456");
  });

  it("survives an over-size line and still finishes the turn", async () => {
    const big = "x".repeat(16 * 1024 * 1024 + 10);
    const { events, result } = await turn(
      fakeRunner(`${BANNER.join("\n")}\n${big}\nok\n${TOKENS}\n`, OK),
    );
    expect(result.status).toBe("completed");
    expect(ofType(events, "error").some((e) => e.error.code === "malformed_output")).toBe(true);
  });

  it("an interrupt mid-answer ends the turn as interrupted, keeps the partial text, no error", async () => {
    let release = () => {};
    const killed = new Promise<void>((r) => {
      release = r;
    });
    const runner: ProcessRunner = {
      async spawn() {
        const stdout = (async function* () {
          yield enc.encode(`${BANNER.join("\n")}\npartial text\n`);
          await killed;
        })();
        const exit = killed.then((): ProcessExit => ({ code: null, signal: "SIGINT" }));
        return { ok: true, process: { stdout, stderr: none, exit, kill: () => release() } };
      },
    };
    const driver = createExecDriver({ protocol: aiderProtocol(), runner, timing });
    const started = await driver.start(spec());
    if (!started.ok) throw new Error(started.error.message);
    const running = started.value.sendTurn({ prompt: "go" });
    if (!running.ok) throw new Error(running.error.message);
    const events = collect(running.value.events);
    await new Promise((r) => setTimeout(r, 30));
    await started.value.interrupt();
    const all = await events;
    expect(checkEventInvariants(all)).toEqual([]);
    expect((await running.value.result).status).toBe("interrupted");
    expect(ofType(all, "message.delta").map((e) => e.text)).toEqual(["partial text"]);
    expect(ofType(all, "error")).toEqual([]);
  });
});
