import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadAgent } from "@agentrail/agent-stage";
import { compileFactory, readFactoryDir } from "@agentrail/workflow";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseArgs } from "../src/args.ts";
import { runAsync } from "../src/main.ts";
import { parseSymphony } from "../src/symphony.ts";
import { BUN_REPO, EMPTY_REPO, type Files, type TempRepo, tempRepo } from "./repos.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`./symphony/${name}.md`, import.meta.url), "utf8");

const repos: TempRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) repo.dispose();
});
const repoWith = (workflow: string, files: Files = BUN_REPO) => {
  const repo = tempRepo({ ...files, "WORKFLOW.md": workflow });
  repos.push(repo);
  return repo;
};
const imported = (repo: TempRepo, ...flags: string[]) =>
  runAsync(["import-symphony", "WORKFLOW.md", ...flags], {
    cwd: repo.dir,
    remoteUrl: () => undefined,
  });
const read = (repo: TempRepo, path: string) =>
  readFileSync(join(repo.dir, ".factory", path), "utf8");
const parsed = (text: string) => {
  const result = parseSymphony(text);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const fieldsOf = (text: string) => parsed(text).warnings.map((w) => w.field);

describe("factory import-symphony", () => {
  for (const name of ["github", "linear"])
    for (const [stack, files] of [
      ["a Bun repository", BUN_REPO],
      ["an empty repository", EMPTY_REPO],
    ] as const)
      it(`writes a configuration that validates and compiles: ${name}.md in ${stack}`, async () => {
        const repo = repoWith(fixture(name), files);
        const out = await imported(repo);
        expect(out.stderr).toBe("");
        expect(out.stdout).toContain("0 errors, 0 warnings");
        expect(out.code).toBe(0);

        const check = await runAsync(["validate"], { cwd: repo.dir });
        expect(check.code).toBe(0);
        const dir = join(repo.dir, ".factory");
        const docs = readFactoryDir(dir);
        if (!docs.ok) throw new Error(JSON.stringify(docs.error));
        const compiled = await compileFactory(docs.value, {
          loadAgent: (agent) => loadAgent(dir, agent),
        });
        expect(compiled.ok).toBe(true);
      });

  it("maps the tracker, the limits and the prompt", async () => {
    const repo = repoWith(fixture("github"));
    await imported(repo);
    const { spec } = parse(read(repo, "factory.yaml"));
    expect(spec.intake.sources[0]).toMatchObject({
      type: "github.issue_labeled",
      filter: { repos: ["acme/web"], label: "agent-ready" },
      workflow: "dev.issue-to-pr",
    });
    expect(spec.pools.local.max_concurrent_runs).toBe(4);
    expect(spec.budgets.max_concurrent_runs).toBe(4);
    expect(spec.defaults.harness).toBe("codex");

    const agent = await loadAgent(join(repo.dir, ".factory"), "implement");
    if (!agent.ok) throw new Error(agent.error.message);
    expect(agent.value.meta.max_turns).toBe(12);
    expect(agent.value.meta.model).toBeUndefined();
    expect(agent.value.instructions).toContain(
      "Title: [work item title]\nDetails: [work item description]",
    );
    expect(agent.value.instructions).toContain("Don't push, merge or open a pull request");
  });

  it("warns about every setting it doesn't import, and prints none of their values", async () => {
    const repo = repoWith(fixture("linear"));
    const out = await imported(repo);
    for (const field of [
      "tracker.kind",
      "tracker.provider.project_slug",
      "tracker.provider.api_key",
      "tracker.active_states",
      "tracker.terminal_states",
      "polling.interval_ms",
      "workspace.root",
      "hooks.after_create",
      "hooks.timeout_ms",
      "agent.max_turns",
      "agent.max_concurrent_agents_by_state",
      "codex.command",
      "codex.approval_policy",
      "codex.stall_timeout_ms",
      "server.port",
      "made_up.option",
      "tracker.required_labels",
    ])
      expect(out.stdout).toContain(`  ${field}: `);
    expect(out.stdout).not.toContain("test-token");
    expect(out.stdout).not.toContain("example.invalid");
    for (const path of ["factory.yaml", "agents/implement.md", "runners/default.yaml"])
      expect(read(repo, path)).not.toContain("test-token");

    const agent = await loadAgent(join(repo.dir, ".factory"), "implement");
    if (!agent.ok) throw new Error(agent.error.message);
    expect(agent.value.meta).toMatchObject({ model: "openai/gpt-5.5", max_turns: 200 });
    // Liquid that can't be converted stays in the prompt, and each line is named.
    expect(agent.value.instructions).toContain("{% if attempt %}");
    const lines = fixture("linear").split("\n");
    const named = [...out.stdout.matchAll(/prompt \(line (\d+)\)/g)].map(
      (m) => lines[Number(m[1]) - 1],
    );
    expect(named).toEqual([
      "{% if attempt %}",
      "This is attempt {{ attempt }}.",
      "{% endif %}",
      "State: {{ issue.state }}",
    ]);
  });

  it("writes nothing on a dry run", async () => {
    const repo = repoWith(fixture("github"));
    const out = await imported(repo, "--dry-run");
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("created   .factory/agents/implement.md");
    expect(existsSync(join(repo.dir, ".factory"))).toBe(false);
  });

  it("writes into --out", async () => {
    const repo = repoWith(fixture("github"));
    repo.write({ "target/package.json": "{}\n" });
    expect((await imported(repo, "--out", "target")).code).toBe(0);
    expect(existsSync(join(repo.dir, "target/.factory/factory.yaml"))).toBe(true);
    expect(existsSync(join(repo.dir, ".factory"))).toBe(false);
  });

  it("leaves everything alone when a file differs, unless --force", async () => {
    const repo = repoWith(fixture("github"));
    repo.write({ ".factory/factory.yaml": "mine\n" });
    const refused = await imported(repo);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain(".factory/factory.yaml already exists");
    expect(read(repo, "factory.yaml")).toBe("mine\n");
    expect(existsSync(join(repo.dir, ".factory/agents"))).toBe(false);

    expect((await imported(repo, "--force")).code).toBe(0);
    expect((await imported(repo)).stdout).toContain("unchanged .factory/factory.yaml");
  });

  it("writes nothing when a schema copy differs, or when a path can't be read", async () => {
    const stale = repoWith(fixture("github"));
    stale.write({ ".factory/.schemas/factory.schema.json": "{}\n" });
    const refused = await imported(stale);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain(".factory/.schemas/factory.schema.json already exists");
    expect(existsSync(join(stale.dir, ".factory/factory.yaml"))).toBe(false);

    const blocked = repoWith(fixture("github"));
    blocked.write({ ".factory/factory.yaml/inside": "x\n" });
    const failed = await imported(blocked);
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain("EISDIR");
    expect(existsSync(join(blocked.dir, ".factory/agents"))).toBe(false);
  });

  it("exits 2 for a missing or malformed file", async () => {
    const missing = repoWith("x");
    missing.remove("WORKFLOW.md");
    expect(await imported(missing)).toMatchObject({ code: 2, stdout: "" });
    const broken = await imported(repoWith("---\ntracker: [\n---\nHi\n"));
    expect(broken.code).toBe(2);
    expect(broken.stderr).toContain("not valid YAML (line ");
  });
});

describe("parseSymphony", () => {
  it("takes a file without front matter as the prompt", () => {
    const value = parsed("Fix it.\n");
    expect(value.prompt).toBe("Fix it.");
    expect(fieldsOf("Fix it.\n")).toEqual(["tracker.required_labels", "prompt"]);
  });

  it("reads CRLF line endings and a byte order mark", () => {
    const value = parsed("\uFEFF---\r\nagent:\r\n  max_turns: 3\r\n---\r\nGo.\r\n");
    expect(value).toMatchObject({ maxTurns: 3, prompt: "Go." });
  });

  it("rejects front matter that is unclosed or not a mapping", () => {
    expect(parseSymphony("---\nagent: {}\n")).toMatchObject({ ok: false });
    expect(parseSymphony("---\n- a\n---\nGo.\n")).toMatchObject({ ok: false });
  });

  it("finds the model in a Codex command", () => {
    const model = (command: string) =>
      parsed(`---\n${JSON.stringify({ codex: { command } })}\n---\nGo.\n`).model;
    expect(model("codex app-server")).toBeUndefined();
    expect(model("codex -m gpt-5.5 app-server")).toBe("openai/gpt-5.5");
    expect(model("codex --model=gpt-5.5 app-server")).toBe("openai/gpt-5.5");
    expect(model("codex --config 'model=\"gpt-5.5\"' app-server")).toBe("openai/gpt-5.5");
    expect(model("codex --config model_reasoning_effort=high app-server")).toBeUndefined();
    expect(model("codex -c model=gpt-5.5 app-server")).toBe("openai/gpt-5.5");
    // Only a real argument counts, not text inside another one.
    expect(
      model("codex --config 'developer_instructions=\"model=not-a-model\"' app-server"),
    ).toBeUndefined();
    expect(model("codex --config 'notes=\"use --model x\"' app-server")).toBeUndefined();
  });

  it("keeps the default turn limit when the file sets none", async () => {
    const repo = repoWith("Go.\n");
    expect((await imported(repo)).code).toBe(0);
    const agent = await loadAgent(join(repo.dir, ".factory"), "implement");
    if (!agent.ok) throw new Error(agent.error.message);
    expect(agent.value.meta.max_turns).toBe(150);
  });

  it("keeps only the first label, and no label that could break the YAML it is written to", () => {
    const labels = (value: unknown) =>
      parsed(
        `---\n${JSON.stringify({ tracker: { kind: "github", required_labels: value } })}\n---\nGo.\n`,
      );
    expect(labels(["a", "b"]).label).toBe("a");
    expect(labels(["a", "b"]).warnings.map((w) => w.field)).toContain("tracker.required_labels");
    expect(labels(["a\nb: c", " "]).label).toBeUndefined();
  });

  it("warns about limits that aren't positive integers", () => {
    const text = "---\nagent: { max_turns: 0, max_concurrent_agents: many }\n---\nGo.\n";
    expect(parsed(text)).toMatchObject({ maxTurns: undefined, maxConcurrentRuns: undefined });
    expect(fieldsOf(text)).toEqual(
      expect.arrayContaining(["agent.max_turns", "agent.max_concurrent_agents"]),
    );
  });

  it("keeps the model and the turn limit when there is no prompt", async () => {
    const repo = repoWith(
      "---\nagent: { max_turns: 7 }\ncodex: { command: codex -m gpt-5.5 app-server }\n---\n",
    );
    expect((await imported(repo)).code).toBe(0);
    const agent = await loadAgent(join(repo.dir, ".factory"), "implement");
    if (!agent.ok) throw new Error(agent.error.message);
    expect(agent.value.meta).toMatchObject({ model: "openai/gpt-5.5", max_turns: 7 });
  });
});

describe("import-symphony arguments", () => {
  it("parses the options", () => {
    expect(parseArgs(["import-symphony", "W.md", "--out=x", "--force", "--dry-run"])).toEqual({
      command: "import-symphony",
      args: { file: "W.md", out: "x", force: true, dryRun: true },
    });
    expect(parseArgs(["import-symphony", "--help"])).toEqual({ command: "help" });
  });

  it("refuses a missing file, a missing --out value, and unknown or extra arguments", () => {
    for (const argv of [[], ["W.md", "--out"], ["W.md", "--nope"], ["W.md", "X.md"]])
      expect(parseArgs(["import-symphony", ...argv]).command).toBe("error");
  });
});
