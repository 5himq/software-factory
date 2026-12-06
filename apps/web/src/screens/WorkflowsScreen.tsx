/**
 * Workflows, read-only: the effective workflows the factory runs, as the server compiled them
 * (GET workflows). Edited in the repository's `.factory/` directory, never here.
 */
import { Link } from "@tanstack/react-router";
import { WorkflowView } from "../components/agent/WorkflowView.tsx";
import { EmptyState } from "../components/ui/empty-state.tsx";
import { Skeleton } from "../components/ui/skeleton.tsx";
import { useFactory, useNode, useViewer, useWorkflows } from "../data/react.tsx";
import { plural } from "../lib/format.ts";
import { mayCreateWork } from "../model/access.ts";

export function WorkflowsScreen() {
  const flows = useWorkflows();
  return (
    <div className="sf-page">
      <header className="sf-page__head">
        <h1>Workflows</h1>
      </header>
      <WorkflowsSummary count={flows.data?.length} />
      {flows.error && !flows.data ? (
        <EmptyState title="Couldn't load the workflows" text={flows.error} tall />
      ) : flows.loading ? (
        <Skeleton height={220} />
      ) : (flows.data ?? []).length === 0 ? (
        <EmptyState
          title="No workflows"
          text="This factory has no workflow yet. `factory init` writes the default one."
          tall
        />
      ) : (
        <div className="sf-stack">
          {(flows.data ?? []).map((w) => (
            <WorkflowView key={`${w.name}@${w.version}`} workflow={w} />
          ))}
        </div>
      )}
    </div>
  );
}

export function WorkflowsSummary({ count }: { count: number | undefined }) {
  const { client } = useFactory();
  const viewer = useViewer();
  const node = useNode();
  const canCreate = client.capabilities.workItems && mayCreateWork(viewer, node);

  return (
    <div className="sf-ready-hero">
      <div className="sf-ready-hero__body">
        {count !== undefined && (
          <div className="sf-ready-hero__eyebrow">
            <h2>{plural(count, "workflow")} configured</h2>
          </div>
        )}
        <p className="sf-muted sf-ready-hero__desc">
          Edit workflow definitions in <code>.factory/workflows</code>.
        </p>
      </div>
      {(canCreate || client.operatorRequest) && (
        <div className="sf-runs__controls">
          {canCreate && (
            <Link to="/work-items/new" className="sf-linkbutton">
              New work item →
            </Link>
          )}
          {client.operatorRequest && <Link to="/operator">Workflow operations</Link>}
        </div>
      )}
    </div>
  );
}
