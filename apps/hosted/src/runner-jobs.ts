import type { RunDetailResponse } from "@agentrail/contracts";
import type { StoreTransaction } from "@agentrail/store";
import { type Change, gates, type Telemetry } from "./executor.ts";
import { choice, fail, field, type ModelKey, runnerStatus, type Workspace } from "./model.ts";
import { redact } from "./runner-failures.ts";
import { safeJson } from "./runner-transcript.ts";
import { runnerEligible } from "./runners.ts";
import type { HostedDirectory } from "./scim.ts";

export { failureDetail, type RunnerFailureCode } from "./runner-failures.ts";

export const localKeyId = "local-runner-subscription";
export function modelFor(
  w: Workspace,
  directory?: HostedDirectory,
): Pick<ModelKey, "provider" | "label" | "authKind" | "id"> | undefined {
  if (w.keys[0]) return w.keys[0];
  const r = w.runners?.find(
    (r) =>
      runnerEligible(r, directory) &&
      runnerStatus(r) === "online" &&
      (r.capabilities.claude || r.capabilities.codex),
  );
  if (r)
    return {
      id: localKeyId,
      provider: r.capabilities.claude ? "anthropic" : "openai",
      label: "Local runner",
      authKind: "subscription",
    };
}
export async function feedbackFor(r: RunDetailResponse, tx: StoreTransaction) {
  const approval = r.approvals?.at(-1);
  const last = approval?.decisions.at(-1);
  const revision = (approval?.stage.attempt ?? 0) + 1;
  const messages = [last?.comment, ...(last?.comments ?? []).map((c) => c.text)];
  for (const e of r.events) {
    if (e.type !== "session.guidance_sent" || e.payload.stage.attempt !== revision) continue;
    messages.push(
      (await tx.get("checkpoint", "guidance/" + e.payload.guidanceId)) ?? e.payload.message,
    );
  }
  return messages.filter(Boolean).join("\n");
}
export function reportTrace(
  input: Record<string, unknown>,
): Pick<Change, "telemetry" | "transcript"> {
  const trace: Pick<Change, "telemetry" | "transcript"> = {};
  if (input.transcript !== undefined) {
    const max = 2 * 1024 * 1024;
    const text = field(input, "transcript", max);
    if (Buffer.byteLength(text) > max) fail(400, "Invalid transcript");
    try {
      let redacted = false;
      trace.transcript = text
        .trim()
        .split("\n")
        .map((line) => {
          const record = JSON.parse(line);
          if (
            !record ||
            typeof record.type !== "string" ||
            !record.type.trim() ||
            !Number.isSafeInteger(record.turn) ||
            record.turn < 1 ||
            !Number.isSafeInteger(record.seq) ||
            record.seq < 0
          )
            throw Error();
          const safe = safeJson(record);
          if (safe !== JSON.stringify(record)) redacted = true;
          return safe;
        })
        .join("\n");
      if (!redacted) trace.transcript = text;
      if (Buffer.byteLength(trace.transcript) > max) throw Error();
    } catch {
      fail(400, "Invalid transcript");
    }
  }
  if (input.telemetry !== undefined) {
    if (!input.telemetry || typeof input.telemetry !== "object" || Array.isArray(input.telemetry))
      fail(400, "Invalid telemetry");
    const t = input.telemetry as Record<string, unknown>;
    const number = (k: string) => {
      const value = t[k];
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > Number.MAX_SAFE_INTEGER ||
        (k !== "costUsd" && !Number.isSafeInteger(value))
      )
        fail(400, "Invalid telemetry");
      return value;
    };
    const telemetry: Telemetry = {
      harness: choice(t.harness, ["claude-code", "codex", "simulated"]),
      activeMs: number("activeMs"),
      costUsd: number("costUsd"),
    };
    if (t.model !== undefined) telemetry.model = redact(field(t, "model", 256));
    for (const key of ["inputTokens", "outputTokens"] as const)
      if (t[key] !== undefined) telemetry[key] = number(key);
    trace.telemetry = telemetry;
  }
  return trace;
}

export function reportedChange(input: Record<string, unknown>): Change {
  const bounded = (key: string, max: number) => {
    const text = field(input, key, max);
    if (Buffer.byteLength(text) > max) fail(400, `Invalid ${key}`);
    return text;
  };
  const diff = bounded("diff", 2 * 1024 * 1024),
    summary = bounded("summary", 65536);
  const notes = input.evidence;
  const supplied = input.results;
  if (!supplied || typeof supplied !== "object" || Array.isArray(supplied))
    fail(400, "Invalid gate results");
  const results = {} as Change["results"];
  if (!notes || typeof notes !== "object" || Array.isArray(notes)) fail(400, "Invalid evidence");
  const evidence = {} as Change["evidence"];
  for (const gate of gates) {
    const record = notes as Record<string, unknown>;
    evidence[gate] = field(record, gate, 65536);
    results[gate] = choice((supplied as Record<string, unknown>)[gate], [
      "pass",
      "skipped",
      "inconclusive",
    ]);
  }
  // The runner tolerated these failing checks because the base fails them too. Only
  // check gates qualify; protected_paths and secret_scan never fail softly.
  const baseline = input.baselineFailures;
  const tolerable: readonly string[] = ["tests", "typecheck", "lint"];
  if (
    baseline !== undefined &&
    (!Array.isArray(baseline) ||
      baseline.some((g) => typeof g !== "string" || !tolerable.includes(g)))
  )
    fail(400, "Invalid baselineFailures");
  const baselineFailures = gates.filter((g) => (baseline as string[] | undefined)?.includes(g));
  for (const gate of gates) {
    if ((results[gate] === "inconclusive") !== baselineFailures.includes(gate))
      fail(400, "Inconsistent baseline result");
  }
  const baseSha = field(input, "baseSha", 64),
    treeSha = field(input, "treeSha", 64);
  const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  if (!oid.test(baseSha) || !oid.test(treeSha) || baseSha.length !== treeSha.length)
    fail(400, "Invalid Git identity");
  return {
    diff,
    summary,
    evidence,
    ...(baselineFailures.length > 0 && { baselineFailures }),
    results,
    baseSha,
    treeSha,
    ...reportTrace(input),
  };
}
