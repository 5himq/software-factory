import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DesktopAccount } from "../src/shell/DesktopAccount.tsx";
import type { AgentrailDesktop, DesktopState } from "../src/workspace/desktop.ts";

function fakeDesktop(): AgentrailDesktop {
  return {
    state: vi.fn(
      async (): Promise<DesktopState> => ({
        platform: "darwin",
        windowId: "main",
        mode: "solo",
        daemon: { state: "running" },
        hosted: { signedIn: false },
        tabs: [],
      }),
    ),
    onState: vi.fn(() => () => {}),
    onCommand: vi.fn(() => () => {}),
    reportTabs: vi.fn(async () => ({ ok: true as const, value: undefined })),
    tearOffTab: vi.fn(async () => ({ ok: true as const, value: { windowId: "w_2" } })),
    dockTab: vi.fn(async () => ({ ok: true as const, value: undefined })),
    onTabDocked: vi.fn(() => () => {}),
    openWindow: vi.fn(async () => ({ ok: true as const, value: { windowId: "w_2" } })),
    daemon: {
      call: vi.fn(async () => ({ ok: true as const, value: [] })),
      stream: vi.fn(() => () => {}),
    },
    repos: {
      list: vi.fn(async () => []),
      add: vi.fn(async () => ({ ok: false as const, error: "canceled" })),
      allowDirectLocal: vi.fn(async () => ({ ok: true as const, value: undefined })),
    },
    hosted: {
      signIn: vi.fn(async () => ({ ok: true as const, value: undefined })),
      signOut: vi.fn(async () => ({ ok: true as const, value: undefined })),
      switchMode: vi.fn(async () => ({ ok: true as const, value: undefined })),
    },
  };
}

describe("DesktopAccount", () => {
  it("renders nothing in a regular browser without the desktop bridge", () => {
    expect(renderToStaticMarkup(createElement(DesktopAccount, {}))).toBe("");
  });

  it("renders a Sign in button when running in the desktop app while signed out", () => {
    const html = renderToStaticMarkup(createElement(DesktopAccount, { desktop: fakeDesktop() }));
    expect(html).toContain("Sign in");
    expect(html).toContain("Connect to Hosted");
  });

  it("renders the signed-in email and switch/sign-out controls when already signed in", () => {
    const initialState: DesktopState = {
      platform: "darwin",
      windowId: "main",
      mode: "solo",
      daemon: { state: "running" },
      hosted: { signedIn: true, email: "owner@agentrail.co", workspaceId: "ws_1" },
      tabs: [],
    };
    const html = renderToStaticMarkup(
      createElement(DesktopAccount, { desktop: fakeDesktop(), initialState }),
    );
    expect(html).toContain("owner@agentrail.co");
    expect(html).toContain("Open Hosted");
    expect(html).toContain("Sign out");
  });
});
