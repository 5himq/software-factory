/** Shared pieces for the executor tests: a forge repository, providers, blobs, a fake harness. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  claudeCodeProtocol,
  codexProtocol,
  createExecDriver,
  opencodeProtocol,
  piProtocol,
  sandboxProcessRunner,
} from "@agentrail/harness";
import { FAKE_HARNESS_PATH, FIXTURES_DIR } from "@agentrail/harness/testkit/support";
import type { Sandbox, SandboxProvider } from "@agentrail/sandbox";
import type { AgentStageHooks, AgentStageRequest, BlobStore } from "@agentrail/workflow";
import type { HarnessFactory } from "../src/index.ts";

const exec = promisify(execFile);
export const GIT_ENV = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, env: GIT_ENV });
  return stdout.trim();
}

/** A bare repository with two commits on `main`, standing in for the forge. */
export async function forgeRepository(): Promise<{
  dir: string;
  bare: string;
  baseSha: string;
  refSha(ref: string): Promise<string | undefined>;
  dispose(): Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "sf-p1-19-forge-"));
  const work = join(dir, "work");
  await mkdir(join(work, "src"), { recursive: true });
  await git(dir, ["init", "-q", "-b", "main", "--template=", work]);
  const commit = async (files: Record<string, string>, message: string) => {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(work, path)), { recursive: true });
      await writeFile(join(work, path), content);
    }
    await git(work, ["add", "-A"]);
    await git(work, [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-q",
      "-m",
      message,
    ]);
  };
  await commit(
    { "README.md": "# demo\n", "src/math.js": "export const add = (a, b) => a - b;\n" },
    "first",
  );
  await commit(
    { "package.json": '{ "name": "demo", "scripts": { "test": "node --test" } }\n' },
    "second",
  );
  const baseSha = await git(work, ["rev-parse", "HEAD"]);
  const bare = join(dir, "forge.git");
  await git(dir, ["clone", "-q", "--bare", work, bare]);
  return {
    dir,
    bare,
    baseSha,
    async refSha(ref) {
      try {
        return await git(bare, ["rev-parse", "--verify", "-q", ref]);
      } catch {
        return undefined;
      }
    },
    dispose: () => rm(dir, { recursive: true, force: true }),
  };
}

/** An in-memory BlobStore that hashes like the real one. */
export function memoryBlobs(): BlobStore & {
  readonly stored: Map<string, { content: Uint8Array; mediaType: string }>;
} {
  const stored = new Map<string, { content: Uint8Array; mediaType: string }>();
  return {
    stored,
    async put(content, mediaType) {
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
      const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      if (!stored.has(hash)) stored.set(hash, { content: bytes, mediaType });
      return hash;
    },
    async get(hash) {
      return stored.get(hash) ?? null;
    },
  };
}

export function text(blobs: ReturnType<typeof memoryBlobs>, hash: string): string {
  const found = blobs.stored.get(hash);
  if (!found) throw new Error(`no blob ${hash}`);
  return new TextDecoder().decode(found.content);
}

export type TrackedBox = {
  sandbox: Sandbox;
  root: string;
  destroyed: boolean;
  /** Whether the workspace held any of these strings when it was destroyed. */
  found: string[];
};

/**
 * Wraps a provider to record each sandbox, when it was destroyed, and whether
 * any watched string (a credential) was anywhere in its workspace at the end.
 */
