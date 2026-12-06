import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkItemForm } from "../src/components/agent/WorkItemForm.tsx";
import type { FactoryClient } from "../src/data/client.ts";
import { createFixtureClient } from "../src/data/fixture-client.ts";
import { FactoryProvider } from "../src/data/react.tsx";
import CreateWorkspaceScreen from "../src/hosted/CreateWorkspaceScreen.tsx";
import { createHostedClient, type WorkspaceSummary } from "../src/hosted/client.ts";
import { HostedContext } from "../src/hosted/context.tsx";
import HostedAuthScreen from "../src/hosted/HostedAuthScreen.tsx";
import { LocalRunnerSetup, RunnerSetupCommands } from "../src/hosted/LocalRunnerSetup.tsx";
import { EMPTY_DRAFT } from "../src/model/work-item.ts";
import { NewWorkItemScreen } from "../src/screens/NewWorkItemScreen.tsx";
import { manualScheduler, NOW } from "./helpers.ts";

const client = createHostedClient(async () => {
  throw new Error("SSR must not make hosted requests");
});
const noop = () => {};
const asyncNoop = async () => {};
const Provider = FactoryProvider as (props: {
  client: FactoryClient;
  children?: ReactNode;
}) => ReactNode;
const createdAt = new Date(NOW).toISOString();
const user = { id: "user-1", email: "owner@example.test", name: "Owner", createdAt };
const workspace: WorkspaceSummary = {
  id: "ws-1",
  tenantId: "tenant-1",
  teamId: "team-1",
  name: "Example workspace",
  slug: "example",
  role: "owner",
  modelKeyCount: 0,
  repoCount: 0,
  createdAt,
};

function withinWorkspace(screen: ReturnType<typeof createElement>, onlineRunnerCount = 0) {
  return createElement(
    HostedContext.Provider,
    {
      value: {
        client,
        user,
        workspace: { ...workspace, onlineRunnerCount },
        workspaces: [workspace],
        executorMode: "simulated",
        updateCount: noop,
        createWorkspace: noop,
        selectWorkspace: asyncNoop,
        signOut: asyncNoop,
      },
    },
    screen,
  );
}

describe("hosted entry", () => {
  it("previews setup and only renders the single sign-on section when configured", () => {
    const props = { client, onSignedIn: noop };
    const withoutSso = renderToStaticMarkup(
      createElement(HostedAuthScreen, { ...props, providers: [] }),
    );
    const withSso = renderToStaticMarkup(
      createElement(HostedAuthScreen, {
        ...props,
        providers: [
          { id: "oidc", label: "Example SSO", protocol: "oidc", startUrl: "/auth/example" },
        ],
      }),
    );
    expect(withoutSso).toContain('aria-label="Setup steps"');
    expect(withoutSso).toContain('aria-current="step"');
    expect(withoutSso).toContain("◆");
    expect(withoutSso).toContain("Connect model &amp; repo");
    expect(withoutSso).not.toContain('aria-label="Single sign-on"');
    expect(withSso).toContain("Or use single sign-on");
    expect(withSso).toContain('href="/auth/example"');
    expect(withSso).toContain("Continue with Example SSO");
    expect(withSso).toContain('name="email"');
    expect(withSso).toContain('name="password"');
  });

  it("shows the workspace step and preserves the existing workspace picker", () => {
    const out = renderToStaticMarkup(
      createElement(CreateWorkspaceScreen, {
        client,
        user,
        workspaces: [workspace],
        onCreate: noop,
        onSelect: asyncNoop,
        onSignOut: asyncNoop,
      }),
    );
    expect(out).toContain('aria-current="step"');
    expect(out).toContain("Run first task");
    expect(out).toContain("Open an existing workspace");
    expect(out).toContain('<option value="ws-1">Example workspace</option>');
    expect(out).toContain("Workspace name");
    expect(out).toContain("Workspace slug");
  });
});

describe("local runner setup", () => {
  it("shows the readiness callout once a runner is online", () => {
    const screen = createElement(LocalRunnerSetup);
    const offline = renderToStaticMarkup(withinWorkspace(screen));
    const online = renderToStaticMarkup(withinWorkspace(screen, 1));
    expect(offline).not.toContain("Local runner online");
    expect(offline).not.toContain("The token is shown only once");
    expect(online).toContain("Local runner online");
    expect(online).toContain("tasks run directly on your machine with real Docker gates");
  });

  it("shows copyable commands in terminal order and announces check-in", () => {
    const command = "factory runner --token test-token-runner";
    const waiting = renderToStaticMarkup(
      createElement(RunnerSetupCommands, { command, status: "pending" }),
    );
    const online = renderToStaticMarkup(
      createElement(RunnerSetupCommands, { command, status: "online" }),
    );
    const prerequisites = waiting.indexOf("1. Prerequisites");
    const test = waiting.indexOf("2. Quick connectivity test");
    const start = waiting.indexOf("3. Start runner");
    expect(prerequisites).toBeGreaterThanOrEqual(0);
    expect(test).toBeGreaterThan(prerequisites);
    expect(start).toBeGreaterThan(test);
    expect(waiting.match(/aria-label="Copy [^"]+ command"/g)).toHaveLength(3);
    expect(waiting).toContain(`<code>${command} --dry-run</code>`);
    expect(waiting).toContain(`<code>${command}</code>`);
    expect(waiting).toContain("The token is shown only once.");
    expect(waiting).toContain("Waiting for runner check-in…");
    expect(online).toContain("Runner checked in");
  });
});

describe("new work item setup and estimate", () => {
  it("shows the missing repository when model access is already available via a runner", async () => {
    const fixture = createFixtureClient({ scheduler: manualScheduler() });
    const root = createRootRoute({
      component: () =>
        createElement(
          Provider,
          { client: fixture },
          withinWorkspace(createElement(NewWorkItemScreen), 1),
        ),
    });
    const router = createRouter({
      routeTree: root,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await router.load();
    const out = renderToStaticMarkup(createElement(RouterProvider, { router } as never));
    expect(out).toContain('data-setup-ready="false"');
    expect(out).toContain('data-step="repository" data-done="false" data-active="true"');
    expect(out).toContain('data-step="credentials" data-done="true"');
    expect(out).not.toContain("See the estimate");
  });

  it("places describing work before the estimate and start actions", () => {
    const out = renderToStaticMarkup(
      createElement(WorkItemForm, {
        draft: { ...EMPTY_DRAFT, title: "Improve setup" },
        estimate: { status: "none" },
        workflows: [],
        onChange: noop,
        onEstimate: noop,
        onSubmit: noop,
      }),
    );
    const describeWork = out.indexOf("1. Describe the work");
    const reviewEstimate = out.indexOf("2. Review estimate &amp; start");
    expect(describeWork).toBeGreaterThanOrEqual(0);
    expect(reviewEstimate).toBeGreaterThan(describeWork);
    expect(out.indexOf("See the estimate")).toBeGreaterThan(reviewEstimate);
    expect(out).toMatch(/<button[^>]*\bdisabled=""[^>]*><span[^>]*>Start the run/);
  });
});
