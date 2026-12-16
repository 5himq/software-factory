import type { DesignModeElementPayload } from "@agentrail/contracts";
import { type FormEvent, type MouseEvent, type ReactNode, useId, useMemo, useState } from "react";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent, CardHeader } from "../components/ui/card.tsx";
import { EmptyState } from "../components/ui/empty-state.tsx";
import { SegmentedControl } from "../components/ui/segmented-control.tsx";
import { TextArea } from "../components/ui/text-area.tsx";
import {
  buildDesignModePrompt,
  buildInspectorBridgeScript,
  canGoBackPreview,
  canGoForwardPreview,
  createDesignAnnotation,
  createPreviewHistory,
  type DesignAnnotation,
  type DesignAnnotationPin,
  type DesignModePromptResult,
  getViewportPreset,
  goBackPreview,
  goForwardPreview,
  navigatePreview,
  type PreviewTarget,
  type PreviewTargetKind,
  VIEWPORT_PRESETS,
  type ViewportPreset,
  type ViewportPresetId,
  validatePreviewTarget,
  validatePreviewUrl,
} from "./model.ts";

export type BrowserPreviewPaneProps = {
  /** Auto-detected localhost worktree ports and Software Factory review preview targets. */
  targets: readonly PreviewTarget[];
  /** Optional initial target URL. Defaults to the first valid target. */
  initialTargetUrl?: string;
  /** Optional list of verified HTTPS origins permitted for `review_preview` targets. */
  allowedReviewOrigins?: readonly string[];
  /** Controlled selected DOM element from Design Mode capture. */
  selectedElement?: DesignModeElementPayload | null;
  /** Existing callout annotations for the current preview. */
  annotations?: readonly DesignAnnotation[];
  onNavigate?: (target: PreviewTarget) => void;
  onDesignModeChange?: (enabled: boolean) => void;
  onSelectElement?: (payload: DesignModeElementPayload | null) => void;
  onAnnotate?: (annotation: DesignAnnotation) => void;
  onSendToAgent?: (prompt: Extract<DesignModePromptResult, { ok: true }>) => void | Promise<void>;
  onCreateWorkItem?: (
    prompt: Extract<DesignModePromptResult, { ok: true }>,
  ) => void | Promise<void>;
  /** Optional host bridge (Electron webview/CDP) to inject the read-only inspector script. */
  onInjectInspector?: (script: string) => void;
  /** Optional custom viewport surface (e.g. Electron WebContentsView host container). */
  renderViewport?: (args: {
    target: PreviewTarget | undefined;
    viewport: ViewportPreset;
    designMode: boolean;
    reloadNonce: number;
  }) => ReactNode;
  className?: string;
};

const TARGET_KIND_LABEL: Record<PreviewTargetKind, string> = {
  local_dev: "Local dev",
  review_preview: "Review preview",
};

