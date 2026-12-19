/**
 * ⌘K: the CommandMenu component in a native modal <dialog> (focus stays inside, Esc closes).
 */
import type { QuickCommandView } from "@agentrail/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { type CommandGroup, CommandMenu } from "@/components/ui/command-menu";
import { toast } from "@/components/ui/toaster";
import { useFactory, useMe, usePeople, useRuns, useViewer } from "@/data/react";
import { useHosted } from "@/hosted/context";
import { usePrefs } from "@/theme/prefs";
import { type DesktopState, desktopBridge } from "@/workspace/desktop";
import { type NavPath, navItems } from "./Shell";

export function CommandPalette({
  onClose,
  navigate,
}: {
  onClose: () => void;
  navigate: (to: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const runs = useRuns();
  const people = usePeople();
  const me = useMe();
  const viewer = useViewer();
  const { client, controls } = useFactory();
  const hosted = useHosted();
  const desktop = desktopBridge();
  const { toggleTheme, scope, setScope } = usePrefs();
  const [quickCommands, setQuickCommands] = useState<QuickCommandView[]>([]);
  const [desktopState, setDesktopState] = useState<DesktopState>();

  useEffect(() => {
    if (!desktop || hosted) return;
    let active = true;
    void desktop.state().then(
      (next) => {
        if (active) setDesktopState(next);
      },
      () => {},
    );
    const stop = desktop.onState((next) => {
      if (active) setDesktopState(next);
    });
    return () => {
      active = false;
      stop();
    };
  }, [desktop, hosted]);

  useEffect(() => {
    let cancelled = false;
    if (!client.listQuickCommands) return;
    void client.listQuickCommands().then((res) => {
      if (!cancelled && res.ok) setQuickCommands(res.value.commands);
    });
    return () => {
      cancelled = true;
    };
  }, [client]);

  useEffect(() => {
    const d = ref.current;
    // No close() in a cleanup: StrictMode's second effect run would fire onClose and shut it at once
    if (d && !d.open) d.showModal();
  }, []);

  const groups = useMemo<CommandGroup[]>(() => {
    const g: CommandGroup[] = [
      {
        id: "suggestions",
        label: "Suggestions",
        commands: [
          { id: "go:/", label: "Go to Needs you", keys: ["G", "I"] },
          { id: "go:/runs", label: "Open the runs board" },
          { id: "theme", label: "Toggle light / dark" },
          { id: "scope", label: scope === "team" ? "Show only mine" : "Show the whole team" },
          ...(desktop && !hosted
            ? desktopState?.hosted.signedIn && desktop.hosted.switchMode
              ? [
                  {
                    id: "desktop:hosted",
                    label: "Open Hosted",
                    keywords: "hosted cloud workspace switch account",
                  },
                ]
              : [
                  {
                    id: "desktop:signin",
                    label: "Sign in to Hosted…",
                    keywords: "login account hosted cloud connect",
                  },
                ]
            : []),
          ...(desktop?.hosted.switchMode && hosted
            ? [
                {
                  id: "desktop:local",
                  label: "Switch to Local Solo",
                  keywords: "local solo disconnect",
                },
              ]
            : []),
        ],
      },
      {
        id: "go",
        label: "Go to",
        commands: navItems(client.capabilities, viewer).map((n) => ({
          id: `go:${n.to}`,
          label: n.label,
          keywords: n.to,
        })),
      },
      {
        id: "runs",
        label: "Runs",
        commands: (runs.data ?? []).map((r) => ({
          id: `run:${r.id}`,
          label: r.title,
          hint: `${r.template.name} · ${r.state.replace(/_/g, " ")}`,
          keywords: `${r.id} ${r.workItem.ref}`,
        })),
      },
    ];
    if (quickCommands.length > 0 && client.capabilities.workItems) {
      g.splice(1, 0, {
        id: "quick-commands",
        label: "Quick commands",
        commands: quickCommands.map((qc) => ({
          id: `qc:${qc.id}`,
          label: qc.label,
          ...(qc.workflow ? { hint: qc.workflow } : {}),
          keywords: `${qc.id} ${(qc.labels ?? []).join(" ")} ${qc.description ?? ""}`,
        })),
      });
    }
    if (controls) {
      g.push({
        id: "fixtures",
        label: "Fixtures",
        commands: [
          {
            id: "sim:r_8f2c",
            label: "Simulate: agent pushes a new version of #482",
            keywords: "stale interdiff",
          },
          { id: "sim:r_d41a", label: "Simulate: plan changes for the RDS bump", keywords: "stale" },
          {
            id: "rebase-clean:r_8f2c",
            label: "Simulate: #482 rebased onto main, applied cleanly",
            keywords: "rebase carry over patch-id",
          },
          {
            id: "rebase-conflict:r_8f2c",
            label: "Simulate: #482 rebased onto main with conflicts",
            keywords: "rebase stale patch-id",
          },
          ...(viewer.mode === "team"
            ? [
                {
                  id: "ctx-edit:ctx_merge_queue",
                  label: "Simulate: Jun revises the merge-queue decision",
                  keywords: "context stale revision",
                },
                {
                  id: "policy-edit:team",
                  label: "Simulate: another admin sets a new team policy version",
                  keywords: "team policy stale version",
                },
              ]
            : []),
          ...[...people.values()]
            .filter((p) => p.kind === "user" && p.id !== me.id)
            .map((p) => ({
              id: `as:${p.id}`,
              label: `Act as ${p.name}`,
              keywords: "switch user identity",
            })),
        ],
      });
    }
    return g;
  }, [
    runs.data,
    people,
    me.id,
    controls,
    scope,
    client.capabilities,
    viewer,
    quickCommands,
    desktop,
    desktopState?.hosted.signedIn,
    hosted,
  ]);

  const run = (id: string) => {
    const [kind, arg] = id.split(/:(.*)/s) as [string, string | undefined];
    if (kind === "go" && arg) return navigate(arg as NavPath);
    if (kind === "qc" && arg) return navigate(`/work-items/new?quick=${encodeURIComponent(arg)}`);
    if (kind === "run" && arg) return navigate(`/runs/${arg}`);
    if (kind === "theme") toggleTheme();
    if (kind === "scope") setScope(scope === "team" ? "mine" : "team");
    if (kind === "desktop" && arg === "signin") void desktop?.hosted.signIn();
    if (kind === "desktop" && arg === "hosted") void desktop?.hosted.switchMode?.("hosted");
    if (kind === "desktop" && arg === "local") void desktop?.hosted.switchMode?.("local");
    if (kind === "sim" && arg && controls) {
      controls.simulateNewVersion(arg);
      toast.info("New artifact version pushed", {
        description: "Approvals on the old hash are struck out; gates re-run.",
      });
    }
    if ((kind === "rebase-clean" || kind === "rebase-conflict") && arg && controls) {
      const clean = kind === "rebase-clean";
      controls.simulateRebase(arg, clean);
      toast.info(clean ? "Rebased cleanly" : "Rebased with conflicts", {
        description: clean
          ? "Same patch-id, clean rebase: approvals carry over; gates re-run on the new base."
          : "The rebase needed conflict resolution: approvals are struck out, even with the same patch-id.",
      });
    }
    if (kind === "ctx-edit" && arg && controls) {
      if (controls.simulateContextEdit(arg))
        toast.info("Jun revised the record", {
          description: "A revision or retirement based on the old one is now refused as stale.",
        });
    }
    if (kind === "policy-edit" && controls) {
      controls.simulatePolicyEdit();
      toast.info("A new team policy version was set", {
        description: "A save naming the version you opened is now refused as stale.",
      });
    }
    if (kind === "as" && arg && controls) {
      controls.setActingAs(arg);
      toast(`Acting as ${people.get(arg)?.name ?? arg}`);
    }
    if (kind === "ask") toast("No assistant in the prototype");
    onClose();
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc is handled by the dialog itself; the click is only the backdrop
    <dialog
      ref={ref}
      className="sf-palette"
      aria-label="Command menu"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <CommandMenu
        groups={groups}
        autoFocus
        onRun={run}
        onClose={onClose}
        placeholder="Search runs, pages and commands…"
      />
    </dialog>
  );
}
