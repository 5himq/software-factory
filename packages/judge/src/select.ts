/**
 * Picks the judge's model: the gate's ModelSelector, then the cross-vendor rule.
 */
import type { Change } from "@agentrail/gates";
import type { AuthorModel, CatalogEntry } from "./types.ts";

/** Same pattern as common.schema.json#/$defs/ModelSelector. */
const SELECTOR =
  /^([a-z0-9][a-z0-9_-]*)\/([A-Za-z0-9*][A-Za-z0-9.*:_-]*(?:\/[A-Za-z0-9*][A-Za-z0-9.*:_-]*)*)$/;

export type Selector = { vendor: string; model: RegExp; text: string };

export function parseSelector(text: string): Selector | undefined {
  const m = SELECTOR.exec(text);
  if (!m?.[1] || !m[2]) return undefined;
  const body = m[2]
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return { vendor: m[1], model: new RegExp(`^${body}$`), text };
}

export type Selection =
  | { ok: true; entry: CatalogEntry; note?: string }
  | { ok: false; result: "inconclusive" | "error"; summary: string };

/**
 * Rules, in order:
 * 1. Candidates are the catalog entries the selector matches (all entries when the gate names
 *    no model). None: an `error`, because the gate is misconfigured.
 * 2. Never the author's own model.
 * 3. When the author's vendor is known, never that vendor. If that leaves nothing, the result
 *    is `inconclusive`: a person decides, and the summary says why.
 * 4. The first remaining entry in catalog order wins.
 */
export function selectModel(
  catalog: readonly CatalogEntry[],
  selectorText: string | undefined,
  author: AuthorModel,
): Selection {
  let candidates = [...catalog];
  if (selectorText !== undefined) {
    const sel = parseSelector(selectorText);
    if (!sel) {
      return { ok: false, result: "error", summary: `invalid model selector "${selectorText}"` };
    }
    candidates = candidates.filter((e) => e.vendor === sel.vendor && sel.model.test(e.model));
  }
  if (candidates.length === 0) {
    const what = selectorText ? `matches "${selectorText}"` : "is configured";
    return { ok: false, result: "error", summary: `no judge model ${what}` };
  }
  const authorVendor = author.vendor?.toLowerCase();
  const authorModel = author.model;
  const allowed = candidates.filter(
    (e) =>
      (authorVendor === undefined || e.vendor !== authorVendor) &&
      (authorModel === undefined || e.model !== authorModel),
  );
  const first = allowed[0];
  if (!first) {
    const who = authorVendor ?? authorModel ?? "unknown";
    return {
      ok: false,
      result: "inconclusive",
      summary: `no judge model from a vendor other than the author's (${who}); a person must review`,
    };
  }
  if (authorVendor === undefined) {
    return {
      ok: true,
      entry: first,
      note: "The author's vendor is unknown, so the cross-vendor rule could not be checked.",
    };
  }
  return { ok: true, entry: first };
}

/**
 * Known agent bot logins and the vendor whose models they run by default. A heuristic: some
 * of these agents can run other vendors' models, so run metadata, when there is any, should
 * win (supply `change.author.agent` or the evaluator's `authorModel` lookup).
 */
export const KNOWN_AGENT_LOGINS: Readonly<Record<string, AuthorModel>> = {
  "claude[bot]": { vendor: "anthropic" },
  "chatgpt-codex-connector[bot]": { vendor: "openai" },
  "google-labs-jules[bot]": { vendor: "google" },
};

/** The default author lookup: known bot logins only. Humans and unknown bots are unknown. */
export function authorFromChange(change: Change): AuthorModel {
  return KNOWN_AGENT_LOGINS[change.author.login] ?? {};
}
