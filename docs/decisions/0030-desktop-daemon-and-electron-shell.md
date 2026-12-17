# ADR-0030: Local workspace daemon (`factoryd`) and Electron desktop shell

- **Status:** accepted (go with conditions). Supersedes the prototype shell of [ADR-0010](0010-mac-app.md) for v2
- **Date:** 2026-12-16
- **Task:** Desktop v2 architecture · **Author:** design agent (Claude Opus 5.5), recording the owner's decision for Option A
- **Plan sections:** [docs/architecture-plan.md](../architecture-plan.md) §5.3 (execution), §5.10 (UI), §5.11 (Stack: Runtime, Distribution), §9 (Milestone 1c)
- **Related:** [ADR-0007](0007-runtime.md) (runtime), [ADR-0011](0011-sandbox-egress.md) (sandbox egress), [ADR-0018](0018-coordinator-authority.md) (one writer), [ADR-0022](0022-review-previews-take-control-https-workers.md) (previews, take control), [ADR-0028](0028-runner-distribution.md) (distribution), [ADR-0031](0031-mobile-platform-v2-pairing-and-widgets.md) (mobile, the pairing protocol)

## Question

How should `apps/mac` grow from one window around a system web view into a multi-window agent development environment and Software Factory control plane? It must support persistent terminals, worktree-native Git and pull request work, an editor with inline diff annotations, a Chromium browser preview with Design Mode, parallel agents, searchable session history and QR pairing with a phone.

Two decisions follow from that: **which process owns long-lived state**, and **which shell draws the windows**.

## Options considered

| Option | For | Against |
| ------ | --- | ------- |
| **A. A supervised daemon (`factoryd`) owns all state; Electron draws it** (chosen) | Terminals and agents outlive the window, a shell crash and a shell update. One owner for SQLite. The same daemon runs headless over SSH and answers a paired phone. Chromium gives DevTools Protocol access, WebGL terminals and one rendering engine on macOS, Windows and Linux | A background process to install, update and explain. Electron's minimal shell is 252 MB against 92 MB. Chromium security fixes ride our release cadence |
| B. Keep Electrobun 2.0.7 and add the daemon | Smallest change. Keeps the size advantage and a Bun main process | No DevTools Protocol in the system web view, so no Design Mode. Every native gap in the Evidence below stays ours to patch over FFI. macOS first, with no tested Windows or Linux build here |
| C. Electron with everything in its main process | One process tree and no service to install. The quickest prototype | Quitting or updating the app kills every terminal and agent. The main process is Node, so the engine would run on the fallback runtime. A phone or an SSH client has nothing to attach to when the app is closed |
| D. A native Swift shell | Smallest, with first-class macOS APIs | macOS only. A second UI codebase. Terminal, editor and browser panes would still need web views |

ADR-0010 chose Electrobun because it was a third of Electron's size and its main process was Bun. The second reason goes away here: with the engine in `factoryd`, the shell's runtime no longer matters. The first reason stands, and we accept the cost for what Chromium gives this product.

## Evidence

### Shell measurements

