import { describe, expect, it } from "vitest";
import {
  commandForKey,
  DEFAULT_HOTKEY,
  FALLBACK_HOTKEY,
  hotkeyRegistry,
  isUsableHotkey,
  parseAccelerator,
  WINDOW_SHORTCUTS,
} from "../src/shortcuts.ts";

const press = (
  key: string,
  mods: Partial<Record<"meta" | "ctrl" | "alt" | "shift", boolean>> = {},
) => ({
  key,
  metaKey: mods.meta === true,
  ctrlKey: mods.ctrl === true,
  altKey: mods.alt === true,
  shiftKey: mods.shift === true,
});

describe("window shortcuts", () => {
  it("map each key press to its command", () => {
    const mac = (key: string, shift = false) =>
      commandForKey(press(key, { meta: true, shift }), true);
    expect(mac("n")).toBe("new-window");
    expect(mac("t")).toBe("new-tab");
    expect(mac("w")).toBe("close-pane");
    expect(mac("d")).toBe("split-right");
    expect(mac("D", true)).toBe("split-down");
    expect(mac("j")).toBe("toggle-chat-terminal");
    expect(mac("p")).toBe("find-file");
    expect(mac("k")).toBe("command-palette");
  });

  it("use Control elsewhere, and never swallow Control+D or Control+C on a Mac terminal", () => {
    expect(commandForKey(press("d", { ctrl: true }), false)).toBe("split-right");
    expect(commandForKey(press("d", { ctrl: true }), true)).toBeUndefined();
    expect(commandForKey(press("c", { ctrl: true }), true)).toBeUndefined();
    expect(commandForKey(press("d"), true)).toBeUndefined();
    expect(commandForKey(press("d", { meta: true, alt: true }), true)).toBeUndefined();
  });

  it("are all valid and distinct", () => {
    const seen = WINDOW_SHORTCUTS.map(({ accelerator }) => {
      const parsed = parseAccelerator(accelerator);
      return parsed && [...parsed.modifiers].sort().join("+") + parsed.key;
    });
    expect(seen).not.toContain(undefined);
    expect(new Set(seen).size).toBe(WINDOW_SHORTCUTS.length);
  });
});

describe("the global hotkey", () => {
  function setup(taken: string[] = []) {
    const held: string[] = [];
    const registry = hotkeyRegistry({
      register: (a) => {
        if (taken.includes(a)) return false;
        held.push(a);
        return true;
      },
      unregister: (a) => void held.splice(held.indexOf(a), 1),
      onPress: () => {},
    });
    return { registry, held };
  }

  it("is Option+Space, or the second choice when that is taken", () => {
    const free = setup();
    expect(free.registry.start()).toEqual({
      ok: true,
      accelerator: DEFAULT_HOTKEY,
      fallback: false,
    });
    const busy = setup([DEFAULT_HOTKEY]);
    expect(busy.registry.start()).toEqual({
      ok: true,
      accelerator: FALLBACK_HOTKEY,
      fallback: true,
    });
    expect(setup([DEFAULT_HOTKEY, FALLBACK_HOTKEY]).registry.start().ok).toBe(false);
  });

  it("keeps the old hotkey when the new one is refused", () => {
    const { registry, held } = setup(["Command+Shift+Space"]);
    registry.start("Control+Space");
    expect(registry.set("Command+Shift+Space").ok).toBe(false);
    expect(registry.set("Space").ok).toBe(false);
    expect(held).toEqual(["Control+Space"]);
    expect(registry.set("Option+F").ok).toBe(true);
    expect(held).toEqual(["Option+F"]);
    registry.stop();
    expect(held).toEqual([]);
  });

  it("needs a modifier other than Shift", () => {
    for (const ok of ["Option+Space", "CommandOrControl+Shift+F", "ctrl+f5"])
      expect(isUsableHotkey(ok), ok).toBe(true);
    for (const bad of ["F", "Shift+F", "Option", "Option+Option+F", "Hyper+F", "constructor+F", ""])
      expect(isUsableHotkey(bad), bad).toBe(false);
  });
});
