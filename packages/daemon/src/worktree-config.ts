/**
 * `.factory/worktree.yaml`: what a new worktree needs, and the commands to run in it.
 *
 * The file is a small closed shape, so this reads JSON or the block-style YAML people write for
 * it, and refuses the rest of YAML (anchors, tags, block scalars, nesting) with a line number
 * instead of guessing. That keeps the daemon free of a YAML dependency.
 */
import { createHash } from "node:crypto";
import { isRepositoryRelativePath, type WorktreeHookConfig } from "@agentrail/contracts";
import type { DaemonResult } from "./pty-manager.ts";

export const WORKTREE_CONFIG_PATH = ".factory/worktree.yaml";

const MAX_ITEMS = 64;
const MAX_COMMAND_CHARS = 4096;
const STRATEGIES: ReadonlySet<unknown> = new Set(["cow", "symlink", "copy"]);

class ConfigError extends Error {}

/** Removes a trailing comment. `#` starts one after a space, unless it's inside a quoted value. */
function stripComment(line: string): string {
  const start = /^\s*(?:-\s+)?(?:[A-Za-z]+:\s+)?/.exec(line)?.[0].length ?? 0;
  const inline = line[start] === "[";
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const char = line[i] as string;
    if (quote) {
      if (char === "\\" && quote === '"') i++;
      else if (char === quote) quote = "";
    } else if (
      (char === '"' || char === "'") &&
      (i === start || (inline && /[[,]\s*$/.test(line.slice(start, i))))
    ) {
      quote = char;
    } else if (char === "#" && (i === 0 || /\s/.test(line[i - 1] as string))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function scalar(raw: string, line: number): string {
  const text = raw.trim();
  if (text.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value === "string") return value;
    } catch {}
    throw new ConfigError(`line ${line}: invalid double-quoted text`);
  }
  if (text.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(text)) {
      throw new ConfigError(`line ${line}: invalid single-quoted text`);
    }
    return text.slice(1, -1).replaceAll("''", "'");
  }
  if (/^[&*!|>%@`{[\]},]|:(?:\s|$)/.test(text)) {
    throw new ConfigError(`line ${line}: unsupported YAML; quote the text if it is literal`);
  }
  return text;
}

/** `[a, "b, c"]` on one line. */
function inlineList(raw: string, line: number): string[] {
  const body = raw.trim().slice(1, -1).trim();
  const item = /\s*("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s,"'][^,]*)\s*(?:,|$)/y;
  const items: string[] = [];
  while (item.lastIndex < body.length) {
    const match = item.exec(body);
    if (!match) throw new ConfigError(`line ${line}: invalid list`);
    items.push(scalar(match[1] as string, line));
  }
  return items;
}

const KEY = /^([A-Za-z]+):(?:\s+(.*))?$/;

function parseYaml(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let list: unknown[] | undefined;
  let listKey = "";
  let item: { indent: number; fields: Record<string, string> } | undefined;

  text.split(/\r?\n/).forEach((source, index) => {
    const number = index + 1;
    const line = stripComment(source);
    if (!line.trim() || line === "---") return;
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    if (line.slice(0, indent).includes("\t")) {
      throw new ConfigError(`line ${number}: indent with spaces`);
    }

    if (body === "-" || body.startsWith("- ")) {
      if (!list) throw new ConfigError(`line ${number}: a list item needs a key above it`);
      const value = body.slice(1).trim();
      const pair = listKey === "sharedCaches" ? KEY.exec(value) : null;
      if (pair) {
        item = { indent, fields: { [pair[1] as string]: scalar(pair[2] ?? "", number) } };
        list.push(item.fields);
      } else {
        item = undefined;
        list.push(scalar(value, number));
      }
      return;
    }

    const pair = KEY.exec(body);
    if (!pair) throw new ConfigError(`line ${number}: expected "key: value" or "- item"`);
    const [, key = "", value = ""] = pair;
    if (indent > 0) {
      if (!item || indent <= item.indent)
        throw new ConfigError(`line ${number}: unexpected indent`);
      if (Object.hasOwn(item.fields, key)) throw new ConfigError(`line ${number}: repeated ${key}`);
      item.fields[key] = scalar(value, number);
      return;
    }
    if (Object.hasOwn(out, key)) throw new ConfigError(`line ${number}: repeated ${key}`);
    item = undefined;
    list = undefined;
    if (value === "") {
      list = [];
      listKey = key;
      out[key] = list;
    } else if (value.startsWith("[") && value.endsWith("]")) {
      out[key] = inlineList(value, number);
    } else {
      throw new ConfigError(`line ${number}: ${key} must be a list`);
    }
  });
  return out;
}

function strings(value: unknown, key: string, check: (item: string) => string | undefined) {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) {
    throw new ConfigError(`${key} must be a list of at most ${MAX_ITEMS} items`);
  }
  return value.map((item) => {
    if (typeof item !== "string" || !item.trim()) throw new ConfigError(`${key} has an empty item`);
    const problem = check(item);
    if (problem) throw new ConfigError(`${key}: ${problem}`);
    return item;
  });
}

/** Inside the repository, and never in `.git`, where a copied file could become a Git hook. */
function unsafePath(path: string): string | undefined {
  const unsafe = !isRepositoryRelativePath(path) || /^\.git$/i.test(path.split("/")[0] ?? "");
  return unsafe ? `unsafe path ${JSON.stringify(path)}` : undefined;
}

const command = (text: string) =>
  text.length > MAX_COMMAND_CHARS || text.includes("\0") ? "a command is not valid" : undefined;

function parseConfig(text: string): WorktreeHookConfig {
  let raw: unknown;
  if (text.trimStart().startsWith("{")) {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ConfigError("invalid JSON");
    }
  } else {
    raw = parseYaml(text);
  }
  const out: WorktreeHookConfig = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === "postCreate" || key === "preRemove") out[key] = strings(value, key, command);
    else if (key === "envCopy") out.envCopy = strings(value, key, unsafePath);
    else if (key === "sharedCaches") {
      if (!Array.isArray(value) || value.length > MAX_ITEMS) {
        throw new ConfigError(`${key} must be a list of at most ${MAX_ITEMS} items`);
      }
      out.sharedCaches = value.map((item) => {
        const cache = typeof item === "string" ? { path: item } : item;
        if (
          !cache ||
          typeof cache.path !== "string" ||
          Object.keys(cache).some((field) => field !== "path" && field !== "strategy") ||
          (cache.strategy !== undefined && !STRATEGIES.has(cache.strategy))
        ) {
          throw new ConfigError("sharedCaches items need a path and an optional strategy");
        }
        const problem = unsafePath(cache.path);
        if (problem) throw new ConfigError(`${key}: ${problem}`);
        return cache;
      });
    } else {
      throw new ConfigError(`unknown key ${JSON.stringify(key)}`);
    }
  }
  return out;
}

export function parseWorktreeConfig(text: string): DaemonResult<WorktreeHookConfig> {
  try {
    return { ok: true, value: parseConfig(text) };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { ok: false, error: `${WORKTREE_CONFIG_PATH}: ${error.message}` };
  }
}

/** Identifies the exact commands a person agreed to. Absent when there are none. */
export function hooksDigest(config: WorktreeHookConfig): string | undefined {
  const { postCreate = [], preRemove = [] } = config;
  if (postCreate.length + preRemove.length === 0) return undefined;
  const hash = createHash("sha256").update(JSON.stringify({ postCreate, preRemove }));
  return `sha256:${hash.digest("hex")}`;
}
