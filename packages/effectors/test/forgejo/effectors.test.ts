import type { ForgeChange, ForgeClient } from "@agentrail/forges";
import { digest, effectMarker } from "@agentrail/forges";
import type { EffectRequest } from "@agentrail/workflow";
import { expect, it, vi } from "vitest";
import { createForgejoEffectors, type ForgejoMergeIntent } from "../../src/forgejo/effectors.ts";

const base = "b".repeat(40);
const head = "a".repeat(40);
const advanced = "c".repeat(40);
const binding = {
  sourceId: "hook",
  tenantId: "t",
  teamId: "team",
  projectId: "p",
  origin: "https://forge.example.test",
  repoId: "17",
  repo: "acme/widget",
};
const bot = { kind: "forgejo" as const, origin: binding.origin, userId: "6", login: "bot" };
const change: ForgeChange = {
  repoId: "17",
  number: 3,
  sourceRepoId: "17",
  head,
  base,
  headRef: "factory/topic",
  baseRef: "main",
  state: "open",
  title: "PR",
  body: "",
  url: `${binding.origin}/acme/widget/pulls/3`,
  draft: false,
  autoMerge: false,
  checks: "passed",
  approvals: [],
};
const hash = `sha256:${head}` as const;
const request: EffectRequest = {
  runId: "run",
  stage: { id: "merge", attempt: 1 },
  idempotencyKey: "merge-1",
  effect: "forgejo.merge_pull_request",
  approval: { approvalId: "approved", bindsTo: [{ name: "change", hash }] },
  change: {
    name: "change",
    type: "git/change",
    hash,
    git: {
      repo: binding.repo,
      ref: "refs/heads/factory/topic",
      baseRef: "refs/heads/main",
      headSha: head,
      baseSha: base,
    },
  },
  workItem: { title: "PR", repo: binding.repo } as EffectRequest["workItem"],
  params: { number: 3 },
};
const signal = new AbortController().signal;

function fixture(after: ForgeChange) {
  let current = change;
  let destination = base;
  const merge = vi.fn(async () => {
    current = after;
    destination = advanced;
    throw Error("Dropped reply");
  });
  const client = {
    kind: "forgejo",
    binding,
    statusGuarantee: "lookup",
    guarantees: { openChange: "lookup", comment: "lookup", merge: "idempotent", revert: "lookup" },
    readChange: vi.fn(async () => current),
    readBranch: vi.fn(async (ref: string) => (ref === "main" ? destination : current.head)),
    merge,
  } as unknown as ForgeClient;
  const reservations = new Set<string>();
  const journal = {
    has: async (intent: ForgejoMergeIntent) => reservations.has(intent.key),
    reserve: vi.fn(async (intent: ForgejoMergeIntent) => {
      if (reservations.has(intent.key)) return false;
      reservations.add(intent.key);
      return true;
    }),
  };
  const authorizeMerge = vi.fn(async () => ({ base: "provider_fenced" as const }));
  const make = () => {
    const effector = createForgejoEffectors(client, {
      bot,
      authorizeMerge,
      mergeJournal: journal,
    }).find((effector) => effector.name === request.effect);
    if (!effector) throw Error("Missing merge effector");
    return effector;
  };
  return {
    make,
    merge,
    journal,
    authorizeMerge,
    setCurrent: (value: ForgeChange) => {
      current = value;
    },
  };
}

it("recovers an exact landed commit from a dropped reply even after the destination advances", async () => {
  const { make, merge } = fixture({ ...change, base: advanced, state: "merged", landed: head });
  await expect(make().apply(request, signal)).resolves.toMatchObject({
    ok: true,
    result: { mergeSha: head },
  });
  await expect(make().apply(request, signal)).resolves.toMatchObject({
    ok: true,
    result: { mergeSha: head },
  });
  expect(merge).toHaveBeenCalledTimes(1);
});

it("refuses a second mutation after a dropped reply and a head advance without canonical proof", async () => {
  const { make, merge, journal } = fixture({ ...change, head: advanced, base: advanced });
  const unknown = { ok: false, retryable: true, error: { code: "outcome_unknown" } };
  await expect(make().apply(request, signal)).resolves.toMatchObject(unknown);
  await expect(make().apply(request, signal)).resolves.toMatchObject(unknown);
  expect(merge).toHaveBeenCalledTimes(1);
  expect(journal.reserve).toHaveBeenCalledTimes(1);
});

it("refuses a second mutation after an ambiguous write even if both revisions still appear unchanged", async () => {
  const { make, merge, setCurrent } = fixture(change);
  const unknown = { ok: false, retryable: true, error: { code: "outcome_unknown" } };
  await expect(make().apply(request, signal)).resolves.toMatchObject(unknown);
  const restarted = make();
  await expect(restarted.apply(request, signal)).resolves.toMatchObject(unknown);
  setCurrent({ ...change, state: "merged", landed: head });
  await expect(restarted.apply(request, signal)).resolves.toMatchObject({
    ok: true,
    result: { mergeSha: head },
  });
  expect(merge).toHaveBeenCalledTimes(1);
});

it("reports a queued merge as unproven without reserving or dispatching a write", async () => {
  const { make, merge, journal, setCurrent } = fixture(change);
  setCurrent({ ...change, autoMerge: true });
  await expect(make().apply(request, signal)).resolves.toMatchObject({
    ok: false,
    retryable: true,
    error: { code: "outcome_unknown" },
  });
  expect(journal.reserve).not.toHaveBeenCalled();
  expect(merge).not.toHaveBeenCalled();
});

