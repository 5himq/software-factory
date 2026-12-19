/**
 * Session Vault: full-text search over past sessions, runs and team context, on this machine only.
 *
 * An inverted index in memory, ranked with BM25. The documents are stored in one private file and
 * the index is rebuilt from them at start, so the two can't disagree and the file can be deleted
 * at any time. Credentials are redacted before anything is indexed or written.
 */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import type { SessionVaultHit, SessionVaultQuery } from "@agentrail/contracts";
import { ensurePrivateDir, readPrivateJson, writePrivateFile } from "./private-files.ts";
import { redactCredentials } from "./redact.ts";
import { stripTerminal } from "./text.ts";

const SAVE_DELAY_MS = 2_000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 10_000;
const MAX_DEPTH = 8;
const SNIPPET_CHARS = 200;
const TITLE_WEIGHT = 3;
const K1 = 1.2;
const B = 0.75;

export type VaultDocument = Omit<SessionVaultHit, "snippet"> & { text: string };

export type SessionVaultOptions = {
  stateDir: string;
  /** Removes credentials the caller knows by value, on top of the well-known shapes. */
  redact?: (text: string) => string;
  /** Characters kept of one document: its start and, mostly, its end. Default 100,000. */
  maxDocumentChars?: number;
  /** Characters kept in all. The least recently updated documents go first. Default 32 million. */
  maxTotalChars?: number;
  /** Put around matched words in a snippet. Default `**` on both sides. */
  highlight?: readonly [string, string];
};

export interface SessionVault {
  /** Adds the document, replacing one with the same id. */
  indexDocument(doc: VaultDocument): void;
  removeDocument(id: string): boolean;
  /**
   * Indexes the `.jsonl`, `.log`, `.txt` and `.md` files under `dir`, read-only. Unchanged files
   * are skipped, and files that are gone are dropped from the index.
   */
  scanDirectory(
    dir: string,
    defaults?: Partial<Pick<VaultDocument, "source" | "harness" | "repo">>,
  ): { indexed: number; unchanged: number; removed: number };
  /** Documents that contain every word of `q`, best first. An unusable cursor finds nothing. */
  search(query: SessionVaultQuery): { hits: SessionVaultHit[]; next?: string };
  readonly size: number;
  /** Deletes everything, on disk too. */
  clear(): void;
  flush(): void;
}

type Stored = VaultDocument & { file?: { path: string; mtimeMs: number; size: number } };
type Entry = { doc: Stored; terms: Map<string, number>; length: number };

const WORD = /[\p{L}\p{N}]+/gu;

function words(text: string): string[] {
  return (text.match(WORD) ?? []).map((word) => word.toLowerCase().slice(0, 64));
}

function isStored(value: unknown): value is Stored {
  if (!value || typeof value !== "object") return false;
  const doc = value as Record<string, unknown>;
  return (
    ["id", "title", "text", "updatedAt"].every((key) => typeof doc[key] === "string") &&
    ["run", "pty", "context"].includes(doc.source as string)
  );
}

const TEXT_KEYS: ReadonlySet<string> = new Set([
  "text",
  "content",
  "message",
  "messages",
  "prompt",
  "title",
  "summary",
  "input",
  "output",
  "result",
  "command",
  "payload",
  "item",
  "data",
  "parts",
]);

/** The human-readable strings in one transcript record, whichever tool wrote it. */
function collectText(value: unknown, out: string[], depth = 0): void {
  if (typeof value === "string") {
    if (value.trim()) out.push(value);
  } else if (value && typeof value === "object" && depth < 12) {
    for (const [key, item] of Object.entries(value)) {
      if (Array.isArray(value) || TEXT_KEYS.has(key)) collectText(item, out, depth + 1);
    }
  }
}

function readTranscript(text: string): { text: string; repo?: string } {
  const out: string[] = [];
  let repo: string | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const record: unknown = JSON.parse(line);
      collectText(record, out);
      const cwd = (record as { cwd?: unknown } | null)?.cwd;
      if (typeof cwd === "string") repo ??= cwd;
    } catch {
      // A torn last line, or not JSON.
    }
  }
  return { text: out.join("\n"), ...(repo === undefined ? {} : { repo }) };
}

function queryKey(query: SessionVaultQuery): string {
  const key = JSON.stringify([words(query.q), query.harness ?? "", query.repo ?? ""]);
  return createHash("sha256").update(key).digest("base64url").slice(0, 12);
}

/** The offset in a cursor made for this query, 0 without one, undefined for any other text. */
export function vaultCursorOffset(query: SessionVaultQuery): number | undefined {
  if (query.cursor === undefined) return 0;
  const match = /^([\w-]{12})\.(\d{1,9})$/.exec(query.cursor);
  return match && match[1] === queryKey(query) ? Number(match[2]) : undefined;
}

