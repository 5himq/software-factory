/** Reading the fixture manifest and its JSONL files. */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { HarnessErrorCode, HarnessKind, TurnStatus } from "../events.ts";

export const FIXTURES_DIR = fileURLToPath(new URL("../../fixtures/", import.meta.url));
export const MANIFEST_PATH = fileURLToPath(
  new URL("../../fixtures/manifest.json", import.meta.url),
);
/** The fake harness script. Run it with `process.execPath` so it uses the current runtime. */
export const FAKE_HARNESS_PATH = fileURLToPath(new URL("./fake-harness.ts", import.meta.url));

export interface FixtureTurn {
  readonly prompt: string;
  /** Path relative to the fixtures dir. */
  readonly stdout: string;
  /** A `sh -c` script the fake harness runs in its working directory before replaying: the agent's side effects. */
  readonly run?: string;
  readonly expect: {
    readonly status: TurnStatus;
    readonly result?: string;
    readonly error?: HarnessErrorCode;
  };
}

export interface FixtureScenario {
  readonly name: string;
  readonly harness: Exclude<HarnessKind, "fake">;
  readonly provenance: "recorded" | "from-docs";
  readonly source: string;
  readonly harnessVersion: string;
  readonly sessionId: string;
  readonly notes: string;
  readonly turns: readonly FixtureTurn[];
}

export interface FixtureManifest {
  readonly version: 1;
  readonly scenarios: readonly FixtureScenario[];
}

let cached: FixtureManifest | undefined;

export function loadManifest(): FixtureManifest {
  cached ??= JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as FixtureManifest;
  return cached;
}

export function fixtureScenario(name: string): FixtureScenario {
  const found = loadManifest().scenarios.find((s) => s.name === name);
  if (!found) throw new Error(`no fixture scenario named ${name}`);
  return found;
}

export function fixtureLines(stdout: string): string[] {
  const text = readFileSync(new URL(stdout, `file://${FIXTURES_DIR}`), "utf8");
  // A .txt fixture is plain stdout: blank lines and `#` headings are content.
  if (stdout.endsWith(".txt")) return text.split("\n").slice(0, -1);
  return text.split("\n").filter((line) => line.length > 0 && !line.startsWith("#"));
}
