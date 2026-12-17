import { useMemo, useState } from "react";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent } from "../components/ui/card.tsx";
import { Dialog } from "../components/ui/dialog.tsx";
import { SegmentedControl } from "../components/ui/segmented-control.tsx";
import { Switch } from "../components/ui/switch.tsx";
import { TextArea } from "../components/ui/text-area.tsx";
import { TextField } from "../components/ui/text-field.tsx";
import { money } from "../lib/format.ts";
import {
  AGENT_CATALOG,
  buildFleetDispatchPlan,
  type FleetDispatchPlan,
  type FleetExecutionMode,
  type FleetVariantInput,
  getHarnessEntry,
  type HarnessId,
  MAX_FLEET_VARIANTS,
} from "./model.ts";

export type FleetLauncherModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultRepo?: string;
  defaultBaseBranch?: string;
  defaultPrompt?: string;
  /** Whether Direct Local BYOS is allowed by repo/workspace policy. */
  allowDirectLocal?: boolean;
  onLaunch: (plan: FleetDispatchPlan) => void | Promise<void>;
  contained?: boolean;
};

type VariantDraft = FleetVariantInput & { id: string; mode: FleetExecutionMode };

function createDefaultVariants(): VariantDraft[] {
  return [
    {
      id: "var_claude",
      label: "Claude Sonnet",
      harness: "claude",
      model: "claude-sonnet-4-6",
      mode: "sandbox",
    },
    {
      id: "var_codex",
      label: "Codex",
      harness: "codex",
      model: "gpt-5.3-codex",
      mode: "sandbox",
    },
  ];
}

