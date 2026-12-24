# @agentrail/github-app

Creates the factory's GitHub App through GitHub's [manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest), and stores its credentials on disk.

The factory needs to be a GitHub App, not a user token: only an App can create check runs, and the evidence card is a check run (architecture plan §5.5). An App also gives the factory its own bot identity, separate from the owner's account (§5.6). This package is a library. `factory github-app create` (Wave 2) and `factory init` (Milestone 1b) call it.

## What the owner sees

1. The factory runs `createAppFromManifest`. It opens a browser tab at `http://127.0.0.1:<random port>/start/<random token>`. If no browser can be opened, the terminal prints the link to open by hand.
2. That page posts the manifest to GitHub straight away. With JavaScript off, the owner presses **Continue to GitHub**.
3. GitHub shows its "Create GitHub App" page with the name, homepage and permissions filled in. The owner can change the name; app names are unique across GitHub, so the default is `agentrail-factory-<8 hex>`. Nothing exists until the owner presses **Create GitHub App**.
4. GitHub sends the browser back to `http://127.0.0.1:<port>/callback?code=…&state=…`. The factory checks `state`, exchanges the code for the app's credentials, and shows a page with an **Install the app** button. The local server then shuts down.
5. The owner installs the app on the repositories the factory should verify (`https://github.com/apps/<slug>/installations/new`). `waitForInstallation` polls until it sees the installation and returns its id.

For an organization, the manifest is posted to `https://github.com/organizations/<org>/settings/apps/new` instead of `https://github.com/settings/apps/new`, and the owner must be an organization owner (or an App manager). GitHub Enterprise Server works the same way: pass `enterpriseServer("ghe.example.com")` as the host.

## Usage

```ts
import {
  createAppFromManifest,
  fileCredentialStore,
  waitForInstallation,
} from "@agentrail/github-app";

const created = await createAppFromManifest({
  owner: { kind: "user" }, // or { kind: "organization", org: "acme" }
  manifest: { preset: "1a" }, // "1b" when the factory opens PRs
  openBrowser: (url) => openInBrowser(url), // the CLI's launcher; default prints the URL
});
if (!created.ok) throw new Error(created.error.message);

const store = fileCredentialStore();
await store.put(created.value.credentials);
console.log(`Install it: ${created.value.installUrl}`);

const installed = await waitForInstallation({ app: created.value.credentials });
if (installed.ok) {
  await store.put({ ...created.value.credentials, installationId: installed.value.id });
}
```

Every function returns `{ ok: true, value }` or `{ ok: false, error }`. `error.code` is one of the codes in `src/result.ts`. `error.message` is written for a person and never contains a secret, the manifest code or the `state`.

## Permissions, and why

The defaults are the least the milestone needs. `preset: "1a"` is the default. `permissions` replaces the preset when you need a different set. `metadata: read` is always included, because GitHub grants it to every App.

| Permission | 1a | 1b | Why |
|---|---|---|---|
| `checks` | write | write | The evidence card is a check run, with annotations (§5.5). Write also lets the factory read other check runs for `required_checks` and `external_check`. |
| `pull_requests` | read | **write** | 1a reads the PR, its diff, files and labels to build a `Change` and match verify-only work by label or author. 1b opens PRs and comments on them through the effectors (§9 Milestone 1b). |
| `contents` | read | **write** | 1a fetches base and head for the verifier checkout. 1b pushes `factory/<run>/*` branches through the git proxy, which also enforces the branch prefix (§5.6). |
| `metadata` | read | read | Required by GitHub for every App: repository listing, default branch. |
| `issues` | read | **write** | 1a reads the work item an issue-linked PR names. 1b intake reads labeled or assigned issues, and the factory comments on the issue itself: one status comment per run, updated in place, and a reply when an issue isn't admitted. Comments on PRs go through `pull_requests: write`. |
| `statuses` | read | read | `required_checks` must see commit statuses as well as check runs, because some CI still reports statuses. |

**Opt-in: `actions: write`.** `actionsWrite: true` (`factory github-app create --actions-write`) adds it to either preset. `github.approve_workflow_run` needs it to approve CI runs from forks. It also lets the App cancel, re-run and dispatch workflows, so leave it out unless a workflow uses that effector.

