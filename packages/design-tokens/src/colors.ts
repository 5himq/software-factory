/**
 * AgentRail brand color tokens — single source of truth mirrored from
 * `apps/web/src/styles/tokens.css`.
 *
 * Brand identity: Ink Navy actions on Page Fog and Clear White surfaces in
 * light mode; True Black surfaces in dark mode. Color is reserved for semantic
 * state (Signal Green, Amber, Alert Red, Info Navy, Stale Purple).
 */

export type ThemeMode = "light" | "dark";

export type SemanticStatusKey =
  | "pass"
  | "fail"
  | "waiting"
  | "blocked"
  | "stale"
  | "running"
  | "neutral";

export type SemanticStatusColors = {
  readonly fg: string;
  readonly bg: string;
  readonly fill: string;
  readonly border?: string;
};

export type StatusPalette = {
  readonly [K in SemanticStatusKey]: SemanticStatusColors;
};

export type DiffColors = {
  readonly diffAddBg: string;
  readonly diffDelBg: string;
  readonly diffAddFg: string;
  readonly diffDelFg: string;
};

export type ColorPalette = {
  // Brand neutrals
  readonly canvas: string;
  readonly surface: string;
  readonly elevated: string;
  readonly sunken: string;
  readonly ink: string;
  readonly muted: string;
  readonly placeholder: string;
  readonly border: string;
  readonly borderStrong: string;

  // Brand actions & chrome
  readonly brand: string;
  readonly primary: string;
  readonly primaryHover: string;
  readonly onPrimary: string;
  readonly accent: string;
  readonly focus: string;
  readonly scrim: string;
  readonly selectedBg: string;
  readonly brandTile: string;

  // Banner
  readonly bannerBg: string;
  readonly bannerFg: string;
  readonly bannerCtaBg: string;
  readonly bannerCtaFg: string;

  // Semantic states
  readonly status: StatusPalette;

  // Diffs
  readonly diff: DiffColors;
};

export type TerminalPalette = {
  readonly background: string;
  readonly foreground: string;
  readonly cursor: string;
  readonly cursorAccent: string;
  readonly selectionBackground: string;
  readonly selectionForeground: string;
  readonly black: string;
  readonly red: string;
  readonly green: string;
  readonly yellow: string;
  readonly blue: string;
  readonly magenta: string;
  readonly cyan: string;
  readonly white: string;
  readonly brightBlack: string;
  readonly brightRed: string;
  readonly brightGreen: string;
  readonly brightYellow: string;
  readonly brightBlue: string;
  readonly brightMagenta: string;
  readonly brightCyan: string;
  readonly brightWhite: string;
};

export type RgbaComponents = {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
};

/** Deep navy tile background shared by app icons and WidgetKit tiles. */
export const brandTileColor = "#050D24";

export const lightColors: ColorPalette = {
  canvas: "#F4F6F8",
  surface: "#FFFFFF",
  elevated: "#FFFFFF",
  sunken: "#EEF1F4",
  ink: "#0F1419",
  muted: "#52606D",
  placeholder: "#7B8794",
  border: "#E2E6EB",
  borderStrong: "#C5CCD6",

  brand: "#101A38",
  primary: "#101A38",
  primaryHover: "#243556",
  onPrimary: "#FFFFFF",
  accent: "#3D5A99",
  focus: "rgba(16, 26, 56, 0.5)",
  scrim: "rgba(16, 26, 56, 0.48)",
  selectedBg: "rgba(61, 90, 153, 0.08)",
  brandTile: brandTileColor,

  bannerBg: "#101A38",
  bannerFg: "#FFFFFF",
  bannerCtaBg: "#FFFFFF",
  bannerCtaFg: "#101A38",

  status: {
    pass: {
      fg: "#277350",
      bg: "#E8F4EE",
      fill: "#3F9D6E",
    },
    fail: {
      fg: "#C23838",
      bg: "#FDECEC",
      fill: "#EB5757",
      border: "rgba(235, 87, 87, 0.35)",
    },
    waiting: {
      fg: "#875E00",
      bg: "#FFF5D6",
      fill: "#FEB800",
      border: "rgba(254, 184, 0, 0.5)",
    },
    blocked: {
      fg: "#C23838",
      bg: "#FDECEC",
      fill: "#EB5757",
      border: "rgba(235, 87, 87, 0.35)",
    },
    stale: {
      fg: "#6D4AB8",
      bg: "#F3EFFB",
      fill: "#6D4AB8",
    },
    running: {
      fg: "#3D5A99",
      bg: "#EDF1F8",
      fill: "#3D5A99",
    },
    neutral: {
      fg: "#52606D",
      bg: "#EEF1F4",
      fill: "#7B8794",
    },
  },

  diff: {
    diffAddBg: "#E8F4EE",
    diffDelBg: "#FDECEC",
    diffAddFg: "#277350",
    diffDelFg: "#C23838",
  },
};

