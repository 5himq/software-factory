import { type FormEvent, useState } from "react";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "../components/ui/card.tsx";
import { EmptyState } from "../components/ui/empty-state.tsx";
import { Switch } from "../components/ui/switch.tsx";
import { TextField } from "../components/ui/text-field.tsx";
import {
  type AccountFailoverPolicy,
  type AccountProfile,
  DEFAULT_ACCOUNT_FAILOVER_POLICY,
  selectNextAccountProfile,
} from "./model.ts";

export type AccountFailoverPanelProps = {
  profiles: readonly AccountProfile[];
  policy?: AccountFailoverPolicy;
  nowMs?: number;
  onProfilesChange?: (profiles: AccountProfile[]) => void;
  onPolicyChange?: (policy: AccountFailoverPolicy) => void;
  className?: string;
};

const COOLDOWN_OPTIONS_MINUTES = [5, 15, 30, 60] as const;

function formatCooldownRemaining(untilMs: number | undefined, nowMs: number): string | null {
  if (untilMs === undefined || untilMs <= nowMs) return null;
  const remainingMin = Math.max(1, Math.ceil((untilMs - nowMs) / 60_000));
  return `${remainingMin}m cooldown`;
}

export function AccountFailoverPanel({
  profiles,
  policy = DEFAULT_ACCOUNT_FAILOVER_POLICY,
  nowMs = Date.now(),
  onProfilesChange,
  onPolicyChange,
  className,
}: AccountFailoverPanelProps) {
  const [newLabel, setNewLabel] = useState("");
  const [newProvider, setNewProvider] = useState("anthropic");
  const [newHint, setNewHint] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const cooldownMinutes = Math.round(policy.defaultCooldownMs / 60_000);

  function handleToggleEnabled(enabled: boolean) {
    onPolicyChange?.({ ...policy, enabled });
  }

  function handleCooldownChange(minutes: number) {
    onPolicyChange?.({ ...policy, defaultCooldownMs: minutes * 60_000 });
  }

  function handleToggleProfile(profileId: string, enabled: boolean) {
    const next = profiles.map((p) => (p.id === profileId ? { ...p, enabled } : p));
    onProfilesChange?.(next);
  }

  function handleAddProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = newLabel.trim();
    const provider = newProvider.trim().toLowerCase();
    if (!label || !provider) return;
    const nextPriority = profiles.reduce((max, p) => Math.max(max, p.priority), 0) + 1;
    const created: AccountProfile = {
      id: `prof_${provider}_${Date.now().toString(36)}`,
      label,
      provider,
      priority: nextPriority,
      enabled: true,
      ...(newHint.trim() ? { accountHint: newHint.trim().slice(0, 64) } : {}),
    };
    onProfilesChange?.([...profiles, created]);
    setNewLabel("");
    setNewHint("");
    setFeedback(
      `Added backup profile "${label}". Credentials remain in your OS Keychain / CLI login.`,
    );
  }

  function handleSimulateFailover(profileId: string) {
    const result = selectNextAccountProfile(profiles, profileId, nowMs, policy, "rate_limited");
    onProfilesChange?.(result.updatedProfiles);
    if (result.auditEvent) {
      onPolicyChange?.({
        ...policy,
        auditLog: [result.auditEvent, ...policy.auditLog].slice(0, 50),
      });
    }
    if (result.ok) {
      setFeedback(`Failover switched from ${profileId} to ${result.selectedProfile.label}.`);
    } else {
      setFeedback(`Failover did not switch (${result.reason.replaceAll("_", " ")}).`);
    }
  }

  const ordered = [...profiles].sort(
    (a, b) => a.provider.localeCompare(b.provider) || a.priority - b.priority,
  );

  return (
    <>
      <style href="sf-account-failover" precedence="default">
        {failoverCss}
      </style>
      <section
        className={["sf-failover", className].filter(Boolean).join(" ")}
        aria-label="Account failover configuration"
      >
        <Card>
          <CardHeader
            title="Rate-Limit Account Failover"
            description="Automatically rotate to a backup provider profile when a subscription hits rate limits. Audit logs never store secrets or API keys."
            action={
              <Badge tone={policy.enabled ? "success" : "neutral"}>
                {policy.enabled ? "Auto-failover on" : "Disabled"}
              </Badge>
            }
          />
          <CardContent>
            <div className="sf-failover__controls">
              <Switch
                label="Enable automatic rate-limit failover"
                description="Cooldown rate-limited profiles and promote the next healthy backup for the same provider."
                checked={policy.enabled}
                onChange={(e) => handleToggleEnabled(e.target.checked)}
              />
              <div className="sf-failover__cooldown-row">
                <span className="sf-failover__label">Default cooldown window:</span>
                <div className="sf-failover__cooldown-pills">
                  {COOLDOWN_OPTIONS_MINUTES.map((mins) => (
                    <Button
                      key={mins}
                      variant={cooldownMinutes === mins ? "primary" : "secondary"}
                      size="sm"
                      onClick={() => handleCooldownChange(mins)}
                    >
                      {mins}m
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            {feedback && (
              <p className="sf-failover__feedback" role="status">
                {feedback}
              </p>
            )}

            <div className="sf-failover__profiles">
              <h4 className="sf-failover__h">Configured profiles ({ordered.length})</h4>
              {ordered.length === 0 ? (
                <EmptyState
                  title="No backup profiles configured"
                  text="Add secondary provider profiles below to enable deterministic rate-limit failover."
                  bare
                />
              ) : (
                <ul className="sf-failover__list">
                  {ordered.map((profile) => {
                    const cooldownText = formatCooldownRemaining(profile.cooldownUntilMs, nowMs);
                    return (
                      <li key={profile.id} className="sf-failover__item">
                        <div className="sf-failover__item-main">
                          <strong>{profile.label}</strong>
                          <Badge tone="neutral">{profile.provider}</Badge>
                          <Badge tone="info">P{profile.priority}</Badge>
                          {profile.accountHint && (
                            <span className="sf-muted sf-mono">{profile.accountHint}</span>
                          )}
                          {cooldownText ? (
                            <Badge tone="warning">{cooldownText}</Badge>
                          ) : profile.enabled ? (
                            <Badge tone="success">Ready</Badge>
                          ) : (
                            <Badge tone="neutral">Paused</Badge>
                          )}
                        </div>
                        <div className="sf-failover__item-actions">
                          <Switch
                            aria-label={`Enable ${profile.label}`}
                            size="sm"
                            checked={profile.enabled}
                            onChange={(e) => handleToggleProfile(profile.id, e.target.checked)}
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => handleSimulateFailover(profile.id)}
                          >
                            Test failover
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <form className="sf-failover__add-form" onSubmit={handleAddProfile}>
              <TextField
                label="Profile label"
                placeholder="Anthropic Backup Seat"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                size="sm"
              />
              <TextField
                label="Provider"
                placeholder="anthropic"
                value={newProvider}
                onChange={(e) => setNewProvider(e.target.value)}
                size="sm"
              />
              <TextField
                label="Non-secret hint"
                optional
                placeholder="org-backup-keychain"
                value={newHint}
                onChange={(e) => setNewHint(e.target.value)}
                size="sm"
              />
              <Button variant="secondary" size="sm" type="submit" disabled={!newLabel.trim()}>
                Add profile
              </Button>
            </form>

            <div className="sf-failover__audit">
              <h4 className="sf-failover__h">Failover audit trail ({policy.auditLog.length})</h4>
              {policy.auditLog.length === 0 ? (
                <p className="sf-muted sf-failover__empty">No failover events recorded yet.</p>
              ) : (
                <ul className="sf-failover__audit-list">
                  {policy.auditLog.map((ev) => (
                    <li key={ev.id} className="sf-failover__audit-row">
                      <Badge
                        tone={
                          ev.outcome === "switched"
                            ? "info"
                            : ev.outcome === "exhausted"
                              ? "danger"
                              : "warning"
                        }
                      >
                        {ev.outcome.replaceAll("_", " ")}
                      </Badge>
                      <span className="sf-mono">
                        {ev.provider}: {ev.fromProfileId}
                        {ev.toProfileId ? ` → ${ev.toProfileId}` : ""}
                      </span>
                      <span className="sf-muted">({ev.reason.replaceAll("_", " ")})</span>
                      <time className="sf-muted sf-mono" dateTime={new Date(ev.atMs).toISOString()}>
                        {new Date(ev.atMs).toISOString()}
                      </time>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </CardContent>
        </Card>
      </section>
    </>
  );
}

const failoverCss = /* css */ `
.sf-failover {
  font-family: var(--sf-font);
  color: var(--sf-ink);
}

.sf-failover__controls {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--sf-border);
}

.sf-failover__cooldown-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.sf-failover__label {
  font-size: 0.8rem;
  color: var(--sf-muted);
}

.sf-failover__cooldown-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.sf-failover__feedback {
  margin: 0.65rem 0 0;
  padding: 0.45rem 0.65rem;
  border-radius: var(--sf-radius-sm);
  background: var(--sf-running-bg);
  color: var(--sf-running-fg);
  font-size: 0.78rem;
}

.sf-failover__profiles,
.sf-failover__audit {
  margin-top: 0.9rem;
}

.sf-failover__h {
  margin: 0 0 0.5rem;
  font-family: var(--sf-display);
  font-size: 0.82rem;
  font-weight: 600;
}

.sf-failover__list,
.sf-failover__audit-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.sf-failover__item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.5rem 0.65rem;
  border: 1px solid var(--sf-border);
  border-radius: var(--sf-radius-sm);
  background: var(--sf-tray);
}

.sf-failover__item-main,
.sf-failover__item-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.82rem;
}

.sf-failover__add-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  align-items: end;
  gap: 0.5rem;
  margin-top: 0.9rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--sf-border);
}

.sf-failover__audit-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.76rem;
  padding: 0.35rem 0.5rem;
  border-radius: var(--sf-radius-sm);
  background: var(--sf-tray);
}

.sf-failover__empty {
  margin: 0;
  font-size: 0.78rem;
}
`;
