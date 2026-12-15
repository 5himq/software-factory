# Mobile release runbook

## 1. Enroll and reserve identifiers

1. Enroll the legal entity in the Apple Developer Program as an Organization (US$99 per year). Have the entity's D-U-N-S number and an Account Holder authorized to accept agreements. Enroll in Google Play Console as an Organization (US$25 one-time fee), verify the organization using its D-U-N-S number, and complete developer contact verification. [Apple membership](https://developer.apple.com/programs/whats-included) · [Apple D-U-N-S](https://developer.apple.com/help/account/membership/D-U-N-S) · [Play registration](https://support.google.com/googleplay/android-developer/answer/6112435) · [Play organization verification](https://support.google.com/googleplay/android-developer/answer/13628312)
2. New personal Play accounts created after November 13, 2023 need a closed test with at least 12 testers opted in continuously for 14 days before applying for production access. Internal testing does not count toward this requirement. [Play testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465)
3. Create explicit Apple bundle IDs with Push Notifications and Associated Domains enabled. Prepare corresponding records in App Store Connect and Play Console. The current Expo config uses `dev.agentrail.factory.preview` for preview, `dev.agentrail.factory` for production, and `dev.agentrail.factory.staging` for development. Preview has a separate store record on each platform. Record the numeric Apple ID from each App Store Connect record.
4. Create the Expo organization project and link the dynamic app config to it with `owner` and `extra.eas.projectId`. From `apps/mobile`, use `eas credentials` to configure remote iOS distribution certificates and profiles and Android upload signing for each store profile. Enable Play App Signing and retain the **app signing** SHA-256 fingerprint for App Links. Initialize EAS remote version counters above any previously uploaded build numbers. Set the app's marketing version before its first store release. [Expo build versions](https://docs.expo.dev/build-reference/app-versions/)

For Android testing without a Play Console account, `eas build --profile preview-apk --platform android` builds the preview app as an APK that installs from a link. It is signed with the EAS upload key, so add that key's SHA-256 fingerprint to `HOSTED_ANDROID_SHA256_CERT_FINGERPRINTS`, and uninstall the APK before installing the Play build.

The release owner needs to wire the EAS project, provision Android's Firebase client configuration through Expo's `android.googleServicesFile`, and install the SDK-compatible `expo-dev-client` dependency for development builds if these are absent. Recheck these prerequisites after integrating the native push changes. The development profile produces an iOS simulator build. Use the store profiles for physical-device push checks.

## 2. Deploy the hosted origins and configure push

Deploy preview and production on separate HTTPS origins using the [hosted deployment guide](../deploy-render.md). Set `HOSTED_PUBLIC_ORIGIN` to the corresponding public origin. Only set `TRUST_PROXY=1` with a trusted reverse proxy in front of the hosted containers. Restrict direct access to the containers and configure the proxy to overwrite incoming forwarded headers, including `X-Forwarded-Proto`.

**Apple** · In Certificates, Identifiers & Profiles → Keys, create an APNs authentication key authorized for the app and the target APNs environment. Download the one-time `.p8` file and record its Key ID and the Apple Team ID. This is the push credential. Submission uses a separately created App Store Connect key.

| Hosted variable | Value |
| --- | --- |
| `HOSTED_APNS_PRIVATE_KEY` | Full APNs `.p8` PEM from the secret manager |
| `HOSTED_APNS_TEAM_ID` | Apple Developer team ID |
| `HOSTED_APNS_KEY_ID` | APNs signing key ID |
| `HOSTED_APNS_BUNDLE_ID` | Exact bundle ID for this deployment |
| `HOSTED_APNS_ALLOWED_ENVIRONMENTS` | `production` for both TestFlight and App Store. Use `sandbox` (or `sandbox,production`) for a sandbox-signed staging device build. |
| `HOSTED_IOS_APP_ID` | Signed application identifier, normally `<Team ID>.<bundle ID>` |

