import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { desktopBridge } from "@/workspace/desktop";
import { useHostedAction, useHostedWorkspace } from "./context.tsx";

export function WorkspaceSwitcher() {
  const { workspace, workspaces, user, createWorkspace, selectWorkspace, signOut } =
    useHostedWorkspace();
  const action = useHostedAction();
  const desktop = desktopBridge();
  const [open, setOpen] = useState(false);
  const initial = (user.name || user.email || "U").slice(0, 1).toUpperCase();

  return (
    <div className="sf-hosted-switcher">
      <div className="sf-ws-select">
        <label className="sf-sr" htmlFor="sf-ws-picker">
          Workspace
        </label>
        <select
          id="sf-ws-picker"
          aria-label="Workspace"
          value={workspace.id}
          disabled={action.busy}
          onChange={(e) => {
            const id = e.target.value;
            void action.run(() => selectWorkspace(id));
          }}
        >
          {workspaces.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </div>

      <button
        type="button"
        className="sf-account-btn"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="sf-account-btn__avatar" aria-hidden="true">
          {initial}
        </span>
        <span className="sf-account-btn__info">
          <span className="sf-account-btn__name">{user.name || workspace.name}</span>
          <span className="sf-account-btn__email">{user.email}</span>
        </span>
        <span className="sf-account-btn__chev" aria-hidden="true">
          {open ? "▴" : "▾"}
        </span>
      </button>

      {open && (
        <div className="sf-account-menu">
          <Button size="sm" variant="secondary" disabled={action.busy} onClick={createWorkspace}>
            + New workspace
          </Button>
          {desktop?.hosted.switchMode && (
            <Button
              size="sm"
              variant="ghost"
              disabled={action.busy}
              onClick={() => void desktop.hosted.switchMode?.("local")}
            >
              Switch to Local Solo
            </Button>
          )}
          <div className="sf-account-menu__row">
            <Link className="sf-link" to="/setup" onClick={() => setOpen(false)}>
              Workspace setup
            </Link>
            <Button
              size="sm"
              variant="ghost"
              disabled={action.busy}
              onClick={() => void action.run(signOut)}
            >
              Sign out
            </Button>
          </div>
        </div>
      )}

      {action.error && (
        <p className="sf-hosted-error" role="alert">
          {action.error}
        </p>
      )}
    </div>
  );
}
