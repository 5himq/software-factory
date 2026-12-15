import { MOBILE_URL_SCHEME } from "@agentrail/contracts";
import type { ExpoConfig } from "expo/config";

const appEnvironment = process.env.APP_ENV ?? "production";
if (
  appEnvironment !== "staging" &&
  appEnvironment !== "preview" &&
  appEnvironment !== "production"
) {
  throw new Error("APP_ENV must be staging, preview, or production.");
}

const apnsEnvironment =
  process.env.APP_APNS_ENVIRONMENT ??
  (appEnvironment === "production" ? "production" : "development");
if (apnsEnvironment !== "development" && apnsEnvironment !== "production") {
  throw new Error("APP_APNS_ENVIRONMENT must be development or production.");
}

const applicationId =
  appEnvironment === "production" ? MOBILE_URL_SCHEME : `${MOBILE_URL_SCHEME}.${appEnvironment}`;

// The owner supplies a verified HTTPS origin for each deployed environment.
const configuredOrigin = process.env.APP_SERVER_ORIGIN?.trim();
if (
  !configuredOrigin &&
  (process.env.EAS_BUILD === "true" ||
    (process.env.EXPO_OFFLINE !== "1" && appEnvironment !== "staging"))
) {
  throw new Error(
    `APP_SERVER_ORIGIN is required for ${appEnvironment} builds (refusing placeholder origin).`,
  );
}
const serverOrigin = new URL(configuredOrigin || "https://factory.example.invalid");
if (
  serverOrigin.protocol !== "https:" ||
  serverOrigin.href !== `${serverOrigin.origin}/` ||
  serverOrigin.port
) {
  throw new Error("APP_SERVER_ORIGIN must be a bare HTTPS origin on the default port.");
}

// The brand tile behind the white mark (apps/web/public/favicon.svg).
const INK_NAVY = "#050D24";

const config: ExpoConfig = {
  name: "AgentRail Factory",
  slug: "agentrail-factory",
  owner: "agentrail",
  version: "0.2.0",
  platforms: ["ios", "android"],
  scheme: MOBILE_URL_SCHEME,
  userInterfaceStyle: "automatic",
  icon: "./assets/icon.png",
  ios: {
    bundleIdentifier: applicationId,
    // Only HTTPS and the system Keychain, so no export compliance question on each upload.
    config: { usesNonExemptEncryption: false },
    associatedDomains: [`applinks:${serverOrigin.hostname}`],
    entitlements: { "aps-environment": apnsEnvironment },
    privacyManifests: {
      NSPrivacyAccessedAPITypes: [
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp",
          NSPrivacyAccessedAPITypeReasons: ["C617.1"],
        },
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
          NSPrivacyAccessedAPITypeReasons: ["CA92.1"],
        },
      ],
    },
  },
  android: {
    package: applicationId,
    adaptiveIcon: {
      foregroundImage: "./assets/adaptive-foreground.png",
      monochromeImage: "./assets/adaptive-foreground.png",
      backgroundColor: INK_NAVY,
    },
    ...(process.env.GOOGLE_SERVICES_JSON
      ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON }
      : {}),
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        category: ["BROWSABLE", "DEFAULT"],
        data: [
          {
            scheme: "https",
            host: serverOrigin.hostname,
            pathPattern: "/workspaces/..*/runs/r_..*",
          },
          { scheme: "https", host: serverOrigin.hostname, pathPattern: "/runs/r_..*" },
        ],
      },
    ],
  },
  plugins: [
    "expo-router",
    "expo-secure-store",
    ["expo-notifications", { icon: "./assets/notification-icon.png", color: INK_NAVY }],
  ],
  extra: {
    appEnvironment,
    serverOrigin: serverOrigin.origin,
    eas: { projectId: "68900550-5f37-4509-850a-94411a527534" },
  },
};

export default config;
