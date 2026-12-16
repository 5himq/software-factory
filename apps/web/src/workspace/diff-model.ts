/**
 * Diffs as data: lines, side-by-side rows, comments anchored to lines and sent in one batch, and
 * two attempts at the same task compared file by file. Pure and runtime-neutral.
 */
import {
  type DiffLineComment,
  type PlanComment,
  parseDiffLineComments,
} from "@agentrail/contracts";
import { parseUnifiedDiff } from "../model/diff-annotations.ts";
import { diffLines, diffStat } from "../model/line-diff.ts";
import type { FileChange } from "../model/types.ts";

// ---- lines ------------------------------------------------------------------------------

export type Side = DiffLineComment["side"];
export type DiffLine = {
  kind: "hunk" | "add" | "del" | "ctx";
  /** Without the leading `+`, `-` or space. */
  text: string;
  old?: number;
  new?: number;
};

/** The lines of one file's unified diff. Headers and "no newline" notes are not lines of code. */
export function diffLinesOf(diff: string): DiffLine[] {
  const raw = diff.split("\n");
  if (raw.at(-1) === "") raw.pop();
  const start = raw.findIndex((line) => line.startsWith("@@"));
  const body = raw.slice(Math.max(0, start)).filter((line) => !line.startsWith("\\ "));
  return parseUnifiedDiff(body.join("\n")).map(({ kind, text, oldLine, newLine }) => ({
    kind,
    text: kind === "hunk" ? text : text.slice(1),
    ...(oldLine ? { old: oldLine } : {}),
    ...(newLine ? { new: newLine } : {}),
  }));
}

export type SideRow = { hunk?: string; left?: DiffLine; right?: DiffLine };

/** Old on the left, new on the right; a block of removed lines sits beside what replaced it. */
export function sideBySide(lines: readonly DiffLine[]): SideRow[] {
  const rows: SideRow[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      const [left, right] = [removed[i], added[i]];
      rows.push({ ...(left ? { left } : {}), ...(right ? { right } : {}) });
    }
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.kind === "del") {
      if (added.length) flush();
      removed.push(line);
    } else if (line.kind === "add") added.push(line);
    else {
      flush();
      rows.push(line.kind === "hunk" ? { hunk: line.text } : { left: line, right: line });
    }
  }
  flush();
  return rows;
}

/** A comment on a line goes to the side the line is on: a removed line exists only in the old. */
export const anchorOf = (line: DiffLine): { side: Side; line: number } | undefined =>
  line.kind === "del"
    ? line.old === undefined
      ? undefined
      : { side: "old", line: line.old }
    : line.new === undefined
      ? undefined
      : { side: "new", line: line.new };

// ---- comments ---------------------------------------------------------------------------

export type DiffAnnotationDraft = {
  id: string;
  path: string;
  side: Side;
  line: number;
  /** The last line, when it covers several. */
  endLine?: number;
  body: string;
  /** The line's text, shown with the comment and sent along. */
  snippet?: string;
  /** The version of the change it was written on. */
  artifactHash?: string;
};

export const MAX_ANNOTATIONS = 100;
export const MAX_BODY = 4000;
const SHA256 = /^sha256:[a-f0-9]{64}$/;

/** Adds a draft or replaces the one with its id; an empty body removes it. */
export function putDraft(
  drafts: readonly DiffAnnotationDraft[],
  draft: DiffAnnotationDraft,
): DiffAnnotationDraft[] {
  const body = draft.body.trim();
  const at = drafts.findIndex((d) => d.id === draft.id);
  if (!body) return drafts.filter((d) => d.id !== draft.id);
  const next = { ...draft, body };
  return at === -1 ? [...drafts, next] : drafts.toSpliced(at, 1, next);
}

export const draftsAt = (
  drafts: readonly DiffAnnotationDraft[],
  path: string,
  anchor: { side: Side; line: number },
): DiffAnnotationDraft[] =>
  // A comment on several lines is shown under the last one.
  drafts.filter(
    (d) => d.path === path && d.side === anchor.side && (d.endLine ?? d.line) === anchor.line,
  );

