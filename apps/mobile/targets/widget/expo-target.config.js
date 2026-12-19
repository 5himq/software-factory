// Read by `@bacons/apple-targets` at prebuild when APP_IOS_WIDGETS=1.

/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: "widget",
  name: "AgentRailFactoryWidget",
  displayName: "AgentRail Factory",
  bundleIdentifier: ".widget",
  deploymentTarget: "17.0",
  frameworks: ["SwiftUI", "WidgetKit", "ActivityKit", "AppIntents"],
  entitlements: {
    // Set per environment by app.config.ts. The same id is the Keychain access group that
    // holds the read-only widget token, so no `keychain-access-groups` entry is needed.
    "com.apple.security.application-groups": config.ios?.entitlements?.[
      "com.apple.security.application-groups"
    ] ?? ["group.dev.agentrail.factory"],
  },
});
