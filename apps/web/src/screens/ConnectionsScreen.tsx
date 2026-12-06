/**
 * Connections: the MCP servers this factory can connect, whether you and the team hold a grant
 * for each, and the Connect flow.
 *
 * Solo mode over the API (P2-F57, on P2-F47's routes): the owner on loopback sees the servers and
 * connects each with one Connect, using `team`, the one grant this machine's runs use; there is no
 * "for me or for the team" choice. A factory with no MCP configured (404) says so, and how to add
 * it. The fixture demo keeps Phase 1's placeholder in solo mode.
 */
import { useState } from "react";
import { ConnectFlowWith } from "../components/team/ConnectFlow.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "../components/ui/card.tsx";
import { Dialog } from "../components/ui/dialog.tsx";
import { EmptyState } from "../components/ui/empty-state.tsx";
import { Skeleton } from "../components/ui/skeleton.tsx";
import { NO_MCP } from "../data/client.ts";
import { useConnections, useFactory, useNode, useViewer } from "../data/react.tsx";
import { replicaText } from "../model/access.ts";
import {
  type Grant,
  mayConnect,
  type Scope,
  type ServerRow,
  serverRows,
  whyNotConnect,
} from "../model/connections.ts";
import { DemoConnectionsScreen } from "./SettingsScreens.tsx";

/**
 * `/connections`: the factory's servers and the Connect flow, in team mode and in solo mode over
 * the API; the solo fixture demo keeps Phase 1's placeholder. `connect` (and `scope`, from a
 * blocked run's link) opens the flow for that server.
 */
export function ConnectionsRoute({
  connect,
  scope,
}: {
  connect?: string | undefined;
  scope?: Scope | undefined;
}) {
  const viewer = useViewer();
  const { client } = useFactory();
  if (viewer.mode !== "team" && client.source === "fixtures") return <DemoConnectionsScreen />;
  return (
    <ConnectionsScreen
      {...(connect ? { initial: connect } : {})}
      {...(connect && scope ? { need: scope } : {})}
    />
  );
}

const when = (at: string | undefined) => {
  if (!at) return "";
  const t = Date.parse(at);
  return Number.isFinite(t) ? ` · since ${new Date(t).toLocaleDateString()}` : "";
};

/** Whose grant runs use on this server (`servers[].grant`), in a person's words. */
const RUNS_USE: Record<Grant, string> = {
  team: "Runs use the team's connection.",
  requester:
    "Runs use their requester's own connection; the team's only for a requester who isn't in the directory.",
};

/** Solo mode: one grant, which every run on this machine uses. */
const SOLO_RUNS_USE = "This machine's runs use this connection.";

function Grants({ row, solo }: { row: ServerRow; solo: boolean }) {
  if (solo) {
    // One grant: the server sends it as both scopes
    const grant = row.team ?? row.own;
    return (
      <span className="sf-conn__grants">
        {grant ? (
          <Badge tone="success" dot data-grant="solo">
            connected{when(grant.connectedAt)}
          </Badge>
        ) : (
          <Badge tone="warning" dot data-grant="none">
            not connected
          </Badge>
        )}
      </span>
    );
  }
  return (
    <span className="sf-conn__grants">
      {row.own ? (
        <Badge tone="success" dot data-grant="own">
          yours{when(row.own.connectedAt)}
        </Badge>
      ) : null}
      {row.team ? (
        <Badge tone="success" dot data-grant="team">
          the team's{when(row.team.connectedAt)}
        </Badge>
      ) : null}
      {!row.own && !row.team ? (
        <Badge tone="warning" dot data-grant="none">
          not connected
        </Badge>
      ) : null}
    </span>
  );
}

/** The factory has no MCP servers: what to do about it, for the owner or a teammate. */
function NoServers({ solo }: { solo: boolean }) {
  return (
    <EmptyState
      title="No MCP servers configured"
      text={
        solo ? (
          <span data-no-mcp>
            This factory has no MCP servers, so agents can't use any. Add them under{" "}
            <code>integrations.mcp</code> in <code>factory.yaml</code> and restart{" "}
            <code>factory up</code>. Then connect each one here, or with{" "}
            <code>factory connect &lt;server&gt;</code>.
          </span>
        ) : (
          <span data-no-mcp>
            This factory has no MCP servers configured. Its operator adds them under{" "}
            <code>integrations.mcp</code> in <code>factory.yaml</code>.
          </span>
        )
      }
      tall
    />
  );
}

