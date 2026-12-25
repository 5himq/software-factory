import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/main.ts";
import type { ValidationReport } from "../src/validate.ts";

/**
 * `factory validate` checks a `builtin.protected_paths` gate's `paths_file` the way the
 * gate reads it, so a missing file or an unreadable glob is reported here instead of
 * erroring on every `factory gate run`.
 */
function validateWith(setup: (factory: string) => void): ValidationReport {
  const repo = mkdtempSync(join(tmpdir(), "sf-protected-paths-"));
  try {
    const factory = join(repo, ".factory");
    cpSync(join(import.meta.dirname, "fixtures/valid-minimal/.factory"), factory, {
      recursive: true,
    });
    writeFileSync(
      join(factory, "gates/protected_paths.yaml"),
      [
        "apiVersion: factory/v1beta1",
        "kind: Gate",
        "metadata: { name: protected_paths }",
        "spec:",
        "  kind: builtin.protected_paths",
        "  paths_file: policy/protected-paths.txt",
        "  enforcement: hard_mandatory",
        "",
      ].join("\n"),
    );
    setup(factory);
    const out = run(["validate", repo, "--json"], { cwd: repo });
    return JSON.parse(out.stdout) as ValidationReport;
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

function writePaths(factory: string, text: string): void {
  mkdirSync(join(factory, "policy"), { recursive: true });
  writeFileSync(join(factory, "policy/protected-paths.txt"), text);
}

const codes = (report: ValidationReport) => report.problems.map((p) => p.code);

describe("factory validate protected_paths paths_file", () => {
  it("reports a missing paths_file", () => {
    const report = validateWith(() => {});
    expect(report.ok).toBe(false);
    expect(codes(report)).toContain("missing-paths-file");
  });

  it("reports a glob the gate can't read, with its line number", () => {
    const report = validateWith((factory) =>
      writePaths(factory, "# protected\nsecrets/**\nsecret dir/**\n"),
    );
    const problem = report.problems.find((p) => p.code === "invalid-paths-glob");
    expect(problem?.message).toContain("protected-paths.txt:3");
    expect(problem?.message).toContain('"secret dir/**"');
  });

  it("reports a paths_file with no globs", () => {
    const report = validateWith((factory) => writePaths(factory, "# nothing yet\n\n"));
    expect(codes(report)).toContain("empty-paths-file");
  });

  it("reports a symlinked paths_file", () => {
    const report = validateWith((factory) => {
      mkdirSync(join(factory, "policy"), { recursive: true });
      writeFileSync(join(factory, "policy/shared.txt"), "secrets/**\n");
      symlinkSync("shared.txt", join(factory, "policy/protected-paths.txt"));
    });
    expect(codes(report)).toContain("invalid-paths-file");
  });

  it("accepts a regular paths_file with readable globs", () => {
    const report = validateWith((factory) =>
      writePaths(factory, "# protected\nsecrets/**\n.factory/**\n"),
    );
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("checks a paths_file on a gate inline in a workflow", () => {
    const report = validateWith((factory) => {
      writePaths(factory, "secrets/**\n");
      const workflow = join(factory, "workflows/dev.issue-to-pr.yaml");
      writeFileSync(
        workflow,
        [
          "apiVersion: factory/v1beta1",
          "kind: WorkflowTemplate",
          "metadata: { name: dev.issue-to-pr, domain: software, version: 7 }",
          "spec:",
          "  defaults: { permissions: read_only, runner: default }",
          "  artifacts:",
          "    change: { type: git/pull_request }",
          "  stages:",
          "    - id: implement",
          "      kind: agent",
          "      profile: bugfix-small",
          "      outputs: [change]",
          "      gates: [guard]",
          "  gates:",
          "    guard:",
          "      kind: builtin.protected_paths",
          "      paths_file: policy/missing.txt",
          "      enforcement: hard_mandatory",
          "",
        ].join("\n"),
      );
    });
    expect(codes(report)).toContain("missing-paths-file");
  });
});
