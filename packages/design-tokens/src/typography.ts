/**
 * AgentRail typography tokens.
 *
 * Chakra Petch is used for page titles, headings, labels, buttons, and navigation
 * chrome (never body copy). Outfit is used for body copy and supporting UI text.
 * JetBrains Mono is used for code, diffs, IDs, terminal output, and metrics.
 */

export type FontRole = "display" | "sans" | "mono";

export type FontWeight = "400" | "500" | "600" | "700";

export type TypeScaleKey =
  | "largeTitle"
  | "title"
  | "heading"
  | "subheading"
  | "label"
  | "body"
  | "callout"
  | "caption"
  | "mono"
  | "monoSmall"
  | "metric";

export type TypeStyleToken = {
  readonly role: FontRole;
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly fontWeight: FontWeight;
  readonly letterSpacing: number;
  /** Dynamic Type / font scaling ceiling so compact chrome never clips. */
  readonly maxFontSizeMultiplier: number;
};

/** Canonical brand font family names. */
export const fontFamilies = {
  display: "Chakra Petch",
  sans: "Outfit",
  mono: "JetBrains Mono",
} as const;

/** Platform-specific React Native / iOS PostScript font family names by weight. */
export const nativeFontFamilies = {
  displaySemiBold: "ChakraPetch-SemiBold",
  displayBold: "ChakraPetch-Bold",
  sansRegular: "Outfit-Regular",
  sansMedium: "Outfit-Medium",
  sansSemiBold: "Outfit-SemiBold",
  monoRegular: "JetBrainsMono-Regular",
  monoMedium: "JetBrainsMono-Medium",
  monoSemiBold: "JetBrainsMono-SemiBold",
} as const;

/** Web CSS font-family stacks matching `apps/web/src/styles/tokens.css`. */
export const webFontStacks = {
  sans: '"Outfit Variable", "Outfit", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  display:
    '"Chakra Petch", "Outfit Variable", "Outfit", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  mono: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace',
} as const;

export const typeScale: Readonly<Record<TypeScaleKey, TypeStyleToken>> = {
  largeTitle: {
    role: "display",
    fontFamily: nativeFontFamilies.displayBold,
    fontSize: 32,
    lineHeight: 38,
    fontWeight: "700",
    letterSpacing: -0.5,
    maxFontSizeMultiplier: 1.35,
  },
  title: {
    role: "display",
    fontFamily: nativeFontFamilies.displayBold,
    fontSize: 24,
    lineHeight: 30,
    fontWeight: "700",
    letterSpacing: -0.3,
    maxFontSizeMultiplier: 1.4,
  },
  heading: {
    role: "display",
    fontFamily: nativeFontFamilies.displaySemiBold,
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "600",
    letterSpacing: -0.1,
    maxFontSizeMultiplier: 1.45,
  },
  subheading: {
    role: "display",
    fontFamily: nativeFontFamilies.displaySemiBold,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
    letterSpacing: 0.1,
    maxFontSizeMultiplier: 1.5,
  },
  label: {
    role: "display",
    fontFamily: nativeFontFamilies.displaySemiBold,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    letterSpacing: 0.2,
    maxFontSizeMultiplier: 1.5,
  },
  body: {
    role: "sans",
    fontFamily: nativeFontFamilies.sansRegular,
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "400",
    letterSpacing: 0,
    maxFontSizeMultiplier: 2.0,
  },
  callout: {
    role: "sans",
    fontFamily: nativeFontFamilies.sansMedium,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "500",
    letterSpacing: 0,
    maxFontSizeMultiplier: 1.85,
  },
  caption: {
    role: "sans",
    fontFamily: nativeFontFamilies.sansRegular,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "400",
    letterSpacing: 0.1,
    maxFontSizeMultiplier: 1.75,
  },
  mono: {
    role: "mono",
    fontFamily: nativeFontFamilies.monoRegular,
    fontSize: 13,
    lineHeight: 20,
    fontWeight: "400",
    letterSpacing: 0,
    maxFontSizeMultiplier: 1.6,
  },
  monoSmall: {
    role: "mono",
    fontFamily: nativeFontFamilies.monoMedium,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: "500",
    letterSpacing: 0,
    maxFontSizeMultiplier: 1.5,
  },
  metric: {
    role: "mono",
    fontFamily: nativeFontFamilies.monoSemiBold,
    fontSize: 22,
    lineHeight: 26,
    fontWeight: "600",
    letterSpacing: -0.4,
    maxFontSizeMultiplier: 1.3,
  },
};

export const typography = {
  families: fontFamilies,
  nativeFamilies: nativeFontFamilies,
  webStacks: webFontStacks,
  scale: typeScale,
} as const;