Taken from [ADR-0010](0010-mac-app.md#evidence), not re-run. Host: Apple M4 Pro, macOS 27.2.1, both shells with the same minimal features. Reproduce with `bun run --cwd apps/mac spike:build` and `SPIKE_MEMORY_RUNS=5 bun run --cwd apps/mac spike:measure` ([spike](../../apps/mac/spike)).

| | Electron 45.4.1 | Electrobun 2.0.7 |
| --- | --- | --- |
| Warm start, median of 7 | **353 ms** (332–397) | 442 ms (417–462) |
| Idle memory, physical footprint | **194 MB** median, steady (191–201) | 251 MB median, swinging (150–281) |
| App bundle on disk | 252 MB | **92 MB** |
| Zipped | 129 MB | **42 MB** |

ADR-0010 called memory "a wash". We rely on Electron's being *predictable*, not on its being much lower. Adding the 92 MB `factory` binary to Electron's bundle suggests an app of about **345 MB installed, against 182 MB today**. That is a sum, not a measurement.

### What the prototype works around

| Gap | Where it shows | Electron |
| --- | --- | --- |
| The app's Bun is 1.4.4, below our 1.4.5 floor | [README](../../apps/mac/README.md), ADR-0010 | Not applicable: the daemon is our own Bun 1.4.5 binary |
| No notification-click event, so a UN delegate runs through `bun:ffi` | [`notification-click.ts`](../../apps/mac/shell/src/bun/notification-click.ts) (155 lines) | `Notification` `click` event |
| One notification at a time, because a click can't say which one it was | [`index.ts:706`](../../apps/mac/shell/src/bun/index.ts) | One handler per notification |
| No banner while the app is frontmost | [README, Known limits](../../apps/mac/README.md#known-limits-see-adr-0010) | To confirm on a signed build (condition 1) |
| Sign-in and confirmations are `osascript` dialogs | [`index.ts:565-608`](../../apps/mac/shell/src/bun/index.ts), [`:865-888`](../../apps/mac/shell/src/bun/index.ts) | Our own windows and `dialog` |
| Launch at login through FFI, untested | [`login-item.ts`](../../apps/mac/shell/src/bun/login-item.ts) (81 lines) | [`setLoginItemSettings`](https://www.electronjs.org/docs/latest/api/app#appsetloginitemsettingssettings-macos-windows), including `agentService` for a bundled launch agent |
| Hosted tokens in a plaintext `0600` file | [`index.ts:80`](../../apps/mac/shell/src/bun/index.ts), [`hosted.ts`](../../apps/mac/src/hosted.ts) | [`safeStorage`](https://www.electronjs.org/docs/latest/api/safe-storage), with its key in the Keychain |
| One window; quitting stops the engine | [`index.ts:772-816`](../../apps/mac/shell/src/bun/index.ts), [`:950-962`](../../apps/mac/shell/src/bun/index.ts) | Multiple windows; the daemon keeps running |

### What already exists to build on

- **Worktrees and caches.** [`shared-caches.ts`](../../packages/sandbox/src/shared-caches.ts) clones caches copy-on-write (`cp -cR` on APFS, `--reflink=auto` on Linux) and falls back to a plain copy. It also parses `git worktree list`, measures disk use and prunes stale worktrees, never the main checkout or one bound to an active run.
- **Supervision.** [`supervisor.ts`](../../apps/mac/src/supervisor.ts) has restart with backoff, a ready line and `--parent-pid`. `factory runner service` already manages OS services ([`runner-service.ts`](../../packages/cli/src/runner-service.ts)).
- **Governed sandbox.** The Docker provider runs agents with `--network none` ([`docker.ts:231`](../../packages/sandbox/src/docker.ts)) and reaches only allowlisted proxies over sockets (ADR-0011). The per-run `sfrun_` token is minted by [`registry.ts:212`](../../packages/model-proxy/src/registry.ts).

**New work, with nothing in the repo today:** `@agentrail/daemon`, a PTY layer, a session index, `.factory/worktree.yaml`, and the editor, terminal and browser panes.

### Feasibility probes

Run on 2026-12-16 on macOS arm64 with Bun 1.4.5 and Node 24.22.3.

| Probe | Bun 1.4.5 | Node 24.22.3 |
| --- | --- | --- |
| A child on a PTY at 120×40 | Works: `/dev/ttys003`, `40 120`, exit 0 | No built-in PTY; needs a native module |
| SQLite FTS5 table and `MATCH` query | Works (`bun:sqlite`) | Works (`node:sqlite`) |
| `node:crypto` X25519 agreement | Works | Works |
| `node:crypto` `chacha20-poly1305` | **`Unknown cipher`** | Works |

```sh
bun -e 'let o="";const p=Bun.spawn(["sh","-c","tty; stty size"],{terminal:{cols:120,rows:40,data:(_,d)=>{o+=Buffer.from(d)}}});await p.exited;await Bun.sleep(100);console.log(p.exitCode,JSON.stringify(o))'
bun -e 'const c=require("node:crypto");c.createCipheriv("chacha20-poly1305",Buffer.alloc(32),Buffer.alloc(12),{authTagLength:16})'
```

The cipher gap affects pairing. [ADR-0031](0031-mobile-platform-v2-pairing-and-widgets.md) settles it.

## Decision

**GO WITH CONDITIONS:** build `factoryd` first, then replace the Electrobun shell with Electron as a client of it.

```
 Electron shell (apps/mac)      factory CLI      paired phone (ADR-0031)
        │  0600 Unix socket / named pipe │                 │ end-to-end encrypted
        └───────────────┬────────────────┘                 │
                 ┌──────▼──────────────────────────────────▼──┐
                 │ factoryd: supervisor, API, pairing host    │
                 ├──────────────┬──────────────┬──────────────┤
                 │ engine       │ PTY host     │ session      │
                 │ SQLite,      │ terminals,   │ index        │
                 │ one writer   │ scrollback   │ (FTS5)       │
                 └──────┬───────┴──────┬───────┴──────────────┘
                 governed sandboxes   Direct Local worktrees   SSH / headless runners
```

### 1. `factoryd` owns everything that must outlive a window

Package `@agentrail/daemon`, compiled with Bun. The shell, the CLI and the phone are clients. None of them opens the database, holds a PTY or runs Git.

- **Engine and SQLite.** The daemon is the only writer (ADR-0018). `factory up` on a state directory the daemon holds attaches to it or refuses; it never opens a second writer.
- **PTY host.** A separate child process, so an engine crash or restart doesn't take terminals with it. Each session has a byte-bounded ring buffer for scrollback, idle and activity detection, and any number of attached clients. One client at a time sets the size and types; the others watch until they ask for control.
- **Worktrees.** Create, adopt, list and prune, with the existing copy-on-write caches. `.factory/worktree.yaml` declares setup and teardown hooks and caches.
- **Session Vault.** An FTS5 index of agent session history across harnesses, in its own database file, so it can be deleted or rebuilt without touching the event log.
- **Remote and headless.** The same binary runs over SSH on a remote host. The local daemon forwards to it over the SSH connection and opens no public port. Runner management reuses `factory runner` (ADR-0028).
- **Pairing host.** Terminates the encrypted phone session of ADR-0031.

**What survives what:**

| Event | Terminals and agents |
| --- | --- |
| Window closed, shell quit, shell crash, shell update | Keep running; clients reattach and replay scrollback |
| Engine restart or crash | Terminals keep running; governed runs resume by the engine's existing recovery |
| Daemon update | The new engine starts at once. The old PTY host stays until its last session ends, or the user ends them |
| PTY host crash, logout, reboot | Processes are lost. Scrollback persisted to disk is kept and marked as ended |

Quitting the app leaves the daemon running. The menu bar says so, and offers **Stop AgentRail and all sessions**.

**Local access.** The API listens on a user-only Unix socket (`0600`; a named pipe with a user-only ACL on Windows). The web UI's loopback listener keeps today's Host, Origin and session checks. A handshake carries the protocol version, since the shell and the daemon update separately.

### 2. Electron replaces Electrobun in `apps/mac`

- **Windows.** Multiple windows, with tabs that drag out into their own window. A tab is a view of daemon state, so moving one moves no process.
- **Panes.** `xterm.js` with the WebGL renderer for terminal splits, Monaco for editing and for diffs with inline annotations, and `apps/web` for factory screens. There is still one web UI, not two.
- **Browser preview with Design Mode.** A `WebContentsView` in its own session partition. Through the Chromium DevTools Protocol the user picks an element, in cross-origin frames too, and sends its DOM, computed CSS and a screenshot to an agent.
- **macOS integration.** A menu bar popover (`◆ N`), a global hotkey (`⌥Space` by default, configurable), native notifications with clicks, and launch at login through `SMAppService`. The shell registers as the main app and the daemon as a bundled launch agent.
- **Secrets.** Shell credentials (hosted session tokens and the daemon bearer token held by the shell) go through Electron's `safeStorage`, backed by the OS keychain on macOS, DPAPI on Windows, and Secret Service/KWallet on Linux (in-memory only when no OS secret backend is unlocked). The daemon (`factoryd`) runs outside Electron and cannot call `safeStorage`: on macOS its persisted secrets use the Keychain store via `platformCredentialStore` ([`store.ts`](../../packages/github-app/src/store.ts)), while on Linux and Windows `platformCredentialStore` falls back to an owner-only (`0600` / user-ACL) `fileCredentialStore` under the daemon's `0700` state directory (or stdin-delivered ephemeral bearer tokens when supervised by the shell). If the credential backend or `0700` state directory cannot be initialized safely, the daemon refuses to persist secrets to disk and fails closed.
- **Updates.** Signed updates with binary deltas and a full download as the fallback. Electron's own updater documents a `delta` entry on macOS that goes through the same signature check and falls back to the ZIP ([autoUpdater](https://www.electronjs.org/docs/latest/api/auto-updater)).
- **Desktop widgets.** A small Swift WidgetKit `.appex` for the desktop and Notification Center, sharing the snapshot format of ADR-0031.
- **Windows and Linux** use the same shell and daemon. macOS-only items (widgets, `SMAppService`, the popover) get the platform's equivalent or are left out.

**Every renderer is untrusted.** `contextIsolation` and `sandbox` on, `nodeIntegration` off, and a narrow, typed preload bridge whose messages are validated in the main process. Previewed pages get no preload at all.

### 3. Two execution modes, always badged

| | **Governed Sandbox** (default) | **Direct Local** (bring your own subscription) |
| --- | --- | --- |
| Runs in | The agent sandbox | An isolated worktree on the host, as the user |
| Credentials the agent can reach | A placeholder only. The gateway substitutes the scoped `sfrun_` token outside the sandbox | Whatever the user's account can read, including their agent CLI login |
| Network | Deny by default, allowlisted proxies | Unrestricted |
| Verification | Required, in a fresh `--network=none` verifier | Optional: `factory gate run --base <rev>` |
| Rule of Two | Enforced by architecture | **Not enforced** |
| Can apply or merge through the factory | Yes, after gates and approval | Only by submitting the commit to a governed verification |

- The badge shows on the tab, the run, the menu bar and the phone. It comes from the daemon's record of how the process started, never from the client.
- Starting Direct Local needs an explicit choice per repository. A workflow, a deep link or a phone can't select it, and a run never falls back to it.
- We start the user's own CLI under the user's own login. We don't read, copy, proxy or share its subscription credentials.
- `factory gate run` is offline only with its default `--isolation docker`. `--isolation local` runs gates on the host with no isolation, so the UI must not call that result "offline verified".
- **A worktree isolates files, not privileges.** The UI must not describe Direct Local as sandboxed.
- The existing `factory up --agents --local` flag is *governed*: it uses the sandbox and skips only GitHub. The UI says "Direct Local" in full to avoid confusing the two.

### Conditions

1. **Signed-shell spike before any pane work.** On a Developer ID build: several notifications, each opening its own run; a banner while frontmost; launch at login for the app and the agent; and Gatekeeper on a quarantined download. This closes what ADR-0010 left open.
2. **Persistence test.** Kill the shell, update it, and crash the engine while a terminal streams output. The process must keep its PID and the client must replay without a gap inside the buffer.
3. **PTY twin.** `Bun.spawn`'s terminal is a `Bun.*` API, so it sits in an adapter file with a Node twin, as AGENTS.md requires. Prove the Windows path before promising Windows.
4. **Pruning can't lose human work.** `pruneStaleWorktrees` runs `git worktree remove --force` on worktrees idle for 24 hours ([`shared-caches.ts:391`](../../packages/sandbox/src/shared-caches.ts)). That is safe for disposable run worktrees, not for ones people edit. Before the daemon manages those, pruning must refuse uncommitted, untracked or unpushed work and treat a live PTY as active.
5. **Hooks are code from a repository.** Read `.factory/worktree.yaml` from the trusted base commit, show the commands, and ask once per content digest. In Governed mode hooks run inside the sandbox, never on the host. The file needs a schema under `schemas/`, owned by its own task.
6. **Session Vault privacy.** Local only, `0600`, redacted with the harness's secret guard ([`secrets.ts`](../../packages/harness/src/secrets.ts)) before indexing. Importing another tool's history is opt-in per source and read-only. Retention and "delete everything" ship in the first version.
7. **Design Mode output is untrusted input.** Capture only on a user gesture. Leave out cookies, storage and password values. Pass the result to an agent as quoted data, since a page can contain a prompt injection.
8. **Update pipeline.** Pin an Electron version that has delta updates, and prove delta, fallback and rollback on signed builds. Ship Chromium security releases within a stated number of days, set by the release owner.
9. **Budgets.** Re-run `spike:measure` on the real shell. Record installed size, warm start, and memory with four terminals, one editor and one preview open.
10. **Licenses.** Add Electron, Chromium's notices, Monaco, `xterm.js` and the PTY module to `THIRD_PARTY.md`, and drop the Electrobun and Hutch entry when that shell is removed.

### Order

1. `factoryd` with the engine and socket. The current shell becomes its client.
2. The Electron shell at feature parity, then removal of `apps/mac/shell`.
3. PTY host and terminals, worktrees, Direct Local.
4. Editor and diff annotations, browser preview and Design Mode, Session Vault.
5. Pairing (with ADR-0031), desktop widgets, Windows and Linux.

## Consequences

- **ADR-0010** stays as the record of the prototype and its measurements. Its Electrobun decision no longer applies to v2. Its supervisor, deep-link and inbox logic in `apps/mac/src` is runtime-neutral and carries over. Its FFI modules and `osascript` dialogs are deleted.
- **Architecture plan.** §5.11 "Distribution" and §9 Milestone 1c name Electrobun and a `factory up` sidecar, and need updating to Electron and `factoryd`. The lead owns that edit.
- **An exception to "TypeScript everywhere".** WidgetKit needs Swift. It stays limited to the widget extensions, which read a snapshot and hold no logic.
- **The security model has a second mode.** [docs/security-model.md](../security-model.md) describes only the governed path. It must say plainly that Direct Local is outside the Rule of Two.
- **A persistent service.** Users will see an AgentRail background item in System Settings. Uninstall must remove the launch agent, socket and daemon, and ask about data.
- **Existing installs.** The state directory and the `agentrail://` scheme stay. The hosted session file is imported into `safeStorage` once, then deleted.
- Directory names stay (`apps/mac`) until Windows or Linux ships.

## Not verified

- **Nothing was built for this ADR.** It records a decision, the prototype's evidence and the four probes above.
- **The shell numbers are for a minimal shell** on one Mac, from 2026-11-25, with Electron 45.4.1. Editor, terminals and extra windows will raise memory.
- **Which Electron release introduced macOS delta updates.** The current docs describe them. We haven't checked 45.4.1 or built a patch.
- **A bundled `.appex` in an Electron app:** nested signing, its App Group and notarization.
- **PTYs** on Windows and Linux, under sustained output, or across a daemon upgrade.
- **`safeStorage` on Linux.** Without a secret store it falls back to `basic_text`, which is not protection. The shell must detect that and refuse to persist tokens.
- **`⌥Space`** may already be taken by another app or an input method.
- **Vendor terms** for running a subscription CLI under a third-party interface. The owner must confirm them per vendor before Direct Local ships.

**What would change the decision:** condition 1 failing on a signed build, or condition 9 showing memory that a laptop can't spare beside running agents. The daemon stands either way, since it doesn't depend on the shell.

## Open questions

- Is `factoryd` its own binary, or an entry point of the one `factory` binary from ADR-0028? One binary avoids shipping a second 85 MB Bun runtime. The recommendation is one binary with a `factoryd` entry point.
- Is scrollback persisted to disk by default? It helps after a reboot, and it can hold secrets that were printed to the terminal.
- How long does an old PTY host stay after a daemon update before the app asks the user to end its sessions?
- Does Direct Local need an admin switch, so a team policy (ADR-0019) can turn it off?
