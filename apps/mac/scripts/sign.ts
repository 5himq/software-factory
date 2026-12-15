/**
 * Signing for the finished app: with a Developer ID, or ad hoc without one.
 *
 * The process that posts notifications is Contents/MacOS/bun, a child of the bundle's
 * `launcher`. As Electrobun leaves it (identifier "bun-<hash>", Info.plist not sealed), macOS
 * refused notification authorization (UNErrorDomain 1) every time. With bun signed under the
 * bundle's identifier inside a sealed bundle, authorization succeeded (ADR-0010). Electrobun
 * rewrites Resources/version.json after its postBuild hook, so this runs on the finished inner
 * app instead.
 */
import { spawnSync } from "node:child_process";
import { closeSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";

/** Ad-hoc signing: no certificate, and Gatekeeper refuses the app once it is downloaded. */
export const AD_HOC = "-";

const ENTITLEMENTS = join(import.meta.dirname, "entitlements.plist");
const MACH_O_64 = 0xfeedfacf;
const MH_EXECUTE = 2;

/** What a file's Mach-O header says it is. An arm64 build has only thin 64-bit binaries. */
export function machOKind(head: Buffer): "executable" | "library" | undefined {
  if (head.length < 16 || head.readUInt32LE(0) !== MACH_O_64) return undefined;
  return head.readUInt32LE(12) === MH_EXECUTE ? "executable" : "library";
}

function readHead(path: string): Buffer {
  const head = Buffer.alloc(16);
  const fd = openSync(path, "r");
  try {
    return head.subarray(0, readSync(fd, head, 0, 16, 0));
  } finally {
    closeSync(fd);
  }
}

function codesign(args: string[]) {
  const r = spawnSync("codesign", args, { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`codesign ${args.join(" ")} exited ${r.status}`);
}

/** Options for one signature. Notarization requires the hardened runtime and a timestamp. */
export function signArgs(
  identity: string,
  path: string,
  { identifier, library = false }: { identifier?: string; library?: boolean } = {},
): string[] {
  const hardened = identity !== AD_HOC;
  return [
    "--force",
    "--sign",
    identity,
    ...(hardened ? ["--options", "runtime", "--timestamp"] : []),
    ...(hardened && !library ? ["--entitlements", ENTITLEMENTS] : []),
    ...(identifier ? ["--identifier", identifier] : []),
    path,
  ];
}

/** Signs every binary in the bundle, then the bundle itself, and verifies the result. */
export function signApp(bundle: string, identifier: string, identity: string) {
  const bun = join(bundle, "Contents", "MacOS", "bun");
  for (const entry of readdirSync(bundle, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const kind = entry.isFile() ? machOKind(readHead(path)) : undefined;
    if (!kind) continue;
    codesign(
      signArgs(identity, path, {
        library: kind === "library",
        ...(path === bun ? { identifier } : {}),
      }),
    );
  }
  codesign(signArgs(identity, bundle));
  codesign(["--verify", "--deep", "--strict", bundle]);
}

/**
 * Signs the DMG, has Apple notarize it, and staples the ticket, which covers the app inside.
 * `profile` is a Keychain item made by `xcrun notarytool store-credentials`.
 */
export function notarizeDmg(dmg: string, identity: string, profile: string) {
  codesign(["--force", "--sign", identity, "--timestamp", dmg]);
  const auth = ["--keychain-profile", profile];
  const submit = spawnSync(
    "xcrun",
    ["notarytool", "submit", dmg, ...auth, "--wait", "--output-format", "json"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  const result = parseSubmission(submit.stdout);
  if (result?.status !== "Accepted") {
    if (result?.id) {
      spawnSync("xcrun", ["notarytool", "log", result.id, ...auth], { stdio: "inherit" });
    }
    throw new Error(`notarization: ${result?.status ?? `notarytool exited ${submit.status}`}`);
  }
  const staple = spawnSync("xcrun", ["stapler", "staple", dmg], { stdio: "inherit" });
  if (staple.status !== 0) throw new Error("stapler staple failed");
}

/** notarytool's JSON answer. Only the status "Accepted" means the ticket exists. */
export function parseSubmission(stdout: string): { id?: string; status?: string } | undefined {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}
