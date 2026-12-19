import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { V0_CAPABILITIES } from "../src/data/http-client.ts";
import { isReplica, may, soloViewer, type Viewer } from "../src/model/access.ts";
import { ControlConsole } from "../src/screens/run/ControlConsole.tsx";
import {
  ReviewPreviewCard,
  reviewOrigin,
  runRequest,
} from "../src/screens/run/ReviewPreviewCard.tsx";
import { navItems } from "../src/shell/nav.ts";

it("renders the holder, available controls and immutable review SHA", () => {
  const console = renderToStaticMarkup(
    createElement(ControlConsole, {
      runId: "r",
      actor: "max",
      leaseId: "l",
      initial: { state: "held", holder: { id: "max" }, expiresAt: 1, leaseId: "l", controlId: "c" },
    }),
  );
  expect(console).toContain("max");
  expect(console).toContain("Run command");
  expect(console).toContain("Resume");
  expect(console).toContain("Submit");
  const preview = renderToStaticMarkup(
    createElement(ReviewPreviewCard, {
      runId: "r",
      actor: "max",
      steerer: false,
      target: { headSha: "abcd1234".repeat(5), artifactHash: "test" },
    }),
  );
  expect(preview).toContain("abcd1234");
  expect(preview).toContain("Request preview");
  const readOnlyPreview = renderToStaticMarkup(
    createElement(ReviewPreviewCard, {
      runId: "r",
      actor: "max",
      steerer: false,
      canRequest: false,
      target: { headSha: "abcd1234".repeat(5), artifactHash: "test" },
    }),
  );
  expect(readOnlyPreview).toContain("abcd1234");
  expect(readOnlyPreview).not.toContain("Request preview");
  expect(reviewOrigin("https://preview.test:7400")).toBe("https://preview.test:7400");
  for (const url of [
    "javascript:alert(1)",
    "https://test:secret@preview.test",
    "https://preview.test/?token=test",
  ])
    expect(reviewOrigin(url)).toBeUndefined();
});

it("maps 405/501 responses to a clear unavailable message", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(JSON.stringify({ ok: false, error: "method not allowed: POST" }), {
      status: 405,
      headers: { "content-type": "application/json" },
    }),
  );
  try {
    await expect(runRequest("/api/v0/runs/r_1/previews", { key: "k" })).rejects.toThrow(
      "This feature is unavailable on this coordinator.",
    );
  } finally {
    spy.mockRestore();
  }
});

it("allows read-only team viewers on a coordinator to request review previews, but not replicas", () => {
  const reader: Viewer = {
    mode: "team",
    id: "rev",
    roles: ["viewer"],
    can: new Set(["read"]),
  };
  expect(!isReplica(undefined) && may(reader, "read")).toBe(true);
  expect(!isReplica({ id: "n1", role: "replica" }) && may(reader, "read")).toBe(false);
});

it("exposes Config Studio in navigation for local and demo servers", () => {
  const paths = navItems(V0_CAPABILITIES, soloViewer("alice")).map((n) => n.to);
  expect(paths).toContain("/config");
});
