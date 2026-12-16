import {
  type ColorPalette,
  darkColors,
  lightColors,
  radii,
  type SemanticStatusKey,
  shadows,
  spacing,
  type ThemeMode,
  type TypeScaleKey,
  touchTargets,
  typeScale,
} from "@agentrail/design-tokens";
import {
  createContext,
  createElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Platform, StyleSheet, type TextStyle, useColorScheme } from "react-native";
import {
  DEFAULT_MOBILE_PREFERENCES,
  type MobilePreferences,
  mergeMobilePreferences,
  resolveAppearanceMode,
} from "../model/preferences.ts";
import {
  createSecurePreferencesStorage,
  type MobilePreferencesStorage,
} from "../platform/preferences-store.ts";

export type { ColorPalette, SemanticStatusKey, ThemeMode, TypeScaleKey };
export {
  darkColors as darkPalette,
  lightColors as lightPalette,
  radii,
  shadows,
  spacing,
  touchTargets,
  typeScale,
};

export const minTouchTarget =
  Platform.OS === "android" ? touchTargets.androidMinTouchTarget : touchTargets.iosMinTouchTarget;

export const monoFontFamily = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

/**
 * Full AgentRail palette for mobile with backwards-compatible aliases
 * (`background`, `text`, `accentSurface`, `onAccent`, `success`, `warning`, `danger`)
 * mapped directly to `@agentrail/design-tokens`.
 */
export type MobileColors = ColorPalette & {
  readonly background: string;
  readonly text: string;
  readonly accentSurface: string;
  readonly onAccent: string;
  readonly success: string;
  readonly successSurface: string;
  readonly warning: string;
  readonly warningSurface: string;
  readonly danger: string;
  readonly dangerSurface: string;
};

function buildMobileColors(palette: ColorPalette): MobileColors {
  return {
    ...palette,
    background: palette.canvas,
    text: palette.ink,
    accentSurface: palette.status.running.bg,
    onAccent: palette.onPrimary,
    success: palette.status.pass.fg,
    successSurface: palette.status.pass.bg,
    warning: palette.status.waiting.fg,
    warningSurface: palette.status.waiting.bg,
    danger: palette.status.fail.fg,
    dangerSurface: palette.status.fail.bg,
  };
}

export const mobileLightColors: MobileColors = buildMobileColors(lightColors);
export const mobileDarkColors: MobileColors = buildMobileColors(darkColors);

export function typeStyle(key: TypeScaleKey): TextStyle {
  const token = typeScale[key];
  return {
    fontSize: token.fontSize,
    lineHeight: token.lineHeight,
    fontWeight: token.fontWeight,
    letterSpacing: token.letterSpacing,
    ...(token.role === "mono" && monoFontFamily ? { fontFamily: monoFontFamily } : {}),
    ...(key === "metric" || token.role === "mono" ? { fontVariant: ["tabular-nums"] } : {}),
  };
}

/** Dynamic Type scaling props honoring `@agentrail/design-tokens` ceilings. */
export function dynamicTypeProps(key: TypeScaleKey) {
  return {
    allowFontScaling: true,
    maxFontSizeMultiplier: typeScale[key].maxFontSizeMultiplier,
  } as const;
}

export const tabularNums: TextStyle = { fontVariant: ["tabular-nums"] };

export const typography = {
  largeTitle: typeStyle("largeTitle"),
  title: typeStyle("title"),
  heading: typeStyle("heading"),
  subheading: typeStyle("subheading"),
  label: typeStyle("label"),
  body: typeStyle("body"),
  callout: typeStyle("callout"),
  small: typeStyle("caption"),
  caption: typeStyle("caption"),
  mono: typeStyle("mono"),
  monoSmall: typeStyle("monoSmall"),
  metric: typeStyle("metric"),
} as const;