export function createSessionVault(options: SessionVaultOptions): SessionVault {
  const maxDocumentChars = options.maxDocumentChars ?? 100_000;
  const maxTotalChars = options.maxTotalChars ?? 32_000_000;
  const [open, close] = options.highlight ?? ["**", "**"];
  const path = join(options.stateDir, "vault-index.json");
  ensurePrivateDir(options.stateDir);

  const entries = new Map<string, Entry>();
  const postings = new Map<string, Set<string>>();
  let totalWords = 0;
  let totalChars = 0;

  const clean = (text: string) => {
    const plain = redactCredentials(stripTerminal(text));
    return options.redact ? options.redact(plain) : plain;
  };

  function shorten(text: string): string {
    if (text.length <= maxDocumentChars) return text;
    const head = Math.floor(maxDocumentChars / 4);
    return `${text.slice(0, head)}\n…\n${text.slice(text.length - (maxDocumentChars - head))}`;
  }

  function remove(id: string): boolean {
    const entry = entries.get(id);
    if (!entry) return false;
    entries.delete(id);
    totalWords -= entry.length;
    totalChars -= entry.doc.text.length;
    for (const term of entry.terms.keys()) {
      const ids = postings.get(term);
      ids?.delete(id);
      if (ids?.size === 0) postings.delete(term);
    }
    return true;
  }

  function add(doc: Stored) {
    remove(doc.id);
    const terms = new Map<string, number>();
    const body = words(doc.text);
    for (const term of body) terms.set(term, (terms.get(term) ?? 0) + 1);
    for (const term of words(doc.title)) terms.set(term, (terms.get(term) ?? 0) + TITLE_WEIGHT);
    for (const term of terms.keys()) {
      const ids = postings.get(term);
      if (ids) ids.add(doc.id);
      else postings.set(term, new Set([doc.id]));
    }
    entries.set(doc.id, { doc, terms, length: body.length });
    totalWords += body.length;
    totalChars += doc.text.length;
  }

  function evict() {
    if (totalChars <= maxTotalChars) return;
    const oldest = [...entries.values()].sort((a, b) =>
      a.doc.updatedAt.localeCompare(b.doc.updatedAt),
    );
    for (const { doc } of oldest) {
      if (totalChars <= maxTotalChars) return;
      remove(doc.id);
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    const docs = [...entries.values()].map((entry) => entry.doc);
    writePrivateFile(path, JSON.stringify({ v: 1, docs }));
  }
  function saveSoon() {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      try {
        flush();
      } catch {
        // A full disk. The next change tries again.
      }
    }, SAVE_DELAY_MS);
    timer.unref();
  }

  function store(input: Stored, textCleaned = false) {
    add({
      ...input,
      title: clean(input.title).trim(),
      text: shorten(textCleaned ? input.text : clean(input.text)),
    });
    evict();
    saveSoon();
  }

  const saved = readPrivateJson(path) as { docs?: unknown } | null | undefined;
  for (const doc of Array.isArray(saved?.docs) ? saved.docs : []) if (isStored(doc)) add(doc);

  function score(entry: Entry, terms: readonly string[]): number {
    const average = totalWords / entries.size || 1;
    let total = 0;
    for (const term of terms) {
      const count = entry.terms.get(term) ?? 0;
      const having = postings.get(term)?.size ?? 0;
      const rarity = Math.log(1 + (entries.size - having + 0.5) / (having + 0.5));
      const size = 1 - B + B * (entry.length / average);
      total += (rarity * count * (K1 + 1)) / (count + K1 * size);
    }
    return total;
  }

  /** The stretch of text with the most different query words, with them marked. */
  function snippet(text: string, terms: ReadonlySet<string>): string {
    const found: { at: number; end: number; term: string }[] = [];
    for (const match of text.matchAll(WORD)) {
      const term = match[0].toLowerCase().slice(0, 64);
      if (terms.has(term))
        found.push({ at: match.index, end: match.index + match[0].length, term });
    }
    const inside = new Map<string, number>();
    let best = { from: 0, to: 0, distinct: 0 };
    for (let from = 0, to = 0; from < found.length; from++) {
      const start = found[from]?.at ?? 0;
      for (let next = found[to]; next && next.end <= start + SNIPPET_CHARS; next = found[++to]) {
        inside.set(next.term, (inside.get(next.term) ?? 0) + 1);
      }
      if (inside.size > best.distinct) best = { from, to, distinct: inside.size };
      const term = found[from]?.term ?? "";
      const left = (inside.get(term) ?? 0) - 1;
      if (left > 0) inside.set(term, left);
      else inside.delete(term);
      to = Math.max(to, from + 1);
    }
    const marks = found.slice(best.from, best.to);
    const first = marks[0]?.at ?? 0;
    const last = marks.at(-1)?.end ?? 0;
    const spare = Math.max(0, SNIPPET_CHARS - (last - first));
    let start = Math.max(0, first - Math.floor(spare / 3));
    let end = Math.min(text.length, Math.max(last, start + SNIPPET_CHARS));
    // Don't start or end inside a word.
    if (start > 0) start += /^[\p{L}\p{N}]*/u.exec(text.slice(start, first))?.[0].length ?? 0;
    if (end < text.length) end -= /[\p{L}\p{N}]*$/u.exec(text.slice(last, end))?.[0].length ?? 0;
    let out = "";
    let at = start;
    for (const mark of marks) {
      out += `${text.slice(at, mark.at)}${open}${text.slice(mark.at, mark.end)}${close}`;
      at = mark.end;
    }
    out = `${out}${text.slice(at, end)}`.replace(/\s+/g, " ").trim();
    return `${start > 0 ? "…" : ""}${out}${end < text.length ? "…" : ""}`;
  }

  return {
    indexDocument(doc) {
      store({
        id: doc.id,
        source: doc.source,
        title: doc.title,
        text: doc.text,
        updatedAt: doc.updatedAt,
        ...(doc.harness === undefined ? {} : { harness: doc.harness }),
        ...(doc.repo === undefined ? {} : { repo: doc.repo }),
        ...(doc.runId === undefined ? {} : { runId: doc.runId }),
        ...(doc.sessionId === undefined ? {} : { sessionId: doc.sessionId }),
      });
    },

    removeDocument(id) {
      const removed = remove(id);
      if (removed) saveSoon();
      return removed;
    },

    scanDirectory(dir, defaults = {}) {
      const root = resolve(dir);
      const result = { indexed: 0, unchanged: 0, removed: 0 };
      const seen = new Set<string>();
      const queue = [{ dir: root, depth: 0 }];
      for (const next of queue) {
        for (const item of readdirSync(next.dir, { withFileTypes: true })) {
          const file = join(next.dir, item.name);
          // Links are neither: they could lead anywhere.
          if (item.isDirectory() && next.depth < MAX_DEPTH) {
            queue.push({ dir: file, depth: next.depth + 1 });
          }
          const type = extname(item.name).toLowerCase();
          if (!item.isFile() || ![".jsonl", ".log", ".txt", ".md"].includes(type)) continue;
          if (seen.size >= MAX_FILES) continue;
          const { mtimeMs, size } = lstatSync(file);
          if (size > MAX_FILE_BYTES) continue;
          seen.add(file);
          const id = `file_${createHash("sha256").update(file).digest("hex").slice(0, 32)}`;
          const known = entries.get(id)?.doc.file;
          if (known?.mtimeMs === mtimeMs && known.size === size) {
            result.unchanged++;
            continue;
          }
          const raw = readFileSync(file, "utf8");
          const read: { text: string; repo?: string } =
            type === ".jsonl" ? readTranscript(raw) : { text: raw };
          const cleanedText = clean(read.text);
          const firstLine = cleanedText.trimStart().split("\n", 1)[0] ?? "";
          const repo = defaults.repo ?? read.repo;
          store(
            {
              id,
              source: defaults.source ?? "run",
              title: firstLine.trim().slice(0, 120) || basename(file),
              text: cleanedText,
              updatedAt: new Date(mtimeMs).toISOString(),
              ...(defaults.harness === undefined ? {} : { harness: defaults.harness }),
              ...(repo === undefined ? {} : { repo }),
              file: { path: file, mtimeMs, size },
            },
            true,
          );
          result.indexed++;
        }
      }
      for (const { doc } of [...entries.values()]) {
        if (!doc.file?.path.startsWith(root + sep) || seen.has(doc.file.path)) continue;
        remove(doc.id);
        result.removed++;
      }
      if (result.removed > 0) saveSoon();
      return result;
    },

    search(query) {
      const terms = [...new Set(words(query.q))];
      const offset = vaultCursorOffset(query);
      if (terms.length === 0 || offset === undefined) return { hits: [] };
      const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 20) || 20));
      // Start from the rarest word: every match contains it.
      const sets = terms.map((term) => postings.get(term) ?? new Set<string>());
      const rarest = sets.reduce((a, b) => (b.size < a.size ? b : a));
      const ranked: { entry: Entry; score: number }[] = [];
      for (const id of rarest) {
        const entry = entries.get(id);
        if (!entry || !sets.every((ids) => ids.has(id))) continue;
        if (query.harness !== undefined && entry.doc.harness !== query.harness) continue;
        if (query.repo !== undefined && entry.doc.repo !== query.repo) continue;
        ranked.push({ entry, score: score(entry, terms) });
      }
      ranked.sort(
        (a, b) =>
          b.score - a.score ||
          b.entry.doc.updatedAt.localeCompare(a.entry.doc.updatedAt) ||
          a.entry.doc.id.localeCompare(b.entry.doc.id),
      );
      const wanted = new Set(terms);
      const hits = ranked.slice(offset, offset + limit).map(({ entry }): SessionVaultHit => {
        const { text, file: _file, ...rest } = entry.doc;
        return { ...rest, snippet: snippet(text, wanted) };
      });
      const end = offset + limit;
      return { hits, ...(end < ranked.length ? { next: `${queryKey(query)}.${end}` } : {}) };
    },

    get size() {
      return entries.size;
    },

    clear() {
      entries.clear();
      postings.clear();
      totalWords = 0;
      totalChars = 0;
      saveSoon();
      flush();
    },

    flush,
  };
}
