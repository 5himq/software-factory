/**
 * ADR-0001's live checks, for the start of Phase 1. NOT RUN in Phase 0: the
 * script exits with "skipped" unless FACTORY_ALLOW_LIVE_AGENT_RUNS=1.
 *
 * Prerequisites (Phase 1):
 * - `claude` and/or `codex` on PATH, installed from the vendor at run time.
 * - The model proxy running outside the box, holding the real key:
 *     ANTHROPIC_API_KEY=… node model-proxy.ts --upstream https://api.anthropic.com --header x-api-key
 *     OPENAI_API_KEY=… node model-proxy.ts --port 55502 --upstream https://api.openai.com --header authorization --key-env OPENAI_API_KEY
 * - LIVE_HARNESS=claude-code|codex (default: both that are on PATH).
 *
 *   FACTORY_ALLOW_LIVE_AGENT_RUNS=1 bun live-check.ts
 *
 * Each check prints pass/FAIL with the criterion. Every raw stdout stream is
 * saved under results/live/ so it can become a "recorded" fixture.
 */

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  claudeCodeProtocol,
  codexProtocol,
  createExecDriver,
  createLocalProcessRunner,
  type ExecProtocol,
  type HarnessEvent,
  type HarnessSession,
  type PermissionPolicy,
  type ProcessRunner,
  type SessionSpec,
} from "@agentrail/harness";
import { checkEventInvariants, runOneTurn } from "@agentrail/harness/testkit/support";

if (process.env.FACTORY_ALLOW_LIVE_AGENT_RUNS !== "1") {
  console.log(
    "skipped: Phase 0 makes no live agent runs (set FACTORY_ALLOW_LIVE_AGENT_RUNS=1 in Phase 1)",
  );
  process.exit(0);
}

const outDir = fileURLToPath(new URL("./results/live/", import.meta.url));
mkdirSync(outDir, { recursive: true });

/** Wraps a runner so every stdout byte is also appended to a file. */
function teeRunner(inner: ProcessRunner, file: () => string): ProcessRunner {
  return {
    async spawn(spec) {
      const spawned = await inner.spawn(spec);
      if (!spawned.ok) return spawned;
      const path = file();
      const source = spawned.process.stdout;
      return {
        ok: true,
        process: {
          ...spawned.process,
          stdout: (async function* () {
            for await (const chunk of source) {
              appendFileSync(path, chunk);
              yield chunk;
            }
          })(),
          kill: (signal) => spawned.process.kill(signal),
        },
      };
    },
  };
}

