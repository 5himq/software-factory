/**
 * The kind of task, the key Insights groups by. In order:
 *
 * 1. the work item's `class` (set at intake or by triage, `work_item.classified`);
 * 2. a label `kind:<value>` or `kind/<value>`;
 * 3. a well-known label, such as `bug` → `bugfix` or `dependencies` → `deps`;
 * 4. otherwise `unclassified`.
 */

import type { TaskKind } from "@agentrail/contracts";

export type Classifier = (workItem: {
  readonly class?: string;
  readonly labels: readonly string[];
}) => TaskKind;

/** Well-known labels, lowercased, and the kind each one means. */
export const KNOWN_LABELS: Readonly<Record<string, string>> = {
  bug: "bugfix",
  bugfix: "bugfix",
  fix: "bugfix",
  documentation: "docs",
  docs: "docs",
  dependencies: "deps",
  deps: "deps",
  performance: "perf",
  perf: "perf",
  refactor: "refactor",
  refactoring: "refactor",
  test: "tests",
  tests: "tests",
  chore: "chore",
  enhancement: "feature",
  feature: "feature",
  security: "security",
};

const KIND_LABEL = /^kind[:/](.+)$/i;
const VALID = /^[a-z][a-z0-9_]{0,62}$/;

/**
 * Lowercases and turns spaces, dashes and other separators into '_', the form a work item's class
 * has. Undefined if nothing usable is left.
 */
export function normalizeKind(raw: string): string | undefined {
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/([^_])_+$/, "$1")
    .slice(0, 63);
  return VALID.test(value) ? value : undefined;
}

export const classifyTask: Classifier = (workItem) => {
  if (workItem.class !== undefined) {
    const value = normalizeKind(workItem.class);
    if (value) {
      return { value, basis: "work_item_class" };
    }
  }
  for (const label of workItem.labels) {
    const match = KIND_LABEL.exec(label.trim());
    const value = match?.[1] === undefined ? undefined : normalizeKind(match[1]);
    if (value) {
      return { value, basis: "label" };
    }
  }
  for (const label of workItem.labels) {
    const key = label.trim().toLowerCase();
    if (Object.hasOwn(KNOWN_LABELS, key)) {
      return { value: KNOWN_LABELS[key] as string, basis: "label" };
    }
  }
  return { value: "unclassified", basis: "unclassified" };
};
