/**
 * Runners and Connections (thin placeholders on fixture data). The Connections placeholder is the
 * solo fixture demo's only (`ConnectionsRoute`); solo mode over the API and team mode use the real
 * screen.
 */
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "../components/ui/card.tsx";
import { toast } from "../components/ui/toaster.tsx";
import { useFactory } from "../data/react.tsx";
import { plural } from "../lib/format.ts";

const POOLS = [
  {
    id: "laptop",
    detail: "Avery's laptop · default devcontainer · 4 CPU / 8 GB",
    leased: 1,
    total: 2,
    ok: true,
  },
  { id: "cloud", detail: "Hosted sandboxes · default runner", leased: 4, total: 4, ok: false },
  {
    id: "bench",
    detail: "mini-1, mini-2 · exclusive, pinned CPUs, fixed governor",
    leased: 1,
    total: 2,
    ok: true,
  },
];

export function RunnersScreen() {
  const leased = POOLS.reduce((sum, pool) => sum + pool.leased, 0);
  const capacity = POOLS.reduce((sum, pool) => sum + pool.total, 0);
  const full = POOLS.filter((pool) => pool.leased >= pool.total);
  return (
    <div className="sf-page">
      <header className="sf-page__head">
        <h1>Runners</h1>
        <span className="sf-muted">Pools that runs are routed to</span>
      </header>
      <section className="sf-ops-strip" aria-label="Runner capacity">
        <strong>
          {leased}/{capacity} runner slots leased
        </strong>
        {full.length > 0 && (
          <p className="sf-ops-detail">
            <strong className="sf-ops-warning">
              {full.map((pool) => `${pool.id} (${pool.leased}/${pool.total})`).join(", ")} at
              capacity.
            </strong>{" "}
            Route new runs to a pool with free slots or add capacity.
          </p>
        )}
      </section>
      <ul className="sf-cards">
        {POOLS.map((p) => (
          <li key={p.id}>
            <Card>
              <CardHeader
                title={<code>{p.id}</code>}
                description={p.detail}
                titleAs="h2"
                action={
                  <Badge tone={p.ok ? "success" : "warning"} dot>
                    {p.leased}/{p.total} leased
                  </Badge>
                }
              />
              <CardContent>
                <meter
                  className="sf-pool-meter"
                  data-full={p.leased >= p.total}
                  aria-label={`${p.id} utilization`}
                  value={p.leased}
                  max={p.total}
                />
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}

const CONNECTIONS = [
  {
    id: "github",
    label: "GitHub App",
    detail: "acme org · checks, PRs, merge queue",
    connected: true,
  },
  {
    id: "slack",
    label: "Slack",
    detail: "#factory · low-tier approvals and questions",
    connected: true,
  },
  {
    id: "datadog",
    label: "Datadog",
    detail: "read-only queries for sre.investigate",
    connected: true,
  },
  {
    id: "sentry",
    label: "Sentry",
    detail: "needed by sre.investigate (checkout latency p99 is blocked)",
    connected: false,
  },
  { id: "pagerduty", label: "PagerDuty", detail: "incident intake", connected: true },
];

export function sortDemoConnections<T extends { connected: boolean }>(
  connections: readonly T[],
): T[] {
  return [...connections].sort((a, b) => Number(a.connected) - Number(b.connected));
}

export function DemoConnectionsScreen() {
  const { client } = useFactory();
  const connections = sortDemoConnections(CONNECTIONS);
  const disconnected = connections.filter((connection) => !connection.connected);
  const missing = new Intl.ListFormat("en").format(
    disconnected.map((connection) => connection.label),
  );
  return (
    <div className="sf-page">
      <header className="sf-page__head">
        <h1>Connections</h1>
        <span className="sf-muted">
          MCP grants and integrations; agents never hold the credentials
        </span>
      </header>
      {disconnected.length > 0 && (
        <div className="sf-ops-strip sf-ops-strip--attention">
          <p className="sf-ops-detail">
            <strong>{plural(disconnected.length, "integration")} not connected</strong>
            {" — connect "}
            {missing} below to resume blocked runs.
          </p>
        </div>
      )}
      <ul className="sf-cards">
        {connections.map((c) => (
          <li key={c.id}>
            <Card>
              <CardHeader
                title={c.label}
                description={c.detail}
                titleAs="h2"
                action={
                  c.connected ? (
                    <Badge tone="success" dot>
                      connected
                    </Badge>
                  ) : (
                    <Badge tone="warning" dot>
                      not connected
                    </Badge>
                  )
                }
              />
              {!c.connected && (
                <CardContent>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={async () => {
                      const r = await client.act("r_sre1", { kind: "connect", connection: c.id });
                      toast[r.ok ? "success" : "error"](
                        r.ok ? "Sentry connected" : r.error,
                        r.ok ? { description: "The blocked investigation resumes." } : undefined,
                      );
                    }}
                  >
                    Connect {c.label}
                  </Button>
                </CardContent>
              )}
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
