import {
  HOSTED_MOBILE_ROUTES,
  MOBILE_URL_SCHEME,
  type MobileAccountDeleteRequest,
  type MobileAuthResponse,
  type MobileAuthTokens,
  type MobileLoginRequest,
  type MobileSessionSummary,
  type MobileUserSummary,
  type MobileWorkspaceSummary,
  parseMobileAccountDeleteRequest,
} from "@agentrail/contracts";
import {
  type ClientOptions,
  type FactoryClient,
  HostedMobileClient,
  type Result,
} from "@agentrail/sdk";
import {
  ensureDeviceId,
  type MobileDeviceIdStorage,
  type MobileSession,
  type MobileSessionStorage,
} from "../model/session-store.ts";
import { generatePkcePair, generateState, parseSsoCallbackUrl } from "./pkce.ts";

type SignedIn = {
  status: "signed_in";
  user: MobileUserSummary;
  workspaces: readonly MobileWorkspaceSummary[];
  activeWorkspace: MobileWorkspaceSummary | null;
  serverOrigin: string;
  deviceId: string;
  deviceSessionId: string;
  client: HostedMobileClient;
  workspaceClient: FactoryClient | null;
  sessions: readonly MobileSessionSummary[];
  signingOut: boolean;
};

export type MobileAuthState =
  | { status: "hydrating" | "signing_in" }
  | { status: "restore_error"; message: string }
  | { status: "signed_out"; message?: string }
  | SignedIn;

export interface MobileAuthOptions {
  storage: MobileSessionStorage & MobileDeviceIdStorage;
  generateDeviceId: () => string;
  allowLoopbackHttp?: boolean;
  fetch?: ClientOptions["fetch"];
  /** Called while the session can still authorize cleanup such as push device removal. */
  onSignedOut?: (session: SignedIn) => void | Promise<void>;
}

type SignIn = Omit<MobileLoginRequest, "deviceId"> & { serverOrigin: string };
type SsoProvider = { id: string; label: string };
type SsoSignIn = Pick<SignIn, "serverOrigin" | "deviceName" | "platform"> & {
  providerId: string;
  openAuthSession: (authorizeUrl: string, redirectUri: string) => Promise<string | undefined>;
  randomBytes?: () => Uint8Array;
};
type Connection = {
  client: HostedMobileClient;
  session: MobileSession | null;
  writes: Promise<void>;
  revoked: Set<string>;
  clearing: boolean;
  setTokens: (tokens: MobileAuthTokens) => Promise<void>;
};

const expiredMessage = "Session expired — please sign in again";
const ssoRedirectUri = `${MOBILE_URL_SCHEME}://auth/callback`;
const ssoBase = "/api/hosted/mobile/auth/sso";
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function isSsoProvider(value: unknown): value is SsoProvider {
  return (
    record(value) &&
    text(value.id) &&
    text(value.label) &&
    (value.surface === undefined || value.surface === "mobile") &&
    !("startUrl" in value)
  );
}

function isWorkspace(value: unknown): value is MobileWorkspaceSummary {
  return (
    record(value) &&
    text(value.id) &&
    text(value.name) &&
    text(value.slug) &&
    ["owner", "admin", "maintainer", "reviewer", "viewer"].some((role) => role === value.role)
  );
}

function isAuthResponse(value: unknown): value is MobileAuthResponse {
  if (!record(value)) return false;
  const {
    user,
    workspaces,
    activeWorkspace,
    accessToken,
    refreshToken,
    expiresAt,
    deviceSessionId,
  } = value;
  return (
    record(user) &&
    text(user.id) &&
    text(user.email) &&
    text(user.name) &&
    text(user.createdAt) &&
    Array.isArray(workspaces) &&
    workspaces.every(isWorkspace) &&
    (activeWorkspace === null || isWorkspace(activeWorkspace)) &&
    text(accessToken) &&
    text(refreshToken) &&
    text(expiresAt) &&
    Number.isFinite(Date.parse(expiresAt)) &&
    text(deviceSessionId)
  );
}

