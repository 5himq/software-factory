import {
  MOBILE_WORKSPACE_HEADER,
  type MobileAccountDeleteRequest,
  type MobileAuthResponse,
  type MobileAuthTokens,
  type MobileLiveActivityRegistrationRequest,
  type MobileLiveActivityRegistrationResponse,
  type MobileLoginRequest,
  type MobilePushDeviceRegistrationRequest,
  type MobilePushDeviceRegistrationResponse,
  type MobileRefreshRequest,
  type MobileSessionsResponse,
  type MobileSsoExchangeRequest,
  type MobileWidgetTokenResponse,
  type MobileWorkspaceSummary,
  parseWidgetSnapshotV1,
  HOSTED_MOBILE_ROUTES as routes,
  type WidgetSnapshotV1,
} from "@agentrail/contracts";
import { type ClientOptions, FactoryClient, type Result } from "./index.ts";

type StoreOperation = void | Promise<void>;

export interface HostedMobileClientOptions {
  baseUrl: string;
  fetch?: ClientOptions["fetch"];
  /** Loads stored tokens until this client first persists or clears a session. */
  getTokens?: () =>
    | MobileAuthTokens
    | null
    | undefined
    | Promise<MobileAuthTokens | null | undefined>;
  setTokens?: (tokens: MobileAuthTokens) => StoreOperation;
  clearTokens?: () => StoreOperation;
  onSessionRevoked?: () => StoreOperation;
}

type Ok = { ok: true };

export class HostedMobileClient {
  private readonly options: HostedMobileClientOptions;
  private readonly origin: string;
  private tokens: MobileAuthTokens | undefined;
  private loaded = false;
  private refreshing: Promise<Result<MobileAuthResponse>> | undefined;
  private loggingOut = false;

  constructor(options: HostedMobileClientOptions) {
    this.options = options;
    this.origin = new URL(options.baseUrl).origin;
  }

  private async getTokens() {
    if (this.loaded) return this.tokens;
    const stored = await this.options.getTokens?.();
    return this.loaded ? this.tokens : (stored ?? undefined);
  }

  private async persist({
    accessToken,
    refreshToken,
    expiresAt,
    deviceSessionId,
  }: MobileAuthTokens) {
    const tokens = { accessToken, refreshToken, expiresAt, deviceSessionId };
    this.tokens = tokens;
    this.loaded = true;
    await this.options.setTokens?.(tokens);
  }

  private async clear() {
    this.tokens = undefined;
    this.loaded = true;
    await this.options.clearTokens?.();
  }