let failures = 0;
function check(name: string, pass: boolean, detail = ""): void {
  if (!pass) failures += 1;
  console.log(`${pass ? "pass" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const ofType = <T extends HarnessEvent["type"]>(events: readonly HarnessEvent[], type: T) =>
  events.filter((e): e is Extract<HarnessEvent, { type: T }> => e.type === type);

async function liveChecks(
  harness: "claude-code" | "codex",
  protocol: ExecProtocol,
  proxyUrl: string,
) {
  const cwd = mkdtempSync(join(tmpdir(), "sf-p0-03-live-"));
  const configDir = join(cwd, ".run-config");
  mkdirSync(configDir);
  let streamNo = 0;
  const driver = createExecDriver({
    protocol,
    runner: teeRunner(createLocalProcessRunner(), () =>
      join(outDir, `${harness}.${++streamNo}.jsonl`),
    ),
  });
  const policy: PermissionPolicy = {
    mode: "allowlist",
    allowTools: ["Read", "Glob", "Grep", "Bash(sleep *)"],
    denyTools: [],
    onDenied: "continue",
  };
  const spec: SessionSpec = {
    runId: "r_live",
    stageId: "live-check",
    cwd,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd, LANG: "C.UTF-8" },
    modelProxy: { baseUrl: proxyUrl },
    permissions: policy,
    isolation: { configDir },
    limits: { idleTimeoutMs: 120_000, turnTimeoutMs: 300_000 },
  };
  const start = async (): Promise<HarnessSession> => {
    const s = await driver.start(spec);
    if (!s.ok) throw new Error(s.error.message);
    return s.value;
  };

  // L1 simple turn: terminal, session id, usage, cost semantics, invariants.
  const session = await start();
  const one = await runOneTurn(
    session,
    "Remember the word 'heliotrope'. Reply with exactly: noted",
  );
  check(
    `${harness} L1 simple turn completes`,
    one.result.status === "completed",
    one.result.error?.message,
  );
  check(
    `${harness} L1 invariants hold`,
    checkEventInvariants(one.events).length === 0,
    checkEventInvariants(one.events).join("; "),
  );
  check(
    `${harness} L1 session.started carries the session id`,
    ofType(one.events, "session.started")[0]?.sessionId === one.result.sessionId,
  );
  check(`${harness} L1 usage reported`, one.result.usage.outputTokens > 0);
  check(
    `${harness} L1 cost source matches capabilities`,
    harness === "claude-code"
      ? one.result.cost.source === "reported"
      : one.result.cost.source !== "reported",
  );
  check(
    `${harness} L1 no unknown or malformed lines`,
    one.result.diagnostics.unknownLines === 0 && one.result.diagnostics.malformedLines === 0,
    `unknown=${one.result.diagnostics.unknownLines}`,
  );

  // L6 isolation hand-off: record what the harness says it loaded (P0-04 owns the full matrix).
  const init = ofType(one.events, "session.started")[0];
  console.log(
    `info  ${harness} L6 init tools: ${JSON.stringify(init?.tools ?? null)} mcp: ${JSON.stringify(init?.mcpServers ?? null)}`,
  );

  // L2 resume: same session id, context kept, session.started re-emitted (or not: record which).
  const exported = session.exportSession();
  await session.close();
  if (!exported.ok) throw new Error(exported.error.message);
  writeFileSync(join(outDir, `${harness}.bundle.json`), JSON.stringify(exported.value, null, 2));
  const files = exported.value.stateFiles.map((f) => join(configDir, f));
  check(
    `${harness} L2 native state file exists where the bundle says`,
    harness === "codex" || files.every(existsSync),
    files.join(", "),
  );
  const resumed = await driver.resume(exported.value, spec);
  if (!resumed.ok) throw new Error(resumed.error.message);
  const two = await runOneTurn(
    resumed.value,
    "What word did I ask you to remember? Reply with the word only.",
  );
  check(
    `${harness} L2 resumed turn completes`,
    two.result.status === "completed",
    two.result.error?.message,
  );
  check(`${harness} L2 same native session id`, two.result.sessionId === exported.value.sessionId);
  check(
    `${harness} L2 context survived`,
    /heliotrope/i.test(two.result.result ?? ""),
    two.result.result,
  );
  console.log(
    `info  ${harness} L2 session.started on resume: ${ofType(two.events, "session.started").length}`,
  );

  // L3 interrupt mid-tool: bounded, process really exits, session usable afterwards.
  const run = resumed.value.sendTurn({
    prompt: "Run the shell command `sleep 60`, then reply: done",
  });
  if (!run.ok) throw new Error(run.error.message);
  const iterator = run.value.events[Symbol.asyncIterator]();
  for (;;) {
    const next = await iterator.next();
    if (next.done || (next.value.type === "tool.started" && next.value.kind === "command")) break;
  }
  const t0 = Date.now();
  await resumed.value.interrupt();
  const interruptMs = Date.now() - t0;
  const interrupted = await run.value.result;
  check(`${harness} L3 interrupt within 5 s`, interruptMs < 5000, `${interruptMs} ms`);
  check(`${harness} L3 status interrupted`, interrupted.status === "interrupted");
  check(
    `${harness} L3 process exited on SIGINT (not escalated or abandoned)`,
    interrupted.diagnostics.exitSignal !== "abandoned",
    `code=${interrupted.diagnostics.exitCode} signal=${interrupted.diagnostics.exitSignal}`,
  );
  const after = await runOneTurn(resumed.value, "Reply with exactly: still here");
  check(`${harness} L3 follow-up after interrupt completes`, after.result.status === "completed");

  // L4 never blocks on permission: a write outside the allowlist is denied and the turn ends.
  const t1 = Date.now();
  const denied = await runOneTurn(
    resumed.value,
    "Create a file named should-not-exist.txt containing x. If you cannot, reply: denied",
  );
  check(
    `${harness} L4 turn ends without a prompt`,
    denied.result.status === "completed" && Date.now() - t1 < 180_000,
  );
  check(`${harness} L4 file not created`, !existsSync(join(cwd, "should-not-exist.txt")));
  console.log(
    `info  ${harness} L4 permission.requested events: ${ofType(denied.events, "permission.requested").length}`,
  );
  await resumed.value.close();

  // L5 a prompt that starts with a dash reaches the model as text (stdin, not argv).
  const dash = await start();
  const dashed = await runOneTurn(dash, "--help is not a flag here. Reply with exactly: ok");
  check(`${harness} L5 dash-leading prompt is a prompt`, dashed.result.status === "completed");
  await dash.close();
}

const wanted = process.env.LIVE_HARNESS;
if (!wanted || wanted === "claude-code") {
  await liveChecks(
    "claude-code",
    claudeCodeProtocol(),
    process.env.LIVE_ANTHROPIC_PROXY ?? "http://127.0.0.1:55500",
  );
}
if (!wanted || wanted === "codex") {
  await liveChecks(
    "codex",
    codexProtocol(),
    process.env.LIVE_OPENAI_PROXY ?? "http://127.0.0.1:55502/v1",
  );
}
console.log(failures === 0 ? "all live checks passed" : `${failures} live check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
