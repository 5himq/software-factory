import {
  type ColorPalette,
  darkColors,
  lightColors,
  parseColorToRgba,
  type RgbaComponents,
} from "./colors.ts";
import { iosMinTouchTarget, motion, radii, shadows } from "./layout.ts";
import {
  fontFamilies,
  nativeFontFamilies,
  type TypeScaleKey,
  typeScale,
  webFontStacks,
} from "./typography.ts";

function formatSwiftDouble(value: number): string {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Expected finite numeric value for Swift token, got ${value}`);
  }
  return value.toFixed(4);
}

function formatSwiftColorLiteral(color: string): string {
  const { r, g, b, a } = parseColorToRgba(color);
  return `ColorComponents(red: ${formatSwiftDouble(r)}, green: ${formatSwiftDouble(g)}, blue: ${formatSwiftDouble(b)}, opacity: ${formatSwiftDouble(a)})`;
}

function formatSwiftAdaptiveColor(name: string, light: string, dark: string): string {
  return [
    `  public static let ${name} = adaptive(`,
    `    light: ${formatSwiftColorLiteral(light)},`,
    `    dark: ${formatSwiftColorLiteral(dark)}`,
    `  )`,
  ].join("\n");
}

function formatSwiftStaticColor(name: string, color: string): string {
  const { r, g, b, a } = parseColorToRgba(color);
  return `  public static let ${name} = Color(red: ${formatSwiftDouble(r)}, green: ${formatSwiftDouble(g)}, blue: ${formatSwiftDouble(b)}, opacity: ${formatSwiftDouble(a)})`;
}

function colorTokenEntries(
  light: ColorPalette,
  dark: ColorPalette,
): ReadonlyArray<readonly [string, string, string]> {
  return [
    ["canvas", light.canvas, dark.canvas],
    ["surface", light.surface, dark.surface],
    ["elevated", light.elevated, dark.elevated],
    ["sunken", light.sunken, dark.sunken],
    ["ink", light.ink, dark.ink],
    ["muted", light.muted, dark.muted],
    ["placeholder", light.placeholder, dark.placeholder],
    ["border", light.border, dark.border],
    ["borderStrong", light.borderStrong, dark.borderStrong],
    ["brand", light.brand, dark.brand],
    ["primary", light.primary, dark.primary],
    ["primaryHover", light.primaryHover, dark.primaryHover],
    ["onPrimary", light.onPrimary, dark.onPrimary],
    ["accent", light.accent, dark.accent],
    ["focus", light.focus, dark.focus],
    ["scrim", light.scrim, dark.scrim],
    ["selectedBg", light.selectedBg, dark.selectedBg],
    ["bannerBg", light.bannerBg, dark.bannerBg],
    ["bannerFg", light.bannerFg, dark.bannerFg],
    ["bannerCtaBg", light.bannerCtaBg, dark.bannerCtaBg],
    ["bannerCtaFg", light.bannerCtaFg, dark.bannerCtaFg],
    ["passFg", light.status.pass.fg, dark.status.pass.fg],
    ["passBg", light.status.pass.bg, dark.status.pass.bg],
    ["passFill", light.status.pass.fill, dark.status.pass.fill],
    ["failFg", light.status.fail.fg, dark.status.fail.fg],
    ["failBg", light.status.fail.bg, dark.status.fail.bg],
    ["failFill", light.status.fail.fill, dark.status.fail.fill],
    [
      "failBorder",
      light.status.fail.border ?? light.status.fail.fill,
      dark.status.fail.border ?? dark.status.fail.fill,
    ],
    ["waitingFg", light.status.waiting.fg, dark.status.waiting.fg],
    ["waitingBg", light.status.waiting.bg, dark.status.waiting.bg],
    ["waitingFill", light.status.waiting.fill, dark.status.waiting.fill],
    [
      "waitingBorder",
      light.status.waiting.border ?? light.status.waiting.fill,
      dark.status.waiting.border ?? dark.status.waiting.fill,
    ],
    ["blockedFg", light.status.blocked.fg, dark.status.blocked.fg],
    ["blockedBg", light.status.blocked.bg, dark.status.blocked.bg],
    ["blockedFill", light.status.blocked.fill, dark.status.blocked.fill],
    [
      "blockedBorder",
      light.status.blocked.border ?? light.status.blocked.fill,
      dark.status.blocked.border ?? dark.status.blocked.fill,
    ],
    ["staleFg", light.status.stale.fg, dark.status.stale.fg],
    ["staleBg", light.status.stale.bg, dark.status.stale.bg],
    ["staleFill", light.status.stale.fill, dark.status.stale.fill],
    ["runningFg", light.status.running.fg, dark.status.running.fg],
    ["runningBg", light.status.running.bg, dark.status.running.bg],
    ["runningFill", light.status.running.fill, dark.status.running.fill],
    ["neutralFg", light.status.neutral.fg, dark.status.neutral.fg],
    ["neutralBg", light.status.neutral.bg, dark.status.neutral.bg],
    ["neutralFill", light.status.neutral.fill, dark.status.neutral.fill],
    ["diffAddBg", light.diff.diffAddBg, dark.diff.diffAddBg],
    ["diffDelBg", light.diff.diffDelBg, dark.diff.diffDelBg],
    ["diffAddFg", light.diff.diffAddFg, dark.diff.diffAddFg],
    ["diffDelFg", light.diff.diffDelFg, dark.diff.diffDelFg],
  ];
}

const TYPE_SCALE_KEYS: readonly TypeScaleKey[] = [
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

function swiftFontWeight(weight: string): string {
  switch (weight) {
    case "400":
      return ".regular";
    case "500":
      return ".medium";
    case "600":
      return ".semibold";
    case "700":
      return ".bold";
    default:
      return ".regular";
  }
}

/**
 * Generates deterministic Swift source (`AgentRailTokens.swift`) defining
 * `AgentRailColors`, `AgentRailTypography`, and `AgentRailRadii` with adaptive
 * Light/Dark `UIColor`/`NSColor` + SwiftUI `Color` helpers for iOS and macOS
 * WidgetKit extensions.
 */
export function generateSwiftTokens(): string {
  const adaptiveColorLines = colorTokenEntries(lightColors, darkColors).map(([name, light, dark]) =>
    formatSwiftAdaptiveColor(name, light, dark),
  );

  const scaleStyleLines = TYPE_SCALE_KEYS.map((key) => {
    const token = typeScale[key];
    return [
      `  public static let ${key} = TextStyle(`,
      `    fontName: "${token.fontFamily}",`,
      `    size: ${token.fontSize},`,
      `    lineHeight: ${token.lineHeight},`,
      `    tracking: ${token.letterSpacing},`,
      `    weight: ${swiftFontWeight(token.fontWeight)},`,
      `    maxFontSizeMultiplier: ${token.maxFontSizeMultiplier}`,
      `  )`,
    ].join("\n");
  });

  const scaleFontHelpers = TYPE_SCALE_KEYS.map(
    (key) => `  public static var ${key}Font: Font { ${key}.font }`,
  );

  return [
    "// AgentRailTokens.swift",
    "// Generated by @agentrail/design-tokens. Do not edit manually.",
    "",
    "import SwiftUI",
    "#if canImport(UIKit)",
    "import UIKit",
    "#elseif canImport(AppKit)",
    "import AppKit",
    "#endif",
    "",
    "public enum AgentRailColors {",
    "  public struct ColorComponents: Sendable, Equatable {",
    "    public let red: Double",
    "    public let green: Double",
    "    public let blue: Double",
    "    public let opacity: Double",
    "",
    "    public init(red: Double, green: Double, blue: Double, opacity: Double = 1.0) {",
    "      self.red = red",
    "      self.green = green",
    "      self.blue = blue",
    "      self.opacity = opacity",
    "    }",
    "  }",
    "",
    "  public static func adaptive(light: ColorComponents, dark: ColorComponents) -> Color {",
    "    #if canImport(UIKit)",
    "    return Color(uiColor: UIColor { traits in",
    "      let c = traits.userInterfaceStyle == .dark ? dark : light",
    "      return UIColor(red: c.red, green: c.green, blue: c.blue, alpha: c.opacity)",
    "    })",
    "    #elseif canImport(AppKit)",
    "    return Color(nsColor: NSColor(name: nil) { appearance in",
    "      let match = appearance.bestMatch(from: [.darkAqua, .aqua])",
    "      let c = match == .darkAqua ? dark : light",
    "      return NSColor(srgbRed: c.red, green: c.green, blue: c.blue, alpha: c.opacity)",
    "    })",
    "    #else",
    "    return Color(red: light.red, green: light.green, blue: light.blue, opacity: light.opacity)",
    "    #endif",
    "  }",
    "",
    formatSwiftStaticColor("brandTile", lightColors.brandTile),
    "",
    ...adaptiveColorLines,
    "}",
    "",
    "public enum AgentRailTypography {",
    `  public static let displayFamily = "${fontFamilies.display}"`,
    `  public static let sansFamily = "${fontFamilies.sans}"`,
    `  public static let monoFamily = "${fontFamilies.mono}"`,
    "",
    `  public static let displaySemiBold = "${nativeFontFamilies.displaySemiBold}"`,
    `  public static let displayBold = "${nativeFontFamilies.displayBold}"`,
    `  public static let sansRegular = "${nativeFontFamilies.sansRegular}"`,
    `  public static let sansMedium = "${nativeFontFamilies.sansMedium}"`,
    `  public static let sansSemiBold = "${nativeFontFamilies.sansSemiBold}"`,
    `  public static let monoRegular = "${nativeFontFamilies.monoRegular}"`,
    `  public static let monoMedium = "${nativeFontFamilies.monoMedium}"`,
    `  public static let monoSemiBold = "${nativeFontFamilies.monoSemiBold}"`,
    "",
    "  public struct TextStyle: Sendable {",
    "    public let fontName: String",
    "    public let size: CGFloat",
    "    public let lineHeight: CGFloat",
    "    public let tracking: CGFloat",
    "    public let weight: Font.Weight",
    "    public let maxFontSizeMultiplier: CGFloat",
    "",
    "    public var font: Font {",
    "      Font.custom(fontName, size: size)",
    "    }",
    "  }",
    "",
    ...scaleStyleLines,
    "",
    ...scaleFontHelpers,
    "}",
    "",
    "public enum AgentRailRadii {",
    `  public static let webSm: CGFloat = ${radii.web.sm}`,
    `  public static let webMd: CGFloat = ${radii.web.md}`,
    `  public static let webLg: CGFloat = ${radii.web.lg}`,
    "",
    `  public static let mobileSm: CGFloat = ${radii.mobile.sm}`,
    `  public static let mobileMd: CGFloat = ${radii.mobile.md}`,
    `  public static let mobileLg: CGFloat = ${radii.mobile.lg}`,
    `  public static let mobileXl: CGFloat = ${radii.mobile.xl}`,
    `  public static let mobilePill: CGFloat = ${radii.mobile.pill}`,
    "",
    `  public static let widgetContainer: CGFloat = ${radii.widget.container}`,
    `  public static let widgetTile: CGFloat = ${radii.widget.tile}`,
    `  public static let iosMinTouchTarget: CGFloat = ${iosMinTouchTarget}`,
    "}",
    "",
  ].join("\n");
}

function cssPaletteBlock(palette: ColorPalette, mode: "light" | "dark"): readonly string[] {
  const shadow = mode === "light" ? shadows.web.light.card : shadows.web.dark.card;
  return [
    `  --sf-surface: ${palette.surface};`,
    `  --sf-tray: ${palette.canvas};`,
    `  --sf-elevated: ${palette.elevated};`,
    `  --sf-sunken: ${palette.sunken};`,
    `  --sf-ink: ${palette.ink};`,
    `  --sf-muted: ${palette.muted};`,
    `  --sf-placeholder: ${palette.placeholder};`,
    `  --sf-border: ${palette.border};`,
    `  --sf-border-strong: ${palette.borderStrong};`,
    `  --sf-accent: ${palette.accent};`,
    `  --sf-focus: ${palette.focus};`,
    `  --sf-scrim: ${palette.scrim};`,
    `  --sf-shadow: ${shadow};`,
    `  --sf-brand: ${palette.brand};`,
    `  --sf-brand-tile: ${palette.brandTile};`,
    `  --sf-primary: ${palette.primary};`,
    `  --sf-primary-hover: ${palette.primaryHover};`,
    `  --sf-on-primary: ${palette.onPrimary};`,
    `  --sf-banner-bg: ${palette.bannerBg};`,
    `  --sf-banner-fg: ${palette.bannerFg};`,
    `  --sf-banner-cta-bg: ${palette.bannerCtaBg};`,
    `  --sf-banner-cta-fg: ${palette.bannerCtaFg};`,
    `  --sf-pass-fg: ${palette.status.pass.fg};`,
    `  --sf-pass-bg: ${palette.status.pass.bg};`,
    `  --sf-pass-fill: ${palette.status.pass.fill};`,
    `  --sf-fail-fg: ${palette.status.fail.fg};`,
    `  --sf-fail-bg: ${palette.status.fail.bg};`,
    `  --sf-fail-fill: ${palette.status.fail.fill};`,
    `  --sf-fail-border: ${palette.status.fail.border ?? palette.status.fail.fill};`,
    `  --sf-waiting-fg: ${palette.status.waiting.fg};`,
    `  --sf-waiting-bg: ${palette.status.waiting.bg};`,
    `  --sf-waiting-fill: ${palette.status.waiting.fill};`,
    `  --sf-waiting-border: ${palette.status.waiting.border ?? palette.status.waiting.fill};`,
    `  --sf-blocked-fg: ${palette.status.blocked.fg};`,
    `  --sf-blocked-bg: ${palette.status.blocked.bg};`,
    `  --sf-blocked-fill: ${palette.status.blocked.fill};`,
    `  --sf-blocked-border: ${palette.status.blocked.border ?? palette.status.blocked.fill};`,
    `  --sf-stale-fg: ${palette.status.stale.fg};`,
    `  --sf-stale-bg: ${palette.status.stale.bg};`,
    `  --sf-stale-fill: ${palette.status.stale.fill};`,
    `  --sf-running-fg: ${palette.status.running.fg};`,
    `  --sf-running-bg: ${palette.status.running.bg};`,
    `  --sf-running-fill: ${palette.status.running.fill};`,
    `  --sf-neutral-fg: ${palette.status.neutral.fg};`,
    `  --sf-neutral-bg: ${palette.status.neutral.bg};`,
    `  --sf-neutral-fill: ${palette.status.neutral.fill};`,
    `  --sf-diff-add-bg: ${palette.diff.diffAddBg};`,
    `  --sf-diff-del-bg: ${palette.diff.diffDelBg};`,
    `  --sf-diff-add-fg: ${palette.diff.diffAddFg};`,
    `  --sf-diff-del-fg: ${palette.diff.diffDelFg};`,
    `  --sf-selected-bg: ${palette.selectedBg};`,
  ];
}

/**
 * Generates CSS custom properties matching `apps/web/src/styles/tokens.css`
 * for both `:root` (light) and `:root[data-theme="dark"]` (dark).
 */
export function generateCssCustomProperties(): string {
  return [
    "/* Generated by @agentrail/design-tokens. */",
    ":root {",
    "  color-scheme: light;",
    `  --sf-font: ${webFontStacks.sans};`,
    `  --sf-display: ${webFontStacks.display};`,
    `  --sf-mono: ${webFontStacks.mono};`,
    `  --sf-radius: ${radii.web.md}px;`,
    `  --sf-radius-sm: ${radii.web.sm}px;`,
    `  --sf-radius-lg: ${radii.web.lg}px;`,
    `  --sf-ease: ${motion.easing};`,
    `  --sf-duration-fast: ${motion.fast}ms;`,
    `  --sf-duration-normal: ${motion.normal}ms;`,
    `  --sf-duration-slow: ${motion.slow}ms;`,
    ...cssPaletteBlock(lightColors, "light"),
    "}",
    "",
    ':root[data-theme="dark"] {',
    "  color-scheme: dark;",
    ...cssPaletteBlock(darkColors, "dark"),
    "}",
    "",
  ].join("\n");
}

function linearizeSrgbChannel(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

/**
 * Alpha-composites a foreground RGBA color over an opaque background RGBA color
 * using standard Porter-Duff `source-over` blending.
 */
export function compositeRgba(fg: RgbaComponents, bg: RgbaComponents): RgbaComponents {
  const outAlpha = fg.a + bg.a * (1 - fg.a);
  if (outAlpha === 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / outAlpha,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / outAlpha,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / outAlpha,
    a: outAlpha,
  };
}

/**
 * Computes WCAG 2.1 relative luminance in `[0, 1]` for an opaque sRGB color.
 */
export function relativeLuminance(color: string | RgbaComponents): number {
  const rgba = typeof color === "string" ? parseColorToRgba(color) : color;
  const r = linearizeSrgbChannel(rgba.r);
  const g = linearizeSrgbChannel(rgba.g);
  const b = linearizeSrgbChannel(rgba.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Computes the WCAG 2.1 contrast ratio (in `[1, 21]`) between a foreground color
 * and a background color. Supports `#hex` and `rgb()`/`rgba()` inputs; when the
 * background is translucent, it is composited over `backdrop` (default `#000000`).
 */
export function contrastRatio(hexFg: string, hexBg: string, backdrop = "#000000"): number {
  const rawFg = parseColorToRgba(hexFg);
  const rawBg = parseColorToRgba(hexBg);
  const opaqueBackdrop = parseColorToRgba(backdrop);

  const resolvedBg = rawBg.a < 1 ? compositeRgba(rawBg, opaqueBackdrop) : rawBg;
  const resolvedFg = rawFg.a < 1 ? compositeRgba(rawFg, resolvedBg) : rawFg;

  const lFg = relativeLuminance(resolvedFg);
  const lBg = relativeLuminance(resolvedBg);
  const lighter = Math.max(lFg, lBg);
  const darker = Math.min(lFg, lBg);
  return (lighter + 0.05) / (darker + 0.05);
}