export const darkColors: ColorPalette = {
  canvas: "#000000",
  surface: "#0A0A0A",
  elevated: "#121212",
  sunken: "#141414",
  ink: "#EDEDED",
  muted: "#A1A1A1",
  placeholder: "#7A7A7A",
  border: "#262626",
  borderStrong: "#404040",

  brand: "#FFFFFF",
  primary: "#C5D0E4",
  primaryHover: "#DCE3F0",
  onPrimary: "#0A1128",
  accent: "#9FB0CF",
  focus: "rgba(107, 131, 176, 0.85)",
  scrim: "rgba(0, 0, 0, 0.72)",
  selectedBg: "rgba(159, 176, 207, 0.08)",
  brandTile: brandTileColor,

  bannerBg: "#101A38",
  bannerFg: "#EDEDED",
  bannerCtaBg: "#C5D0E4",
  bannerCtaFg: "#0A1128",

  status: {
    pass: {
      fg: "#4FB383",
      bg: "rgba(63, 157, 110, 0.14)",
      fill: "#3F9D6E",
    },
    fail: {
      fg: "#F06A6A",
      bg: "rgba(235, 87, 87, 0.14)",
      fill: "#EB5757",
      border: "rgba(235, 87, 87, 0.35)",
    },
    waiting: {
      fg: "#FEB800",
      bg: "rgba(254, 184, 0, 0.12)",
      fill: "#FEB800",
      border: "rgba(254, 184, 0, 0.35)",
    },
    blocked: {
      fg: "#F06A6A",
      bg: "rgba(235, 87, 87, 0.14)",
      fill: "#EB5757",
      border: "rgba(235, 87, 87, 0.35)",
    },
    stale: {
      fg: "#B89CF0",
      bg: "rgba(184, 156, 240, 0.14)",
      fill: "#B89CF0",
    },
    running: {
      fg: "#9FB0CF",
      bg: "rgba(159, 176, 207, 0.14)",
      fill: "#9FB0CF",
    },
    neutral: {
      fg: "#A1A1A1",
      bg: "#1A1A1A",
      fill: "#7A7A7A",
    },
  },

  diff: {
    diffAddBg: "rgba(63, 157, 110, 0.14)",
    diffDelBg: "rgba(235, 87, 87, 0.14)",
    diffAddFg: "#4FB383",
    diffDelFg: "#F06A6A",
  },
};

export const colors: Readonly<Record<ThemeMode, ColorPalette>> = {
  light: lightColors,
  dark: darkColors,
};

/**
 * AgentRail Light — high-contrast 16-color ANSI terminal palette on Clear White,
 * calibrated for `xterm.js` and mobile terminal surfaces.
 */
export const terminalLight: TerminalPalette = {
  background: "#FFFFFF",
  foreground: "#0F1419",
  cursor: "#101A38",
  cursorAccent: "#FFFFFF",
  selectionBackground: "#DCE3F0",
  selectionForeground: "#0F1419",
  black: "#0F1419",
  red: "#C23838",
  green: "#277350",
  yellow: "#875E00",
  blue: "#3D5A99",
  magenta: "#6D4AB8",
  cyan: "#0E6B74",
  white: "#D5DCE4",
  brightBlack: "#52606D",
  brightRed: "#A62626",
  brightGreen: "#1E5E40",
  brightYellow: "#6E4B00",
  brightBlue: "#243556",
  brightMagenta: "#553599",
  brightCyan: "#0A545C",
  brightWhite: "#F4F6F8",
};

/**
 * AgentRail True Black Dark — crisp 16-color ANSI terminal palette on `#000000`,
 * calibrated for `xterm.js` and OLED mobile terminal surfaces.
 */
