# macOS widgets

A WidgetKit extension for Notification Center and the desktop (macOS 14 or later): what needs approval and which sessions run, in small, medium and large.

**Nothing builds or ships it yet.** The sources compile, and the parts below marked "to do" connect them to the app.

| File | What it is |
| --- | --- |
| `FactoryMacWidget.swift` | The widget, its timeline and its three sizes |
| `MacWidgetModels.swift` | `WidgetSnapshotV1` from `@agentrail/contracts`, the links, and the file it is read from |
| `AgentRailTokens.swift` | Colors, type and radii. Generated; don't edit it |
| `Info.plist`, `entitlements.plist` | For the extension, not for the app around it |

## Rules

- **No approving from here.** The widget has links and no buttons. A person approves on the run's page, with the change in front of them ([ADR-0030](../../../docs/decisions/0030-desktop-daemon-and-electron-shell.md), [ADR-0031](../../../docs/decisions/0031-mobile-platform-v2-pairing-and-widgets.md)).
- **It only reads one file.** It has no network entitlement and no token.
- **Labels can be hidden.** When the snapshot has `privacyRedacted: true`, the widget replaces every title, branch and source label itself and drops the spend, whatever the file says.
- **Old data goes away.** A snapshot older than six hours shows "Out of date".

## The snapshot

The app writes a `WidgetSnapshotV1` as JSON, at most 32 KB, to this file in the App Group `group.co.agentrail.factory`:

```
~/Library/Group Containers/group.co.agentrail.factory/widget-snapshot-v1.json
```

Write a temporary file beside it and rename it, so the widget never reads half of one. Check it with `parseWidgetSnapshotV1` first. Delete it when the person signs out or picks another host.

| A click on | Opens |
| --- | --- |
| A row with a run | `agentrail://runs/<runId>` |
| The same, when the snapshot has a `workspaceId` (hosted) | `agentrail://workspaces/<workspaceId>/runs/<runId>` |
| Anything else, and all of the small widget | `agentrail://inbox` |

`src/deep-link.ts` accepts all three.

The widget reads the file again every 15 minutes while something runs and every 45 minutes otherwise, because macOS gives a widget a few dozen reloads a day. To show a change at once, the app must call `WidgetCenter.shared.reloadTimelines(ofKind: "FactoryMacWidget")`, which Electron has no API for: it takes a small native helper.

## Check it

```sh
xcrun swiftc -parse apps/mac/widgets/*.swift

# Compile and link it as an extension
xcrun --sdk macosx swiftc -parse-as-library -application-extension \
  -target arm64-apple-macos14.0 -module-name AgentRailMacWidget \
  -Xlinker -e -Xlinker _NSExtensionMain \
  -o "$(mktemp -d)/AgentRailMacWidget" apps/mac/widgets/*.swift
```

After a change to `@agentrail/design-tokens`, from the repository's root:

```sh
bun -e 'import { generateSwiftTokens } from "./packages/design-tokens/src/index.ts"; process.stdout.write(generateSwiftTokens())' \
  > apps/mac/widgets/AgentRailTokens.swift
```

## To do before it ships

1. **Write the snapshot** from the app's main process, from the same data as the menu bar popover.
2. **Package it** as `Contents/PlugIns/AgentRailMacWidget.appex` (`Contents/MacOS/AgentRailMacWidget` and `Contents/Info.plist` inside). Set both versions in `Info.plist` to the app's.
3. **Sign it** with `entitlements.plist` and the hardened runtime, before the app around it. Don't give it the app's `scripts/entitlements.plist`: the extension must be sandboxed and needs none of the JIT exceptions.
4. **Register the App Group** for the app's and the extension's bundle ids (`co.agentrail.factory` and `co.agentrail.factory.widget`), add it to the app's own entitlements, and embed provisioning profiles. Without them macOS asks the person before the app may touch the group's folder.
5. **Bundle the fonts** (Chakra Petch, Outfit, JetBrains Mono) if the brand faces are wanted. Until then the system font stands in at the same sizes.
