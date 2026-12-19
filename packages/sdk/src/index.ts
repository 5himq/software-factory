import type * as Api from "@agentrail/contracts";
import { MOBILE_WORKSPACE_HEADER, API_ROUTES as routes } from "@agentrail/contracts";
import { decodeResponse, readHttpResult } from "./hosted.ts";
import { envelopes, untilAbort } from "./sse.ts";

export { buildMobileWebHandoffUrl, parseMobileRunLink } from "@agentrail/contracts";
export { HostedMobileClient, type HostedMobileClientOptions } from "./hosted.ts";
export * from "./phase4/index.ts";
export { type ReconnectOptions, type StreamStatus, streamEventsWithReconnect } from "./sse.ts";

export interface ClientOptions {
  baseUrl?: string;
  bearer?: string;
  workspaceId?: string | (() => string | undefined);
  getBearer?: () => string | undefined | Promise<string | undefined>;
  onUnauthorized?: () => Promise<boolean>;
  /** Defaults to sending Origin on JSON writes unless configured for cookie-free Bearer auth. */
  sendOriginHeader?: boolean;
  /** Full Cookie header for a factory login session. */
  cookie?: string;
  headers?: RequestInit["headers"];
  /** May route requests through the owner's Unix socket. */
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
}
export interface ClientError {
  message: string;
  status?: number;
  code?: string;
  details?: unknown;
}
export type Result<T> = { ok: true; value: T } | { ok: false; error: ClientError };
export interface PolicyPreview {
  dryRun: true;
  impacts: {
    repo: string;
    workflow: string;
    status: "ok" | "raised" | "refused";
    raised?: string[];
    reasons?: string[];
  }[];
  summary: { ok: number; raised: number; refused: number };
}
export interface StreamOptions {
  runId?: string;
  lastEventId?: string;
  signal?: AbortSignal;
  /** Called when the server sends an explicit SSE end event. */
  onEnd?: () => void;
}
export type LedgerQuery = { from?: string; to?: string; group?: string | readonly string[] };
type Decision = Extract<Api.RunActionRequest, { kind: "decide" }> &
  Pick<Extract<Api.RunActionRequest, { kind: "guide" }>, "attachments">;
export type RunAction =
  | Api.RunActionRequest
  | Decision
  | (Omit<Decision, "kind" | "decision"> & { kind: Decision["decision"] });
