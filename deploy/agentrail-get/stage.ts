/** Stage only release installers and published schema files from one committed revision. */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const dist = join(import.meta.dirname, "dist");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
const sha = git("rev-parse", "--verify", "HEAD").toString().trim();

// The published installer should install a fixed, provenance-verified release rather than track a
// mutable `latest`. Pin to FACTORY_PIN_VERSION when set, else the newest release tag reachable from
// HEAD. When neither exists (a checkout without tags), the placeholder is left and the installer
// falls back to `latest` — the staging operator should pin a real release before deploying.
const PLACEHOLDER = "__FACTORY_PINNED_VERSION__";
function pinVersion(): string | undefined {
  const explicit = process.env.FACTORY_PIN_VERSION?.trim();
  if (explicit) return explicit.replace(/^v/, "");
  try {
    return git("describe", "--tags", "--abbrev=0", sha).toString().trim().replace(/^v/, "");
  } catch {
    return undefined;
  }
}
const pin = pinVersion();
if (pin !== undefined && !/^\d[\w.-]*$/.test(pin)) throw new Error(`Invalid pin version: ${pin}`);

rmSync(dist, { force: true, recursive: true });
mkdirSync(dist);
for (const script of ["install.sh", "install.ps1"]) {
  let text = git("show", `${sha}:install/${script}`).toString();
  if (pin !== undefined) text = text.split(PLACEHOLDER).join(pin);
  writeFileSync(join(dist, script), text);
}
console.log(
  pin !== undefined
    ? `Pinned installers to v${pin}`
    : `WARNING: no FACTORY_PIN_VERSION and no release tag on HEAD; installers default to "latest"`,
);
for (const [source, destination] of [
  ["schemas/v1beta1", "factory/v1beta1"],
  ["packs/perf/skills/perf/schemas", "packs/perf/v1"],
  ["packs/design/skills/design/schemas", "packs/design"],
] as const) {
  const names = git("ls-tree", "--name-only", "-z", `${sha}:${source}`)
    .toString()
    .split("\0")
    .filter((name) => /^[\w.-]+\.json$/.test(name));
  if (!names.length) throw new Error(`No schemas found in ${source}`);
  mkdirSync(join(dist, destination), { recursive: true });
  for (const name of names) {
    const data = git("show", `${sha}:${source}/${name}`);
    const schema = JSON.parse(data.toString());
    if (!schema.$schema) throw new Error(`Expected a JSON schema in ${source}/${name}`);
    writeFileSync(join(dist, destination, name), data);
  }
  console.log(`Staged ${names.length} schemas under /${destination}`);
}
console.log(`Staged installers and schemas at ${sha} in ${dist}`);
