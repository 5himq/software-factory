# ADR-0010: The Mac app shell

- **Status:** proposed
- **Date:** 2026-11-25
- **Task:** P1-16 · **Author:** task agent (Claude Opus 5.5)
- **Plan sections:** docs/architecture-plan.md Revision 4, §5.10 (UI), §5.11 (Stack: Runtime, Distribution), §9 (Milestone 1c)

## Question

Which native macOS shell wraps the existing web UI (apps/web) to give the owner a menu-bar count, notifications, deep links and a supervised `factory up`? It must stay TypeScript (no Rust from us, so not Tauri), run on Bun where we choose the runtime, and show the same web UI, not a second one.

## Options considered

| Option | For | Against |
| ------ | --- | ------- |
| **Electrobun 2.0.7** (Bun main process, the system WKWebView) | A third of Electron's size (32 MB download, 92 MB installed for the minimal shell). Bun is the main process, so the shell is the same runtime as the engine (ADR-0007). Tray, notifications, URL schemes, a delta updater, signing and notarization hooks are built in. MIT. | Young: v2 shipped 2026-08-22 and swapped the toolchain for Hutch. One company (Blackboard Technologies) behind it. No notification-click event, no login-item API. The app's Bun is 1.4.4, below our 1.4.5 floor. The web UI renders in Safari's engine, while everything so far was checked in Chromium. |
| **Electron 45.4.1** (Node 24.22.3 main process, bundled Chromium 156) | The most complete API set: notification `click`, `setLoginItemSettings` (SMAppService), `open-url`, `utilityProcess`, `autoUpdater`, mature signing and notarization tooling. 14 apps on this Mac use it (Claude, Slack, Cursor, 1Password, Obsidian, T3 Code…). Since 2013, with a new major every 8 weeks. MIT. | 252 MB installed, 128 MB zipped. The main process is Node, not Bun (the engine sidecar can still be our Bun binary). Chromium security fixes ride our release cadence. |
| **Swift/SwiftUI shell** (fallback) | Smallest (a few MB plus the engine). First-class APIs: UNUserNotificationCenter with actions and clicks, SMAppService, Keychain, Sparkle updates, NSStatusItem. Nothing between us and Apple's signing. | It's Swift, not TypeScript: a second language and toolchain to review, against the stack rule. About 500 lines we'd write and keep. |
| Tauri | — | Excluded by the brief: it means writing Rust. |

**When Swift wins:** if Electrobun's gaps below can't be closed (upstream or with a few lines of FFI) by the end of Milestone 1c, *and* the owner accepts a small Swift codebase. The shell only hosts a WKWebView, an NSStatusItem, notifications, a login item and a child process. That is exactly what Swift does best, and the engine stays the compiled `factory` binary either way. If the owner wants no Swift, Electron is the fallback: everything works there today, at four times the size.

## Evidence

Host: Apple M4 Pro, 48 GB, macOS 27.2.1, Xcode 27.0, Bun 1.4.5, Node 24. Both shells are built from `apps/mac/spike/` with the same features: a window on the factory's web UI (`factory up --demo`, served by the checkout), a menu-bar title, one notification, a URL scheme and (Electron only) a login-item status call. Reproduce with:

```sh
bun run --cwd apps/mac spike:build     # into $SPIKE_DIR (default $TMPDIR/sf-p1-16-mac-spike)
bun run --cwd apps/mac spike:measure   # SPIKE_RUNS=7 SPIKE_MEMORY_RUNS=5
```

`measure` launches each app's executable directly 1 + 7 times and counts the time until the page's load event (Electron's `did-finish-load`, Electrobun's `dom-ready`), which the app writes to a report file. The last 5 launches also sample memory 15 s after the load: the physical footprint (`footprint`, what Activity Monitor calls Memory) of the process tree plus the WebKit XPC processes that appeared during the launch. Before the next launch the script waits for all of those to exit.

### The minimal shell

