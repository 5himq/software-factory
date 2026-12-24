import type { EffectResult } from "@agentrail/workflow";
import { array, type Context, fail, object, string, transportError } from "./github.ts";
import { conversationNumber } from "./pulls.ts";

const labelNames = (value: unknown) => array(value).map((label) => string(object(label).name));

function target(context: Context) {
  const number = conversationNumber(context);
  const { labels } = context.request.params;
  if (number === undefined)
    return fail("invalid_params", "Labels require an issue or pull request number");
  if (!Array.isArray(labels) || !labels.every((l) => typeof l === "string" && l.trim()))
    return fail("invalid_params", "The labels must be a list of names");
  // GitHub compares label names without case. The first spelling is the one sent.
  const names = new Map<string, string>();
  for (const label of labels.map((l: string) => l.trim()))
    if (!names.has(label.toLowerCase())) names.set(label.toLowerCase(), label);
  return { ok: true as const, number, names, endpoint: `${context.path}/issues/${number}/labels` };
}

const current = ({ options: { client }, signal }: Context, endpoint: string) =>
  client.pages(`${endpoint}?per_page=100`, labelNames, { signal });

export async function addLabels(context: Context): Promise<EffectResult> {
  const to = target(context);
  if (!to.ok) return to;
  const { number, names, endpoint } = to;
  const labels = names.size
    ? await context.options.client.request(endpoint, labelNames, {
        method: "POST",
        body: { labels: [...names.values()] },
        signal: context.signal,
      })
    : await current(context, endpoint);
  return labels.ok
    ? { ok: true, result: { number, labels: labels.value } }
    : transportError(labels.error);
}

export async function removeLabels(context: Context): Promise<EffectResult> {
  const to = target(context);
  if (!to.ok) return to;
  const { number, names, endpoint } = to;
  // A URL resolves a dot segment even when it is encoded, and `labels/.` means every label.
  if (names.has(".") || names.has(".."))
    return fail("invalid_params", "A label named . or .. can't be removed through GitHub's API");
  const before = await current(context, endpoint);
  if (!before.ok) return transportError(before.error);
  let labels = before.value;
  for (const name of before.value.filter((label) => names.has(label.toLowerCase()))) {
    const removed = await context.options.client.request(
      `${endpoint}/${encodeURIComponent(name)}`,
      labelNames,
      { method: "DELETE", signal: context.signal },
    );
    if (removed.ok) {
      labels = removed.value;
      continue;
    }
    if (removed.error.status !== 404) return transportError(removed.error);
    // Someone else may have removed it since the list was read. Only the list can tell.
    const after = await current(context, endpoint);
    if (!after.ok) return transportError(after.error);
    if (after.value.includes(name)) return transportError(removed.error);
    labels = after.value;
  }
  return { ok: true, result: { number, labels } };
}