export function normalizeServerOrigin(
  input: string,
  allowLoopbackHttp = false,
): string | undefined {
  const value = input.trim();
  if (!/^https?:\/\/[^\s/?#\\@%]+\/?$/i.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return url.origin;
    if (
      allowLoopbackHttp &&
      /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?\/?$/i.test(value)
    ) {
      return url.origin;
    }
  } catch {
    return;
  }
}

function failure(message: string, code: string): Result<never> {
  return { ok: false, error: { message, code } };
}

const unavailable = () =>
  failure("A session operation is already in progress.", "session_unavailable");
const ssoUnavailable = () =>
  failure("Workspace SSO is unavailable on this server.", "sso_unavailable");

export function createMobileAuthController(options: MobileAuthOptions) {
  const { storage } = options;
  let state: MobileAuthState = { status: "hydrating" };
  let current: Connection | undefined;
  let hydration: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  const getState = () => state;

  function publish(next: MobileAuthState) {
    state = next;
    for (const listener of listeners) listener();
  }

  function finish(connection: Connection, message?: string) {
    if (current !== connection) return;
    current = undefined;
    publish({ status: "signed_out", ...(message ? { message } : {}) });
  }

  // Serialize token rotation, workspace selection and clearing so each write uses the latest pair.
  function write(connection: Connection, update: () => Promise<void>) {
    const pending = connection.writes.then(() => (current === connection ? update() : undefined));
    connection.writes = pending.catch(() => {});
    return pending;
  }

  function clear(connection: Connection) {
    connection.clearing = true;
    return write(connection, async () => {
      connection.session = null;
      await storage.clear();
    });
  }

  function connect(serverOrigin: string, deviceId: string, saved: MobileSession | null) {
    const connection: Connection = {
      session: saved,
      writes: Promise.resolve(),
      revoked: new Set(),
      clearing: false,
      setTokens: ({ accessToken, refreshToken, expiresAt, deviceSessionId }) =>
        write(connection, async () => {
          if (connection.clearing) throw new Error("Session ended");
          const next = {
            serverOrigin,
            deviceId,
            activeWorkspaceId: connection.session?.activeWorkspaceId ?? null,
            tokens: { accessToken, refreshToken, expiresAt, deviceSessionId },
          };
          connection.session = next;
          await storage.save(next);
        }),
      client: new HostedMobileClient({
        baseUrl: serverOrigin,
        fetch: (input, init) => {
          if (current !== connection || connection.clearing) {
            return Promise.reject(new Error("Session ended"));
          }
          return (options.fetch ?? globalThis.fetch)(input, init);
        },
        getTokens: () => connection.session?.tokens,
        setTokens: (tokens) => connection.setTokens(tokens),
        clearTokens: () => clear(connection),
        onSessionRevoked: () => finish(connection, expiredMessage),
      }),
    };
    current = connection;
    return connection;
  }

  async function establish(connection: Connection, response: MobileAuthResponse) {
    const { user, workspaces, activeWorkspace: preferred } = response;
    const session = connection.session;
    if (!session) throw new Error("Missing session after authentication");
    const activeWorkspace =
      workspaces.find(({ id }) => id === session.activeWorkspaceId) ??
      workspaces.find(({ id }) => id === preferred?.id) ??
      workspaces[0] ??
      null;
    const activeWorkspaceId = activeWorkspace?.id ?? null;
    if (session.activeWorkspaceId !== activeWorkspaceId) {
      const next = { ...session, activeWorkspaceId };
      await storage.save(next);
      connection.session = next;
    }
    publish({
      status: "signed_in",
      user,
      workspaces,
      activeWorkspace,
      serverOrigin: session.serverOrigin,
      deviceId: session.deviceId,
      deviceSessionId: session.tokens.deviceSessionId,
      client: connection.client,
      workspaceClient: activeWorkspaceId ? connection.client.forWorkspace(activeWorkspaceId) : null,
      sessions: [],
      signingOut: false,
    });
  }

  async function restore() {
    try {
      const saved = await storage.load();
      if (!saved) {
        publish({ status: "signed_out" });
        return;
      }
      const serverOrigin = normalizeServerOrigin(saved.serverOrigin, options.allowLoopbackHttp);
      if (!serverOrigin) {
        await storage.clear();
        publish({
          status: "signed_out",
          message: "The saved server address is invalid. Please sign in again.",
        });
        return;
      }
      const connection = connect(serverOrigin, saved.deviceId, saved);
      // Refresh returns the account and current memberships without storing them alongside the tokens.
      const result = await connection.client.refresh();
      if (current !== connection) return;
      if (!result.ok) throw new Error("Could not restore session");
      await establish(connection, result.value);
    } catch {
      current = undefined;
      publish({
        status: "restore_error",
        message: "Couldn’t restore your session. Check your connection and try again.",
      });
    }
  }

  async function authenticate(
    inputOrigin: string,
    authenticateDevice: (
      connection: Connection,
      serverOrigin: string,
      deviceId: string,
    ) => Promise<Result<MobileAuthResponse>>,
  ): Promise<Result<void>> {
    if (state.status !== "signed_out") return unavailable();
    const serverOrigin = normalizeServerOrigin(inputOrigin, options.allowLoopbackHttp);
    if (!serverOrigin) return failure("Enter a valid HTTPS server origin.", "invalid_origin");
    const signingIn = { status: "signing_in" } as const;
    publish(signingIn);
    try {
      const deviceId = await ensureDeviceId(storage, options.generateDeviceId);
      if (getState() !== signingIn) return unavailable();
      const connection = connect(serverOrigin, deviceId, null);
      const result = await authenticateDevice(connection, serverOrigin, deviceId);
      if (current !== connection) return unavailable();
      if (!result.ok) {
        finish(connection);
        return result;
      }
      try {
        await establish(connection, result.value);
      } catch (error) {
        await connection.client.logout();
        throw error;
      }
      return { ok: true, value: undefined };
    } catch {
      if (getState() === signingIn) {
        current = undefined;
        publish({ status: "signed_out" });
      }
      return failure("Couldn’t save the sign-in on this device.", "session_storage");
    }
  }

  async function requestSso(
    serverOrigin: string,
    path: string,
    body?: unknown,
  ): Promise<Result<unknown>> {
    try {
      const response = await (options.fetch ?? globalThis.fetch)(serverOrigin + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) {
        return {
          ok: false,
          error: {
            status: response.status,
            message: "The server could not complete Workspace SSO.",
          },
        };
      }
      return { ok: true, value: (await response.json()) as unknown };
    } catch {
      return failure(
        "Couldn’t reach Workspace SSO. Check your connection and try again.",
        "sso_transport",
      );
    }
  }

  return {
    getSnapshot: getState,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hydrate(): Promise<void> {
      if (hydration) return hydration;
      if (state.status !== "hydrating" && state.status !== "restore_error")
        return Promise.resolve();
      hydration = Promise.resolve()
        .then(restore)
        .finally(() => {
          hydration = undefined;
        });
      publish({ status: "hydrating" });
      return hydration;
    },
    signIn({ serverOrigin, ...login }: SignIn): Promise<Result<void>> {
      return authenticate(serverOrigin, (connection, _origin, deviceId) =>
        connection.client.login({ ...login, deviceId }),
      );
    },
    async listSsoProviders(inputOrigin: string): Promise<Result<SsoProvider[]>> {
      const serverOrigin = normalizeServerOrigin(inputOrigin, options.allowLoopbackHttp);
      if (!serverOrigin) return failure("Enter a valid HTTPS server origin.", "invalid_origin");
      const result = await requestSso(serverOrigin, "/api/hosted/session");
      if (!result.ok) {
        return result.error.status === 404 || result.error.status === 501
          ? ssoUnavailable()
          : result;
      }
      const providers = record(result.value) ? result.value.ssoProviders : undefined;
      if (!Array.isArray(providers)) return ssoUnavailable();
      return {
        ok: true,
        value: providers.filter(isSsoProvider).map(({ id, label }) => ({ id, label })),
      };
    },
    signInWithSso({
      serverOrigin: inputOrigin,
      openAuthSession,
      randomBytes,
      ...device
    }: SsoSignIn): Promise<Result<void>> {
      return authenticate(inputOrigin, async (connection, serverOrigin, deviceId) => {
        let exchange: Result<unknown>;
        try {
          const { verifier, challenge } = await generatePkcePair(randomBytes);
          const state = generateState(randomBytes);
          const start = await requestSso(serverOrigin, `${ssoBase}/start`, {
            ...device,
            codeChallenge: challenge,
            codeChallengeMethod: "S256",
            state,
            redirectUri: ssoRedirectUri,
            deviceId,
          });
          if (!start.ok) {
            return start.error.status === 404 || start.error.status === 501
              ? ssoUnavailable()
              : start;
          }
          const url = record(start.value) ? start.value.authorizeUrl : undefined;
          const authority = text(url)
            ? /^https?:\/\/[^/?#\\@%\s]+(?=[/?#]|$)/i.exec(url)?.[0]
            : undefined;
          const browserOrigin =
            authority && normalizeServerOrigin(authority, options.allowLoopbackHttp);
          if (
            !text(url) ||
            !browserOrigin ||
            (!browserOrigin.startsWith("https:") && browserOrigin !== serverOrigin)
          ) {
            return failure(
              "The SSO server returned an invalid browser address.",
              "invalid_sso_start",
            );
          }
          const callback = await openAuthSession(url, ssoRedirectUri);
          if (current !== connection) return unavailable();
          if (callback === undefined) return failure("Workspace SSO was canceled.", "sso_canceled");
          const verified = parseSsoCallbackUrl(callback, ssoRedirectUri, state);
          if (!verified)
            return failure(
              "Couldn’t verify the Workspace SSO response. Try signing in again.",
              "invalid_sso_callback",
            );
          exchange = await connection.client.exchangeSsoCode({
            code: verified.code,
            codeVerifier: verifier,
            state,
            deviceId,
          });
        } catch {
          return failure(
            "Couldn’t complete Workspace SSO in the browser. Try again.",
            "sso_browser",
          );
        }
        if (!exchange.ok) return exchange;
        if (!isAuthResponse(exchange.value)) {
          await connection.client.logout().catch(() => {});
          await clear(connection).catch(() => {});
          return failure("The SSO server returned an invalid session.", "invalid_sso_session");
        }
        return { ok: true, value: exchange.value };
      });
    },
    async selectWorkspace(workspaceId: string): Promise<Result<void>> {
      const connection = current;
      if (!connection || state.status !== "signed_in" || state.signingOut) return unavailable();
      const activeWorkspace = state.workspaces.find(({ id }) => id === workspaceId);
      if (!activeWorkspace)
        return failure("You aren’t a member of that workspace.", "not_a_member");
      try {
        await write(connection, async () => {
          if (
            connection.clearing ||
            !connection.session ||
            state.status !== "signed_in" ||
            state.signingOut
          )
            return;
          if (connection.session.activeWorkspaceId === workspaceId) return;
          const next = { ...connection.session, activeWorkspaceId: workspaceId };
          await storage.save(next);
          connection.session = next;
          publish({
            ...state,
            activeWorkspace,
            workspaceClient: connection.client.forWorkspace(workspaceId),
          });
        });
        return current === connection && !connection.clearing
          ? { ok: true, value: undefined }
          : unavailable();
      } catch {
        return failure("Couldn’t save the workspace selection.", "session_storage");
      }
    },
    async forgetSession(): Promise<void> {
      const connection = current;
      current = undefined;
      if (connection) connection.clearing = true;
      try {
        await storage.clear();
      } catch {
        // Still leave restore_error so the user is never trapped on an unreachable server.
      }
      publish({ status: "signed_out" });
    },
    async signOut(): Promise<Result<{ ok: true }>> {
      const connection = current;
      if (!connection || state.status !== "signed_in" || state.signingOut) return unavailable();
      const session = state;
      publish({ ...state, signingOut: true });
      const withTimeout = <T>(work: Promise<T>, fallback: T): Promise<T> =>
        Promise.race([
          work,
          new Promise<T>((resolve) => {
            const timer = setTimeout(() => resolve(fallback), 5_000);
            timer.unref?.();
          }),
        ]);
      try {
        await withTimeout(Promise.resolve(options.onSignedOut?.(session)), undefined);
      } catch {
        // Server logout also removes this device session's push registrations.
      }
      try {
        const result = await withTimeout(
          connection.client.logout(),
          failure("Sign-out timed out; local credentials were cleared.", "timeout"),
        );
        try {
          await clear(connection);
        } catch {
          return failure("Couldn’t clear the session from this device.", "session_storage");
        }
        return result;
      } finally {
        finish(connection);
      }
    },
    async listSessions(): Promise<Result<readonly MobileSessionSummary[]>> {
      const connection = current;
      if (!connection || state.status !== "signed_in" || state.signingOut) return unavailable();
      const result = await connection.client.listSessions();
      if (!result.ok) return result;
      const sessions = result.value.sessions.filter(
        ({ deviceSessionId }) => !connection.revoked.has(deviceSessionId),
      );
      if (current === connection && state.status === "signed_in") publish({ ...state, sessions });
      return { ok: true, value: sessions };
    },
    async revokeSession(deviceSessionId: string): Promise<Result<{ ok: true }>> {
      const connection = current;
      if (!connection || state.status !== "signed_in" || state.signingOut) return unavailable();
      const result = await connection.client.revokeSession(deviceSessionId);
      if (!result.ok || current !== connection || state.status !== "signed_in") return result;
      if (deviceSessionId === state.deviceSessionId) {
        try {
          await clear(connection);
        } catch {
          return failure("Couldn’t clear the session from this device.", "session_storage");
        } finally {
          finish(connection);
        }
      } else {
        connection.revoked.add(deviceSessionId);
        publish({
          ...state,
          sessions: state.sessions.filter((session) => session.deviceSessionId !== deviceSessionId),
        });
      }
      return result;
    },
    async deleteAccount(input: MobileAccountDeleteRequest): Promise<Result<{ ok: true }>> {
      const connection = current;
      if (!connection || state.status !== "signed_in" || state.signingOut) return unavailable();
      const parsed = parseMobileAccountDeleteRequest(input);
      if (!parsed) {
        return failure(
          "Enter your account email to confirm permanent deletion.",
          "invalid_request",
        );
      }
      const session = state;
      const fetcher = options.fetch ?? globalThis.fetch;
      const sendDelete = async (accessToken: string | undefined) =>
        fetcher(session.serverOrigin + HOSTED_MOBILE_ROUTES.accountDelete, {
          method: "DELETE",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
          },
          body: JSON.stringify(parsed),
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
        });

      let response: Response;
      try {
        response = await sendDelete(connection.session?.tokens.accessToken);
        if (response.status === 401 && current === connection && !connection.clearing) {
          const refreshed = await connection.client.refresh();
          if (refreshed.ok && current === connection && !connection.clearing) {
            response = await sendDelete(refreshed.value.accessToken);
          }
        }
      } catch {
        return failure(
          "Couldn’t reach the server to delete your account. Check your connection and try again.",
          "transport_error",
        );
      }

      if (current !== connection || state.status !== "signed_in") return unavailable();

      if (response.status === 204 || response.ok) {
        publish({ ...state, signingOut: true });
        try {
          await Promise.resolve(options.onSignedOut?.(session));
        } catch {
          // Best-effort local push cleanup; server already revoked all sessions on deletion.
        }
        try {
          await clear(connection);
        } catch {
          // Still finish local sign-out so deleted credentials are never reused.
        } finally {
          finish(connection, "Your account has been permanently deleted.");
        }
        return { ok: true, value: { ok: true } };
      }

      const details: unknown = await response.json().catch(() => undefined);
      const body = record(details) ? details : {};
      const serverMessage = typeof body.error === "string" ? body.error : undefined;
      const serverCode = typeof body.code === "string" ? body.code : undefined;

      if (response.status === 404 || response.status === 501) {
        return {
          ok: false,
          error: {
            status: response.status,
            code: serverCode ?? "account_deletion_unavailable",
            message:
              serverMessage ??
              "In-app account deletion is not enabled on this server yet. Contact your workspace administrator or update the server.",
          },
        };
      }
      if (response.status === 409) {
        return {
          ok: false,
          error: {
            status: 409,
            code: serverCode ?? "sole_owner",
            message:
              serverMessage ??
              "You are the sole owner of a workspace. Transfer ownership or delete that workspace before deleting your account.",
          },
        };
      }
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          error: {
            status: response.status,
            code: serverCode ?? "reauth_required",
            message:
              serverMessage ?? "Could not verify your identity. Check your password and try again.",
          },
        };
      }
      return {
        ok: false,
        error: {
          status: response.status,
          ...(serverCode ? { code: serverCode } : {}),
          message: serverMessage ?? `Account deletion failed (HTTP ${response.status}).`,
        },
      };
    },
  };
}

export type MobileAuthController = ReturnType<typeof createMobileAuthController>;