| | Electron 45.4.1 | Electrobun 2.0.7 |
|---|---|---|
| App bundle on disk | **252 MB** | **91.7 MB** (Bun is 85 MB of it) |
| Zipped (`ditto -c -k`) | 128.9 MB | 41.8 MB |
| As Electrobun ships it (self-extracting wrapper) | — | 32.2 MB app, 31.3 MB zipped, 33.4 MB DMG |
| First start, to page loaded | 367 ms (other runs: 372, 463; very first launch after build 1,914) | 470 ms (other runs: 449, 434; very first 1,087) |
| Warm start, median of 7 | **353 ms** (332–397) | **442 ms** (417–462) |
| Idle memory, physical footprint | **194 MB** median, 191–201 MB over 5 samples (main 44, GPU/utility helper 104, renderer 47) | **150–281 MB** over 4 valid samples (median 251; one sample lost when the app exited): `bun` 45, launcher 1.3, WebKit WebContent 69–139, **WebKit GPU 27–144**, Networking 7 |
| Processes | 4 | 2 + 3 WebKit XPC services |

- Electrobun is much smaller and Electron starts about 90 ms faster. Memory is a wash for this UI: Electron's is steady, while Electrobun's swings with WebKit's GPU process. An earlier run, before the script waited for WebKit helpers to exit, gave 162 MB median for Electrobun (65–389) and 195 for Electron.
- The page is the real web UI with live SSE. In the prototype, the WKWebView opened 6 connections to the engine (page, API, stream); what it rendered couldn't be captured (see "Not verified").

### Feature by feature

