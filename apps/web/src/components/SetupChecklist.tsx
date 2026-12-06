/**
 * Guided "Get set up" checklist card (modeled on the Agentrail dashboard prototype):
 * circular progress ring, time estimate, ordered steps with clear next action, and an optional
 * tabbed quick-copy CLI command snippet.
 */
import { useState } from "react";
import type { SetupProgress, SetupSectionId, SetupStep } from "../model/setup.ts";
import { Button } from "./ui/button.tsx";
import { toast } from "./ui/toaster.tsx";

export type CliCommandTab = {
  id: string;
  label: string;
  command: string;
};

export function SetupChecklist({
  progress,
  title = "Get set up",
  subtitle,
  onSelectSection,
  onStartTask,
  onHide,
  cliTabs,
  canStartWork = true,
}: {
  progress: SetupProgress;
  title?: string;
  subtitle?: string;
  onSelectSection: (section: SetupSectionId) => void;
  onStartTask?: () => void;
  onHide?: () => void;
  /** Optional inline tabbed CLI command box shown under the active credential/runner step. */
  cliTabs?: readonly CliCommandTab[];
  canStartWork?: boolean;
}) {
  const [cliTabId, setCliTabId] = useState(cliTabs?.[0]?.id ?? "");
  const activeCliTab = cliTabs?.find((t) => t.id === cliTabId) ?? cliTabs?.[0];
  const radius = 14;
  const circumference = 2 * Math.PI * radius;
  const ratio = progress.totalCount > 0 ? progress.completedCount / progress.totalCount : 0;
  const dashOffset = circumference * (1 - ratio);

  const defaultSubtitle = progress.ready
    ? "Required setup is complete. Start a task whenever you're ready."
    : `About 2 minutes. ${progress.requiredTotal - progress.requiredDone} required ${
        progress.requiredTotal - progress.requiredDone === 1 ? "step" : "steps"
      } left before your first run.`;

  const copyCommand = (command: string) => {
    navigator.clipboard?.writeText(command).then(
      () => toast.success("Copied command"),
      () => toast.error("Couldn't copy command"),
    );
  };

  return (
    <section
      className="sf-checklist"
      aria-label={title}
      data-setup-ready={progress.ready ? "true" : "false"}
    >
      <header className="sf-checklist__head">
        <div className="sf-checklist__ring" aria-hidden="true">
          <svg viewBox="0 0 36 36" width="36" height="36" aria-hidden="true">
            <circle className="sf-checklist__track" cx="18" cy="18" r={radius} />
            <circle
              className="sf-checklist__arc"
              cx="18"
              cy="18"
              r={radius}
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <span className="sf-checklist__ratio">
            {progress.completedCount}/{progress.totalCount}
          </span>
        </div>
        <div className="sf-checklist__titles">
          <h2>{title}</h2>
          <p className="sf-checklist__sub sf-muted">{subtitle ?? defaultSubtitle}</p>
        </div>
        {onHide && (
          <button type="button" className="sf-checklist__hide" onClick={onHide}>
            Hide
          </button>
        )}
      </header>

      <ol className="sf-checklist__steps">
        {progress.steps.map((step) => (
          <ChecklistRow
            key={step.id}
            step={step}
            ready={progress.ready}
            canStartWork={canStartWork}
            onSelectSection={onSelectSection}
            onStartTask={onStartTask}
            cliTabs={step.id === "credentials" && !step.done ? cliTabs : undefined}
            activeCliTab={activeCliTab}
            onCliTabChange={setCliTabId}
            onCopyCommand={copyCommand}
          />
        ))}
      </ol>
    </section>
  );
}

function ChecklistRow({
  step,
  ready,
  canStartWork,
  onSelectSection,
  onStartTask,
  cliTabs,
  activeCliTab,
  onCliTabChange,
  onCopyCommand,
}: {
  step: SetupStep;
  ready: boolean;
  canStartWork: boolean;
  onSelectSection: (section: SetupSectionId) => void;
  onStartTask?: () => void;
  cliTabs?: readonly CliCommandTab[];
  activeCliTab?: CliCommandTab;
  onCliTabChange: (id: string) => void;
  onCopyCommand: (command: string) => void;
}) {
  const isFirstRun = step.id === "first_run";
  const actionDisabled = isFirstRun && (!ready || !canStartWork);

  const handleAction = () => {
    if (isFirstRun) {
      if (!actionDisabled) onStartTask?.();
      return;
    }
    onSelectSection(step.section);
  };

  return (
    <li
      className="sf-checklist__item"
      data-step={step.id}
      data-done={step.done ? "true" : "false"}
      data-active={step.active ? "true" : undefined}
    >
      <div className="sf-checklist__row">
        <span
          className="sf-checklist__mark"
          data-state={step.done ? "done" : step.active ? "active" : "pending"}
          aria-hidden="true"
        >
          {step.done ? (
            <svg
              viewBox="0 0 16 16"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              aria-hidden="true"
            >
              <path d="M3.5 8.5L6.5 11.5L12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : null}
        </span>
        <div className="sf-checklist__body">
          <div className="sf-checklist__label-line">
            <span className="sf-checklist__label">{step.title}</span>
            {step.required && !step.done && <span className="sf-checklist__pill">Required</span>}
          </div>
          <p className="sf-checklist__desc sf-muted">{step.description}</p>
        </div>
        <div className="sf-checklist__action">
          <Button
            size="sm"
            variant={step.active && !actionDisabled ? "primary" : "secondary"}
            disabled={actionDisabled}
            onClick={handleAction}
          >
            {step.ctaLabel}
          </Button>
        </div>
      </div>

      {cliTabs && cliTabs.length > 0 && activeCliTab && (
        <div className="sf-cmdbox">
          <div className="sf-cmdbox__bar" role="tablist" aria-label="Quick CLI setup commands">
            <div className="sf-cmdbox__tabs">
              {cliTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={tab.id === activeCliTab.id}
                  className="sf-cmdbox__tab"
                  onClick={() => onCliTabChange(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="sf-cmdbox__copy"
              onClick={() => onCopyCommand(activeCliTab.command)}
            >
              Copy
            </button>
          </div>
          <pre className="sf-cmdbox__code">
            <code>{activeCliTab.command}</code>
          </pre>
        </div>
      )}
    </li>
  );
}
