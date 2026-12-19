/**
 * Builds the Electron shell (apps/mac/electron) into electron/dist.
 *
 *   electron-build.ts                  the bundles only
 *   electron-build.ts --dev [args…]    then runs it, passing the connection options on
 *   electron-build.ts --package        then the web app, the engine and the installers
 *
 * Electron and electron-builder are fetched by `bunx` at the versions below when they are first
 * needed, so neither is a dependency of the workspace.
 *
 * A release build also reads, when set:
 *   AGENTRAIL_UPDATE_MANIFEST_URL, AGENTRAIL_UPDATE_PUBLIC_KEY   turn the updater on
 *   CSC_NAME, APPLE_KEYCHAIN_PROFILE                             sign and notarize (macOS)
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const ELECTRON = "45.4.1";
const ELECTRON_BUILDER = "26.18.0";

const macDir = resolve(import.meta.dirname, "..");
const repoDir = resolve(macDir, "..", "..");
const source = join(macDir, "electron");
const out = join(source, "dist");
const { version } = JSON.parse(readFileSync(join(macDir, "package.json"), "utf8")) as {
  version: string;
};

function run(command: string, args: string[], options: { cwd?: string; env?: object } = {}) {
  const { status } = spawnSync(command, args, {
    cwd: options.cwd ?? repoDir,
    env: { ...process.env, ...options.env },
    stdio: "inherit",
  });
  if (status !== 0) throw new Error(`${command} ${args[0] ?? ""} exited ${status}`);
}

function bundle(entry: string, outfile: string, ...flags: string[]) {
  const args = ["build", join(source, entry), "--outfile", join(out, outfile)];
  run("bun", [...args, "--external", "electron", ...flags]);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "fonts"), { recursive: true });
// A sandboxed preload can only be CommonJS; the main process follows it for one module format.
bundle("main.ts", "main.cjs", "--target=node", "--format=cjs");
bundle("preload.ts", "preload.cjs", "--target=node", "--format=cjs");
bundle("popover.ts", "popover.js", "--target=browser", "--format=iife");
bundle("sign-in.ts", "sign-in.js", "--target=browser", "--format=iife");
for (const file of ["popover.html", "sign-in.html", "panel.css"])
  cpSync(join(source, file), join(out, file));
cpSync(join(macDir, "shell", "icon.iconset", "icon_32x32.png"), join(out, "tray.png"));

const web = createRequire(join(repoDir, "apps", "web", "package.json"));
const fontDir = (name: string) => join(dirname(web.resolve(`${name}/package.json`)), "files");
cpSync(
  join(fontDir("@fontsource/chakra-petch"), "chakra-petch-latin-600-normal.woff2"),
  join(out, "fonts", "chakra-petch-600.woff2"),
);
cpSync(
  join(fontDir("@fontsource-variable/outfit"), "outfit-latin-wght-normal.woff2"),
  join(out, "fonts", "outfit.woff2"),
);
writeFileSync(
  join(out, "package.json"),
  `${JSON.stringify(
    {
      name: "agentrail-factory",
      productName: "Agentrail Factory",
      description: "The AgentRail desktop app",
      author: "AgentRail",
      version,
      license: "Apache-2.0",
      main: "main.cjs",
    },
    null,
    2,
  )}\n`,
);

const [mode, ...args] = process.argv.slice(2);
if (mode === "--dev") {
  if (!existsSync(join(repoDir, "apps", "web", "dist", "index.html")))
    run("bun", ["run", "web:build"]);
  run("bunx", [`electron@${ELECTRON}`, out], {
    env: {
      ...(args.length ? { AGENTRAIL_MAC_ARGS: JSON.stringify(args) } : {}),
      AGENTRAIL_MAC_CWD: process.cwd(),
    },
  });
} else if (mode === "--package") {
  run("bun", ["run", "web:build"]);
  run("bun", ["run", "--cwd", "packages/cli", "build"]);
  const manifestUrl = process.env.AGENTRAIL_UPDATE_MANIFEST_URL;
  const publicKey = process.env.AGENTRAIL_UPDATE_PUBLIC_KEY;
  if (Boolean(manifestUrl) !== Boolean(publicKey))
    throw new Error("Set both AGENTRAIL_UPDATE_MANIFEST_URL and AGENTRAIL_UPDATE_PUBLIC_KEY.");
  mkdirSync(join(macDir, "build"), { recursive: true });
  writeFileSync(
    join(macDir, "build", "release.json"),
    `${JSON.stringify(manifestUrl ? { manifestUrl, publicKey } : {})}\n`,
  );
  run(
    "bunx",
    [
      `electron-builder@${ELECTRON_BUILDER}`,
      "--config",
      "electron/electron-builder.json5",
      "--publish",
      "never",
      ...args,
    ],
    { cwd: macDir },
  );
} else if (mode) {
  throw new Error(`Unknown option ${mode}`);
}
