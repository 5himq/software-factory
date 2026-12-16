import type { DaemonPtySessionView, PtyServerFrame } from "@agentrail/contracts";
import fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { RunSummary } from "../src/model/types.ts";
import { chatTrail } from "../src/workspace/chat.ts";
import type { DaemonCall } from "../src/workspace/desktop.ts";
import {
  createSession,
  demoHost,
  inputSender,
  listSessions,
  sendFrame,
  type WorkspaceHost,
} from "../src/workspace/host.ts";
import {
  activePane,
  activeTab,
  chatTab,
  closePane,
  closeTab,
  compareTab,
  composer,
  diffTab,
  emptyLayout,
  extractTab,
  findTab,
  focusNext,
  focusPane,
  type Layout,
  layoutFromRoutes,
  moveTab,
  openTab,
  type PaneTab,
  panes,
  parseLayout,
  parseSearch,
  repoGroups,
  resizeSplit,
  type SplitNode,
  sessionTab,
  setMode,
  splitPane,
  syncText,
  tabFromSearch,
  tabRoute,
  toggledMode,
  unreadLabel,
} from "../src/workspace/model.ts";
import { ChatTrail, PromptBar } from "../src/workspace/TerminalPane.tsx";
import {
  createScreen,
  cssColor,
  findInRows,
  keyInput,
  pasteInput,
  rowText,
  runs,
} from "../src/workspace/terminal-screen.ts";
import { WorktreeSidebar } from "../src/workspace/WorktreeSidebar.tsx";

const session = (over: Partial<DaemonPtySessionView> = {}): DaemonPtySessionView => ({
  id: "s1",
  title: "Fix the export",
  repoRoot: "/src/billing",
  worktreePath: "/src/billing",
  mode: "local_byos",
  status: "idle",
  unreadCount: 0,
  cols: 80,
  rows: 24,
  createdAt: "2026-11-24T15:00:00Z",
  lastActivityAt: "2026-11-24T15:00:00Z",
  queuedPrompts: 0,
  ...over,
});
const run = (over: Partial<RunSummary> = {}) =>
  ({
    id: "r_1",
    title: "Handle deleted customers",
    state: "running",
    workItem: { id: "w1", source: "cli", ref: "1", repo: "acme/billing" },
    gates: { passed: 2, total: 3, advisoryFindings: 0, failing: 1 },
    ...over,
  }) as RunSummary;
const tab = (id: string): PaneTab => sessionTab({ id, title: id });

/** What must hold for every layout, however it came about. */
function check(layout: Layout) {
  const all = panes(layout.root);
  const ids: string[] = [];
  const walk = (node: SplitNode) => {
    ids.push(node.id);
    if (node.type === "pane") return;
    expect(node.ratio).toBeGreaterThanOrEqual(0.1);
    expect(node.ratio).toBeLessThanOrEqual(0.9);
    walk(node.first);
    walk(node.second);
  };
  walk(layout.root);
  expect(new Set(ids).size).toBe(ids.length);
  expect(all.some((p) => p.id === layout.activePaneId)).toBe(true);
  const tabs = all.flatMap((p) => p.tabs.map((t) => t.id));
  expect(new Set(tabs).size).toBe(tabs.length);
  for (const pane of all)
    if (pane.tabs.length) expect(pane.tabs.some((t) => t.id === pane.activeTabId)).toBe(true);
}

