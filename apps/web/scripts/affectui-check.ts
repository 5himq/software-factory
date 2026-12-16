/**
 * Keeps apps/web free of affectUI Pro code, so the repository and its packages stay Apache-2.0
 * (with MIT for the free affectUI items listed in THIRD_PARTY.md).
 *
 * Fails when:
 *   - affectui.json lists any Pro item, or affectui.lock.json records an item that isn't free;
 *   - a file recorded in affectui.lock.json is missing;
 *   - any file under src/ carries the affectUI Pro license notice (its name or license URL).
 */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Text that only appears in affectUI Pro's license notice. */
const PRO_MARKERS = [/affectUI\s+Pro/i, /affectui\.com\/license/i];

type LockEntry = { tier: string; files: { path: string; sha256: string }[] };
type Manifest = { free?: string[]; pro?: string[] };

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(await readFile(join(root, "affectui.lock.json"), "utf8")) as Record<
  string,
  LockEntry
>;
const manifest = JSON.parse(await readFile(join(root, "affectui.json"), "utf8")) as Manifest;

const problems: string[] = [];

for (const slug of manifest.pro ?? []) problems.push(`affectui.json: ${slug} is a Pro item`);

let free = 0;
for (const [slug, entry] of Object.entries(lock)) {
  if (entry.tier !== "free") problems.push(`affectui.lock.json: ${slug} is a ${entry.tier} item`);
  else free++;
  for (const file of entry.files) {
    const exists = await readFile(join(root, file.path), "utf8").then(
      () => true,
      () => false,
    );
    if (!exists) problems.push(`${slug}: missing ${file.path}`);
  }
}

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

let scanned = 0;
for await (const path of walk(join(root, "src"))) {
  scanned++;
  const content = await readFile(path, "utf8");
  if (PRO_MARKERS.some((marker) => marker.test(content)))
    problems.push(`${relative(root, path)} carries an affectUI Pro notice`);
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(
    "affectUI Pro code isn't allowed in this repository: replace it with our own code.",
  );
  process.exit(1);
}
console.log(`affectUI: ${free} free (MIT) items recorded, ${scanned} files scanned, no Pro code`);