export function BrowserPreviewPane({
  targets,
  initialTargetUrl,
  allowedReviewOrigins,
  selectedElement = null,
  annotations = [],
  onNavigate,
  onDesignModeChange,
  onSelectElement,
  onAnnotate,
  onSendToAgent,
  onCreateWorkItem,
  onInjectInspector,
  renderViewport,
  className,
}: BrowserPreviewPaneProps) {
  const targetSelectId = useId();
  const addressInputId = useId();

  const validTargets = useMemo(() => {
    const valid: PreviewTarget[] = [];
    for (const candidate of targets) {
      const checked = validatePreviewTarget(candidate, allowedReviewOrigins);
      if (checked.ok) valid.push(checked.target);
    }
    return valid;
  }, [targets, allowedReviewOrigins]);

  const initialTarget = useMemo(() => {
    if (initialTargetUrl) {
      const match = validTargets.find((t) => t.url === initialTargetUrl);
      if (match) return match;
    }
    return validTargets[0];
  }, [initialTargetUrl, validTargets]);

  const [history, setHistory] = useState(() => createPreviewHistory(initialTarget?.url));
  const [customTargets, setCustomTargets] = useState<PreviewTarget[]>([]);
  const [addressDraft, setAddressDraft] = useState(initialTarget?.url ?? "");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [viewportId, setViewportId] = useState<ViewportPresetId>("desktop");
  const [designMode, setDesignMode] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [instruction, setInstruction] = useState("");
  const [pin, setPin] = useState<DesignAnnotationPin | undefined>(undefined);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<"agent" | "work_item" | null>(null);

  const allTargets = useMemo(() => {
    const byUrl = new Map<string, PreviewTarget>();
    for (const t of validTargets) byUrl.set(t.url, t);
    for (const t of customTargets) {
      if (!byUrl.has(t.url)) byUrl.set(t.url, t);
    }
    return [...byUrl.values()];
  }, [validTargets, customTargets]);

  const currentUrl = history.index >= 0 ? history.entries[history.index] : undefined;
  const activeTarget = useMemo(
    () => allTargets.find((t) => t.url === currentUrl) ?? allTargets[0],
    [allTargets, currentUrl],
  );
  const viewport = getViewportPreset(viewportId);

  function commitNavigation(target: PreviewTarget) {
    setUrlError(null);
    setAddressDraft(target.url);
    setHistory((prev) => navigatePreview(prev, target.url));
    onNavigate?.(target);
  }

  function handleSelectTarget(nextUrl: string) {
    const found = allTargets.find((t) => t.url === nextUrl);
    if (!found) return;
    commitNavigation(found);
  }

  function handleAddressSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = addressDraft.trim();
    const kind: PreviewTargetKind = trimmed.startsWith("https://")
      ? activeTarget?.kind === "local_dev" &&
        (trimmed.includes("://localhost") || trimmed.includes("://127.0.0.1"))
        ? "local_dev"
        : "review_preview"
      : "local_dev";
    const checked = validatePreviewUrl(trimmed, kind, allowedReviewOrigins);
    if (!checked.ok) {
      setUrlError(checked.error);
      return;
    }
    const existing = allTargets.find((t) => t.url === checked.normalizedUrl);
    if (existing) {
      commitNavigation(existing);
      return;
    }
    const nextTarget: PreviewTarget = {
      kind,
      url: checked.normalizedUrl,
      label: kind === "local_dev" ? `Local ${checked.port ?? ""}`.trim() : checked.origin,
      ...(checked.port !== undefined ? { port: checked.port } : {}),
    };
    setCustomTargets((prev) => [...prev, nextTarget]);
    commitNavigation(nextTarget);
  }

  function handleBack() {
    setHistory((prev) => {
      const next = goBackPreview(prev);
      const url = next.entries[next.index];
      if (url) {
        setAddressDraft(url);
        const match = allTargets.find((t) => t.url === url);
        if (match) onNavigate?.(match);
      }
      return next;
    });
  }

  function handleForward() {
    setHistory((prev) => {
      const next = goForwardPreview(prev);
      const url = next.entries[next.index];
      if (url) {
        setAddressDraft(url);
        const match = allTargets.find((t) => t.url === url);
        if (match) onNavigate?.(match);
      }
      return next;
    });
  }

  function handleReload() {
    setReloadNonce((n) => n + 1);
  }

  function handleToggleDesignMode() {
    const next = !designMode;
    setDesignMode(next);
    onDesignModeChange?.(next);
    if (next) {
      onInjectInspector?.(buildInspectorBridgeScript());
    }
  }

  function handleScreenshotClick(event: MouseEvent<HTMLButtonElement>) {
    if (!selectedElement) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    const nextPin: DesignAnnotationPin = { x, y };
    setPin(nextPin);
    const created = createDesignAnnotation({
      id: `ann_${Date.now().toString(36)}`,
      label: instruction.trim() || `Callout on ${selectedElement.selector}`,
      boundingBox: selectedElement.boundingBox,
      pin: nextPin,
      element: selectedElement,
    });
    if (created.ok) {
      onAnnotate?.(created.annotation);
    }
  }

  async function submitPrompt(destination: "agent" | "work_item") {
    if (!selectedElement) {
      setSubmitError("Select an element in Design Mode before sending a prompt.");
      return;
    }
    setSubmitError(null);
    setSubmitNotice(null);

    const payloadWithPin: DesignModeElementPayload = pin
      ? {
          ...selectedElement,
          annotationNote:
            selectedElement.annotationNote ??
            `Pinned callout at (${Math.round(pin.x * 100)}%, ${Math.round(pin.y * 100)}%)`,
        }
      : selectedElement;

    const built = buildDesignModePrompt(payloadWithPin, instruction);
    if (!built.ok) {
      setSubmitError(built.error);
      return;
    }

    setSubmitting(destination);
    try {
      if (destination === "agent") {
        await onSendToAgent?.(built);
        setSubmitNotice("Design prompt sent to agent.");
      } else {
        await onCreateWorkItem?.(built);
        setSubmitNotice("Created new work item from Design Mode capture.");
      }
      setInstruction("");
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Could not submit Design Mode prompt.");
    } finally {
      setSubmitting(null);
    }
  }

  const showInspector = designMode || selectedElement !== null;
  const computedStyleRows = selectedElement
    ? Object.entries(selectedElement.computedStyles).sort(([a], [b]) => a.localeCompare(b))
    : [];

  return (
    <>
      <style href="sf-preview-pane" precedence="default">
        {previewCss}
      </style>
      <section
        className={["sf-preview", className].filter(Boolean).join(" ")}
        aria-label="Browser preview"
        data-design-mode={designMode ? "on" : "off"}
      >
        <header className="sf-preview__toolbar">
          <nav className="sf-preview__nav" aria-label="Browser navigation">
            <Button
              variant="ghost"
              size="sm"
              disabled={!canGoBackPreview(history)}
              onClick={handleBack}
              aria-label="Back"
            >
              ←
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!canGoForwardPreview(history)}
              onClick={handleForward}
              aria-label="Forward"
            >
              →
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!activeTarget}
              onClick={handleReload}
              aria-label="Reload preview"
            >
              ↻
            </Button>
          </nav>

          <div className="sf-preview__target">
            <label htmlFor={targetSelectId} className="sf-sr">
              Preview target
            </label>
            <select
              id={targetSelectId}
              className="sf-preview__select"
              value={activeTarget?.url ?? ""}
              onChange={(e) => handleSelectTarget(e.target.value)}
              disabled={allTargets.length === 0}
            >
              {allTargets.length === 0 ? (
                <option value="">No active preview targets</option>
              ) : (
                allTargets.map((t) => (
                  <option key={t.url} value={t.url}>
                    [{TARGET_KIND_LABEL[t.kind]}] {t.label}
                  </option>
                ))
              )}
            </select>
          </div>

          <form className="sf-preview__address" onSubmit={handleAddressSubmit}>
            <label htmlFor={addressInputId} className="sf-sr">
              Preview URL
            </label>
            <input
              id={addressInputId}
              type="url"
              className="sf-preview__url-input"
              value={addressDraft}
              onChange={(e) => {
                setAddressDraft(e.target.value);
                if (urlError) setUrlError(null);
              }}
              placeholder="http://127.0.0.1:5173/"
              spellCheck={false}
              aria-invalid={urlError ? true : undefined}
            />
            <Button variant="secondary" size="sm" type="submit">
              Go
            </Button>
          </form>

          <div className="sf-preview__controls">
            <SegmentedControl<ViewportPresetId>
              size="sm"
              aria-label="Viewport preset"
              value={viewportId}
              onChange={setViewportId}
              options={VIEWPORT_PRESETS.map((preset) => ({
                value: preset.id,
                label: preset.label,
              }))}
            />
            <Button
              variant={designMode ? "primary" : "secondary"}
              size="sm"
              aria-pressed={designMode}
              onClick={handleToggleDesignMode}
            >
              {designMode ? "Design Mode: On" : "Design Mode"}
            </Button>
          </div>
        </header>

        {urlError && (
          <div className="sf-preview__banner sf-preview__banner--error" role="alert">
            {urlError}
          </div>
        )}

        {designMode && (
          <div className="sf-preview__banner sf-preview__banner--design" role="status">
            <Badge tone="info" dot live>
              Design Mode
            </Badge>
            <span>
              Click any element in the preview to inspect its selector, computed styles, and compose
              a grounded prompt. Cookies, storage, and password fields are never captured.
            </span>
          </div>
        )}

        <div className="sf-preview__body" data-inspector={showInspector ? "open" : "closed"}>
          <div className="sf-preview__stage">
            <div className="sf-preview__meta-strip">
              {activeTarget ? (
                <>
                  <Badge tone={activeTarget.kind === "review_preview" ? "purple" : "neutral"}>
                    {TARGET_KIND_LABEL[activeTarget.kind]}
                  </Badge>
                  <code className="sf-preview__meta-url">{activeTarget.url}</code>
                  {activeTarget.worktreePath && (
                    <span className="sf-muted sf-mono">{activeTarget.worktreePath}</span>
                  )}
                </>
              ) : (
                <span className="sf-muted">No target selected</span>
              )}
              <span className="sf-preview__viewport-pill sf-mono">{viewport.summary}</span>
            </div>

            <div className="sf-preview__frame-wrap">
              {renderViewport ? (
                renderViewport({
                  target: activeTarget,
                  viewport,
                  designMode,
                  reloadNonce,
                })
              ) : activeTarget ? (
                <div
                  className="sf-preview__frame-shell"
                  style={
                    viewport.width && viewport.height
                      ? { width: `${viewport.width}px`, height: `${viewport.height}px` }
                      : { width: "100%", height: "100%" }
                  }
                >
                  <iframe
                    key={`${activeTarget.url}#${reloadNonce}`}
                    title={`Preview: ${activeTarget.label}`}
                    src={activeTarget.url}
                    className="sf-preview__iframe"
                    sandbox="allow-scripts allow-forms allow-same-origin"
                    referrerPolicy="no-referrer"
                  />
                </div>
              ) : (
                <EmptyState
                  title="No preview server detected"
                  text="Start a worktree dev server on localhost or open a Software Factory review preview to inspect it here."
                  bare
                  tall
                />
              )}
            </div>
          </div>

          {showInspector && (
            <aside className="sf-preview__inspector" aria-label="Design Mode element inspector">
              <Card>
                <CardHeader
                  title="Element Inspector"
                  description={
                    selectedElement
                      ? `Selected <${selectedElement.tagName}> element`
                      : "Hover and click an element in the preview to inspect it."
                  }
                  action={
                    selectedElement ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setPin(undefined);
                          onSelectElement?.(null);
                        }}
                      >
                        Clear
                      </Button>
                    ) : (
                      <Badge tone="neutral">Waiting</Badge>
                    )
                  }
                />
                <CardContent>
                  {!selectedElement ? (
                    <EmptyState
                      title="Pick an element"
                      text="Toggle Design Mode and click any component on the page to capture its DOM selector, computed styles, and screenshot."
                      bare
                    />
                  ) : (
                    <div className="sf-preview__inspector-stack">
                      <div className="sf-preview__selector-row">
                        <Badge tone="info">&lt;{selectedElement.tagName}&gt;</Badge>
                        <code className="sf-preview__selector-code">
                          {selectedElement.selector}
                        </code>
                        <Badge tone="neutral">
                          {Math.round(selectedElement.boundingBox.width)}×
                          {Math.round(selectedElement.boundingBox.height)}px
                        </Badge>
                      </div>

                      {selectedElement.screenshotPngBase64 && (
                        <div className="sf-preview__shot-block">
                          <div className="sf-preview__subhead">
                            <span>Screenshot preview</span>
                            <span className="sf-muted">Click image to place callout pin</span>
                          </div>
                          <button
                            type="button"
                            className="sf-preview__shot-canvas"
                            onClick={handleScreenshotClick}
                            aria-label="Place Design Mode callout pin on screenshot"
                          >
                            <img
                              src={`data:image/png;base64,${selectedElement.screenshotPngBase64}`}
                              alt={`Captured preview of ${selectedElement.selector}`}
                              className="sf-preview__shot-img"
                            />
                            {pin && (
                              <span
                                className="sf-preview__pin"
                                style={{
                                  left: `${Math.round(pin.x * 100)}%`,
                                  top: `${Math.round(pin.y * 100)}%`,
                                }}
                                aria-hidden="true"
                              >
                                1
                              </span>
                            )}
                          </button>
                        </div>
                      )}

                      {computedStyleRows.length > 0 && (
                        <div className="sf-preview__styles-block">
                          <div className="sf-preview__subhead">
                            <span>Computed styles</span>
                            <span className="sf-muted">{computedStyleRows.length} properties</span>
                          </div>
                          <table className="sf-preview__styles-table">
                            <tbody>
                              {computedStyleRows.map(([prop, val]) => (
                                <tr key={prop}>
                                  <th scope="row">{prop}</th>
                                  <td>{val}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {annotations.length > 0 && (
                        <div className="sf-preview__styles-block">
                          <div className="sf-preview__subhead">
                            <span>Callout annotations</span>
                            <Badge tone="neutral" count={annotations.length} />
                          </div>
                          <ul className="sf-preview__ann-list">
                            {annotations.map((ann, idx) => (
                              <li key={ann.id}>
                                <Badge tone="info" count={idx + 1} />
                                <span>{ann.label}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="sf-preview__composer">
                        <TextArea
                          label="Instruction for agent"
                          placeholder="Describe the layout, visual, or behavior change for this element..."
                          value={instruction}
                          onChange={(e) => {
                            setInstruction(e.target.value);
                            if (submitError) setSubmitError(null);
                          }}
                          minRows={3}
                          maxRows={6}
                          maxLength={2000}
                          counter
                          error={submitError ?? undefined}
                        />
                        {submitNotice && (
                          <p className="sf-preview__notice" role="status">
                            {submitNotice}
                          </p>
                        )}
                        <div className="sf-preview__actions">
                          <Button
                            variant="primary"
                            size="sm"
                            loading={submitting === "agent"}
                            disabled={submitting !== null}
                            onClick={() => void submitPrompt("agent")}
                          >
                            Send to Agent
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            loading={submitting === "work_item"}
                            disabled={submitting !== null}
                            onClick={() => void submitPrompt("work_item")}
                          >
                            + New Work Item
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            </aside>
          )}
        </div>
      </section>
    </>
  );
}

const previewCss = /* css */ `
.sf-preview {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-height: 0;
  color: var(--sf-ink);
  font-family: var(--sf-font);
}

.sf-preview__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  background: var(--sf-surface);
  border: 1px solid var(--sf-border);
  border-radius: var(--sf-radius);
}

.sf-preview__nav {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}

.sf-preview__target {
  min-width: 180px;
}

.sf-preview__select,
.sf-preview__url-input {
  height: 30px;
  padding: 0 0.5rem;
  border: 1px solid var(--sf-border);
  border-radius: var(--sf-radius-sm);
  background: var(--sf-surface);
  color: var(--sf-ink);
  font-family: var(--sf-mono);
  font-size: 0.78rem;
}

.sf-preview__select:focus-visible,
.sf-preview__url-input:focus-visible {
  outline: 2px solid var(--sf-focus);
  outline-offset: 1px;
}

.sf-preview__address {
  display: flex;
  flex: 1 1 260px;
  align-items: center;
  gap: 0.35rem;
  min-width: 200px;
}

.sf-preview__url-input {
  flex: 1;
  min-width: 0;
}

.sf-preview__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.sf-preview__banner {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.45rem 0.75rem;
  border-radius: var(--sf-radius);
  font-size: 0.8rem;
}

.sf-preview__banner--error {
  background: var(--sf-fail-bg);
  color: var(--sf-fail-fg);
  border: 1px solid var(--sf-fail-border);
}

.sf-preview__banner--design {
  background: var(--sf-running-bg);
  color: var(--sf-running-fg);
  border: 1px solid var(--sf-border);
}

.sf-preview__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.75rem;
  min-height: 460px;
}

.sf-preview__body[data-inspector="open"] {
  grid-template-columns: minmax(0, 1fr) minmax(300px, 380px);
}

@media (max-width: 960px) {
  .sf-preview__body[data-inspector="open"] {
    grid-template-columns: minmax(0, 1fr);
  }
}

.sf-preview__stage {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--sf-border);
  border-radius: var(--sf-radius);
  background: var(--sf-tray);
  overflow: hidden;
  min-height: 440px;
}

.sf-preview__meta-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.65rem;
  border-bottom: 1px solid var(--sf-border);
  background: var(--sf-surface);
  font-size: 0.76rem;
}

.sf-preview__meta-url {
  font-family: var(--sf-mono);
  color: var(--sf-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sf-preview__viewport-pill {
  margin-left: auto;
  color: var(--sf-muted);
}

.sf-preview__frame-wrap {
  flex: 1;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  overflow: auto;
  padding: 0.75rem;
}

.sf-preview__frame-shell {
  max-width: 100%;
  border: 1px solid var(--sf-border-strong);
  border-radius: var(--sf-radius);
  background: var(--sf-surface);
  overflow: hidden;
  box-shadow: var(--sf-shadow);
}

.sf-preview__iframe {
  display: block;
  width: 100%;
  height: 100%;
  min-height: 400px;
  border: 0;
  background: #ffffff;
}

.sf-preview__inspector {
  min-width: 0;
}

.sf-preview__inspector-stack {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.sf-preview__selector-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}

.sf-preview__selector-code {
  font-family: var(--sf-mono);
  font-size: 0.76rem;
  word-break: break-all;
}

.sf-preview__subhead {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 0.75rem;
  font-weight: 600;
  font-family: var(--sf-display);
  margin-bottom: 0.35rem;
}

.sf-preview__shot-canvas {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  border: 1px solid var(--sf-border);
  border-radius: var(--sf-radius-sm);
  overflow: hidden;
  background: var(--sf-sunken);
  cursor: crosshair;
}

.sf-preview__shot-img {
  display: block;
  width: 100%;
  height: auto;
}

.sf-preview__pin {
  position: absolute;
  transform: translate(-50%, -50%);
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: var(--sf-primary);
  color: var(--sf-on-primary);
  font-family: var(--sf-display);
  font-size: 0.72rem;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 2px solid var(--sf-surface);
  box-shadow: var(--sf-shadow);
}

.sf-preview__styles-table {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--sf-mono);
  font-size: 0.74rem;
}

.sf-preview__styles-table th,
.sf-preview__styles-table td {
  text-align: left;
  padding: 0.2rem 0.35rem;
  border-bottom: 1px solid var(--sf-border);
}

.sf-preview__styles-table th {
  color: var(--sf-muted);
  font-weight: 500;
  width: 44%;
}

.sf-preview__ann-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  font-size: 0.78rem;
}

.sf-preview__ann-list li {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

.sf-preview__composer {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.sf-preview__notice {
  margin: 0;
  font-size: 0.78rem;
  color: var(--sf-pass-fg);
}

.sf-preview__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
`;
