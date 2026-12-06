/**
 * A blocked run: why, in the server's words, and only the actions the engine accepts for that
 * reason. A gate failure offers guidance, a waiver (when a failed gate can be waived) and
 * cancel, never "Try again": the engine refuses a retry there and the button could only fail.
 */
import type { BlockedAction, BlockedActionId } from "../../model/phase.ts";
import { Badge } from "../ui/badge.tsx";
import { Button } from "../ui/button.tsx";
import { toast } from "../ui/toaster.tsx";

async function copyCommand(command: string) {
  try {
    await navigator.clipboard.writeText(command);
    toast.success("Copied command");
  } catch {
    toast.error("Select the command to copy it manually");
  }
}

export function BlockedActions({
  reason,
  label,
  detail,
  actions,
  noRetry,
  busy = false,
  none = "Nothing here can clear this block from this client.",
  connect,
  onAction,
}: {
  reason: string;
  /** The reason in words: "gate failed" */
  label: string;
  /** The server's sentence */
  detail: string;
  actions: readonly BlockedAction[];
  /** Why there is no "Try again", when there isn't */
  noRetry?: string;
  busy?: boolean;
  /** Why there is no action at all (Phase 2: the viewer's role, or a read-only replica) */
  none?: string;
  /** `needs_connection` (P2-24): the command that connects the server, and what happens next */
  connect?: { command: string; text: string };
  onAction: (id: BlockedActionId) => void;
}) {
  return (
    <section
      className="sf-blocked sf-recovery"
      aria-label="Run recovery"
      data-blocked-reason={reason}
    >
      <header className="sf-recovery__header">
        <Badge tone="danger" size="sm">
          {label}
        </Badge>
        <p className="sf-recovery__text">{detail}</p>
      </header>
      {connect && (
        <div className="sf-recovery__connect" data-connect={connect.command}>
          <div className="sf-recovery__command">
            <code>{connect.command}</code>
            <Button size="sm" variant="secondary" onClick={() => copyCommand(connect.command)}>
              Copy command
            </Button>
          </div>
          <p className="sf-recovery__text sf-muted">{connect.text}</p>
        </div>
      )}
      {noRetry && (
        <p className="sf-recovery__text sf-muted" data-no-retry>
          {noRetry}
        </p>
      )}
      {actions.length > 0 ? (
        <>
          <div className="sf-recovery__actions">
            {actions.map((a, i) => (
              <Button
                key={a.id}
                size="sm"
                variant={i === 0 ? "primary" : a.id === "cancel" ? "ghost" : "secondary"}
                disabled={busy}
                title={a.hint}
                data-action={a.id}
                onClick={() => onAction(a.id)}
              >
                {a.label}
              </Button>
            ))}
          </div>
          <dl className="sf-recovery__hints">
            {actions.map((a) => (
              <div className="sf-recovery__hint" key={a.id}>
                <dt>{a.label}</dt>
                <dd className="sf-recovery__text sf-muted">{a.hint}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <p className="sf-recovery__text sf-muted">{none}</p>
      )}
    </section>
  );
}