describe("split panes", () => {
  it("splits, resizes and closes, and the sibling takes the room", () => {
    let layout = openTab(emptyLayout(), tab("a"));
    layout = splitPane(layout, "p1", "horizontal", tab("b"));
    expect(layout.root).toMatchObject({ type: "split", direction: "horizontal", ratio: 0.5 });
    expect(activePane(layout).tabs.map((t) => t.title)).toEqual(["b"]);

    layout = splitPane(layout, layout.activePaneId, "vertical");
    expect(panes(layout.root)).toHaveLength(3);
    layout = resizeSplit(layout, layout.root.id, 0.7);
    expect(layout.root).toMatchObject({ ratio: 0.7 });
    expect(resizeSplit(layout, layout.root.id, 5).root).toMatchObject({ ratio: 0.9 });
    expect(resizeSplit(layout, layout.root.id, Number.NaN)).toBe(layout);

    const closed = closePane(layout, layout.activePaneId);
    expect(panes(closed.root)).toHaveLength(2);
    expect(activeTab(activePane(closed))?.title).toBe("b");
    check(closed);
  });

  it("keeps the last pane and only empties it", () => {
    const layout = closePane(openTab(emptyLayout(), tab("a")), "p1");
    expect(panes(layout.root)).toEqual([{ type: "pane", id: "p1", tabs: [] }]);
  });

  it("moves the focus around the panes in reading order", () => {
    let layout = splitPane(emptyLayout(), "p1", "horizontal");
    const second = layout.activePaneId;
    layout = focusNext(layout);
    expect(layout.activePaneId).toBe("p1");
    expect(focusNext(layout, -1).activePaneId).toBe(second);
    expect(focusPane(layout, "nowhere")).toBe(layout);
  });

  it("opens a tab once and goes to it the next time", () => {
    let layout = openTab(openTab(emptyLayout(), tab("a")), tab("b"));
    layout = openTab(layout, tab("a"));
    expect(activePane(layout).tabs).toHaveLength(2);
    expect(activeTab(activePane(layout))?.title).toBe("a");
  });

  it("takes a tab out for a window of its own, closing a pane left empty", () => {
    let layout = openTab(openTab(emptyLayout(), tab("a")), tab("b"));
    layout = splitPane(layout, "p1", "vertical", tab("c"));
    const torn = extractTab(layout, "session-c");
    expect(torn.tab?.content).toEqual({ kind: "session", sessionId: "c", mode: "terminal" });
    expect(panes(torn.layout.root)).toHaveLength(1);
    expect(torn.layout.activePaneId).toBe("p1");

    const left = extractTab(torn.layout, "session-b").layout;
    expect(activeTab(activePane(left))?.title).toBe("a");
    expect(extractTab(left, "session-none")).toEqual({ layout: left });
  });

  it("drags tabs between panes and within one", () => {
    let layout = openTab(openTab(emptyLayout(), tab("a")), tab("b"));
    layout = moveTab(layout, "session-b", "p1", 0);
    expect(activePane(layout).tabs.map((t) => t.title)).toEqual(["b", "a"]);
    layout = splitPane(layout, "p1", "horizontal", tab("c"));
    const right = layout.activePaneId;
    layout = moveTab(layout, "session-a", right, 0);
    expect(findTab(layout, "session-a")?.pane.tabs.map((t) => t.title)).toEqual(["a", "c"]);
    check(layout);
  });

  it("stays a valid tree under any sequence of operations", () => {
    const step = fc.record({
      op: fc.constantFrom("split", "close", "open", "closeTab", "move", "resize", "next", "mode"),
      n: fc.nat(40),
      m: fc.nat(40),
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 60 }), (steps) => {
        let layout = emptyLayout();
        for (const { op, n, m } of steps) {
          const all = panes(layout.root);
          const pane = (all[n % all.length] ?? all[0]) as { id: string };
          const id = `session-t${m % 8}`;
          if (op === "split")
            layout = splitPane(layout, pane.id, n % 2 ? "horizontal" : "vertical");
          else if (op === "close") layout = closePane(layout, pane.id);
          else if (op === "open") layout = openTab(layout, tab(`t${m % 8}`), pane.id);
          else if (op === "closeTab") layout = closeTab(layout, id);
          else if (op === "move") layout = moveTab(layout, id, pane.id, m % 3);
          else if (op === "resize") layout = resizeSplit(layout, layout.root.id, m / 20);
          else if (op === "next") layout = focusNext(layout);
          else layout = setMode(layout, id, "chat");
          check(layout);
        }
        check(parseLayout(JSON.parse(JSON.stringify(layout))));
      }),
      { numRuns: 150 },
    );
  });

  it("restores a saved layout and refuses a broken one", () => {
    let layout = openTab(emptyLayout(), diffTab(run()));
    layout = splitPane(layout, "p1", "horizontal", chatTab(run()));
    const restored = parseLayout(JSON.parse(JSON.stringify(layout)));
    expect(panes(restored.root).map((p) => p.tabs)).toEqual(panes(layout.root).map((p) => p.tabs));
    expect(activeTab(activePane(restored))?.content.kind).toBe("chat");
    for (const bad of [null, 4, {}, { root: { type: "split", ratio: 0.5 } }, { root: [] }])
      expect(parseLayout(bad)).toEqual(emptyLayout());
    fc.assert(
      fc.property(fc.jsonValue(), (value) => check(parseLayout({ root: value }))),
      { numRuns: 100 },
    );
  });
});

