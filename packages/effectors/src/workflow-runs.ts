import type { GitHubError } from "@agentrail/github";
import {
  applied,
  type Context,
  fail,
  link,
  object,
  positiveInt,
  string,
  transportError,
} from "./github.ts";
import { commitSha } from "./reviews.ts";

function runError(error: GitHubError) {
  if (error.status === 403 && /\bnot accessible by\b/i.test(error.message))
    return fail(
      "actions_permission_required",
      `Approving a workflow run needs the actions: write permission. Add it in the GitHub App's settings and accept it on the installation. GitHub said: ${error.message}`,
    );
  return transportError(error);
}

export async function approveWorkflowRun(context: Context) {
  const {
    request: { approval, change, artifactHash, params },
    options: { client },
    path,
    signal,
  } = context;
  if (!approval?.approvalId)
    return fail("approval_required", "Approving a workflow run requires a satisfied approval");
  const bound = change?.hash ?? artifactHash;
  if (!approval.bindsTo.some(({ hash }) => hash === bound))
    return fail("stale_approval", "The approval does not bind what this effect applies");
  const { run_id } = params;
  const expected = commitSha(params.head_sha);
  if (!positiveInt(run_id)) return fail("invalid_params", "The run_id must be a positive integer");
  if (!expected)
    return fail("invalid_params", "The head_sha must be the full commit SHA that was reviewed");

  const endpoint = `${path}/actions/runs/${run_id}`;
  const read = () =>
    client.request(
      endpoint,
      (value) => {
        const run = object(value);
        if (run.id !== run_id) throw Error();
        const runStatus = string(run.status);
        const conclusion = run.conclusion == null ? null : string(run.conclusion);
        return {
          waiting: runStatus === "action_required" || conclusion === "action_required",
          run: { runId: run_id, url: link(run.html_url), headSha: string(run.head_sha) },
          seen: { runStatus, conclusion },
        };
      },
      { signal },
    );

  const before = await read();
  if (!before.ok) return runError(before.error);
  const { run, waiting, seen } = before.value;
  if (run.headSha.toLowerCase() !== expected)
    return fail("head_moved", "The workflow run is for a different commit than head_sha.");
  if (!waiting) return applied({ ...run, ...seen, status: "not_waiting" });

  const approved = await client.request(`${endpoint}/approve`, () => null, {
    method: "POST",
    signal,
  });
  if (approved.ok) return applied({ ...run, status: "approved" });
  const refused = runError(approved.error);
  if (refused.retryable) return refused;
  // An earlier delivery or a person may have approved it since the run was read.
  const after = await read();
  if (after.ok && !after.value.waiting)
    return applied({ ...run, ...after.value.seen, status: "not_waiting" });
  return refused;
}
