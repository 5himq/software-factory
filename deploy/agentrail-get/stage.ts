/** Stage only release installers and published schema files from one committed revision. */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertVersion } from "../../scripts/release/sha256sums.ts";

/** The token both installers carry for the release they are pinned to. */
export const PLACEHOLDER = "__FACTORY_PINNED_VERSION__";

/**
 * A final release tag — `v1.2.3`, with no prerelease suffix. The auto-pin considers only these:
 * the public one-line installer should never default to a prerelease, and git's version ordering
 * of a prerelease relative to its final release (`v1.10.0-rc1` vs `v1.10.0`) is configuration
 * dependent, so excluding prereleases also keeps "newest" unambiguous. An operator who wants a
 * prerelease names it explicitly in FACTORY_PIN_VERSION.
 */
const FINAL_RELEASE_TAG = /^v\d+\.\d+\.\d+$/;

/**
 * The release version to pin the staged installers to, without a leading `v`, or undefined to
 * leave them on `latest`. An explicit FACTORY_PIN_VERSION is the operator's word: a malformed one
 * is their error and throws, and it may name a prerelease. Otherwise `listTags` supplies the
 * reachable tags newest-version first; the first final release is the pin, so a prerelease,
 * non-release, or malformed tag is skipped rather than aborting staging, and when none qualifies
 * the pin is left unset so a checkout without release tags still stages.
 */
export function resolvePin(
  explicit: string | undefined,
  listTags: () => readonly string[],
): string | undefined {
  const given = explicit?.trim();
  if (given) return assertVersion(given.replace(/^v/, ""));
  let tags: readonly string[];
  try {
    tags = listTags();
  } catch {
    return undefined;
  }
  const release = tags.map((tag) => tag.trim()).find((tag) => FINAL_RELEASE_TAG.test(tag));
  return release ? assertVersion(release.replace(/^v/, "")) : undefined;
}

/**
 * The installer text with its version pinned. Fails closed: if the placeholder is ever renamed or
 * dropped, staging must not silently ship an unpinned installer while claiming it pinned one.
 */
export function pinInstaller(name: string, text: string, pin: string): string {
  if (!text.includes(PLACEHOLDER))
    throw new Error(`${name} has no ${PLACEHOLDER} to pin; staging would ship it unpinned`);
  return text.split(PLACEHOLDER).join(pin);
}

function main(): void {
  const root = resolve(import.meta.dirname, "../..");
  const dist = join(import.meta.dirname, "dist");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  const sha = git("rev-parse", "--verify", "HEAD").toString().trim();

  // `--sort=-v:refname` orders by version, newest first, so resolvePin takes the newest reachable
  // release rather than whichever tag happens to be nearest in history.
  const pin = resolvePin(process.env.FACTORY_PIN_VERSION, () =>
    git("tag", "--merged", sha, "--sort=-v:refname")
      .toString()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );

  rmSync(dist, { force: true, recursive: true });
  mkdirSync(dist);
  for (const script of ["install.sh", "install.ps1"]) {
    const text = git("show", `${sha}:install/${script}`).toString();
    writeFileSync(join(dist, script), pin === undefined ? text : pinInstaller(script, text, pin));
  }
  console.log(
    pin === undefined
      ? `WARNING: no FACTORY_PIN_VERSION and no release tag on HEAD; installers default to "latest"`
      : `Pinned installers to v${pin}`,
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
}

// Run staging only when invoked directly (node/bun deploy/agentrail-get/stage.ts), not on import.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