describe("tabs and links", () => {
  it("gives each tab a page that opens the same tab", () => {
    const tabs = [
      sessionTab({ id: "s1", title: "Terminal" }, "split"),
      chatTab({ id: "r_1", title: "r_1" }),
      diffTab({ id: "r_1", title: "r_1" }),
      compareTab("r_1", "r_2"),
    ];
    for (const one of tabs) {
      const url = new URL(tabRoute(one), "http://127.0.0.1");
      expect(url.pathname).toBe("/workspace");
      const search = parseSearch(Object.fromEntries(url.searchParams));
      expect(tabFromSearch(search)).toEqual(one);
    }
    expect(tabFromSearch({})).toBeUndefined();
    expect(parseSearch({ session: "../x", run: 4, view: "diff" })).toEqual({});
  });

  it("rebuilds a window's tabs from the routes the desktop app kept", () => {
    const layout = layoutFromRoutes(
      [
        { id: "diff-r_1", title: "Export", route: "/workspace?run=r_1&view=diff" },
        { id: "session-s1", title: "Shell", route: "/workspace?session=s1" },
        { id: "x", title: "Elsewhere", route: "/runs/r_1" },
      ],
      "diff-r_1",
    );
    expect(activePane(layout).tabs.map((t) => t.title)).toEqual(["Export", "Shell"]);
    expect(activeTab(activePane(layout))?.title).toBe("Export");
  });

  it("switches a session between its chat and its terminal", () => {
    const layout = setMode(openTab(emptyLayout(), tab("a")), "session-a", "split");
    expect(activeTab(activePane(layout))?.content).toMatchObject({ mode: "split" });
    expect(toggledMode("terminal")).toBe("chat");
    expect(toggledMode("chat")).toBe("terminal");
    expect(toggledMode("split")).toBe("terminal");
  });
});

describe("prompts for a session", () => {
  it("sends to an idle agent and queues for a busy one", () => {
    expect(composer(session({ harness: "codex" }))).toMatchObject({ action: "send" });
    expect(composer(session({ status: "running" }))).toMatchObject({
      action: "queue",
      button: "Queue",
    });
    expect(composer(session({ status: "running", queuedPrompts: 2 })).hint).toContain("2 queued");
    expect(composer(session({ status: "waiting_input" })).hint).toContain("question");
    expect(composer(session({ status: "exited" })).action).toBe("none");
  });

  it("counts unread output, up to a point", () => {
    expect([0, 7, 250].map(unreadLabel)).toEqual([undefined, "7", "99+"]);
  });

  it("shows the queue in the prompt bar", () => {
    const html = renderToStaticMarkup(
      createElement(PromptBar, {
        session: session({ status: "running", queuedPrompts: 1, harness: "codex" }),
        onSend: async () => true,
      }),
    );
    expect(html).toContain("1 queued");
    expect(html).toContain("Queue");
  });
});

