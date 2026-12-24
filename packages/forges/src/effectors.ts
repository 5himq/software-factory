import type { EffectGuarantee, Effector, EffectRequest, EffectResult } from "@agentrail/workflow";
import type {
  ChangeKey,
  ForgeChange,
  ForgeClient,
  ForgeEffectorOptions,
  ForgeIdentity,
  SourceFence,
} from "./contract.ts";
import {
  digest,
  effectMarker,
  ForgeHttpError,
  identityKey,
  object,
  positiveId,
  sha,
  str,
  text,
} from "./http.ts";

type EffectClient = ForgeClient & {
  readChangeState(key: ChangeKey, signal?: AbortSignal): Promise<ForgeChange>;
  readBranchForMerge(
    change: ForgeChange,
    signal?: AbortSignal,
  ): Promise<{ base: string; head?: string }>;
  readSourceFence?(ref: string, signal?: AbortSignal): Promise<SourceFence>;
};
type Execution = (request: EffectRequest, signal: AbortSignal) => Promise<EffectResult>;
const failed = (code: string, message: string, retryable = false): EffectResult => ({
  ok: false,
  error: { code, message },
  retryable,
});

function applied(change: ForgeChange): EffectResult {
  return {
    ok: true,
    externalUrl: change.url,
    result: {
      number: change.number,
      url: change.url,
      headSha: change.head,
      status: change.state,
      ...(change.landed && { mergeSha: change.landed }),
    },
  };
}
const ref = (name: string) => str(name.replace(/^refs\/heads\//, ""));
const escapeMarkers = (value: string) =>
  value.replaceAll("<!-- factory:effect ", "&lt;!-- factory:effect ");

export function createForgeEffectors(
  client: EffectClient,
  options: ForgeEffectorOptions,
): Effector[] {
  const { binding, kind, guarantees } = client;
  if (kind !== "gitlab" && kind !== "bitbucket") throw Error("Unsupported forge effector");
  if (
    options.bot.kind !== kind ||
    (options.bot.kind === "gitlab" && options.bot.origin !== binding.origin)
  )
    throw Error("The effector bot must belong to the bound forge");
  const bot = identityKey(options.bot);
  const pending = new Map<string, Promise<EffectResult>>();
  const suffix = kind === "gitlab" ? "merge_request" : "pull_request";
  const marker = (request: EffectRequest) => effectMarker(request.runId, request.idempotencyKey);
  function hasMarker(body: string, author: ForgeIdentity | undefined, tag: string) {
    return (
      author &&
      identityKey(author) === bot &&
      (body.trimEnd() === tag || body.trimEnd().endsWith(`\n\n${tag}`))
    );
  }
  function fencedToBot(fence: SourceFence | undefined) {
    const writers = fence?.writers;
    return (
      fence?.forcePushBlocked === true &&
      fence.deleteBlocked &&
      writers !== undefined &&
      writers.length > 0 &&
      writers.every((writer) => identityKey(writer) === bot)
    );
  }
  function changeKey(request: EffectRequest): ChangeKey {
    const value =
      request.params.change ?? request.params.pullRequest ?? request.params.mergeRequest;
    return {
      repoId: binding.repoId,
      number: positiveId(value == null ? request.params.number : object(value).number),
    };
  }
  function register(
    name: string,
    guarantee: EffectGuarantee,
    run: Execution,
    requiresApproval = false,
  ): Effector {
    const fullName = `${kind}.${name}`;
    return {
      name: fullName,
      requiresApproval,
      guarantee,
      async apply(request, signal) {
        if (request.effect !== fullName || !request.runId || !request.idempotencyKey)
          return failed("invalid_effect", "Invalid forge effect request");
        if ((request.change?.git.repo ?? request.workItem.repo) !== binding.repo)
          return failed("invalid_repo", "The effect requires the bound repository");
        const key = JSON.stringify([fullName, request.runId, request.idempotencyKey]);
        const previous = pending.get(key);
        const next = (async () => {
          await previous;
          if (signal.aborted) return failed("effect_aborted", "The effect was cancelled", true);
          return run(request, signal);
        })().catch((error: unknown) => {
          const status = error instanceof ForgeHttpError ? error.status : undefined;
          if (status === 409 || status === 422)
            return failed("forge_conflict", "The forge refused the requested change");
          // An interrupted network request or undecodable receipt leaves the outcome uncertain.
          return failed(
            "forge_request",
            "The forge operation could not be verified",
            status === undefined || status >= 500 || status === 429,
          );
        });
        pending.set(key, next);
        try {
          return await next;
        } finally {
          if (pending.get(key) === next) pending.delete(key);
        }
      },
    };
  }
  async function lookup(headRef: string, baseRef: string, tag: string, signal: AbortSignal) {
    const changes = await client.findByHead(headRef, signal);
    const marked = changes.filter(
      (change) =>
        change.sourceRepoId === binding.repoId &&
        change.baseRef === baseRef &&
        hasMarker(change.body, change.author, tag),
    );
    if (marked.length > 1) throw Error("Ambiguous effect marker");
    return marked[0];
  }
  function matchRefs(change: ForgeChange, headRef: string, baseRef: string) {
    return (
      change.sourceRepoId === binding.repoId &&
      change.headRef === headRef &&
      change.baseRef === baseRef
    );
  }
  function validOpening(
    change: ForgeChange,
    headRef: string,
    baseRef: string,
    expectedHead: string,
    tag: string,
  ) {
    return (
      matchRefs(change, headRef, baseRef) &&
      change.head === expectedHead &&
      hasMarker(change.body, change.author, tag)
    );
  }
  const open = register(`open_${suffix}`, guarantees.openChange, async (request, signal) => {
    const change = request.change?.git;
    if (!change) return failed("change_required", "Opening a change requires a Git artifact");
    const headRef = ref(change.ref),
      baseRef = ref(change.baseRef),
      head = sha(change.headSha);
    const tag = marker(request);
    const earlier = await lookup(headRef, baseRef, tag, signal);
    if (earlier)
      return earlier.head === head
        ? applied(earlier)
        : failed("head_moved", "The recovered change has a different head");
    if ((await client.readBranch(headRef, signal)) !== head)
      return failed("head_moved", "The source branch moved");
    const created = await client.openChange(
      {
        headRef,
        baseRef,
        title: text(request.params.title) || str(request.workItem.title),
        body: [escapeMarkers(text(request.params.body)), tag].filter(Boolean).join("\n\n"),
      },
      signal,
    );
    if (!validOpening(created, headRef, baseRef, head, tag)) throw Error("Unexpected open receipt");
    return applied(created);
  });
  const comment = register("comment", guarantees.comment, async (request, signal) => {
    const key = changeKey(request),
      tag = marker(request),
      body = str(request.params.body);
    const change = await client.readChangeState(key, signal);
    const notes = await client.listComments(key, signal);
    const note =
      notes.find((note) => hasMarker(note.body, note.author, tag)) ??
      (await client.comment(key, `${escapeMarkers(body)}\n\n${tag}`, signal));
    if (!hasMarker(note.body, note.author, tag)) throw Error("Unexpected comment receipt");
    const anchor = kind === "gitlab" ? `note_${note.id}` : `comment-${note.id}`;
    return {
      ok: true,
      externalUrl: `${change.url}#${anchor}`,
      result: { number: key.number, commentId: note.id },
    };
  });
  const merge = register(
    `merge_${suffix}`,
    guarantees.merge,
    async (request, signal) => {
      const artifact = request.change;
      if (!artifact) return failed("change_required", "Merging requires a Git artifact");
      if (
        !request.approval?.approvalId ||
        !request.approval.bindsTo.some((x) => x.name === artifact.name && x.hash === artifact.hash)
      )
        return failed("approval_required", "Merging requires approval bound to this Git artifact");
      const { git } = artifact;
      const key = changeKey(request),
        headRef = ref(git.ref),
        baseRef = ref(git.baseRef);
      const head = sha(git.headSha),
        base = sha(git.baseSha);
      const check = (change: ForgeChange): EffectResult | undefined => {
        if (!matchRefs(change, headRef, baseRef))
          return failed("change_mismatch", "The source repository or change refs differ");
        if (change.head !== head) return failed("head_moved", "The approved head does not match");
        if (change.state === "merged") {
          if (!change.landed)
            return failed(
              "merge_unknown",
              "The destination has not confirmed the landed commit",
              true,
            );
          if (change.landed !== head)
            return failed("merge_conflict", "The forge recorded a different landed commit");
          // An observed landing is accepted only under a merge policy: without one the factory
          // never acts on the forge's state, so an already-merged change is not its merge.
          if (!options.authorizeMerge)
            return failed(
              "merge_policy",
              "No merge policy is supplied; an observed landing is not accepted as this factory's merge",
            );
          return applied(change);
        }
        if (change.state !== "open" || change.draft || change.autoMerge)
          return failed("not_mergeable", "The change is closed, draft or queued");
        if (change.base !== base) return failed("base_moved", "The approved base does not match");
      };
      const initial = await client.readChangeState(key, signal);
      const resolved = check(initial);
      if (resolved) return resolved;
      const permit = await options.authorizeMerge?.(request, initial, signal);
      if (
        !permit ||
        !["compatible_ff_race", "provider_fenced"].includes(permit.base) ||
        (kind === "bitbucket" &&
          (!headRef.startsWith("factory/") || permit.source !== "durably_fenced_factory_only"))
      )
        return failed(
          "merge_policy",
          "Merge policy or durable source fencing could not be verified",
        );

      const current = await client.readChange(key, signal);
      const moved = check(current);
      if (moved) return moved;
      if (current.checks !== "passed")
        return failed("checks_required", "The approved head's required checks have not passed");
      const branches = await client.readBranchForMerge(current, signal);
      if (branches.head !== undefined && branches.head !== head)
        return failed("head_moved", "The source branch moved before merge");
      if (branches.base !== base) return failed("base_moved", "The destination moved before merge");
      // Bitbucket can't pin the merged commit, so verify the fence the permit attests to: only the
      // factory can push or merge into the source, and nobody can force-push or delete it.
      if (kind === "bitbucket" && !fencedToBot(await client.readSourceFence?.(headRef, signal)))
        return failed(
          "merge_policy",
          "The source branch's restrictions don't limit pushes and merges to the factory bot or block force pushes and deletes",
        );
      try {
        const receipt = await client.merge(current, signal);
        if (receipt.state === "merged" && receipt.number === key.number) {
          const result = check(receipt);
          if (result) return result;
        }
      } catch (error) {
        const reconciled = check(await client.readChangeState(key, signal));
        if (reconciled) return reconciled;
        throw error;
      }
      return failed("merge_unknown", "The forge has not confirmed the merge outcome", true);
    },
    true,
  );
  const revert = register("revert", guarantees.revert, async (request, signal) => {
    const original = await client.readChangeState(changeKey(request), signal);
    if (
      original.state !== "merged" ||
      !original.landed ||
      original.landed !== sha(request.params.mergedCommit)
    )
      return failed("revert_mismatch", "Revert requires the exact landed commit");
    const base = sha(request.params.baseSha);
    const tag = marker(request);
    const headRef = `factory/revert/${digest(request.runId, request.idempotencyKey)}`;
    // No trusted inverse backend, no revert: not even an observed one, so the refusal the CLI
    // advertises holds for reconcile paths too.
    if (!options.prepareRevert)
      return failed("revert_unavailable", "The trusted inverse Git backend is unavailable");
    const prior = await lookup(headRef, original.baseRef, tag, signal);
    if (prior) return applied(prior);
    if ((await client.readBranch(original.baseRef, signal)) !== base)
      return failed("base_moved", "The revert base moved");
    const { headSha } = await options.prepareRevert(
      {
        binding,
        original,
        mergedCommit: original.landed,
        headRef,
        baseSha: base,
        effectKey: request.idempotencyKey,
      },
      signal,
    );
    if ((await client.readBranch(original.baseRef, signal)) !== base)
      return failed("base_moved", "The revert base moved during preparation");
    if ((await client.readBranch(headRef, signal)) !== sha(headSha))
      throw Error("Revert branch moved");
    const change = await client.revert(
      {
        headRef,
        baseRef: original.baseRef,
        title: `Revert "${original.title}"`,
        body: [`Reverts ${original.landed}`, escapeMarkers(text(request.params.reason)), tag]
          .filter(Boolean)
          .join("\n\n"),
      },
      signal,
    );
    if (!validOpening(change, headRef, original.baseRef, headSha, tag))
      throw Error("Unexpected revert receipt");
    return applied(change);
  });
  const effectors = [open, comment, merge, revert];
  if (guarantees.markReady) {
    effectors.push(
      register("mark_ready", guarantees.markReady, async (request, signal) => {
        const key = changeKey(request);
        const change = await client.readChangeState(key, signal);
        if (!change.draft) return applied(change);
        if (change.state !== "open" || !client.markReady)
          return failed("not_open", "Only an open change can be marked ready");
        const updated = await client.markReady(change, signal);
        if (updated.number !== key.number || updated.draft) throw Error("Unexpected ready receipt");
        return applied(updated);
      }),
    );
  }
  return effectors;
}
