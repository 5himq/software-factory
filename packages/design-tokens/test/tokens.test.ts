import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  androidMinTouchTarget,
  brandTileColor,
  colors,
  contrastRatio,
  darkColors,
  fontFamilies,
  generateCssCustomProperties,
  generateSwiftTokens,
  hexToRgbaComponents,
  iosMinTouchTarget,
  lightColors,
  motion,
  nativeFontFamilies,
  radii,
  relativeLuminance,
  type SemanticStatusKey,
  spacing,
  spacingScale,
  type TypeScaleKey,
  terminalDark,
  terminalLight,
  touchTargets,
  typeScale,
  webFontStacks,
} from "../src/index.ts";

const STATUS_KEYS: readonly SemanticStatusKey[] = [
  "pass",
  "fail",
  "waiting",
  "blocked",
  "stale",
  "running",
  "neutral",
];

function extractCssBlock(css: string, selector: string): Map<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`, "m").exec(css);
  if (!match?.[1]) {
    throw new Error(`Could not find CSS block for selector "${selector}"`);
  }
  const vars = new Map<string, string>();
  const propPattern = /(--[a-z0-9-]+)\s*:\s*([^;]+);/g;
  for (const m of match[1].matchAll(propPattern)) {
    const name = m[1];
    const value = m[2];
    if (name && value) {
      vars.set(name, value.replace(/\s+/g, " ").trim());
    }
  }
  return vars;
}

function resolveCssVar(vars: Map<string, string>, name: string): string {
  let current = vars.get(name);
  let depth = 0;
  while (current?.startsWith("var(") && depth < 8) {
    const inner = /^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([^)]+))?\s*\)$/.exec(current);
    if (!inner?.[1]) break;
    current = vars.get(inner[1]) ?? inner[2]?.trim();
    depth += 1;
  }
  if (!current) {
    throw new Error(`Missing CSS custom property "${name}"`);
  }
  return current.toLowerCase();
}

describe("tokens.css parity", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const tokensCssPath = resolve(here, "../../../apps/web/src/styles/tokens.css");
  const tokensCss = readFileSync(tokensCssPath, "utf8");
  const rootVars = extractCssBlock(tokensCss, ":root");
  const darkVars = extractCssBlock(tokensCss, ':root[data-theme="dark"]');

  it("matches every light palette token 1:1 with apps/web/src/styles/tokens.css", () => {
    expect(lightColors.canvas.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-tray"));
    expect(lightColors.surface.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-surface"));
    expect(lightColors.elevated.toLowerCase()).toBe(resolveCssVar(rootVars, "--aui-overlay"));
    expect(lightColors.sunken.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-sunken"));
    expect(lightColors.ink.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-ink"));
    expect(lightColors.muted.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-muted"));
    expect(lightColors.placeholder.toLowerCase()).toBe(
      resolveCssVar(rootVars, "--aui-placeholder"),
    );
    expect(lightColors.border.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-border"));
    expect(lightColors.borderStrong.toLowerCase()).toBe(
      resolveCssVar(rootVars, "--sf-border-strong"),
    );

    expect(lightColors.brand.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-brand"));
    expect(lightColors.primary.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-primary"));
    expect(lightColors.primaryHover.toLowerCase()).toBe(
      resolveCssVar(rootVars, "--sf-primary-hover"),
    );
    expect(lightColors.onPrimary.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-on-primary"));
    expect(lightColors.accent.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-accent"));
    expect(lightColors.focus.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-focus"));
    expect(lightColors.brandTile).toBe("#050D24");
    expect(brandTileColor).toBe("#050D24");

    expect(lightColors.bannerBg.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-banner-bg"));
    expect(lightColors.bannerFg.toLowerCase()).toBe(resolveCssVar(rootVars, "--sf-banner-fg"));
    expect(lightColors.bannerCtaBg.toLowerCase()).toBe(
      resolveCssVar(rootVars, "--sf-banner-cta-bg"),
    );
    expect(lightColors.bannerCtaFg.toLowerCase()).toBe(
      resolveCssVar(rootVars, "--sf-banner-cta-fg"),
    );

    for (const status of STATUS_KEYS) {
      expect(lightColors.status[status].fg.toLowerCase()).toBe(
        resolveCssVar(rootVars, `--sf-${status}-fg`),
      );
      expect(lightColors.status[status].bg.toLowerCase()).toBe(
        resolveCssVar(rootVars, `--sf-${status}-bg`),
      );
    }
    expect(lightColors.status.pass.fill.toLowerCase()).toBe(resolveCssVar(rootVars, "--aui-green"));
    expect(lightColors.status.fail.fill.toLowerCase()).toBe(resolveCssVar(rootVars, "--aui-red"));
    expect(lightColors.status.waiting.fill.toLowerCase()).toBe(
      resolveCssVar(rootVars, "--aui-amber"),
    );
    expect(lightColors.status.fail.border?.toLowerCase()).toBe(
      resolveCssVar(rootVars, "--sf-fail-border"),
    );
    expect(lightColors.status.waiting.border?.toLowerCase()).toBe(
      resolveCssVar(rootVars, "--sf-waiting-border"),
    );

    expect(lightColors.diff.diffAddBg.toLowerCase()).toBe(
      resolveCssVar(rootVars, "--sf-diff-add-bg"),
    );
    expect(lightColors.diff.diffDelBg.toLowerCase()).toBe(
      resolveCssVar(rootVars, "--sf-diff-del-bg"),
    );
  });

  it("matches every dark palette token 1:1 with apps/web/src/styles/tokens.css", () => {
    expect(darkColors.canvas.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-tray"));
    expect(darkColors.surface.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-surface"));
    expect(darkColors.elevated.toLowerCase()).toBe(resolveCssVar(darkVars, "--aui-overlay"));
    expect(darkColors.sunken.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-sunken"));
    expect(darkColors.ink.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-ink"));
    expect(darkColors.muted.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-muted"));
    expect(darkColors.placeholder.toLowerCase()).toBe(resolveCssVar(darkVars, "--aui-placeholder"));
    expect(darkColors.border.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-border"));
    expect(darkColors.borderStrong.toLowerCase()).toBe(
      resolveCssVar(darkVars, "--sf-border-strong"),
    );

    expect(darkColors.brand.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-brand"));
    expect(darkColors.primary.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-primary"));
    expect(darkColors.primaryHover.toLowerCase()).toBe(
      resolveCssVar(darkVars, "--sf-primary-hover"),
    );
    expect(darkColors.onPrimary.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-on-primary"));
    expect(darkColors.accent.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-accent"));
    expect(darkColors.focus.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-focus"));
    expect(darkColors.brandTile).toBe("#050D24");

    expect(darkColors.bannerBg.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-banner-bg"));
    expect(darkColors.bannerFg.toLowerCase()).toBe(resolveCssVar(darkVars, "--sf-banner-fg"));
    expect(darkColors.bannerCtaBg.toLowerCase()).toBe(
      resolveCssVar(darkVars, "--sf-banner-cta-bg"),
    );
    expect(darkColors.bannerCtaFg.toLowerCase()).toBe(
      resolveCssVar(darkVars, "--sf-banner-cta-fg"),
    );

    for (const status of STATUS_KEYS) {
      expect(darkColors.status[status].fg.toLowerCase()).toBe(
        resolveCssVar(darkVars, `--sf-${status}-fg`),
      );
      expect(darkColors.status[status].bg.toLowerCase()).toBe(
        resolveCssVar(darkVars, `--sf-${status}-bg`),
      );
    }
    expect(darkColors.status.pass.fill.toLowerCase()).toBe(resolveCssVar(darkVars, "--aui-green"));
    expect(darkColors.status.fail.fill.toLowerCase()).toBe(resolveCssVar(darkVars, "--aui-red"));
    expect(darkColors.status.waiting.fill.toLowerCase()).toBe(
      resolveCssVar(darkVars, "--aui-amber"),
    );
    expect(darkColors.status.fail.border?.toLowerCase()).toBe(
      resolveCssVar(darkVars, "--sf-fail-border"),
    );
    expect(darkColors.status.waiting.border?.toLowerCase()).toBe(
      resolveCssVar(darkVars, "--sf-waiting-border"),
    );

    expect(darkColors.diff.diffAddBg.toLowerCase()).toBe(
      resolveCssVar(darkVars, "--sf-diff-add-bg"),
    );
    expect(darkColors.diff.diffDelBg.toLowerCase()).toBe(
      resolveCssVar(darkVars, "--sf-diff-del-bg"),
    );
  });
});

describe("hexToRgbaComponents", () => {
  it("converts 6-digit, 8-digit, 3-digit, and 4-digit hex values into normalized [0, 1] RGBA", () => {
    expect(hexToRgbaComponents("#000000")).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(hexToRgbaComponents("#FFFFFF")).toEqual({ r: 1, g: 1, b: 1, a: 1 });

    const navy = hexToRgbaComponents("#101A38");
    expect(navy.r).toBeCloseTo(16 / 255, 6);
    expect(navy.g).toBeCloseTo(26 / 255, 6);
    expect(navy.b).toBeCloseTo(56 / 255, 6);
    expect(navy.a).toBe(1);

    const alphaHex = hexToRgbaComponents("#101A3880");
    expect(alphaHex.a).toBeCloseTo(128 / 255, 6);

    expect(hexToRgbaComponents("#f0a")).toEqual({
      r: 1,
      g: 0,
      b: 0xaa / 255,
      a: 1,
    });
    expect(hexToRgbaComponents("#f0a8")).toEqual({
      r: 1,
      g: 0,
      b: 0xaa / 255,
      a: 0x88 / 255,
    });
  });

  it("throws on malformed hex strings", () => {
    expect(() => hexToRgbaComponents("101A38")).toThrow(RangeError);
    expect(() => hexToRgbaComponents("#12")).toThrow(RangeError);
    expect(() => hexToRgbaComponents("#GGGGGG")).toThrow(RangeError);
  });
});

describe("WCAG 2.1 AA contrast compliance", () => {
  it("calculates canonical black/white relative luminance and 21:1 contrast", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#FFFFFF")).toBe(1);
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrastRatio("#FFFFFF", "#FFFFFF")).toBeCloseTo(1, 5);
  });

  it("meets WCAG AA (>= 4.5:1) for every semantic status text/background pair in Light & Dark modes", () => {
    for (const mode of ["light", "dark"] as const) {
      const palette = colors[mode];
      for (const status of STATUS_KEYS) {
        const pair = palette.status[status];
        const onSurface = contrastRatio(pair.fg, pair.bg, palette.surface);
        const onCanvas = contrastRatio(pair.fg, pair.bg, palette.canvas);
        expect(onSurface, `${mode}.${status} on surface`).toBeGreaterThanOrEqual(4.5);
        expect(onCanvas, `${mode}.${status} on canvas`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("meets WCAG AA (>= 4.5:1) for core text, action, banner, and diff pairs in Light & Dark modes", () => {
    for (const mode of ["light", "dark"] as const) {
      const p = colors[mode];
      const pairs: ReadonlyArray<readonly [string, string, string]> = [
        ["ink on canvas", p.ink, p.canvas],
        ["ink on surface", p.ink, p.surface],
        ["ink on elevated", p.ink, p.elevated],
        ["ink on sunken", p.ink, p.sunken],
        ["muted on canvas", p.muted, p.canvas],
        ["muted on surface", p.muted, p.surface],
        ["muted on elevated", p.muted, p.elevated],
        ["muted on sunken", p.muted, p.sunken],
        ["accent on surface", p.accent, p.surface],
        ["accent on canvas", p.accent, p.canvas],
        ["onPrimary on primary", p.onPrimary, p.primary],
        ["onPrimary on primaryHover", p.onPrimary, p.primaryHover],
        ["bannerFg on bannerBg", p.bannerFg, p.bannerBg],
        ["bannerCtaFg on bannerCtaBg", p.bannerCtaFg, p.bannerCtaBg],
        ["diffAddFg on diffAddBg", p.diff.diffAddFg, p.diff.diffAddBg],
        ["diffDelFg on diffDelBg", p.diff.diffDelFg, p.diff.diffDelBg],
      ];

      for (const [label, fg, bg] of pairs) {
        expect(contrastRatio(fg, bg, p.surface), `${mode}: ${label}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("meets WCAG AA (>= 4.5:1) for terminal ANSI foreground colors in Light & Dark palettes", () => {
    const chromaticKeys = [
      "foreground",
      "red",
      "green",
      "yellow",
      "blue",
      "magenta",
      "cyan",
      "brightBlack",
      "brightRed",
      "brightGreen",
      "brightYellow",
      "brightBlue",
      "brightMagenta",
      "brightCyan",
    ] as const;

    for (const key of chromaticKeys) {
      expect(
        contrastRatio(terminalLight[key], terminalLight.background),
        `terminalLight.${key}`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(terminalDark[key], terminalDark.background),
        `terminalDark.${key}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
    expect(terminalDark.background).toBe("#000000");
  });
});

describe("typography and layout tokens", () => {
  it("defines AgentRail brand fonts, RN weight names, and full type scale", () => {
    expect(fontFamilies).toEqual({
      display: "Chakra Petch",
      sans: "Outfit",
      mono: "JetBrains Mono",
    });

    expect(Object.values(nativeFontFamilies)).toEqual([
      "ChakraPetch-SemiBold",
      "ChakraPetch-Bold",
      "Outfit-Regular",
      "Outfit-Medium",
      "Outfit-SemiBold",
      "JetBrainsMono-Regular",
      "JetBrainsMono-Medium",
      "JetBrainsMono-SemiBold",
    ]);

    expect(webFontStacks.display).toContain("Chakra Petch");
    expect(webFontStacks.sans).toContain("Outfit");
    expect(webFontStacks.mono).toContain("JetBrains Mono");

    const requiredScaleKeys: readonly TypeScaleKey[] = [
      "largeTitle",
      "title",
      "heading",
      "subheading",
      "label",
      "body",
      "callout",
      "caption",
      "mono",
      "monoSmall",
      "metric",
    ];
    for (const key of requiredScaleKeys) {
      const style = typeScale[key];
      expect(style.fontSize).toBeGreaterThan(0);
      expect(style.lineHeight).toBeGreaterThanOrEqual(style.fontSize);
      expect(style.maxFontSizeMultiplier).toBeGreaterThan(1);
      expect(Object.values(nativeFontFamilies)).toContain(style.fontFamily);
    }
  });

  it("defines spacing, radii, accessible touch targets, and motion tokens", () => {
    expect(spacingScale).toEqual([0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40]);
    for (const step of spacingScale) {
      expect(spacing[step]).toBe(step);
    }

    expect(radii).toEqual({
      web: { sm: 3, md: 4, lg: 6 },
      mobile: { sm: 6, md: 8, lg: 12, xl: 16, pill: 9999 },
      widget: { container: 20, tile: 12 },
    });

    expect(iosMinTouchTarget).toBeGreaterThanOrEqual(44);
    expect(androidMinTouchTarget).toBeGreaterThanOrEqual(48);
    expect(touchTargets.iosMinTouchTarget).toBe(44);
    expect(touchTargets.androidMinTouchTarget).toBe(48);

    expect(motion).toEqual({
      fast: 120,
      normal: 200,
      slow: 320,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    });
  });
});

describe("generators", () => {
  it("generateSwiftTokens() emits deterministic, valid Swift with light/dark components and no NaN/undefined", () => {
    const swift = generateSwiftTokens();
    const swiftSecond = generateSwiftTokens();

    expect(swift).toBe(swiftSecond);
    expect(swift).toContain("public enum AgentRailColors");
    expect(swift).toContain("public enum AgentRailTypography");
    expect(swift).toContain("public enum AgentRailRadii");
    expect(swift).toContain("UIColor");
    expect(swift).toContain("NSColor");
    expect(swift).toContain("Color(red:");
    expect(swift).toContain("public static let brandTile");
    expect(swift).toContain("public static let canvas = adaptive(");
    expect(swift).toContain("public static let passFg = adaptive(");
    expect(swift).toContain("public static let widgetContainer: CGFloat = 20");
    expect(swift).toContain("public static let widgetTile: CGFloat = 12");
    expect(swift).toContain("public static let iosMinTouchTarget: CGFloat = 44");
    expect(swift).toContain('public static let displayFamily = "Chakra Petch"');
    expect(swift).toContain('public static let sansFamily = "Outfit"');
    expect(swift).toContain('public static let monoFamily = "JetBrains Mono"');

    // No invalid numeric or template artifacts
    expect(swift).not.toContain("NaN");
    expect(swift).not.toContain("undefined");
    expect(swift).not.toContain("Infinity");

    // Verify light canvas (#F4F6F8) and dark canvas (#000000) components are emitted
    const lightCanvas = hexToRgbaComponents(lightColors.canvas);
    expect(swift).toContain(
      `red: ${lightCanvas.r.toFixed(4)}, green: ${lightCanvas.g.toFixed(4)}, blue: ${lightCanvas.b.toFixed(4)}`,
    );
    expect(swift).toContain("red: 0.0000, green: 0.0000, blue: 0.0000, opacity: 1.0000");
  });

  it("generateCssCustomProperties() emits deterministic CSS with all required --sf-* tokens", () => {
    const css = generateCssCustomProperties();
    expect(css).toBe(generateCssCustomProperties());

    const lightBlock = extractCssBlock(css, ":root");
    const darkBlock = extractCssBlock(css, ':root[data-theme="dark"]');

    const requiredSfTokens = [
      "--sf-font",
      "--sf-display",
      "--sf-mono",
      "--sf-surface",
      "--sf-tray",
      "--sf-sunken",
      "--sf-ink",
      "--sf-muted",
      "--sf-border",
      "--sf-border-strong",
      "--sf-accent",
      "--sf-focus",
      "--sf-radius",
      "--sf-radius-sm",
      "--sf-radius-lg",
      "--sf-shadow",
      "--sf-ease",
      "--sf-brand",
      "--sf-brand-tile",
      "--sf-primary",
      "--sf-primary-hover",
      "--sf-on-primary",
      "--sf-banner-bg",
      "--sf-banner-fg",
      "--sf-banner-cta-bg",
      "--sf-banner-cta-fg",
      "--sf-pass-fg",
      "--sf-pass-bg",
      "--sf-fail-fg",
      "--sf-fail-bg",
      "--sf-fail-border",
      "--sf-waiting-fg",
      "--sf-waiting-bg",
      "--sf-waiting-border",
      "--sf-blocked-fg",
      "--sf-blocked-bg",
      "--sf-stale-fg",
      "--sf-stale-bg",
      "--sf-running-fg",
      "--sf-running-bg",
      "--sf-neutral-fg",
      "--sf-neutral-bg",
      "--sf-diff-add-bg",
      "--sf-diff-del-bg",
      "--sf-selected-bg",
    ];

    for (const token of requiredSfTokens) {
      expect(lightBlock.has(token), `light missing ${token}`).toBe(true);
    }

    expect(lightBlock.get("--sf-tray")).toBe("#F4F6F8");
    expect(darkBlock.get("--sf-tray")).toBe("#000000");
    expect(lightBlock.get("--sf-surface")).toBe("#FFFFFF");
    expect(darkBlock.get("--sf-surface")).toBe("#0A0A0A");
    expect(lightBlock.get("--sf-brand")).toBe("#101A38");
    expect(darkBlock.get("--sf-brand")).toBe("#FFFFFF");
    expect(lightBlock.get("--sf-radius")).toBe("4px");
  });
});
