/** The two small windows with pages of their own: the menu bar popover and the sign-in sheet. */
import { pathToFileURL } from "node:url";
import { BrowserWindow, screen, type Tray } from "electron";
import { eventChannel } from "../src/bridge.ts";
import { type PopoverModel, popoverBounds } from "../src/tray-popover.ts";
import { pagePreferences } from "./desktop-windows.ts";

const SIZE = { width: 380, height: 560 };
const MAC = process.platform === "darwin";

export function popoverPanel(options: { page: string; preload: string; tray: () => Tray }) {
  let window: BrowserWindow | undefined;
  let hiddenAt = 0;

  function ensure(): BrowserWindow {
    if (window && !window.isDestroyed()) return window;
    const created = new BrowserWindow({
      ...SIZE,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // A panel takes the keyboard without bringing the app's other windows forward.
      ...(MAC
        ? {
            type: "panel",
            transparent: true,
            vibrancy: "popover" as const,
            visualEffectState: "active" as const,
          }
        : { backgroundColor: "#0a0a0a" }),
      webPreferences: pagePreferences(options.preload),
    });
    created.on("blur", () => hide());
    created.on("closed", () => {
      window = undefined;
    });
    void created.loadFile(options.page);
    window = created;
    return created;
  }

  function hide() {
    if (!window?.isVisible()) return;
    hiddenAt = Date.now();
    window.hide();
  }

  return {
    url: pathToFileURL(options.page).href,
    ensure,
    hide,
    toggle() {
      if (window?.isVisible()) {
        hide();
        return;
      }
      // Clicking the menu bar item blurs the popover first; that click means "close".
      if (Date.now() - hiddenAt < 200) return;
      const panel = ensure();
      const item = options.tray().getBounds();
      const { workArea } = screen.getDisplayMatching(item);
      panel.setBounds(popoverBounds(item, workArea, SIZE));
      panel.show();
      panel.focus();
    },
    send(model: PopoverModel) {
      if (window && !window.isDestroyed())
        window.webContents.send(eventChannel("popover.model"), model);
    },
  };
}

/** A sheet on `parent` (on macOS it slides out of its title bar). */
export function signInPanel(options: { page: string; preload: string }) {
  let window: BrowserWindow | undefined;
  return {
    url: pathToFileURL(options.page).href,
    open(parent: BrowserWindow | undefined) {
      if (window) {
        window.focus();
        return;
      }
      window = new BrowserWindow({
        width: 420,
        height: 350,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        title: "Connect to a hosted factory",
        ...(parent ? { parent, modal: true } : {}),
        webPreferences: pagePreferences(options.preload),
      });
      window.on("closed", () => {
        window = undefined;
      });
      void window.loadFile(options.page);
    },
    close: () => window?.close(),
  };
}
