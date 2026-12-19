/**
 * Writes templates/<name>.json from templates/<name>.yaml, so the engine embeds the built-in
 * templates as JSON modules (no YAML parser or file read at run time, and they land in a compiled
 * binary). `--check` fails when a JSON twin is stale; test/template.test.ts runs the same check.
 *
 *   bun packages/workflow/scripts/templates.ts [--check]
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";

const dir = fileURLToPath(new URL("../templates/", import.meta.url));
const check = process.argv.includes("--check");
let stale = 0;
for (const file of readdirSync(dir).filter((f) => f.endsWith(".yaml"))) {
  const value = parse(readFileSync(join(dir, file), "utf8"));
  const json = `${JSON.stringify(value, null, 2)}\n`;
  const target = join(dir, file.replace(/\.yaml$/, ".json"));
  let current: unknown;
  try {
    current = JSON.parse(readFileSync(target, "utf8"));
  } catch {}
  // Compared as values: the twin is formatted by Biome (`bun run format`) after it is written.
  if (isDeepStrictEqual(current, value)) continue;
  stale++;
  if (check) console.error(`${target} is stale: run bun packages/workflow/scripts/templates.ts`);
  else writeFileSync(target, json);
}
if (check && stale > 0) process.exit(1);