  private async send<T>(
    path: string,
    method: string,
    body: unknown,
    bearer?: string,
    workspaceId?: string,
  ): Promise<Result<T>> {
    try {
      const headers = new Headers();
      if (bearer) headers.set("authorization", `Bearer ${bearer}`);
      if (workspaceId) headers.set(MOBILE_WORKSPACE_HEADER, workspaceId);
      if (body !== undefined) headers.set("content-type", "application/json");
      const response = await (this.options.fetch ?? fetch)(this.origin + path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: "omit",
        redirect: "error",
      });
      const result = await readHttpResult(response);
      if (result.ok && result.value.status === 204) {
        return { ok: true, value: { ok: true } as T };
      }
      return await decodeResponse<T>(result);
    } catch (error) {
      return transportError(error);
    }
  }

  private async authorized<T>(
    path: string,
    method: string,
    body?: unknown,
    workspaceId?: string,
  ): Promise<Result<T>> {
    try {
      const bearer = (await this.getTokens())?.accessToken;
      const result = await this.send<T>(path, method, body, bearer, workspaceId);
      if (result.ok || result.error.status !== 401 || this.loggingOut) return result;
      const current = (await this.getTokens())?.accessToken;
      if ((!current || current === bearer) && !(await this.refresh()).ok) return result;
      return this.send<T>(path, method, body, (await this.getTokens())?.accessToken, workspaceId);
    } catch (error) {
      return transportError(error);
    }
  }

  async login(input: MobileLoginRequest): Promise<Result<MobileAuthResponse>> {
    return this.authenticate(routes.login, input);
  }

  exchangeSsoCode(input: MobileSsoExchangeRequest): Promise<Result<MobileAuthResponse>> {
    return this.authenticate(routes.ssoExchange, input);
  }

  private async authenticate(
    path: string,
    input: MobileLoginRequest | MobileSsoExchangeRequest,
  ): Promise<Result<MobileAuthResponse>> {
    try {
      const result = await this.send<MobileAuthResponse>(path, "POST", input);
      if (result.ok) await this.persist(result.value);
      return result;
    } catch (error) {
      return transportError(error);
    }
  }

  refresh(): Promise<Result<MobileAuthResponse>> {
    if (this.loggingOut) {
      return Promise.resolve({ ok: false, error: { status: 401, message: "Logout in progress" } });
    }
    this.refreshing ??= this.rotate().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async rotate(clearOnRevoke = true): Promise<Result<MobileAuthResponse>> {
    try {
      const tokens = await this.getTokens();
      if (!tokens) {
        return { ok: false, error: { status: 401, message: "No mobile session to refresh" } };
      }
      const body: MobileRefreshRequest = { refreshToken: tokens.refreshToken };
      const result = await this.send<MobileAuthResponse>(routes.refresh, "POST", body);
      if (result.ok) await this.persist(result.value);
      else if (clearOnRevoke && (result.error.status === 401 || result.error.status === 403)) {
        try {
          await this.clear();
        } finally {
          await this.options.onSessionRevoked?.();
        }
      }
      return result;
    } catch (error) {
      return transportError(error);
    }
  }

  async logout(): Promise<Result<Ok>> {
    this.loggingOut = true;
    try {
      try {
        // Finish a rotation already in flight before revoking its device session.
        await this.refreshing;
        let current = await this.getTokens();
        let rotated = false;
        const exp = current ? Date.parse(current.expiresAt) : Number.NaN;
        if (current && (!Number.isFinite(exp) || exp <= Date.now() + 30_000)) {
          rotated = true;
          const refreshed = await this.rotate(false);
          if (refreshed.ok) current = refreshed.value;
        }
        let result = await this.send<Ok>(routes.logout, "POST", undefined, current?.accessToken);
        if (!result.ok && result.error.status === 401 && !rotated && current?.refreshToken) {
          const refreshed = await this.rotate(false);
          if (refreshed.ok) {
            result = await this.send<Ok>(
              routes.logout,
              "POST",
              undefined,
              refreshed.value.accessToken,
            );
          }
        }
        return result;
      } finally {
        await this.clear();
      }
    } catch (error) {
      return transportError(error);
    } finally {
      this.loggingOut = false;
    }
  }

  listSessions(): Promise<Result<MobileSessionsResponse>> {
    return this.authorized(routes.sessions, "GET");
  }

  revokeSession(deviceSessionId: string): Promise<Result<Ok>> {
    return this.authorized(
      routes.session.replace(":id", encodeURIComponent(deviceSessionId)),
      "DELETE",
    );
  }

  listWorkspaces(): Promise<
    Result<{ workspaces: MobileWorkspaceSummary[]; activeWorkspaceId: string | null }>
  > {
    return this.authorized("/api/hosted/workspaces", "GET");
  }

  registerPushDevice(
    workspaceId: string,
    input: MobilePushDeviceRegistrationRequest,
  ): Promise<Result<MobilePushDeviceRegistrationResponse>> {
    return this.authorized(routes.pushDevices, "POST", input, workspaceId);
  }

  unregisterPushDevice(workspaceId: string, deviceId: string): Promise<Result<Ok>> {
    return this.authorized(
      routes.pushDevice.replace(":deviceId", encodeURIComponent(deviceId)),
      "DELETE",
      undefined,
      workspaceId,
    );
  }

  requestWidgetToken(workspaceId: string): Promise<Result<MobileWidgetTokenResponse>> {
    return this.authorized(routes.widgetToken, "POST", undefined, workspaceId);
  }

  async getWidgetSnapshot(
    workspaceId: string,
    options?: { redacted?: boolean; widgetToken?: string },
  ): Promise<Result<WidgetSnapshotV1>> {
    const path = routes.widgetSnapshot + (options?.redacted ? "?redacted=1" : "");
    // An extension must never load or rotate the app's session, even on 401.
    const result =
      options?.widgetToken !== undefined
        ? await this.send<unknown>(path, "GET", undefined, options.widgetToken, workspaceId)
        : await this.authorized<unknown>(path, "GET", undefined, workspaceId);
    if (!result.ok) return result;
    const snapshot = parseWidgetSnapshotV1(result.value);
    if (
      !snapshot ||
      snapshot.workspaceId !== workspaceId ||
      (options?.redacted && !snapshot.privacyRedacted)
    )
      return { ok: false, error: { message: "Invalid widget snapshot", code: "invalid_response" } };
    return { ok: true, value: snapshot };
  }

  registerLiveActivity(
    input: MobileLiveActivityRegistrationRequest,
  ): Promise<Result<MobileLiveActivityRegistrationResponse>> {
    return this.authorized(routes.liveActivities, "POST", input, input.workspaceId);
  }

  unregisterLiveActivity(activityId: string): Promise<Result<Ok>> {
    return this.authorized(
      routes.liveActivity.replace(":id", encodeURIComponent(activityId)),
      "DELETE",
    );
  }

  async deleteAccount(input: MobileAccountDeleteRequest): Promise<Result<Ok>> {
    try {
      await this.refreshing;
      let session = await this.getTokens();
      if (session && Date.parse(session.expiresAt) <= Date.now() + 30000) {
        const refreshed = await this.refresh();
        if (!refreshed.ok) return refreshed;
        session = refreshed.value;
      }
      // A 401 can mean a wrong confirmation password. Never replay deletion.
      const result = await this.send<Ok>(
        routes.accountDelete,
        "DELETE",
        input,
        session?.accessToken,
      );
      if (result.ok) {
        await this.refreshing;
        if ((await this.getTokens())?.deviceSessionId === session?.deviceSessionId)
          await this.clear();
      }
      return result;
    } catch (error) {
      return transportError(error);
    }
  }

  forWorkspace(workspaceId: string): FactoryClient {
    return new FactoryClient({
      baseUrl: this.origin,
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
      workspaceId,
      getBearer: async () => (await this.getTokens())?.accessToken,
      onUnauthorized: async () => (await this.refresh()).ok,
    });
  }
}

function transportError(error: unknown): Result<never> {
  return { ok: false, error: { message: String(error), code: "transport_error" } };
}

export async function readHttpResult(response: Response): Promise<Result<Response>> {
  if (response.ok) return { ok: true, value: response };
  const details: unknown = await response.json().catch(() => undefined);
  const fields = details && typeof details === "object" ? (details as Record<string, unknown>) : {};
  return {
    ok: false,
    error: {
      status: response.status,
      message: typeof fields.error === "string" ? fields.error : `HTTP ${response.status}`,
      ...(typeof fields.code === "string" ? { code: fields.code } : {}),
      details,
    },
  };
}

export async function decodeResponse<T>(result: Result<Response>): Promise<Result<T>> {
  if (!result.ok) return result;
  try {
    return { ok: true, value: (await result.value.json()) as T };
  } catch (error) {
    return {
      ok: false,
      error: { message: String(error), code: "invalid_response", status: result.value.status },
    };
  }
}
