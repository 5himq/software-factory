import { createGitLabClient, digest, effectMarker, gitLabIdentity } from "@agentrail/forges";
import {
  base,
  fakeForge,
  gitlabBinding,
  gitlabMr,
  gitlabUser,
  head,
  other,
  payload,
  reply,
} from "@agentrail/forges/testing";
import type { EffectRequest } from "@agentrail/workflow";
import { expect, it } from "vitest";
import { createGitLabEffectors } from "../src/index.ts";

function request(operation: string, params: Record<string, unknown> = {}): EffectRequest {
  const hash = `sha256:${head}` as const;
  return {
    effect: `gitlab.${operation}`,
    runId: "run",
    idempotencyKey: operation,
    stage: {} as EffectRequest["stage"],
    workItem: { title: "Change", repo: gitlabBinding.repo } as EffectRequest["workItem"],
    change: {
      name: "change",
      type: "git/change",
      hash,
      sizeBytes: 1,
      git: {
        repo: gitlabBinding.repo,
        ref: "refs/heads/factory/run/build",
        baseRef: "refs/heads/main",
        headSha: head,
        baseSha: base,
      },
    },
    approval: { approvalId: "approval", bindsTo: [{ name: "change", hash }] },
    params: { number: 2, ...params },
  };
}
const signal = new AbortController().signal;
const bot = gitLabIdentity(gitlabBinding.origin, gitlabUser);

it("reconciles approved GitLab FF merges and refuses head, base, check and approval mismatches", async () => {
  let mr = gitlabMr();
  let target = base;
  let squashOption: string | undefined = "never";
  let ancestor = head;
  let writes = 0;
  const fake = await fakeForge(async (req, res) => {
    const path = req.url?.replace("/api/v4/projects/42", "");
    if (path === "/merge_requests/2") return reply(res, mr);
    if (path === "/merge_requests/2/approvals") return reply(res, { iid: 2, approved_by: [] });
    if (path === "")
      return reply(res, {
        id: 42,
        merge_method: "ff",
        squash_option: squashOption,
        only_allow_merge_if_pipeline_succeeds: true,
      });
    if (path === "/repository/branches/main")
      return reply(res, { name: "main", protected: true, commit: { id: target } });
    if (path?.startsWith("/repository/merge_base?")) {
      expect(new URL(req.url ?? "", gitlabBinding.origin).searchParams.getAll("refs[]")).toEqual([
        head,
        target,
      ]);
      return reply(res, { id: ancestor });
    }
    if (path === "/merge_requests/2/merge") {
      const body = await payload(req);
      expect(body).toEqual({ sha: head, squash: false, auto_merge: false });
      if (mr.state === "merged") return reply(res, {}, 405);
      writes++;
      mr = gitlabMr({ state: "merged", merge_commit_sha: null });
      target = head;
      // Simulate a lost reply after GitLab applied the merge.
      req.socket.destroy();
      return;
    }
    return reply(res, {}, 404);
  });
  try {
    const client = createGitLabClient({ ...fake, binding: gitlabBinding });
    const [merge] = createGitLabEffectors(client, {
      bot,
      authorizeMerge: async () => ({ base: "compatible_ff_race" }),
    }).filter((item) => item.name === "gitlab.merge_merge_request");
    if (!merge) throw Error("Missing effector");
    expect(merge).toMatchObject({ requiresApproval: true, guarantee: "idempotent" });
    const effect = request("merge_merge_request");
    const { approval: _, ...unapproved } = effect;
    expect(await merge.apply(unapproved, signal)).toMatchObject({
      error: { code: "approval_required" },
    });
    mr = gitlabMr({ sha: other, diff_refs: { head_sha: other, start_sha: base } });
    expect(await merge.apply(effect, signal)).toMatchObject({ error: { code: "head_moved" } });
    mr = gitlabMr({ head_pipeline: { sha: head, status: "running" } });
    expect(await merge.apply(effect, signal)).toMatchObject({ error: { code: "checks_required" } });
    mr = gitlabMr();
    target = other;
    expect(await merge.apply(effect, signal)).toMatchObject({ error: { code: "base_moved" } });
    expect(writes).toBe(0);
    target = base;
    for (const value of ["always", "default_on", "default_off", undefined]) {
      squashOption = value;
      expect(await merge.apply(effect, signal)).toMatchObject({ ok: false });
      expect(writes).toBe(0);
    }
    squashOption = "never";
    expect(await merge.apply(effect, signal)).toMatchObject({
      ok: true,
      result: { mergeSha: head },
    });
    target = other;
    expect(await merge.apply(effect, signal)).toMatchObject({
      ok: true,
      result: { mergeSha: head },
    });
    ancestor = base;
    expect(await merge.apply(effect, signal)).toMatchObject({ ok: false, retryable: true });
    mr = gitlabMr({ state: "merged", merge_commit_sha: other });
    expect(await merge.apply(effect, signal)).toMatchObject({ error: { code: "merge_conflict" } });
    expect(writes).toBe(1);
  } finally {
    await fake.close();
  }
});

