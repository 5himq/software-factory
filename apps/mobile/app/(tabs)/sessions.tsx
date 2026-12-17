import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { FlatList, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileSession } from "../../src/auth/context.tsx";
import { useMobileInbox } from "../../src/inbox/context.tsx";
import { QrPairSheet } from "../../src/pairing/QrPairSheet.tsx";
import {
  getLanOnly,
  pairingTransportAvailable,
  qrScanner,
  setLanOnly,
  usePairing,
} from "../../src/pairing/runtime.ts";
import {
  filterSessions,
  type SessionSegment,
  type SessionsState,
  segmentCounts,
} from "../../src/sessions/controller.ts";
import { useSessionsRuntime } from "../../src/sessions/runtime.ts";
import { SessionCard } from "../../src/sessions/SessionCard.tsx";
import {
  Button,
  Card,
  EmptyState,
  SegmentedControl,
  StatusPill,
} from "../../src/ui/components/index.ts";
import { dynamicTypeProps, spacing, useMobileTheme } from "../../src/ui/theme.ts";

const REFRESH_MS = 5_000;
const NONE: SessionsState = { sessions: [], loading: false, runners: [], allowRemoteInput: {} };
const noSubscription = () => () => {};
const noSnapshot = () => NONE;

export default function SessionsScreen() {
  const { state } = useMobileSession();
  const { inbox, controller: inboxController } = useMobileInbox();
  const { colors, styles: base } = useMobileTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ sessionId?: string }>();
  const runtime = useSessionsRuntime();
  const { state: paired, controller: pairing } = usePairing();
  const feed = useSyncExternalStore(
    runtime?.feed.subscribe ?? noSubscription,
    runtime?.feed.getSnapshot ?? noSnapshot,
    runtime?.feed.getSnapshot ?? noSnapshot,
  );

  const [segment, setSegment] = useState<SessionSegment>("active");
  const [pairingOpen, setPairingOpen] = useState(false);
  const [lanOnly, setLanOnlyState] = useState(getLanOnly);
  const [pulling, setPulling] = useState(false);

  const refresh = useCallback(async () => {
    await runtime?.feed.refresh();
  }, [runtime]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      const interval = setInterval(() => void refresh(), REFRESH_MS);
      return () => clearInterval(interval);
    }, [refresh]),
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload when the live event cursor advances.
  useEffect(() => {
    void refresh();
  }, [refresh, inbox.lastEventId]);

  // A deep link lands here with the session to open.
  useEffect(() => {
    if (!params.sessionId || !runtime) return;
    router.setParams({ sessionId: "" });
    router.push({ pathname: "/sessions/[sessionId]", params: { sessionId: params.sessionId } });
  }, [params.sessionId, runtime, router]);

  if (state.status !== "signed_in") return null;

  const host = paired.activeHostId;
  const sessions = filterSessions(feed.sessions, segment, host);
  const counts = segmentCounts(feed.sessions, host);
  const runners = feed.runners.filter((entry) => host === "all" || entry.hostId === host);
  const hosts = [
    { id: "all", label: "All hosts" },
    { id: "hosted", label: "Hosted" },
    ...paired.hosts.map(({ record, connected }) => ({
      id: record.hostId,
      label: connected ? record.hostName : `${record.hostName} (offline)`,
    })),
  ];

  async function pull() {
    setPulling(true);
    void inboxController.resumeStream();
    await refresh();
    setPulling(false);
  }

  return (
    <SafeAreaView style={base.screen} edges={["top", "left", "right"]}>
      <FlatList
        data={sessions}
        keyExtractor={(session) => session.key}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            onRefresh={() => void pull()}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.row}>
              <View style={base.grow}>
                <Text
                  {...dynamicTypeProps("largeTitle")}
                  accessibilityRole="header"
                  style={base.largeTitle}
                >
                  Sessions
                </Text>
                <Text {...dynamicTypeProps("caption")} style={base.muted}>
                  Hosted runs and paired desktops
                </Text>
              </View>
              <Button label="Pair Desktop" icon="qr" onPress={() => setPairingOpen(true)} />
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.hosts}
            >
              {hosts.map((entry) => (
                <Button
                  key={entry.id}
                  label={entry.label}
                  variant={host === entry.id ? "primary" : "secondary"}
                  accessibilityLabel={`Show ${entry.label}${host === entry.id ? ", selected" : ""}`}
                  onPress={() => pairing.setActiveHost(entry.id)}
                />
              ))}
            </ScrollView>

            <SegmentedControl<SessionSegment>
              accessibilityLabel="Filter sessions"
              value={segment}
              onChange={setSegment}
              options={[
                { value: "active", label: "Active", count: counts.active },
                { value: "needs_input", label: "Needs Input", count: counts.needs_input },
                { value: "idle", label: "Idle", count: counts.idle },
                { value: "all", label: "All", count: counts.all },
              ]}
            />

            {feed.error ? (
              <Text accessibilityRole="alert" style={base.error}>
                {feed.error}
              </Text>
            ) : null}
            {feed.notice ? (
              <Text accessibilityLiveRegion="polite" style={base.muted}>
                {feed.notice}
              </Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          !feed.loading ? (
            <EmptyState
              icon="sessions"
              title={segment === "needs_input" ? "No sessions waiting on you" : "No sessions"}
              description="Start a task from the Runs tab, or pair a desktop to watch its agents."
              actionLabel="Open Runs"
              onAction={() => router.push("/(tabs)/runs")}
            />
          ) : undefined
        }
        ListFooterComponent={
          runners.length > 0 ? (
            <View style={styles.header}>
              <Text {...dynamicTypeProps("label")} style={base.label}>
                Remote runners
              </Text>
              {runners.map(({ hostId, hostName, runner }) => (
                <Card key={`${hostId}~${runner.id}`} style={styles.runner}>
                  <View style={styles.row}>
                    <Text {...dynamicTypeProps("subheading")} style={[base.subheading, base.grow]}>
                      {runner.alias}
                    </Text>
                    <StatusPill
                      status={runner.status === "online" ? "pass" : "neutral"}
                      label={runner.status}
                      compact
                    />
                  </View>
                  <View style={styles.row}>
                    <Text {...dynamicTypeProps("caption")} style={[base.muted, base.grow]}>
                      {hostName}
                      {runner.version ? ` · ${runner.version}` : ""}
                    </Text>
                    <Button
                      label="Upgrade"
                      variant="secondary"
                      accessibilityLabel={`Upgrade runner ${runner.alias}`}
                      disabled={!feed.allowRemoteInput[hostId]}
                      onPress={() => void runtime?.feed.upgradeRunner(hostId, runner.id)}
                    />
                  </View>
                </Card>
              ))}
            </View>
          ) : undefined
        }
        renderItem={({ item }) => (
          <SessionCard
            session={item}
            onPress={() =>
              router.push({ pathname: "/sessions/[sessionId]", params: { sessionId: item.key } })
            }
          />
        )}
      />

      <QrPairSheet
        visible={pairingOpen}
        controller={pairing}
        onClose={() => setPairingOpen(false)}
        scanner={qrScanner}
        transportAvailable={pairingTransportAvailable}
        lanOnly={lanOnly}
        onLanOnlyChange={(value) => {
          setLanOnly(value);
          setLanOnlyState(value);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  list: {
    padding: spacing[16],
    paddingBottom: spacing[32],
    gap: spacing[12],
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
  header: { gap: spacing[12], marginBottom: spacing[4] },
  row: { flexDirection: "row", alignItems: "center", gap: spacing[12] },
  hosts: { gap: spacing[8] },
  runner: { gap: spacing[8] },
});