export function trackingProvider(
  inner: SandboxProvider,
  watch: () => readonly string[] = () => [],
): SandboxProvider & { readonly boxes: TrackedBox[]; failNextCreate: Error | undefined } {
  const boxes: TrackedBox[] = [];
  const tracked = {
    id: inner.id,
    boxes,
    failNextCreate: undefined as Error | undefined,
    capabilities: () => inner.capabilities(),
    list: (labels?: Readonly<Record<string, string>>) => inner.list(labels),
    async create(spec: Parameters<SandboxProvider["create"]>[0]) {
      if (tracked.failNextCreate) {
        const error = tracked.failNextCreate;
        tracked.failNextCreate = undefined;
        throw error;
      }
      const sandbox = await inner.create(spec);
      const pwd = await sandbox.exec(["sh", "-c", "pwd -P"], {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
        envMode: "replace",
      });
      let root = "";
      for await (const chunk of pwd.stdout) root += new TextDecoder().decode(chunk);
      for await (const _ of pwd.stderr);
      await pwd.exit;
      const entry: TrackedBox = { sandbox, root: root.trim(), destroyed: false, found: [] };
      boxes.push(entry);
      const destroy = sandbox.destroy.bind(sandbox);
      const wrapped: Sandbox = Object.create(sandbox);
      wrapped.destroy = async () => {
        if (!entry.destroyed) {
          for (const secret of watch()) {
            const grep = await sandbox.exec(["grep", "-rqF", "--", secret, "."], {
              env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
              envMode: "replace",
            });
            for await (const _ of grep.stdout);
            for await (const _ of grep.stderr);
            const exit = await grep.exit;
            if (exit.reason === "exit" && exit.code === 0) entry.found.push(secret);
          }
        }
        entry.destroyed = true;
        return destroy();
      };
      entry.sandbox = wrapped;
      return wrapped;
    },
  };
  return tracked;
}

export type FakeTurn = {
  /** A marker the turn's prompt contains, such as `# Work item`. */
  prompt: string;
  /** A fixture file under packages/harness/fixtures, such as `claude/simple.jsonl`. */
  stdout: string;
  /** The agent's side effects, run in the checkout before replaying. */
  run?: string;
};

const protocols = {
  "claude-code": claudeCodeProtocol,
  codex: codexProtocol,
  opencode: opencodeProtocol,
  pi: piProtocol,
};

/**
 * The fake harness (packages/harness testkit) as the attempt's harness: it
 * replays fixture stdout, picking turns by prompt marker,
 * and runs each turn's script as the agent's side effects. It records the
 * argv, prompt and chosen env of every turn to `record`.
 */
export async function fakeHarness(options: {
  dir: string;
  harness?: keyof typeof protocols;
  sessionId: string;
  turns: FakeTurn[];
  knobs?: Record<string, string>;
  recordEnv?: string[];
}): Promise<{ factory: HarnessFactory; record: string; recorded(): Promise<RecordedTurn[]> }> {
  const harness = options.harness ?? "claude-code";
  const manifest = join(options.dir, `manifest-${Math.random().toString(16).slice(2)}.json`);
  const record = `${manifest}.record.jsonl`;
  await writeFile(
    manifest,
    JSON.stringify({
      version: 1,
      scenarios: [
        {
          name: "stage/test",
          harness,
          sessionId: options.sessionId,
          turns: options.turns.map((t) => ({ ...t, stdout: join(FIXTURES_DIR, t.stdout) })),
        },
      ],
    }),
  );
  const factory: HarnessFactory = async ({ sandbox, root }) => ({
    ok: true,
    value: createExecDriver({
      protocol: protocols[harness](),
      runner: sandboxProcessRunner(sandbox, { root }),
      command: { path: process.execPath, prefixArgs: [FAKE_HARNESS_PATH] },
      extraEnv: {
        FAKE_HARNESS_SCENARIO: "stage/test",
        FAKE_HARNESS_MANIFEST: manifest,
        FAKE_HARNESS_PROMPT_MATCH: "contains",
        FAKE_HARNESS_RECORD: record,
        FAKE_HARNESS_RECORD_ENV: (options.recordEnv ?? RECORD_ENV).join(","),
        ...options.knobs,
      },
      timing: { signalGraceMs: 200, exitGraceMs: 1000 },
    }),
  });
  return {
    factory,
    record,
    async recorded() {
      try {
        return (await readFile(record, "utf8"))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as RecordedTurn);
      } catch {
        return [];
      }
    },
  };
}

export type RecordedTurn = {
  args: string[];
  prompt: string;
  env: Record<string, string | undefined>;
};

