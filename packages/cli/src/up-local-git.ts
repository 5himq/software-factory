import { execFile, spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { AgentStageDeps } from "@agentrail/agent-stage";
import { isolatedGitEnv } from "@agentrail/verify";
import type { RepoInfo, Result } from "@agentrail/workflow";
import { gitTop, resolveCommit } from "./git-config.ts";

export const LOCAL_REPO = "local/checkout";
const BASE_REF = "factory-base";
const exec = promisify(execFile);
const gitEnv = isolatedGitEnv();
const git = async (dir: string, args: string[], signal?: AbortSignal) =>
  (await exec("git", ["-C", dir, ...args], { env: gitEnv, signal })).stdout.trim();

/** Serve one bare repository behind factory-net. The proxy holds the upstream credential. */
async function gitBackend(bare: string, token: string) {
  const auth = Buffer.from(`Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`);
  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const presented = Buffer.from(req.headers.authorization ?? "");
    if (presented.length !== auth.length || !timingSafeEqual(presented, auth)) {
      res.writeHead(403).end();
      return;
    }
    const request = (req.url ?? "").split("?");
    const path = request[0]?.slice(`/${LOCAL_REPO}.git`.length);
    const query = request[1] ?? "";
    const discover =
      req.method === "GET" &&
      path === "/info/refs" &&
      /^service=git-(upload|receive)-pack$/.test(query);
    const rpc = req.method === "POST" && /^\/git-(upload|receive)-pack$/.test(path ?? "") && !query;
    if (!req.url?.startsWith(`/${LOCAL_REPO}.git/`) || request.length > 2 || !(discover || rpc)) {
      res.writeHead(404).end();
      return;
    }
    const child = spawn("git", ["http-backend"], {
      env: {
        ...gitEnv,
        GIT_PROJECT_ROOT: dirname(bare),
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: `/${basename(bare)}${path}`,
        QUERY_STRING: query,
        REQUEST_METHOD: req.method,
        REMOTE_USER: "factory",
        CONTENT_TYPE: req.headers["content-type"],
        CONTENT_LENGTH: req.headers["content-length"],
        HTTP_CONTENT_ENCODING: req.headers["content-encoding"],
        HTTP_GIT_PROTOCOL:
          typeof req.headers["git-protocol"] === "string" ? req.headers["git-protocol"] : undefined,
      },
      stdio: ["pipe", "pipe", "ignore"],
    });
    const stop = () => child.kill();
    res.once("close", stop);
    try {
      await once(child, "spawn");
      const input = pipeline(req, child.stdin);
      await Promise.all([input, writeGitResponse(child.stdout, res)]);
    } finally {
      res.off("close", stop);
      stop();
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${LOCAL_REPO}.git`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

async function writeGitResponse(stdout: NodeJS.ReadableStream, res: ServerResponse) {
  let headers = Buffer.alloc(0);
  async function* body() {
    for await (const chunk of stdout) {
      if (res.headersSent) {
        yield chunk;
        continue;
      }
      headers = Buffer.concat([headers, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
      const end = headers.indexOf("\r\n\r\n");
      if (end === -1) continue;
      let status = 200;
      for (const header of headers.subarray(0, end).toString("latin1").split("\r\n")) {
        const colon = header.indexOf(":");
        if (colon < 1) throw new Error("invalid Git CGI response");
        const name = header.slice(0, colon);
        const value = header.slice(colon + 1).trim();
        if (name.toLowerCase() === "status") status = Number.parseInt(value, 10);
        else res.setHeader(name, value);
      }
      res.writeHead(status);
      yield headers.subarray(end + 4);
    }
    if (!res.headersSent) res.writeHead(502);
  }
  await pipeline(body(), res);
}

export async function openLocalGit(root: string, stateDir: string, now: () => number) {
  const checkout = await gitTop(root);
  if (!checkout || !(await resolveCommit(checkout, "HEAD")).ok)
    throw new Error("--local requires a Git checkout with a commit at HEAD");

  const bare = join(stateDir, "local-checkout.git");
  const format = await git(checkout, ["rev-parse", "--show-object-format"]);
  await git(stateDir, [
    "init",
    "--bare",
    "--quiet",
    "--template=",
    `--initial-branch=${BASE_REF}`,
    `--object-format=${format}`,
    bare,
  ]);
  const checkoutKey = "factory.checkout";
  const previous = await git(bare, ["config", "--get", checkoutKey]).catch(() => undefined);
  if (previous !== undefined && previous !== checkout)
    throw new Error(
      "this local factory state belongs to a different checkout. Use its own --state-dir",
    );
  if (previous === undefined) await git(bare, ["config", checkoutKey, checkout]);
  // Code is fetched by exact commit id, including a pinned base after HEAD has moved.
  await git(bare, ["config", "uploadpack.allowReachableSHA1InWant", "true"]);
  const token = randomBytes(32).toString("base64url");
  const backend = await gitBackend(bare, token);
  const credential: AgentStageDeps["gitCredential"] = async () => ({
    ok: true,
    value: { token, expiresAt: now() + 30 * 60_000 },
  });
  // Fetches never use the checkout's origin or include dirty working-tree files.
  let fetching: Promise<unknown> = Promise.resolve();
  const resolveRepo = (slug: string, signal: AbortSignal): Promise<Result<RepoInfo>> => {
    const work = fetching.then(async (): Promise<Result<RepoInfo>> => {
      if (slug !== LOCAL_REPO)
        return { ok: false, error: { code: "repo_unreadable", message: `expected ${LOCAL_REPO}` } };
      try {
        const ref = `refs/heads/${BASE_REF}`;
        await git(
          bare,
          [
            "-c",
            "protocol.file.allow=always",
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            "--",
            checkout,
            `+HEAD:${ref}`,
          ],
          signal,
        );
        const baseSha = await git(bare, ["rev-parse", "--verify", ref], signal);
        return { ok: true, value: { baseSha, baseRef: BASE_REF, cloneUrl: backend.url } };
      } catch {
        return {
          ok: false,
          error: { code: "repo_unreadable", message: "could not read the local checkout's HEAD" },
        };
      }
    });
    fetching = work;
    return work;
  };

  const initial = await resolveRepo(LOCAL_REPO, AbortSignal.timeout(30_000));
  if (!initial.ok) {
    await backend.close();
    throw new Error(initial.error.message);
  }
  return {
    bare,
    url: backend.url,
    credential,
    resolveRepo,
    close: backend.close,
    async publish(runId: string, sha: string, signal: AbortSignal) {
      const branch = `factory/approved/${runId}`;
      const ref = `refs/heads/${branch}`;
      // Receive-pack refuses a checked-out branch, even if user config normally allows it. A
      // retry of the same SHA is already up to date, and a different branch tip is never replaced.
      await git(
        bare,
        [
          "-c",
          "protocol.file.allow=always",
          "push",
          "--quiet",
          "--receive-pack=git -c receive.denyCurrentBranch=refuse -c core.hooksPath=/dev/null receive-pack",
          `--force-with-lease=${ref}:`,
          "--",
          checkout,
          `${sha}:${ref}`,
        ],
        signal,
      );
      return branch;
    },
  };
}
