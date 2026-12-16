# apps/mac: the Mac app (prototype, Milestone 1c)

A native macOS shell around the same web UI (`apps/web`), built on [Electrobun](https://electrobun.dev) 2.0.7: a Bun main process and the system WKWebView. Why Electrobun and not Electron or Swift is in [ADR-0010](../../docs/decisions/0010-mac-app.md).

What it does:

- **Runs `factory up` itself** on a free 127.0.0.1 port and supervises it. It restarts the engine with backoff if it exits (on the same port), stops it on quit, and keeps its log in `~/Library/Logs/Agentrail Factory/factory-up.log` ("Show engine log" in the menu opens it in Console). It starts the engine with `--ready-json` (the engine prints `{"event":"ready","url":…,"port":…,"version":…}` once it listens) and `--parent-pid <the app>` (the engine exits by itself within a second if the app dies without stopping it). An older `factory` that refuses those flags is started again without them, and read from its `factory up: serving <url>` line; the pid file still stops one a crashed app left behind.
- **One window** on the web UI that engine serves. Closing it keeps the app in the menu bar; "Open Factory" brings it back.
- **A menu-bar icon with the "Needs you" count** (`◆ 3`): the inbox items that are yours, from `GET /api/v0/inbox`, re-read on every event of the `GET /api/v0/events` stream. The menu lists them; picking one opens its run.
- **A notification when a new item needs you.** Clicking it opens that run in the window. Several new items at once give one summary notification, which opens the inbox. The app keeps one notification at a time (the click handler can't tell which was clicked; see below), and saves what it is about in `notification.json`, so clicking one left in Notification Center after a quit relaunches the app into that run.
- **Launch at login** (prepared, untested): `"launchAtLogin": true` in `settings.json` registers the app with SMAppService at start, `false` removes it, no key leaves login items alone. Never in a dev build. macOS registers only a signed app, so this has not run yet; there is no menu item until it has.
- **Deep links:** `agentrail://runs/<run id>` (optionally `?tab=gates` and the other run tabs) and `agentrail://inbox`. A dev build uses `agentrail-dev://`.
- **Demo mode:** sample data with no GitHub (`factory up --demo`, in memory). Turn it on with `bun run --cwd apps/mac dev -- --demo`, or with "Use demo data" in the menu (saved in `settings.json`, so an installed app keeps it). Electrobun's launcher doesn't pass command-line arguments to the app, so `open … --args --demo` does nothing. Demo data adds no inbox items while it plays, so in demo mode the app posts one notification at start; "Send a test notification" in the menu posts another.

## Run it

```sh
bun install                              # at the repo root
source ~/.nvm/nvm.sh && nvm use          # Node 24, for the web build
bun run --cwd apps/mac dev -- --demo     # dev build: the checkout's engine and apps/web/dist
bun run --cwd apps/mac dev               # the same, with a real store in Application Support
bun run --cwd apps/mac build             # app bundle + DMG (ad-hoc signed without a Developer ID)
```

- **`dev`** builds a dev copy (`shell/build/dev-macos-arm64/Agentrail Factory-dev.app`, bundle id `co.agentrail.factory.dev`) and starts it. It runs `packages/cli/src/bin.ts up` from this checkout with the app's own Bun, and builds `apps/web/dist` first if it's missing. Console output goes to the terminal.
- **`build`** builds the web app and the compiled engine (`packages/cli/dist/factory`), copies both into the bundle, runs `electrobun build --env=stable`, then signs the finished app: ad hoc, or with a Developer ID and notarized (see [Mac app DMG](../../docs/release.md#mac-app-dmg)). Output:
  - `apps/mac/build/Agentrail Factory.app` (≈180 MB) and `apps/mac/build/Agentrail Factory.dmg` (≈62 MB);
  - Electrobun's own self-extracting wrapper and its DMG in `shell/build/` and `shell/artifacts/`.
- **Install the build** by dragging the app into `~/Applications` or `/Applications`. macOS routes `agentrail://` links, and allows notifications, only for an app installed there; it ignores an app under a temporary or hidden folder (this checkout lives under `~/.t3/…`). Then:

  ```sh
  echo '{"demo":true}' > ~/Library/Application\ Support/co.agentrail.factory/settings.json  # or the menu
  open ~/Applications/"Agentrail Factory.app"
  open "agentrail://runs/r_demo921?tab=gates"
  ```

  The first notification asks for permission. If it never asks, look in System Settings → Notifications.
- **Real data:** without demo mode the engine keeps its store in `~/Library/Application Support/co.agentrail.factory/state/` (a dev build: `co.agentrail.factory.dev`).
- **What the app shows** is also written to `~/Library/Application Support/co.agentrail.factory/status.json`: the engine state and URL, the menu-bar title, the items, the last notification and the last page opened. Use it for scripts and support.

The first `dev` or `build` downloads Electrobun's toolchain (Hutch 0.30.0, Bun 1.4.4, the Electrobun 2.0.7 core; ≈120 MB) from Electrobun's GitHub Releases into `apps/mac/.hutch-home/`, checking each SHA-256. Set `HUTCH_HOME` to share one copy between checkouts. Nothing is installed outside the repo, and `electrobun init` (which would install Hutch globally) is never run.

## The Electron shell

`electron/` is the multi-window desktop app of [ADR-0030](../../docs/decisions/0030-desktop-daemon-and-electron-shell.md). It shares all its logic (`src/`) with the Electrobun shell above, which stays the released app until this one is signed and tried.

```sh
bun run --cwd apps/mac electron:dev --demo     # this checkout's engine, web app and Electron 45.4.1
bun run --cwd apps/mac electron:build          # only the bundles, into electron/dist
bun run --cwd apps/mac electron:typecheck
bun run --cwd apps/mac electron:package        # DMG and zip, signed and notarized
bun run --cwd apps/mac electron:package --dir -c.mac.identity=- -c.mac.notarize=false  # ad hoc
```

`bunx` fetches Electron and electron-builder on first use, at the versions pinned in `scripts/electron-build.ts`. Neither is a dependency of the workspace.

- **Windows.** One primary window, plus any number of workspace windows and torn-off tabs. Their positions, pages and tabs come back on the next start (`windows.json`).
- **Menu bar.** The item shows the "Needs you" count. A click opens the popover: what needs you, running sessions, a box to start a task, and the host to work on. `Option+Space` opens it from anywhere (falls back to `Cmd+Shift+F` when another app has the key). A right click has the rest of the menu.
- **Notifications.** One per inbox item and per session that waits for an answer, each with its own click and buttons. They leave Notification Center when the item is settled.
- **Sessions outlive the app.** The app starts `factoryd`, the workspace daemon, next to the engine. Quitting stops the engine and leaves the daemon with its terminals; the next start attaches to it again. "Stop AgentRail and All Sessions…" ends both. `"keepSessions": false` in `settings.json`, or the menu item, makes every quit do that.
- **Secrets** (the hosted session, the daemon's token) are encrypted with a key in the login Keychain. An old plaintext `hosted-session.json` is imported and deleted.
- **Pages get little.** They run sandboxed and isolated with no Node. `preload.ts` gives them a fixed list of requests, checked again in the main process against the exact page that asked. Pages never see the daemon's address or token, can't name a command to run, and get no terminals at all when another machine serves them.

### What the daemon needs

The app runs `factory daemon --port 0 --ready-json --token-stdin --state-dir <dir> --repos-file <file>`. It writes the bearer token as one line on stdin, so it's in no argument list or environment, and expects the engine's ready line (`{"event":"ready","url":…,"port":…,"version":…}`) on stdout. `<file>` holds `[{"root":"/path","directLocal":false}]` and must be read for each request. **`factory` has no `daemon` command yet**, so for now the app says the workspace daemon is unavailable and everything else works.

### Check against Electron's types

`electron/electron-shim.d.ts` declares only the part of Electron's API the shell uses. After changing it, or the Electron version, check the shell against the real types:

```sh
dir=$(mktemp -d) && npm install --prefix "$dir" --ignore-scripts electron@45.4.1
cat > "$dir/tsconfig.json" <<EOF
{ "extends": "$PWD/apps/mac/electron/tsconfig.json",
  "compilerOptions": { "typeRoots": ["$PWD/node_modules/@types"],
    "paths": { "electron": ["$dir/node_modules/electron/electron.d.ts"] } },
  "files": ["$PWD/apps/mac/electron/main.ts", "$PWD/apps/mac/electron/preload.ts"], "include": [] }
EOF
bunx tsc -p "$dir/tsconfig.json"
```

### Not verified yet

- A Developer ID build: notifications with buttons, a notification that starts the app, launch at login, and installing an update need one.
- The updater is off until a release build sets `AGENTRAIL_UPDATE_MANIFEST_URL` and `AGENTRAIL_UPDATE_PUBLIC_KEY`.
- Windows and Linux: targets are in `electron-builder.json5`, never built.

## Hosted connections

The Mac app connects directly to a hosted Software Factory instance (`apps/hosted`, such as `https://app.agentrail.co` or a local `http://127.0.0.1:8787` dev server) with live menu-bar inbox counts, desktop notifications, workspace switching, and one-click local runner enrollment (`agentrail://connect-runner`).

- **From the menu bar:** choose **Connect to Hosted…**, enter the hosted server URL, email, and password. The app probes `GET /api/hosted/session`, signs in with a macOS device session (`POST /api/hosted/mobile/auth/login`), saves rotating tokens (the Electrobun shell at mode `0600` in `~/Library/Application Support/<bundle-id>/hosted-session.json`, the Electron shell encrypted with a Keychain key), and persists the server URL and active workspace in `settings.json`.
- **From the CLI (dev mode):**
  ```sh
  bun run --cwd apps/mac dev -- --hosted-url https://app.agentrail.co
  bun run --cwd apps/mac dev -- --hosted-url http://127.0.0.1:8787 --workspace <workspace-id>
  ```
- **Switching workspaces / signing out / returning to local:** pick any workspace in the **Hosted workspaces** section of the tray menu, choose **Sign out of Hosted** to revoke the device session, or choose **Switch to Local Engine** to go back to solo mode.
- **Note on HTTPS:** Hosted HTTP is allowed only for loopback (`127.0.0.1`, `localhost`, `[::1]`). Remote hosted servers must use HTTPS.

## Installing from a Release DMG

Until the Mac app is signed and notarized with an Apple Developer ID, prebuilt DMGs are **ad-hoc signed** and **Apple Silicon (`arm64`) only**. After downloading from GitHub Releases, clear macOS's quarantine flag before opening:

```sh
xattr -d com.apple.quarantine "Agentrail Factory.dmg"
# or after dragging the app to /Applications:
xattr -dr com.apple.quarantine "/Applications/Agentrail Factory.app"
```

## Team connections

The dev launcher accepts these connection options. In the installed app, set the same strings in the `connectionArgs` array in `settings.json` and reopen the app. Use absolute paths in installed settings.

```sh
bun run --cwd apps/mac dev -- --mode coordinator --project-dir /path/to/project --state-dir /path/to/project/.factory-local
bun run --cwd apps/mac dev -- --replica --state-dir /path/to/replica
bun run --cwd apps/mac dev -- --mode remote --coordinator-url https://factory.example.ts.net
```

- **Solo** starts the usual local engine. Without an explicit mode, the app recognizes a coordinator or replica by its CLI metadata in the selected state directory.
- **Coordinator** supervises `factory up --agents --serve-workers`. Supply the project containing the factory configuration and its initialized team state. It accepts repeatable `--repo owner/name` and optional `--tailnet-socket /path/to/socket`.
- **Replica** attaches to a running `factory replica`. Point `--state-dir` at the replica's own directory. If its browser port differs from the CLI default of 7348, also pass `--replica-url http://127.0.0.1:<port>`.
- **Remote** connects directly to the coordinator's web origin using the machine's tailnet identity. The coordinator must expose its web listener and admit that user. The menu displays sign-in or access guidance on refusal.

For a local team connection the menu reads through `<state-dir>/owner.sock` (override with `--owner-socket`). The window spends a one-time login link on the matching loopback origin. Choose **Open Factory** for a fresh browser session after expiry. Replica health is checked every 15 seconds while connected. A copy is marked stale if the last sync is unknown, older than a minute, or behind by any commits.

## Check the web app in WebKit

```sh
bun run --cwd apps/mac webkit-check            # every screen, light and dark, in the system WKWebView
bun run --cwd apps/mac webkit-check -- --docs  # also refresh docs/webkit/
```

Needs `xcrun swiftc` (Xcode or the Command Line Tools). The latest results and the problems found are in [docs/webkit-check.md](docs/webkit-check.md).

## Layout

```
src/            runtime-neutral logic, tested under Vitest (Node) and bun test
  supervisor.ts   runs and restarts `factory up`; reads its JSON ready line (or an older one's "serving" line)
  notifications.ts one notification at a time; which page a click opens, saved across relaunches
  login-item.ts   launch at login: the setting against what SMAppService reports
  inbox.ts        the "Needs you" count and new items: GET inbox + the event stream
  sse.ts          an incremental server-sent events parser
  deep-link.ts    agentrail:// links → web app paths
  present.ts      menu-bar title, menu lines, notification text
  log-file.ts     the engine log (capped, one rotation)
  bridge.ts       what pages may ask the Electron shell, and the checks on who asks
  window-manager.ts, tray-popover.ts, shortcuts.ts   windows and tabs, the popover's contents, keys
  daemon-supervisor.ts, daemon-client.ts   runs `factoryd`, and the closed list of calls to it
  keychain-session.ts, updater.ts          secrets in the Keychain; signed update manifests
test/           tests for the above; inbox.test.ts runs against packages/server in-process
shell/          the Electrobun project (not in the root typecheck; it needs the Hutch devkit)
  electrobun.config.ts, hutch.config.ts   pinned versions, bundle id, URL scheme, files to bundle
  src/bun/index.ts                        the main process: window, menu bar, notifications, links
  src/bun/notification-click.ts           a UNUserNotificationCenter delegate through bun:ffi
  src/bun/login-item.ts                   SMAppService's mainAppService through bun:ffi (untested until signed)
electron/       the Electron shell (its own tsconfig; see above)
  main.ts         the main process; desktop-windows.ts, panels.ts, install-update.ts are its parts
  preload.ts      the bridge pages get; popover.*, sign-in.* are the app's own small pages
scripts/        electron-build.ts (the Electron shell), dev.ts, build.ts, hutch.ts (runs the Electrobun CLI), sign.ts (signing, notarization),
                webkit-check.ts + webkit-check.swift (every screen in the system WKWebView)
docs/           webkit-check.md and its screenshots
spike/          ADR-0010's spike: the same minimal shell on Electron and Electrobun, and the measurements
```

Typecheck the shell (after a `dev` or `build`, which creates `shell/.hutch/devkit`):

```sh
bunx tsc -p apps/mac/shell/tsconfig.json
```

## The spike

```sh
bun run --cwd apps/mac spike:build      # Electron 45.4.1 and Electrobun 2.0.7, into $SPIKE_DIR
bun run --cwd apps/mac spike:measure    # bundle size, cold/warm start, idle memory
```

`SPIKE_DIR` defaults to `$TMPDIR/sf-p1-16-mac-spike`, outside the repo; caches live there too. `SPIKE_RUNS` (7) and `SPIKE_MEMORY_RUNS` (5) set the sample counts. Results go to `$SPIKE_DIR/out/results.json`. The spike apps open windows and post notifications while they run.

## Known limits (see ADR-0010)

- A Developer ID build is signed and notarized by `scripts/sign.ts` (first notarized build: 2026-12-15, accepted by Gatekeeper). The updater is off (`updateAuthority: "none"`).
- Electrobun has no notification-click event. The FFI delegate can tell *that* a notification was clicked but not *which*, so the app keeps one notification at a time. A real click has not been made on this Mac (no Accessibility access to click); a Bun test sends the delegate the click message the way macOS does. No banner shows while the app is frontmost (that delegate method must answer synchronously, which a thread-safe FFI callback can't).
- Launch at login is code only until the app is signed.
- The GitHub App's secrets go to the Keychain on macOS once `factory` uses `platformCredentialStore` from `@agentrail/github-app` (the app runs the same `factory`).
- `docs/` has WebKit screenshots taken by the check above, not of the app's window: screen capture isn't permitted where this was built.
