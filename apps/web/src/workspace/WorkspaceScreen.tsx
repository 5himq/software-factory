/**
 * `/workspace`: worktrees and runs on the left, split panes of terminals, conversations and diffs
 * on the right. In the desktop app it works on this computer through the workspace daemon; in a
 * browser it shows the factory's runs only.
 */
import { Link, useNavigate } from "@tanstack/react-router";
import {
  type DragEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { LiveSession } from "../components/agent/LiveSession.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { type CommandGroup, CommandMenu } from "../components/ui/command-menu.tsx";
import { EmptyState } from "../components/ui/empty-state.tsx";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "../components/ui/resizable.tsx";
import { toast } from "../components/ui/toaster.tsx";
import { useFactory, useRun, useRuns } from "../data/react.tsx";
import { isFinal } from "../model/states.ts";
import type { RunDetail } from "../model/types.ts";
import { CodeDiffPane, ComparePane } from "./CodeDiffPane.tsx";
import {
  type AgentrailDesktop,
  type DesktopState,
  desktopBridge,
  type WindowTab,
} from "./desktop.ts";
import type { DiffAnnotationDraft } from "./diff-model.ts";
import {
  createSession,
  createWorktree,
  demoHost,
  removeWorktree,
  type WorkspaceHost,
} from "./host.ts";
import {
  activePane,
  activeTab,
  chatTab,
  closePane,
  closeTab,
  compareTab,
  diffTab,
  extractTab,
  findTab,
  focusPane,
  type Layout,
  layoutFromRoutes,
  moveTab,
  openTab,
  type Pane,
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
  tabFromSearch,
  tabRoute,
  toggledMode,
  unreadLabel,
  updateTab,
  type WorkspaceSearch,
} from "./model.ts";
import { TerminalPane } from "./TerminalPane.tsx";
import { useWorkspace } from "./use-workspace.ts";
import { WorktreeSidebar } from "./WorktreeSidebar.tsx";
import "./workspace.css";

const STORE = "agentrail.workspace.layouts";
const MAX_STORED = 24;

/** Layouts by window, the latest last. A browser's storage may be off or full. */
function storedLayouts(): [string, unknown][] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(value) ? value.filter((v) => Array.isArray(v) && v.length === 2) : [];
  } catch {
    return [];
  }
}
function storeLayout(windowId: string, layout: Layout) {
  const others = storedLayouts().filter(([id]) => id !== windowId);
  try {
    localStorage.setItem(STORE, JSON.stringify([...others, [windowId, layout]].slice(-MAX_STORED)));
  } catch {
    // The layout is a convenience
  }
}

