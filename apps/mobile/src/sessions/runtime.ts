/**
 * Connects the sessions controllers to the signed-in server and the paired desktops. One feed is
 * shared by the list and the detail screen, and replaced when the server, workspace or device
 * session changes.
 */
import { MOBILE_WORKSPACE_HEADER } from "@agentrail/contracts";
import type { FactoryClient } from "@agentrail/sdk";
import { useMemo } from "react";
import { useMobileSession } from "../auth/context.tsx";
import { pairing } from "../pairing/runtime.ts";
import { createMobileFetch, createSecureSessionStorage } from "../platform/secure-store.ts";
import { createSessionsController, type SessionsController } from "./controller.ts";
import { type AuthorizedRequest, createHostedSessionApi, type HostedSessionApi } from "./hosted.ts";

export type SessionsRuntime = {
  feed: SessionsController;
  client: FactoryClient;
  hosted: HostedSessionApi;
};

/**
 * The app has no Face ID or passcode module yet, so it can't verify the person, and therefore
 * never types into a terminal outside a sandbox (ADR-0031).
 */
export const confirmUser = async (): Promise<boolean> => false;

const storage = createSecureSessionStorage();
const transport = createMobileFetch();

/**
 * Uses the stored access token and never rotates it: a 401 asks the SDK client, which owns
 * refresh, to make a call, then reads the new token.
 */
function authorizedRequest(serverOrigin: string, client: FactoryClient): AuthorizedRequest {
  return async (path, init) => {
    const attempt = async () => {
      const session = await storage.load();
      if (session?.serverOrigin !== serverOrigin) throw new Error("Session ended");
      return transport(serverOrigin + path, {
        ...init,
        headers: {
          ...init.headers,
          authorization: `Bearer ${session.tokens.accessToken}`,
          ...(session.activeWorkspaceId
            ? { [MOBILE_WORKSPACE_HEADER]: session.activeWorkspaceId }
            : {}),
        },
        credentials: "omit",
        redirect: "error",
      });
    };
    const response = await attempt();
    if (response.status !== 401) return response;
    await client.me();
    return attempt();
  };
}

let shared: { key: string; runtime: SessionsRuntime } | undefined;
let watching = false;

function release() {
  shared?.runtime.feed.dispose();
  shared = undefined;
  pairing.disconnectAll();
}

export function useSessionsRuntime(): SessionsRuntime | null {
  const { state, controller } = useMobileSession();
  const session = state.status === "signed_in" && !state.signingOut ? state : null;
  const client = session?.workspaceClient ?? null;
  const key = session
    ? `${session.serverOrigin}|${session.activeWorkspace?.id}|${session.deviceSessionId}`
    : null;
  const serverOrigin = session?.serverOrigin;

  if (!watching) {
    watching = true;
    // The screens are gone by then, so sign-out is watched here: it ends live desktop sessions.
    controller.subscribe(() => {
      if (controller.getSnapshot().status === "signed_out") release();
    });
  }

  return useMemo(() => {
    if (!key || !client || !serverOrigin) return null;
    if (shared?.key !== key) {
      shared?.runtime.feed.dispose();
      shared = {
        key,
        runtime: {
          feed: createSessionsController({ client, desktop: pairing }),
          client,
          hosted: createHostedSessionApi(authorizedRequest(serverOrigin, client)),
        },
      };
    }
    return shared.runtime;
  }, [key, client, serverOrigin]);
}
