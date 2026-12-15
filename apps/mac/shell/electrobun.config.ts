import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ElectrobunConfig } from "electrobun";

// The engine and the web app are staged into resources/ by ../scripts/build.ts. A dev build
// (`bun run dev`) has neither and runs the checkout's CLI instead (see src/bun/index.ts).
const here = import.meta.dirname ?? process.cwd();
const copy: Record<string, string> = {};
for (const [from, to, probe] of [
  ["resources/engine/factory", "engine/factory", "resources/engine/factory"],
  ["resources/web", "web", "resources/web/index.html"],
] as const) {
  if (existsSync(join(here, probe))) copy[from] = to;
}

// A dev build gets its own identity, so it never shares a bundle id, a URL scheme, a support
// folder or an engine with an installed copy (LaunchServices would route links to either).
const dev = process.env.ELECTROBUN_BUILD_ENV === "dev";

export default {
  app: {
    name: "Agentrail Factory",
    identifier: dev ? "co.agentrail.factory.dev" : "co.agentrail.factory",
    version: "0.2.0",
    description: "The software factory's web UI, a menu-bar count and notifications",
    urlSchemes: [dev ? "agentrail-dev" : "agentrail"],
  },
  runtime: {
    // Closing the window keeps the menu bar and the engine running.
    exitOnLastWindowClosed: false,
  },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/bun/index.ts" },
    copy,
    mac: {
      // The system WKWebView, no bundled Chromium.
      bundleCEF: false,
      // scripts/build.ts signs and notarizes the finished app: Electrobun signs the nested bun under
      // its own identifier, and macOS refuses notifications from that (ADR-0010).
      codesign: false,
      notarize: false,
    },
  },
  // No update feed until releases are signed and hosted (ADR-0010).
  release: { updateAuthority: "none" },
} satisfies ElectrobunConfig;
