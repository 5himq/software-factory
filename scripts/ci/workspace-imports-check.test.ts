import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const script = fileURLToPath(new URL("./workspace-imports-check.ts", import.meta.url));
let root: string;

function write(path: string, contents: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function check() {
  return spawnSync(process.execPath, [script, root], { encoding: "utf8" });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sf-workspace-imports-"));
  write(
    "apps/consumer/package.json",
    JSON.stringify({
      name: "@agentrail/consumer",
      dependencies: { "@agentrail/library": "workspace:*" },
    }),
  );
  write("packages/library/package.json", '{"name":"@agentrail/library"}');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it("accepts declared subpaths, internal relatives, and repository schema imports", () => {
  write(
    "apps/consumer/src/nested/index.tsx",
    `import type { Render } from "@agentrail/library/types";
    import { model } from "../model.ts";
    import schema from "../../../../schemas/example.json" with { type: "json" };
    // import { fake } from "@agentrail/fake";
    const example = 'import("@agentrail/fake")';
    const view = <div>{example}</div>;`,
  );
  const result = check();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});

it("rejects static imports, re-exports, and literal dynamic imports into another package", () => {
  write(
    "apps/consumer/src/index.ts",
    `import "../../../packages/library/src/a.ts";
    export { b } from "../../../packages/library/src/b.ts";
    void import(\`../../../packages/library/src/c.ts\`);`,
  );
  const result = check();
  expect(result.status).toBe(1);
  for (const [line, file] of ["a.ts", "b.ts", "c.ts"].entries()) {
    expect(result.stderr).toContain(`apps/consumer/src/index.ts:${line + 1}`);
    expect(result.stderr).toContain(`../../../packages/library/src/${file}`);
  }
});

it("rejects undeclared workspace package imports, including type-only subpaths", () => {
  write("packages/other/package.json", '{"name":"@agentrail/other"}');
  write(
    "apps/consumer/src/index.ts",
    `type Missing = import("@agentrail/other/types").Missing;
    import equals = require("@agentrail/other");`,
  );
  const result = check();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("apps/consumer/package.json");
  expect(result.stderr).toContain("@agentrail/other/types");
  expect(result.stderr).toContain("apps/consumer/src/index.ts:2");
});

it("rejects ../../ imports between sibling packages", () => {
  write("packages/library/src/index.ts", 'import "../../other/src/index.ts";');
  write("packages/other/package.json", '{"name":"@agentrail/other"}');
  const result = check();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("packages/library/src/index.ts:1");
  expect(result.stderr).toContain("../../other/src/index.ts");
});

it("checks nested workspace test files for boundary and dependency violations", () => {
  write(
    "apps/consumer/test/nested/support.tsx",
    `import "../../../../packages/library/test/fixture.ts";
    import "@agentrail/missing";
    import "@agentrail/library";
    import "../../../../spikes/prototype/src/index.ts";`,
  );
  write("spikes/prototype/package.json", '{"name":"@agentrail/prototype"}');
  write("packages/library/test/example.test.ts", 'import "../../other/src/index.ts";');
  write("packages/other/package.json", '{"name":"@agentrail/other"}');
  const result = check();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("apps/consumer/test/nested/support.tsx:1");
  expect(result.stderr).toContain("apps/consumer/test/nested/support.tsx:2");
  expect(result.stderr).not.toContain("apps/consumer/test/nested/support.tsx:3");
  expect(result.stderr).toContain("apps/consumer/test/nested/support.tsx:4");
  expect(result.stderr).toContain("packages/library/test/example.test.ts:1");
});

it("allows an existing fixture import only from its listed test file", () => {
  write("packages/agent-stage/package.json", '{"name":"@agentrail/agent-stage"}');
  write("packages/workflow/package.json", '{"name":"@agentrail/workflow"}');
  const fixtureImport = 'import "../../workflow/test/fixture.ts";';
  write("packages/agent-stage/test/executor.test.ts", fixtureImport);
  write("packages/agent-stage/test/other.test.ts", fixtureImport);
  write("packages/agent-stage/src/executor.test.ts", fixtureImport);
  const result = check();
  expect(result.status).toBe(1);
  expect(result.stderr).not.toContain("packages/agent-stage/test/executor.test.ts");
  expect(result.stderr).toContain("packages/agent-stage/test/other.test.ts:1");
  expect(result.stderr).toContain("packages/agent-stage/src/executor.test.ts:1");
});

it("exits 0 when only an allowlisted fixture import is present", () => {
  write("packages/agent-stage/package.json", '{"name":"@agentrail/agent-stage"}');
  write("packages/workflow/package.json", '{"name":"@agentrail/workflow"}');
  write("packages/agent-stage/test/executor.test.ts", 'import "../../workflow/test/fixture.ts";');
  const result = check();
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});
