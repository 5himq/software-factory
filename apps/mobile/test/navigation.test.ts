import {
  darkColors,
  lightColors,
  type SemanticStatusKey,
  touchTargets,
} from "@agentrail/design-tokens";
import { describe, expect, it } from "vitest";
import {
  computeActiveSessionCount,
  computeInboxBadgeCount,
  isSplitViewWidth,
  isTerminalRunStatus,
  resolveMobileDeepLinkRoute,
  routeFromMobileDeepLink,
  SPLIT_VIEW_BREAKPOINT,
} from "../src/model/navigation.ts";

const origin = "https://factory.example";

describe("mobile navigation & layout model", () => {
  it("computes the iPadOS adaptive Split View breakpoint at 768pt", () => {
    expect(SPLIT_VIEW_BREAKPOINT).toBe(768);
    expect(isSplitViewWidth(375)).toBe(false);
    expect(isSplitViewWidth(430)).toBe(false);
    expect(isSplitViewWidth(767)).toBe(false);
    expect(isSplitViewWidth(768)).toBe(true);
    expect(isSplitViewWidth(1024)).toBe(true);
    expect(isSplitViewWidth(Number.NaN)).toBe(false);
    expect(isSplitViewWidth(-100)).toBe(false);
  });

  it("computes Inbox badge count from needsReview + blocked collections or numbers", () => {
    expect(computeInboxBadgeCount({ needsReview: [], blocked: [] })).toBe(0);
    expect(computeInboxBadgeCount({ needsReview: [1, 2], blocked: [3] })).toBe(3);
    expect(computeInboxBadgeCount({ needsReview: 4, blocked: 2 })).toBe(6);
    expect(computeInboxBadgeCount({ needsReview: -3, blocked: Number.NaN })).toBe(0);
  });

  it("counts active sessions while excluding terminal run statuses", () => {
    const runs = [
      { status: "queued" },
      { status: "running" },
      { status: "verifying" },
      { status: "awaiting_approval" },
      { status: "awaiting_input" },
      { status: "blocked" },
      { status: "succeeded" },
      { status: "no_op" },
      { status: "rejected" },
      { status: "failed" },
      { status: "expired" },
      { status: "canceled" },
      { status: "rolled_back" },
    ] as const;

    expect(computeActiveSessionCount(runs)).toBe(6);
    expect(isTerminalRunStatus("running")).toBe(false);
    expect(isTerminalRunStatus("blocked")).toBe(false);
    expect(isTerminalRunStatus("succeeded")).toBe(true);
    expect(isTerminalRunStatus("rolled_back")).toBe(true);
  });

  it("maps every parseMobileDeepLink target to its Expo Router destination", () => {
    expect(resolveMobileDeepLinkRoute("dev.agentrail.factory://inbox", origin)).toEqual({
      pathname: "/(tabs)",
    });
    expect(resolveMobileDeepLinkRoute("dev.agentrail.factory://sessions", origin)).toEqual({
      pathname: "/(tabs)/sessions",
    });
    expect(resolveMobileDeepLinkRoute("dev.agentrail.factory://sessions/sess_42", origin)).toEqual({
      pathname: "/(tabs)/sessions",
      params: { sessionId: "sess_42" },
    });
    expect(resolveMobileDeepLinkRoute("dev.agentrail.factory://new-task", origin)).toEqual({
      pathname: "/(tabs)/runs",
      params: { compose: "1" },
    });
    expect(resolveMobileDeepLinkRoute("dev.agentrail.factory://runs/r_abc123", origin)).toEqual({
      pathname: "/runs/[runId]",
      params: { runId: "r_abc123" },
    });
    expect(
      resolveMobileDeepLinkRoute(
        "dev.agentrail.factory://workspaces/ws_team/runs/r_abc123",
        origin,
      ),
    ).toEqual({
      pathname: "/runs/[runId]",
      params: { runId: "r_abc123", workspaceId: "ws_team" },
    });
    expect(
      resolveMobileDeepLinkRoute(`${origin}/workspaces/ws_team/runs/r_abc123`, origin),
    ).toEqual({
      pathname: "/runs/[runId]",
      params: { runId: "r_abc123", workspaceId: "ws_team" },
    });
  });

  it("rejects untrusted, malformed, or path-traversal deep links", () => {
    for (const url of [
      "https://evil.example/runs/r_abc123",
      "dev.agentrail.factory://sessions/bad/slash",
      "dev.agentrail.factory://unknown",
      `${origin}/web/runs/r_abc123`,
      "javascript:alert(1)",
    ]) {
      expect(resolveMobileDeepLinkRoute(url, origin)).toBeUndefined();
    }
    expect(routeFromMobileDeepLink({ kind: "inbox" })).toEqual({ pathname: "/(tabs)" });
  });

  it("matches official AgentRail light/dark design tokens and 7 semantic statuses", () => {
    expect(lightColors.canvas).toBe("#F4F6F8");
    expect(lightColors.surface).toBe("#FFFFFF");
    expect(lightColors.sunken).toBe("#EEF1F4");
    expect(lightColors.ink).toBe("#0F1419");
    expect(lightColors.muted).toBe("#52606D");
    expect(lightColors.primary).toBe("#101A38");
    expect(lightColors.accent).toBe("#3D5A99");

    expect(darkColors.canvas).toBe("#000000");
    expect(darkColors.surface).toBe("#0A0A0A");
    expect(darkColors.elevated).toBe("#121212");
    expect(darkColors.sunken).toBe("#141414");
    expect(darkColors.ink).toBe("#EDEDED");
    expect(darkColors.muted).toBe("#A1A1A1");
    expect(darkColors.primary).toBe("#C5D0E4");
    expect(darkColors.accent).toBe("#9FB0CF");

    const semanticKeys: readonly SemanticStatusKey[] = [
      "pass",
      "waiting",
      "fail",
      "blocked",
      "stale",
      "running",
      "neutral",
    ];
    for (const key of semanticKeys) {
      expect(lightColors.status[key].fg).toBeTruthy();
      expect(lightColors.status[key].bg).toBeTruthy();
      expect(lightColors.status[key].fill).toBeTruthy();
      expect(darkColors.status[key].fg).toBeTruthy();
      expect(darkColors.status[key].bg).toBeTruthy();
      expect(darkColors.status[key].fill).toBeTruthy();
    }

    expect(touchTargets.iosMinTouchTarget).toBeGreaterThanOrEqual(44);
    expect(touchTargets.androidMinTouchTarget).toBeGreaterThanOrEqual(48);
  });
});
