import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const appCss = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
const hostedCss = readFileSync(new URL("../src/hosted/hosted.css", import.meta.url), "utf8");
const shellSrc = readFileSync(new URL("../src/shell/Shell.tsx", import.meta.url), "utf8");

describe("responsive shell and layout", () => {
  it("provides an accessible slide-over navigation drawer in Shell.tsx", () => {
    expect(shellSrc).toContain('id="sf-sidebar"');
    expect(shellSrc).toContain('className="sf-menu-btn"');
    expect(shellSrc).toContain('aria-controls="sf-sidebar"');
    expect(shellSrc).toContain("aria-expanded={navOpen}");
    expect(shellSrc).toContain('className="sf-nav__close"');
    expect(shellSrc).toContain('className="sf-nav-backdrop"');
    expect(shellSrc).toContain('className="sf-top__search-btn"');
    expect(shellSrc).toContain('data-open={navOpen ? "true" : undefined}');
  });

  it("clips horizontal page overflow and lets grid children shrink to viewport width", () => {
    expect(appCss).toMatch(/body\s*\{[^}]*overflow-x:\s*clip;/s);
    expect(appCss).toMatch(/\.sf-app\s*\{[^}]*overflow-x:\s*clip;/s);
    expect(appCss).toMatch(/\.sf-page\s*>\s*\*[^{]*\{[^}]*min-width:\s*0;/s);
  });

  it("allows the top bar to grow when controls wrap instead of clipping at 52px", () => {
    const topRule = appCss.match(/\.sf-top\s*\{([^}]*)\}/);
    expect(topRule?.[1]).toContain("min-height: 52px;");
    expect(topRule?.[1]).not.toMatch(/(?:^|[;\s])height:\s*52px;/);
  });

  it("caps every auto-fill/auto-fit CSS grid track with min(100%, ...) so 320px screens never overflow", () => {
    const autoGrids = [
      ...appCss.matchAll(/repeat\(auto-(?:fill|fit),\s*minmax\((.+?),\s*1fr\)\)/g),
    ];
    expect(autoGrids.length).toBeGreaterThanOrEqual(5);
    for (const match of autoGrids) {
      expect(match[1]).toMatch(/^min\(100%,\s*\d+px\)$/);
    }
  });

  it("places mobile drawer and responsive overrides after component base rules", () => {
    const failureRowIdx = appCss.indexOf(".sf-row--failure {");
    const mobileQueryIdx = appCss.indexOf("@media (max-width: 860px) {");
    expect(failureRowIdx).toBeGreaterThan(-1);
    expect(mobileQueryIdx).toBeGreaterThan(failureRowIdx);

    const mobileBlock = appCss.slice(mobileQueryIdx);
    expect(mobileBlock).toContain('.sf-nav[data-open="true"]');
    expect(mobileBlock).toContain(".sf-nav-backdrop");
    expect(mobileBlock).toContain(".sf-row--failure");
    expect(mobileBlock).toMatch(/\.sf-table\s*\{[^}]*overflow-x:\s*auto;/s);
    // Mobile nav is a slide-over drawer, so workspace switcher, search, and title remain usable.
    expect(mobileBlock).not.toContain(".sf-nav__foot");
  });

  it("stacks narrow phone layouts and honors prefers-reduced-motion for the drawer", () => {
    const phoneIdx = appCss.indexOf("@media (max-width: 640px) {");
    expect(phoneIdx).toBeGreaterThan(-1);
    const phoneBlock = appCss.slice(phoneIdx);
    expect(phoneBlock).toContain(".sf-diag__row");
    expect(phoneBlock).toContain(".sf-kv");
    expect(phoneBlock).toContain(".sf-ctx__facts");
    expect(phoneBlock).toContain(".sf-keys > :not(.sf-keys__live)");

    const reducedMotion = appCss.match(
      /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/,
    );
    expect(reducedMotion?.[1]).toContain(".sf-nav,");
  });

  it("stacks hosted auth steps and scope facts on narrow viewports", () => {
    expect(hostedCss).toMatch(/@media \(max-width: 560px\)/);
    expect(hostedCss).toMatch(
      /\.sf-hosted-entry__steps\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s,
    );
    expect(hostedCss).toMatch(
      /\.sf-hosted-scope\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s,
    );
  });
});
