# Mobile smoke tests

Run on a disposable iOS Simulator or Android Emulator with Maestro CLI, the platform SDK, and Bun 1.4.5+. Use a staging **debug** build for HTTP loopback. The Expo build config takes a bare HTTPS origin; Maestro enters the local HTTP origin at sign-in.

## Flow index

| Flow | Requires signed-in session | What it verifies |
| --- | --- | --- |
| [`login-inbox-approve.yaml`](login-inbox-approve.yaml) | Starts signed out | Sign in to local staging origin, open seeded low-risk approval, inspect diff, and approve end to end. |
| [`high-risk-web-handoff.yaml`](high-risk-web-handoff.yaml) | Signed in | Open seeded high-risk approval, confirm native **Approve** is absent, and verify **Review & Approve in Web App** handoff is enabled. |
| [`tabs-and-new-task.yaml`](tabs-and-new-task.yaml) | Signed in | Navigate all 5 v2 tabs (`Inbox`, `Sessions`, `Runs`, `Insights`, `Control`), open **+ New Task** sheet and check composer validation/cost visibility, view spend summary in **Insights**, and switch **Dark** / **Light** / **System** appearance. |
| [`sessions-terminal-pairing.yaml`](sessions-terminal-pairing.yaml) | Signed in | Open **Sessions**, inspect **Pair Desktop** sheet (manual code guard, **Local network only** toggle, **Close**), open a seeded or paired session, toggle **Chat ↔ Terminal**, and verify terminal font controls plus desktop accessory bar (`Esc`, `Tab`, `Ctrl`, `^C`) or hosted sandbox **Take control** panel. |
| [`account-deletion-and-widgets.yaml`](account-deletion-and-widgets.yaml) | Signed in | Open **Control**, toggle **Widget Privacy** (`Standard` ↔ `Redacted Lock Screen`), open **Danger Zone → Delete Account…**, verify **Permanently Delete Account** stays disabled on empty/mismatched email, and confirm **Cancel** exits without deleting the account. |

## Start hosted and seed two approvals

From the repository root, in a shell with no provider credentials configured:

```sh
source ~/.nvm/nvm.sh && nvm use
bun install
bun run web:build
export HOST=127.0.0.1 PORT=7347 HOSTED_EXECUTOR=simulated HOSTED_STORAGE=sqlite
export HOSTED_DATA_DIR="$PWD/.factory-local/maestro"
bun apps/hosted/src/bin.ts
```

Open http://127.0.0.1:7347. Register a requester and a separate password reviewer. As requester, create a workspace and add the reviewer with the reviewer role. Make it the reviewer's only workspace. Connect a test repo and model key with fake values and submit a work item titled `Maestro low risk 1`. Wait for **awaiting approval**. [Hosted walkthrough](../../../docs/deploy-render.md#browser-walkthrough)

The stock simulated executor assigns low risk. To seed a real high-risk read model, stop the server with Ctrl-C, then run this local fixture server **in the same shell**. It uses the same data directory and classifies only the high-risk smoke items. Leave it running during the flows.

```sh
bun -e '
import { createHostedApp } from "./apps/hosted/src/index.ts";
import { simulatedExecutor } from "./apps/hosted/src/executor.ts";
import { serveBun } from "./packages/server/src/serve-bun.ts";
const sim = simulatedExecutor();
const app = await createHostedApp({ executor: { ...sim, async prepare(task) {
  const change = await sim.prepare(task);
  return task.title.startsWith("Maestro high risk") ? { ...change, riskTier: "high" } : change;
} } });
const server = await serveBun({ hostname: "127.0.0.1", port: 7347, fetch: app.fetch });
process.once("SIGINT", async () => { await server.close(); await app.close(); });
'
```

As requester, submit `Maestro high risk 1`. Check that the run shows high risk and awaits approval. Each happy-path smoke consumes one approval. Submit a fresh numbered low-risk item for each device or rerun, keeping only one pending item per title prefix.

## Install the app

In a second terminal, from the repository root, run the platform's commands. Keep Metro running. In each new shell that runs Expo, select Node 24 from the root first.

**iOS Simulator** (select an available iPhone UDID from the first command)

```sh
source ~/.nvm/nvm.sh && nvm use
xcrun simctl list devices available
read "IOS_UDID?Simulator UDID: "
xcrun simctl bootstatus "$IOS_UDID" -b
open -a Simulator
cd apps/mobile
APP_ENV=staging APP_SERVER_ORIGIN=https://factory.example.invalid bun run ios --device "$IOS_UDID"
```

**Android Emulator** (select a configured AVD and start it in its own terminal)

```sh
"$ANDROID_HOME/emulator/emulator" -list-avds
read "AVD_NAME?AVD name: "
"$ANDROID_HOME/emulator/emulator" -avd "$AVD_NAME"
```

In a fresh terminal, with the target emulator as the only connected Android device:

```sh
source ~/.nvm/nvm.sh && nvm use
adb wait-for-device
adb reverse tcp:7347 tcp:7347
adb reverse tcp:8081 tcp:8081
cd apps/mobile
APP_ENV=staging APP_SERVER_ORIGIN=https://factory.example.invalid bun run android
```

## Run Maestro

Use zsh from the repository root. Finish the first-launch developer prompts. Start the low-risk flow on the sign-in screen (**Control → Sign out** if a previous session exists). Enter the disposable reviewer's credentials. Run the remaining four flows with that session still signed in.

```sh
export APP_SERVER_ORIGIN=http://127.0.0.1:7347
read "TEST_EMAIL?Smoke reviewer email: "
read -s "TEST_PASSWORD?Smoke reviewer password: "
# Use the simulator UDID or the emulator serial printed by adb devices.
read "DEVICE_ID?Device ID: "
maestro --device "$DEVICE_ID" test -e APP_SERVER_ORIGIN="$APP_SERVER_ORIGIN" \
  -e TEST_EMAIL="$TEST_EMAIL" -e TEST_PASSWORD="$TEST_PASSWORD" \
  apps/mobile/e2e/login-inbox-approve.yaml
maestro --device "$DEVICE_ID" test apps/mobile/e2e/high-risk-web-handoff.yaml
maestro --device "$DEVICE_ID" test apps/mobile/e2e/tabs-and-new-task.yaml
maestro --device "$DEVICE_ID" test apps/mobile/e2e/sessions-terminal-pairing.yaml
maestro --device "$DEVICE_ID" test apps/mobile/e2e/account-deletion-and-widgets.yaml
unset TEST_PASSWORD
```

For signed builds, real push delivery, iOS WidgetKit/Live Activities, Apple HIG checks, and verified HTTPS links, use the [physical-device checklist](../../../docs/mobile/qa-checklist.md).
