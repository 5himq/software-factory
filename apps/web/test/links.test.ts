/**
 * Links from outside the factory (a forge's `html_url`, an agent's artifact manifest) render as
 * links only when they are http(s); a `javascript:` or `data:` URL renders as plain text (#124).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RunFailureHero } from "../src/components/agent/RunFailureHero.tsx";
import { RunPhaseNote } from "../src/components/agent/RunPhase.tsx";
import { ALL_ACTIONS } from "../src/data/client.ts";
import { toRunDetail } from "../src/data/contract-map.ts";
import { createDemoBackend } from "../src/data/demo/backend.ts";
import { OWNER } from "../src/data/demo/scenarios.ts";
import { diagnoseRun, type RunFailureDiagnosis } from "../src/model/failure.ts";
import { safeHref } from "../src/model/links.ts";
import type { RunPhase } from "../src/model/phase.ts";
import type { RunDetail } from "../src/model/types.ts";
import { EvidenceLinks } from "../src/screens/run/GatesTab.tsx";
import { NOW } from "./helpers.ts";

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const HASH = `sha256:${"a".repeat(64)}`;

describe("safeHref", () => {
  it("keeps http and https links", () => {
    expect(safeHref("https://github.com/acme/web/pull/7")).toBe(
      "https://github.com/acme/web/pull/7",
    );
    expect(safeHref("http://forge.internal/acme/web/pull/7")).toBe(
      "http://forge.internal/acme/web/pull/7",
    );
  });

  it("refuses script, data and other schemes, credentials, relative paths and junk", () => {
    for (const url of [
      "javascript:alert(document.cookie)",
      "JavaScript:alert(1)",
      " javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "https://user:pass@github.com/acme/web",
      // No `//` authority: `new URL` would invent a host from the path.
      "https:foo/bar",
      "https:/foo/bar",
      "http:evil.example.test",
      "/runs/r_1",
      "not a url",
      "",
      undefined,
    ])
      expect(safeHref(url)).toBeUndefined();
  });
});

describe("external links in the run screens", () => {
  it("renders an evidence link with a script URL as plain text", () => {
    const out = html(
      createElement(EvidenceLinks, {
        label: "Evidence",
        links: [
          { hash: HASH, kind: "report", label: "Report", url: "javascript:alert(1)" },
          { hash: HASH, kind: "log", label: "Log", url: "https://ci.example.test/log/1" },
        ],
      }),
    );
    expect(out).not.toContain("javascript:");
    expect(out).toContain("<span>Report</span>");
    expect(out).toContain('href="https://ci.example.test/log/1"');
  });

  it("renders a phase link with a data URL as its label only", () => {
    const phase: RunPhase = {
      kind: "rolling_back",
      label: "rolling back",
      s: "running",
      headline: "Reverting the change.",
      link: { label: "The revert pull request", url: "data:text/html,<script>alert(1)</script>" },
    };
    const out = html(createElement(RunPhaseNote, { phase, now: NOW }));
    expect(out).not.toContain("data:text/html");
    expect(out).not.toContain("<a ");
    expect(out).toContain("The revert pull request");
  });
});

describe("the failure hero's revert link", () => {
  const rollingBack = (): RunDetail => {
    const d = createDemoBackend({ now: () => NOW }).detail("r_a13", OWNER);
    if (!d) throw new Error("no run r_a13");
    return toRunDetail(d);
  };

  it("offers no revert link when the revert URL is a script URL", () => {
    const run = rollingBack();
    if (!run.revert) throw new Error("expected a revert");
    run.revert = { ...run.revert, url: "javascript:alert(document.cookie)" };
    const diagnosis = diagnoseRun(run, ALL_ACTIONS);
    expect(diagnosis?.kind).toBe("rolling_back");
    const actions = [diagnosis?.primaryAction, ...(diagnosis?.secondaryActions ?? [])];
    expect(actions.some((a) => a?.id === "revert_pr")).toBe(false);
  });

  it("never renders an unsafe action href, even if one reaches the hero", () => {
    const diagnosis: RunFailureDiagnosis = {
      kind: "rolling_back",
      tone: "waiting",
      headline: "Rolling back",
      summary: "The change is being reverted.",
      nextStep: "Review the revert pull request.",
      checks: [],
      confirmedCount: 0,
      ruledOutCount: 0,
      primaryAction: {
        id: "revert_pr",
        label: "Review revert PR",
        hint: "Open the revert pull request.",
        href: "data:text/html,<script>alert(1)</script>",
      },
      secondaryActions: [],
    };
    const out = html(createElement(RunFailureHero, { diagnosis, onAction: () => {} }));
    expect(out).not.toContain("data:text/html");
    expect(out).not.toContain('data-recovery-action="revert_pr"');
  });
});