describe("worktrees and runs by repository", () => {
  const worktree = (path: string, over = {}) => ({
    path,
    branch: path.split("/").at(-1) as string,
    main: false,
    prunable: false,
    stale: false,
    sizeBytes: 0,
    ...over,
  });
  const status = (over = {}) => ({
    branch: "x",
    ahead: 0,
    behind: 0,
    staged: 0,
    unstaged: 0,
    untracked: 0,
    conflicted: 0,
    ...over,
  });
  const groups = repoGroups({
    repos: [{ root: "/src/billing", directLocal: true }],
    worktrees: new Map([
      [
        "/src/billing",
        [
          worktree("/wt/run", { activeRunId: "r_1" }),
          worktree("/wt/dirty"),
          worktree("/wt/ahead"),
          worktree("/wt/clean"),
          worktree("/src/billing", { main: true, branch: "main" }),
        ],
      ],
    ]),
    statuses: new Map([
      ["/wt/dirty", status({ staged: 1, unstaged: 2, untracked: 1 })],
      ["/wt/ahead", status({ ahead: 2, behind: 1 })],
      ["/wt/clean", status()],
    ]),
    sessions: [session()],
    runs: [
      run(),
      run({ id: "r_2", title: "Same repository" }),
      run({ id: "r_3", workItem: { id: "w", source: "cli", ref: "2", repo: "other/billing" } }),
      run({ id: "r_4", state: "succeeded" }),
    ],
  });

  it("groups them without mixing up repositories of the same name", () => {
    expect(groups.map((g) => [g.key, g.runs.map((r) => r.id)])).toEqual([
      ["/src/billing", ["r_2"]],
      ["other/billing", ["r_3"]],
    ]);
    expect(groups[0]?.worktrees[0]?.name).toBe("main");
  });

  it("says where each one runs and whether it can be pruned", () => {
    const row = (name: string) => groups[0]?.worktrees.find((w) => w.name === name);
    expect(row("main")).toMatchObject({ mode: "local_byos", keep: "This is the main checkout" });
    expect(row("run")).toMatchObject({ mode: "sandbox", keep: "A run is using it" });
    expect(row("dirty")).toMatchObject({ changes: 4, keep: "It has uncommitted changes" });
    expect(row("ahead")?.keep).toContain("not pushed");
    expect(row("clean")?.keep).toBeUndefined();
    expect(syncText(row("ahead")?.status)).toBe("↑2 ↓1");
  });

  it("renders the sidebar, with the modes named in full", () => {
    const local = {
      onAddRepo() {},
      onAllowDirectLocal() {},
      onCreateWorktree: async () => ({ ok: true as const }),
      onRemoveWorktree: async () => ({ ok: true as const }),
      onLaunch: async () => ({ ok: true as const }),
      onOpenSession() {},
    };
    const html = renderToStaticMarkup(
      createElement(WorktreeSidebar, { groups, local, onOpenRun() {} }),
    );
    for (const text of [
      "Governed Sandbox",
      "Direct Local",
      "+ New Worktree",
      "1 staged · 2 unstaged · 1 new",
      "1 of 3 checks failing",
      "Prune",
    ])
      expect(html).toContain(text);

    const browser = renderToStaticMarkup(
      createElement(WorktreeSidebar, { groups: [], onOpenRun() {} }),
    );
    expect(browser).toContain("need the desktop app");
    expect(browser).not.toContain("Add repository");
  });
});