it("recovers GitLab open, comment and revert writes after lost replies and sets ready once", async () => {
  const changes: ReturnType<typeof gitlabMr>[] = [];
  const notes: { id: number; body: unknown; author: typeof gitlabUser }[] = [];
  let current = gitlabMr({ draft: true, title: "Draft: Change" });
  let readyWrites = 0;
  let prepared = 0;
  const fake = await fakeForge(async (req, res) => {
    const path = req.url?.replace("/api/v4/projects/42/", "") ?? "";
    if (path.startsWith("repository/branches/")) {
      const name = decodeURIComponent(path.slice("repository/branches/".length));
      return reply(res, { name, commit: { id: head } });
    }
    if (req.url === "/api/v4/projects/42") return reply(res, { id: 42, merge_method: "ff" });
    if (path.startsWith("merge_requests?")) {
      const url = new URL(req.url ?? "", gitlabBinding.origin);
      return reply(
        res,
        changes.filter((c) => c.source_branch === url.searchParams.get("source_branch")),
      );
    }
    if (path === "merge_requests" && req.method === "POST") {
      const data = await payload(req);
      changes.push(
        gitlabMr({
          iid: changes.length + 3,
          description: data.description,
          source_branch: data.source_branch,
          state: changes.length ? "merged" : "closed",
        }),
      );
      req.socket.destroy();
      return;
    }
    if (path === "merge_requests/2" && req.method === "PUT") {
      const data = await payload(req);
      current = gitlabMr({ title: data.title });
      readyWrites++;
      return reply(res, current);
    }
    if (path === "merge_requests/2") return reply(res, current);
    if (path.startsWith("merge_requests/2/notes")) {
      if (req.method === "POST") {
        notes.push({ id: 9, author: gitlabUser, body: (await payload(req)).body });
        req.socket.destroy();
        return;
      }
      return reply(res, notes);
    }
    return reply(res, {}, 404);
  });
  try {
    const effectors = createGitLabEffectors(
      createGitLabClient({ ...fake, binding: gitlabBinding }),
      {
        bot,
        prepareRevert: async ({ original, mergedCommit }) => {
          expect(original.landed).toBe(head);
          expect(mergedCommit).toBe(head);
          prepared++;
          return { headSha: head };
        },
      },
    );
    const apply = (op: string, params?: Record<string, unknown>) =>
      effectors.find((e) => e.name === `gitlab.${op}`)?.apply(request(op, params), signal);
    expect(effectors.map((e) => [e.name, e.guarantee])).toEqual([
      ["gitlab.open_merge_request", "lookup"],
      ["gitlab.comment", "lookup"],
      ["gitlab.merge_merge_request", "idempotent"],
      ["gitlab.revert", "lookup"],
      ["gitlab.mark_ready", "idempotent"],
    ]);
    expect(await apply("open_merge_request")).toMatchObject({ ok: false, retryable: true });
    expect(await apply("open_merge_request")).toMatchObject({
      ok: true,
      result: { status: "closed" },
    });
    expect(await apply("comment", { body: "Comment" })).toMatchObject({
      ok: false,
      retryable: true,
    });
    expect(await apply("comment", { body: "Comment" })).toMatchObject({
      ok: true,
      result: { commentId: 9 },
    });
    expect(await apply("mark_ready")).toMatchObject({ ok: true });
    expect(await apply("mark_ready")).toMatchObject({ ok: true });
    current = gitlabMr({ state: "merged", merge_commit_sha: null });
    const revert = { mergedCommit: head, baseSha: head };
    expect(await apply("revert", revert)).toMatchObject({ ok: false, retryable: true });
    expect(await apply("revert", revert)).toMatchObject({ ok: true, result: { status: "merged" } });
    expect([changes.length, notes.length, readyWrites, prepared]).toEqual([2, 1, 1, 1]);
  } finally {
    await fake.close();
  }
});

it("refuses observed merges and reverts when no merge policy or revert backend is supplied", async () => {
  const tag = effectMarker("run", "revert");
  // The branch the revert effector actually derives: factory/revert/<digest(run, key)>.
  const revertBranch = `factory/revert/${digest("run", "revert")}`;
  const merged = gitlabMr({ state: "merged", merge_commit_sha: head });
  const priorRevert = gitlabMr({
    iid: 5,
    source_branch: revertBranch,
    state: "opened",
    description: tag,
  });
  const fake = await fakeForge(async (req, res) => {
    const path = req.url?.replace("/api/v4/projects/42", "");
    if (path === "/merge_requests/2") return reply(res, merged);
    if (path === "/merge_requests/2/approvals") return reply(res, { iid: 2, approved_by: [] });
    if (path === "")
      return reply(res, {
        id: 42,
        merge_method: "ff",
        squash_option: "never",
        only_allow_merge_if_pipeline_succeeds: true,
      });
    if (path === "/repository/branches/main")
      return reply(res, { name: "main", commit: { id: head } });
    if (path?.startsWith("/merge_requests?")) {
      const url = new URL(req.url ?? "", gitlabBinding.origin);
      return reply(
        res,
        url.searchParams.get("source_branch") === priorRevert.source_branch ? [priorRevert] : [],
      );
    }
    return reply(res, {}, 404);
  });
  try {
    const client = createGitLabClient({ ...fake, binding: gitlabBinding });
    const effectors = createGitLabEffectors(client, { bot });
    const merge = effectors.find((e) => e.name === "gitlab.merge_merge_request");
    if (!merge) throw Error("Missing effector");
    // The approved head already landed, but without a merge policy an observed landing is not
    // accepted as this factory's merge.
    expect(await merge.apply(request("merge_merge_request"), signal)).toMatchObject({
      error: { code: "merge_policy" },
    });
    const revert = effectors.find((e) => e.name === "gitlab.revert");
    if (!revert) throw Error("Missing effector");
    // A bot-marked revert already exists, but without the trusted inverse backend the factory
    // refuses the revert, observed or not.
    expect(
      await revert.apply(request("revert", { mergedCommit: head, baseSha: head }), signal),
    ).toMatchObject({ error: { code: "revert_unavailable" } });
  } finally {
    await fake.close();
  }
});
