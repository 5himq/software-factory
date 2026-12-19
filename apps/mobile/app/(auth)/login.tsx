import { parseMobileLoginRequest } from "@agentrail/contracts";
import { uuid } from "expo";
import Constants from "expo-constants";
import { Redirect, Stack } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileSession } from "../../src/auth/context.tsx";
import { normalizeServerOrigin } from "../../src/auth/controller.ts";
import { BrandMark, Button, Card, SegmentedControl } from "../../src/ui/components/index.ts";
import {
  createMobileStyles,
  dynamicTypeProps,
  spacing,
  useMobileStyles,
  useMobileTheme,
} from "../../src/ui/theme.ts";

type PresetId = "production" | "staging" | "custom";

const config = Constants.expoConfig?.extra;
const configuredOrigin =
  typeof config?.serverOrigin === "string" &&
  config.serverOrigin !== "https://factory.example.invalid"
    ? config.serverOrigin
    : "";

const presetOrigins: Record<Exclude<PresetId, "custom">, string> = {
  production:
    process.env.EXPO_PUBLIC_PRODUCTION_SERVER_ORIGIN ??
    (config?.appEnvironment === "production" ? configuredOrigin : ""),
  staging:
    process.env.EXPO_PUBLIC_STAGING_SERVER_ORIGIN ??
    (config?.appEnvironment === "staging" ? configuredOrigin : ""),
};

function inferPreset(origin: string): PresetId {
  if (presetOrigins.production && origin === presetOrigins.production) return "production";
  if (presetOrigins.staging && origin === presetOrigins.staging) return "staging";
  return "custom";
}

function randomSsoBytes(): Uint8Array {
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    return globalThis.crypto.getRandomValues(new Uint8Array(32));
  }
  // Each native v4 UUID supplies 14 full random bytes after discarding the version and variant.
  const bytes = new Uint8Array(32);
  let offset = 0;
  while (offset < bytes.length) {
    const hex = uuid.v4().replaceAll("-", "");
    for (let i = 0; i < 16 && offset < bytes.length; i++) {
      if (i === 6 || i === 8) continue;
      bytes[offset++] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
  }
  return bytes;
}