describe("terminal screen", () => {
  const draw = (data: string, size = { cols: 20, rows: 4 }) => {
    const screen = createScreen(size);
    screen.write(data);
    return screen;
  };
  const text = (screen: ReturnType<typeof createScreen>) => screen.rows().map(rowText);

  it("writes, wraps, and keeps what scrolls off", () => {
    expect(text(draw("one\r\ntwo\r\n", { cols: 10, rows: 3 }))).toEqual(["one", "two", ""]);
    expect(text(draw("abcdefghij", { cols: 4, rows: 2 }))).toEqual(["abcd", "efgh", "ij"]);
    const screen = createScreen({ cols: 10, rows: 2 }, { scrollback: 2 });
    for (let i = 0; i < 6; i++) screen.write(`${i}\r\n`);
    expect(text(screen)).toEqual(["3", "4", "5", ""]);
    expect(screen.lineCount).toBe(7);
    expect(screen.textFrom(5)).toBe("5\n");
  });

  it("moves, erases and redraws in place, as progress lines do", () => {
    expect(text(draw("10%\r20%\r30%"))[0]).toBe("30%");
    expect(text(draw("hello\u001b[3D\u001b[K!"))[0]).toBe("he!");
    expect(text(draw("a\r\nb\u001b[1;1H\u001b[2JX"))).toEqual(["X", "", "", ""]);
    expect(text(draw("abcdef\u001b[3G\u001b[2P"))[0]).toBe("abef");
    expect(text(draw("abc\u001b[1G\u001b[2@"))[0]).toBe("  abc");
  });

  it("scrolls only inside a program's region", () => {
    const screen = draw("a\r\nb\r\nc\r\nd\u001b[2;3r\u001b[3;1H\n");
    expect(text(screen)).toEqual(["a", "c", "", "d"]);
  });

  it("gives a full-screen program its own screen and then restores the old one", () => {
    const screen = draw("$ edit\r\n");
    screen.write("\u001b[?1049h\u001b[HEDITOR");
    expect(screen.fullScreen).toBe(true);
    expect(text(screen)[0]).toBe("EDITOR");
    screen.write("\u001b[?1049l");
    expect(text(screen)[0]).toBe("$ edit");
  });

  it("reads colors and joins cells that look the same", () => {
    const [row] = draw("\u001b[1;31mred\u001b[0m \u001b[38;5;208mo\u001b[38;2;1;2;3mx").rows();
    expect(runs(row as NonNullable<typeof row>).slice(0, 4)).toEqual([
      { text: "red", style: { bold: true, fg: 1 } },
      { text: " ", style: {} },
      { text: "o", style: { fg: 208 } },
      { text: "x", style: { fg: "#010203" } },
    ]);
    expect([1, 16, 208, 255].map(cssColor)).toEqual([
      "var(--ws-ansi-1)",
      "rgb(0 0 0)",
      "rgb(255 135 0)",
      "rgb(238 238 238)",
    ]);
  });

  it("answers where the cursor is, and takes no orders from titles or clipboard codes", () => {
    const replies: string[] = [];
    const screen = createScreen({ cols: 20, rows: 4 }, { onReply: (d) => replies.push(d) });
    screen.write("ab\u001b[6n\u001b]52;c;c2VjcmV0\u0007\u001b]0;title\u001b\\cd");
    expect(replies).toEqual(["\u001b[1;3R"]);
    expect(text(screen)[0]).toBe("abcd");
  });

  it("gives the same screen however the output is cut up, and never throws", () => {
    const piece = fc.constantFrom(
      ..."ab 漢😀é\r\n\t\b".split(""),
      "\u001b[",
      "\u001b[31m",
      "\u001b[2;5H",
      "\u001b[J",
      "\u001b[2K",
      "\u001b[3L",
      "\u001b[2M",
      "\u001b[2;3r",
      "\u001b[?1049h",
      "\u001b[?1049l",
      "\u001bM",
      "\u001b]0;t\u0007",
      "\u001b7",
      "\u001b8",
      "漢字",
      "😀",
    );
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 60 }), fc.nat(5), (pieces, cut) => {
        const all = pieces.join("");
        const whole = draw(all, { cols: 7, rows: 4 });
        const parts = createScreen({ cols: 7, rows: 4 });
        const step = cut + 1;
        for (let i = 0; i < all.length; i += step) parts.write(all.slice(i, i + step));
        expect(text(parts)).toEqual(text(whole));
        parts.resize({ cols: 3, rows: 2 });
        parts.write(all);
        for (const row of parts.rows().slice(-2)) expect(row.cells.length).toBe(3);
      }),
      { numRuns: 200 },
    );
  });

  it("finds text, whatever its case", () => {
    const { rows } = draw("Error: x\r\nno error");
    expect(findInRows(rows(), "ERROR")).toEqual([
      { row: 0, col: 0, length: 5 },
      { row: 1, col: 3, length: 5 },
    ]);
    expect(findInRows(rows(), "")).toEqual([]);
  });

  it("turns keys into what programs expect and leaves app shortcuts alone", () => {
    const key = (name: string, over = {}) => ({
      key: name,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      ...over,
    });
    expect(keyInput(key("c", { ctrlKey: true }), false)).toBe("\u0003");
    expect(keyInput(key("ArrowUp"), false)).toBe("\u001b[A");
    expect(keyInput(key("ArrowUp"), true)).toBe("\u001bOA");
    expect(keyInput(key("Tab", { shiftKey: true }), false)).toBe("\u001b[Z");
    expect(keyInput(key("c", { metaKey: true }), false)).toBeUndefined();
    expect(keyInput(key("a"), false)).toBeUndefined();
  });

  it("keeps a paste from ending early and running as typed commands", () => {
    expect(pasteInput("a\r\nb", false)).toBe("a\rb");
    const hostile = pasteInput("x\u001b[201~\nrm -rf /\n", true);
    expect(hostile.indexOf("\u001b[201~")).toBe(hostile.length - 6);
  });
});

