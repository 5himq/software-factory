import {
  type MobileDeepLink,
  parseMobileDeepLink,
  type RunStatus,
  type RunSummary,
} from "@agentrail/contracts";

/** iPadOS / wide-tablet Split View width threshold in logical points. */
export const SPLIT_VIEW_BREAKPOINT = 768;

const TERMINAL_RUN_STATUSES = new Set<RunStatus>([
  "succeeded",
  "no_op",
  "rejected",
  "failed",
  "expired",
  "canceled",
  "rolled_back",
]);

/** Returns true when the viewport is wide enough for an adaptive 2-column Split View. */
export function isSplitViewWidth(width: number): boolean {
  return Number.isFinite(width) && width >= SPLIT_VIEW_BREAKPOINT;
}

type CountOrCollection = number | readonly unknown[];

function toCount(value: CountOrCollection): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  }
  return value.length;
}

/**
 * Computes the Decision Inbox tab badge count: items needing human review plus
 * blocked/returned runs requiring attention.
 */
export function computeInboxBadgeCount(input: {
  needsReview: CountOrCollection;
  blocked: CountOrCollection;
}): number {
  return toCount(input.needsReview) + toCount(input.blocked);
}

/** Counts non-terminal runs representing live agent sessions or queued work. */
export function computeActiveSessionCount(runs: readonly Pick<RunSummary, "status">[]): number {
  let count = 0;
  for (const run of runs) {
    if (!TERMINAL_RUN_STATUSES.has(run.status)) count++;
  }
  return count;
}

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

export type MobileRouterTarget =
  | { readonly pathname: "/(tabs)" }
  | { readonly pathname: "/(tabs)/sessions"; readonly params?: { readonly sessionId?: string } }
  | { readonly pathname: "/(tabs)/runs"; readonly params?: { readonly compose?: "1" } }
  | {
      readonly pathname: "/runs/[runId]";
      readonly params: { readonly runId: string; readonly workspaceId?: string };
    };

/** Maps a validated `MobileDeepLink` target onto its Expo Router destination. */
export function routeFromMobileDeepLink(link: MobileDeepLink): MobileRouterTarget {
  switch (link.kind) {
    case "inbox":
      return { pathname: "/(tabs)" };
    case "sessions":
      return { pathname: "/(tabs)/sessions" };
    case "session":
      return {
        pathname: "/(tabs)/sessions",
        params: { sessionId: link.sessionId },
      };
    case "new_task":
      return {
        pathname: "/(tabs)/runs",
        params: { compose: "1" },
      };
    case "run":
      return {
        pathname: "/runs/[runId]",
        params: {
          runId: link.runId,
          ...(link.workspaceId ? { workspaceId: link.workspaceId } : {}),
        },
      };
  }
}

/** Parses a raw mobile deep-link URL and maps it directly to an Expo Router target. */
export function resolveMobileDeepLinkRoute(
  rawUrl: string,
  configuredOrigin: string,
): MobileRouterTarget | undefined {
  const link = parseMobileDeepLink(rawUrl, configuredOrigin);
  return link ? routeFromMobileDeepLink(link) : undefined;
}
