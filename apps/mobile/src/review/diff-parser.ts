export interface PreviewLimits {
  maxLines?: number;
  maxBytes?: number;
}

export interface TextPreview {
  text: string;
  truncated: boolean;
}

export interface DiffHunk {
  header: string;
  lines: string[];
}

export interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  meta?: string[];
  hunks: DiffHunk[];
}

export interface DiffPreview {
  files: DiffFile[];
  truncated: boolean;
  /** Plain text for content artifacts such as plans or summaries. */
  text?: string;
}

const MAX_LINES = 4_000;
const MAX_BYTES = 512 * 1024;

function cap(value: number | undefined, maximum: number): number {
  return value === undefined || !Number.isFinite(value)
    ? maximum
    : Math.min(maximum, Math.max(0, Math.floor(value)));
}

/** Walk only the preview prefix. Never split or encode the entire source string. */
export function truncatePreview(text: string, limits: PreviewLimits = {}): TextPreview {
  const maxLines = cap(limits.maxLines, MAX_LINES);
  const maxBytes = cap(limits.maxBytes, MAX_BYTES);
  let end = 0;
  let bytes = 0;
  let lines = 0;
  while (end < text.length && lines < maxLines) {
    const point = text.codePointAt(end);
    if (point === undefined) break;
    const width = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes + width > maxBytes) break;
    bytes += width;
    end += width === 4 ? 2 : 1;
    if (point === 10) lines++;
  }
  return { text: text.slice(0, end), truncated: end < text.length };
}

export function decodePreview(bytes: Uint8Array, limits: PreviewLimits = {}): TextPreview {
  const maxBytes = cap(limits.maxBytes, MAX_BYTES);
  const clipped = bytes.length > maxBytes;
  const prefix = bytes.subarray(0, maxBytes);
  // Streaming decode discards an incomplete code point at the preview boundary.
  const text = new TextDecoder().decode(prefix, { stream: clipped });
  const preview = truncatePreview(text, limits);
  return { ...preview, truncated: clipped || preview.truncated };
}

/** Decode the tail of a log blob so failures at the end remain visible. */
export function decodeTailPreview(bytes: Uint8Array, limits: PreviewLimits = {}): TextPreview {
  const maxBytes = cap(limits.maxBytes, MAX_BYTES);
  const maxLines = cap(limits.maxLines, MAX_LINES);
  const clippedBytes = bytes.length > maxBytes;
  let start = clippedBytes ? bytes.length - maxBytes : 0;
  // Advance past any UTF-8 continuation bytes (10xxxxxx) after slicing from the tail.
  while (start < bytes.length && ((bytes[start] ?? 0) & 0xc0) === 0x80) start++;
  const text = new TextDecoder().decode(bytes.subarray(start));
  const lines = text.split("\n");
  if (lines.length <= maxLines) return { text, truncated: clippedBytes };
  return { text: lines.slice(lines.length - maxLines).join("\n"), truncated: true };
}

function decodeGitPath(raw: string) {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  // Git quotes non-ASCII filenames as octal UTF-8 bytes.
  return raw.slice(1, -1).replace(/(?:\\[0-3][0-7]{2})+|\\[abfnrtv"\\]/g, (escapes) => {
    if (escapes.length === 2) {
      const escaped = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
      const character = escapes.charAt(1);
      return escaped[character as keyof typeof escaped] ?? character;
    }
    const octets = escapes
      .split("\\")
      .slice(1)
      .map((value) => Number.parseInt(value, 8));
    return new TextDecoder().decode(Uint8Array.from(octets));
  });
}

