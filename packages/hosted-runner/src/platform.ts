import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { extname, resolve, win32 } from "node:path";
import { type IsolationMode, isolationModes, type RunnerCapabilities } from "./types.ts";

const DEFAULT_WINDOWS_PATHEXT = [".exe", ".com", ".cmd", ".bat"];
const BATCH_EXTENSIONS = new Set([".cmd", ".bat"]);

export interface PlatformLookupOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
}

export interface SpawnSpec {
  command: string;
  args: string[];
  viaShell: boolean;
}

export function isWindows(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32";
}

function pathEntries(env: NodeJS.ProcessEnv, windows: boolean): string[] {
  const raw = env.PATH ?? env.Path ?? env.path ?? "";
  return raw
    .split(windows ? ";" : ":")
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
}

function windowsExtensions(env: NodeJS.ProcessEnv): string[] {
  const raw = env.PATHEXT ?? env.PathExt;
  if (!raw) return DEFAULT_WINDOWS_PATHEXT;
  const parsed = raw
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext.startsWith("."));
  // Prefer direct binaries (.exe/.com) ahead of batch shims (.cmd/.bat) when both exist.
  const ordered: string[] = [];
  for (const preferred of [".exe", ".com"]) {
    if (parsed.includes(preferred)) ordered.push(preferred);
  }
  for (const ext of parsed) {
    if (!ordered.includes(ext)) ordered.push(ext);
  }
  return ordered.length > 0 ? ordered : DEFAULT_WINDOWS_PATHEXT;
}

/**
 * Resolves a command name to its executable path on Windows (handling npm `.cmd` shims and
 * `PATHEXT`), while leaving POSIX command resolution to the OS `PATH`.
 */
export function resolveExecutable(name: string, options: PlatformLookupOptions = {}): string {
  const platform = options.platform ?? process.platform;
  if (!isWindows(platform)) return name;
  const exists = options.exists ?? existsSync;
  const env = options.env ?? process.env;
  const hasSeparator = name.includes("\\") || name.includes("/");
  const hasExt = extname(name) !== "";
  const extensions = hasExt ? [""] : windowsExtensions(env);

  if (hasSeparator) {
    for (const ext of extensions) {
      const candidate = `${name}${ext}`;
      if (exists(candidate)) return candidate;
    }
    return name;
  }

  for (const dir of pathEntries(env, true)) {
    for (const ext of extensions) {
      const candidate = win32.join(dir, `${name}${ext}`);
      if (exists(candidate)) return candidate;
    }
  }
  return name;
}

function escapeCmdToken(value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error("Unsupported control character in Windows command argument");
  }
  // Batch shims can reparse arguments. Reject expansion and command operators
  // even inside quotes. JSON settings still need embedded double quotes.
  if (!/^[\p{L}\p{M}\p{N} ._:@,=+(){}[\]"'/\\~-]*$/u.test(value)) {
    throw new Error("Unsupported Windows batch metacharacter");
  }
  const escaped = value.replace(/"/g, '""');
  return /[\s()"]/u.test(escaped) ? `"${escaped}"` : escaped;
}

/**
 * Builds an `execFile`/`spawnSync` specification that runs direct binaries without a shell
 * and safely wraps Windows `.cmd`/`.bat` shims (such as npm-installed `claude.cmd` / `codex.cmd`)
 * via `cmd.exe /d /s /c`.
 */
export function buildSpawnSpec(
  program: string,
  args: readonly string[],
  options: PlatformLookupOptions = {},
): SpawnSpec {
  const platform = options.platform ?? process.platform;
  const resolved = resolveExecutable(program, options);
  if (isWindows(platform) && BATCH_EXTENSIONS.has(extname(resolved).toLowerCase())) {
    const root = process.env.SystemRoot ?? "C:\\Windows";
    if (!/^[A-Za-z]:\\[\w .-]+$/.test(root)) throw new Error("Invalid Windows system root");
    const comspec = win32.join(root, "System32", "cmd.exe");
    const commandLine = [resolved, ...args].map(escapeCmdToken).join(" ");
    return {
      command: comspec,
      args: ["/d", "/s", "/c", `"${commandLine}"`],
      viaShell: true,
    };
  }
  return { command: resolved, args: [...args], viaShell: false };
}

/**
 * Normalizes a host directory path for Docker `-v` bind mounts across POSIX and Windows.
 */
export function toDockerHostPath(
  localPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (!isWindows(platform)) return resolve(localPath);
  const path = localPath.replace(/\\/g, "/");
  let end = path.length;
  while (end > 0 && path[end - 1] === "/") end--;
  const normalized = path.slice(0, end);
  if (/^[A-Za-z]:/.test(normalized)) {
    return normalized.length === 2 ? `${normalized}/` : normalized;
  }
  return resolve(localPath).replace(/\\/g, "/");
}

export function isIsolationMode(value: string): value is IsolationMode {
  return (isolationModes as readonly string[]).includes(value);
}

/**
 * Resolves the active isolation mode from explicit flags or environment variables.
 * `FACTORY_PREISOLATED=1` selects `preisolated` for runners already inside E2B, Vercel Sandbox,
 * Firecracker microVMs, or Kubernetes pods where nested Docker is unavailable.
 */
export function detectIsolation(
  requested?: IsolationMode | string,
  env: NodeJS.ProcessEnv = process.env,
): IsolationMode {
  if (requested !== undefined) {
    if (!isIsolationMode(requested)) {
      throw new Error(
        `Invalid isolation mode "${requested}". Expected one of: ${isolationModes.join(", ")}`,
      );
    }
    return requested;
  }
  const fromEnv = env.FACTORY_ISOLATION?.trim().toLowerCase();
  if (fromEnv) {
    if (!isIsolationMode(fromEnv)) {
      throw new Error(
        `Invalid FACTORY_ISOLATION "${fromEnv}". Expected one of: ${isolationModes.join(", ")}`,
      );
    }
    return fromEnv;
  }
  const preisolated = env.FACTORY_PREISOLATED?.trim().toLowerCase();
  if (preisolated === "1" || preisolated === "true") return "preisolated";
  return "docker";
}

export interface ProbeOptions extends PlatformLookupOptions {
  spawn?: typeof spawnSync;
}

export function probeTool(
  name: string,
  options: ProbeOptions = {},
  args: readonly string[] = name === "docker" ? ["info"] : ["--version"],
): boolean {
  let spec: SpawnSpec;
  try {
    spec = buildSpawnSpec(name, args, options);
  } catch {
    return false;
  }
  const spawn = options.spawn ?? spawnSync;
  const result = spawn(spec.command, spec.args, {
    shell: false,
    stdio: "ignore",
    timeout: 3000,
    windowsHide: true,
    ...(spec.viaShell ? { windowsVerbatimArguments: true } : {}),
  });
  return result.status === 0;
}

export function detectCapabilities(options: ProbeOptions = {}): RunnerCapabilities {
  const platform = options.platform ?? process.platform;
  const has = (tool: string) => probeTool(tool, { ...options, platform });
  return {
    docker: has("docker"),
    claude: has("claude"),
    codex: has("codex"),
    os: platform,
  };
}
