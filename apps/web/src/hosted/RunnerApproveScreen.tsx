import { useState } from "react";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "../components/ui/card.tsx";
import { Select } from "../components/ui/select.tsx";
import { TextField } from "../components/ui/text-field.tsx";
import {
  canStartHostedWork,
  type HostedClient,
  type RunnerDevicePreview,
  type WorkspaceSummary,
} from "./client.ts";
import { useHostedAction } from "./context.tsx";

/** `/runner/approve` opens the approval screen; the code itself is never read from the URL. */
export function isRunnerApprovalPath(path: string) {
  return path === "/runner/approve" || path === "/runner/approve/";
}

/** The form's user code, in the `XXXX-XXXX` shape the API stores. */
export function normalizeDeviceCode(code: string) {
  const stripped = code.replace(/[\s-]/g, "");
  // Check the typed characters, not the uppercased ones: ß uppercases to SS, so four of them would
  // otherwise become a valid-looking code that the approver never typed.
  if (!/^[A-Za-z0-9]{8}$/.test(stripped)) return undefined;
  const normalized = stripped.toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(normalized)) return undefined;
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

export async function previewDevice(client: HostedClient, workspaceId: string, code: string) {
  const userCode = normalizeDeviceCode(code);
  if (!userCode) throw new Error("Enter the device code shown in your terminal.");
  return client.previewRunnerDevice(workspaceId, userCode);
}

export async function approveDevice(
  client: HostedClient,
  workspaceId: string,
  code: string,
  name: string,
) {
  const userCode = normalizeDeviceCode(code);
  if (!userCode) throw new Error("Enter the device code shown in your terminal.");
  return client.approveRunnerDevice(workspaceId, {
    userCode,
    ...(name.trim() && { name: name.trim() }),
  });
}

function platform(device: RunnerDevicePreview) {
  return [device.os, device.arch].filter(Boolean).join(" ");
}

export function deviceLabel(device: RunnerDevicePreview) {
  return device.name || platform(device) || "Unnamed device";
}

/** The platform, shown next to the name: a named device still reports os or arch alone. */
export function platformSuffix(device: RunnerDevicePreview) {
  const parts = platform(device);
  return device.name && parts ? ` · ${parts}` : "";
}

export default function RunnerApproveScreen({
  client,
  workspaces,
  activeWorkspaceId,
}: {
  client: HostedClient;
  workspaces: WorkspaceSummary[];
  activeWorkspaceId?: string;
}) {
  const eligible = workspaces.filter(({ role }) => canStartHostedWork(role));
  const [workspaceId, setWorkspaceId] = useState(
    eligible.find(({ id }) => id === activeWorkspaceId)?.id ?? eligible[0]?.id ?? "",
  );
  const [code, setCode] = useState("");
  const [device, setDevice] = useState<RunnerDevicePreview>();
  const [confirmed, setConfirmed] = useState(false);
  const [name, setName] = useState("");
  const [approvedWorkspace, setApprovedWorkspace] = useState<string>();
  const action = useHostedAction();

  const lookup = () =>
    action.run(async () => {
      setConfirmed(false);
      setDevice(await previewDevice(client, workspaceId, code));
    });

  return (
    <main className="sf-page sf-hosted-entry">
      <Card className="sf-card">
        <CardHeader>
          <h1 className="ui-crd__title">Approve a runner</h1>
        </CardHeader>
        <CardContent>
          {approvedWorkspace ? (
            <div role="status">
              <p>Runner approved — you can return to your terminal.</p>
              <p className="sf-muted">Connected workspace: {approvedWorkspace}</p>
            </div>
          ) : eligible.length === 0 ? (
            <p role="alert">A workspace owner, admin, or maintainer must approve this runner.</p>
          ) : (
            <form
              className="sf-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (action.busy || !workspaceId || !code.trim()) return;
                if (!device) return void lookup();
                if (!confirmed) return;
                void action.run(async () => {
                  const result = await approveDevice(client, workspaceId, code, name);
                  setApprovedWorkspace(result.workspaceName);
                });
              }}
            >
              <p className="sf-muted">
                Type the code printed in your terminal. Never approve a code you did not ask for.
              </p>
              <TextField
                label="Device code"
                placeholder="XXXX-XXXX"
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                  setDevice(undefined);
                  setConfirmed(false);
                }}
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                maxLength={32}
                disabled={action.busy}
                required
              />
              <Select
                label="Workspace"
                value={workspaceId}
                onChange={setWorkspaceId}
                options={eligible.map(({ id, name, slug }) => ({
                  value: id,
                  label: name,
                  description: slug,
                }))}
                disabled={action.busy}
              />
              {device && (
                <div className="sf-muted" role="status">
                  <p>
                    Requested by <strong>{deviceLabel(device)}</strong>
                    {platformSuffix(device)}
                  </p>
                  <p>Requested at {device.createdAt}</p>
                  <p>The code stops working at {device.expiresAt}.</p>
                  <label>
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(event) => setConfirmed(event.target.checked)}
                      disabled={action.busy}
                    />{" "}
                    I started this login on that machine.
                  </label>
                </div>
              )}
              <TextField
                label="Runner name"
                optional
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={64}
                disabled={action.busy}
              />
              {action.error && (
                <p className="sf-hosted-error" role="alert">
                  {action.error}
                </p>
              )}
              <Button
                type="submit"
                disabled={
                  action.busy ||
                  !workspaceId ||
                  !code.trim() ||
                  (device !== undefined && !confirmed)
                }
              >
                {device ? "Approve runner" : "Check device"}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
