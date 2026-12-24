import {
  digest,
  effectMarker,
  type ForgeChange,
  type ForgeClient,
  type ForgeEffectorOptions,
  ForgeHttpError,
  type ForgeIdentity,
  identityKey,
} from "@agentrail/forges";
import type { EffectGuarantee, Effector, EffectRequest, EffectResult } from "@agentrail/workflow";

export type ForgejoMergeIntent = {
  key: string;
  binding: ForgeClient["binding"];
  runId: string;
  effectKey: string;
  number: number;
  approvedHead: string;
  approvedBase: string;
  headRef: string;
  baseRef: string;
  artifactHash: string;
  approvalId: string;
  authority?: NonNullable<EffectRequest["authority"]>;
};

export type ForgejoEffectorOptions = ForgeEffectorOptions & {
  /** Certify live approval, protected-branch checks, disabled deferred merges and an
   * exact destination fence held through dispatch. Forgejo itself fences only the source SHA. */
  authorizeMerge?: ForgeEffectorOptions["authorizeMerge"];
  /** Coordinator-owned. Persist and fence the intent before returning true. A prior reservation
   * or an unverified authority fence must refuse. Retain ambiguous reservations across restarts. */
  mergeJournal?: {
    has(intent: ForgejoMergeIntent, signal: AbortSignal): Promise<boolean>;
    reserve(intent: ForgejoMergeIntent, signal: AbortSignal): Promise<boolean>;
  };
};

type Client = ForgeClient & { readChangeState?: ForgeClient["readChange"] };
type Run = (request: EffectRequest, signal: AbortSignal) => Promise<EffectResult>;

