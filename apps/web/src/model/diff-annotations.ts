/**
 * Pure model for inline diff annotations.
 *
 * Parses unified diffs into numbered lines, tracks reviewer annotations anchored to
 * `{ path, line }`, and converts batched annotations into either a `request_changes`
 * decision (`PlanComment[]` + summary reason) or structured Markdown agent guidance.
 */
import type { PlanComment } from "@agentrail/contracts";

export type ParsedDiffLine = {
  /** Stable key within the file diff. */
  key: string;
  kind: "hunk" | "add" | "del" | "ctx";
  text: string;
  oldLine?: number;
  newLine?: number;
  /** The 1-based line number used to anchor a comment (prefers newLine, falls back to oldLine). */
  anchorLine?: number;
};

export type DiffAnnotation = {
  id: string;
  path: string;
  line: number;
  text: string;
  snippet?: string;
};

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnifiedDiff(diff: string): ParsedDiffLine[] {
  const raw = diff.split("\n");
  const out: ParsedDiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  let inHunk = false;

  for (let i = 0; i < raw.length; i++) {
    const line = raw[i] ?? "";
    if (line.startsWith("@@")) {
      const m = HUNK_RE.exec(line);
      if (m) {
        oldLine = Number.parseInt(m[1] ?? "1", 10);
        newLine = Number.parseInt(m[2] ?? "1", 10);
        inHunk = true;
      }
      out.push({ key: `h-${i}-${line.slice(0, 24)}`, kind: "hunk", text: line });
      continue;
    }
    if (!inHunk && (line.startsWith("---") || line.startsWith("+++"))) {
      out.push({ key: `hdr-${i}`, kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("+")) {
      const anchor = newLine;
      out.push({
        key: `a-${i}-${anchor}`,
        kind: "add",
        text: line,
        newLine: anchor,
        anchorLine: anchor,
      });
      newLine++;
      continue;
    }
    if (line.startsWith("-")) {
      const anchor = oldLine;
      out.push({
        key: `d-${i}-${anchor}`,
        kind: "del",
        text: line,
        oldLine: anchor,
        anchorLine: anchor,
      });
      oldLine++;
      continue;
    }
    const anchor = newLine;
    out.push({
      key: `c-${i}-${oldLine}-${newLine}`,
      kind: "ctx",
      text: line,
      oldLine,
      newLine,
      anchorLine: anchor,
    });
    oldLine++;
    newLine++;
  }
  return out;
}

export function toPlanComments(annotations: readonly DiffAnnotation[]): PlanComment[] {
  return annotations
    .filter((a) => a.text.trim().length > 0 && a.line >= 1)
    .map((a) => ({
      path: a.path,
      line: a.line,
      text: a.text.trim(),
    }));
}

export function formatAnnotationsSummary(annotations: readonly DiffAnnotation[]): string {
  const valid = annotations.filter((a) => a.text.trim().length > 0);
  if (valid.length === 0) return "";
  const files = new Set(valid.map((a) => a.path));
  const cWord = valid.length === 1 ? "inline comment" : "inline comments";
  const fWord = files.size === 1 ? "file" : "files";
  const first = valid[0];
  if (valid.length === 1 && first) {
    return `${first.path}:${first.line} — ${first.text.trim()}`;
  }
  return `Requested changes with ${valid.length} ${cWord} across ${files.size} ${fWord}.`;
}

export function formatAnnotationsGuidance(annotations: readonly DiffAnnotation[]): string {
  const valid = annotations.filter((a) => a.text.trim().length > 0);
  if (valid.length === 0) return "";
  const lines = ["Please address these inline diff review comments:", ""];
  for (const a of valid) {
    lines.push(`- **\`${a.path}:${a.line}\`**: ${a.text.trim()}`);
    if (a.snippet?.trim()) {
      lines.push(`  > \`${a.snippet.trim().slice(0, 140)}\``);
    }
  }
  return lines.join("\n");
}