function createBaseStyles(colors: MobileColors, mode: ThemeMode) {
  const cardShadow = mode === "light" ? shadows.native.card : shadows.native.none;
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.canvas },
    content: {
      padding: spacing[16],
      gap: spacing[16],
      width: "100%",
      maxWidth: 720,
      alignSelf: "center",
    },
    largeTitle: { ...typography.largeTitle, color: colors.ink },
    title: { ...typography.largeTitle, color: colors.ink },
    heading: { ...typography.heading, color: colors.ink },
    subheading: { ...typography.subheading, color: colors.ink },
    label: { ...typography.label, color: colors.ink },
    body: { ...typography.body, color: colors.ink },
    callout: { ...typography.callout, color: colors.ink },
    muted: { ...typography.caption, color: colors.muted },
    mono: { ...typography.mono, color: colors.ink },
    metric: { ...typography.metric, color: colors.ink },
    error: { ...typography.callout, color: colors.status.fail.fg },
    card: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: StyleSheet.hairlineWidth > 0 ? 1 : 1,
      borderRadius: radii.mobile.xl,
      padding: spacing[16],
      gap: spacing[12],
      ...cardShadow,
    },
    button: {
      minHeight: minTouchTarget,
      paddingHorizontal: spacing[16],
      paddingVertical: spacing[12],
      borderRadius: radii.mobile.lg,
      alignItems: "center",
      justifyContent: "center",
      flexDirection: "row",
      gap: spacing[8],
    },
    buttonLabel: { ...typography.subheading, color: colors.onPrimary, textAlign: "center" },
    primary: { backgroundColor: colors.primary },
    secondary: {
      backgroundColor: colors.sunken,
      borderWidth: 1,
      borderColor: colors.border,
    },
    secondaryLabel: { ...typography.subheading, color: colors.ink, textAlign: "center" },
    destructive: {
      backgroundColor: colors.status.fail.bg,
      borderWidth: 1,
      borderColor: colors.status.fail.border ?? colors.status.fail.fg,
    },
    destructiveLabel: {
      ...typography.subheading,
      color: colors.status.fail.fg,
      textAlign: "center",
    },
    input: {
      ...typography.body,
      color: colors.ink,
      minHeight: minTouchTarget,
      backgroundColor: colors.sunken,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radii.mobile.lg,
      paddingHorizontal: spacing[12],
      paddingVertical: spacing[8],
    },
    row: { flexDirection: "row", alignItems: "center", gap: spacing[12] },
    grow: { flex: 1 },
    disabled: { opacity: 0.45 },
    pressed: { opacity: 0.78 },
  });
}

const lightThemeBundle = {
  mode: "light" as ThemeMode,
  isDark: false,
  palette: lightColors,
  colors: mobileLightColors,
  styles: createBaseStyles(mobileLightColors, "light"),
};

const darkThemeBundle = {
  mode: "dark" as ThemeMode,
  isDark: true,
  palette: darkColors,
  colors: mobileDarkColors,
  styles: createBaseStyles(mobileDarkColors, "dark"),
};

export type MobileThemeValue = {
  readonly mode: ThemeMode;
  readonly isDark: boolean;
  readonly palette: ColorPalette;
  readonly colors: MobileColors;
  readonly styles: ReturnType<typeof createBaseStyles>;
  readonly preferences: MobilePreferences;
  readonly setPreferences: (patch: Partial<MobilePreferences>) => void;
  readonly minTouchTarget: number;
};

type ThemeContextValue = {
  readonly mode: ThemeMode;
  readonly preferences: MobilePreferences;
  readonly setPreferences: (patch: Partial<MobilePreferences>) => void;
};

const MobileThemeContext = createContext<ThemeContextValue | null>(null);
const defaultPreferencesStorage = createSecurePreferencesStorage();

export function MobileThemeProvider({
  children,
  storage = defaultPreferencesStorage,
  initialPreferences = DEFAULT_MOBILE_PREFERENCES,
}: {
  children: ReactNode;
  storage?: MobilePreferencesStorage;
  initialPreferences?: MobilePreferences;
}) {
  const systemScheme = useColorScheme();
  const [preferences, setPreferencesState] = useState<MobilePreferences>(initialPreferences);

  useEffect(() => {
    let mounted = true;
    void storage.load().then((loaded) => {
      if (mounted) setPreferencesState(loaded);
    });
    return () => {
      mounted = false;
    };
  }, [storage]);

  const setPreferences = useCallback(
    (patch: Partial<MobilePreferences>) => {
      setPreferencesState((current) => {
        const next = mergeMobilePreferences(current, patch);
        void storage.save(next);
        return next;
      });
    },
    [storage],
  );

  const mode = resolveAppearanceMode(preferences.appearance, systemScheme);
  const value = useMemo<ThemeContextValue>(
    () => ({ mode, preferences, setPreferences }),
    [mode, preferences, setPreferences],
  );

  return createElement(MobileThemeContext.Provider, { value }, children);
}

const noopSetPreferences = () => {};

export function useMobileTheme(): MobileThemeValue {
  const context = useContext(MobileThemeContext);
  const systemScheme = useColorScheme();
  const mode: ThemeMode = context
    ? context.mode
    : resolveAppearanceMode(DEFAULT_MOBILE_PREFERENCES.appearance, systemScheme);
  const bundle = mode === "dark" ? darkThemeBundle : lightThemeBundle;
  return {
    ...bundle,
    preferences: context?.preferences ?? DEFAULT_MOBILE_PREFERENCES,
    setPreferences: context?.setPreferences ?? noopSetPreferences,
    minTouchTarget,
  };
}

export function createMobileStyles<T>(create: (colors: MobileColors, mode: ThemeMode) => T) {
  return {
    light: create(mobileLightColors, "light"),
    dark: create(mobileDarkColors, "dark"),
  };
}

export function useMobileStyles<T>(variants: { light: T; dark: T }) {
  const { colors, mode } = useMobileTheme();
  return {
    styles: mode === "dark" ? variants.dark : variants.light,
    colors,
    mode,
  };
}