it("writes no merge without a provider-fenced destination", async () => {
  const { make, merge, journal, authorizeMerge } = fixture(change);
  // A declined permit is equivalent to a provider without the required fence.
  authorizeMerge.mockImplementationOnce(async () => {
    throw Error("No destination fence");
  });
  expect((await make().apply(request, signal)).ok).toBe(false);
  expect(merge).not.toHaveBeenCalled();
  expect(journal.reserve).not.toHaveBeenCalled();
});

function effectFixture() {
  const landed = { ...change, state: "merged" as const, landed: head };
  const notes: Awaited<ReturnType<ForgeClient["listComments"]>> = [];
  const changes: ForgeChange[] = [];
  const publishStatus = vi.fn(async () => "7");
  const comment = vi.fn(async (_key, body: string) => {
    const note = { id: 9, author: bot, body };
    notes.push(note);
    return note;
  });
  const revert = vi.fn(async (input: Parameters<ForgeClient["revert"]>[0]) => {
    const pr = {
      ...change,
      ...input,
      number: 4,
      state: "closed" as const,
      head: advanced,
      author: bot,
    };
    changes.push(pr);
    return pr;
  });
  const prepareRevert = vi.fn(async () => ({ headSha: advanced }));
  const client = {
    kind: "forgejo",
    binding,
    statusGuarantee: "lookup",
    guarantees: { openChange: "lookup", comment: "lookup", merge: "idempotent", revert: "lookup" },
    readChange: async () => landed,
    findByHead: async () => changes,
    listComments: async () => notes,
    readBranch: async (ref: string) => (ref === "main" ? base : advanced),
    publishStatus,
    comment,
    revert,
  } as unknown as ForgeClient;
  function apply(name: string, params: EffectRequest["params"]) {
    const effect = `forgejo.${name}`;
    const effector = createForgejoEffectors(client, { bot, prepareRevert }).find(
      (item) => item.name === effect,
    );
    if (!effector) throw Error("Missing effector");
    return effector.apply({ ...request, effect, params }, signal);
  }
  return { apply, publishStatus, comment, revert, prepareRevert };
}

it("publishes status on the artifact head and refuses an overriding SHA", async () => {
  const { apply, publishStatus } = effectFixture();
  const params = { name: "Build", state: "passed", url: "https://factory.example.test/run" };
  await expect(apply("publish_status", { ...params, sha: advanced })).resolves.toMatchObject({
    ok: false,
  });
  await expect(apply("publish_status", params)).resolves.toMatchObject({
    ok: true,
    result: { statusId: "7" },
  });
  expect(publishStatus).toHaveBeenCalledTimes(1);
  expect(publishStatus).toHaveBeenCalledWith(expect.objectContaining({ sha: head }), signal);
});

it("recovers the bot-authored comment across deliveries", async () => {
  const { apply, comment } = effectFixture();
  const params = { number: 3, body: "Review complete" };
  const first = await apply("comment", params);
  expect(first).toMatchObject({ ok: true, result: { commentId: 9 } });
  await expect(apply("comment", params)).resolves.toEqual(first);
  expect(comment).toHaveBeenCalledTimes(1);
});

it("prepares an inverse against the approved base and recovers the marked revert PR", async () => {
  const { apply, revert, prepareRevert } = effectFixture();
  const params = { number: 3, mergedCommit: head, baseSha: base };
  await expect(apply("revert", { ...params, mergedCommit: advanced })).resolves.toMatchObject({
    ok: false,
  });
  const first = await apply("revert", params);
  expect(first).toMatchObject({ ok: true, result: { number: 4, headSha: advanced } });
  await expect(apply("revert", params)).resolves.toEqual(first);
  expect(prepareRevert).toHaveBeenCalledTimes(1);
  expect(prepareRevert).toHaveBeenCalledWith(
    expect.objectContaining({ mergedCommit: head, baseSha: base }),
    signal,
  );
  expect(revert).toHaveBeenCalledTimes(1);
});

it("refuses observed merges and reverts when no merge policy or revert backend is supplied", async () => {
  const merged: ForgeChange = { ...change, state: "merged", landed: head };
  // The revert branch the effector derives, and a bot-marked prior revert sitting on it.
  const revertKey = "revert-1";
  const revertBranch = `factory/revert/${digest("run", revertKey)}`;
  const prior: ForgeChange = {
    ...change,
    number: 5,
    headRef: revertBranch,
    body: effectMarker("run", revertKey),
    author: bot,
  };
  const client = {
    kind: "forgejo",
    binding,
    statusGuarantee: "lookup",
    guarantees: { openChange: "lookup", comment: "lookup", merge: "idempotent", revert: "lookup" },
    readChange: vi.fn(async () => merged),
    readBranch: vi.fn(async () => base),
    findByHead: vi.fn(async () => [prior]),
  } as unknown as ForgeClient;
  const effectors = createForgejoEffectors(client, { bot });
  const merge = effectors.find((e) => e.name === "forgejo.merge_pull_request");
  if (!merge) throw Error("Missing merge effector");
  // The approved head already landed, but without a durable journal and a provider-fenced
  // permit an observed landing is not accepted as this factory's merge.
  await expect(merge.apply(request, signal)).resolves.toMatchObject({
    error: { code: "merge_policy" },
  });
  const revert = effectors.find((e) => e.name === "forgejo.revert");
  if (!revert) throw Error("Missing revert effector");
  // A bot-marked revert already exists, but without the trusted inverse backend the factory
  // refuses the revert, observed or not.
  await expect(
    revert.apply(
      {
        ...request,
        effect: "forgejo.revert",
        idempotencyKey: revertKey,
        params: { number: 3, mergedCommit: head, baseSha: head },
      },
      signal,
    ),
  ).resolves.toMatchObject({ error: { code: "revert_unavailable" } });
});
