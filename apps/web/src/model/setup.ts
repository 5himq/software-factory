/**
 * Pure onboarding and setup readiness model for hosted workspaces.
 * Computes progress, active next step, and section readiness without changing any backend contract.
 */
import { missingSetupSteps, type WorkspaceSummary } from "../hosted/client.ts";

export type SetupStepId = "credentials" | "repository" | "runner" | "first_run";
export type SetupSectionId = "credentials" | "repository" | "runner" | "team";

export type SetupStep = {
  id: SetupStepId;
  section: SetupSectionId;
  title: string;
  description: string;
  ctaLabel: string;
  to?: "/work-items/new";
  required: boolean;
  done: boolean;
  /** True on the single highest-priority next step the user should take right now. */
  active: boolean;
};

export type SetupProgress = {
  ready: boolean;
  requiredDone: number;
  requiredTotal: number;
  completedCount: number;
  totalCount: number;
  nextStep: SetupStep | null;
  nextSection: SetupSectionId;
  steps: SetupStep[];
};

export function computeSetupProgress(
  workspace: Pick<WorkspaceSummary, "modelKeyCount" | "repoCount" | "onlineRunnerCount">,
  options: { hasRuns?: boolean } = {},
): SetupProgress {
  const onlineRunnerCount = workspace.onlineRunnerCount ?? 0;
  const hasCredentials = workspace.modelKeyCount > 0 || onlineRunnerCount > 0;
  const hasRepo = workspace.repoCount > 0;
  const hasRunner = onlineRunnerCount > 0;
  const hasRuns = options.hasRuns === true;
  const missing = missingSetupSteps(workspace);
  const ready = missing.length === 0;

  const raw: Omit<SetupStep, "active">[] = [
    {
      id: "credentials",
      section: "credentials",
      title: "Add model access",
      description: hasCredentials
        ? workspace.modelKeyCount > 0
          ? "Model credential saved ($0 platform markup)."
          : "Satisfied by your online local runner."
        : "Add a Claude/Codex subscription token or API key so agents can run.",
      ctaLabel: hasCredentials ? "Manage keys" : "Add credential →",
      required: true,
      done: hasCredentials,
    },
    {
      id: "repository",
      section: "repository",
      title: "Connect a repository",
      description: hasRepo
        ? `${workspace.repoCount} ${workspace.repoCount === 1 ? "repository" : "repositories"} connected.`
        : "Link GitHub, GitLab, or Bitbucket so agents can read code and open PRs.",
      ctaLabel: hasRepo ? "Manage repos" : "Connect repo →",
      required: true,
      done: hasRepo,
    },
    {
      id: "runner",
      section: "runner",
      title: "Connect a local runner",
      description: hasRunner
        ? `${onlineRunnerCount} local ${onlineRunnerCount === 1 ? "runner" : "runners"} online.`
        : "Optional: run Claude Code, Codex, and Docker gates on your own machine.",
      ctaLabel: hasRunner ? "View runners" : "Set up runner →",
      required: false,
      done: hasRunner,
    },
    {
      id: "first_run",
      section: "credentials",
      title: "Run your first task",
      description: ready
        ? "Describe a bug fix or small feature and watch the factory plan and verify it."
        : "Unlocks once model access and a repository are connected.",
      ctaLabel: "New work item →",
      to: "/work-items/new",
      required: false,
      done: hasRuns,
    },
  ];

  // Pick the single most obvious next action: first incomplete required step, else first run when ready.
  const activeId: SetupStepId | null = !hasCredentials
    ? "credentials"
    : !hasRepo
      ? "repository"
      : !hasRuns
        ? "first_run"
        : !hasRunner
          ? "runner"
          : null;

  const steps: SetupStep[] = raw.map((step) => ({
    ...step,
    active: step.id === activeId,
  }));

  const requiredSteps = steps.filter((s) => s.required);
  const requiredDone = requiredSteps.filter((s) => s.done).length;
  const completedCount = steps.filter((s) => s.done).length;
  const nextStep = steps.find((s) => s.active) ?? null;
  const nextSection: SetupSectionId = !hasCredentials
    ? "credentials"
    : !hasRepo
      ? "repository"
      : !hasRunner
        ? "runner"
        : "credentials";

  return {
    ready,
    requiredDone,
    requiredTotal: requiredSteps.length,
    completedCount,
    totalCount: steps.length,
    nextStep,
    nextSection,
    steps,
  };
}

/** One-line banner copy telling the user exactly what remains in setup. */
export function setupBannerSummary(
  workspace: Pick<WorkspaceSummary, "modelKeyCount" | "repoCount" | "onlineRunnerCount">,
): {
  remaining: number;
  headline: string;
  detail: string;
  cta: string;
  section: SetupSectionId;
} | null {
  const missing = missingSetupSteps(workspace);
  if (missing.length === 0) return null;
  const needsModel = missing.includes("model key");
  const needsRepo = missing.includes("repository");
  if (needsModel && needsRepo) {
    return {
      remaining: 2,
      headline: "Finish workspace setup.",
      detail: "Add a model credential (or local runner) and connect a repository to start runs.",
      cta: "Finish setup",
      section: "credentials",
    };
  }
  if (needsModel) {
    return {
      remaining: 1,
      headline: "One step left.",
      detail: "Add a model credential or connect a local runner so agents can execute tasks.",
      cta: "Add credential",
      section: "credentials",
    };
  }
  return {
    remaining: 1,
    headline: "One step left.",
    detail: "Connect a repository so agents can open verified pull requests.",
    cta: "Connect repo",
    section: "repository",
  };
}
