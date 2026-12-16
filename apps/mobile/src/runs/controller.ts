import type {
  CostEstimate,
  QuickCommandView,
  WorkItemCreated,
  WorkItemCreateRequest,
} from "@agentrail/contracts";
import type { FactoryClient, Result } from "@agentrail/sdk";

type RunsClient = Pick<
  FactoryClient,
  "listRuns" | "listWorkItems" | "listQuickCommands" | "estimateWorkItem" | "createWorkItem"
>;

export function applyQuickCommand(
  current: WorkItemCreateRequest,
  command: QuickCommandView,
): WorkItemCreateRequest {
  return {
    title: command.titleTemplate?.trim() ? command.titleTemplate : command.label,
    body: command.prompt,
    ...(current.repo ? { repo: current.repo } : {}),
    ...(command.workflow ? { workflow: command.workflow } : {}),
    ...(command.labels?.length ? { labels: command.labels } : {}),
  };
}

function normalize({ title, body, workflow, repo, labels }: WorkItemCreateRequest) {
  return {
    title: title.trim(),
    ...(body?.trim() ? { body: body.trim() } : {}),
    ...(workflow?.trim() ? { workflow: workflow.trim() } : {}),
    ...(repo?.trim() ? { repo: repo.trim() } : {}),
    ...(labels?.length ? { labels } : {}),
  };
}

export function createRunsController(client: RunsClient, delay = 350) {
  let creating = false;
  let cancel = () => {};
  return {
    async load() {
      const [runs, items, commands] = await Promise.all([
        client.listRuns(),
        client.listWorkItems(),
        client.listQuickCommands(),
      ]);
      return {
        runs: runs.ok ? runs.value : [],
        workItems: items.ok ? items.value : [],
        commands: commands.ok ? commands.value.commands : [],
        error: !runs.ok
          ? runs.error.message
          : !items.ok && ![403, 404, 501].includes(items.error.status ?? 0)
            ? items.error.message
            : undefined,
        itemsAvailable: items.ok,
      };
    },
    estimate(draft: WorkItemCreateRequest, publish: (result: Result<CostEstimate>) => void) {
      cancel();
      const input = normalize(draft);
      if (!input.title) return;
      let active = true;
      const timer = setTimeout(async () => {
        const result = await client.estimateWorkItem(input);
        if (active) publish(result);
      }, delay);
      cancel = () => {
        active = false;
        clearTimeout(timer);
      };
      return cancel;
    },
    async submit(draft: WorkItemCreateRequest): Promise<Result<WorkItemCreated>> {
      const input = normalize(draft);
      if (!input.title) return { ok: false, error: { message: "Enter a short task title." } };
      if (creating) return { ok: false, error: { message: "Already starting this run." } };
      creating = true;
      try {
        const result = await client.createWorkItem(input);
        if (!result.ok && result.error.status === 403)
          return {
            ok: false,
            error: {
              ...result.error,
              message: "Your workspace role or policy doesn’t allow creating tasks.",
            },
          };
        return result;
      } finally {
        creating = false;
      }
    },
  };
}
export type RunsController = ReturnType<typeof createRunsController>;
export type RunsData = Awaited<ReturnType<RunsController["load"]>>;