describe("a session as a conversation", () => {
  it("puts each prompt between the output before and after it", () => {
    const trail = chatTrail();
    trail.write("\u001b[32mReady\u001b[0m\r\n");
    trail.prompt("Add a test");
    trail.write("Working…\rDone.    \r\n");
    trail.prompt("Run it");
    expect(trail.entries().map((e) => [e.from, e.text])).toEqual([
      ["program", "Ready"],
      ["you", "Add a test"],
      ["program", "Done."],
      ["you", "Run it"],
    ]);
  });

  it("says so when a program has the whole screen", () => {
    const trail = chatTrail();
    trail.write("\u001b[?1049hEDITOR");
    expect(trail.fullScreen).toBe(true);
    const html = renderToStaticMarkup(
      createElement(ChatTrail, { entries: [], fullScreen: true, onTerminal() {} }),
    );
    expect(html).toContain("full-screen interface");
  });
});

describe("the workspace host", () => {
  it("sends typed text in order, one request at a time", async () => {
    const sent: string[] = [];
    let open = 0;
    const host = {
      kind: "desktop",
      daemon: {
        async call(call: DaemonCall) {
          expect(++open).toBe(1);
          await new Promise((resolve) => setTimeout(resolve, 2));
          open--;
          if (call.op === "sessions.frame" && call.frame.kind === "input")
            sent.push(call.frame.data);
          return { ok: true, value: {} };
        },
      },
    } as unknown as WorkspaceHost;
    await new Promise<void>((resolve) => {
      const type = inputSender(host, "s1", () => {
        if (sent.join("") === "git status\r") resolve();
      });
      for (const ch of "git status\r") type(ch);
    });
    expect(sent).toEqual(["g", "it status\r"]);
  });

  it("plays a made-up session in the demo and says nothing runs", async () => {
    const host = demoHost(() => 0);
    const made = await createSession(host, {
      profile: "shell",
      mode: "local_byos",
      repoRoot: "/demo/acme/billing",
    });
    if (!made.ok) throw new Error(made.error);
    const frames: PtyServerFrame[] = [];
    const stop = host.daemon.stream(made.value.id, { onFrame: (f) => frames.push(f) });
    await Promise.resolve();
    expect(frames[0]).toMatchObject({ kind: "snapshot" });
    await sendFrame(host, { kind: "input", sessionId: made.value.id, data: "ls\r" });
    stop();
    const output = frames.map((f) => ("data" in f ? f.data : "")).join("");
    expect(output).toContain("nothing here is running");
    expect(output).toContain("The demo runs no commands.");
    const listed = await listSessions(host);
    expect(listed.ok && listed.value.length).toBe(3);
  });
});
