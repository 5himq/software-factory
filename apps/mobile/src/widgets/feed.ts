import type { InboxItem, RunSummary } from "@agentrail/contracts";
import type { FactoryClient } from "@agentrail/sdk";
import { createMobileInboxController } from "../inbox/controller.ts";

export type WidgetFeedClient = Pick<FactoryClient, "listInbox" | "listRuns" | "streamEvents">;

export type WidgetFeedData = {
  workspaceId: string;
  inbox: readonly InboxItem[];
  runs: readonly RunSummary[];
};

/**
 * Live inbox data for the widgets, on the inbox's own refresh and reconnect logic. It also
 * keeps the full run list, which the inbox view filters, so finished runs can be seen.
 */
export function createWidgetInboxFeed(onData: (data: WidgetFeedData) => void) {
  const inbox = createMobileInboxController({ debounceMs: 500 });
  // One record per workspace, so a late response can't land in the next one.
  let loaded: { runs?: readonly RunSummary[] } = {};

  inbox.subscribe(() => {
    const state = inbox.getSnapshot();
    const { runs } = loaded;
    // Never report "all clear" before a workspace has actually loaded.
    if (!state.workspaceId || state.refreshing || state.error || !runs) return;
    onData({
      workspaceId: state.workspaceId,
      inbox: [...state.needsReview, ...state.waitingOnOthers, ...state.blocked],
      runs,
    });
  });

  return {
    setWorkspace(workspaceId: string | null, client: WidgetFeedClient | null) {
      const record: { runs?: readonly RunSummary[] } = {};
      loaded = record;
      return inbox.setWorkspace(
        workspaceId,
        client && {
          listInbox: () => client.listInbox(),
          async listRuns() {
            const result = await client.listRuns();
            if (result.ok) record.runs = result.value;
            return result;
          },
          streamEvents: (...args: Parameters<WidgetFeedClient["streamEvents"]>) =>
            client.streamEvents(...args),
        },
      );
    },
    start: () => inbox.startStream(),
    resume: () => inbox.resumeStream(),
    pause: () => inbox.pauseStream(),
  };
}
