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

/** Replaces the standalone gate with one whose `paths_file` is the given YAML scalar. */
function rewriteGate(factory: string, pathsFile: string, extra: string[] = []): void {
  writeFileSync(
    join(factory, "gates/protected_paths.yaml"),
    [
      "apiVersion: factory/v1beta1",
      "kind: Gate",
      "metadata: { name: protected_paths }",
      "spec:",
      "  kind: builtin.protected_paths",
      `  paths_file: ${pathsFile}`,
      ...extra,
      "  enforcement: hard_mandatory",
      "",
    ].join("\n"),
  );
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

  it("checks a paths_file patched by a workflow overlay that inherits the gate kind", () => {
    const report = validateWith((factory) => {
      writePaths(factory, "secrets/**\n");
      writeFileSync(
        join(factory, "workflows/base.flow.yaml"),
        [
          "apiVersion: factory/v1beta1",
          "kind: WorkflowTemplate",
          "metadata: { name: base.flow, domain: software, version: 1 }",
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
          "      paths_file: policy/protected-paths.txt",
          "      enforcement: hard_mandatory",
          "",
        ].join("\n"),
      );
      // The overlay only patches `paths_file`; `kind` is inherited from the base template.
      writeFileSync(
        join(factory, "workflows/app.flow.yaml"),
        [
          "apiVersion: factory/v1beta1",
          "kind: WorkflowTemplate",
          "metadata: { name: app.flow, version: 1 }",
          "extends: base.flow@1",
          "spec:",
          "  gates:",
          "    guard:",
          "      paths_file: policy/missing.txt",
          "",
        ].join("\n"),
      );
    });
    expect(codes(report)).toContain("missing-paths-file");
  });

  it("rejects a paths_file that traverses out of .factory/", () => {
    for (const pathsFile of ['"../outside.txt"', '"..\\\\outside.txt"', '"/tmp/outside.txt"']) {
      const report = validateWith((factory) => rewriteGate(factory, pathsFile));
      expect(codes(report)).toContain("invalid-paths-file");
    }
  });

  it("accepts an empty paths_file when the gate sets inline paths", () => {
    const report = validateWith((factory) => {
      writePaths(factory, "# nothing yet\n\n");
      rewriteGate(factory, "policy/protected-paths.txt", ["  paths: [secrets/**]"]);
    });
    expect(codes(report)).not.toContain("empty-paths-file");
  });

  it("reports a paths_file under a symlinked parent directory", () => {
    const report = validateWith((factory) => {
      mkdirSync(join(factory, "real-policy"), { recursive: true });
      writeFileSync(join(factory, "real-policy/protected-paths.txt"), "secrets/**\n");
      symlinkSync(join(factory, "real-policy"), join(factory, "policy"));
    });
    expect(codes(report)).toContain("invalid-paths-file");
  });

  it("reports each occurrence of a repeated invalid glob with its own line", () => {
    const report = validateWith((factory) =>
      writePaths(factory, "secret dir/**\nsecrets/**\nsecret dir/**\n"),
    );
    const messages = report.problems
      .filter((p) => p.code === "invalid-paths-glob")
      .map((p) => p.message);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("protected-paths.txt:1");
    expect(messages[1]).toContain("protected-paths.txt:3");
  });
});