export const RECORD_ENV = [
  "HOME",
  "TMPDIR",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GIT_CONFIG_GLOBAL",
  "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
];

export const CLAUDE_SIMPLE = "77171d01-fb4f-4dff-a961-d9dd334be93d";
export const CLAUDE_DOCS = "5f0c2b9e-3d1a-4c8e-9f61-0a7b2c4d6e81";
export const CODEX_SESSION = "0199a213-81c0-7800-8aa1-bbab2a035a53";

export function hooks(overrides: Partial<AgentStageHooks> = {}): AgentStageHooks & {
  readonly beats: number[];
  readonly events: import("@agentrail/harness").HarnessEvent[];
} {
  const beats: number[] = [];
  const events: import("@agentrail/harness").HarnessEvent[] = [];
  return {
    signal: new AbortController().signal,
    heartbeat: async () => {
      beats.push(Date.now());
      return true;
    },
    heartbeatMs: 50,
    onEvent: (event) => events.push(event),
    ...overrides,
    beats,
    events,
  };
}

export function baseRequest(input: {
  runId?: string;
  stage?: string;
  baseSha: string;
  agent: AgentStageRequest["agent"];
  outputs: AgentStageRequest["outputs"];
  permissions?: AgentStageRequest["permissions"];
  pushRef?: string;
}): AgentStageRequest {
  const runId = input.runId ?? "r_test1";
  const stage = input.stage ?? "triage";
  return {
    runId,
    stage: { id: stage, attempt: 1 },
    agent: input.agent,
    harness: "claude-code",
    model: "anthropic/claude-sonnet-5-5",
    permissions: input.permissions ?? input.agent.meta.permissions ?? "read_only",
    runner: { name: "default", spec: {} },
    pool: { name: "local", spec: { providers: [{ type: "local", isolation: "direct" }] } },
    workItem: {
      id: "wi_1",
      title: "add() subtracts instead of adding",
      body: "Calling add(2, 3) returns -1. It should return 5.",
      source: {
        type: "github.issue",
        externalId: "acme/demo#7",
        url: "https://github.com/acme/demo/issues/7",
      },
      requester: { kind: "user", id: "alice", displayName: "Alice" },
      domain: "software",
      repo: "acme/demo",
      createdAt: "2026-11-25T00:00:00Z",
    },
    repo: {
      slug: "acme/demo",
      cloneUrl: "https://github.com/acme/demo.git",
      baseRef: "main",
      baseSha: input.baseSha,
    },
    ...(input.pushRef ? { pushRef: input.pushRef } : {}),
    inputs: [],
    outputs: input.outputs,
    limits: {},
  };
}

export const FAKE_TOKEN = "test-token-ghs-0000000000000000";

/**
 * P2-R1b finding 6's boundary case: 14 tasks that are 262,000 bytes as an agent writes them on
 * one line (`JSON.stringify({ tasks })`), within the 262,144 bytes read of a task list, and
 * 262,485 bytes indented with two spaces, past it.
 */
export function boundaryTasks(): { id: string; title: string; body: string }[] {
  return Array.from({ length: 14 }, (_, i) => ({
    id: `task_${i + 1}`,
    title: `Task ${i + 1}`,
    body: "x".repeat(i === 13 ? 18_680 : 18_669),
  }));
}

/**
 * A list whose file is within the limit and whose stored JSON isn't, even on one line: each
 * task's `params` holds a number written `1e20` (four bytes), which JSON stores in twenty-one.
 * `written` is the file, 262,080 bytes; the list is 262,319 bytes as stored.
 */
export function expandingTasks() {
  const tasks = boundaryTasks().map((t, i) => ({
    ...t,
    body: i === 13 ? t.body.slice(200) : t.body,
    params: { n: 1e20 },
  }));
  const written = `{"tasks":[${tasks
    .map((t) => `{"id":"${t.id}","title":"${t.title}","body":"${t.body}","params":{"n":1e20}}`)
    .join(",")}]}`;
  return { tasks, written };
}
