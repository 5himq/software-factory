import { useState } from "react";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "../components/ui/card.tsx";
import { TextField } from "../components/ui/text-field.tsx";
import {
  type HostedClient,
  type HostedUser,
  WORKSPACE_SLUG_PATTERN,
  type WorkspaceSummary,
  workspaceSlug,
} from "./client.ts";
import { useHostedAction } from "./context.tsx";
import { HostedEntry } from "./HostedAuthScreen.tsx";

export default function CreateWorkspaceScreen({
  client,
  user,
  workspaces,
  onCreate,
  onSelect,
  onSignOut,
  onCancel,
}: {
  client: HostedClient;
  user: HostedUser;
  workspaces: WorkspaceSummary[];
  onCreate: () => void;
  onSelect: (id: string) => Promise<void>;
  onSignOut: () => Promise<void>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState<string>();
  const action = useHostedAction();
  return (
    <HostedEntry>
      <Card className="sf-card">
        <CardHeader>
          <h1 className="ui-crd__title">Create a workspace</h1>
          <p className="ui-crd__desc">Give your team a place to run and review agent work.</p>
        </CardHeader>
        <CardContent>
          <p className="sf-muted">Signed in as {user.email}</p>
          {!onCancel && workspaces.length > 0 && (
            <label className="sf-form__select">
              <span>Open an existing workspace</span>
              <select
                value=""
                disabled={action.busy}
                onChange={(e) => {
                  const id = e.target.value;
                  void action.run(() => onSelect(id));
                }}
              >
                <option value="" disabled>
                  Choose a workspace
                </option>
                {workspaces.map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <form
            className="sf-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (action.busy || !name.trim()) return;
              const value = (slug ?? workspaceSlug(name)).trim();
              void action.run(async () => {
                await client.createWorkspace({
                  name: name.trim(),
                  ...(value ? { slug: value } : {}),
                });
                onCreate();
              });
            }}
          >
            <TextField
              label="Workspace name"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={action.busy}
              required
            />
            <TextField
              label="Workspace slug"
              maxLength={63}
              hint="Lowercase letters, numbers and hyphens"
              value={slug ?? workspaceSlug(name)}
              onChange={(e) => setSlug(e.target.value)}
              pattern={WORKSPACE_SLUG_PATTERN}
              disabled={action.busy}
              optional
            />
            {action.error && (
              <p className="sf-hosted-error" role="alert">
                {action.error}
              </p>
            )}
            <div className="sf-hosted-actions">
              <Button variant="primary" type="submit" disabled={action.busy || !name.trim()}>
                Create workspace
              </Button>
              {onCancel ? (
                <Button variant="ghost" onClick={onCancel} disabled={action.busy}>
                  Cancel
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  onClick={() => void action.run(onSignOut)}
                  disabled={action.busy}
                >
                  Sign out
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </HostedEntry>
  );
}