type Comments = { ok: true; comments: DiffLineComment[] } | { ok: false; error: string };

/** The batch in the contract's shape, checked the way a server checks it. */
export function toDiffLineComments(drafts: readonly DiffAnnotationDraft[]): Comments {
  const written = drafts.filter((d) => d.body.trim());
  if (written.length > MAX_ANNOTATIONS)
    return { ok: false, error: `Send at most ${MAX_ANNOTATIONS} comments at once` };
  const comments = written.map((d) => ({
    path: d.path,
    side: d.side,
    line: d.line,
    ...(d.endLine !== undefined && d.endLine > d.line ? { endLine: d.endLine } : {}),
    body: d.body.trim(),
    ...(d.artifactHash && SHA256.test(d.artifactHash) ? { artifactHash: d.artifactHash } : {}),
  }));
  const bad = comments.find((c) => !parseDiffLineComments([c]));
  if (bad)
    return {
      ok: false,
      error:
        bad.body.length > MAX_BODY
          ? `The comment on ${bad.path}:${bad.line} is longer than ${MAX_BODY} characters`
          : `The comment on ${bad.path}:${bad.line} can't be sent`,
    };
  return { ok: true, comments };
}

const place = (c: DiffLineComment) =>
  `${c.path}:${c.line}${c.endLine ? `-${c.endLine}` : ""}${c.side === "old" ? " (removed)" : ""}`;

/**
 * Converts diff comments into plan line comments for callers that send `comments` alongside or
 * instead of `diffComments`, preserving the side and line range in the text.
 */
export const toPlanComments = (comments: readonly DiffLineComment[]): PlanComment[] =>
  comments.map((c) => ({
    path: c.path,
    line: c.line,
    text: c.side === "old" || c.endLine ? `${place(c)}: ${c.body}` : c.body,
  }));

