/**
 * Pure model for "Design Mode", visual element feedback on a preview.
 *
 * Because sandbox previews enforce `frame-ancestors 'none'` (ADR-0020) and open in a separate
 * tab for security isolation, Design Mode provides a one-click copyable browser picker snippet
 * (safe to paste in the preview tab's DevTools console or run as a bookmarklet) that captures a
 * clicked element's CSS selector, tag, bounding box, computed styles, and text snippet as JSON.
 * Reviewers paste that capture (or enter a selector manually) and dispatch structured visual
 * feedback directly to the running agent.
 */

export type DesignCapture = {
  selector: string;
  tagName?: string;
  textSnippet?: string;
  url?: string;
  rect?: { x: number; y: number; width: number; height: number };
  computedStyles?: Record<string, string>;
  sourceLocation?: string;
};

/**
 * Self-contained browser snippet for the preview tab: highlights hovered elements, clicks once
 * to copy a compact JSON capture to clipboard (and logs it to console), then cleans itself up.
 */
export const DESIGN_MODE_PICKER_SNIPPET = `(() => {
  const box = document.createElement('div');
  Object.assign(box.style, {
    position: 'fixed', pointerEvents: 'none', zIndex: '2147483647',
    border: '2px solid #2563eb', background: 'rgba(37,99,235,0.12)',
    transition: 'all 40ms ease', borderRadius: '3px'
  });
  document.body.appendChild(box);
  const cssPath = (el) => {
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    for (let cur = el; cur && cur.nodeType === 1 && parts.length < 5; cur = cur.parentElement) {
      let s = cur.tagName.toLowerCase();
      const dt = cur.getAttribute('data-testid');
      if (dt) { parts.unshift(s + '[data-testid="' + dt + '"]'); break; }
      const cls = [...cur.classList].filter((c) => !c.startsWith('hover:')).slice(0, 2);
      if (cls.length) s += '.' + cls.map((c) => CSS.escape(c)).join('.');
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const onMove = (e) => {
    const r = e.target.getBoundingClientRect();
    Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  };
  const cleanup = () => {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    box.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') cleanup(); };
  const onClick = (e) => {
    e.preventDefault(); e.stopPropagation();
    const el = e.target;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const payload = {
      selector: cssPath(el),
      tagName: el.tagName.toLowerCase(),
      textSnippet: (el.innerText || '').trim().slice(0, 120),
      url: location.href,
      rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
      computedStyles: {
        color: cs.color, backgroundColor: cs.backgroundColor,
        fontSize: cs.fontSize, fontWeight: cs.fontWeight,
        padding: cs.padding, margin: cs.margin, display: cs.display, gap: cs.gap
      }
    };
    const json = JSON.stringify(payload, null, 2);
    navigator.clipboard?.writeText(json).catch(() => {});
    console.log('[AgentRail Design Mode Capture]\\n' + json);
    cleanup();
  };
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  console.log('[AgentRail Design Mode] Hover and click an element (Esc to cancel).');
})();`;

export function parseDesignCapture(
  raw: string,
): { ok: true; value: DesignCapture } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "Paste a Design Mode JSON capture or CSS selector." };
  if (!trimmed.startsWith("{")) {
    return { ok: true, value: { selector: trimmed } };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Capture JSON must be an object." };
    }
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.selector !== "string" || rec.selector.trim().length === 0) {
      return { ok: false, error: "Capture JSON must include a non-empty string `selector`." };
    }
    const styles: Record<string, string> = {};
    if (
      rec.computedStyles &&
      typeof rec.computedStyles === "object" &&
      !Array.isArray(rec.computedStyles)
    ) {
      for (const [k, v] of Object.entries(rec.computedStyles as Record<string, unknown>)) {
        if (typeof v === "string" && v.trim()) styles[k] = v.trim();
      }
    }
    let rect: DesignCapture["rect"];
    if (rec.rect && typeof rec.rect === "object" && !Array.isArray(rec.rect)) {
      const r = rec.rect as Record<string, unknown>;
      if (
        typeof r.x === "number" &&
        typeof r.y === "number" &&
        typeof r.width === "number" &&
        typeof r.height === "number"
      ) {
        rect = { x: r.x, y: r.y, width: r.width, height: r.height };
      }
    }
    return {
      ok: true,
      value: {
        selector: rec.selector.trim(),
        ...(typeof rec.tagName === "string" && rec.tagName.trim()
          ? { tagName: rec.tagName.trim() }
          : {}),
        ...(typeof rec.textSnippet === "string" && rec.textSnippet.trim()
          ? { textSnippet: rec.textSnippet.trim().slice(0, 160) }
          : {}),
        ...(typeof rec.url === "string" && rec.url.trim() ? { url: rec.url.trim() } : {}),
        ...(typeof rec.sourceLocation === "string" && rec.sourceLocation.trim()
          ? { sourceLocation: rec.sourceLocation.trim() }
          : {}),
        ...(rect ? { rect } : {}),
        ...(Object.keys(styles).length > 0 ? { computedStyles: styles } : {}),
      },
    };
  } catch {
    return { ok: false, error: "Invalid JSON in Design Mode capture." };
  }
}

export function formatDesignFeedbackMarkdown(
  capture: DesignCapture,
  note: string,
  previewUrl?: string,
): string {
  const lines = ["### Visual Design Feedback", `- **Target selector:** \`${capture.selector}\``];
  if (capture.tagName) lines.push(`- **Element:** \`<${capture.tagName}>\``);
  if (capture.url ?? previewUrl) lines.push(`- **Preview URL:** ${capture.url ?? previewUrl}`);
  if (capture.sourceLocation) lines.push(`- **Source:** \`${capture.sourceLocation}\``);
  if (capture.rect) {
    lines.push(
      `- **Bounds:** ${capture.rect.width}×${capture.rect.height}px at (${capture.rect.x}, ${capture.rect.y})`,
    );
  }
  if (capture.textSnippet) {
    lines.push(`- **Visible text:** "${capture.textSnippet.replace(/\s+/g, " ")}"`);
  }
  if (capture.computedStyles && Object.keys(capture.computedStyles).length > 0) {
    const styleSummary = Object.entries(capture.computedStyles)
      .slice(0, 8)
      .map(([k, v]) => `${k}: ${v}`)
      .join("; ");
    lines.push(`- **Computed CSS:** \`${styleSummary}\``);
  }
  lines.push("", `**Requested change:** ${note.trim()}`);
  return lines.join("\n");
}
