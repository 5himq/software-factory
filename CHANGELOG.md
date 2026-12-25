# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## 0.5.0 — 2026-12-24

This release adds Aider and Goose agent harnesses, Forgejo and GitLab support in `factory up --agents`, first-class Ollama, OpenAI-compatible, and Gemini model-proxy upstreams, `factory completion` and `factory import-symphony`, gate stages without inputs, a `resolve_gate` UI, forge-neutral workflow effects, and a wide set of security, Windows, and workflow state-machine fixes.

### Added

- Add Aider (#188) and Goose (#187) agent harness drivers and mappers.
- Wire Forgejo effectors (#171) and initial GitLab forge support (#169) into `factory up --agents`.
- Recognise open and merge effects from any forge in the workflow engine (#166), and add GitHub review, label, and workflow-run approval effectors (#401).
- Add first-class `ollama` and `openai-compatible` (#354) and `gemini` (#196) upstreams in `@agentrail/model-proxy`.
- Add `factory completion <bash|zsh|fish>` shell completions (#163), `factory import-symphony` (#145), and dependency setup / devcontainer warnings in `factory init` (#224).
- Add the `resolve_gate` web UI and fix solo-mode deadlocks on inconclusive `soft_mandatory` gates (#423).
- Run gate stages without an input and publish their outputs (#407), evaluate `when` CEL expressions on `github.pull_request` intake sources (#393), and start runs for newly opened issues with role `none` (#395).
- Surface hosted sign-in in the macOS sidebar, menu-bar popover, and app menu (#314).
- Add digest-pinned starter verifier Dockerfiles for Java and Ruby (#209), plus offline Trivy (#144), Semgrep (#141), dependency license (#320), and GitLab CI (#189) gate examples.

### Changed

- Batch `.factory/` tree reads (#262) and change file reads (#357) through a single `git cat-file --batch` invocation, read a single projection row for run views and active lists (#289), skip finished runs before copying inbox summaries (#287), and keep `Scope:` splitting linear (#308).
- Show validation suggestions in `factory validate` human output (#138), and gate the mobile App Group entitlement and widget bridge behind `APP_IOS_WIDGETS` (#311).

### Fixed

- Preserve terminal workflow states across duplicate or late deliveries: completed merges (#232, #243), effects (#280), approvals (#274, #279), answers (#275), failed previews (#277), canceled timers (#240), and recorded stage plans (#286), and re-arm approval reminders after the last listed one fires (#300).
- Close `factory up --local` gaps for cron, CODEOWNERS, and comment/revert (#392), keep one timer handle per coordinator loop in `factory up --agents` (#288), reject nonexistent findings dates (#359) and unmatched simulate scenario names (#397), skip names from other files when validating a single file (#302), and name remote-less repos from any subdirectory in `factory gate run --base` (#248).
- Read fork PR diffs and head files from the base repository (#391), account streaming and cached usage from local OpenAI-compatible servers (#242), and settle non-SSE read errors, post-body client drops, and keep-alive listeners in `@agentrail/model-proxy` (#291).
- Explicitly reject local isolation on Windows with a recommendation to use Docker or WSL (#256), and fix Windows compatibility across directory `fsync` in CLI/sync (#273) and intake stores (#297), GitHub App credential store paths (#290), workspace import checks (#244), and `.gitattributes` LF line endings (#255).
- Fix CEL integer parameter typing (#260), isolate invalid agent JSON artifact fields from failing unrelated CEL expressions (#272), handle escaped range endpoints (#281) and inline `{a,b}` brace globs (#293) in gate scopes, stop retention sweeper loops on cycling cursors (#284), preserve hyphenated prerelease identifiers in semver comparison (#282), turn throwing harness spawns into failed turns (#285), and split long USTAR tar paths at valid prefix boundaries in `runner-native` (#250).
- Fix macOS daemon supervisor stop/restart races (#246), GitHub App loopback `afterSend` on mid-handler disconnects (#269), Linear client mid-body abort propagation (#296), Teams lowercase `serviceurl` claim parsing (#252), and web duration rounding (#265).

### Security

- Re-derive gate clearance from recorded pass results instead of trusting the pass outcome (#192).
- Harden Kubernetes workload pod templates (#323), run the Desktop preview gateway as non-root (#322), and add default-deny egress network policies to the runner deployment examples (#321).
- Enforce the `__Host-` cookie prefix and add web session listing and revocation in hosted mode (#222), and harden macOS hosted browser cookie login/logout and palette switching (#317).
- Keep the enrollment token off the child process `argv` (#258), pin published installers to a staged release rather than mutable `latest` (#294), and redact credentials before truncating scanned Session Vault titles (#245).
- Bound judge proxy (#298) and MCP gateway probe (#249) response reads, count directories and failed `lstat`s toward `dirSizeBytes` bounds (#283), and prevent prototype collisions and malformed `$ref` errors in CEL declarations (#295).

## 0.4.0 — 2026-12-17

This release introduces the local `factory daemon` (`@agentrail/daemon`), desktop `/workspace` IDE and macOS Electron shell, mobile v2 parity with iOS widgets and Live Activities, end-to-end encrypted QR desktop pairing, Rust stack detection in `factory init`, and a batch of security and reliability fixes across verification, installers, forges, hosted mode, and the workflow engine.

### Added

- Add `factory daemon` (`@agentrail/daemon`) with a persistent PTY multiplexer, git worktree manager, Session Vault search, and single-use QR pairing host (#193).
- Add X25519/AES-256-GCM end-to-end encrypted pairing and ciphertext-only relay broker in `@agentrail/relay` (#193).
- Add the `/workspace` desktop IDE route in the web app with split-pane layout, worktree sidebar, hybrid terminal/chat pane, code/diff pane with inline diff comments, multi-agent compare, Browser Preview and Design Mode, Fleet Launcher, Session Vault search, and Skills/Hooks/Plugin Studio (#193).
- Accept, validate, and persist inline `diffComments` on `decide` and `guide` actions across the server, workflow, and SDK (#193).
- Add the macOS Electron desktop shell (multi-window manager, menu-bar popover, Keychain store, daemon/updater controllers) and macOS Notification Center WidgetKit target (#193).
- Overhaul the mobile app with a 5-tab Apple HIG navigation shell, unified Live Sessions with QR pairing and ANSI terminal, multi-tab Run Detail with inline diff/plan comments, Insights/Budgets/Benchmarks/Workflows/Runners views, iOS WidgetKit widgets and Dynamic Island Live Activities (with APNs push driver and hosted widget/Live Activity APIs), and in-app Delete Account (#193).
- Add `@agentrail/design-tokens` with shared palette, typography, and layout tokens plus Swift/CSS generators (#193).
- Detect Rust (Cargo) stacks in `factory init` (#213).
- Support multi-segment model IDs in `@agentrail/model-proxy` (#191).
- Show a static landing page to logged-out visitors in the web app (#203).

### Changed

- Price namespaced models in `@agentrail/model-proxy` by their resolved route rather than guessing (#193).
- Pin dependency ranges, align Go toolchain versions, and add a non-root `USER` to starter verifier images (#229).

### Fixed

- Allow direct execution on every runner in `factory gate run --isolation local` (#186).
- Resolve script paths with `fileURLToPath` instead of `URL.pathname` for Windows and encoded path safety (#162).
- Return `inconclusive` from intent scope gates when the scope comes from the PR body (#158).
- Fence hosted sink calls with the currently resolved generation (#218).
- Attach the workflow scheduler's stop listener once rather than once per idle poll (#219).
- Clamp execution gate timeouts to the maximum value a timer can hold (#220).
- Protect dirty git worktrees from automatic stale pruning (#193).
- Look up pending hosted device logins by user-code hash (#241), map expired device codes on the web device preview route, and omit the request body on device preview GET (#217).
- Handle unavailable review previews gracefully, expose Config Studio in web navigation, and forward `previewGatewayImage` from `factory up` (#278).

### Security

- Verify release provenance attestations before installing (#223).
- Carry a full 128-bit verification pass key instead of 48 bits (#150).
- Keep the runner device code out of the approval URL to prevent device-approval phishing (#217).
- Verify Bitbucket source-branch restrictions before merging (#167).
- Harden hosted mobile SSO binding, constant-time digest comparisons, device user-codes, and approval throttling (#165).
- Key solo-mode GitHub review identities by numeric user ID instead of mutable login (#164).
- Harden hosted Live Activities and authorization, daemon state locks and caches, Electron transport/lifecycle, web Design Mode, and mobile ANSI/privacy redaction (#193).

## 0.3.0 — 2026-12-16

All proprietary affectUI Pro UI restrictions are gone: the repository now ships under OSI-approved open-source licenses (Apache-2.0, with MIT and permissive third-party notices in `THIRD_PARTY.md`). This release also adds `factory doctor`, broadens stack detection in `factory init`, and closes a set of security findings in merging, gates, the GitHub Action and hosted mode.

### Added

- Run `factory doctor` for preflight diagnostics of the local toolchain and setup (#152).
- Detect JVM (Maven, Gradle) and Ruby (Bundler) projects in `factory init` (#137).
- Ship a starter offline verifier Dockerfile for Rust projects with the GitHub Action (#143).
- Use Agentrail simulation verdicts as Factory gates (#90).
- Support operator-configured PostHog session replay for hosted deployments (enabled via project token) (#88).
- Prepare TestFlight, Android APK and notarized Mac release builds (#161).
- Walk new contributors through their first pull request in the contributing guide (#142).
- Add SEO metadata, Open Graph tags, `robots.txt`, a sitemap and `llms.txt` to the web app (#139).
- Add `.github/CODEOWNERS` and link the live interactive browser demo from the README (#185).

### Changed

- Replace the 14 affectUI Pro UI components with our own clean-room Apache-2.0 implementations, removing all non-OSI affectUI Pro restrictions while retaining MIT/permissive notices in `THIRD_PARTY.md` (#184).
- Route OpenCode and Pi by model provider (`openai/*` goes to `/openai/v1`) and normalize a trailing `/v1` on upstream proxy URLs (#183).
- Reject gate flags that the selected mode would silently ignore (#78, #108).
- Leave out frozen-lockfile installs when the repository has no lockfile (#80, #84, #106).
- Enforce the JSONL line limit in UTF-8 bytes rather than characters (#83, #107).
- Document the Phase 4 operator commands in `factory --help` (#185).

### Security

- Recheck the live GitHub review quorum before merging or enqueuing, so a dismissed review blocks the merge. Ambiguous legacy votes are invalidated and merge resumption is cleared on rework (#113, #182).
- Read `.factory/` from the base revision in a local `factory gate run --base` (#153).
- Pin Docker base images by digest and drop `curl | bash` from `Dockerfile.runner` (#155).
- Key cached gate results by the digest of the runner environment they ran in (#154).
- Enforce multiset equality for workflow bindings and check `simpleApprovalPolicies` (#156).
- Send HSTS on HTTPS responses and require Secure cookies in production (#157).
- Refuse Docker disk quotas that the containerd image store would ignore (#159).
- Scrub runner credentials from the preisolated agent environment (#109).
- Harden the GitHub Action under `pull_request_target`, stop persisting checkout credentials, and pass the config fetch token through the environment rather than argv or git config (#111).
- Throttle hosted web login and registration, equalize unknown-account timing, and reject malformed stored password hashes (#110).
- Enforce restricted-content authorization in hosted forwarding (#140).
- Render external links in the web app only for `http` and `https` URLs (#151).
- Remove backtracking regexes from CODEOWNERS matching (#149), SCIM filters and authorization header redaction (#120).

## 0.2.1 — 2026-12-13

This is the first public release. The 0.2.0 build stopped during Windows packaging, before any release was published. This version fixes Windows archive checks and adds a native Windows build and smoke test to pull request CI.

### Added

- Package the `factory` command as `agentrail-factory` for npm. The runner setup uses a locally installed CLI or locally built image. Containers can exchange a single-use enrollment token and reuse the saved credential on restart.
- Run local secret scans with a checksum-verified Gitleaks executable selected by `FACTORY_GITLEAKS_PATH`.
- Ship dependency notices with standalone archives, npm platform packages and the runner image.
- Run one coordinator with workers on peer machines. Maintainers and admins can browse a read-only replica on their own machine, even when offline. The replica banner shows how stale the copy is.
- Add people to a team directory, assign roles and groups, and bind provider identities. Use role-based and CODEOWNERS approvals with separation of duties across channels.
- Start work from Slack commands, Linear assignments, Sentry alerts and PagerDuty incidents. Send Slack approval cards, mobile web push and signed outbound webhooks. Receive push intake directly or through the webhook relay.
- Keep upstream credentials at the coordinator. Give attempts scoped access through the git, model and MCP gateways. Connect MCP servers through OAuth, and use the coordinator's local Factory MCP endpoint to bring work from your own agent into the same verification gates.
- Use fanout to select among parallel attempts or integrate partitioned changes and rerun gates. Spawn child work with dependencies. OpenCode and Pi have recorded-run coverage.
- Give agents scoped context packs and intent briefings, and reserve paths for concurrent work. Resolve locked task profiles from a git catalog at the coordinator.
- Set team policy floors and enforce workflow, repository and group budgets at admission. A team-wide cap is optional. Filter Insights by group to see acceptance and cost trends.
- Open a preview while an attempt is live. Join a running session to watch it and send guidance.
- Read the weekly findings report in the Inbox. It looks for recurring problems in the run ledger, such as flaky tests and repeated gate failures.

### Changed

- The coordinator keeps a commit journal and resumes pending work on restart. Worker leases have a hard cap, and leases holding path reservations end at the last confirmed reservation deadline. Ambiguous external effects can block as `outcome_unknown`. Review the named effect before retrying it individually. Bulk Retry skips those runs.
- In team mode, override rights come from the directory's permissions. Requesters withdraw their own requests. Approvers send review guidance through GitHub. Team initialization requires the owner's numeric GitHub account ID. Infrastructure waits belong to the directory owner.
- Local ledger and replay tools read the bound store directly. `factory findings` and `factory replay` refuse a store held by a running coordinator.
- A missing or damaged model lease ledger stops remote model tokens until the ledger is recovered. A saved proxy port in use elsewhere blocks startup while live tokens still depend on it.
- Browser-based MCP sign-in runs on the coordinator host. Use device flow from another machine when available. An MCP run needs a Docker-capable pool and worker, waits when preflight cannot reach the gateway, and loses its current MCP session if the coordinator restarts. A worker offering MCP also needs OpenSSL.
- Factory MCP sessions are loopback-only. A session with `work.claim` holds its run, and a finished run's session token is refused. Use `factory mcp session --run <id> --write <path>` to create a private client configuration.
- Intake rejects forged deliveries and refuses shared signing secrets at startup. Linear polling overlaps by five minutes. New webhook destinations start at the head of the log. Failed webhook deliveries retry with capped backoff for a day, then dead-letter. Slack account linking asks for a second confirmation. A tap refused during shutdown can be redelivered.
- Startup sweeps pending work before accepting input. Shutdown stops mutations before draining.
- Fanout rejects overlapping partitions at compile time. Human selection keeps one branch. Fanout records merge statistics and reports them as unknown when the diff exceeds 1 MiB. Guidance reaches all running branches, and a cancelled branch's pushes are evidence only. Agent-written context is marked line by line. Seeds and related records follow scope and `include`.
- Budget admission is on in solo and team mode. The configuration from `factory init` sets a $50 daily limit. A refused run appears as `budget_exceeded` with the reason. The owner of the budget window can override it with a reason.
- On a team coordinator, policy edits with `factory team policy set` require `--expect <version>`. Runs pin their policy at compile time. A built-in workflow refused by policy is left out, and a stage without a model is checked against the harness default. Each required gate kind must have a result on the exact change. Guarded effects require human approval, and `never_auto` paths are checked on every bound change.
- Preview access ends with the attempt's lease. The preview gate checks the request host and strips the factory cookie. Local sandbox previews are solo-only, and Docker previews need the pinned gateway image already present. Workers accept plain HTTP relay and model proxy URLs only on loopback.
- A spawn child is created from its parent's plan, and the `spawn:` deduplication prefix is reserved for spawn. The old `params.paths`, `params.seeds` and `params.contextSeeds` keys are removed.

### Security

- Reject requests for a workspace that no longer matches the active workspace. Verify runner changes independently before approval and honor dismissed GitHub reviews.
- Upstream credentials stay at the coordinator. Workers and sandboxes use scoped grants. The secret guard redacts keys and values, including Slack, Linear and Tailscale credential shapes.
- Forged intake and unauthorized approvals are refused server-side. Full replicas contain restricted data and are reserved for maintainers and admins.

### Known limitations

- macOS preview binaries use ad hoc signatures. Developer ID signing, notarization and Windows Authenticode are pending.
- One coordinator writes for the team. There is no standby, promotion or handoff. If its machine goes away, the team waits for it to return with its store. Replicas can browse their last synced copy. Restoring a coordinator from a backup is unsupported. Replicas stop on a restored store, and effects after the backup may run again.
- A lookup effect can duplicate if the provider commits the first call more than two minutes after the factory lost track of it. If the outcome cannot be settled, a person reviews the block. Notifications are delivered at least once.
- Workers connect over a Unix socket or factory-net on a tailnet. HTTPS peer transport serves replica sync and enrolment only. Start factory-net separately.
- The relay can read delivery bodies. A delivery evicted before the coordinator pulls it is lost and recorded as lost. The relay's timestamps are untrusted.
- Slack and Linear requesters need directory accounts. Privileged GitHub and tailnet bindings need stable provider IDs. An unbound GitHub requester's approvals that exclude the requester must be decided on GitHub.
- Joining means watching and sending guidance. Taking over a sandbox, and previews during approval review, aren't part of 0.2.1. Tailnet policy must allow access to the worker's preview ports.

### Upgrade notes

- Drain active runs before upgrading. On first coordinator start, a 0.1 store migrates in one transaction. Its events, command receipts and pending outbox and timer entries become a replication baseline. Replicas wait for the whole baseline before serving it. The budget book rebuilds from the log once. Runs created before group attribution contribute to the other applicable windows. Pending lookup effects from 0.1 follow the same ambiguity wait before redelivery.
- Keep the coordinator's installation ID with your operational records, separately from the state directory. Losing that ID locks the coordinator out of its team store. There is no rebind command. See [ADR-0018](docs/decisions/0018-coordinator-authority.md) and the [upgrade runbook](docs/runbooks/upgrade.md).
- Stores from early, unpublished 0.2 development builds have three upgrade limits. A restored model account can retain its original scope. An old path-backed lease can outlive its reservation until renewal. A run missing its producer map can resolve an equal-content producer reference using the old lookup and differ on replay.

### Not yet verified against live services

These paths pass on recorded fixtures, fakes and local Docker, but haven't yet been run end to end against the real services.

- The full issue-to-PR workflow with a real GitHub App and a real model. Two machines on a real tailnet, including remote Docker, worker loss and coordinator restart, offline replica browsing and identity in the web app.
- Slack cards, commands and linking, Linear app assignments and sessions, real Sentry and PagerDuty deliveries, signed outbound webhooks on a public HTTPS receiver, and web push on a phone. iOS needs the app installed from HTTPS.
- MCP with a real OAuth server and hosted client metadata (CIMD) through PKCE, filtered tools, remote Docker and the local Factory MCP claim and submit flow. Linux Docker and the real worker egress path. OpenCode and Pi against their live harnesses.
- Live fanout of three, spawn with dependencies, a git catalog profile, previews and guidance on two tailnet machines, concurrent group-budget admission and the weekly report. A four-week team pilot, following the [pilot guide](docs/design-partners.md).

## 0.1.0 development history (never published)

### Added

- Run verification gates on pull requests from people or agents. Run them locally with a Docker verifier or in GitHub Actions and post an evidence card as a GitHub check.
- Start the coordinator and web app with `factory up`. Browse runs, gates, timelines, traces, approval requests, and acceptance and cost trends in Insights.
- Use `factory init` to detect project commands and write factory configuration. Validate it, inspect the execution plan, simulate a workflow, or replay a recorded run.
- Turn a labelled GitHub issue, a schedule, or a work item from the web app into a workflow run. Run Claude Code in Docker or Codex over SSH, open a draft PR, and review before merging.
- Set per-run budgets and see estimated costs before starting work.

### Security

- Verification and human approval bind to the exact change that will be applied. A change to the commit requires a fresh review.
- Docker agent sandboxes use an egress gateway. The model proxy uses per-run tokens, and the git proxy restricts writes to the run's branch.
- Gates check required checks, test commands, changes to protected files, diff size and secrets. The local red-team suite exercises the boundaries with recorded fixtures.

### Known limitations

- macOS binaries are signed ad hoc. Notarization is pending, so downloaded archives need `xattr -d com.apple.quarantine` before extraction.
- Native Linux and rootless Docker or Podman are lightly tested.
- No live model run has been recorded yet.
- The daily budget (`budgets.daily` in `factory.yaml`) is recorded but not enforced; per-run limits are. Budget admission comes in 0.2.0.
- In solo mode nobody can waive a gate or settle an inconclusive one on your own issue: only the owner may waive, and separation of duties refuses the owner as requester. Guide the agent, re-run the gate, or cancel instead.
