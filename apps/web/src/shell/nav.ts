/**
 * The nav's entries, and which this client and this viewer get: an entry needs a capability the
 * server has, and the team entries (Phase 2) need team mode, the node list a maintainer too.
 */
import type { Capabilities } from "../data/client.ts";
import { maySeeNodes, type Viewer } from "../model/access.ts";
import { desktopBridge } from "../workspace/desktop.ts";

export type NavPath =
  | "/"
  | "/runs"
  | "/workspace"
  | "/work-items"
  | "/workflows"
  | "/config"
  | "/benchmarks"
  | "/review"
  | "/insights"
  | "/runners"
  | "/connections"
  | "/notifications"
  | "/context"
  | "/team"
  | "/policy"
  | "/budgets"
  | "/nodes"
  | "/setup";

type NavItem = {
  to: NavPath;
  label: string;
  count?: "inbox" | "runs" | "review";
  section?: "settings" | "team";
  /** Shown only when the client has this */
  needs?: "catalog" | "ledger" | "workItems" | "workflows" | "agents";
  /** Team mode only: to every member, or to those who may see the node list (maintainers) */
  team?: "member" | "nodes";
  /** Shown in team mode too, even without `needs` */
  orTeam?: boolean;
  hosted?: boolean;
  /** Shown in the desktop app too, even without `needs`: its terminals are local */
  orDesktop?: boolean;
};

const NAV: NavItem[] = [
  { to: "/", label: "Needs you", count: "inbox" },
  { to: "/runs", label: "Runs", count: "runs" },
  { to: "/workspace", label: "Workspace", needs: "agents", orDesktop: true },
  { to: "/work-items", label: "Work items", needs: "workItems" },
  { to: "/workflows", label: "Workflows", needs: "workflows" },
  { to: "/config", label: "Config Studio", needs: "workflows" },
  { to: "/benchmarks", label: "Benchmarks", needs: "ledger" },
  { to: "/review", label: "Review queue", count: "review", needs: "catalog" },
  { to: "/insights", label: "Insights", needs: "ledger" },
  { to: "/context", label: "Context", team: "member" },
  { to: "/setup", label: "Setup", section: "settings", hosted: true },
  { to: "/runners", label: "Runners", section: "settings", needs: "catalog" },
  {
    to: "/connections",
    label: "Connections",
    section: "settings",
    // Wherever agents run (MCP is for agents), solo mode included (P2-F57); in team mode always
    needs: "agents",
    orTeam: true,
  },
  { to: "/notifications", label: "Notifications", section: "settings", team: "member" },
  { to: "/team", label: "Team", section: "team", team: "member" },
  // Wave 4 (ADR-0019): read by every member; admins edit the policy, a window's owner starts a run
  // over it
  { to: "/policy", label: "Team policy", section: "team", team: "member" },
  { to: "/budgets", label: "Budgets", section: "team", team: "member" },
  { to: "/nodes", label: "Nodes", section: "team", team: "nodes" },
];

/** The nav entries this client can serve, and in team mode those this viewer may open. */
export const navItems = (
  caps: Capabilities,
  viewer?: Viewer,
  hosted = false,
  desktop = desktopBridge() !== undefined,
): NavItem[] =>
  NAV.filter(
    (n) =>
      (!n.hosted || hosted) &&
      (n.needs === undefined ||
        caps[n.needs] ||
        (n.orTeam === true && viewer?.mode === "team") ||
        (n.orDesktop === true && desktop)) &&
      (n.team === undefined ||
        (viewer?.mode === "team" && (n.team === "member" || maySeeNodes(viewer)))),
  );