export const terminalDark: TerminalPalette = {
  background: "#000000",
  foreground: "#EDEDED",
  cursor: "#C5D0E4",
  cursorAccent: "#0A1128",
  selectionBackground: "#243556",
  selectionForeground: "#EDEDED",
  black: "#141414",
  red: "#F06A6A",
  green: "#4FB383",
  yellow: "#FEB800",
  blue: "#9FB0CF",
  magenta: "#B89CF0",
  cyan: "#5BC4D0",
  white: "#EDEDED",
  brightBlack: "#7A7A7A",
  brightRed: "#FF8E8E",
  brightGreen: "#7AD0A6",
  brightYellow: "#FFD154",
  brightBlue: "#C5D0E4",
  brightMagenta: "#D3C0F8",
  brightCyan: "#8EE0E8",
  brightWhite: "#FFFFFF",
};

export const terminalPalettes: Readonly<Record<ThemeMode, TerminalPalette>> = {
  light: terminalLight,
  dark: terminalDark,
};

/**
 * Converts a `#RGB`, `#RGBA`, `#RRGGBB`, or `#RRGGBBAA` hex string into
 * normalized `[0, 1]` RGBA components suitable for SwiftUI
 * `Color(red:green:blue:opacity:)`.
 */
export function hexToRgbaComponents(hex: string): RgbaComponents {
  const trimmed = hex.trim();
  if (!trimmed.startsWith("#")) {
    throw new RangeError(`Expected hex color starting with "#", got "${hex}"`);
  }
  const body = trimmed.slice(1);
  if (!/^[0-9a-fA-F]+$/.test(body)) {
    throw new RangeError(`Invalid hex color "${hex}"`);
  }

  let rHex: string;
  let gHex: string;
  let bHex: string;
  let aHex: string;

  if (body.length === 3 || body.length === 4) {
    const c0 = body.charAt(0);
    const c1 = body.charAt(1);
    const c2 = body.charAt(2);
    const c3 = body.length === 4 ? body.charAt(3) : "f";
    rHex = c0 + c0;
    gHex = c1 + c1;
    bHex = c2 + c2;
    aHex = c3 + c3;
  } else if (body.length === 6 || body.length === 8) {
    rHex = body.slice(0, 2);
    gHex = body.slice(2, 4);
    bHex = body.slice(4, 6);
    aHex = body.length === 8 ? body.slice(6, 8) : "ff";
  } else {
    throw new RangeError(`Unsupported hex color length (${body.length}) in "${hex}"`);
  }

  return {
    r: Number.parseInt(rHex, 16) / 255,
    g: Number.parseInt(gHex, 16) / 255,
    b: Number.parseInt(bHex, 16) / 255,
    a: Number.parseInt(aHex, 16) / 255,
  };
}

const RGBA_PATTERN =
  /^rgba?\(\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)(?:\s*,\s*([0-9]+(?:\.[0-9]+)?))?\s*\)$/i;

/**
 * Parses either a hex color (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`) or a
 * CSS `rgb(...)` / `rgba(...)` string into normalized `[0, 1]` RGBA components.
 */
export function parseColorToRgba(color: string): RgbaComponents {
  const trimmed = color.trim();
  if (trimmed.startsWith("#")) {
    return hexToRgbaComponents(trimmed);
  }
  const match = RGBA_PATTERN.exec(trimmed);
  if (!match) {
    throw new RangeError(`Unsupported color format "${color}"`);
  }
  const rRaw = Number(match[1]);
  const gRaw = Number(match[2]);
  const bRaw = Number(match[3]);
  const aRaw = match[4] !== undefined ? Number(match[4]) : 1;

  if (
    !Number.isFinite(rRaw) ||
    !Number.isFinite(gRaw) ||
    !Number.isFinite(bRaw) ||
    !Number.isFinite(aRaw) ||
    rRaw < 0 ||
    rRaw > 255 ||
    gRaw < 0 ||
    gRaw > 255 ||
    bRaw < 0 ||
    bRaw > 255 ||
    aRaw < 0 ||
    aRaw > 1
  ) {
    throw new RangeError(`Color channels out of range in "${color}"`);
  }

  return {
    r: rRaw / 255,
    g: gRaw / 255,
    b: bRaw / 255,
    a: aRaw,
  };
}
