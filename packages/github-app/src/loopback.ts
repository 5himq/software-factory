import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

/**
 * What a handler returns: the response, and optionally a function to run once
 * the response has been written (or the connection has dropped). The flow uses
 * it to finish only after the browser has its page.
 */
export interface LoopbackReply {
  readonly response: Response;
  readonly afterSend?: () => void;
}

/** Handlers see bodiless requests: the callback server only serves GETs. */
export type LoopbackHandler = (request: Request) => Promise<LoopbackReply> | LoopbackReply;

export interface LoopbackServer {
  readonly port: number;
  /** `http://127.0.0.1:<port>` */
  readonly origin: string;
  /** Stops listening and drops every connection. Safe to call twice. */
  close(): Promise<void>;
}

/**
 * Listens on 127.0.0.1 with a random port, over `node:http` (Bun and Node
 * both provide it). Never binds another interface.
 */
export function listenLoopback(handler: LoopbackHandler): Promise<LoopbackServer> {
  const server: Server = createServer((incoming, outgoing) => {
    void respond(handler, incoming, outgoing);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (typeof address !== "object" || address === null) {
        server.close();
        reject(new Error("the callback server has no address"));
        return;
      }
      let closing: Promise<void> | undefined;
      resolve({
        port: address.port,
        origin: `http://127.0.0.1:${address.port}`,
        close: () => {
          closing ??= new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          });
          return closing;
        },
      });
    });
  });
}

async function respond(
  handler: LoopbackHandler,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  let closed = false;
  let after: (() => void) | undefined;
  const runAfter = () => {
    const fn = after;
    after = undefined;
    fn?.();
  };
  const isClosed = () =>
    closed || outgoing.destroyed || outgoing.writableEnded || Boolean(outgoing.socket?.destroyed);
  outgoing.once("close", () => {
    closed = true;
    runAfter();
  });
  try {
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (typeof value === "string") headers.set(name, value);
      else if (value !== undefined) for (const item of value) headers.append(name, item);
    }
    // The URL's authority is fixed; the Host header is passed through untouched
    // so the handler can refuse foreign hosts (DNS rebinding).
    const address = incoming.socket.localPort ?? 0;
    const request = new Request(`http://127.0.0.1:${address}${incoming.url ?? "/"}`, {
      method: incoming.method === "HEAD" ? "HEAD" : (incoming.method ?? "GET"),
      headers,
    });
    const reply = await handler(request);
    after = reply.afterSend;
    if (isClosed()) {
      await reply.response.body?.cancel().catch(() => {});
      runAfter();
      return;
    }
    const body = new Uint8Array(await reply.response.arrayBuffer());
    if (isClosed()) {
      runAfter();
      return;
    }
    const outHeaders: Record<string, string> = {};
    reply.response.headers.forEach((value, name) => {
      outHeaders[name] = value;
    });
    outgoing.writeHead(reply.response.status, outHeaders);
    outgoing.end(request.method === "HEAD" ? undefined : body, runAfter);
  } catch {
    // Never echo the error: it could quote a request line with a code in it.
    if (isClosed()) {
      runAfter();
      return;
    }
    try {
      if (!outgoing.headersSent) outgoing.writeHead(500, { "content-type": "text/plain" });
      outgoing.end("internal error", runAfter);
    } catch {
      runAfter();
    }
  }
}