Not requested: `workflows` (contents write can't change `.github/workflows/`, and `protected_paths` blocks those paths anyway), `administration`, `actions` (unless opted in, above), `members`, and any organization permission.

**Events.** The factory polls by default, so the webhook is created **inactive** and subscribes to nothing. GitHub requires a hook URL whenever `hook_attributes` is sent, so the inactive hook points at the homepage and receives nothing. Pass `webhook: { url }` to turn it on. It then subscribes to the preset's events, which you can override with `webhook.events`:

- 1a: `pull_request` (new pushes and label changes), `check_run` (the **Re-run** button on the evidence card), `status`.
- 1b adds: `issues` (intake), `issue_comment` and `pull_request_review` (approvals through GitHub review).
- `actionsWrite` adds: `workflow_run`. Nothing in the factory acts on it yet.

The App is always **private** (`public: false`): only the owning account can install it. It does not ask for user OAuth (`request_oauth_on_install: false`).

## Security properties

- The callback server binds `127.0.0.1` only, on a random port, and answers only requests whose `Host` is `127.0.0.1:<port>` or `localhost:<port>` (no DNS rebinding). The start page lives under a random path.
- `state` is 32 random bytes, compared in constant time. A missing or mismatched `state` stops the flow (fail closed) before any code exchange. So does a callback without a code.
- The first valid callback is the only one served. Later ones get 409, and the server closes as soon as the browser has its page.
- The start page's CSP allows only its own nonce'd script and a form post to the GitHub origin. Every page is `no-store` and `no-referrer`.
- The flow ends on every path (success, error, timeout after 15 minutes by default, abort), and the server is closed on each one. The code exchange has its own 30-second timeout.
- The exchange and the App JWT go over HTTPS only. Plain http is allowed only for loopback hosts, which the tests use. Installation pagination follows `Link: next` only on the API's own origin, so the JWT never goes anywhere else.
- Secrets (private key, client secret, webhook secret, JWTs, the code) are `Secret` values. `String()`, template strings, `JSON.stringify`, `console.log` and `util.inspect` all print `[redacted]`. `expose()` is the only way to the value, so every place that handles one is easy to find in review. Error messages never quote GitHub's 2xx body, a credential file, or a fetch error's message, since that message can contain the request URL with the code in it.

## Where credentials live

`fileCredentialStore()` keeps one JSON file per app:

- Directory: `$XDG_CONFIG_HOME/agentrail/github-apps/`, or `~/.config/agentrail/github-apps/` when that variable is unset (macOS too). On Windows: `%APPDATA%\agentrail\github-apps\`. Pass `dir` to choose another.
- File: `<slug>@<host>.json`, for example `agentrail-factory-0a1b2c3d@github.com.json`. A GHES port is written as `_` (`ghe.example.com_8443`).
- The directory is created `0700`, and each file is `0600`, whatever the umask. Writes are atomic: a temp file opened `O_EXCL`, fsync, rename, fsync of the directory.
- Reads refuse a file or directory that group or others can access, that another user owns, or that is a symlink. The error says which `chmod` fixes it. Mode checks are skipped on Windows, where POSIX modes don't apply.
- The file holds the app's id, slug, client id, owner, permissions, installation id, the PEM private key, the client secret and the webhook secret. `list()` returns summaries without the secrets.

Credentials stay on the coordinator's machine. They are never copied into a sandbox: the git proxy and the effectors use them from outside (§5.6).

**The macOS Keychain (P1-27).** On macOS, `factory` uses `platformCredentialStore()`, which is `keychainCredentialStore()`: the non-secret metadata stays in the JSON file (mode 0600) and the three secrets go into one Keychain item, service `agentrail-github-app:<host>/<slug>`, split into `secrets`, `secrets.1`, … when long. They are written through `/usr/bin/security -i` on stdin, so they never appear on a command line, and an older file that still holds secrets is moved into the Keychain the first time it is read. The item trusts `/usr/bin/security`, so any process running as the same user can read it while the keychain is unlocked: the gain over a file is encryption while locked and no plain copy on disk. Elsewhere `platformCredentialStore()` is the file store. Linux (Secret Service) and Windows (Credential Manager) backends aren't built.

## Revoking

1. Delete the app on GitHub: **Settings → Developer settings → GitHub Apps → \<app\> → Advanced → Delete GitHub App**. For an organization, go to **Organization settings → Developer settings → GitHub Apps**. This revokes every installation and invalidates the private key, client secret and installation tokens at once. To keep the app but rotate its key, generate a new private key on the app's page, delete the old one, and `put` the new PEM.
2. Delete the local file: `store.delete({ host: "github.com", slug })`, or `rm ~/.config/agentrail/github-apps/<slug>@github.com.json`.

Uninstalling the app from a repository or account (**Settings → Applications → Installed GitHub Apps**) stops the factory acting there, but leaves the app and its credentials in place.

## Testing

`@agentrail/github-app/testing` exports `startFakeGitHub()`, an in-process fake on `127.0.0.1:0`. It serves the manifest form (personal and organization), the conversion endpoint, and `GET /app/installations`, which verifies the RS256 JWT. It also exports `visitAsOwner(startUrl)`, a scripted browser that submits the start page's form and follows GitHub's redirect. The fake issues throwaway RSA keys and `test-…` secrets. No test contacts github.com.

```sh
bunx vitest run packages/github-app   # Node
bun test packages/github-app          # Bun
```

## Overlap with `packages/github`

`signAppJwt` is a minimal RS256 App JWT over WebCrypto. It wraps GitHub's PKCS#1 key into PKCS#8, because WebCrypto can't import PKCS#1. It overlaps with the App JWT in P1-03's GitHub client. When both have merged, one should use the other's JWT signer, so there is a single implementation.
