/**
 * The hosted routes the SDK has no method for: the live transcript, take control and revising a
 * note. A server that doesn't mount one answers 404, which is reported as not available.
 *
 * Pure TypeScript: no React Native imports.
 */
import {
  type ContextRecordContent,
  type ContextWriteResponse,
  type ControlView,
  type SessionEvent,
  TEAM_API_ROUTES,
} from "@agentrail/contracts";

export type HostedResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; status?: number };

/** Sends a request to the signed-in server with the session's credentials. */
export type AuthorizedRequest = (
  path: string,
  init: {
    method: "GET" | "POST";
    body?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  },
) => Promise<Response>;

export type SseMessage = { event: string; data: string };

export async function* readSse(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const cancel = () => void reader.cancel().catch(() => {});
  signal?.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let pending = "";
  let event = "";
  let data: string[] = [];
  try {
    while (!signal?.aborted) {
      const chunk = await reader.read();
      if (chunk.done) return;
      pending += decoder.decode(chunk.value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        if (!line) {
          if (event || data.length) yield { event: event || "message", data: data.join("\n") };
          event = "";
          data = [];
        } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        else if (line.startsWith("event:")) event = line.slice(6).trim();
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
  }
}

function parse(data: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(data);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const newKey = () =>
  globalThis.crypto?.randomUUID?.() ??
  `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export function createHostedSessionApi(request: AuthorizedRequest) {
  const sessionPath = (runId: string) =>
    TEAM_API_ROUTES.runSession.replace(":id", encodeURIComponent(runId));

  async function send(
    path: string,
    init: Parameters<AuthorizedRequest>[1],
  ): Promise<HostedResult<Response>> {
    try {
      const response = await request(path, init);
      if (response.ok) return { ok: true, value: response };
      const body = parse(await response.text().catch(() => ""));
      const reason = typeof body?.error === "string" ? body.error : undefined;
      return {
        ok: false,
        status: response.status,
        error:
          response.status === 404
            ? "This server doesn’t offer that."
            : (reason ?? `The server refused the request (${response.status}).`),
      };
    } catch {
      return { ok: false, error: "Couldn’t reach the server." };
    }
  }

  /** A write. Bearer writes need an idempotency key that matches the body's (ADR-0031). */
  async function post<T>(path: string, body: Record<string, unknown>): Promise<HostedResult<T>> {
    const key = typeof body.key === "string" ? body.key : newKey();
    const sent = await send(path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", "idempotency-key": key },
    });
    if (!sent.ok) return sent;
    try {
      return { ok: true, value: (await sent.value.json()) as T };
    } catch {
      return { ok: false, error: "The server’s answer couldn’t be read." };
    }
  }

  async function stream(
    path: string,
    signal: AbortSignal,
    onMessage: (message: SseMessage) => void,
  ): Promise<HostedResult<null>> {
    const sent = await send(path, {
      method: "GET",
      headers: { accept: "text/event-stream" },
      signal,
    });
    if (!sent.ok) return sent;
    if (!sent.value.body) return { ok: false, error: "This device can’t read a live stream." };
    const dropped = { ok: false as const, error: "The live stream dropped." };
    try {
      for await (const message of readSse(sent.value.body, signal)) {
        // The server says when it is over; a close without that is a lost connection.
        if (message.event === "end") return { ok: true, value: null };
        onMessage(message);
      }
    } catch {
      if (!signal.aborted) return dropped;
    }
    return signal.aborted ? { ok: true, value: null } : dropped;
  }

  return {
    newKey,
    /** Resolves when the run has no running attempt, the stream drops or `signal` aborts. */
    streamSession(runId: string, signal: AbortSignal, onEvent: (event: SessionEvent) => void) {
      return stream(sessionPath(runId), signal, ({ data }) => {
        const value = parse(data) as Partial<SessionEvent> | undefined;
        if (typeof value?.seq === "number" && typeof value.event?.type === "string") {
          onEvent(value as SessionEvent);
        }
      });
    },
    take(runId: string, leaseId: string) {
      return post<ControlView>(`${sessionPath(runId)}/control`, { key: newKey(), leaseId });
    },
    heartbeat(runId: string, ref: { leaseId: string; controlId: string }) {
      return post<ControlView>(`${sessionPath(runId)}/control/heartbeat`, { ...ref });
    },
    command(runId: string, ref: { leaseId: string; controlId: string }, command: string) {
      return post<unknown>(`${sessionPath(runId)}/control/commands`, {
        ...ref,
        key: newKey(),
        command,
      });
    },
    release(
      runId: string,
      ref: { leaseId: string; controlId: string },
      disposition: "resume" | "submit",
    ) {
      return post<unknown>(`${sessionPath(runId)}/control/release`, {
        ...ref,
        key: newKey(),
        disposition,
      });
    },
    controlOutput(
      runId: string,
      controlId: string,
      signal: AbortSignal,
      events: { onOutput(text: string): void; onDone(exitCode: number | undefined): void },
    ) {
      const path = `${sessionPath(runId)}/control/${encodeURIComponent(controlId)}/output?after=0`;
      return stream(path, signal, ({ event, data }) => {
        const value = parse(data);
        if (event === "output" && typeof value?.text === "string") events.onOutput(value.text);
        if (event === "done") {
          events.onDone(typeof value?.exitCode === "number" ? value.exitCode : undefined);
        }
      });
    },
    reviseNote(id: string, expect: string, content: ContextRecordContent) {
      const path = TEAM_API_ROUTES.contextRecord.replace(":id", encodeURIComponent(id));
      return post<ContextWriteResponse>(path, { kind: "revise", expect, content });
    },
  };
}

export type HostedSessionApi = ReturnType<typeof createHostedSessionApi>;
