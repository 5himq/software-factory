/**
 * Desktop updates as a state machine: read a signed release manifest over HTTPS, accept only a
 * newer version, download the archive, check its SHA-256, and wait for the person to restart.
 *
 * The manifest is signed with Ed25519, so a compromised download host can't offer its own build
 * with a matching checksum. Without a release key the updater stays off. Installing is the
 * shell's job (`install`); macOS checks the new app's code signature there as well.
 *
 * Terminals belong to `factoryd`, which outlives the window. A restart therefore ends no session
 * when the daemon is kept, but the person still confirms while any is running.
 */
import { createHash, createPublicKey, verify } from "node:crypto";

export type ReleaseManifest = {
  version: string;
  /** HTTPS URL of the app archive. */
  url: string;
  sha256: string;
  size: number;
  publishedAt?: string;
  notes?: string;
};

export type UpdaterState =
  | { state: "disabled"; reason: string }
  | { state: "idle" | "checking" | "up-to-date" }
  | { state: "downloading"; version: string; received: number; size: number }
  | { state: "ready"; version: string; notes?: string }
  | { state: "installing"; version: string }
  | { state: "error"; error: string };

export type RestartResult =
  | { ok: true }
  | { ok: false; needsConfirmation: true; activeSessions: number; sessionsSurvive: boolean }
  | { ok: false; needsConfirmation?: false; error: string };

/** Where the archive goes. Nothing is visible under its final name until `commit`. */
export interface StagingFile {
  write(chunk: Uint8Array): Promise<void>;
  /** Makes the checked file available and returns its path. */
  commit(): Promise<string>;
  discard(): Promise<void>;
}

export interface UpdaterOptions {
  currentVersion: string;
  manifestUrl: string;
  /** The release key: an Ed25519 public key in PEM. Absent turns updates off. */
  publicKey?: string | undefined;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  stage(manifest: ReleaseManifest): Promise<StagingFile>;
  /** Sessions still running in the daemon. */
  activeSessions(): number;
  /** Whether the daemon keeps them running while the app restarts. */
  daemonPersists(): boolean;
  /** Replaces the app with the staged archive and relaunches it. */
  install(path: string, manifest: ReleaseManifest): Promise<void>;
  onState?: (state: UpdaterState) => void;
}

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;
const VERSION =
  /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** Semantic version order, prereleases included. Undefined when either isn't a version. */
export function compareVersions(a: string, b: string): number | undefined {
  const [x, y] = [VERSION.exec(a), VERSION.exec(b)];
  if (!x || !y) return undefined;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return Math.sign(d);
  }
  if (x[4] === undefined || y[4] === undefined)
    return Number(x[4] === undefined) - Number(y[4] === undefined);
  const [p, q] = [x[4].split("."), y[4].split(".")];
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    const [l, r] = [p[i], q[i]];
    if (l === undefined || r === undefined) return l === undefined ? -1 : 1;
    if (l === r) continue;
    const [ln, rn] = [/^\d+$/.test(l), /^\d+$/.test(r)];
    if (ln && rn) return Math.sign(Number(l) - Number(r));
    if (ln !== rn) return ln ? -1 : 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

const isHttps = (url: string) => {
  if (!URL.canParse(url)) return false;
  const { protocol, username, password } = new URL(url);
  return protocol === "https:" && !username && !password;
};

/**
 * Checks `{ manifest: "<JSON text>", signature: "<base64>" }`. The manifest is a string so that
 * the bytes that were signed are the bytes that are checked.
 */
export function parseSignedManifest(
  text: string,
  publicKey: string,
): { ok: true; manifest: ReleaseManifest } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  let raw: Record<string, unknown>;
  try {
    const envelope = JSON.parse(text) as { manifest?: unknown; signature?: unknown } | null;
    if (typeof envelope?.manifest !== "string" || typeof envelope.signature !== "string")
      return fail("the release manifest is not signed");
    const key = createPublicKey(publicKey);
    if (key.asymmetricKeyType !== "ed25519") return fail("the release key is not an Ed25519 key");
    const signature = Buffer.from(envelope.signature, "base64");
    if (!verify(null, Buffer.from(envelope.manifest, "utf8"), key, signature))
      return fail("the release manifest's signature is wrong");
    raw = JSON.parse(envelope.manifest) as Record<string, unknown>;
  } catch {
    return fail("the release manifest could not be read");
  }
  const { version, url, sha256, size, notes, publishedAt } = raw ?? {};
  if (typeof version !== "string" || !VERSION.test(version)) return fail("invalid release version");
  if (typeof url !== "string" || !isHttps(url)) return fail("the release URL is not HTTPS");
  if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256))
    return fail("invalid release checksum");
  if (!Number.isSafeInteger(size) || (size as number) <= 0 || (size as number) > MAX_ARCHIVE_BYTES)
    return fail("invalid release size");
  return {
    ok: true,
    manifest: {
      version,
      url,
      sha256,
      size: size as number,
      ...(typeof notes === "string" ? { notes: notes.slice(0, 8192) } : {}),
      ...(typeof publishedAt === "string" ? { publishedAt } : {}),
    },
  };
}

