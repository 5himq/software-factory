import { typedYaml } from "@agentrail/workflow";
import {
  type Document,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  LineCounter,
  parseAllDocuments,
  parseDocument,
} from "yaml";

/** A parsed YAML file that remembers where every node came from. */
export interface SourceFile {
  /** Display path, relative to the directory that holds `.factory/`. */
  file: string;
  text: string;
  doc: Document.Parsed;
  lineCounter: LineCounter;
}

export interface Position {
  line: number;
  column: number;
}

export interface ParseProblem {
  severity: "error" | "warning";
  code: string;
  message: string;
  pos: Position;
}

export function parseSource(
  file: string,
  text: string,
): { src: SourceFile; problems: ParseProblem[] } {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false, keepSourceTokens: false });
  const src: SourceFile = { file, text, doc, lineCounter };
  return { src, problems: documentProblems(src) };
}

/** A file of runtime records may hold several YAML documents, separated by `---`. */
export function parseSources(
  file: string,
  text: string,
): { srcs: SourceFile[]; problems: ParseProblem[] } {
  const lineCounter = new LineCounter();
  const parsed = parseAllDocuments(text, { lineCounter, prettyErrors: false });
  // An empty stream (no documents at all) comes back as a non-array.
  const docs: Document.Parsed[] = Array.isArray(parsed) ? parsed : [];
  const srcs = docs.map((doc) => ({ file, text, doc, lineCounter }));
  return { srcs, problems: srcs.flatMap(documentProblems) };
}

function toPos(lineCounter: LineCounter, offset: number | undefined): Position {
  if (offset === undefined) return { line: 1, column: 1 };
  const p = lineCounter.linePos(offset);
  return { line: p.line, column: p.col };
}

function documentProblems(src: SourceFile): ParseProblem[] {
  const { doc, lineCounter } = src;
  const problems: ParseProblem[] = [];
  for (const e of doc.errors) {
    problems.push({
      severity: "error",
      code: e.code === "DUPLICATE_KEY" ? "duplicate-key" : "yaml-syntax",
      message:
        e.code === "MULTIPLE_DOCS"
          ? "a file must hold exactly one YAML document (remove the `---` separator)"
          : firstLine(e.message),
      pos: toPos(lineCounter, e.pos[0]),
    });
  }
  for (const w of doc.warnings) {
    problems.push({
      severity: "warning",
      code: "yaml-warning",
      message: firstLine(w.message),
      pos: toPos(lineCounter, w.pos[0]),
    });
  }
  return problems;
}

/**
 * The document as plain data, with integers written as integers (`5`) turned into `bigint` and
 * decimals (`5.0`, `0.03`, `1e3`) left as `number`. CEL types `int` and `double` apart, so this is
 * what the CEL scope reads for params and runner config. `compileFactory` reads the same twin
 * (`typedYaml` from @agentrail/workflow), so the engine types params as these checks do.
 */
export function typedData(src: SourceFile): unknown {
  return typedYaml(src.doc);
}

function firstLine(s: string): string {
  return s.split("\n")[0] ?? s;
}

function posOfOffset(src: SourceFile, offset: number): Position {
  const p = src.lineCounter.linePos(offset);
  return { line: p.line, column: p.col };
}

/** A path into a document: map keys and list indexes. */
export type DocPath = ReadonlyArray<string | number>;

export function pointerToPath(pointer: string): string[] {
  if (pointer === "" || pointer === "/") return [];
  return pointer
    .split("/")
    .slice(1)
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
}

export function pathToPointer(path: DocPath): string {
  return path.map((s) => `/${String(s).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
}

/**
 * Finds the line and column for a path. If the path doesn't exist (a missing required property,
 * say), the position of the deepest parent that does exist is used. With `at: "key"`, the
 * position is that of the property name rather than its value.
 */
export function locate(src: SourceFile, path: DocPath, at: "key" | "value" = "value"): Position {
  const doc = src.doc;
  for (let len = path.length; len >= 0; len--) {
    const sub = path.slice(0, len);
    if (len === 0) {
      const root = doc.contents;
      if (isNode(root) && root.range) return posOfOffset(src, root.range[0]);
      return { line: 1, column: 1 };
    }
    if (at === "key" && len === path.length) {
      const key = findKey(src, sub);
      if (key !== undefined) return posOfOffset(src, key);
    }
    const node = doc.getIn(sub, true);
    if (isNode(node) && node.range) return posOfOffset(src, node.range[0]);
    if (isPair(node)) continue;
  }
  return { line: 1, column: 1 };
}

function findKey(src: SourceFile, path: DocPath): number | undefined {
  const parent = path.length === 1 ? src.doc.contents : src.doc.getIn(path.slice(0, -1), true);
  const last = path[path.length - 1];
  if (!isMap(parent)) return undefined;
  for (const pair of parent.items) {
    if (isScalar(pair.key) && String(pair.key.value) === String(last) && pair.key.range) {
      return pair.key.range[0];
    }
  }
  return undefined;
}

export { isMap, isSeq };
