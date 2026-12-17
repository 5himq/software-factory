# ADR-0031: Mobile platform v2: brand design system, wider Bearer scope, encrypted QR pairing, iOS widgets and App Store compliance

- **Status:** accepted (go with conditions). Revises the Bearer allowlist of [ADR-0025](0025-mobile-apps.md)
- **Date:** 2026-12-16
- **Task:** Mobile v2 architecture · **Author:** design agent (Claude Opus 5.5), recording the owner's decisions
- **Plan sections:** [docs/mobile/plan.md](../mobile/plan.md) §§1, 3–4; [docs/architecture-plan.md](../architecture-plan.md) §5.6 (identity), §5.10 (UI)
- **Related:** [ADR-0015](0015-users-roles-identity.md) (roles), [ADR-0017](0017-webhook-relay.md) (relay), [ADR-0022](0022-review-previews-take-control-https-workers.md) (previews, take control), [ADR-0030](0030-desktop-daemon-and-electron-shell.md) (`factoryd`)

## Question

How should `apps/mobile` grow from a two-tab hosted approval companion into a full Software Factory and live-session client for iOS, iPadOS and Android? It should add Home Screen and Lock Screen widgets, Live Activities and pairing with a local desktop, keep the Rule of Two, follow Apple's Human Interface Guidelines and pass App Store review.

## Options considered

| Choice | For | Against |
| --- | --- | --- |
| **Extend the Expo app with native Swift extension targets** (chosen) | Keeps the client, tests, SDK and session model of ADR-0025. Swift is limited to widgets and Live Activities | Two languages. Extensions have their own signing, entitlements and memory limits |
| Rewrite in SwiftUI and Kotlin | The most native result | Two implementations of approval friction, token rotation and stream recovery. ADR-0025 rejected this for the same reason |
| **Widen the Bearer scope with an explicit route list** (chosen) | Each route is a reviewed decision. Unknown routes still get 403 | The list must be kept in step with the API |
| Give device sessions the same scope as the web | No list to maintain | A lost phone could manage credentials, members and repositories |
| **QR pairing with end-to-end encryption, direct or relayed** (chosen) | No account needed for a local factory. The QR carries the key, so a relay can't impersonate the desktop | A protocol to review. Local-network permission on iOS |
| Reach the desktop over the user's tailnet only | Encrypted and simple | Every user needs a VPN on the phone |
| A relay that terminates TLS | Simple clients | The relay operator could read code, prompts and terminals |
| **A snapshot file plus a read-only widget token** (chosen) | The widget can't act, and holds no session credential | A second token type and endpoint |
| Share the session tokens with the widget | No new endpoint | A widget extension could approve changes. Two processes would race on refresh rotation |

## Evidence

Read at commit `ba20fd71`. Probes ran on 2026-12-16 on macOS arm64.

### The app today

- Two tabs, **Inbox** and **Settings**, with tab icons turned off ([`(tabs)/_layout.tsx`](<../../apps/mobile/app/(tabs)/_layout.tsx>)).
- Its own palette, not the brand's. [`theme.ts:3-37`](../../apps/mobile/src/ui/theme.ts) uses a teal accent (`#075B66` light, `#83DDDB` dark) on `#F2F5F8` and `#101820`, with system fonts. [`tokens.css`](../../apps/web/src/styles/tokens.css) uses Ink Navy `#101A38` on Page Fog `#F4F6F8`, and `#000000` with `#0A0A0A` panels in dark mode.
- [`app.config.ts`](../../apps/mobile/app.config.ts) has no tablet support, widget target, App Group or camera permission. It declares `CA92.1` and `C617.1`.

### The Bearer scope is enforced in several places

Changing `bearerAllowed()` alone would not open a single new action:

