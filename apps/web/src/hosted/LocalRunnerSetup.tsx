import { type FormEvent, useEffect, useState } from "react";
import { Badge, type BadgeTone } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "../components/ui/card.tsx";
import { TextField } from "../components/ui/text-field.tsx";
import { toast } from "../components/ui/toaster.tsx";
import { canStartHostedWork, type HostedClient, type LocalRunnerView } from "./client.ts";
import { useHostedAction, useHostedWorkspace, useWorkspaceQuery } from "./context.tsx";

const prerequisites =
  "git clone https://github.com/agentrail-co/software-factory.git && cd software-factory && bun install";
const readRunners = async (client: HostedClient, id: string) => (await client.runners(id)).runners;
const statusTone: Record<LocalRunnerView["status"], BadgeTone> = {
  online: "success",
  pending: "warning",
  offline: "neutral",
};

export function LocalRunnerSetup() {
  const { client, workspace, updateCount } = useHostedWorkspace();
  const { id } = workspace;
  const {
    data: runners,
    setData,
    loading,
    error,
    retry,
  } = useWorkspaceQuery(client, id, readRunners);
  const action = useHostedAction();
  const [name, setName] = useState("my-macbook");
  const [setup, setSetup] = useState<{ runnerId: string; command: string }>();
  const canManage = canStartHostedWork(workspace.role);
  const online = runners?.filter((runner) => runner.status === "online").length;
  const onlineCount = online ?? workspace.onlineRunnerCount ?? 0;
  const busy = action.busy || loading;
  const hasRunners = Boolean(runners?.length);

  useEffect(() => {
    if (online !== undefined) updateCount("onlineRunnerCount", online);
  }, [online, updateCount]);

  useEffect(() => {
    if (busy || error || !hasRunners) return;
    const timer = window.setTimeout(retry, 5000);
    return () => window.clearTimeout(timer);
  }, [busy, error, hasRunners, retry]);

  const generate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || setup || !runners || !name.trim()) return;
    void action.run(async () => {
      const { runner, setupCommand } = await client.createRunner(id, { name: name.trim() });
      setData((current) => [...(current ?? []).filter((item) => item.id !== runner.id), runner]);
      setSetup({ runnerId: runner.id, command: setupCommand });
      retry();
    });
  };

  const revoke = (runner: LocalRunnerView) => {
    if (busy || !runners) return;
    void action.run(async () => {
      await client.revokeRunner(id, runner.id);
      setData((current) => current?.filter((item) => item.id !== runner.id));
      setSetup((current) => (current?.runnerId === runner.id ? undefined : current));
      retry();
      toast.success("Local runner revoked");
    });
  };

  const refresh = (
    <Button type="button" variant="secondary" disabled={busy} onClick={retry}>
      Refresh status
    </Button>
  );
  const setupRunner = runners?.find((runner) => runner.id === setup?.runnerId);

  return (
    <Card as="section" className="sf-card" id="local-runner">
      <CardHeader
        title="Step 3 · Local runner"
        titleAs="h2"
        action={onlineCount > 0 ? <Badge tone="success">{onlineCount} online</Badge> : undefined}
      />
      <CardContent>
        {onlineCount > 0 ? (
          <p className="sf-hosted-runner-ready" role="status">
            <strong>Local runner online</strong> — tasks run directly on your machine with real
            Docker gates.
          </p>
        ) : (
          <p className="sf-muted">
            Run Claude Code or Codex tasks and Docker gates on your Mac or Linux machine. The runner
            connects over outbound HTTPS.
          </p>
        )}
        {!runners && loading && <p role="status">Loading local runners…</p>}
        {runners?.length === 0 && <p className="sf-muted">No local runners registered yet.</p>}
        {hasRunners && (
          <ul className="sf-hosted-list">
            {runners?.map((runner) => (
              <li key={runner.id}>
                <div className="sf-hosted-actions">
                  <strong>{runner.name}</strong>
                  <Badge tone={statusTone[runner.status]}>{runner.status}</Badge>
                </div>
                <div className="sf-hosted-actions">
                  {runner.capabilities.claude && <Badge>Claude CLI ✓</Badge>}
                  {runner.capabilities.codex && <Badge>Codex CLI ✓</Badge>}
                  {runner.capabilities.docker && <Badge>Docker ✓</Badge>}
                  {runner.capabilities.os && <Badge>{runner.capabilities.os}</Badge>}
                </div>
                <div className="sf-hosted-actions">
                  <span className="sf-muted">
                    {runner.lastSeenAt ? (
                      <>
                        Last seen{" "}
                        <time dateTime={runner.lastSeenAt}>
                          {new Date(runner.lastSeenAt).toLocaleString()}
                        </time>
                      </>
                    ) : (
                      "No check-in yet"
                    )}
                  </span>
                  {canManage && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      aria-label={`Revoke ${runner.name}`}
                      onClick={() => revoke(runner)}
                    >
                      Revoke
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {canManage ? (
          <form className="sf-form" onSubmit={generate}>
            <TextField
              label="Runner name"
              value={name}
              placeholder="my-macbook"
              maxLength={64}
              onChange={(event) => setName(event.target.value)}
              disabled={action.busy || Boolean(setup)}
              required
            />
            <div className="sf-hosted-actions">
              <Button type="submit" disabled={busy || !runners || !name.trim() || Boolean(setup)}>
                Generate runner token
              </Button>
              {refresh}
            </div>
          </form>
        ) : (
          refresh
        )}
        {(action.error || error) && (
          <p className="sf-hosted-error" role="alert">
            {action.error || error}
          </p>
        )}
        {setup && (
          <div className="sf-hosted-runner-setup">
            <RunnerSetupCommands command={setup.command} status={setupRunner?.status} />
            <div className="sf-hosted-actions">
              {refresh}
              <Button variant="ghost" onClick={() => setSetup(undefined)}>
                Dismiss
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function RunnerSetupCommands({
  command,
  status,
}: {
  command: string;
  status?: LocalRunnerView["status"];
}) {
  const checkedIn = status === "online";
  const steps = [
    {
      title: "Prerequisites",
      command: prerequisites,
      hint: (
        <>
          Requires Bun ≥ 1.4.5. If you already have this repo, open it and run{" "}
          <code>bun install</code>. Sign in with <code>claude auth login</code> or{" "}
          <code>codex login</code> to use your subscription.
        </>
      ),
    },
    {
      title: "Quick connectivity test",
      command: `${command} --dry-run`,
      hint: (
        <>
          Set <code>--repo-dir</code> to your project path. Wait for check-in, then stop the test
          with Ctrl+C.
        </>
      ),
    },
    {
      title: "Start runner",
      command,
      hint: (
        <>
          Use the same <code>--repo-dir</code> path and leave the runner running to accept work.
        </>
      ),
    },
  ];
  return (
    <>
      <h3>Set up your runner</h3>
      <p className="sf-hosted-runner-warning">
        Copy the start command now. The token is shown only once.
      </p>
      {/* biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics with list-style: none. */}
      <ol className="sf-hosted-runner-commands" aria-label="Terminal commands" role="list">
        {steps.map((step, index) => (
          <li key={step.title}>
            <div className="sf-cmdbox">
              <div className="sf-cmdbox__bar">
                <strong>
                  {index + 1}. {step.title}
                </strong>
                <button
                  type="button"
                  className="sf-cmdbox__copy"
                  aria-label={`Copy ${step.title.toLowerCase()} command`}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(step.command);
                      toast.success("Copied command");
                    } catch {
                      toast.error("Couldn't copy command", {
                        description: "Select and copy the command manually.",
                      });
                    }
                  }}
                >
                  Copy
                </button>
              </div>
              <pre className="sf-cmdbox__code">
                <code>{step.command}</code>
              </pre>
            </div>
            <p className="sf-muted">{step.hint}</p>
          </li>
        ))}
      </ol>
      <p className="sf-hosted-runner-status" data-online={checkedIn} role="status">
        <span aria-hidden="true" />
        {checkedIn ? "Runner checked in" : "Waiting for runner check-in…"}
      </p>
    </>
  );
}