export function FleetLauncherModal({
  open,
  onOpenChange,
  defaultRepo = "owner/repo",
  defaultBaseBranch = "main",
  defaultPrompt = "",
  allowDirectLocal = true,
  onLaunch,
  contained,
}: FleetLauncherModalProps) {
  const [prompt, setPrompt] = useState(defaultPrompt);
  const [repo, setRepo] = useState(defaultRepo);
  const [baseBranch, setBaseBranch] = useState(defaultBaseBranch);
  const [executionMode, setExecutionMode] = useState<FleetExecutionMode>("sandbox");
  const [copyCaches, setCopyCaches] = useState(true);
  const [variants, setVariants] = useState<VariantDraft[]>(createDefaultVariants);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const previewResult = useMemo(
    () =>
      buildFleetDispatchPlan({
        prompt,
        repo,
        baseBranch,
        copyCaches,
        variants: variants.map((v) => ({
          label: v.label,
          harness: v.harness,
          model: v.model,
          mode: executionMode,
        })),
      }),
    [prompt, repo, baseBranch, copyCaches, variants, executionMode],
  );

  function addHarnessVariant(harness: HarnessId) {
    if (variants.length >= MAX_FLEET_VARIANTS) return;
    const entry = getHarnessEntry(harness);
    if (!entry) return;
    const countForHarness = variants.filter((v) => v.harness === harness).length;
    const suffix = countForHarness > 0 ? ` #${countForHarness + 1}` : "";
    setVariants((prev) => [
      ...prev,
      {
        id: `var_${harness}_${Date.now().toString(36)}_${prev.length}`,
        label: `${entry.displayName}${suffix}`,
        harness,
        model: entry.defaultModel,
        mode: executionMode,
      },
    ]);
  }

  function updateVariant(id: string, patch: Partial<VariantDraft>) {
    setVariants((prev) => prev.map((v) => (v.id === id ? { ...v, ...patch } : v)));
  }

  function removeVariant(id: string) {
    setVariants((prev) => prev.filter((v) => v.id !== id));
  }

  async function handleLaunch() {
    setLaunchError(null);
    if (!previewResult.ok) {
      setLaunchError(previewResult.errors[0] ?? "Please fix the fleet configuration.");
      return;
    }
    setLaunching(true);
    try {
      await onLaunch(previewResult.plan);
      onOpenChange(false);
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : "Failed to launch fleet.");
    } finally {
      setLaunching(false);
    }
  }

  const totalCostLabel = previewResult.ok
    ? executionMode === "local_byos"
      ? "$0.00 (local CLI login)"
      : money(previewResult.plan.estimatedTotalUsd)
    : "—";

  return (
    <>
      <style href="sf-fleet-launcher" precedence="default">
        {launcherCss}
      </style>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title="Launch Parallel Agent Fleet"
        description="Dispatch one task across 1–8 isolated Git worktrees to compare approaches side by side."
        size="lg"
        contained={contained}
        footer={
          <div className="sf-fleet-modal__footer">
            <div className="sf-fleet-modal__cost">
              <span className="sf-muted">Estimated spend:</span>{" "}
              <strong className="sf-mono">{totalCostLabel}</strong>
              <Badge tone={executionMode === "sandbox" ? "info" : "warning"}>
                {executionMode === "sandbox" ? "Governed Sandbox" : "Direct Local"}
              </Badge>
            </div>
            <div className="sf-fleet-modal__footer-actions">
              <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={launching}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={launching}
                disabled={!previewResult.ok || launching}
                onClick={() => void handleLaunch()}
              >
                Launch Fleet ({variants.length})
              </Button>
            </div>
          </div>
        }
      >
        <div className="sf-fleet-modal">
          <TextArea
            label="Task prompt"
            placeholder="Describe the feature, fix, or refactor each parallel agent should attempt..."
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            minRows={3}
            maxRows={8}
            maxLength={16384}
            counter
          />

          <div className="sf-fleet-modal__repo-row">
            <TextField
              label="Repository"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="owner/repo"
            />
            <TextField
              label="Base branch"
              value={baseBranch}
              onChange={(e) => setBaseBranch(e.target.value)}
              placeholder="main"
            />
          </div>

          <div className="sf-fleet-modal__mode-box">
            <div className="sf-fleet-modal__mode-head">
              <div>
                <h4 className="sf-fleet-modal__h">Execution mode</h4>
                <p className="sf-muted sf-fleet-modal__sub">
                  Choose whether agents run inside isolated verification sandboxes or host worktrees
                  using your local CLI logins.
                </p>
              </div>
              <SegmentedControl<FleetExecutionMode>
                size="sm"
                aria-label="Fleet execution mode"
                value={executionMode}
                onChange={setExecutionMode}
                options={[
                  { value: "sandbox", label: "Governed Sandbox" },
                  {
                    value: "local_byos",
                    label: "Direct Local (BYOS)",
                    disabled: !allowDirectLocal,
                  },
                ]}
              />
            </div>

            {executionMode === "sandbox" ? (
              <div className="sf-fleet-modal__notice sf-fleet-modal__notice--sandbox" role="note">
                <Badge tone="success">Rule of Two enforced</Badge>
                <span>
                  Each agent runs in a network-isolated sandbox with a scoped <code>sfrun_</code>{" "}
                  token and mandatory offline verification gates.
                </span>
              </div>
            ) : (
              <div className="sf-fleet-modal__notice sf-fleet-modal__notice--byos" role="alert">
                <Badge tone="warning">Rule of Two NOT enforced</Badge>
                <span>
                  Direct Local runs your own CLI under your host account login. A worktree isolates
                  files, not privileges — never treat Direct Local as sandboxed.
                </span>
              </div>
            )}

            <Switch
              label="Copy shared build caches into worktrees (copy-on-write)"
              description="Speeds up dependencies and builds across parallel worktrees."
              checked={copyCaches}
              onChange={(e) => setCopyCaches(e.target.checked)}
              size="sm"
            />
          </div>

          <div className="sf-fleet-modal__matrix">
            <div className="sf-fleet-modal__matrix-head">
              <h4 className="sf-fleet-modal__h">
                Agent &amp; model matrix ({variants.length}/{MAX_FLEET_VARIANTS})
              </h4>
              <div className="sf-fleet-modal__add-row">
                {AGENT_CATALOG.map((entry) => (
                  <Button
                    key={entry.id}
                    variant="secondary"
                    size="sm"
                    disabled={variants.length >= MAX_FLEET_VARIANTS}
                    onClick={() => addHarnessVariant(entry.id)}
                  >
                    + {entry.displayName}
                  </Button>
                ))}
              </div>
            </div>

            <div className="sf-fleet-modal__variants">
              {variants.map((variant, idx) => {
                const catalog = getHarnessEntry(variant.harness);
                const planVariant = previewResult.ok ? previewResult.plan.variants[idx] : undefined;
                return (
                  <Card key={variant.id}>
                    <CardContent className="sf-fleet-modal__variant-row">
                      <div className="sf-fleet-modal__variant-fields">
                        <Badge tone="info">{catalog?.displayName ?? variant.harness}</Badge>
                        <input
                          type="text"
                          className="sf-fleet-modal__input"
                          aria-label={`Variant ${idx + 1} label`}
                          value={variant.label}
                          onChange={(e) => updateVariant(variant.id, { label: e.target.value })}
                          placeholder="Variant label"
                        />
                        <select
                          className="sf-fleet-modal__select"
                          aria-label={`Variant ${idx + 1} model`}
                          value={variant.model ?? catalog?.defaultModel ?? ""}
                          onChange={(e) => updateVariant(variant.id, { model: e.target.value })}
                        >
                          {(catalog?.models ?? []).map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label} ({money(m.estimatedCostPerRunUsd)})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="sf-fleet-modal__variant-meta">
                        {planVariant && (
                          <code className="sf-muted sf-fleet-modal__branch">
                            {planVariant.branch}
                          </code>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={variants.length <= 1}
                          onClick={() => removeVariant(variant.id)}
                          aria-label={`Remove ${variant.label}`}
                        >
                          Remove
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </div>

          {!previewResult.ok && prompt.trim().length > 0 && (
            <ul className="sf-fleet-modal__errors" role="alert">
              {previewResult.errors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          )}

          {launchError && (
            <p className="sf-fleet-modal__error-line" role="alert">
              {launchError}
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}

const launcherCss = /* css */ `
.sf-fleet-modal {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  font-family: var(--sf-font);
  color: var(--sf-ink);
}

.sf-fleet-modal__repo-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 0.75rem;
}

.sf-fleet-modal__mode-box {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 0.75rem;
  border: 1px solid var(--sf-border);
  border-radius: var(--sf-radius);
  background: var(--sf-tray);
}

.sf-fleet-modal__mode-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.sf-fleet-modal__h {
  margin: 0;
  font-family: var(--sf-display);
  font-size: 0.85rem;
  font-weight: 600;
}

.sf-fleet-modal__sub {
  margin: 0.15rem 0 0;
  font-size: 0.78rem;
}

.sf-fleet-modal__notice {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.5rem 0.65rem;
  border-radius: var(--sf-radius-sm);
  font-size: 0.78rem;
}

.sf-fleet-modal__notice--sandbox {
  background: var(--sf-pass-bg);
  color: var(--sf-pass-fg);
}

.sf-fleet-modal__notice--byos {
  background: var(--sf-waiting-bg);
  color: var(--sf-waiting-fg);
  border: 1px solid var(--sf-waiting-border);
}

.sf-fleet-modal__matrix {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.sf-fleet-modal__matrix-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.sf-fleet-modal__add-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.sf-fleet-modal__variants {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.sf-fleet-modal__variant-row {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.sf-fleet-modal__variant-fields {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.sf-fleet-modal__input,
.sf-fleet-modal__select {
  height: 30px;
  padding: 0 0.5rem;
  border: 1px solid var(--sf-border);
  border-radius: var(--sf-radius-sm);
  background: var(--sf-surface);
  color: var(--sf-ink);
  font-family: var(--sf-font);
  font-size: 0.8rem;
}

.sf-fleet-modal__input {
  flex: 1 1 140px;
  min-width: 120px;
}

.sf-fleet-modal__select {
  flex: 1 1 160px;
  min-width: 140px;
  font-family: var(--sf-mono);
}

.sf-fleet-modal__variant-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.sf-fleet-modal__branch {
  font-size: 0.74rem;
  font-family: var(--sf-mono);
}

.sf-fleet-modal__errors {
  margin: 0;
  padding: 0.5rem 0.75rem 0.5rem 1.5rem;
  background: var(--sf-fail-bg);
  color: var(--sf-fail-fg);
  border: 1px solid var(--sf-fail-border);
  border-radius: var(--sf-radius-sm);
  font-size: 0.78rem;
}

.sf-fleet-modal__error-line {
  margin: 0;
  color: var(--sf-fail-fg);
  font-size: 0.8rem;
}

.sf-fleet-modal__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  width: 100%;
}

.sf-fleet-modal__cost {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.82rem;
}

.sf-fleet-modal__footer-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
`;