| Layer | Today |
| --- | --- |
| [`mobile-auth.ts:368-385`](../../apps/hosted/src/mobile-auth.ts) `bearerAllowed()` | `GET`/`HEAD` on `/api/v0/*`; `POST` only on run actions and session or push routes |
| [`index.ts:569-584`](../../apps/hosted/src/index.ts) role gate | `POST` only on work items, estimate, two config checks and run actions; reviewers only on run actions |
| [`index.ts:585-587`](../../apps/hosted/src/index.ts) | Bearer actions other than `decide` get 403 |
| [`coordinator.ts:915`](../../apps/hosted/src/coordinator.ts) | `mobile_push` actions other than `decide` are refused |
| [`coordinator.ts:1007-1064`](../../apps/hosted/src/coordinator.ts) | Hosted implements `decide`, `cancel`, `guide` (not live) and `rerun_gate`. **`answer`, `retry`, `waive_gate`, `resolve_gate` and `revert` get `not_applicable` even from the web** |
| [`runtime.ts:113-137`](../../apps/hosted/src/runtime.ts) | Hosted mounts no preview, session-control or context routes, and gives `resources` no repository, so a prune answers 404 |

- **Idempotency is optional today.** A missing `Idempotency-Key` becomes a random one for actions ([`app.ts:928`](../../packages/server/src/app.ts)) and a title-based key for work items ([`app.ts:1011-1015`](../../packages/server/src/app.ts)).
- `diffComments` doesn't exist. `decide` has `comments` for lines of a *plan* ([`api.ts:250-260`](../../packages/contracts/src/api.ts)).
- **To keep:** mixed Bearer and cookie requests get 400 ([`index.ts:411-416`](../../apps/hosted/src/index.ts)), refresh replay revokes the family ([`mobile-auth.ts`](../../apps/hosted/src/mobile-auth.ts)), and the server sets the channel ([`index.ts:597-601`](../../apps/hosted/src/index.ts)).

### The relay is a webhook spool, not a tunnel

[`packages/relay`](../../packages/relay/README.md) stores webhook deliveries of at most 1 MiB for a coordinator to pull. It has no two-way stream. Its hosted mode handles plaintext, and its customer mode seals with HPKE (X25519, AES-256-GCM). ADR-0017 also records that our first end-to-end claim was false, because the relay saw the plaintext before it was sealed. Pairing needs a **new** relay mode where only the two endpoints ever seal or open.

### Cryptography and contrast

| Probe | Bun 1.4.5 | Node 24.22.3 |
| --- | --- | --- |
| `node:crypto` X25519 | Works | Works |
| `node:crypto` ChaCha20-Poly1305 | **`Unknown cipher`** | Works |
| `@noble/ciphers` 2.5.0 (JavaScript, MIT), 64 KiB messages | Works, about 315 MB/s | Works, about 439 MB/s; output identical to Node's native cipher |

React Native has no `node:crypto`, so the phone needs a JavaScript or native library too. React Native's Hermes engine wasn't measured.

WCAG contrast of the brand tokens, computed from `tokens.css`:

| Pair | Ratio | Pair | Ratio |
| --- | --- | --- | --- |
| Ink on Page Fog | 17.1 | Dark ink on black | 17.9 |
| Muted text on Page Fog | 6.0 | Dark muted on `#0A0A0A` | 7.7 |
| White on Ink Navy | 17.1 | Dark primary label | 12.0 |
| Danger on its soft fill (lowest) | **4.7** | Dark danger on `#0A0A0A` | 6.6 |

All pass AA (4.5) for body text.

### Apple's rules

Read from the [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) (last updated 2026-10-16) and Apple's developer documentation:

