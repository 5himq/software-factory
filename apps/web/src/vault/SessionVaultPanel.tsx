import type { ContextSearchHit, RunSummary, SessionVaultHit } from "@agentrail/contracts";
import { useId, useMemo, useState } from "react";
import { Badge, type BadgeTone } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "../components/ui/card.tsx";
import { EmptyState } from "../components/ui/empty-state.tsx";
import { SegmentedControl } from "../components/ui/segmented-control.tsx";
import { TextField } from "../components/ui/text-field.tsx";
import {
  mergeVaultSources,
  type RankedVaultHit,
  splitHighlightSegments,
  type VaultSourceFilter,
} from "./model.ts";

export type SessionVaultPanelProps = {
  daemonHits: readonly SessionVaultHit[];
  runs: readonly RunSummary[];
  contextHits: readonly ContextSearchHit[];
  initialQuery?: string;
  nowMs?: number;
  onSelectHit?: (hit: RankedVaultHit) => void;
  className?: string;
};

const SOURCE_META: Record<
  SessionVaultHit["source"],
  { label: string; tone: BadgeTone; cta: string }
> = {
  run: { label: "Run", tone: "info", cta: "Open run" },
  pty: { label: "Terminal", tone: "purple", cta: "Attach session" },
  context: { label: "Context", tone: "success", cta: "Open record" },
};

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = splitHighlightSegments(text, query);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.matched ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: highlight segments are derived directly from text order
          <mark key={idx} className="sf-vault__mark">
            {seg.text}
          </mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: highlight segments are derived directly from text order
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export function SessionVaultPanel({
  daemonHits,
  runs,
  contextHits,
  initialQuery = "",
  nowMs,
  onSelectHit,
  className,
}: SessionVaultPanelProps) {
  const harnessFilterId = useId();
  const repoFilterId = useId();

  const [query, setQuery] = useState(initialQuery);
  const [source, setSource] = useState<VaultSourceFilter>("all");
  const [harness, setHarness] = useState("");
  const [repo, setRepo] = useState("");

  const unfiltered = useMemo(
    () => mergeVaultSources(daemonHits, runs, contextHits, { nowMs }),
    [daemonHits, runs, contextHits, nowMs],
  );

  const harnessOptions = useMemo(() => {
    const set = new Set<string>();
    for (const hit of unfiltered) {
      if (hit.harness) set.add(hit.harness);
    }
    return [...set].sort();
  }, [unfiltered]);

  const repoOptions = useMemo(() => {
    const set = new Set<string>();
    for (const hit of unfiltered) {
      if (hit.repo) set.add(hit.repo);
    }
    return [...set].sort();
  }, [unfiltered]);

  const counts = useMemo(() => {
    let run = 0;
    let pty = 0;
    let context = 0;
    for (const hit of unfiltered) {
      if (hit.source === "run") run += 1;
      else if (hit.source === "pty") pty += 1;
      else context += 1;
    }
    return { all: unfiltered.length, run, pty, context };
  }, [unfiltered]);

  const hits = useMemo(
    () =>
      mergeVaultSources(daemonHits, runs, contextHits, {
        query,
        source,
        ...(harness ? { harness } : {}),
        ...(repo ? { repo } : {}),
        nowMs,
      }),
    [daemonHits, runs, contextHits, query, source, harness, repo, nowMs],
  );

  return (
    <>
      <style href="sf-session-vault" precedence="default">
        {vaultCss}
      </style>
      <section
        className={["sf-vault", className].filter(Boolean).join(" ")}
        aria-label="Session Vault search"
      >
        <header className="sf-vault__header">
          <div className="sf-vault__title-row">
            <h2 className="sf-vault__title">Session Vault</h2>
            <Badge tone="neutral">Local FTS5 · Redacted</Badge>
            <span className="sf-muted sf-vault__count">
              {`${hits.length} ${hits.length === 1 ? "match" : "matches"}`}
            </span>
          </div>

          <div className="sf-vault__controls">
            <div className="sf-vault__search">
              <TextField
                aria-label="Search Session Vault"
                placeholder="Search runs, terminal transcripts, and team context..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                clearable
                onClear={() => setQuery("")}
                size="sm"
              />
            </div>

            <SegmentedControl<VaultSourceFilter>
              size="sm"
              aria-label="Vault source filter"
              value={source}
              onChange={setSource}
              options={[
                { value: "all", label: "All", count: counts.all },
                { value: "run", label: "Runs", count: counts.run },
                { value: "pty", label: "Terminals", count: counts.pty },
                { value: "context", label: "Context", count: counts.context },
              ]}
            />

            <div className="sf-vault__filters">
              <label htmlFor={harnessFilterId} className="sf-sr">
                Filter by harness
              </label>
              <select
                id={harnessFilterId}
                className="sf-vault__select"
                value={harness}
                onChange={(e) => setHarness(e.target.value)}
              >
                <option value="">All harnesses</option>
                {harnessOptions.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>

              <label htmlFor={repoFilterId} className="sf-sr">
                Filter by repository
              </label>
              <select
                id={repoFilterId}
                className="sf-vault__select"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
              >
                <option value="">All repositories</option>
                {repoOptions.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </header>

        {hits.length === 0 ? (
          <EmptyState
            title="No matching vault records"
            text="Try broadening your query or clearing the source, harness, or repository filters."
            action={
              query || source !== "all" || harness || repo ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setQuery("");
                    setSource("all");
                    setHarness("");
                    setRepo("");
                  }}
                >
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="sf-vault__results" aria-label="Search results">
            {hits.map((hit) => {
              const meta = SOURCE_META[hit.source];
              return (
                <li key={`${hit.source}:${hit.id}`}>
                  <Card interactive={Boolean(onSelectHit)}>
                    <CardHeader
                      title={
                        onSelectHit ? (
                          <button
                            type="button"
                            className="sf-vault__hit-title"
                            onClick={() => onSelectHit(hit)}
                          >
                            <HighlightedText text={hit.title} query={query} />
                          </button>
                        ) : (
                          <HighlightedText text={hit.title} query={query} />
                        )
                      }
                      description={
                        <span className="sf-vault__hit-meta">
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                          {hit.harness && <Badge tone="neutral">{hit.harness}</Badge>}
                          {hit.repo && <code>{hit.repo}</code>}
                          {hit.runId && <code>{hit.runId}</code>}
                          {hit.sessionId && <code>{hit.sessionId}</code>}
                          <time className="sf-muted sf-mono" dateTime={hit.updatedAt}>
                            {hit.updatedAt}
                          </time>
                        </span>
                      }
                      action={
                        onSelectHit ? (
                          <Button variant="secondary" size="sm" onClick={() => onSelectHit(hit)}>
                            {meta.cta}
                          </Button>
                        ) : undefined
                      }
                    />
                    {hit.snippet && (
                      <CardContent>
                        <p className="sf-vault__snippet">
                          <HighlightedText text={hit.snippet} query={query} />
                        </p>
                      </CardContent>
                    )}
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

const vaultCss = /* css */ `
.sf-vault {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  font-family: var(--sf-font);
  color: var(--sf-ink);
}

.sf-vault__header {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding: 0.75rem;
  border: 1px solid var(--sf-border);
  border-radius: var(--sf-radius);
  background: var(--sf-surface);
}

.sf-vault__title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.sf-vault__title {
  margin: 0;
  font-family: var(--sf-display);
  font-size: 0.95rem;
  font-weight: 600;
}

.sf-vault__count {
  margin-left: auto;
  font-size: 0.78rem;
  font-family: var(--sf-mono);
}

.sf-vault__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.sf-vault__search {
  flex: 1 1 240px;
  min-width: 200px;
}

.sf-vault__filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.sf-vault__select {
  height: 28px;
  padding: 0 0.5rem;
  border: 1px solid var(--sf-border);
  border-radius: var(--sf-radius-sm);
  background: var(--sf-surface);
  color: var(--sf-ink);
  font-family: var(--sf-mono);
  font-size: 0.76rem;
}

.sf-vault__results {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.sf-vault__hit-title {
  all: unset;
  cursor: pointer;
  color: inherit;
  font: inherit;
}

.sf-vault__hit-title:focus-visible {
  outline: 2px solid var(--sf-focus);
  outline-offset: 2px;
  border-radius: var(--sf-radius-sm);
}

.sf-vault__hit-meta {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.76rem;
}

.sf-vault__snippet {
  margin: 0;
  font-size: 0.82rem;
  line-height: 1.45;
  color: var(--sf-muted);
}

.sf-vault__mark {
  background: var(--sf-waiting-bg);
  color: var(--sf-ink);
  padding: 0 2px;
  border-radius: 2px;
  font-weight: 600;
}
`;