| | Electron | Electrobun | Tested here |
|---|---|---|---|
| Menu bar (tray) | `Tray` + `setTitle` (needs an image; empty works) | `new Tray({ title })`, `setTitle`, `setMenu` with `checked`/`enabled` | Both created. The title can't be read back without Accessibility access; the prototype writes it to `status.json`: `"◆ 3"` |
| Notifications | `Notification` with `show`/`click`/`failed` events | `Utils.showNotification` (UNUserNotificationCenter, falls back to the deprecated NSUserNotification). **No click callback**, and no UN delegate (no banners while frontmost) | Electron, from ~/Applications: `show` fired. From /private/tmp: "Notifications are not allowed for this application". Electrobun: refused (`UNErrorDomain 1`) until the nested `bun` was signed with the bundle id inside a sealed ad-hoc bundle (`apps/mac/scripts/sign-adhoc.ts`), then "Notification scheduled successfully" for a fresh bundle id. `co.agentrail.factory` itself stays refused on this Mac: macOS remembers the denial from the earlier unsigned launches (System Settings → Notifications) |
| Notification click | `click` event | Our UN delegate through `bun:ffi` (`shell/src/bun/notification-click.ts`). macOS calls it: `willPresent` was invoked. A thread-safe FFI callback runs later on the JS thread, so it can't read the response or call the completion block (reading the block crashed the app). So the app keeps one notification at a time, and a click opens what that one is about | The click itself was **not** done (no Accessibility access to click) |
| Launch at login | `app.setLoginItemSettings` (SMAppService). `getLoginItemSettings()` → `status: "not-found"` | None. Options: SMAppService's `mainAppService register` through `bun:ffi` (a few lines, like the notification delegate), or a LaunchAgent plist | Read-only call on Electron. Neither registered, since that would change this Mac's login items |
| Deep link (custom scheme) | `CFBundleURLTypes` + `open-url` | `app.urlSchemes` in the config → `CFBundleURLTypes`; `open-url` event | Both delivered `…://runs/r_demo1` **only from ~/Applications**. From /private/tmp, LaunchServices answered "kLSApplicationNotFoundErr" even after `lsregister -f`. The prototype's `agentrail://runs/r_demo921?tab=gates` reached the running app and opened that run's Gates tab |
| The engine | In-process on Electron's Node 24.22.3 (`node:sqlite` loads), `utilityProcess`, or a child process | In-process (the main process *is* Bun) or a child process | Prototype: a supervised child process (below) |
| Signing | `@electron/osx-sign`; hardened runtime with JIT entitlements | `build.mac.codesign`, with `ELECTROBUN_DEVELOPER_ID`; default entitlements `allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation` | Ad hoc only. Electrobun rewrites `Resources/version.json` *after* its `postBuild` hook, so a signature made there breaks ("a sealed resource is missing or invalid"). Our build signs the finished app instead |
| Notarization | `@electron/notarize` (notarytool) | `build.mac.notarize`, with `ELECTROBUN_APPLEID`/`ELECTROBUN_APPLEIDPASS`/`ELECTROBUN_TEAMID` or an App Store Connect API key (`ELECTROBUN_APPLEAPIKEY`, `…ISSUER`, `…KEYPATH`) | Not possible without the owner's account |
| Auto-update | `autoUpdater` (Squirrel.Mac, needs a signed app) or electron-updater (GitHub, S3, any HTTPS) | Built-in `Updater`: `release.baseUrl` on any static HTTPS host, bsdiff delta patches, `update.json`, or a hosted "Managed Deploys" service | Not tested: it needs signed releases and hosting. The prototype sets `updateAuthority: "none"` |
| Telemetry | None by default | "Insights" exists, off unless `insights.appId` is set and enabled | Off |
| License | MIT (+ Chromium's notices, 5.6 MB `LICENSES.chromium.html`) | MIT (npm bootstrap). The downloaded Hutch, launcher, core dylibs, `bspatch` and `zig-zstd` carry no license file | — |
| Maturity | npm since 2012, 1,907 versions, latest 45.5.0 (2026-11-24) | npm since 2024-08-08, 383 versions; 1.x until 2026-05, 2.0.1 on 2026-08-22, latest 2.0.7 (2026-11-20), betas weekly | npm registry only; GitHub issues and stars not read (no github.com API calls) |

### Installing the candidates: what ran and how it was contained

- `electron@45.4.1` has no install script (45.x moved the download to an explicit `install-electron` bin). The spike runs `install.js` itself: it downloads `electron-v45.4.1-darwin-arm64.zip` from GitHub Releases into `$SPIKE_DIR/cache` and checks it against the `checksums.json` shipped in the npm package.
- `electrobun@2.0.7` on npm is a 47 kB, dependency-free bootstrap with no install script. The SDK isn't on npm. On first use the bootstrap downloads Hutch 0.30.0 from `github.com/blackboardsh/electrobun/releases` and checks its length and SHA-256 against the release's `hutch-artifacts.json`. Hutch then downloads Bun 1.4.4 and the Electrobun core and projects the SDK into `shell/.hutch/devkit`. All of it lands in `HUTCH_HOME`, which our scripts set to `apps/mac/.hutch-home` (about 123 MB, git-ignored) instead of `~/.hutch`.
- **Not run:** `electrobun init`, which installs a "global" Hutch with `curl …/install.sh | sh` from `hutch.blackboard.sh`. The project files were written by hand instead (a template was generated once in a scratch directory with the cached Hutch binary, to read its layout).
- Every `bun install` in the spike used `--ignore-scripts`. Nothing was installed globally. These were release-asset downloads from github.com; there were no GitHub API calls.

### The prototype (Electrobun)

`apps/mac/`, run with `bun run --cwd apps/mac dev -- --demo` or built with `bun run --cwd apps/mac build`. See its README.

- **Engine as a supervised sidecar.** The engine runs as a child process, `factory up --port 0` (`src/supervisor.ts`), not inside the app. A crash or leak in the engine can't take down the menu bar, the app can restart it, the SQLite lock has one owner, and the app ships the same binary as the CLI. The supervisor reads the URL from the first line. It restarts with backoff (1 s doubling to 30 s, reset after 60 s up) on the same port, falls back to a free port when that one is taken, kills a start that never says "serving" (20 s), and stops with SIGTERM, then SIGKILL after 5 s. It writes every line to `~/Library/Logs/Agentrail Factory/factory-up.log` (5 MB, one rotation). A pid file lets the next launch stop an engine left behind by a crashed app.
  - Measured: the bundled binary printed "serving" 265 ms after spawn. Quitting the app (SIGTERM to it) logged `engine exited (code 0)` before the app exited.
  - The restart path ran by accident: a second copy of the app (the dev build, then with the same bundle id) killed the installed copy's engine through the shared pid file. The supervisor restarted it on the same port within 1 s. Dev builds now get their own bundle id (`co.agentrail.factory.dev`) and scheme (`agentrail-dev`).
- **Menu bar:** `◆ <count>` of the inbox items that are `mine`, from `GET inbox`, re-read (coalesced, 250 ms) on every event of `GET events`. The stream resumes from the snapshot's `x-factory-event-head` and reconnects with backoff (`src/inbox.ts`).
- **Notifications:** one per snapshot that adds items, or a summary when several arrive together. `--demo` also posts one summary at start, because the demo's live events never add an inbox item. A click opens the run.
- **Deep links:** `agentrail://runs/<run id>[?tab=…]` and `agentrail://inbox` (`src/deep-link.ts`). Scheme name: a URL scheme is first come, first served on macOS (LaunchServices picks one of the claimants), so a generic word like `factory` could hand our run links to someone else's app. `agentrail` is the project's namespace (`@agentrail/*`, `co.agentrail.*`). A link only navigates; it never approves or re-runs anything.
- **The window** is sandboxed (no RPC bridge into the main process). It is limited to the engine's origin by navigation rules, and links that open new windows go to the browser.
- **Size:** 182 MB installed (Bun 85 MB + the `factory` binary 92 MB + the web app and Electrobun's libraries). Our DMG (LZMA) is 62.1 MB; Electrobun's own self-extracting wrapper and DMG are 62.6 MB and 65.9 MB. A stable build takes about 18 s, 11 s of it zstd. Running the engine as bundled JavaScript on the app's own Bun would save about 90 MB, but that Bun is 1.4.4.
- **First launch of Electrobun's wrapper** extracts the real app *in place* in about 5.5 s, replacing the wrapper in `~/Applications`. Our DMG ships the already-extracted, signed app, so that step doesn't happen.
- **Tests:** 37 tests in `apps/mac/test` (supervisor with fake and real processes, inbox count over the real server in-process, SSE parser with a fast-check property, deep links, presentation, log file), under Vitest on Node and `bun test`.

## Decision

**GO WITH CONDITIONS:** Electrobun **2.0.7** (Hutch **0.30.0**; the app's Bun **1.4.4**), with the engine as a supervised `factory up` sidecar (the compiled `factory` binary from `packages/cli`).

It fits the stack rule (TypeScript, Bun main process, no Rust), and it is a third of Electron's size. Every prototype feature works on it today. The two gaps (notification clicks, login item) are small and closable with FFI or upstream. Electron is the fallback if the conditions fail and the owner doesn't want Swift. Conditions, all for Milestone 1c:

1. **Notification clicks:** propose a click event (with the notification's identifier or user info) and a UN delegate upstream in Electrobun. Until then keep our FFI delegate and its one-notification-at-a-time rule. The owner must click one notification on a signed build to confirm it opens the run.
2. **Signing and notarization with the owner's Developer ID:** confirm that Electrobun's own `codesign` + `notarize` produce an app whose nested `bun` may post notifications (we needed `--identifier <bundle id>`), and that the self-extracting wrapper passes Gatekeeper and stays notarized after it rewrites itself. If either fails, sign the extracted app in `scripts/build.ts` (as we do ad hoc) and ship our own DMG.
3. **Launch at login** through SMAppService over `bun:ffi` (or a LaunchAgent), tested on a signed build.
4. **WebKit rendering:** someone checks every screen of apps/web in the app's WKWebView (or Safari), light and dark, since all screenshots so far came from Chromium.
5. **Licenses:** confirm Hutch's license (it is only a build tool), and add Electrobun's MIT notice for the shipped launcher, dylibs, `bspatch` and `zig-zstd`, plus Bun's, to `THIRD_PARTY.md` and an in-app acknowledgements file.
6. **Pin and watch:** keep the exact Electrobun, Hutch and Bun versions in `shell/hutch.config.ts` and `package.json`. Re-run `spike:measure` on each Electrobun upgrade. Move to Swift if a second blocking gap turns up.

**Progress (P1-27, 2026-11-25).**
- Condition 1 is done in code. The FFI delegate routes a click to the latest notification's run: one notification at a time, with the target persisted so a click after a quit relaunches into it. A real click by hand is still unconfirmed.
- Condition 3 is coded behind the `launchAtLogin` setting (never in dev builds) and is untested until the app is signed.
- Condition 4 is done: all 19 screens rendered in the system WKWebView, light and dark, with `--demo` data, with no script or console errors. The findings and screenshots are in [`apps/mac/docs/webkit-check.md`](../../apps/mac/docs/webkit-check.md). Four layout problems were found, and they show in Chromium too.
- The Keychain store for the GitHub App's secrets (`security -i` on stdin) and `factory up --ready-json`/`--parent-pid` (the two Consequences below) are built, and `factory` uses the Keychain on macOS.
- Conditions 2, 5 and 6 are open: 2 needs the owner's Developer ID.

**Progress (2026-12-15).** Condition 2 takes its fallback. A dry run of Electrobun's `codesign` signed the nested `bun` as `bun-<hash>`, the state in which macOS refused notifications, so `scripts/build.ts` signs the extracted app itself, has Apple notarize our own DMG and staples it (`scripts/sign.ts`, formerly `sign-adhoc.ts`). The first Developer ID build was notarized with no issues, and Gatekeeper accepted a quarantined copy of the DMG and the app inside. It stays open until that build posts a notification and a click opens the run.

## Consequences

- apps/mac is an Electrobun project (`apps/mac/shell`) plus runtime-neutral logic (`apps/mac/src`) that the repo's two test runners check. The GUI-only code is about 570 lines in `shell/src/bun/`.
- The app bundles a second copy of Bun inside the Electrobun runtime (85 MB). It ships the engine as the same compiled `factory` binary the CLI ships (ADR-0007), so the app is about 180 MB installed and about 62 MB to download.
- Plan §5.11 "Distribution" stands. Add: the Mac app is Electrobun; a DMG built by `apps/mac/scripts/build.ts`; updates by Electrobun's updater from a static HTTPS feed (to be designed with signing).
- §9 Milestone 1c: Keychain storage for the GitHub App credentials isn't in the prototype. It needs Security.framework over FFI, or `security` CLI calls, decided with condition 3's FFI work.
- `factory up` would be easier to supervise with `--parent-pid` (exit when the app dies) and a machine-readable ready line. Today the supervisor parses `factory up: serving <url>`, and a pid file covers a crashed app.

## Not verified

- **Developer ID signing, notarization, Gatekeeper on a quarantined download, stapling:** there's no Apple Developer account here. Only ad-hoc signing was tested.
- **Auto-update** on either shell: it needs signed builds and a hosted feed.
- **A real click on a notification:** there's no Accessibility access to click. That macOS calls our delegate is verified (its `willPresent` ran); the click path itself isn't.
- **Notification banners on this Mac for `co.agentrail.factory`:** macOS keeps refusing that bundle id after the early unsigned attempts. A fresh bundle id with the same build was allowed. The owner can re-enable it in System Settings → Notifications.
- **What the window and the menu bar look like:** screen capture is refused here ("could not create image from display"), so there are no screenshots in `apps/mac/docs/`. Evidence of the page loading is the 6 connections from WebKit to the engine. The menu-bar title is read from `status.json`.
- **Navigation rules:** the `["^*", "<origin>/*"]` syntax is inferred from Electrobun's API (it's undocumented in the types). Blocking an off-origin navigation wasn't exercised.
- **Launch at login** on either shell (registering it would change this Mac's login items).
- **Memory over hours,** with the full UI open, and with the real (non-demo) engine. Only 15 s idle samples.
- **Intel Macs:** the Electrobun x64 build and Electron x64 weren't built.
- **GitHub issue counts, stars and who uses Electrobun in production:** these weren't read (no github.com API calls). The maturity row uses npm data only.
- **Hutch's license and source:** the archive has none, and `hutch-release.json` names only a git revision.
- **The JSCallback lifetime analysis** (that the response and block may be freed before the callback runs) comes from one crash and Bun's threading model, not from Bun's source.

## Open questions

- Should we contribute the notification click and SMAppService to Electrobun upstream, or keep them as our own FFI module? Upstream is better for everyone, but it puts us on their release schedule.
- One Bun in the bundle instead of two: ship the engine as bundled JavaScript run by the app's Bun once Electrobun's Bun reaches 1.4.5 (−90 MB)? That needs the CLI to bundle cleanly as JavaScript (the CEL Wasm file, the SQLite driver choice).
- Should the menu-bar count be team-wide or "mine"? The app counts `mine`, which in solo mode is everything; the web nav follows its Team/Mine switch.