const NARROW = "(max-width: 860px)";
const useNarrow = () =>
  useSyncExternalStore(
    (changed) => {
      const query = window.matchMedia(NARROW);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  );

export function WorkspaceScreen({ search = {} }: { search?: WorkspaceSearch }) {
  const desktop = desktopBridge();
  const [state, setState] = useState<DesktopState>();
  useEffect(() => {
    if (!desktop) return;
    const stop = desktop.onState(setState);
    void desktop.state().then(setState);
    return stop;
  }, [desktop]);
  // Which window this is decides which layout it shows
  if (desktop && !state) return <p className="sf-muted ws-pad">Opening the workspace…</p>;
  return <Workspace search={search} desktop={desktop} state={state} />;
}

function startingLayout(state: DesktopState | undefined): Layout {
  const stored = storedLayouts().find(([id]) => id === (state?.windowId ?? "browser"));
  if (stored) return parseLayout(stored[1]);
  // The app's address changes when it restarts, and with it this page's storage. The desktop app
  // remembers each window's tabs.
  return layoutFromRoutes(state?.tabs ?? [], state?.activeTabId);
}

function Workspace({
  search,
  desktop,
  state,
}: {
  search: WorkspaceSearch;
  desktop?: AgentrailDesktop;
  state?: DesktopState;
}) {
  const { client } = useFactory();
  const navigate = useNavigate();
  const narrow = useNarrow();
  const windowId = state?.windowId ?? "browser";
  const host = useMemo<WorkspaceHost | undefined>(
    () =>
      client.source === "fixtures"
        ? demoHost()
        : desktop
          ? { kind: "desktop", daemon: desktop.daemon, repos: desktop.repos }
          : undefined,
    [client.source, desktop],
  );
  const data = useWorkspace(host);
  const runs = useRuns();
  const [layout, setLayout] = useState(() => startingLayout(state));
  const [drafts, setDrafts] = useState<Record<string, DiffAnnotationDraft[]>>({});
  const [finding, setFinding] = useState(false);
  const [sideOpen, setSideOpen] = useState(true);
  const [file, setFile] = useState<{ runId: string; path: string }>();

  const sessions = useMemo(() => data.sessions ?? [], [data.sessions]);
  const { reloadSessions, reloadWorktrees } = data;
  const groups = useMemo(
    () =>
      repoGroups({
        repos: data.repos,
        worktrees: data.worktrees,
        statuses: data.statuses,
        sessions,
        runs: runs.data ?? [],
      }),
    [data.repos, data.worktrees, data.statuses, sessions, runs.data],
  );

  // A link, a notification or a torn-off tab says what to show
  const wanted = tabRouteOf(search);
  useEffect(() => {
    const tab =
      wanted && tabFromSearch(parseSearch(Object.fromEntries(new URLSearchParams(wanted))));
    if (tab) setLayout((l) => openTab(l, tab));
  }, [wanted]);

  const titleOf = useCallback(
    (tab: PaneTab): string => {
      const { content } = tab;
      if (content.kind === "session")
        return sessions.find((s) => s.id === content.sessionId)?.title || tab.title;
      if (content.kind === "compare") return tab.title;
      const title = runs.data?.find((r) => r.id === content.runId)?.title ?? tab.title;
      return content.kind === "diff" ? `Diff: ${title}` : title;
    },
    [sessions, runs.data],
  );
  const windowTab = useCallback(
    (tab: PaneTab): WindowTab => ({
      id: tab.id,
      kind: tab.content.kind === "session" || tab.content.kind === "chat" ? "session" : "diff",
      title: titleOf(tab).slice(0, 200),
      route: tabRoute(tab),
    }),
    [titleOf],
  );

  useEffect(() => storeLayout(windowId, layout), [windowId, layout]);
  const reported = useRef("");
  useEffect(() => {
    if (!desktop) return;
    const tabs = panes(layout.root).flatMap((p) => p.tabs.map(windowTab));
    const active = activeTab(activePane(layout))?.id;
    const text = JSON.stringify([tabs, active]);
    if (text === reported.current) return;
    reported.current = text;
    void desktop.reportTabs(tabs, active);
  }, [desktop, layout, windowTab]);

  const tearOff = async (tabId: string, at: { x: number; y: number }) => {
    const found = findTab(layout, tabId);
    if (!desktop || !found) return;
    const result = await desktop.tearOffTab(windowTab(found.tab), at);
    if (result.ok) setLayout((l) => extractTab(l, tabId).layout);
    else toast.error("The tab could not be moved", { description: result.error });
  };
  const dock = async (tabId: string) => {
    const result = await desktop?.dockTab(tabId);
    if (result?.ok) setLayout((l) => closeTab(l, tabId));
    else if (result) toast.error("The tab could not be moved", { description: result.error });
  };
  useEffect(
    () =>
      desktop?.onTabDocked((docked) => {
        const query = new URL(docked.route, "http://workspace.invalid").searchParams;
        const tab = tabFromSearch(parseSearch(Object.fromEntries(query)));
        if (tab) setLayout((l) => openTab(l, { ...tab, title: docked.title }));
      }),
    [desktop],
  );

  const command = (name: string) => {
    if (name === "split-right" || name === "split-down")
      setLayout((l) =>
        splitPane(l, l.activePaneId, name === "split-right" ? "horizontal" : "vertical"),
      );
    else if (name === "close-pane")
      setLayout((l) => {
        const tab = activeTab(activePane(l));
        return tab ? closeTab(l, tab.id) : closePane(l, l.activePaneId);
      });
    else if (name === "toggle-chat-terminal")
      setLayout((l) => {
        const tab = activeTab(activePane(l));
        return tab?.content.kind === "session"
          ? setMode(l, tab.id, toggledMode(tab.content.mode))
          : l;
      });
    else if (name === "find-file" || name === "new-tab") setFinding(true);
    else if (name === "command-palette")
      // The shell owns the palette and listens for its key
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
  };
  const run = useRef(command);
  run.current = command;
  useEffect(() => {
    if (desktop) return desktop.onCommand((name) => run.current(name));
    // In the desktop app the menu has this shortcut
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        run.current("find-file");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [desktop]);

  const open = (tab: PaneTab) => {
    setLayout((l) => openTab(l, tab));
    if (narrow) setSideOpen(false);
  };
  const local = host && {
    onAddRepo: async () => {
      const result = await host.repos.add();
      if (!result.ok) toast.error("No repository was added", { description: result.error });
      reloadWorktrees();
    },
    onAllowDirectLocal: async (root: string) => {
      await host.repos.allowDirectLocal(root);
      reloadWorktrees();
    },
    onCreateWorktree: async (request: { repoRoot: string; branch: string; baseRef?: string }) => {
      const result = await createWorktree(host, request);
      reloadWorktrees();
      return result;
    },
    onRemoveWorktree: async (path: string) => {
      const result = await removeWorktree(host, path);
      reloadWorktrees();
      return result;
    },
    onLaunch: async (input: Omit<Parameters<typeof createSession>[1], "mode">) => {
      const result = await createSession(host, { ...input, mode: "local_byos" });
      if (result.ok) open(sessionTab(result.value));
      reloadSessions();
      return result;
    },
    onOpenSession: (session: (typeof sessions)[number]) => open(sessionTab(session)),
  };

  const current = activeTab(activePane(layout));
  const content = current?.content;
  const selected =
    content?.kind === "session"
      ? content.sessionId
      : content && content.kind !== "compare"
        ? content.runId
        : undefined;
  const remote = search.host ? sessions.filter((s) => s.hostId === search.host) : [];

  const renderTab = (pane: Pane, tab: PaneTab): ReactNode => {
    const shown = tab.content;
    if (shown.kind === "session") {
      const session = sessions.find((s) => s.id === shown.sessionId);
      if (host && session)
        return (
          <TerminalPane
            key={session.id}
            host={host}
            session={session}
            mode={shown.mode}
            onMode={(mode) => setLayout((l) => setMode(l, tab.id, mode))}
            active={pane.id === layout.activePaneId}
            onChanged={reloadSessions}
          />
        );
      return (
        <EmptyState
          bare
          title={
            !host
              ? "This session is on a computer"
              : data.sessions
                ? "Session not found"
                : "Connecting…"
          }
          text={
            !host
              ? "Open it in the AgentRail desktop app on that computer."
              : (data.problem ?? (data.sessions ? "It ended, or was started elsewhere." : ""))
          }
        />
      );
    }
    if (shown.kind === "compare")
      return (
        <ComparePane
          left={shown.left}
          right={shown.right}
          onChange={(left, right) =>
            setLayout((l) => updateTab(l, tab.id, () => compareTab(left, right)))
          }
        />
      );
    return (
      <RunPane key={shown.runId} runId={shown.runId}>
        {(detail) =>
          shown.kind === "chat" ? (
            <RunChat run={detail} onDiff={() => open(diffTab(detail))} />
          ) : (
            <CodeDiffPane
              run={detail}
              drafts={drafts[detail.id] ?? []}
              onDrafts={(next) => setDrafts((all) => ({ ...all, [detail.id]: next }))}
              session={sessions.find((s) => s.runId === detail.id)}
              {...(host ? { host } : {})}
              {...(file?.runId === detail.id ? { selectedPath: file.path } : {})}
            />
          )
        }
      </RunPane>
    );
  };

  const sidebar = (
    <WorktreeSidebar
      groups={groups}
      selected={selected}
      onOpenRun={(r, view) => open(view === "chat" ? chatTab(r) : diffTab(r))}
      {...(local ? { local } : {})}
    />
  );
  const tree = (
    <PaneTree
      node={layout.root}
      layout={layout}
      titleOf={titleOf}
      unreadOf={(tab) =>
        tab.content.kind === "session"
          ? (sessions.find((s) => s.id === (tab.content as { sessionId: string }).sessionId)
              ?.unreadCount ?? 0)
          : 0
      }
      renderTab={renderTab}
      onLayout={setLayout}
      {...(desktop
        ? { onTearOff: (id: string, at: { x: number; y: number }) => void tearOff(id, at) }
        : {})}
    />
  );

  return (
    <div className="ws" data-testid="workspace">
      <header className="ws-bar">
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={sideOpen}
          onClick={() => setSideOpen(!sideOpen)}
        >
          Worktrees
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setFinding(true)}>
          Open file…
        </Button>
        <Button size="sm" variant="ghost" onClick={() => open(compareTab())}>
          Compare attempts
        </Button>
        <span className="ws-grow" />
        {host?.kind === "demo" && (
          <Badge tone="warning" title="These sessions and worktrees are made up. Nothing runs.">
            Demo
          </Badge>
        )}
        {host?.kind === "desktop" && data.problem && (
          <span className="ws-bar__problem" role="status">
            Terminals are unavailable: {data.problem}
          </span>
        )}
        <Button size="sm" variant="ghost" onClick={() => command("split-right")}>
          Split right
        </Button>
        <Button size="sm" variant="ghost" onClick={() => command("split-down")}>
          Split down
        </Button>
        {desktop && current && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (windowId === "main" || panes(layout.root).flatMap((p) => p.tabs).length > 1)
                void tearOff(current.id, { x: window.screenX + 80, y: window.screenY + 80 });
              else void dock(current.id);
            }}
          >
            {windowId === "main" || panes(layout.root).flatMap((p) => p.tabs).length > 1
              ? "Move tab to new window"
              : "Move back to main window"}
          </Button>
        )}
      </header>
      {search.host && (
        <p className="ws-code__note" role="status">
          {search.host}: {remote.length === 0 ? "no sessions" : `${remote.length} sessions`}.
          Starting a session on an SSH host is not available yet.
        </p>
      )}
      <div className="ws-body">
        {narrow ? (
          sideOpen ? (
            sidebar
          ) : (
            tree
          )
        ) : (
          <ResizablePanelGroup direction="horizontal">
            {sideOpen && (
              <ResizablePanel id="ws-side" defaultSize={24} minSize={15} maxSize={45}>
                {sidebar}
              </ResizablePanel>
            )}
            {sideOpen && <ResizableHandle aria-label="Resize the sidebar" />}
            <ResizablePanel id="ws-main" defaultSize={76}>
              {tree}
            </ResizablePanel>
          </ResizablePanelGroup>
        )}
      </div>
      {finding && (
        <QuickOpen
          groups={quickOpenGroups({
            sessions,
            runs: (runs.data ?? []).filter((r) => !isFinal(r.state)),
          })}
          runId={content?.kind === "chat" || content?.kind === "diff" ? content.runId : undefined}
          onClose={() => setFinding(false)}
          onPick={(id) => {
            setFinding(false);
            const [kind, ...rest] = id.split("|");
            const ref = rest[0] ?? "";
            const picked = runs.data?.find((r) => r.id === ref);
            if (kind === "file") {
              setFile({ runId: ref, path: rest.slice(1).join("|") });
              open(diffTab(picked ?? { id: ref, title: ref }));
            } else if (kind === "run" && picked) open(chatTab(picked));
            else if (kind === "diff" && picked) open(diffTab(picked));
            else if (kind === "session") {
              const session = sessions.find((s) => s.id === ref);
              if (session) open(sessionTab(session));
            } else if (kind === "page") void navigate({ to: "/runs" });
          }}
        />
      )}
    </div>
  );
}

