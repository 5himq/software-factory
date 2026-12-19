import { bitbucketIdentity, createBitbucketClient } from "@agentrail/forges";
import {
  base,
  bitbucketBinding,
  bitbucketPr,
  bitbucketUser,
  fakeForge,
  head,
  other,
  payload,
  reply,
  workspaceId,
} from "@agentrail/forges/testing";
import type { EffectRequest } from "@agentrail/workflow";
import { expect, it } from "vitest";
import { createBitbucketEffectors } from "../src/index.ts";

function request(operation: string, params: Record<string, unknown> = {}): EffectRequest {
  const hash = `sha256:${head}` as const;
  return {
    effect: `bitbucket.${operation}`,
    runId: "run",
    idempotencyKey: operation,
    stage: {} as EffectRequest["stage"],
    workItem: { title: "Change", repo: bitbucketBinding.repo } as EffectRequest["workItem"],
    change: {
      name: "change",
      type: "git/change",
      hash,
      sizeBytes: 1,
      git: {
        repo: bitbucketBinding.repo,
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
const bot = bitbucketIdentity(bitbucketUser);

it("requires Bitbucket durable fencing and the fresh source SHA before an approved fast-forward", async () => {
  const original = bitbucketPr();
  const short = (values: Record<string, unknown> = {}) =>
    bitbucketPr({
      source: { ...original.source, commit: { hash: head.slice(0, 12) } },
      destination: { ...original.destination, commit: { hash: base.slice(0, 12) } },
      ...values,
    });
  let pr = short();
  let source = head;
  let target = base;
  let fenced = false;
  let writes = 0;
  const glob = (kind: string, pattern: string, extra: Record<string, unknown> = {}) => ({
    kind,
    branch_match_kind: "glob",
    pattern,
    users: [],
    groups: [],
    ...extra,
  });
  const fence = [
    glob("push", "factory/**", { users: [bitbucketUser] }),
    glob("force", "factory/**"),
    glob("delete", "factory/**"),
    glob("restrict_merges", "factory/**", { users: [bitbucketUser] }),
  ];
  let restrictions: Record<string, unknown>[] = fence;
  const fake = await fakeForge(async (req, res) => {
    const path = req.url?.split("?")[0]?.split("/").slice(5).join("/");
    if (path === "pullrequests/2") return reply(res, pr);
    for (const hash of [base, head, other]) {
      if (path === `commit/${hash.slice(0, 12)}`) return reply(res, { hash });
    }
    if (path === `commit/${head}/statuses`)
      return reply(res, { values: [{ state: "SUCCESSFUL" }] });
    if (path === "refs/branches/main")
      return reply(res, {
        name: "main",
        target: { hash: target },
        merge_strategies: ["fast_forward"],
      });
    if (path === "refs/branches/factory%2Frun%2Fbuild")
      return reply(res, { name: "factory/run/build", target: { hash: source } });
    if (path === "branch-restrictions") return reply(res, { values: restrictions });
    if (path === "pullrequests/2/merge") {
      expect(await payload(req)).toEqual({
        merge_strategy: "fast_forward",
        close_source_branch: false,
      });
      writes++;
      // A compatible base advance after the final check can still land the same approved SHA.
      target = other;
      pr = short({ state: "MERGED", merge_commit: { hash: head.slice(0, 12) } });
      req.socket.destroy();
      return;
    }
    return reply(res, {}, 404);
  });
  try {
    const client = createBitbucketClient({ ...fake, binding: bitbucketBinding, workspaceId });
    const merge = createBitbucketEffectors(client, {
      bot,
      authorizeMerge: async () =>
        fenced
          ? { base: "compatible_ff_race", source: "durably_fenced_factory_only" }
          : { base: "compatible_ff_race" },
    }).find((e) => e.name === "bitbucket.merge_pull_request");
    if (!merge) throw Error("Missing effector");
    expect(merge).toMatchObject({ requiresApproval: true, guarantee: "idempotent" });
    const effect = request("merge_pull_request");
    expect(await merge.apply(effect, signal)).toMatchObject({ error: { code: "merge_policy" } });
    fenced = true;
    for (const queued of [true, null, undefined]) {
      pr = short({ queued });
      expect(await merge.apply(effect, signal)).toMatchObject({ error: { code: "not_mergeable" } });
    }
    pr = short();
    source = other;
    expect(await merge.apply(effect, signal)).toMatchObject({ error: { code: "head_moved" } });
    source = head;
    target = other;
    expect(await merge.apply(effect, signal)).toMatchObject({ error: { code: "base_moved" } });
    expect(writes).toBe(0);
    target = base;
    // The permit attests a durable fence, but the effector checks the source branch's own rules:
    // a merge is refused unless only the bot can push or merge into it and force pushes and
    // deletes are blocked.
    const someoneElse = { uuid: "{eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee}", nickname: "dev" };
    const [push, force, remove, merges] = fence;
    for (const unfenced of [
      [],
      [force, remove, merges],
      [push, force, merges],
      [push, remove, merges],
      [push, force, remove],
      [...fence, glob("push", "factory/*/build", { users: [someoneElse] })],
      // A grant is counted even where the rule's coverage is unclear.
      [...fence, glob("push", "*", { users: [someoneElse] })],
      [
        ...fence,
        glob("push", "factory/**", { branch_match_kind: "branching_model", users: [someoneElse] }),
      ],
      [...fence, glob("restrict_merges", "factory/**", { users: [someoneElse] })],
      [
        glob("push", "factory/**", { users: [bitbucketUser], groups: [{ slug: "devs" }] }),
        force,
        remove,
        merges,
      ],
      [
        glob("push", "factory/**", {
          users: [bitbucketUser],
          pipelines_source_branches: ["main"],
        }),
        force,
        remove,
        merges,
      ],
      [glob("push", "factory/*", { users: [bitbucketUser] }), force, remove, merges],
      [
        glob("push", "factory/**", {
          branch_match_kind: "branching_model",
          users: [bitbucketUser],
        }),
        force,
        remove,
        merges,
      ],
    ]) {
      restrictions = unfenced as Record<string, unknown>[];
      expect(await merge.apply(effect, signal)).toMatchObject({ error: { code: "merge_policy" } });
    }
    expect(writes).toBe(0);
    restrictions = [
      ...fence,
      glob("push", "release/*", { users: [someoneElse] }),
      glob("restrict_merges", "release/**", { users: [someoneElse] }),
      glob("require_approvals_to_merge", "factory/**", { users: [someoneElse] }),
    ];
    expect(await merge.apply(effect, signal)).toMatchObject({
      ok: true,
      result: { mergeSha: head },
    });
    expect(await merge.apply(effect, signal)).toMatchObject({ ok: true });
    pr = bitbucketPr({ state: "MERGED", merge_commit: { hash: other } });
    expect(await merge.apply(effect, signal)).toMatchObject({ error: { code: "merge_conflict" } });
    expect(writes).toBe(1);
  } finally {
    await fake.close();
  }
});

it("recovers Bitbucket open, comment and revert markers after lost replies", async () => {
  const original = bitbucketPr({ state: "MERGED", merge_commit: { hash: head } });
  const changes: ReturnType<typeof bitbucketPr>[] = [];
  const notes: Record<string, unknown>[] = [];
  let prepared = 0;
  const fake = await fakeForge(async (req, res) => {
    const path = req.url?.split("?")[0]?.split("/").slice(5).join("/") ?? "";
    if (path.startsWith("refs/branches/")) {
      const name = decodeURIComponent(path.slice("refs/branches/".length));
      return reply(res, { name, target: { hash: name === "main" ? base : head } });
    }
    if (path === "pullrequests" && req.method === "POST") {
      const data = await payload(req);
      const source = data.source as { branch: { name: string } };
      const pr = bitbucketPr();
      changes.push(
        bitbucketPr({
          id: changes.length + 3,
          description: data.description,
          source: { ...pr.source, branch: source.branch },
          state: changes.length ? "MERGED" : "DECLINED",
        }),
      );
      req.socket.destroy();
      return;
    }
    if (path === "pullrequests") {
      const url = new URL(req.url ?? "", bitbucketBinding.origin);
      expect(url.searchParams.getAll("state")).toEqual([
        "OPEN",
        "MERGED",
        "DECLINED",
        "SUPERSEDED",
      ]);
      return reply(res, { values: changes });
    }
    if (path === "pullrequests/2") return reply(res, original);
    if (path === "pullrequests/2/comments") {
      if (req.method === "POST") {
        notes.push({ id: 7, user: bitbucketUser, content: (await payload(req)).content });
        req.socket.destroy();
        return;
      }
      return reply(res, { values: notes });
    }
    return reply(res, {}, 404);
  });
  try {
    const effectors = createBitbucketEffectors(
      createBitbucketClient({ ...fake, binding: bitbucketBinding, workspaceId }),
      {
        bot,
        prepareRevert: async () => {
          prepared++;
          return { headSha: head };
        },
      },
    );
    const apply = (op: string, params?: Record<string, unknown>) =>
      effectors.find((e) => e.name === `bitbucket.${op}`)?.apply(request(op, params), signal);
    expect(effectors.map((e) => [e.name, e.guarantee])).toEqual([
      ["bitbucket.open_pull_request", "lookup"],
      ["bitbucket.comment", "lookup"],
      ["bitbucket.merge_pull_request", "idempotent"],
      ["bitbucket.revert", "lookup"],
    ]);
    expect(await apply("open_pull_request")).toMatchObject({ ok: false, retryable: true });
    expect(await apply("open_pull_request")).toMatchObject({
      ok: true,
      result: { status: "closed" },
    });
    expect(await apply("comment", { body: "Comment" })).toMatchObject({
      ok: false,
      retryable: true,
    });
    expect(await apply("comment", { body: "Comment" })).toMatchObject({
      ok: true,
      result: { commentId: 7 },
    });
    const revert = { mergedCommit: head, baseSha: base };
    expect(await apply("revert", revert)).toMatchObject({ ok: false, retryable: true });
    expect(await apply("revert", revert)).toMatchObject({ ok: true, result: { status: "merged" } });
    expect([changes.length, notes.length, prepared]).toEqual([2, 1, 1]);
  } finally {
    await fake.close();
  }
});