/** For `guide` and for an agent in a terminal: the whole batch as one message. */
export const toGuidance = (
  comments: readonly DiffLineComment[],
  drafts: readonly DiffAnnotationDraft[] = [],
): string =>
  [
    "Please address these comments on your diff:",
    ...comments.map((c) => {
      const snippet = drafts
        .find((d) => d.path === c.path && d.side === c.side && d.line === c.line)
        ?.snippet?.trim();
      return `\n- ${place(c)}${snippet ? ` \`${snippet.slice(0, 160)}\`` : ""}\n  ${c.body.replaceAll("\n", "\n  ")}`;
    }),
  ].join("\n");

// ---- comparing two attempts -------------------------------------------------------------

export type FileVerdict = "same" | "different" | "left-only" | "right-only" | "unknown";
export type FileComparison = {
  path: string;
  left?: FileChange;
  right?: FileChange;
  verdict: FileVerdict;
  /** What the right attempt changes that the left doesn't, and the other way around. */
  interdiff?: DiffLine[];
};
export type AttemptComparison = {
  files: FileComparison[];
  counts: Record<FileVerdict, number>;
};

/** Comparing takes time and memory with the product of both lengths. */
const MAX_CELLS = 4_000_000;

/** The changed lines alone, so that the same edit at another line number is still the same. */
const changes = (diff: string) =>
  diffLinesOf(diff)
    .filter((l) => l.kind === "add" || l.kind === "del")
    .map((l) => `${l.kind === "add" ? "+" : "-"}${l.text}`);

function compareFile(path: string, left?: FileChange, right?: FileChange): FileComparison {
  const base = { path, ...(left ? { left } : {}), ...(right ? { right } : {}) };
  if (!left || !right) return { ...base, verdict: left ? "left-only" : "right-only" };
  if (left.diff === undefined || right.diff === undefined) {
    const counts = left.added === right.added && left.removed === right.removed;
    // The counts can show that two changes differ, never that they are the same.
    return { ...base, verdict: counts ? "unknown" : "different" };
  }
  const [a, b] = [changes(left.diff), changes(right.diff)];
  if (a.join("\n") === b.join("\n")) return { ...base, verdict: "same" };
  if (a.length * b.length > MAX_CELLS) return { ...base, verdict: "different" };
  const interdiff = diffLines(a.join("\n"), b.join("\n")).map((op): DiffLine => {
    const kind = op.kind === "same" ? "ctx" : op.kind === "add" ? "add" : "del";
    return { kind, text: op.text };
  });
  return { ...base, verdict: "different", interdiff };
}

export function compareAttempts(
  left: readonly FileChange[],
  right: readonly FileChange[],
): AttemptComparison {
  const paths = [...new Set([...left, ...right].map((f) => f.path))].sort();
  const files = paths.map((path) =>
    compareFile(
      path,
      left.find((f) => f.path === path),
      right.find((f) => f.path === path),
    ),
  );
  const counts = { same: 0, different: 0, "left-only": 0, "right-only": 0, unknown: 0 };
  for (const { verdict } of files) counts[verdict]++;
  return { files, counts };
}

/** How many lines one attempt adds to or takes from the other's change. */
export const interdiffStat = (lines: readonly DiffLine[]) =>
  diffStat(
    lines.map(({ kind, text }) => ({
      kind: kind === "add" ? "add" : kind === "del" ? "remove" : "same",
      text,
    })),
  );

// ---- files and code ---------------------------------------------------------------------

export type FileNode = { id: string; label: string; children?: FileNode[]; file?: FileChange };

/** Folders first, and a folder with a single folder inside joined with it (`src/data`). */
export function fileTree(files: readonly FileChange[]): FileNode[] {
  type Folder = { folders: Map<string, Folder>; files: FileChange[] };
  const folder = (): Folder => ({ folders: new Map(), files: [] });
  const root = folder();
  for (const file of files) {
    let at = root;
    for (const part of file.path.split("/").slice(0, -1)) {
      const next = at.folders.get(part) ?? folder();
      at.folders.set(part, next);
      at = next;
    }
    at.files.push(file);
  }
  const list = (from: Folder, prefix: string): FileNode[] => [
    ...[...from.folders]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, inner]) => {
        let [label, at] = [name, inner];
        while (at.files.length === 0 && at.folders.size === 1) {
          const [only] = at.folders;
          if (!only) break;
          label += `/${only[0]}`;
          at = only[1];
        }
        const id = `${prefix}${label}/`;
        return { id, label, children: list(at, id) };
      }),
    ...from.files
      .map((file) => ({ id: file.path, label: file.path.split("/").at(-1) ?? file.path, file }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ];
  return list(root, "");
}

export type Token = { kind: "text" | "comment" | "string" | "keyword" | "number"; text: string };

const KEYWORDS = new Set(
  "abstract as async await break case catch class const continue def default defer delete do elif else enum except export extends false finally fn for from func function go if impl implements import in interface is let match mod module mut new nil none null package pass pub raise readonly return select self static struct super switch this throw trait true try type undefined union unsafe use var void where while with yield".split(
    " ",
  ),
);
const TOKEN =
  /(\/\/.*$|\/\*.*?(?:\*\/|$)|(?<=^|\s)#.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|([A-Za-z_$][\w$]*)|(\d[\w.]*)/g;

/** Enough color to read code by, one line at a time and for any language. It parses nothing. */
export function highlight(line: string): Token[] {
  // A long line is minified or generated; coloring it would only take time.
  if (line.length > 1000) return [{ kind: "text", text: line }];
  const out: Token[] = [];
  const push = (kind: Token["kind"], text: string) => {
    const last = out.at(-1);
    if (last && last.kind === kind && kind === "text") last.text += text;
    else if (text) out.push({ kind, text });
  };
  let at = 0;
  for (const m of line.matchAll(TOKEN)) {
    push("text", line.slice(at, m.index));
    const [text, comment, string, word] = m;
    push(
      comment
        ? "comment"
        : string
          ? "string"
          : word
            ? KEYWORDS.has(word)
              ? "keyword"
              : "text"
            : "number",
      text,
    );
    at = m.index + text.length;
  }
  push("text", line.slice(at));
  return out;
}

/** The new file as far as the diff shows it, for reading the code without the removed lines. */
export const newSide = (lines: readonly DiffLine[]): DiffLine[] =>
  lines.filter((l) => l.kind !== "del");
