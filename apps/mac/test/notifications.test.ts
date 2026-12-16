import type { DaemonPtySessionView, InboxItem } from "@agentrail/contracts";
import { describe, expect, it } from "vitest";
import {
  type FrontmostPolicy,
  notificationManager,
  notificationPath,
  notificationRouter,
  type PostedNotification,
  type SavedTarget,
  SNOOZE_MS,
  safePath,
  sessionNotice,
  sessionTracker,
} from "../src/notifications.ts";
import { type Notice, noticeFor } from "../src/present.ts";

const notice = (path: string, title = "Approval needed"): Notice => ({
  title,
  subtitle: "",
  body: "",
  path,
});

function setup(saved?: unknown) {
  const events: string[] = [];
  const saves: SavedTarget[] = [];
  let t = 1000;
  const router = notificationRouter({
    show: (n) => events.push(`show ${n.path}`),
    clearDelivered: () => events.push("clear"),
    open: (p) => events.push(`open ${p}`),
    save: (s) => saves.push(s),
    saved,
    now: () => t++,
  });
  return { router, events, saves };
}

describe("notificationRouter", () => {
  it("keeps one notification at a time: it clears the delivered ones before each post", () => {
    const { router, events } = setup();
    router.post(notice("/runs/r_a1"));
    router.post(notice("/runs/r_b2"));
    expect(events).toEqual(["clear", "show /runs/r_a1", "clear", "show /runs/r_b2"]);
  });

  it("a click opens the latest notification's run", () => {
    const { router, events } = setup();
    router.post(notice("/runs/r_a1"));
    router.post(notice("/runs/r_b2?tab=gates"));
    events.length = 0;
    expect(router.clicked()).toBe("/runs/r_b2?tab=gates");
    expect(events).toEqual(["open /runs/r_b2?tab=gates"]);
    expect(router.clicks).toBe(1);
  });

  it("a summary of several items opens the inbox", () => {
    const item = (id: string) =>
      ({ kind: "approval", title: `t ${id}`, why: "w", run: { id } }) as unknown as InboxItem;
    const { router } = setup();
    router.post(noticeFor([item("r_x1"), item("r_x2")]) as Notice);
    expect(router.clicked()).toBe("/");
    router.post(noticeFor([item("r_x3")]) as Notice);
    expect(router.clicked()).toBe("/runs/r_x3");
  });

  it("a click with nothing posted opens the inbox", () => {
    const { router, events } = setup();
    expect(router.clicked()).toBe("/");
    expect(events).toEqual(["open /"]);
  });

  it("saves the target, and a relaunched app opens what the saved one was about", () => {
    const first = setup();
    first.router.post(notice("/runs/r_a1"));
    expect(first.saves).toEqual([{ path: "/runs/r_a1", at: 1000 }]);
    const relaunched = setup(JSON.parse(JSON.stringify(first.saves[0])));
    expect(relaunched.router.target).toEqual({ path: "/runs/r_a1", at: 1000 });
    expect(relaunched.router.clicked()).toBe("/runs/r_a1");
  });

  it("ignores a saved target that isn't a path of ours", () => {
    for (const saved of [
      undefined,
      null,
      "x",
      { path: "https://evil.example/", at: 1 },
      { path: "//evil.example/x", at: 1 },
      { path: "/runs/../settings", at: 1 },
      { path: "/runs/r_a1", at: "yesterday" },
      { path: "/connections", at: 1 },
    ]) {
      const { router } = setup(saved);
      expect(router.target, JSON.stringify(saved)).toBeUndefined();
      expect(router.clicked()).toBe("/");
    }
  });

  it("a notice with a path that isn't ours opens the inbox instead", () => {
    const { router } = setup();
    router.post(notice("https://evil.example/"));
    expect(router.clicked()).toBe("/");
  });
});

describe("safePath", () => {
  it("accepts the inbox and run pages, as deep links give them", () => {
    expect(safePath("/")).toBe("/");
    expect(safePath("/runs/r_demo921")).toBe("/runs/r_demo921");
    expect(safePath("/runs/r_demo921?tab=gates")).toBe("/runs/r_demo921?tab=gates");
  });

  it("refuses anything else", () => {
    for (const p of ["", "runs/r_1", "/runs/r_1?tab=nope", "/runs/x", "/runs/r_1/x", 7, null])
      expect(safePath(p), String(p)).toBeUndefined();
  });
});

