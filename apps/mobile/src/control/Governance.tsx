import type { ResourcesResponse } from "@agentrail/contracts";
import type { FactoryClient } from "@agentrail/sdk";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { Button, Card, NativeSheet } from "../ui/components/index.ts";
import { tabularNums, useMobileTheme } from "../ui/theme.ts";
import { type ControlData, loadControl, type PrunePreview, previewPrune } from "./controller.ts";

function DiskPruner({
  resources,
  client,
  manage,
}: {
  resources: ResourcesResponse;
  client: FactoryClient;
  manage: boolean;
}) {
  const { styles } = useMobileTheme();
  const [scan, setScan] = useState(resources);
  const [preview, setPreview] = useState<PrunePreview>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function inspect() {
    setBusy(true);
    setNotice("");
    const result = await previewPrune(client, scan);
    setBusy(false);
    if (result.ok) setPreview(result.value);
    else setNotice(result.error.message);
  }
  async function confirm() {
    if (!preview || busy) return;
    setBusy(true);
    const result = await preview.confirm();
    setPreview(undefined);
    setNotice(
      result.ok
        ? `Pruned ${result.value.pruned.length} worktrees · ${result.value.reclaimedBytes.toLocaleString()} bytes reclaimed · ${result.value.skipped.length} skipped`
        : result.error.message,
    );
    const next = await client.listResources();
    if (next.ok) setScan(next.value);
    setBusy(false);
  }
  return (
    <Card>
      <Text style={styles.subheading}>Worktree disk usage</Text>
      <Text style={[styles.body, tabularNums]}>
        {scan.totalWorktrees} worktrees · {scan.staleWorktrees} stale ·{" "}
        {scan.totalBytes.toLocaleString()} bytes
      </Text>
      {scan.worktrees.map((w) => (
        <Text key={w.path} style={styles.muted}>
          {w.branch ?? w.path} ·{" "}
          {w.main ? "main" : (w.activeRunId ?? (w.stale ? "stale" : "current"))} ·{" "}
          {w.sizeBytes.toLocaleString()} bytes
        </Text>
      ))}
      {manage && !preview && (
        <Button
          label="Preview prune"
          variant="secondary"
          loading={busy}
          disabled={!scan.staleWorktrees}
          onPress={() => void inspect()}
        />
      )}
      {preview && (
        <>
          <Text style={styles.label}>
            Dry run · {preview.summary.reclaimedBytes.toLocaleString()} bytes reclaimable
          </Text>
          {preview.summary.pruned.map((path) => (
            <Text key={path} style={styles.callout}>
              {path}
            </Text>
          ))}
          {preview.summary.skipped.map((s) => (
            <Text key={s.path} style={styles.muted}>
              Skipped {s.path} · {s.reason}
            </Text>
          ))}
          {!!preview.summary.pruned.length && (
            <Button
              label="Permanently prune listed worktrees"
              variant="destructive"
              loading={busy}
              onPress={() => void confirm()}
            />
          )}
          <Button
            label="Cancel"
            variant="ghost"
            disabled={busy}
            onPress={() => setPreview(undefined)}
          />
        </>
      )}
      {!!notice && (
        <Text accessibilityLiveRegion="polite" style={styles.callout}>
          {notice}
        </Text>
      )}
    </Card>
  );
}

export function Governance({ client, manage }: { client: FactoryClient; manage: boolean }) {
  const { styles } = useMobileTheme();
  const [data, setData] = useState<ControlData>();
  const [panel, setPanel] = useState<string>();
  const [revision, setRevision] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A manual refresh reloads this workspace.
  useEffect(() => {
    let active = true;
    void loadControl(client).then((result) => {
      if (active) setData(result);
    });
    return () => {
      active = false;
    };
  }, [client, revision]);
  if (!data) return null;
  const { nodes, resources, connections, directory, policy, errors } = data;
  const runners = "Runners & Worktree Disk Pruner";
  const mcp = "MCP Connections";
  const team = "Team Directory & Policy";
  const panels = [
    (nodes || resources) && runners,
    connections && mcp,
    (directory || policy) && team,
  ].filter((p) => p !== undefined);
  if (!panels.length && !errors.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.label}>Workspace controls</Text>
      {panels.map((name) => (
        <Button key={name} label={name} variant="secondary" onPress={() => setPanel(name)} />
      ))}
      {errors.length > 0 && <Text style={styles.error}>{errors.join("\n")}</Text>}
      <Button label="Refresh controls" variant="ghost" onPress={() => setRevision(revision + 1)} />
      {panel && (
        <NativeSheet
          visible
          title={panel}
          onClose={() => {
            setPanel(undefined);
            setRevision(revision + 1);
          }}
        >
          {panel === runners && (
            <>
              {resources && <DiskPruner resources={resources} client={client} manage={manage} />}
              {nodes && !nodes.nodes.length && (
                <Text style={styles.muted}>No runners registered.</Text>
              )}
              {nodes?.nodes.map((node) => (
                <Card key={node.id}>
                  <Text style={styles.subheading}>
                    {node.id} · {node.state}
                  </Text>
                  <Text style={styles.callout}>
                    {node.roles.join(", ")} · {node.transport}
                  </Text>
                  {node.capacity && (
                    <Text style={styles.muted}>
                      {node.capacity.free} of {node.capacity.agents} slots free
                    </Text>
                  )}
                  {node.running?.map((job) => (
                    <Text key={job.runId + job.stage.id} style={styles.muted}>
                      {job.runId} · {job.stage.id}
                    </Text>
                  ))}
                </Card>
              ))}
            </>
          )}
          {panel === mcp && connections && (
            <>
              {!connections.servers.length && (
                <Text style={styles.muted}>No MCP servers configured.</Text>
              )}
              {connections.servers.map((server) => {
                const grants = connections.connections.filter((c) => c.server === server.name);
                return (
                  <Card key={server.name}>
                    <Text style={styles.subheading}>{server.name}</Text>
                    <Text style={styles.muted}>{server.resource}</Text>
                    {!grants.length && <Text style={styles.muted}>Disconnected</Text>}
                    {grants.map((c) => (
                      <Text key={c.scope + c.resource} style={styles.callout}>
                        {c.scope} · {c.scopes.join(", ")}
                      </Text>
                    ))}
                  </Card>
                );
              })}
            </>
          )}
          {panel === team && (
            <>
              {policy && (
                <Card>
                  <Text style={styles.subheading}>Team Policy · v{policy.version}</Text>
                  <Text style={styles.callout}>
                    {policy.policy?.description ??
                      (policy.policy ? "Effective policy" : "No policy set")}
                  </Text>
                  {policy.policy && (
                    <Text style={styles.mono} selectable>
                      {JSON.stringify(policy.policy.spec, null, 2)}
                    </Text>
                  )}
                </Card>
              )}
              {directory?.users.map((user) => (
                <Card key={user.id}>
                  <Text style={styles.subheading}>
                    {user.displayName ?? user.id}
                    {directory.owner === user.id ? " · Owner" : ""}
                  </Text>
                  <Text style={styles.callout}>
                    {user.roles.join(", ")} · {user.status}
                  </Text>
                </Card>
              ))}
            </>
          )}
        </NativeSheet>
      )}
    </View>
  );
}
