/**
 * Keyboard shortcuts: the one global hotkey (works while another app is in front) and the map of
 * shortcuts inside a window. Accelerators use the shell's syntax, such as "CommandOrControl+T".
 */

export type WindowCommand =
  | "new-window"
  | "new-tab"
  | "close-pane"
  | "split-right"
  | "split-down"
  | "toggle-chat-terminal"
  | "find-file"
  | "command-palette";

export type WindowShortcut = { command: WindowCommand; accelerator: string; label: string };

export const WINDOW_SHORTCUTS: readonly WindowShortcut[] = [
  { command: "new-window", accelerator: "CommandOrControl+N", label: "New Workspace Window" },
  { command: "new-tab", accelerator: "CommandOrControl+T", label: "New Terminal" },
  { command: "close-pane", accelerator: "CommandOrControl+W", label: "Close Pane" },
  { command: "split-right", accelerator: "CommandOrControl+D", label: "Split Right" },
  { command: "split-down", accelerator: "CommandOrControl+Shift+D", label: "Split Down" },
  {
    command: "toggle-chat-terminal",
    accelerator: "CommandOrControl+J",
    label: "Toggle Chat / Terminal",
  },
  { command: "find-file", accelerator: "CommandOrControl+P", label: "Go to File…" },
  { command: "command-palette", accelerator: "CommandOrControl+K", label: "Command Palette…" },
];

/** `⌥Space` first. Another app or an input method may hold it, so there is a second choice. */
export const DEFAULT_HOTKEY = "Option+Space";
export const FALLBACK_HOTKEY = "CommandOrControl+Shift+F";

const MODIFIERS: Record<string, "command" | "control" | "commandorcontrol" | "option" | "shift"> = {
  command: "command",
  cmd: "command",
  super: "command",
  meta: "command",
  control: "control",
  ctrl: "control",
  commandorcontrol: "commandorcontrol",
  cmdorctrl: "commandorcontrol",
  option: "option",
  alt: "option",
  shift: "shift",
};
const NAMED_KEY =
  /^(?:space|tab|enter|return|escape|up|down|left|right|home|end|pageup|pagedown|f(?:[1-9]|1\d|2[0-4]))$/;

export type Accelerator = { modifiers: ReadonlySet<string>; key: string };

/** Reads an accelerator, or undefined when it has no key or repeats a modifier. */
export function parseAccelerator(text: string): Accelerator | undefined {
  const parts = text.split("+").map((p) => p.trim().toLowerCase());
  const key = parts.pop() ?? "";
  if (!(/^[a-z0-9,./;'[\]\\`=-]$/.test(key) || NAMED_KEY.test(key))) return;
  const modifiers = new Set<string>();
  for (const part of parts) {
    const modifier = Object.hasOwn(MODIFIERS, part) ? MODIFIERS[part] : undefined;
    if (!modifier || modifiers.has(modifier)) return;
    modifiers.add(modifier);
  }
  return { modifiers, key: key === "return" ? "enter" : key };
}

/**
 * A hotkey other apps can live with: it needs a modifier besides Shift, or every press of that
 * key on this Mac would come to us.
 */
export function isUsableHotkey(text: string): boolean {
  const parsed = parseAccelerator(text);
  return parsed !== undefined && [...parsed.modifiers].some((m) => m !== "shift");
}

export type KeyPress = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};

/** The window command a key press asks for. `mac` decides what CommandOrControl means. */
export function commandForKey(press: KeyPress, mac: boolean): WindowCommand | undefined {
  const key = press.key === " " ? "space" : press.key.toLowerCase();
  return WINDOW_SHORTCUTS.find(({ accelerator }) => {
    const parsed = parseAccelerator(accelerator);
    if (parsed?.key !== key) return false;
    const { modifiers } = parsed;
    const main = modifiers.has("commandorcontrol");
    return (
      press.metaKey === (modifiers.has("command") || (main && mac)) &&
      press.ctrlKey === (modifiers.has("control") || (main && !mac)) &&
      press.altKey === modifiers.has("option") &&
      press.shiftKey === modifiers.has("shift")
    );
  })?.command;
}

export type HotkeyStatus =
  | { ok: true; accelerator: string; fallback: boolean }
  | { ok: false; error: string };

/**
 * Holds one global hotkey. Changing it registers the new one before giving up the old one, so a
 * refused change leaves the user with the hotkey they had.
 */
export function hotkeyRegistry(options: {
  /** False when another app holds it. */
  register(accelerator: string, onPress: () => void): boolean;
  unregister(accelerator: string): void;
  onPress(): void;
}) {
  let current: string | undefined;

  function set(accelerator: string): HotkeyStatus {
    if (!isUsableHotkey(accelerator))
      return { ok: false, error: "Use a key with Command, Control or Option" };
    if (accelerator === current) return { ok: true, accelerator, fallback: false };
    if (!options.register(accelerator, options.onPress))
      return { ok: false, error: `${accelerator} is taken by another app` };
    if (current) options.unregister(current);
    current = accelerator;
    return { ok: true, accelerator, fallback: false };
  }

  return {
    get current(): string | undefined {
      return current;
    },
    set,
    /** The configured hotkey at launch, else the default, else the second choice. */
    start(configured?: string): HotkeyStatus {
      let last: HotkeyStatus = { ok: false, error: "no hotkey" };
      for (const [i, accelerator] of [
        ...new Set([configured ?? DEFAULT_HOTKEY, DEFAULT_HOTKEY, FALLBACK_HOTKEY]),
      ].entries()) {
        last = set(accelerator);
        if (last.ok) return { ...last, fallback: i > 0 };
      }
      return last;
    },
    stop() {
      if (current) options.unregister(current);
      current = undefined;
    },
  };
}

export type HotkeyRegistry = ReturnType<typeof hotkeyRegistry>;