const tabRouteOf = (search: WorkspaceSearch): string => {
  const tab = tabFromSearch(search);
  return tab ? (tabRoute(tab).split("?")[1] ?? "") : "";
};

// ---- panes ------------------------------------------------------------------------------

const TAB_TYPE = "application/x-agentrail-tab";

type TreeProps = {
  layout: Layout;
  titleOf: (tab: PaneTab) => string;
  unreadOf: (tab: PaneTab) => number;
  renderTab: (pane: Pane, tab: PaneTab) => ReactNode;
  onLayout: (change: (layout: Layout) => Layout) => void;
  onTearOff?: (tabId: string, at: { x: number; y: number }) => void;
};

export function PaneTree({ node, ...rest }: { node: SplitNode } & TreeProps) {
  if (node.type === "pane") return <PaneView pane={node} {...rest} />;
  return (
    <ResizablePanelGroup
      key={node.id}
      direction={node.direction}
      onLayout={([first]) =>
        first !== undefined && rest.onLayout((l) => resizeSplit(l, node.id, first / 100))
      }
    >
      <ResizablePanel id={`${node.id}-1`} defaultSize={node.ratio * 100} minSize={10}>
        <PaneTree node={node.first} {...rest} />
      </ResizablePanel>
      <ResizableHandle aria-label="Resize the panes" />
      <ResizablePanel id={`${node.id}-2`} defaultSize={(1 - node.ratio) * 100} minSize={10}>
        <PaneTree node={node.second} {...rest} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

function PaneView({
  pane,
  layout,
  titleOf,
  unreadOf,
  renderTab,
  onLayout,
  onTearOff,
}: { pane: Pane } & TreeProps) {
  const shown = activeTab(pane);
  const active = pane.id === layout.activePaneId;
  const onDrop = (e: DragEvent, index?: number) => {
    const id = e.dataTransfer.getData(TAB_TYPE);
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    onLayout((l) => moveTab(l, id, pane.id, index));
  };
  const onDragOver = (e: DragEvent) => {
    if (e.dataTransfer.types.includes(TAB_TYPE)) e.preventDefault();
  };
  return (
    <section
      className="ws-pane"
      data-active={active || undefined}
      aria-label={shown ? titleOf(shown) : "Empty pane"}
      onPointerDownCapture={() => onLayout((l) => focusPane(l, pane.id))}
      onFocusCapture={() => onLayout((l) => focusPane(l, pane.id))}
    >
      <div
        className="ws-tabs"
        role="tablist"
        aria-label="Tabs"
        onDragOver={onDragOver}
        onDrop={(e) => onDrop(e)}
      >
        {pane.tabs.map((tab, index) => {
          const unread = tab === shown ? undefined : unreadLabel(unreadOf(tab));
          const title = titleOf(tab);
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: dragging only; the toolbar and the menu move tabs too
            <div
              key={tab.id}
              className="ws-tab"
              role="presentation"
              data-active={tab === shown || undefined}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(TAB_TYPE, tab.id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={onDragOver}
              onDrop={(e) => onDrop(e, index)}
              onDragEnd={(e) => {
                const outside =
                  e.screenX < window.screenX ||
                  e.screenY < window.screenY ||
                  e.screenX > window.screenX + window.outerWidth ||
                  e.screenY > window.screenY + window.outerHeight;
                if (outside && e.dataTransfer.dropEffect === "none")
                  onTearOff?.(tab.id, { x: e.screenX, y: e.screenY });
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === shown}
                title={title}
                onClick={() => onLayout((l) => openTab(l, tab))}
              >
                <span>{title}</span>
                {unread && (
                  <Badge tone="info" aria-label={`${unread} unread`}>
                    {unread}
                  </Badge>
                )}
              </button>
              <button
                type="button"
                className="ws-tab__close"
                aria-label={`Close ${title}`}
                onClick={() => onLayout((l) => closeTab(l, tab.id))}
              >
                ×
              </button>
            </div>
          );
        })}
        <span className="ws-grow" />
        {layout.root.type === "split" && (
          <button
            type="button"
            className="ws-tab__close"
            aria-label="Close pane"
            onClick={() => onLayout((l) => closePane(l, pane.id))}
          >
            ×
          </button>
        )}
      </div>
      <div className="ws-pane__body">
        {shown ? (
          renderTab(pane, shown)
        ) : (
          <EmptyState bare title="Nothing open" text="Choose a worktree, a session or a run." />
        )}
      </div>
    </section>
  );
}

function RunPane({ runId, children }: { runId: string; children: (run: RunDetail) => ReactNode }) {
  const { data, error } = useRun(runId);
  if (data) return children(data);
  if (data === null) return <EmptyState bare title="Run not found" text={runId} />;
  return error ? (
    <p className="ws-problem" role="alert">
      {error}
    </p>
  ) : (
    <p className="sf-muted ws-pad">Loading the run…</p>
  );
}

/** A governed run is steered through the factory: its live session, and guidance for it. */
function RunChat({ run, onDiff }: { run: RunDetail; onDiff: () => void }) {
  return (
    <div className="ws-runchat">
      <header className="ws-session__bar">
        <span className="ws-mode" data-mode="sandbox">
          Governed Sandbox
        </span>
        <span className="ws-grow" />
        <Button size="sm" variant="ghost" onClick={onDiff}>
          Diff
        </Button>
        <Link to="/runs/$runId" params={{ runId: run.id }} className="ws-link">
          Open run
        </Link>
      </header>
      <div className="ws-pad">
        <LiveSession run={run} />
      </div>
    </div>
  );
}

// ---- quick open -------------------------------------------------------------------------

export function quickOpenGroups(input: {
  sessions: readonly { id: string; title: string; branch?: string }[];
  runs: readonly { id: string; title: string }[];
  run?: Pick<RunDetail, "id" | "files">;
}): CommandGroup[] {
  const { run } = input;
  const groups: CommandGroup[] = [
    {
      id: "files",
      label: "Files in this change",
      commands: (run?.files ?? []).map((f) => ({
        id: `file|${run?.id}|${f.path}`,
        label: f.path.split("/").at(-1) ?? f.path,
        hint: f.path,
        keywords: f.path,
      })),
    },
    {
      id: "sessions",
      label: "Sessions",
      commands: input.sessions.map((s) => ({
        id: `session|${s.id}`,
        label: s.title,
        ...(s.branch ? { hint: s.branch } : {}),
      })),
    },
    {
      id: "runs",
      label: "Active runs",
      commands: input.runs.flatMap((r) => [
        { id: `run|${r.id}`, label: r.title, hint: r.id },
        { id: `diff|${r.id}`, label: `Diff: ${r.title}`, hint: r.id },
      ]),
    },
  ];
  return groups.filter((g) => g.commands.length > 0);
}

type QuickOpenProps = {
  groups: CommandGroup[];
  runId?: string;
  onPick: (id: string) => void;
  onClose: () => void;
};

function QuickOpen(props: QuickOpenProps) {
  return props.runId ? (
    <QuickOpenInRun {...props} runId={props.runId} />
  ) : (
    <QuickOpenMenu {...props} />
  );
}

/** With a run on show, its files come first. */
function QuickOpenInRun({ runId, groups, ...rest }: QuickOpenProps & { runId: string }) {
  const { data } = useRun(runId);
  const files = data ? quickOpenGroups({ sessions: [], runs: [], run: data }) : [];
  return <QuickOpenMenu {...rest} groups={[...files, ...groups]} />;
}

function QuickOpenMenu({ groups, onPick, onClose }: Omit<QuickOpenProps, "runId">) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="sf-palette"
      aria-label="Open a file, session or run"
      onClose={onClose}
      onCancel={onClose}
    >
      <CommandMenu
        autoFocus
        groups={groups}
        placeholder="Open a file, session or run"
        onRun={(id) => {
          if (id !== "ask") onPick(id);
        }}
        onClose={onClose}
      />
    </dialog>
  );
}