export default function LoginScreen() {
  const { state, controller } = useMobileSession();
  const { colors, styles: baseStyles } = useMobileTheme();
  const { styles } = useMobileStyles(loginStyles);

  const [origin, setOrigin] = useState(
    configuredOrigin || presetOrigins.production || presetOrigins.staging || "",
  );
  const [preset, setPreset] = useState<PresetId>(() =>
    inferPreset(configuredOrigin || presetOrigins.production || presetOrigins.staging || ""),
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [providers, setProviders] = useState<{ id: string; label: string }[]>([]);
  const [ssoUnavailable, setSsoUnavailable] = useState(false);
  const [ssoBusy, setSsoBusy] = useState(false);
  const ssoPending = useRef(false);

  const busy = state.status === "signing_in" || ssoBusy;
  const editable = state.status === "signed_out" && !busy;
  const platform = Platform.OS === "ios" ? "ios" : "android";
  const deviceName =
    Platform.OS === "ios" ? (Platform.isPad ? "iPad" : "iPhone") : "Android device";

  function changeOrigin(value: string) {
    setOrigin(value);
    setPreset(inferPreset(value));
    setError(undefined);
    setProviders([]);
    setSsoUnavailable(false);
  }

  function selectPreset(next: PresetId) {
    setPreset(next);
    setError(undefined);
    setProviders([]);
    setSsoUnavailable(false);
    if (next === "custom") return;
    const nextOrigin = presetOrigins[next];
    setOrigin(nextOrigin);
    if (!nextOrigin) {
      setError(`Enter your ${next} server URL.`);
    }
  }

  function selectedOrigin() {
    const serverOrigin = normalizeServerOrigin(origin, __DEV__);
    if (!serverOrigin) {
      setError(
        __DEV__
          ? "Enter an HTTPS server origin or an HTTP loopback address."
          : "Enter an HTTPS server origin, for example https://factory.example.",
      );
    }
    return serverOrigin;
  }

  async function submit() {
    if (!editable || ssoPending.current) return;
    const serverOrigin = selectedOrigin();
    if (!serverOrigin) return;
    const fields = parseMobileLoginRequest({
      email,
      password,
      deviceName,
      platform,
      deviceId: "pending",
    });
    if (!fields) {
      setError("Enter a valid email address and password.");
      return;
    }
    setError(undefined);
    const result = await controller.signIn({
      serverOrigin,
      email: fields.email,
      password,
      deviceName,
      platform,
    });
    if (result.ok) {
      setPassword("");
      return;
    }
    switch (result.error.status) {
      case 429:
        setError("Too many sign-in attempts. Wait a few minutes and try again.");
        break;
      case 401:
        setError("The email or password was incorrect.");
        break;
      case 403:
        setError(
          "This account can’t sign in with a password. Check your organization’s sign-in requirements.",
        );
        break;
      default:
        setError(
          result.error.code === "session_storage"
            ? result.error.message
            : "Couldn’t sign in. Check the server address and your connection, then try again.",
        );
    }
  }

  async function submitSso(providerId?: string) {
    if (!editable || ssoPending.current) return;
    const serverOrigin = selectedOrigin();
    if (!serverOrigin) return;
    ssoPending.current = true;
    setSsoBusy(true);
    setError(undefined);
    try {
      if (!providerId) {
        const result = await controller.listSsoProviders(serverOrigin);
        if (!result.ok) {
          if (result.error.code === "sso_unavailable") setSsoUnavailable(true);
          else setError(result.error.message);
          return;
        }
        const [first, ...others] = result.value;
        if (!first) {
          setSsoUnavailable(true);
          return;
        }
        if (others.length > 0) {
          setProviders(result.value);
          return;
        }
        providerId = first.id;
      }
      const result = await controller.signInWithSso({
        serverOrigin,
        providerId,
        deviceName,
        platform,
        randomBytes: randomSsoBytes,
        openAuthSession: async (authorizeUrl, redirectUri) => {
          const session = await WebBrowser.openAuthSessionAsync(authorizeUrl, redirectUri);
          return session.type === "success" ? session.url : undefined;
        },
      });
      if (result.ok) setPassword("");
      else if (result.error.code === "sso_unavailable") setSsoUnavailable(true);
      else if (result.error.code !== "sso_canceled") setError(result.error.message);
    } finally {
      ssoPending.current = false;
      setSsoBusy(false);
    }
  }

  if (state.status === "signed_in") return <Redirect href="/(tabs)" />;

  const statusMessage = error ?? (state.status === "signed_out" ? state.message : undefined);

  return (
    <SafeAreaView style={baseStyles.screen}>
      <Stack.Screen options={{ headerShown: false }} />
      <KeyboardAvoidingView
        style={baseStyles.grow}
        behavior={platform === "ios" ? "padding" : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.brandHeader}>
            <BrandMark size={56} />
            <View style={styles.brandCopy}>
              <Text {...dynamicTypeProps("label")} style={styles.eyebrow}>
                AGENTRAIL FACTORY
              </Text>
              <Text
                {...dynamicTypeProps("largeTitle")}
                accessibilityRole="header"
                style={baseStyles.largeTitle}
              >
                Sign in
              </Text>
              <Text {...dynamicTypeProps("callout")} style={styles.subtitle}>
                Review verification gates, inspect diffs, and approve changes securely.
              </Text>
            </View>
          </View>

          {state.status === "hydrating" ? (
            <Card style={styles.centerCard}>
              <ActivityIndicator color={colors.accent} accessibilityLabel="Restoring session" />
              <Text {...dynamicTypeProps("callout")} style={baseStyles.muted}>
                Restoring your session…
              </Text>
            </Card>
          ) : state.status === "restore_error" ? (
            <Card>
              <Text accessibilityRole="alert" style={baseStyles.error}>
                {state.message}
              </Text>
              <Button
                label="Try again"
                variant="primary"
                fullWidth
                onPress={() => void controller.hydrate()}
              />
              <Button
                label="Sign out of this server"
                variant="secondary"
                fullWidth
                onPress={() => void controller.forgetSession()}
              />
            </Card>
          ) : (
            <Card>
              <View style={styles.field}>
                <Text {...dynamicTypeProps("label")} style={baseStyles.label}>
                  Server
                </Text>
                <SegmentedControl<PresetId>
                  accessibilityLabel="Server environment preset"
                  disabled={busy}
                  value={preset}
                  onChange={selectPreset}
                  options={[
                    { value: "production", label: "Production" },
                    { value: "staging", label: "Staging" },
                    { value: "custom", label: "Custom" },
                  ]}
                />
                <TextInput
                  accessibilityLabel="Server URL"
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={editable}
                  keyboardType="url"
                  placeholder="https://factory.example"
                  placeholderTextColor={colors.placeholder}
                  style={baseStyles.input}
                  value={origin}
                  onChangeText={changeOrigin}
                />
              </View>

              <View style={styles.field}>
                <Text {...dynamicTypeProps("label")} style={baseStyles.label}>
                  Email
                </Text>
                <TextInput
                  accessibilityLabel="Email"
                  autoCapitalize="none"
                  autoComplete="email"
                  autoCorrect={false}
                  editable={editable}
                  keyboardType="email-address"
                  placeholder="you@company.com"
                  placeholderTextColor={colors.placeholder}
                  style={baseStyles.input}
                  value={email}
                  onChangeText={setEmail}
                />
              </View>

              <View style={styles.field}>
                <Text {...dynamicTypeProps("label")} style={baseStyles.label}>
                  Password
                </Text>
                <TextInput
                  accessibilityLabel="Password"
                  autoComplete="current-password"
                  editable={editable}
                  secureTextEntry
                  placeholder="Enter your password"
                  placeholderTextColor={colors.placeholder}
                  style={baseStyles.input}
                  value={password}
                  onChangeText={setPassword}
                  onSubmitEditing={() => void submit()}
                />
              </View>

              {statusMessage ? (
                <Text
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                  style={baseStyles.error}
                >
                  {statusMessage}
                </Text>
              ) : null}

              <Button
                label="Sign in"
                variant="primary"
                loading={busy && !ssoBusy}
                disabled={busy}
                fullWidth
                onPress={() => void submit()}
              />

              <View style={styles.dividerRow}>
                <View style={styles.dividerLine} />
                <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                  or
                </Text>
                <View style={styles.dividerLine} />
              </View>

              {ssoUnavailable ? (
                <Text accessibilityLiveRegion="polite" style={baseStyles.muted}>
                  Workspace SSO is unavailable on this server.
                </Text>
              ) : providers.length > 0 ? (
                <View style={styles.field}>
                  <Text
                    {...dynamicTypeProps("label")}
                    accessibilityRole="header"
                    style={baseStyles.label}
                  >
                    Choose a Workspace SSO provider
                  </Text>
                  {providers.map(({ id, label }) => (
                    <Button
                      key={id}
                      label={label}
                      accessibilityLabel={`Sign in with ${label}`}
                      variant="secondary"
                      disabled={busy}
                      fullWidth
                      onPress={() => void submitSso(id)}
                    />
                  ))}
                </View>
              ) : (
                <Button
                  label="Sign in with Workspace SSO"
                  icon="shield"
                  variant="secondary"
                  loading={ssoBusy}
                  disabled={busy}
                  fullWidth
                  onPress={() => void submitSso()}
                />
              )}
            </Card>
          )}
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Privacy Policy"
            accessibilityHint="Opens the AgentRail privacy policy in your browser"
            onPress={() => void Linking.openURL("https://agentrail.co/privacy")}
            style={styles.privacyFooter}
          >
            <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
              Privacy Policy
            </Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const loginStyles = createMobileStyles((colors) =>
  StyleSheet.create({
    scrollContent: {
      padding: spacing[20],
      gap: spacing[20],
      width: "100%",
      maxWidth: 480,
      alignSelf: "center",
      flexGrow: 1,
      justifyContent: "center",
    },
    brandHeader: {
      gap: spacing[16],
      alignItems: "flex-start",
    },
    brandCopy: {
      gap: spacing[4],
    },
    eyebrow: {
      fontSize: 12,
      fontWeight: "700",
      letterSpacing: 1.2,
      color: colors.accent,
    },
    subtitle: {
      fontSize: 14,
      lineHeight: 20,
      color: colors.muted,
    },
    centerCard: {
      alignItems: "center",
      paddingVertical: spacing[24],
    },
    field: {
      gap: spacing[6],
    },
    dividerRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[12],
    },
    dividerLine: {
      flex: 1,
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
    },
    privacyFooter: {
      alignItems: "center",
      paddingVertical: spacing[12],
    },
  }),
);
