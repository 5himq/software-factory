import type { DevicePlatform, MobileSessionSummary } from "@agentrail/contracts";
import Constants from "expo-constants";
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileSession } from "../../src/auth/context.tsx";
import { deleteAccount } from "../../src/control/controller.ts";
import { Governance } from "../../src/control/Governance.tsx";
import type { AppearanceMode, WidgetPrivacyMode } from "../../src/model/preferences.ts";
import { useMobileNotifications } from "../../src/notifications/context.tsx";
import {
  Button,
  Card,
  NativeSheet,
  SegmentedControl,
  StatusPill,
  TabIcon,
} from "../../src/ui/components/index.ts";
import {
  createMobileStyles,
  dynamicTypeProps,
  minTouchTarget,
  radii,
  spacing,
  typography,
  useMobileStyles,
  useMobileTheme,
} from "../../src/ui/theme.ts";

function lastUsed(date: string) {
  return new Date(date).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function platformLabel(platform: DevicePlatform): string {
  if (platform === "ios") return "iOS";
  if (platform === "macos") return "macOS";
  return "Android";
}

export default function SettingsScreen() {
  const { state, controller } = useMobileSession();
  const notifications = useMobileNotifications();
  const { colors, styles: baseStyles, preferences, setPreferences } = useMobileTheme();
  const { styles } = useMobileStyles(controlStyles);

  const [loading, setLoading] = useState(true);
  const [busyDevice, setBusyDevice] = useState<string>();
  const [error, setError] = useState<string>();

  const [showWorkspaces, setShowWorkspaces] = useState(false);
  const [selectingWorkspace, setSelectingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string>();

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();

  const session = state.status === "signed_in" ? state : null;
  const deviceSessionId = session?.deviceSessionId;

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    const result = await controller.listSessions();
    if (!result.ok) setError("Couldn’t load device sessions.");
    setLoading(false);
  }, [controller]);

  useEffect(() => {
    if (deviceSessionId) void loadSessions();
  }, [deviceSessionId, loadSessions]);

  if (!session) return null;
  const busy = busyDevice !== undefined || session.signingOut || deletingAccount;

  async function selectWorkspace(id: string) {
    setSelectingWorkspace(true);
    setWorkspaceError(undefined);
    const result = await controller.selectWorkspace(id);
    setSelectingWorkspace(false);
    if (result.ok) setShowWorkspaces(false);
    else setWorkspaceError(result.error.message);
  }

  function confirmRevoke(device: MobileSessionSummary) {
    const current = device.deviceSessionId === deviceSessionId;
    Alert.alert(
      current ? "Revoke this device?" : `Revoke ${device.deviceName}?`,
      current ? "You’ll be signed out on this device." : "This device will need to sign in again.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Revoke",
          style: "destructive",
          onPress: () => {
            setBusyDevice(device.deviceSessionId);
            setError(undefined);
            void controller.revokeSession(device.deviceSessionId).then((result) => {
              if (!result.ok) setError("Couldn’t revoke the device session. Try again.");
              setBusyDevice(undefined);
            });
          },
        },
      ],
    );
  }

  async function submitDeleteAccount() {
    if (deletingAccount || !session) return;
    if (confirmEmail.trim().toLowerCase() !== session.user.email.toLowerCase()) {
      setDeleteError(`Type ${session.user.email} to confirm permanent account deletion.`);
      return;
    }
    setDeletingAccount(true);
    setDeleteError(undefined);
    const result = await deleteAccount(session.client, {
      confirmEmail: confirmEmail.trim().toLowerCase(),
      ...(deletePassword.trim() ? { password: deletePassword } : {}),
    });
    const current = controller.getSnapshot();
    if (current.status !== "signed_in" || current.client !== session.client) return;
    if (result.ok) await controller.signOut();
    setDeletingAccount(false);
    if (!result.ok) {
      setDeleteError(result.error.message);
      return;
    }
    setDeletePassword("");
    setConfirmEmail("");
    setDeleteOpen(false);
  }

  const emailMatches = confirmEmail.trim().toLowerCase() === session.user.email.toLowerCase();

  return (
    <SafeAreaView style={baseStyles.screen} edges={["top", "left", "right"]}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text
          {...dynamicTypeProps("largeTitle")}
          accessibilityRole="header"
          style={baseStyles.largeTitle}
        >
          Control
        </Text>

        {/* Account & Active Workspace */}
        <View style={styles.section}>
          <Text
            {...dynamicTypeProps("label")}
            accessibilityRole="header"
            style={styles.sectionTitle}
          >
            Account & Workspace
          </Text>
          <Card>
            <View style={styles.accountRow}>
              <View style={baseStyles.grow}>
                <Text {...dynamicTypeProps("heading")} style={baseStyles.heading}>
                  {session.user.name}
                </Text>
                <Text {...dynamicTypeProps("callout")} style={styles.mutedBody}>
                  {session.user.email}
                </Text>
                <Text {...dynamicTypeProps("monoSmall")} style={styles.monoMuted}>
                  {session.serverOrigin}
                </Text>
              </View>
              {session.activeWorkspace ? (
                <StatusPill status="running" label={session.activeWorkspace.role} compact />
              ) : null}
            </View>
            <View style={styles.divider} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Switch workspace, current ${session.activeWorkspace?.name ?? "none"}`}
              disabled={busy || session.workspaces.length === 0}
              onPress={() => {
                setWorkspaceError(undefined);
                setShowWorkspaces(true);
              }}
              style={({ pressed }) => [styles.actionRow, pressed && baseStyles.pressed]}
            >
              <View style={baseStyles.grow}>
                <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                  Active workspace
                </Text>
                <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                  {session.activeWorkspace?.name ?? "No workspace selected"}
                </Text>
              </View>
              <Text {...dynamicTypeProps("label")} style={styles.linkText}>
                Switch
              </Text>
              <TabIcon name="chevron" size={16} color={colors.muted} />
            </Pressable>
          </Card>
        </View>

        {/* Appearance, Widget Privacy & Security */}
        <View style={styles.section}>
          <Text
            {...dynamicTypeProps("label")}
            accessibilityRole="header"
            style={styles.sectionTitle}
          >
            Appearance & Privacy
          </Text>
          <Card>
            <View style={styles.controlBlock}>
              <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                Appearance
              </Text>
              <SegmentedControl<AppearanceMode>
                accessibilityLabel="App appearance mode"
                value={preferences.appearance}
                onChange={(appearance) => setPreferences({ appearance })}
                options={[
                  { value: "system", label: "System" },
                  { value: "light", label: "Light" },
                  { value: "dark", label: "Dark" },
                ]}
              />
            </View>

            <View style={styles.divider} />

            <View style={styles.controlBlock}>
              <View style={styles.rowBetween}>
                <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                  Widget Privacy
                </Text>
                <StatusPill
                  status={preferences.widgetPrivacy === "redacted" ? "pass" : "waiting"}
                  label={preferences.widgetPrivacy === "redacted" ? "Redacted" : "Standard"}
                  compact
                />
              </View>
              <SegmentedControl<WidgetPrivacyMode>
                accessibilityLabel="Widget lock screen privacy"
                value={preferences.widgetPrivacy}
                onChange={(widgetPrivacy) => setPreferences({ widgetPrivacy })}
                options={[
                  { value: "redacted", label: "Redacted Lock Screen" },
                  { value: "standard", label: "Standard" },
                ]}
              />
              <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                Redacted mode hides run titles on Home Screen widgets and the Lock Screen until you
                explicitly opt in.
              </Text>
            </View>

            <View style={styles.divider} />

            <Pressable
              accessibilityRole="link"
              accessibilityLabel="Privacy Policy"
              accessibilityHint="Opens the AgentRail privacy policy in your browser"
              onPress={() => void Linking.openURL("https://agentrail.co/privacy")}
              style={({ pressed }) => [styles.actionRow, pressed && baseStyles.pressed]}
            >
              <View style={baseStyles.grow}>
                <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                  Privacy Policy
                </Text>
                <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                  agentrail.co/privacy
                </Text>
              </View>
              <TabIcon name="chevron" size={16} color={colors.muted} />
            </Pressable>

            <View style={styles.divider} />

            <View style={styles.switchRow}>
              <View style={styles.switchIcon}>
                <TabIcon name="lock" size={18} color={colors.accent} />
              </View>
              <View style={baseStyles.grow}>
                <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                  App Lock
                </Text>
                <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                  Require Face ID, Touch ID, or device passcode
                </Text>
              </View>
              <Switch
                accessibilityLabel="Require App Lock"
                value={preferences.appLockEnabled}
                onValueChange={(appLockEnabled) => setPreferences({ appLockEnabled })}
                trackColor={{ false: colors.borderStrong, true: colors.accent }}
              />
            </View>

            <View style={styles.divider} />

            <View style={styles.switchRow}>
              <View style={styles.switchIcon}>
                <TabIcon name="bell" size={18} color={colors.accent} />
              </View>
              <View style={baseStyles.grow}>
                <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                  Live Activities
                </Text>
                <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                  Follow selected runs on the Lock Screen and Dynamic Island
                </Text>
              </View>
              <Switch
                accessibilityLabel="Enable Live Activities opt-in"
                value={preferences.liveActivityOptIn}
                onValueChange={(liveActivityOptIn) => setPreferences({ liveActivityOptIn })}
                trackColor={{ false: colors.borderStrong, true: colors.accent }}
              />
            </View>

            <View style={styles.divider} />

            <View style={styles.switchRow}>
              <View style={styles.switchIcon}>
                <TabIcon name="control" size={18} color={colors.accent} />
              </View>
              <View style={baseStyles.grow}>
                <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                  Haptic Feedback
                </Text>
                <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                  Subtle tactile confirmation for reviews and tabs
                </Text>
              </View>
              <Switch
                accessibilityLabel="Enable haptic feedback"
                value={preferences.hapticsEnabled}
                onValueChange={(hapticsEnabled) => setPreferences({ hapticsEnabled })}
                trackColor={{ false: colors.borderStrong, true: colors.accent }}
              />
            </View>
          </Card>
        </View>

        {session.workspaceClient && !session.signingOut && (
          <Governance
            key={session.activeWorkspace?.id}
            client={session.workspaceClient}
            manage={
              session.activeWorkspace?.role === "owner" || session.activeWorkspace?.role === "admin"
            }
          />
        )}
        {/* Active Device Sessions */}
        <View style={styles.section}>
          <Text
            {...dynamicTypeProps("label")}
            accessibilityRole="header"
            style={styles.sectionTitle}
          >
            Active Device Sessions
          </Text>
          <Card>
            {loading ? (
              <ActivityIndicator
                accessibilityLabel="Loading device sessions"
                color={colors.accent}
              />
            ) : null}
            {!loading && !error && session.sessions.length === 0 ? (
              <Text {...dynamicTypeProps("callout")} style={baseStyles.muted}>
                No active device sessions.
              </Text>
            ) : null}
            {session.sessions.map((device, index) => {
              const isCurrent = device.deviceSessionId === deviceSessionId;
              return (
                <View
                  key={device.deviceSessionId}
                  style={[styles.deviceRow, index > 0 && styles.deviceDivider]}
                >
                  <View style={[baseStyles.grow, { gap: 4 }]}>
                    <View style={styles.deviceTitleRow}>
                      <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                        {device.deviceName}
                      </Text>
                      {isCurrent ? <StatusPill status="pass" label="This device" compact /> : null}
                    </View>
                    <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                      {platformLabel(device.platform)} · Last used {lastUsed(device.lastUsedAt)}
                    </Text>
                  </View>
                  <Button
                    label="Revoke"
                    accessibilityLabel={`Revoke ${device.deviceName}`}
                    variant="destructive"
                    loading={busyDevice === device.deviceSessionId}
                    disabled={busy}
                    onPress={() => confirmRevoke(device)}
                  />
                </View>
              );
            })}
            {error ? (
              <View style={{ gap: spacing[8] }}>
                <Text accessibilityRole="alert" style={baseStyles.error}>
                  {error}
                </Text>
                <Button
                  label="Reload sessions"
                  icon="refresh"
                  variant="secondary"
                  disabled={busy || loading}
                  onPress={() => void loadSessions()}
                />
              </View>
            ) : null}
          </Card>
        </View>

        {/* Notifications */}
        <View style={styles.section}>
          <Text
            {...dynamicTypeProps("label")}
            accessibilityRole="header"
            style={styles.sectionTitle}
          >
            Notifications
          </Text>
          <Card>
            <View style={styles.rowBetween}>
              <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                Push Notifications
              </Text>
              <StatusPill
                status={
                  notifications.permission === "granted"
                    ? "pass"
                    : notifications.permission === "denied"
                      ? "blocked"
                      : "neutral"
                }
                label={
                  notifications.permission === "granted"
                    ? "Enabled"
                    : notifications.permission === "denied"
                      ? "Denied"
                      : "Not enabled"
                }
                compact
              />
            </View>
            <Text {...dynamicTypeProps("callout")} style={styles.mutedBody}>
              {notifications.permission === "granted"
                ? "Push alerts carry opaque run IDs only and never expose code or titles on your Lock Screen."
                : notifications.permission === "denied"
                  ? "Notifications are disabled in system settings. Enable them to get alerted when approvals wait."
                  : "Receive zero-data push notifications when an agent run needs your review."}
            </Text>
            {notifications.error ? (
              <Text accessibilityRole="alert" style={baseStyles.error}>
                {notifications.error}
              </Text>
            ) : null}
            {notifications.permission !== "granted" || notifications.error ? (
              <Button
                label={
                  notifications.busy
                    ? "Checking notifications…"
                    : notifications.permission === "denied"
                      ? "Open Notification Settings"
                      : "Enable Push Notifications"
                }
                icon="bell"
                variant="secondary"
                loading={notifications.busy}
                disabled={busy || !session.activeWorkspace}
                fullWidth
                onPress={
                  notifications.permission === "denied"
                    ? () => void Linking.openSettings()
                    : notifications.enable
                }
              />
            ) : null}
          </Card>
        </View>

        {/* Sign Out */}
        <Button
          label={session.signingOut ? "Signing out…" : "Sign out"}
          variant="secondary"
          loading={session.signingOut}
          disabled={busy}
          fullWidth
          onPress={() => void controller.signOut()}
        />

        {/* Danger Zone — Delete Account (Apple App Store Guideline 5.1.1(v)) */}
        <View style={styles.section}>
          <Text
            {...dynamicTypeProps("label")}
            accessibilityRole="header"
            style={styles.dangerTitle}
          >
            Danger Zone
          </Text>
          <Card style={styles.dangerCard}>
            <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
              Delete Account
            </Text>
            <Text {...dynamicTypeProps("callout")} style={styles.mutedBody}>
              Permanently delete your hosted AgentRail account, revoke every device session and push
              registration, and remove your personal data.
            </Text>
            <Button
              label="Delete Account…"
              icon="trash"
              variant="destructive"
              disabled={busy}
              fullWidth
              onPress={() => {
                setDeleteError(undefined);
                setConfirmEmail("");
                setDeletePassword("");
                setDeleteOpen(true);
              }}
            />
          </Card>
        </View>

        {Constants.expoConfig?.version ? (
          <Text {...dynamicTypeProps("caption")} style={styles.version}>
            AgentRail Factory {Constants.expoConfig.version}
          </Text>
        ) : null}
      </ScrollView>

      {/* Workspace Switcher Sheet */}
      <NativeSheet
        visible={showWorkspaces}
        title="Switch Workspace"
        subtitle={session.serverOrigin}
        dismissDisabled={selectingWorkspace}
        onClose={() => setShowWorkspaces(false)}
      >
        <View style={{ gap: spacing[8] }}>
          {session.workspaces.map((workspace) => {
            const selected = workspace.id === session.activeWorkspace?.id;
            return (
              <Pressable
                key={workspace.id}
                accessibilityRole="button"
                accessibilityState={{ selected, disabled: selectingWorkspace }}
                disabled={selectingWorkspace}
                onPress={() => void selectWorkspace(workspace.id)}
                style={[styles.workspaceOption, selected && styles.workspaceOptionSelected]}
              >
                <View style={baseStyles.grow}>
                  <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
                    {workspace.name}
                  </Text>
                  <Text {...dynamicTypeProps("caption")} style={baseStyles.muted}>
                    {workspace.slug}
                  </Text>
                </View>
                <StatusPill
                  status={selected ? "running" : "neutral"}
                  label={workspace.role}
                  compact
                />
              </Pressable>
            );
          })}
        </View>
        {workspaceError ? (
          <Text accessibilityRole="alert" style={baseStyles.error}>
            {workspaceError}
          </Text>
        ) : null}
      </NativeSheet>

      {/* Permanent Account Deletion Sheet (App Store Guideline 5.1.1(v)) */}
      <NativeSheet
        visible={deleteOpen}
        title="Delete Account"
        subtitle="Permanent and irreversible"
        closeLabel="Cancel"
        dismissDisabled={deletingAccount}
        onClose={() => {
          setDeletePassword("");
          setDeleteOpen(false);
        }}
      >
        <Card style={styles.dangerCard}>
          <Text {...dynamicTypeProps("subheading")} style={baseStyles.subheading}>
            What will be removed
          </Text>
          <Text {...dynamicTypeProps("callout")} style={styles.mutedBody}>
            • All active device sessions, widget tokens, Live Activities, and push registrations are
            revoked immediately.{"\n"}• Your personal profile, credentials, and workspace
            memberships are permanently removed.{"\n"}• Past approval decisions keep only a
            pseudonymous audit identifier for change-history integrity.{"\n"}• If your organization
            provisions accounts via SCIM or SSO, your administrator may re-provision an account on
            future directory sync.
          </Text>
        </Card>

        <View style={styles.controlBlock}>
          <Text {...dynamicTypeProps("label")} style={baseStyles.label}>
            Type {session.user.email} to confirm
          </Text>
          <TextInput
            accessibilityLabel="Confirm email address"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            placeholder={session.user.email}
            placeholderTextColor={colors.placeholder}
            editable={!deletingAccount}
            value={confirmEmail}
            onChangeText={setConfirmEmail}
            style={baseStyles.input}
          />
        </View>

        <View style={styles.controlBlock}>
          <Text {...dynamicTypeProps("label")} style={baseStyles.label}>
            Password (if your account uses password sign-in)
          </Text>
          <TextInput
            accessibilityLabel="Current password"
            secureTextEntry
            placeholder="Optional for SSO accounts"
            placeholderTextColor={colors.placeholder}
            editable={!deletingAccount}
            value={deletePassword}
            onChangeText={setDeletePassword}
            style={baseStyles.input}
          />
        </View>

        {deleteError ? (
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={baseStyles.error}>
            {deleteError}
          </Text>
        ) : null}

        <Button
          label={deletingAccount ? "Deleting account…" : "Permanently Delete Account"}
          icon="trash"
          variant="destructive"
          loading={deletingAccount}
          disabled={!emailMatches || deletingAccount}
          fullWidth
          onPress={() => void submitDeleteAccount()}
        />
      </NativeSheet>
    </SafeAreaView>
  );
}

const controlStyles = createMobileStyles((colors) =>
  StyleSheet.create({
    content: {
      padding: spacing[16],
      paddingBottom: spacing[32],
      gap: spacing[20],
      width: "100%",
      maxWidth: 720,
      alignSelf: "center",
    },
    section: {
      gap: spacing[8],
    },
    sectionTitle: {
      ...typography.label,
      color: colors.muted,
      textTransform: "uppercase",
      letterSpacing: 0.6,
      paddingHorizontal: spacing[4],
    },
    dangerTitle: {
      ...typography.label,
      color: colors.status.fail.fg,
      textTransform: "uppercase",
      letterSpacing: 0.6,
      paddingHorizontal: spacing[4],
    },
    dangerCard: {
      borderColor: colors.status.fail.border ?? colors.status.fail.fg,
    },
    accountRow: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: spacing[12],
    },
    mutedBody: {
      ...typography.callout,
      color: colors.muted,
    },
    monoMuted: {
      ...typography.monoSmall,
      color: colors.muted,
      marginTop: 2,
    },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.border,
    },
    actionRow: {
      minHeight: minTouchTarget,
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[8],
    },
    linkText: {
      ...typography.label,
      color: colors.accent,
    },
    controlBlock: {
      gap: spacing[8],
    },
    rowBetween: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing[8],
    },
    switchRow: {
      minHeight: minTouchTarget,
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[12],
    },
    switchIcon: {
      width: 32,
      height: 32,
      borderRadius: radii.mobile.md,
      backgroundColor: colors.sunken,
      alignItems: "center",
      justifyContent: "center",
    },
    deviceRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[12],
    },
    deviceDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      paddingTop: spacing[12],
    },
    deviceTitleRow: {
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      gap: spacing[8],
    },
    workspaceOption: {
      minHeight: minTouchTarget,
      flexDirection: "row",
      alignItems: "center",
      gap: spacing[12],
      padding: spacing[12],
      borderRadius: radii.mobile.lg,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.canvas,
    },
    workspaceOptionSelected: {
      borderColor: colors.accent,
      backgroundColor: colors.selectedBg,
    },
    version: {
      ...typography.caption,
      color: colors.muted,
      textAlign: "center",
    },
  }),
);
