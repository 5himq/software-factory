import { expect, it } from "vitest";
import {
  type PtyClientFrame,
  parseDesignModeElementPayload,
  parsePtyClientFrame,
  parseWorktreeCreateRequest,
} from "../src/index.ts";

it("parses every PTY client frame and preserves literal terminal input", () => {
  const sessionId = "pty-1";
  const frames: PtyClientFrame[] = [
    { kind: "attach", sessionId },
    { kind: "attach", sessionId, sinceSeq: 0 },
    { kind: "input", sessionId, data: " \r\n" },
    { kind: "resize", sessionId, cols: 120, rows: 30 },
    { kind: "queue_prompt", sessionId, prompt: "Next task" },
    { kind: "interrupt", sessionId },
    { kind: "detach", sessionId },
    { kind: "ping" },
  ];
  for (const frame of frames) {
    expect(parsePtyClientFrame(frame)).toEqual(frame);
    expect(parsePtyClientFrame({ ...frame, extra: true })).toBeUndefined();
  }
  for (const bad of [
    null,
    {},
    { kind: "pong" },
    { kind: "interrupt" },
    { kind: "detach", sessionId: "../pty" },
    { kind: "resize", sessionId, cols: 0, rows: 30 },
    { kind: "resize", sessionId, cols: 80, rows: 1.5 },
    { kind: "resize", sessionId, cols: 1001, rows: 30 },
    { kind: "queue_prompt", sessionId, prompt: " " },
    { kind: "input", sessionId, data: " ".repeat(65_537) },
    { kind: "attach", sessionId, sinceSeq: -1 },
    { kind: "attach", sessionId, sinceSeq: undefined },
    {
      get kind() {
        throw new Error("unexpected read");
      },
    },
  ])
    expect(parsePtyClientFrame(bad)).toBeUndefined();
});

it("accepts worktree settings with safe refs and repository-relative sparse paths", () => {
  const request = { repoRoot: "/tmp/repo", branch: "feature/work" };
  const full = {
    ...request,
    baseRef: "origin/main",
    taskTitle: "Task",
    runId: "r_123",
    sparsePaths: ["apps/mobile", "src"],
    copyCaches: false,
  };
  expect(parseWorktreeCreateRequest(request)).toEqual(request);
  expect(parseWorktreeCreateRequest(full)).toEqual(full);
  expect(
    parseWorktreeCreateRequest({ ...request, repoRoot: "C:\\repo", baseRef: "HEAD" }),
  ).toBeDefined();
  for (const branch of [
    "",
    "-b",
    "HEAD",
    "bad..ref",
    "bad ref",
    "a/.hidden",
    "x.lock",
    "x@{1}",
    "a/",
    "a//b",
    "x\0y",
    "x[y",
    "a\\b",
  ])
    expect(parseWorktreeCreateRequest({ ...request, branch })).toBeUndefined();
  for (const change of [
    { extra: true },
    { repoRoot: "../repo" },
    { repoRoot: "/a/../b" },
    { baseRef: "--help" },
    { runId: "bad" },
    { taskTitle: "" },
    { sparsePaths: ["/absolute"] },
    { sparsePaths: ["src", "../private"] },
    { sparsePaths: ["--option"] },
    { sparsePaths: Array(1) },
    { copyCaches: 1 },
    { copyCaches: undefined },
  ])
    expect(parseWorktreeCreateRequest({ ...request, ...change })).toBeUndefined();
});

it("checks Design Mode URL, styles, geometry and optional annotations", () => {
  const boundingBox = { x: -1.25, y: 0, width: 140, height: 40 };
  const element = {
    url: "http://localhost:8000/app",
    selector: "#submit",
    tagName: "BUTTON",
    htmlSnippet: "<button>Send</button>",
    computedStyles: { color: "red" },
    boundingBox,
  };
  const annotated = {
    ...element,
    textExcerpt: "Send",
    annotationNote: "Review this",
    screenshotPngBase64:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  };
  expect(parseDesignModeElementPayload(element)).toEqual(element);
  expect(parseDesignModeElementPayload(annotated)).toEqual(annotated);
  for (const change of [
    { url: "file:///tmp/a" },
    { url: "https://user@example.test" },
    { selector: " " },
    { tagName: "<script>" },
    { htmlSnippet: "x".repeat(65537) },
    { computedStyles: [] },
    { computedStyles: { color: 5 } },
    {
      computedStyles: {
        get color() {
          throw new Error("unexpected read");
        },
      },
    },
    { computedStyles: { ["__proto__"]: "invalid" } },
    { boundingBox: { ...boundingBox, width: -1 } },
    { boundingBox: { ...boundingBox, y: Infinity } },
    { boundingBox: { ...boundingBox, z: 0 } },
    { annotationNote: undefined },
    { screenshotPngBase64: "not a png" },
    { extra: true },
  ])
    expect(parseDesignModeElementPayload({ ...element, ...change })).toBeUndefined();
});