const fail = (code: string, message: string, retryable = false): EffectResult => ({
  ok: false,
  error: { code, message },
  retryable,
});
const unknown = () =>
  fail("outcome_unknown", "Forgejo has not proved that the approved commit landed", true);

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function required(value: unknown) {
  const parsed = text(value);
  if (!parsed) throw Error("Missing required Forgejo parameter");
  return parsed;
}
function sha(value: unknown) {
  const parsed = required(value);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(parsed)) throw Error("Invalid Forgejo SHA");
  return parsed;
}
function ref(value: string) {
  return required(value.replace(/^refs\/heads\//, ""));
}
function number(params: EffectRequest["params"]) {
  const target = params.change ?? params.pullRequest;
  const value =
    target && typeof target === "object" && "number" in target ? target.number : params.number;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    throw Error("Invalid Forgejo pull request number");
  return value;
}
function applied(change: ForgeChange, head = change.head): EffectResult {
  return {
    ok: true,
    externalUrl: change.url,
    result: {
      url: change.url,
      number: change.number,
      headSha: head,
      status: change.state,
      ...(change.landed && { mergeSha: change.landed }),
    },
  };
}
function appendMarker(body: string, marker: string) {
  return [body.replaceAll("<!-- factory:effect ", "&lt;!-- factory:effect "), marker]
    .filter(Boolean)
    .join("\n\n");
}
const markerFor = (request: EffectRequest) => effectMarker(request.runId, request.idempotencyKey);

export function createForgejoEffectors(
  client: Client,
  options: ForgejoEffectorOptions,
): Effector[] {
  const { binding, guarantees } = client;
  if (
    client.kind !== "forgejo" ||
    options.bot.kind !== "forgejo" ||
    options.bot.origin !== binding.origin
  )
    throw Error("The effector bot must belong to the bound Forgejo instance");
  const bot = identityKey(options.bot);
  const pending = new Map<string, Promise<EffectResult>>();
  const keyFor = (request: EffectRequest) => ({
    repoId: binding.repoId,
    number: number(request.params),
  });
  const read = (key: ReturnType<typeof keyFor>, signal: AbortSignal) =>
    client.readChangeState ? client.readChangeState(key, signal) : client.readChange(key, signal);

  function register(
    suffix: string,
    guarantee: EffectGuarantee,
    run: Run,
    requiresApproval = false,
  ): Effector {
    const name = `forgejo.${suffix}`;
    return {
      name,
      requiresApproval,
      guarantee,
      async apply(request, signal) {
        if (request.effect !== name || !request.runId || !request.idempotencyKey)
          return fail("invalid_effect", "Invalid Forgejo effect request");
        if ((request.change?.git.repo ?? request.workItem.repo) !== binding.repo)
          return fail("invalid_repo", "The effect requires the bound repository");
        const key = digest(name, request.runId, request.idempotencyKey);
        const previous = pending.get(key);
        const next = (async () => {
          await previous;
          if (signal.aborted) return fail("effect_aborted", "The effect was cancelled", true);
          return run(request, signal);
        })().catch((error: unknown) => {
          const status = error instanceof ForgeHttpError ? error.status : undefined;
          return fail(
            "forge_request",
            "The Forgejo operation could not be verified",
            status === undefined || status === 429 || status >= 500,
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

  function marked(value: { body: string; author?: ForgeIdentity }, marker: string) {
    const body = value.body.trimEnd();
    return (
      value.author &&
      identityKey(value.author) === bot &&
      (body === marker || body.endsWith(`\n\n${marker}`))
    );
  }
  function sameRefs(change: ForgeChange, headRef: string, baseRef: string) {
    return (
      change.repoId === binding.repoId &&
      change.sourceRepoId === binding.repoId &&
      change.headRef === headRef &&
      change.baseRef === baseRef
    );
  }
  async function lookup(headRef: string, baseRef: string, marker: string, signal: AbortSignal) {
    const found = (await client.findByHead(headRef, signal)).filter(
      (change) => sameRefs(change, headRef, baseRef) && marked(change, marker),
    );
    if (found.length > 1) throw Error("Ambiguous Forgejo effect marker");
    return found[0];
  }

  const open = register("open_pull_request", guarantees.openChange, async (request, signal) => {
    const git = request.change?.git;
    if (!git) return fail("change_required", "Opening a pull request requires a Git artifact");
    const headRef = ref(git.ref);
    const baseRef = ref(git.baseRef);
    const head = sha(git.headSha);
    const marker = markerFor(request);
    const prior = await lookup(headRef, baseRef, marker, signal);
    if (prior)
      return prior.head === head
        ? applied(prior)
        : fail("head_moved", "The pull request head moved");
    if ((await client.readBranch(headRef, signal)) !== head)
      return fail("head_moved", "The source branch moved before opening the pull request");
    const change = await client.openChange(
      {
        headRef,
        baseRef,
        title: required(text(request.params.title) || request.workItem.title),
        body: appendMarker(text(request.params.body), marker),
      },
      signal,
    );
    if (!sameRefs(change, headRef, baseRef) || change.head !== head || !marked(change, marker))
      throw Error("Unexpected Forgejo open receipt");
    return applied(change);
  });

  const status = register("publish_status", client.statusGuarantee, async (request, signal) => {
    const artifact = request.change;
    if (!artifact)
      return fail("change_required", "Publishing status requires an exact Git artifact");
    const head = sha(artifact.git.headSha);
    if (request.params.sha !== undefined && request.params.sha !== head)
      return fail("head_moved", "The requested status SHA differs from the Git artifact");
    const { state, name, url, description } = request.params;
    if (state !== "pending" && state !== "passed" && state !== "failed")
      return fail("invalid_status", "The status must be pending, passed or failed");
    const statusId = await client.publishStatus(
      {
        sha: head,
        runId: request.runId,
        stageId: request.stage.id,
        state,
        name: required(name),
        url: required(url),
        ...(typeof description === "string" && { description }),
      },
      signal,
    );
    return { ok: true, result: { statusId, headSha: head } };
  });

  const comment = register("comment", guarantees.comment, async (request, signal) => {
    const key = keyFor(request);
    const change = await read(key, signal);
    const marker = markerFor(request);
    const body = appendMarker(required(request.params.body), marker);
    const matches = (await client.listComments(key, signal)).filter((note) => marked(note, marker));
    if (matches.length > 1) throw Error("Ambiguous Forgejo comment receipt");
    const note = matches[0] ?? (await client.comment(key, body, signal));
    if (!marked(note, marker)) throw Error("Unexpected Forgejo comment receipt");
    return {
      ok: true,
      externalUrl: `${change.url}#issuecomment-${note.id}`,
      result: { number: key.number, commentId: note.id },
    };
  });

  const merge = register(
    "merge_pull_request",
    guarantees.merge,
    async (request, signal) => {
      const artifact = request.change;
      const approval = request.approval;
      if (
        !artifact ||
        !approval?.approvalId ||
        !approval.bindsTo.some(({ name, hash }) => name === artifact.name && hash === artifact.hash)
      )
        return fail("approval_required", "Merging requires approval bound to the Git artifact");
      const key = keyFor(request);
      const git = artifact.git;
      const headRef = ref(git.ref),
        baseRef = ref(git.baseRef);
      const head = sha(git.headSha),
        base = sha(git.baseSha);
      const intent: ForgejoMergeIntent = {
        key: digest(
          binding.tenantId,
          binding.teamId,
          binding.projectId,
          binding.sourceId,
          binding.origin,
          binding.repoId,
          request.runId,
          request.idempotencyKey,
        ),
        binding,
        runId: request.runId,
        effectKey: request.idempotencyKey,
        number: key.number,
        approvedHead: head,
        approvedBase: base,
        headRef,
        baseRef,
        artifactHash: artifact.hash,
        approvalId: approval.approvalId,
        ...(request.authority && { authority: request.authority }),
      };
      const journal = options.mergeJournal;
      const reserved = await journal?.has(intent, signal);
      const provesLanding = (change: ForgeChange) =>
        change.number === key.number &&
        sameRefs(change, headRef, baseRef) &&
        change.state === "merged" &&
        change.landed === head;

      let initial: ForgeChange;
      try {
        initial = await read(key, signal);
      } catch (error) {
        if (reserved) return unknown();
        throw error;
      }
      if (provesLanding(initial)) {
        // An observed landing is accepted only under a full merge policy (a durable journal
        // and a provider-fenced permit): without one the factory never acts on the forge's
        // state, so an already-merged pull request is not its merge.
        if (!journal || !options.authorizeMerge)
          return fail(
            "merge_policy",
            "No merge policy is supplied; an observed landing is not accepted as this factory's merge",
          );
        return applied(initial, head);
      }
      if (reserved || initial.state === "merged") return unknown();
      if (initial.number !== key.number || !sameRefs(initial, headRef, baseRef))
        return fail(
          "change_mismatch",
          "The Forgejo pull request differs from the approved artifact",
        );
      if (initial.head !== head || initial.base !== base)
        return fail("revision_moved", "The Forgejo source or destination revision changed");
      if (initial.autoMerge) return unknown();
      if (initial.state !== "open" || initial.draft)
        return fail("not_mergeable", "The Forgejo pull request is closed or draft");
      const permit = await options.authorizeMerge?.(request, initial, signal);
      if (!journal || permit?.base !== "provider_fenced")
        return fail(
          "merge_policy",
          "Forgejo merge requires a durable journal and a provider-fenced destination",
        );

      const current = await client.readChange(key, signal);
      if (provesLanding(current)) return applied(current, head);
      if (current.state === "merged" || current.autoMerge) return unknown();
      if (
        current.number !== key.number ||
        !sameRefs(current, headRef, baseRef) ||
        current.state !== "open" ||
        current.draft ||
        current.head !== head ||
        current.base !== base
      )
        return fail("revision_moved", "The Forgejo merge precondition changed");
      if (current.checks !== "passed")
        return fail("checks_required", "The approved Forgejo head has unverified checks");

      const [source, destination] = await Promise.all([
        client.readBranch(headRef, signal),
        client.readBranch(baseRef, signal),
      ]);
      if (source !== head || destination !== base)
        return fail("revision_moved", "A Forgejo branch moved before merge");
      if (!(await journal.reserve(intent, signal))) return unknown();
      try {
        const receipt = await client.merge(current, signal);
        if (provesLanding(receipt)) return applied(receipt, head);
      } catch {
        // A lost reply may hide a write. The reservation makes another delivery read-only.
      }
      try {
        const receipt = await read(key, signal);
        if (provesLanding(receipt)) return applied(receipt, head);
      } catch {
        return unknown();
      }
      return unknown();
    },
    true,
  );

  const revert = register("revert", guarantees.revert, async (request, signal) => {
    const original = await read(keyFor(request), signal);
    if (original.state !== "merged" || original.landed !== sha(request.params.mergedCommit))
      return fail("revert_mismatch", "Revert requires the exact landed Forgejo commit");
    const base = sha(request.params.baseSha);
    const marker = markerFor(request);
    const headRef = `factory/revert/${digest(request.runId, request.idempotencyKey)}`;
    // No trusted inverse backend, no revert: not even an observed one, so the refusal the
    // CLI advertises holds for reconcile paths too.
    if (!options.prepareRevert)
      return fail("revert_unavailable", "The trusted inverse Git backend is unavailable");
    const prior = await lookup(headRef, original.baseRef, marker, signal);
    if (prior) return applied(prior);
    if ((await client.readBranch(original.baseRef, signal)) !== base)
      return fail("base_moved", "The revert base moved");
    const { headSha } = await options.prepareRevert(
      {
        binding,
        original,
        mergedCommit: original.landed,
        baseSha: base,
        headRef,
        effectKey: request.idempotencyKey,
      },
      signal,
    );
    if (
      (await client.readBranch(original.baseRef, signal)) !== base ||
      (await client.readBranch(headRef, signal)) !== sha(headSha)
    )
      return fail("revision_moved", "A revert branch moved during preparation");
    const reason = text(request.params.reason);
    const change = await client.revert(
      {
        headRef,
        baseRef: original.baseRef,
        title: `Revert "${original.title}"`,
        body: appendMarker(
          [`Reverts ${original.landed}`, reason].filter(Boolean).join("\n\n"),
          marker,
        ),
      },
      signal,
    );
    if (
      !sameRefs(change, headRef, original.baseRef) ||
      change.head !== headSha ||
      !marked(change, marker)
    )
      throw Error("Unexpected Forgejo revert receipt");
    return applied(change);
  });

  const effectors = [open, status, comment, merge, revert];
  if (client.markReady && guarantees.markReady) {
    const mark = client.markReady;
    effectors.push(
      register("mark_ready", guarantees.markReady, async (request, signal) => {
        const change = await read(keyFor(request), signal);
        if (!change.draft) return applied(change);
        if (change.state !== "open")
          return fail("not_open", "Only an open pull request can be marked ready");
        return applied(await mark(change, signal));
      }),
    );
  }
  return effectors;
}