- Remote desktop clients are covered by **4.2.7** (there is no current 2.7). An app that mirrors specific software may connect only to a user-owned computer **on a local, LAN-based network**.
- Live Activity data, static and dynamic together, is limited to **4 KB**. An activity runs for at most **eight hours**, then can stay on the Lock Screen for four more ([ActivityKit](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities)).
- A widget people look at often typically gets **40 to 70 refreshes a day** ([WidgetKit](https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date)).
- On a locked device, widget buttons do nothing until the person unlocks it ([WidgetKit](https://developer.apple.com/documentation/widgetkit/adding-interactivity-to-widgets-and-live-activities)).

## Decision

**GO WITH CONDITIONS** on the six parts below.

### 1. One design system: `@agentrail/design-tokens`

- The package holds the tokens as typed data and generates the CSS variables, the React Native theme and a Swift file for the widgets. CI fails when a generated file is out of date.
- **Light:** Ink Navy `#101A38` actions on Page Fog `#F4F6F8`. **Dark:** true black `#000000` with `#0A0A0A` panels. Status colors keep their web meanings, and color is never the only signal.
- **Type:** Chakra Petch for titles and labels, Outfit for body text, JetBrains Mono for code and IDs. The fonts ship in the app, so nothing loads from the network. The web's font packages contain `.woff2` files; the app needs TTF or OTF files, with entries in `THIRD_PARTY.md`.
- **Platform chrome stays native.** On iOS: Liquid Glass bars, SF Symbols, form sheets, haptics and a split view on iPad. Brand color goes on content and primary actions, not on system bars. SF Symbols are licensed for Apple platforms only, so Android uses its own icon set.
- **Accessibility:** layouts work with Dynamic Type up to AX3, and text above that is capped, never clipped. VoiceOver labels, Reduce Motion, Reduce Transparency and 44 pt targets are release checks.

### 2. A wider, still explicit, Bearer scope

This table replaces the last row of ADR-0025's allowlist. Everything not listed there or here still gets 403, including credentials, repositories, members, governance and configuration writes.

| Route (`POST`) | Lowest role | Where it works |
| --- | --- | --- |
| `/api/v0/work-items`, `/api/v0/estimate` | maintainer | Hosted and paired |
| `/api/v0/runs/:id/actions`: `decide` | reviewer, and eligible for that approval | Hosted and paired |
| …`guide`, `answer`, `retry`, `cancel`, `rerun_gate` | maintainer | Paired. Hosted once its coordinator implements each kind |
| …`waive_gate`, `resolve_gate`, `revert` | maintainer, plus the existing override policy | As above |
| `/api/v0/runs/:id/previews`, and `DELETE …/:reviewId` | maintainer | Where the server mounts them |
| `/api/v0/runs/:id/session/control` and `/commands`, `/heartbeat`, `/release` | maintainer and a steerer of the run | Where the server mounts them |
| `/api/v0/context`, `/api/v0/context/:id` | per the context permission mapping | Where the server mounts them |
| `/api/v0/resources/prune` | `nodes.manage` or `team_policy.manage` | Paired only. Hosted has no repository to prune |
| `DELETE /api/hosted/mobile/account` | authenticated account owner (Bearer device session + email confirmation + password when set) | Hosted (self-service account deletion; Guideline 5.1.1(v)) |

**Rules for every call in the table:**

1. **Every layer in the Evidence table changes together**, with one shared route table and a test that walks it. A route opened in one layer and closed in another is a bug.
2. **`Idempotency-Key` is required.** A Bearer `POST` without one gets 400. The server no longer invents a key for Bearer calls. Preview and control bodies that carry their own `key` must match the header.
3. **The server sets `channel: "mobile_push"`** on every Bearer action, and a client's own claim is ignored. The same holds on `factoryd` for a paired phone.
4. **High-risk and unclassified runs stay web-only**, as in ADR-0025. The rule now covers `waive_gate`, `resolve_gate` and `revert` as well as `decide`. Otherwise a phone could waive the gate that makes a high-risk change unsafe. Changing this default needs its own ADR.
5. **Medium risk** still needs the current diff opened first, for waivers and gate decisions too.
6. **Unchanged:** a Bearer token with any hosted cookie gets 400. Reuse of a spent refresh token revokes the device family.

**Inline diff comments.** `decide` and `guide` gain an optional `diffComments[]`: path, side, line or range, body, and the `artifactHash` the person was looking at. The server refuses comments on a stale hash, caps their number and size, and passes them to the agent as quoted data. This is an additive change to `packages/contracts/src/api.ts`, which its owning task makes.

### 3. Signing in and deleting an account

- **Three ways in:** email and password, workspace SSO (OIDC or SAML with PKCE), and QR pairing with a desktop. No consumer social logins on iOS.
- **`DELETE /api/hosted/mobile/account`** (authorized by a mobile device Bearer session — never combined with a hosted cookie — and explicitly listed in Section 2) permanently deletes the account from inside the app:
  - It asks for email confirmation and the password (when password-authenticated; SSO accounts rely on their fresh PKCE device session), then revokes every device family, widget token, Live Activity and push registration, and removes memberships and personal data. Single-member workspaces owned only by the departing user are removed directly by the endpoint.
  - A sole owner of a **multi-member** workspace receives `409 Conflict` (`sole_workspace_owner`) and must first transfer ownership or delete that workspace. Because membership and workspace governance writes stay outside Bearer scope, the app opens the hosted workspace settings URL in an isolated web-session sheet (`ASWebAuthenticationSession` / system browser) authenticated solely by the user's hosted web cookie — never sending a Bearer token alongside a cookie — so the user can transfer ownership (via `PATCH /api/hosted/workspaces/:id/members/:memberId`) or delete the workspace, then return and complete `DELETE /api/hosted/mobile/account` without contacting support.
  - Approval records keep a pseudonymous id, because they are evidence about a change. The screen says what is kept, as [Apple asks](https://developer.apple.com/support/offering-account-deletion-in-your-app/).
  - Where SCIM or SSO manages the account, deletion removes our record and says the organization may create it again.
- A paired-only user has no hosted account. "Forget this desktop" removes the pairing on both sides.

### 4. QR pairing, encrypted end to end

```
 desktop: factoryd                                  phone
   │ shows QR: desktop public key, one-time secret,    │
   │ expiry (60 s), address hints, rendezvous id       │
   │ ◄──────────────── scanned in the app ──────────── │
   │ ◄═══ mutual X25519 handshake, one-time secret ═══ │
   │ desktop asks: "Pair 'Phone name'? Code 4821"      │
   │ ════════ ChaCha20-Poly1305 session ══════════════ │
   │   direct over LAN or tailnet, else via the relay  │
```

- **The QR** is valid for 60 seconds and pairs one phone. The first completed handshake uses it up, and failed tries are rate-limited. It is never an `https` link and never registered as a deep link, so no other app or server receives the secret. Only the in-app scanner accepts it.
- **The handshake** authenticates both sides with X25519 static keys and mixes in the one-time secret. We use a published Noise pattern, not our own design. The recommendation is `Noise_IKpsk2_25519_ChaChaPoly_SHA256` for pairing and `KK` to reconnect. Both sides show the same short code, and the desktop must confirm.
- **The cipher** comes from one reviewed JavaScript library on both ends, since Bun lacks ChaCha20-Poly1305. Don't replace it with AES-GCM on one side only.
- **Keys.** The phone's key lives in the Keychain or Keystore, on this device only. The desktop's lives in the OS credential store. Either side can revoke, and `factoryd` ends that phone's live sessions at once.
- **Transport.** Try LAN, then tailnet, then the relay, with the same encryption on each. The relay forwards ciphertext between two rendezvous ids.
- **What the relay learns:** IP addresses, timing, message sizes and which ids talk. It never sees code, prompts, terminal output or keys. The product says both.
- **Grants.** A paired phone starts with *view* and *decide*. *Steer* (guidance, take control) and *terminal input* are separate switches on the desktop, off by default. **Terminal input on a Direct Local session is remote control of the user's computer**, so it also needs Face ID, Touch ID or the device passcode per session.

### 5. Widgets and opt-in Live Activities

Built with `@bacons/apple-targets` (MIT, Expo SDK 52 or later) as Swift extension targets.

| Surface | Sizes | Shows |
| --- | --- | --- |
| Home Screen | `systemSmall`, `systemMedium`, `systemLarge` | "Needs you" count; running and waiting runs by state |
| Lock Screen | `accessoryCircular`, `accessoryRectangular`, `accessoryInline` | Count and highest-priority state |
| Live Activity and Dynamic Island | Opt-in per run, with **Follow on Lock Screen** | Stage, gate progress, elapsed time, "waiting for you" |

**Data.** The app writes a sanitized `WidgetSnapshotV1` JSON of at most 32 KB to the App Group `group.dev.agentrail.factory`:

```ts
type WidgetSnapshotV1 = {
  v: 1;
  generatedAt: string;
  workspaceId: string;
  counts: { needsYou: number; running: number; blocked: number };
  runs: Array<{
    runId: string;
    state: string; // a closed enum in the contract
    riskTier?: "low" | "medium" | "high";
    gates?: { passed: number; total: number };
    updatedAt: string;
    title?: string; // only when the user turns on "Show run titles in widgets"
  }>;
};
```

It never holds code, file names, repository names, prompts, comments or tokens. Writer and reader both check the version and size.

**Widget token.** The extension refreshes with its own token, which works for exactly one call, `GET /api/hosted/mobile/widget-snapshot`.

- It is a separate credential kind. `bearerAllowed()` sees only method and path today, so it must also take the kind, and every other route must refuse this one.
- It is bound to one device family and workspace, and dies with the family.
- It sits in a shared Keychain group, readable after first unlock so a locked phone can refresh. The session tokens stay in the app's private group with today's `WHEN_UNLOCKED_THIS_DEVICE_ONLY` ([`secure-store.ts`](../../apps/mobile/src/platform/secure-store.ts)).

**Actions.** `AppIntents` cover **Refresh, Filter and New Task** only. New Task opens the app's composer. **No widget, Live Activity or notification ever offers one-tap Approve**, because an approval must follow a look at the exact artifact. Tapping a run opens its review screen.

**Live Activities** need a second APNs path. [`apns.ts:213-214`](../../packages/notify/src/apns.ts) hardcodes the topic and `apns-push-type: alert`. Live Activities use `liveactivity`, the topic `<bundle id>.push-type.liveactivity`, and a push token per activity. The content is state names, counts and timestamps with the opaque run id, well inside 4 KB. This relaxes ADR-0025's "opaque ids only" rule for runs the user chose to follow, and for nothing else.

**Privacy.** Run titles and counts are marked `.privacySensitive()`, so they are redacted while the device is locked if the user hides sensitive content.

**Wiping.** Logout, workspace removal, account deletion and "Forget this desktop" delete the snapshot and the widget token, end Live Activities and reload every widget, before the app shows the signed-out screen. After a *remote* revocation the server refuses the token at once, sends an end event and a background push, and the widget clears on its next refresh. A phone that is offline keeps its last snapshot until it reconnects, so snapshots also expire on screen after a fixed age.

### 6. App Store policy matrix

| Guideline | What it asks | How we meet it |
| --- | --- | --- |
| **2.5.2** Self-contained apps | No downloaded code that changes the app | The app is a control plane. Agents run on a computer or a server, never on the phone. Diffs, logs and terminals are shown as text. No over-the-air JavaScript updates: `expo-updates` isn't installed and stays out |
| **4.2.7** Remote desktop clients | Mirroring an app is limited to the user's own computer on a LAN | We render native screens from structured data. We never stream the desktop's screen, and the Browser Preview isn't mirrored. Previews open in the system browser. Terminal text over the relay is the weakest point, so it has a switch that limits it to the LAN |
| **3.1.1** In-app purchase | No other way to unlock paid features | No prices, upgrade buttons or checkout links in the app, or on the `/web/*` pages it opens. A QR pairs a desktop and unlocks nothing paid |
| **4.8** Login services | Apps with social login must offer a private alternative | No social or third-party consumer login. Company accounts and existing workspace SSO are each a listed exception; that using both still qualifies is our reading |
| **5.1.1(v)** Account sign-in | In-app deletion if the app supports account creation | The app has no sign-up screen today, but the hosted service does. We ship deletion anyway and don't argue the exception |
| **5.1.1** Data collection | Ask in context, and only for what is needed | Every permission is requested at first use, with a manual fallback |
| **Privacy manifest** | A declared reason per API | App: `CA92.1` and `C617.1` as today, plus `1C8F.1` if it uses App Group `UserDefaults`. The widget extension gets its own manifest |
| **Export compliance** | An answer about encryption | See condition 5 |

| Permission | Asked when | If refused |
| --- | --- | --- |
| Camera | The user opens the QR scanner | Type a one-time pairing code |
| Local Network | The first direct connection | Tailnet or relay |
| Microphone, Speech Recognition | The user taps dictate | Type. Recognition runs on the device where supported |
| Face ID | The first protected action | Device passcode |
| Notifications | After the first run is followed or an approval waits | The inbox still works |

### Conditions

1. **Security review of section 2** by a reviewer from another vendor, with a test for every route, role, channel and credential kind, before any route opens.
2. **Independent review of the pairing protocol** before it leaves internal builds. It must include published test vectors on Bun, Node, iOS and Android; a replayed, expired and photographed QR; and a hostile relay that drops, reorders and replays.
3. **The relay mode is a separate module** with its own ADR-0017-style threat notes, rate limits and abuse policy. It shares no storage with the webhook spool.
4. **Widget isolation test:** the widget token is refused on every other route, and no session token is readable from the extension.
5. **Export compliance is answered again.** `app.config.ts` sets `usesNonExemptEncryption: false` with the comment "Only HTTPS and the system Keychain". Pairing adds our own use of X25519 and ChaCha20-Poly1305, so that reason is no longer true. The owner must decide the answer before the first build with pairing.
6. **App Review needs no desktop.** The review notes supply a demo workspace, a recorded pairing video and the 4.2.7 explanation above.
7. **Order:** design tokens, then Bearer scope and account deletion, then widgets, then Live Activities, then pairing after ADR-0030's `factoryd`. Each ships alone.

## Consequences

- **ADR-0025** still governs token rotation, risk tiers, push privacy and deep links. Its decide-only rule for actions and its "no work-item creation" rule are replaced by section 2.
- **Hosted** needs real handlers for `answer`, `retry`, `waive_gate`, `resolve_gate` and `revert`. Until then the app hides what the server can't do, using capabilities the server reports.
- **A stolen unlocked phone can do more than before.** The limits are 15-minute access tokens, remote revocation, high-risk staying on the web, and Face ID or a passcode for terminal input and waivers.
- **`packages/notify`, `packages/relay`, `packages/contracts` and `apps/hosted`** each get work outside `apps/mobile`, in their owners' lanes.
- **Store records change:** App Privacy answers, Data Safety, screenshots for iPad and widgets, and the deletion link in [`store-metadata.md`](../mobile/store-metadata.md).
- **Android** gets the design system, the Bearer scope, pairing and account deletion. Widgets and Live Activities are iOS first.
- **Swift enters the repo** for widgets only, as in ADR-0030.

## Not verified

- **Nothing was built or submitted for this ADR.** App Review's view of 4.2.7 and 2.5.2 for this app is our reading, not Apple's answer.
- **ChaCha20-Poly1305 speed on Hermes,** and whether a native module is needed for terminal streams.
- **The Noise library.** We chose a pattern, not an audited implementation that runs on Bun and React Native.
- **`@bacons/apple-targets` 5.0.0** with Expo SDK 58, EAS signing and several extension targets. Its package metadata says Expo 52 or later.
- **Local-network connections** from React Native under App Transport Security, and on guest Wi-Fi that blocks device-to-device traffic.
- **`.privacySensitive()` and wiping** on physical devices, including the delay after a remote revocation.
- **Brand fonts at AX3** on small phones, and Liquid Glass contrast over true black.
- **Dates and limits** quoted from Apple are as read on 2026-12-16.

**What would change the decision:** App Review refusing relayed terminals limits them to the LAN. A failed protocol review in condition 2 falls back to tailnet-only pairing. Neither affects the hosted app.

## Open questions

- The app icon's tile is `#050D24` ([`app.config.ts`](../../apps/mobile/app.config.ts), [`favicon.svg`](../../apps/web/public/favicon.svg)), while the token is `#101A38`. Are these two brand colors, or drift?
- Device sessions can also have the platform `macos`. Once section 2 ships, the desktop shell's Bearer calls are recorded as `mobile_push` too. Does the audit log need a `desktop` channel?
- Who hosts the pairing relay, in which regions, and is it free for local-only users?
- Should an organization be able to turn off pairing, terminal input or widget titles through team policy (ADR-0019)?