async function* bodyOf(res: Response, max: number): AsyncGenerator<Uint8Array> {
  if (!res.body) throw new Error("the server sent nothing");
  const reader = res.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      size += value.byteLength;
      if (size > max) throw new Error("the download is larger than announced");
      yield value;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

export function createUpdater(options: UpdaterOptions) {
  const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const { publicKey } = options;
  let state: UpdaterState = { state: "idle" };
  if (!publicKey) state = { state: "disabled", reason: "This build has no release key" };
  else if (!isHttps(options.manifestUrl))
    state = { state: "disabled", reason: "The release manifest URL is not HTTPS" };
  let staged: { path: string; manifest: ReleaseManifest } | undefined;
  let running: Promise<UpdaterState> | undefined;

  const to = (next: UpdaterState): UpdaterState => {
    state = next;
    options.onState?.(next);
    return next;
  };
  const ready = ({ manifest }: { manifest: ReleaseManifest }) =>
    to({
      state: "ready",
      version: manifest.version,
      ...(manifest.notes ? { notes: manifest.notes } : {}),
    });

  async function get(url: string, accept: string, timeoutMs: number) {
    const res = await doFetch(url, {
      headers: { accept },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    // A redirect may lead anywhere; only the last hop is known here.
    if (res.url && !isHttps(res.url)) {
      await res.body?.cancel();
      throw new Error("the server redirected to an insecure URL");
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`the server answered HTTP ${res.status}`);
    }
    return res;
  }

  async function run(key: string): Promise<UpdaterState> {
    to({ state: "checking" });
    const chunks: Uint8Array[] = [];
    const answer = await get(options.manifestUrl, "application/json", 20_000);
    for await (const chunk of bodyOf(answer, MAX_MANIFEST_BYTES)) chunks.push(chunk);
    const parsed = parseSignedManifest(Buffer.concat(chunks).toString("utf8"), key);
    if (!parsed.ok) throw new Error(parsed.error);
    const { manifest } = parsed;
    if (staged && (compareVersions(manifest.version, staged.manifest.version) ?? 0) <= 0)
      return ready(staged);
    // An old manifest replayed by the host must not downgrade the app.
    if ((compareVersions(manifest.version, options.currentVersion) ?? 0) <= 0)
      return to({ state: "up-to-date" });

    const progress = (received: number) =>
      to({ state: "downloading", version: manifest.version, received, size: manifest.size });
    progress(0);
    const file = await options.stage(manifest);
    try {
      const hash = createHash("sha256");
      let received = 0;
      let reported = 0;
      const archive = await get(manifest.url, "application/octet-stream", 60 * 60_000);
      for await (const chunk of bodyOf(archive, manifest.size)) {
        hash.update(chunk);
        await file.write(chunk);
        received += chunk.byteLength;
        if (received - reported >= manifest.size / 100) {
          reported = received;
          progress(received);
        }
      }
      if (received !== manifest.size) throw new Error("the download is incomplete");
      if (hash.digest("hex") !== manifest.sha256)
        throw new Error("the download's checksum is wrong");
      staged = { path: await file.commit(), manifest };
    } catch (error) {
      await file.discard().catch(() => {});
      throw error;
    }
    return ready(staged);
  }

  return {
    get state(): UpdaterState {
      return state;
    },
    /** Looks for an update and downloads it. Calls during a check share its result. */
    check(): Promise<UpdaterState> {
      if (!publicKey || state.state === "disabled" || state.state === "installing")
        return Promise.resolve(state);
      running ??= run(publicKey)
        .catch((error: unknown) =>
          // A failed check doesn't take back an update that is already downloaded.
          staged
            ? ready(staged)
            : to({
                state: "error",
                error: error instanceof Error ? error.message : "update failed",
              }),
        )
        .finally(() => {
          running = undefined;
        });
      return running;
    },
    /**
     * Restarts into the downloaded update. While sessions run, the first call only says so; the
     * shell asks the person and calls again with `confirmed`.
     */
    async restart({ confirmed = false } = {}): Promise<RestartResult> {
      if (state.state !== "ready" || !staged) return { ok: false, error: "no update is ready" };
      const activeSessions = options.activeSessions();
      if (activeSessions > 0 && !confirmed)
        return {
          ok: false,
          needsConfirmation: true,
          activeSessions,
          sessionsSurvive: options.daemonPersists(),
        };
      const { path, manifest } = staged;
      to({ state: "installing", version: manifest.version });
      try {
        await options.install(path, manifest);
        return { ok: true };
      } catch {
        // The archive is still good, so the person can try again.
        ready({ manifest });
        return { ok: false, error: "the update could not be installed" };
      }
    },
  };
}

export type Updater = ReturnType<typeof createUpdater>;