const newIdempotencyKey = (): string => {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};
const failed = (
  message: string,
  code: string,
  status?: number,
): Extract<Result<never>, { ok: false }> => ({
  ok: false,
  error: { message, code, ...(status === undefined ? {} : { status }) },
});
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object";
export class FactoryClient {
  private readonly origin: string;
  private readonly options: ClientOptions;
  private refreshing: Promise<boolean> | undefined;
  private refreshVersion = 0;
  constructor(options: ClientOptions = {}) {
    this.origin = new URL(options.baseUrl ?? "http://127.0.0.1:7347").origin;
    this.options = options;
  }
  private bearer() {
    return this.options.getBearer ? this.options.getBearer() : this.options.bearer;
  }
  private refreshOnce(callback: () => Promise<boolean>) {
    this.refreshing ??= Promise.resolve()
      .then(callback)
      .catch(() => false)
      .then((refreshed) => {
        if (refreshed) this.refreshVersion++;
        return refreshed;
      })
      .finally(() => {
        this.refreshing = undefined;
      });
    return this.refreshing;
  }
  private async request(path: string, init: RequestInit = {}): Promise<Result<Response>> {
    try {
      const { workspaceId, sendOriginHeader, onUnauthorized } = this.options;
      const headers = new Headers(this.options.headers);
      if (this.options.cookie) headers.set("cookie", this.options.cookie);
      const cookieFreeBearer =
        !!(this.options.bearer || this.options.getBearer) && !headers.has("cookie");
      const workspace = typeof workspaceId === "function" ? workspaceId() : workspaceId;
      if (workspace) headers.set(MOBILE_WORKSPACE_HEADER, workspace);
      if (!(sendOriginHeader ?? !cookieFreeBearer)) headers.delete("origin");
      if (
        (init.body !== undefined || init.method === "DELETE") &&
        (sendOriginHeader ?? !cookieFreeBearer)
      )
        headers.set("origin", this.origin);
      if (init.body !== undefined) {
        headers.set("content-type", "application/json");
      }
      for (const [key, value] of new Headers(init.headers)) headers.set(key, value);
      if (cookieFreeBearer && init.method === "POST" && !headers.has("idempotency-key"))
        headers.set("idempotency-key", newIdempotencyKey());
      const send = (bearer: string | undefined) => {
        if (init.signal?.aborted) throw new Error("Request aborted");
        const attemptHeaders = new Headers(headers);
        if (bearer) attemptHeaders.set("authorization", `Bearer ${bearer}`);
        return (this.options.fetch ?? fetch)(this.origin + path, {
          ...init,
          ...(cookieFreeBearer ? { credentials: "omit" } : {}),
          redirect: "error",
          headers: attemptHeaders,
        });
      };
      const bearer = await this.bearer();
      const version = this.refreshVersion;
      let response = await send(bearer);
      if (response.status === 401 && onUnauthorized && !init.signal?.aborted) {
        const current = await this.bearer();
        const refreshed =
          !init.signal?.aborted &&
          ((current ? current !== bearer : false) ||
            version !== this.refreshVersion ||
            (await this.refreshOnce(onUnauthorized)));
        if (refreshed && !init.signal?.aborted) {
          await response.body?.cancel().catch(() => {});
          response = await send(await this.bearer());
        }
      }
      if (init.signal?.aborted) {
        await response.body?.cancel().catch(() => {});
        return failed("Request aborted", "transport_error");
      }
      return await readHttpResult(response);
    } catch (error) {
      return failed(String(error), "transport_error");
    }
  }
  private async json<T>(path: string, body?: unknown, method = "POST"): Promise<Result<T>> {
    const result = await this.request(
      path,
      body === undefined ? {} : { method, body: JSON.stringify(body) },
    );
    return decodeResponse<T>(result);
  }
  health() {
    return this.json<Api.HealthResponse>(routes.health);
  }
  me() {
    return this.json<Api.MeResponse>(routes.me);
  }
  listRuns() {
    return this.json<Api.RunsResponse>(routes.runs);
  }
  getRun(id: string) {
    return this.json<Api.RunDetailResponse>(byId(routes.run, id));
  }
  async getRunEvents(id: string): Promise<Result<Api.FactoryEvent[]>> {
    const result = await this.getRun(id);
    return result.ok ? { ok: true, value: result.value.events } : result;
  }
  getRunPreviews(id: string) {
    return this.json<Api.RunPreviewsResponse>(byId(routes.runPreviews, id));
  }
  async requestRunPreview(runId: string, input: Api.StartReview) {
    return decodeResponse<Api.ReviewView>(
      await this.request(byId(routes.runPreviews, runId), {
        method: "POST",
        body: JSON.stringify(input),
        headers: { "idempotency-key": input.key },
      }),
    );
  }
  async stopRunPreview(runId: string, reviewId: string): Promise<Result<{ ok: true }>> {
    const result = await this.request(
      byId(routes.runPreviews, runId) + "/" + encodeURIComponent(reviewId),
      { method: "DELETE" },
    );
    return result.ok ? { ok: true, value: { ok: true } } : result;
  }
  async actOnRun(id: string, action: RunAction, options?: { idempotencyKey?: string }) {
    const body =
      action.kind === "approve" || action.kind === "reject" || action.kind === "request_changes"
        ? { ...action, kind: "decide", decision: action.kind }
        : action;
    return decodeResponse<{ ok: true }>(
      await this.request(byId(routes.runActions, id), {
        method: "POST",
        body: JSON.stringify(body),
        ...(options
          ? { headers: { "idempotency-key": options.idempotencyKey ?? newIdempotencyKey() } }
          : {}),
      }),
    );
  }
  listWorkItems() {
    return this.json<Api.WorkItemsResponse>(routes.workItems);
  }
  createWorkItem(input: Api.WorkItemCreateRequest) {
    return this.json<Api.WorkItemCreated>(routes.workItems, input);
  }
  estimateWorkItem(input: Api.EstimateRequest) {
    return this.json<Api.EstimateResponse>(routes.estimate, input);
  }
  listInbox() {
    return this.json<Api.InboxResponse>(routes.inbox);
  }
  listWorkflows() {
    return this.json<Api.WorkflowsResponse>(routes.workflows);
  }
  listLedger(query: LedgerQuery = {}) {
    const params = new URLSearchParams();
    if (query.from) params.set("from", query.from);
    if (query.to) params.set("to", query.to);
    for (const group of typeof query.group === "string" ? [query.group] : (query.group ?? []))
      params.append("group", group);
    return this.json<Api.LedgerResponse>(routes.ledger + (params.size ? `?${params}` : ""));
  }
  /** Reports containing a finding linked to the run. The list route returns report references. */
  async getFindings(runId?: string): Promise<Result<Api.FindingsReportsResponse>> {
    const reports = await this.listFindingsReports();
    if (!runId || !reports.ok) return reports;
    const matching: Api.FindingsReportsResponse = [];
    for (const report of reports.value) {
      const blob = await this.getBlob(report.report.json);
      if (!blob.ok) return blob;
      try {
        const body: unknown = JSON.parse(new TextDecoder().decode(blob.value));
        if (!record(body) || !Array.isArray(body.findings)) throw new Error("Missing findings");
        if (
          body.findings.some(
            (f) =>
              Array.isArray(f.runs) && f.runs.some((r: unknown) => record(r) && r.runId === runId),
          )
        )
          matching.push(report);
      } catch (error) {
        return failed(String(error), "invalid_response");
      }
    }
    return { ok: true, value: matching };
  }
  listUsers() {
    return this.json<Api.DirectoryResponse>(routes.users);
  }
  sendDirectoryCommand(command: Api.DirectoryCommand | Api.TeamInitCommand) {
    return this.json<{ ok: true }>(routes.users, command);
  }
  listNodes() {
    return this.json<Api.NodesResponse>(routes.nodes);
  }
  getBudgets() {
    return this.json<Api.BudgetsResponse>(routes.budgets);
  }
  listFindingsReports() {
    return this.json<Api.FindingsReportsResponse>(routes.findingsReports);
  }
  getTeamPolicy() {
    return this.json<Api.TeamPolicyResponse>(routes.teamPolicy);
  }
  putTeamPolicy(
    policy: Api.TeamPolicyPut,
    options: { dryRun: true },
  ): Promise<Result<PolicyPreview>>;
  putTeamPolicy(
    policy: Api.TeamPolicyPut,
    options?: { dryRun?: false },
  ): Promise<Result<Api.TeamPolicyResponse>>;
  putTeamPolicy(
    policy: Api.TeamPolicyPut,
    options: { dryRun?: boolean },
  ): Promise<Result<PolicyPreview | Api.TeamPolicyResponse>>;
  async putTeamPolicy(
    policy: Api.TeamPolicyPut,
    options: { dryRun?: boolean } = {},
  ): Promise<Result<PolicyPreview | Api.TeamPolicyResponse>> {
    if (!options.dryRun) return this.json<Api.TeamPolicyResponse>(routes.teamPolicy, policy, "PUT");
    const capability = await this.request(routes.teamPolicy);
    if (!capability.ok) return capability;
    await capability.value.body?.cancel();
    const unsupported = failed(
      "Server does not support team policy previews",
      "dry_run_unsupported",
    );
    if (capability.value.headers.get("x-factory-dry-run") !== "1") return unsupported;
    const result = await decodeResponse<PolicyPreview>(
      await this.request(`${routes.teamPolicy}?dryRun=true`, {
        method: "PUT",
        headers: { "x-factory-dry-run": "1" },
        body: JSON.stringify(policy),
      }),
    );
    if (result.ok && result.value?.dryRun !== true) return unsupported;
    return result;
  }
  listContext() {
    return this.json<Api.ContextSearchResponse>(routes.context);
  }
  getContext(id: string) {
    return this.json<Api.ContextRecordResponse>(byId(routes.contextRecord, id));
  }
  recordContext(input: Api.ContextRecordCreate) {
    return this.json<Api.ContextWriteResponse>(routes.context, input);
  }
  listConnections() {
    return this.json<Api.ConnectionsResponse>(routes.connections);
  }
  getConfigTree() {
    return this.json<Api.ConfigTreeResponse>(routes.configTree);
  }
  getConfigFile(path: string) {
    return this.json<Api.ConfigFileResponse>(
      `${routes.configFile}?path=${encodeURIComponent(path)}`,
    );
  }
  validateConfig(request: Api.ConfigValidateRequest) {
    return this.json<Api.ConfigValidateResponse>(routes.configValidate, request);
  }
  testConfigFilter(request: Api.ConfigTestFilterRequest) {
    return this.json<Api.ConfigTestFilterResponse>(routes.configTestFilter, request);
  }
  applyConfigFiles(request: Api.ConfigApplyRequest) {
    return this.json<Api.ConfigApplyResponse>(routes.configApply, request);
  }
  listBenchmarks() {
    return this.json<Api.BenchmarkListResponse>(routes.benchmarks);
  }
  getBenchmarkSuite(suite: string) {
    return this.json<Api.BenchmarkDetailResponse>(
      routes.benchmarkSuite.replace(":suite", encodeURIComponent(suite)),
    );
  }
  runBenchmarkSuite(suite: string) {
    return this.json<Api.BenchmarkReportView>(
      routes.benchmarkRun.replace(":suite", encodeURIComponent(suite)),
      {},
    );
  }
  addBenchmarkCase(suite: string, request: Api.AddBenchmarkCaseRequest) {
    return this.json<Api.BenchmarkDetailResponse>(
      routes.benchmarkCases.replace(":suite", encodeURIComponent(suite)),
      request,
    );
  }
  listResources() {
    return this.getResources();
  }
  getResources() {
    return this.json<Api.ResourcesResponse>(routes.resources);
  }
  pruneResources(request: Api.PruneResourcesRequest = {}) {
    return this.json<Api.PruneResourcesResponse>(routes.resourcesPrune, request);
  }
  listQuickCommands() {
    return this.json<Api.QuickCommandsResponse>(routes.quickCommands);
  }
  async getBlob(hash: string): Promise<Result<Uint8Array>> {
    const result = await this.request(routes.blob.replace(":hash", encodeURIComponent(hash)));
    if (!result.ok) return result;
    try {
      return { ok: true, value: new Uint8Array(await result.value.arrayBuffer()) };
    } catch (error) {
      return failed(String(error), "transport_error");
    }
  }
  async *streamEvents(options: StreamOptions = {}): AsyncGenerator<Api.EventEnvelope> {
    const { signal, runId, lastEventId, onEnd } = options;
    if (signal?.aborted) return;
    const opening = this.request(
      runId === undefined ? routes.events : byId(routes.runEvents, runId),
      {
        headers: {
          accept: "text/event-stream",
          ...(lastEventId ? { "last-event-id": lastEventId } : {}),
        },
        ...(signal ? { signal } : {}),
      },
    );
    const result = await untilAbort(opening, signal);
    if (!result || signal?.aborted) {
      void opening.then(async (late) => {
        if (late.ok) await late.value.body?.cancel().catch(() => {});
      });
      return;
    }
    if (!result.ok) throw Object.assign(new Error(result.error.message), result.error);
    const response = result.value;
    if (
      !response.body ||
      response.headers.get("content-type")?.split(";")[0] !== "text/event-stream"
    ) {
      await response.body?.cancel();
      throw new Error("Expected an event stream");
    }
    try {
      yield* envelopes(response.body, signal, onEnd);
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
  }
}
function byId(route: string, id: string) {
  return route.replace(":id", encodeURIComponent(id));
}
export const createClient = (options?: ClientOptions) => new FactoryClient(options);
