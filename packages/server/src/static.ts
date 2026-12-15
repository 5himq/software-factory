/**
 * Serves a built web app directory: content types, long caching for hashed assets, and an SPA
 * fallback to index.html. The file system is reached only through `node:fs/promises` and
 * `node:path`, which Bun and Node both provide.
 */
import { realpathSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, normalize, relative, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
};

/** Vite names hashed assets `name-<hash>.ext` under assets/. */
const HASHED = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;

export function contentType(path: string) {
  return TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

export interface StaticResult {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array | null;
}

/** True when `path` is `root` or below it. Both must be absolute and already resolved. */
function contains(root: string, path: string) {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Reads the regular file at `path`, but only if the file actually opened is inside the physical
 * `root` (symbolic links resolved). The file is opened first, then its real path is checked and
 * matched by device and inode against the open handle, so a link swapped in between the check
 * and the read is refused rather than followed.
 */
export async function readInside(
  root: string,
  path: string,
  /** Test seam: runs between opening the file and checking where it is. */
  afterOpen?: () => Promise<void>,
): Promise<Uint8Array | undefined> {
  try {
    const realRoot = await realpath(root);
    if (!(await stat(path)).isFile()) return undefined;
    const handle = await open(path, "r");
    try {
      await afterOpen?.();
      const opened = await handle.stat();
      if (!opened.isFile()) return undefined;
      const real = await realpath(path);
      if (!contains(realRoot, real)) return undefined;
      const named = await stat(real);
      if (named.dev !== opened.dev || named.ino !== opened.ino) return undefined;
      return new Uint8Array(await handle.readFile());
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/** The real path of `path`, or of its deepest existing ancestor joined with the rest. */
function physical(path: string): string | undefined {
  let current = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(current), ...rest);
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") return undefined;
      const parent = dirname(current);
      if (parent === current) return undefined;
      rest.unshift(current.slice(parent.length).replace(/^[/\\]+/, ""));
      current = parent;
    }
  }
}

/**
 * Resolves `pathname` inside `root`. Undefined for anything that escapes the root or is not a
 * plain path (encoded separators, NUL bytes, dot segments), and for a path whose physical
 * location (symbolic links resolved, as far as the path exists) is outside the physical root.
 * `serveStatic` checks the file it opens again, since the tree can change after this returns.
 */
export function resolveInside(root: string, pathname: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return undefined;
  const segments = decoded.split("/");
  if (segments.some((s) => s === ".." || s === ".")) return undefined;
  const full = normalize(join(root, decoded));
  const base = normalize(root.endsWith(sep) ? root : root + sep);
  if (full !== normalize(root) && !full.startsWith(base)) return undefined;
  const realRoot = physical(normalize(root));
  const realFull = physical(full);
  if (realRoot === undefined || realFull === undefined) return undefined;
  return contains(realRoot, realFull) ? full : undefined;
}

/**
 * Serves `pathname` from `root`. Unknown paths without an extension (client routes) get
 * index.html; unknown files with an extension get a 404.
 */
export async function serveStatic(root: string, pathname: string): Promise<StaticResult> {
  const notFound: StaticResult = {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" },
    body: new TextEncoder().encode("Not found\n"),
  };
  const path = resolveInside(root, pathname === "/" ? "/index.html" : pathname);
  if (path === undefined) return notFound;
  const body = await readInside(root, path);
  if (body) {
    return {
      status: 200,
      headers: {
        "content-type": contentType(path),
        "content-length": String(body.byteLength),
        "cache-control": HASHED.test(pathname) ? "public, max-age=31536000, immutable" : "no-cache",
      },
      body,
    };
  }
  const last = pathname.split("/").at(-1) ?? "";
  if (last.includes(".") || pathname.startsWith("/assets/")) return notFound;
  const index = await readInside(root, join(root, "index.html"));
  if (!index) return notFound;
  return {
    status: 200,
    headers: {
      "content-type": TYPES[".html"] as string,
      "content-length": String(index.byteLength),
      "cache-control": "no-cache",
    },
    body: index,
  };
}

/** The page shown when no built web app is available. */
export function notBuiltPage(webDir: string | undefined) {
  const where = webDir ? `<code>${escapeHtml(webDir)}</code> has no index.html.` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Factory: web app not built</title></head>
<body>
<h1>The web app is not built</h1>
<p>The API is running at <code>/api/v0</code>. ${where}</p>
<p>Build the web app from the repository root with <code>bun run web:build</code>, then restart
<code>factory up</code> (or pass <code>--web-dir</code>).</p>
</body></html>
`;
}

/** What a replica shows a browser without its owner's session (ADR-0013 problem 9). It holds no
 * factory data, and needs no script, so it reaches the browser whatever the app would do. */
export function signInPage() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Factory: sign in</title></head>
<body>
<h1>Sign in to this factory</h1>
<p>This is a read replica, and it answers only its owner. On this machine, run
<code>factory login</code>: it opens this page signed in.</p>
</body></html>
`;
}

function escapeHtml(text: string) {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
}