describe("notificationManager", () => {
  function desk(options: { saved?: unknown; frontmost?: FrontmostPolicy; focused?: boolean } = {}) {
    const events: string[] = [];
    const timers = new Set<{ fn: () => void; at: number }>();
    const clock = { now: 1_000_000 };
    let kept: PostedNotification[] = [];
    const manager = notificationManager({
      show: (n) => events.push(`show ${n.id} ${n.notice.path}`),
      remove: (id) => events.push(`remove ${id}`),
      open: (path) => events.push(`open ${path}`),
      showInApp: (n) => events.push(`in-app ${n.id}`),
      isFrontmost: () => options.focused === true,
      ...(options.frontmost ? { frontmost: options.frontmost } : {}),
      save: (next) => {
        kept = JSON.parse(JSON.stringify(next)) as PostedNotification[];
      },
      saved: options.saved,
      now: () => clock.now,
      setTimer: (fn, ms) => {
        const timer = { fn, at: clock.now + ms };
        timers.add(timer);
        return () => timers.delete(timer);
      },
    });
    const advance = (ms: number) => {
      clock.now += ms;
      for (const timer of [...timers].filter((t) => t.at <= clock.now)) {
        timers.delete(timer);
        timer.fn();
      }
    };
    return { manager, events, advance, kept: () => kept };
  }

  it("opens each notification's own page, in any order", () => {
    const { manager, events } = desk();
    const a = manager.post(notice("/runs/r_a1"));
    const b = manager.post(notice("/runs/r_b2"));
    expect(a).not.toBe(b);
    expect(manager.clicked(a)).toBe("/runs/r_a1");
    expect(manager.clicked(b)).toBe("/runs/r_b2");
    expect(events).not.toContain(`remove ${a}`);
  });

  it("replaces a notification posted again under the same id", () => {
    const { manager } = desk();
    manager.post(notice("/runs/r_a1"), { id: "inbox:i_1" });
    manager.post(notice("/runs/r_a1?tab=gates"), { id: "inbox:i_1" });
    expect(manager.kept).toHaveLength(1);
    expect(manager.clicked("inbox:i_1")).toBe("/runs/r_a1?tab=gates");
  });

  it("finds the target of a click that relaunched the app", () => {
    const first = desk();
    const id = first.manager.post(notice("/runs/r_a1"));
    first.manager.post(notice("/runs/r_b2"));
    const second = desk({ saved: first.kept() });
    expect(second.manager.clicked(id)).toBe("/runs/r_a1");
    expect(second.kept().map((n) => n.notice.path)).toEqual(["/runs/r_b2"]);
    // Clicked twice, or one this app never posted: the inbox.
    expect(second.manager.clicked(id)).toBe("/");
  });

  it("checks what it saved", () => {
    const at = 999_000;
    const bad = [
      { id: "a", at, notice: notice("https://evil.example/") },
      { id: "b/../c", at, notice: notice("/runs/r_a1") },
      { id: "c", at: "now", notice: notice("/runs/r_a1") },
      { id: "d", at, notice: notice("/workspace?session=s_1&next=//evil") },
      null,
    ];
    expect(desk({ saved: bad }).manager.kept).toEqual([]);
    expect(desk({ saved: { path: "/runs/r_a1", at } }).manager.kept).toEqual([]);
  });

  it("offers the buttons that fit, and each does its job", () => {
    const { manager, events } = desk();
    const run = manager.post(notice("/runs/r_a1?tab=gates"), { sessionId: "s_9" });
    expect(manager.kept[0]?.actions).toEqual(["open_diff", "open_session", "snooze_15m"]);
    expect(manager.action(run, "open_diff")).toBe("/runs/r_a1?tab=artifact");
    const session = manager.post(notice("/workspace?session=s_9"), { sessionId: "s_9" });
    expect(manager.kept[0]?.actions).toEqual(["open_session", "snooze_15m"]);
    expect(manager.action(session, "open_session")).toBe("/workspace?session=s_9");
    const inbox = manager.post(notice("/"));
    expect(manager.kept[0]?.actions).toEqual(["snooze_15m"]);
    // A button it doesn't have is a plain click.
    expect(manager.action(inbox, "open_session")).toBe("/");
    expect(events).toContain(`remove ${run}`);
  });

  it("snoozes for 15 minutes, across a restart too", () => {
    const first = desk();
    const id = first.manager.post(notice("/runs/r_a1"));
    first.events.length = 0;
    expect(first.manager.action(id, "snooze_15m")).toBeUndefined();
    expect(first.events).toEqual([`remove ${id}`]);
    first.advance(SNOOZE_MS - 1);
    expect(first.events).toHaveLength(1);

    const second = desk({ saved: first.kept() });
    expect(second.events).toEqual([]);
    second.advance(SNOOZE_MS);
    expect(second.events).toEqual([`show ${id} /runs/r_a1`]);
    first.advance(1);
    expect(first.events.at(-1)).toBe(`show ${id} /runs/r_a1`);
  });

  it("follows the policy for when our own window is in front", () => {
    const shown = (frontmost?: FrontmostPolicy) => {
      const d = desk({ focused: true, ...(frontmost ? { frontmost } : {}) });
      d.manager.post(notice("/"), { id: "x" });
      return d.events;
    };
    expect(shown()).toEqual(["show x /"]);
    expect(shown("in-app")).toEqual(["in-app x"]);
    expect(shown("quiet")).toEqual([]);
    const behind = desk({ focused: false, frontmost: "in-app" });
    behind.manager.post(notice("/"), { id: "x" });
    expect(behind.events).toEqual(["show x /"]);
  });

  it("takes back a notification whose item was settled, and keeps at most 100", () => {
    const { manager, events, kept } = desk();
    const id = manager.post(notice("/runs/r_a1"));
    manager.dismiss(id);
    manager.dismiss(id);
    expect(events.filter((e) => e.startsWith("remove"))).toEqual([`remove ${id}`]);
    for (let i = 0; i < 130; i++) manager.post(notice("/"));
    expect(kept()).toHaveLength(100);
  });
});

describe("sessionTracker", () => {
  const session = (id: string, status: DaemonPtySessionView["status"]) =>
    ({ id, status, title: id, worktreePath: "/w" }) as DaemonPtySessionView;

  it("reports a terminal once when it starts waiting, and when that is over", () => {
    const tracker = sessionTracker();
    expect(tracker.update([session("a", "waiting_input")]).waiting).toEqual([]);
    const next = tracker.update([session("a", "waiting_input"), session("b", "waiting_input")]);
    expect(next.waiting.map((s) => s.id)).toEqual(["b"]);
    expect(tracker.update([session("a", "running")])).toEqual({ waiting: [], settled: ["a", "b"] });
    expect(tracker.update([session("a", "waiting_input")]).waiting).toHaveLength(1);
    expect(notificationPath(sessionNotice(session("a", "waiting_input")).path)).toBe(
      "/workspace?session=a",
    );
  });
});