**Android** · Register each package as a Firebase Android app. Supply its `google-services.json` to native prebuild, for example through an EAS file variable read by `android.googleServicesFile`. Enable Firebase Cloud Messaging API v1. Create a dedicated service account with permission to send FCM messages in that project and store its key in the hosted secret manager. Play submission uses a separate service account. [Expo Android push credentials](https://docs.expo.dev/push-notifications/fcm-credentials/) · [FCM HTTP v1 authorization](https://firebase.google.com/docs/cloud-messaging/auth-server)

| Hosted variable | Value |
| --- | --- |
| `HOSTED_FCM_PROJECT_ID` | Service account JSON `project_id` |
| `HOSTED_FCM_CLIENT_EMAIL` | Service account JSON `client_email` |
| `HOSTED_FCM_PRIVATE_KEY` | Service account JSON `private_key`, with PEM line breaks |
| `HOSTED_ANDROID_PACKAGE_NAME` | Exact Android application ID for this deployment |
| `HOSTED_ANDROID_SHA256_CERT_FINGERPRINTS` | Comma-separated, colon-delimited SHA-256 fingerprints of the certificates signing the installed build. Use Play App Signing's certificate for Play installs. |

Restart the hosted service and check both files without auth or redirect following. Replace the example hostname with the release origin.

```sh
origin=https://factory.example.invalid
curl -fsS -D - "$origin/.well-known/apple-app-site-association"
curl -fsS -D - "$origin/.well-known/assetlinks.json"
```

Both responses must be HTTP 200 with JSON content type. Confirm AASA lists the signed application ID and has the `/web/*` exclusion before `/workspaces/*/runs/*` and `/runs/*`. Confirm asset links declares `delegate_permission/common.handle_all_urls`, the exact package name, and the installed app's signing fingerprint. Reinstall after changing associations and allow time for Apple or Android caches to refresh.

## 3. Configure and dispatch Mobile Release

1. Create GitHub environments `mobile-preview` and `mobile-production`. Restrict deployments to trusted release refs and limit access to credentials. Set the environment variable `APP_SERVER_ORIGIN` to the bare public HTTPS origin and the environment secret `EXPO_TOKEN` to a release automation token with access to the Expo project. The workflow passes the origin into the EAS build profile so the remote build and local Expo config use the same value.
2. For iOS upload, create a team API key in App Store Connect → Users and Access → Integrations with permission to upload builds. Store the original multiline key as `ASC_API_KEY_P8`, the key ID as `ASC_API_KEY_ID`, and the issuer ID as `ASC_API_KEY_ISSUER_ID` in GitHub environment secrets. Set environment variable `ASC_APP_ID` to the corresponding numeric Apple ID. For Android upload, grant an Android Publisher service account release permissions for the intended app and track in Play Console. Store its complete JSON as `GOOGLE_SERVICE_ACCOUNT_JSON` in GitHub environment secrets. [Expo iOS submission](https://docs.expo.dev/submit/ios/) · [Expo Android submission](https://docs.expo.dev/submit/android/)
3. In Actions → **Mobile Release** → **Run workflow**, select a trusted ref, `preview` or `production`, and `all`, `ios`, or `android`. Start with `submit=false` to verify native signing and artifact creation. With `submit=true`, the run builds new artifacts, waits for the selected builds to finish, and submits by their exact EAS build IDs. Record the source SHA, EAS build IDs, platform build numbers, hosted origin, and submission status. Use the EAS dashboard to monitor a remote build if its GitHub job times out. If upload fails after a successful build, inspect the submission and retry only the missing upload with the original build ID and corresponding profile credentials.

## 4. Move through the test tracks

1. **TestFlight Internal.** Dispatch `preview` for iOS with submission enabled. Wait for App Store Connect processing, complete any export compliance prompts, and add the build to an internal group of eligible App Store Connect users. Install via TestFlight on a physical iPhone and run the checks below.
2. **TestFlight External.** Add the verified preview build to an external group. Supply beta review contact details, instructions, and the working demo sign-in. Submit for Beta App Review where required. Enable invitations after approval.
3. **Play Internal.** Dispatch `preview` for Android with submission enabled. Confirm the app bundle lands in Internal testing. If the API cannot bootstrap the app, use a build-only dispatch and upload its first signed AAB in the Play Console, then retry API submissions on subsequent versions. Choose internal testers, roll out the internal release, and share the opt-in link. Install from Play to test the Play-signed artifact. [Manual Play upload](https://docs.expo.dev/submit/android-manual/)
4. **Play Closed.** Create a closed track, promote the tested preview bundle to it, set tester groups and countries, and start the rollout after Play review as applicable. For accounts subject to the personal-account rule, keep the required testers continuously opted in and apply for production access when eligible.

### Physical-device checks

On a Play-installed Android and TestFlight-installed iPhone, sign in as the eligible demo reviewer and allow notifications. Use the operator account to create an approval after registration. Confirm the lock-screen alert is generic and carries no diff, filename, code, or credential. Tap from the foreground, background, and terminated state; each tap should open the correct run in the correct workspace. Also open the verified HTTPS run URL from another app with the app terminated and repeat while signed out to confirm routing resumes after sign-in. Check that a high-risk run opens its `/web/` URL in the browser and offers a decision there only to an eligible reviewer.

## 5. Seed the App Review Demo Workspace

1. On each origin under review, create **App Review Demo Workspace** using a release-operator account. In the web UI, register a dedicated email/password reviewer account and add it to that workspace. Keep the review account out of other workspaces. Assign a role allowed by the run's review policy.
2. From the operator account, use an isolated sample repository and the [hosted walkthrough](../deploy-render.md#browser-walkthrough) to prepare harmless changes with a readable diff and passing gate evidence. Keep provider setup with the operator. Seed multiple pending low-risk approvals and at least one high-risk example for the web handoff. Use separate author and reviewer identities so separation of duties allows the reviewer to approve.
3. On the exact store build, sign in with the review account, select the demo workspace, and verify **Inbox → sample run → Diff → Evidence → Approve** through the final status. The reviewer uses the supplied app account without GitHub, API keys, payment, MFA, or operator setup. Replenish consumed approvals during review and keep the origin and credentials reachable for the entire review window.
4. Put credentials and run instructions into App Store Connect **App Review Information** (and **Beta App Review Information** for external TestFlight) and Play Console **App content → App access**. Use the [review notes template](store-metadata.md#app-review-notes). Store passwords in the release password manager and console access fields. Keep them out of git, screenshots, and build logs.

## 6. Submit for public release

1. Confirm the release audit and live hosted execution are complete. Finish the [store metadata](store-metadata.md), privacy disclosures, review access, and current store policy requirements before sending for review.
2. Dispatch `production` on the approved source ref with `submit=true`. Production uses different app IDs and store records from preview. Repeat physical-device checks for the production builds via TestFlight and Play Internal. On Play, make the uploaded production artifact available to the internal track from the artifact library or upload that signed bundle there first on initial setup.
3. In App Store Connect, attach the verified build to the intended App Store version, complete compliance and review information, and send it for App Review. Select manual release to control the public launch.
4. In Play Console, check the production draft contains the verified version code, complete release notes and App content, and send for review. Use managed publishing if available to control the launch. Confirm both reviews and release the approved versions from their consoles.
