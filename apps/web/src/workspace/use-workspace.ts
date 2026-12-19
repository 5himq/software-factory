/** Polls the workspace daemon while the page is visible. Its streams carry only single sessions. */
import type { DaemonPtySessionView, WorktreeGitStatusView } from "@agentrail/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RepoView } from "./desktop.ts";
import { listSessions, listWorktrees, type WorkspaceHost, worktreeStatus } from "./host.ts";
import type { Worktree } from "./model.ts";

const SESSIONS_MS = 2000;
const WORKTREES_MS = 15_000;
/** Each status runs Git, so a repository with very many worktrees shows only the first ones'. */
const MAX_STATUSES = 24;

function usePoll(work: () => Promise<void>, ms: number): () => void {
  const latest = useRef(work);
  latest.current = work;
  const busy = useRef(false);
  const again = useRef(false);
  const run = useCallback(async () => {
    // Never two at once; a request made meanwhile runs after.
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    do {
      again.current = false;
      await latest.current().catch(() => {});
    } while (again.current);
    busy.current = false;
  }, []);
  useEffect(() => {
    void run();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void run();
    }, ms);
    return () => clearInterval(timer);
  }, [run, ms]);
  return useCallback(() => void run(), [run]);
}

export function useWorkspace(host: WorkspaceHost | undefined) {
  const [sessions, setSessions] = useState<DaemonPtySessionView[]>();
  const [problem, setProblem] = useState<string>();
  const [repos, setRepos] = useState<RepoView[]>([]);
  const [worktrees, setWorktrees] = useState<ReadonlyMap<string, readonly Worktree[]>>(new Map());
  const [statuses, setStatuses] = useState<ReadonlyMap<string, WorktreeGitStatusView>>(new Map());

  const reloadSessions = usePoll(async () => {
    if (!host) return;
    const result = await listSessions(host);
    if (result.ok) setSessions(result.value);
    setProblem(result.ok ? undefined : result.error);
  }, SESSIONS_MS);

  const reloadWorktrees = usePoll(async () => {
    if (!host) return;
    const raw = await host.repos.list();
    const known = Array.isArray(raw) ? raw : [];
    setRepos(known);
    const lists = new Map<string, readonly Worktree[]>();
    for (const { root } of known) {
      const result = await listWorktrees(host, root);
      if (result.ok) lists.set(root, result.value);
    }
    setWorktrees(lists);
    const found = new Map<string, WorktreeGitStatusView>();
    for (const list of lists.values()) {
      const answers = await Promise.all(
        list.slice(0, MAX_STATUSES).map((w) => worktreeStatus(host, w.path)),
      );
      answers.forEach((answer, i) => {
        if (answer.ok) found.set((list[i] as Worktree).path, answer.value);
      });
    }
    setStatuses(found);
  }, WORKTREES_MS);

  return { sessions, problem, repos, worktrees, statuses, reloadSessions, reloadWorktrees };
}