function headerPath(raw: string) {
  return decodeGitPath(raw.split("\t", 1)[0] ?? raw).replace(/^[ab]\//, "");
}

function gitTarget(header: string) {
  const quoted = header.lastIndexOf(' "b/');
  const separator = quoted >= 0 ? quoted : header.lastIndexOf(" b/");
  return headerPath(separator < 0 ? header : header.slice(separator + 1));
}

function parsePreview({ text, truncated }: TextPreview): DiffPreview {
  const files: DiffFile[] = [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  let file: DiffFile | undefined;
  let hunk: DiffHunk | undefined;
  let oldLines = 0;
  let newLines = 0;
  let hasFileHeaders = false;
  const startFile = (path: string) => {
    file = { path, additions: 0, deletions: 0, hunks: [] };
    files.push(file);
    hunk = undefined;
    hasFileHeaders = false;
    return file;
  };

  let hasBinaryPatch = false;
  for (const [i, raw] of lines.entries()) {
    const line = raw.replace(/\r$/, "");
    if (hunk && line.startsWith("\\ No newline at end of file")) {
      hunk.lines.push(line);
      continue;
    }
    if (file && hunk && (oldLines > 0 || newLines > 0)) {
      switch (line[0]) {
        case "+":
          file.additions++;
          newLines--;
          break;
        case "-":
          file.deletions++;
          oldLines--;
          break;
        case " ":
          oldLines--;
          newLines--;
          break;
        default:
          hunk = undefined;
      }
      if (hunk) {
        hunk.lines.push(line);
        continue;
      }
    }

    const next = lines[i + 1];
    if (line.startsWith("diff --git ")) {
      startFile(gitTarget(line.slice(11)));
    } else if (line.startsWith("--- ") && next?.startsWith("+++ ")) {
      const target = headerPath(next.slice(4).replace(/\r$/, ""));
      const path = target === "/dev/null" ? headerPath(line.slice(4)) : target;
      const current = file && !hasFileHeaders ? file : startFile(path);
      current.path = path;
      hasFileHeaders = true;
    } else if (
      file &&
      (line.startsWith("old mode ") ||
        line.startsWith("new mode ") ||
        line.startsWith("new file mode ") ||
        line.startsWith("deleted file mode ") ||
        line.startsWith("rename from ") ||
        line.startsWith("copy from ") ||
        line.startsWith("Binary files ") ||
        line === "GIT binary patch")
    ) {
      if (line.startsWith("Binary files ") || line === "GIT binary patch") hasBinaryPatch = true;
      file.meta ??= [];
      file.meta.push(line);
    } else if (file && (line.startsWith("rename to ") || line.startsWith("copy to "))) {
      file.meta ??= [];
      file.meta.push(line);
      file.path = decodeGitPath(line.slice(line.indexOf(" to ") + 4));
    } else if (file && line.startsWith("@@ ")) {
      const counts = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (!counts) continue;
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      oldLines = Number(counts[1] ?? 1);
      newLines = Number(counts[2] ?? 1);
    }
  }

  const effectiveTruncated = truncated || hasBinaryPatch;
  return files.length
    ? { files, truncated: effectiveTruncated }
    : { files, text, truncated: effectiveTruncated };
}

export function parseUnifiedDiff(text: string, limits?: PreviewLimits): DiffPreview {
  return parsePreview(truncatePreview(text, limits));
}

export function parseDiffBlob(bytes: Uint8Array): DiffPreview {
  return parsePreview(decodePreview(bytes));
}

const DIFF_ARTIFACT_TYPES = new Set(["text/diff", "git/change"]);

/** Parses diff artifacts as unified diffs and preserves non-diff artifacts (specs, docs, JSON) as full text. */
export function parseArtifactBlob(bytes: Uint8Array, artifactType?: string): DiffPreview {
  const preview = decodePreview(bytes);
  if (artifactType && !DIFF_ARTIFACT_TYPES.has(artifactType)) {
    return { files: [], text: preview.text, truncated: preview.truncated };
  }
  return parsePreview(preview);
}

/** Unified hunk counters advance independently. A context line is anchored on the new side. */
export function numberedLines(hunk: DiffHunk) {
  const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(hunk.header);
  let oldLine = Number(header?.[1]);
  let newLine = Number(header?.[2]);
  return hunk.lines.map((text) => {
    if (text.startsWith("-")) return { text, side: "old" as const, line: oldLine++ };
    if (text.startsWith(" ")) oldLine++;
    if (/^[+ ]/.test(text)) return { text, side: "new" as const, line: newLine++ };
    return { text };
  });
}
