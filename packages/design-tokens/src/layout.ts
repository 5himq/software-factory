/**
 * AgentRail spacing, corner radii, touch targets, elevation shadows, and motion tokens.
 */

export const spacingScale = [0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40] as const;

export type SpacingValue = (typeof spacingScale)[number];

export const spacing = {
  0: 0,
  2: 2,
  4: 4,
  6: 6,
  8: 8,
  12: 12,
  16: 16,
  20: 20,
  24: 24,
  32: 32,
  40: 40,
} as const satisfies Record<SpacingValue, SpacingValue>;

export const radii = {
  web: {
    sm: 3,
    md: 4,
    lg: 6,
  },
  mobile: {
    sm: 6,
    md: 8,
    lg: 12,
    xl: 16,
    pill: 9999,
  },
  widget: {
    container: 20,
    tile: 12,
  },
} as const;

/** Minimum accessible touch target sizes (pt/dp) per Apple HIG and Material guidelines. */
export const iosMinTouchTarget = 44;
export const androidMinTouchTarget = 48;

export const touchTargets = {
  iosMinTouchTarget,
  androidMinTouchTarget,
} as const;

export type NativeShadowToken = {
  readonly shadowColor: string;
  readonly shadowOffset: { readonly width: number; readonly height: number };
  readonly shadowOpacity: number;
  readonly shadowRadius: number;
  readonly elevation: number;
};

export const shadows = {
  web: {
    light: {
      card: "0 0 0 1px #E2E6EB, 0 1px 2px rgba(16, 26, 56, 0.04)",
      popover:
        "0 0 0 1px rgba(16, 26, 56, 0.08), 0 18px 40px -12px rgba(16, 26, 56, 0.2), 0 4px 12px -4px rgba(16, 26, 56, 0.08)",
    },
    dark: {
      card: "0 0 0 1px #262626",
      popover: "0 0 0 1px rgba(255, 255, 255, 0.08), 0 18px 40px -12px rgba(0, 0, 0, 0.7)",
    },
  },
  native: {
    none: {
      shadowColor: "#000000",
      shadowOffset: { width: 0, height: 0 },
      shadowOpacity: 0,
      shadowRadius: 0,
      elevation: 0,
    },
    card: {
      shadowColor: "#101A38",
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: 0.06,
      shadowRadius: 3,
      elevation: 1,
    },
    popover: {
      shadowColor: "#101A38",
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 0.18,
      shadowRadius: 20,
      elevation: 8,
    },
  } satisfies Record<"none" | "card" | "popover", NativeShadowToken>,
} as const;

export const motion = {
  fast: 120,
  normal: 200,
  slow: 320,
  easing: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;