/** The screen; `live` stands in for the connections list in tests (no effects on the server). */
export function ConnectionsScreen({
  initial,
  need,
  live,
}: {
  initial?: string;
  /** With `initial`, from a blocked run's link: whose grant that run needs */
  need?: Scope;
  live?: Pick<ReturnType<typeof useConnections>, "data" | "error" | "reload">;
}) {
  const viewer = useViewer();
  const node = useNode();
  const loaded = useConnections();
  const list = live ?? loaded;
  const solo = viewer.mode !== "team";
  const [open, setOpen] = useState<string | undefined>(initial);
  const [busy, setBusy] = useState(false);
  const canAny = mayConnect(viewer, node, "own") || mayConnect(viewer, node, "team");
  const rows = list.data ? serverRows(list.data) : undefined;

  return (
    <div className="sf-page sf-conn">
      <header className="sf-page__head">
        <h1>Connections</h1>
        <span className="sf-muted">
          {solo
            ? "MCP servers this machine's runs may use. The factory holds the grants; agents never see a token."
            : "MCP servers agents may use. The factory holds the grants; agents never see a token."}
        </span>
      </header>
      {initial && (
        <p className="sf-connection-callout">
          A run is waiting on <strong>{initial}</strong>. Connect it below — the factory re-checks
          automatically and resumes the run.
        </p>
      )}
      {node?.role === "replica" ? <p className="sf-muted">{replicaText(node)}</p> : null}
      {!canAny && node?.role !== "replica" ? (
        <p className="sf-muted">{whyNotConnect("own")}: you can see what is connected.</p>
      ) : null}
      {list.error === NO_MCP && !list.data ? (
        <NoServers solo={solo} />
      ) : list.error && !list.data ? (
        <EmptyState title="Couldn't load the connections" text={list.error} tall />
      ) : !rows ? (
        <Skeleton height={180} />
      ) : rows.length === 0 ? (
        <NoServers solo={solo} />
      ) : (
        <ul className="sf-cards">
          {rows.map((row) => {
            const connected = Boolean(row.own || row.team);
            const scope = row.name === initial ? need : undefined;
            const needsAttention = !connected || (!solo && scope !== undefined && !row[scope]);
            return (
              <li
                key={row.name}
                className="sf-connection-row"
                data-server={row.name}
                data-connection-attention={needsAttention || undefined}
              >
                <Card className="sf-connection-card">
                  <CardHeader
                    title={<code>{row.name}</code>}
                    description={row.resource}
                    titleAs="h2"
                    action={<Grants row={row} solo={solo} />}
                  />
                  <CardContent>
                    {row.scopes.length > 0 ? (
                      <p className="sf-muted">Asks for: {row.scopes.join(", ")}</p>
                    ) : null}
                    {solo ? (
                      <p className="sf-muted" data-runs-use="solo">
                        {SOLO_RUNS_USE}
                      </p>
                    ) : row.grant ? (
                      <p className="sf-muted" data-runs-use={row.grant}>
                        {RUNS_USE[row.grant]}
                      </p>
                    ) : null}
                    {canAny ? (
                      <Button
                        size="sm"
                        variant={needsAttention ? "primary" : "secondary"}
                        onClick={() => setOpen(row.name)}
                      >
                        {needsAttention ? `Connect ${row.name}` : "Connect again"}
                      </Button>
                    ) : null}
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      {open !== undefined && list.error !== NO_MCP && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) {
              setOpen(undefined);
              list.reload();
            }
          }}
          title={`Connect ${open}`}
          description={
            busy ? "Closing this ends the attempt." : "Sign in to the server to grant access."
          }
        >
          <ConnectFlowWith
            server={open}
            scope={initial === open ? need : undefined}
            connections={list.data}
            onListChanged={list.reload}
            onBusy={setBusy}
          />
        </Dialog>
      )}
    </div>
  );
}
