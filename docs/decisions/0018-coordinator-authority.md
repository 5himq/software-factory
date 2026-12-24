# ADR-0018: Coordinator identity and restart

- **Status:** proposed
- **Date:** 2026-11-25 (revised in P2-00c after the P2-R0b re-check)
- **Task:** P2-00b, P2-00c · **Author:** design agent, Claude Opus 5.5
- **Plan sections:** docs/architecture-plan.md §5.2 (receipts, outbox, timers, leases and the epoch), §5.9 (one coordinator, no election), §2.5 (artifacts)
- **Related:** ADR-0013 (sync), ADR-0014 (workers), ADR-0015 (identity); the reviews P2-R0 (H1–H6) and P2-R0b (problems 1–7)

## Question

Phase 2 has exactly one coordinator per team. It is the only writer, for the team's whole life. Workers run attempts for it, and trusted replicas copy its log to browse offline. What makes a coordinator **restart**, and a laptop going **offline** mid-run, recover without lost or duplicated effects?

- The log must have one writer whose ids never collide, and every replica must be able to check that it holds that writer's history.
- A retried command, report or effect must get the answer it got the first time, across a restart.
- Every grant a worker holds must lapse on its own when the coordinator stops, not wait for a sweep in a process that has stopped.
- Upgrading a Phase 1 store must be all or nothing, and a replica must never serve half of it.

These are the architecture plan's Phase 2 recovery criteria. None of them needs a second writer.

### What changed in P2-00c

P2-00b answered the first review with a standby that could be promoted: a planned handoff, and an operator-fenced recovery when the coordinator was gone. The re-check (P2-R0b) found four new high problems in that design alone:

1. a handoff could strand both coordinators;
2. the recovery fence covered fewer processes than the capabilities did;
3. the per-writer chain didn't establish the whole prefix across writers;
4. the migration could activate half of a legacy decision on a promoted standby.

**The lead's scope decision:** `factory coordinator promote`, standby promotion, the planned handoff, operator-fenced recovery, equal-epoch conflict handling and standby blob readiness all move to **Phase 3**. The appendix keeps that design, the re-check's objections to it, and its types, so the work isn't lost.

## Options considered

| Option | For | Against |
| --- | --- | --- |
| **One coordinator for the team's life; recover by restarting it** (chosen) | Meets Phase 2's exit criteria (a restart, a laptop offline) with one writer, so there is no fencing, no prefix to agree and no split brain. Every rule below is testable on one machine | A dead coordinator machine stops the team until it comes back with its store. Restoring a store from a backup isn't supported |
| A promotable standby: planned handoff plus operator-fenced recovery (P2-00b) | A team survives losing the coordinator's machine | The re-check's problems 1–4. Each needs more design than Phase 2's exit criteria justify. Phase 3 |
| Automatic failover with leader election (Raft, a lease in a shared store) | No person | §5.9 rejects it: a partition freezes the minority side. A shared lease store is a new service |
| Synchronous replication to an always-on standby | A promotion would lose nothing | Only matters once there is promotion. Phase 3 |

## Decision

**GO WITH CONDITIONS.**

### The writer

- **Every log has one writer, the coordinator.** Workers write no events (ADR-0014); replicas write nothing (ADR-0013).
- **The writer id is the store's own node id,** fixed when the store was created. Every Phase 1 store's is `workflow` (`packages/cli/src/up-agents.ts`).
  - It is a `NodeId`, so every event id and commit reference built from it passes the envelope's validator (`packages/contracts/src/envelope.ts:54`: at most 63 characters, then `:` and the sequence number).
  - It is never derived. The first design's `<node>.e<epoch>` could overflow the validator for a long node id, and could equal another node's id (`mini.e2`). Phase 2 derives nothing, and the log has no other writer to collide with.
- **Every node persists one `CoordinatorAuthority`** (`packages/workflow/src/contract.ts`): epoch 1, the coordinator's node id and stable transport key, the writer id, and `how: "initial"`. Core writes it once, in the transaction that migrates the store and writes the log's first commit (`AuthorityChange` `start`, below).
- **The coordinator's key names its installation** (P2-F37). It is `install:` and the SHA-256 of an installation id: 256 random bits, made on first use, kept 0600 in the user's configuration directory (`$XDG_CONFIG_HOME/agentrail`, else `~/Library/Application Support/agentrail` on macOS and `~/.config/agentrail` elsewhere), never in the state directory. The store and the log record only the digest, so a copied state directory carries nothing that produces the key. `factory up --serve-workers` fails when the id can't be read or made. A store bound to another identity is refused with both named, and is never rebound. The installation id may not sit inside the state directory, nor the state directory inside the id's (resolved after symlinks), or a copy of one would carry the other; `factory up` refuses before it makes or reads an id (P2-F42). `coordinator.json` is written only after the store has admitted the coordinator, and `--node` takes precedence over a kept one: the store's binding is the only judge.
- **Core gates on it** (P2-01a):

| State | Commands, timers, lease grants | Effect dispatch |
| --- | --- | --- |
| `coordinator` | yes | yes |
| `replica` | no (`not-authority`) | no |

- **The epoch is core's lease generation, and it stays 1.** A restart doesn't change it, so a lease granted before a restart still renews after it.
- **Replicas bind the authority they first see.** A replica's first ingested commit is the `start` commit, which binds the writer and the key. Every later page carries the authority, and a different writer or key stops the replica (`fork`). A replica or worker is given its coordinator's address; there are no candidate lists.
- **The chain is checked on every commit** (ADR-0013). `chain = sha256(previous chain + "|" + digest)`. A replica that holds commit *n* with the same chain as the coordinator holds the same history up to *n*. A commit with one changed byte, a gap, or another writer is refused, and nothing of it is kept.
- **A peer's claims are diagnostics.** A hello's `last` never stops the coordinator. A replica claiming commits beyond the coordinator's head gets `ahead`; it is logged and the replica stops.

### A store restored from a copy

Not supported in Phase 2. It is a recovery, and recovery is Phase 3. What Phase 2 does:

- **It is detected.** A restored coordinator writes commits at sequence numbers its replicas already hold, with other chains. A replica that asks after its own last commit gets `ahead` until the coordinator passes it, then `fork`. Either way it stops and says so; it never ingests the divergent history.
- **It is not repaired.** An operator who restored the coordinator anyway runs `factory replica --rebuild` on each replica: it exports its old log for inspection and copies the coordinator's log from the start, keeping its blob cache.
- **Effects may repeat.** Outbox rows that finished after the backup are pending again. Idempotent effects find their earlier result; lookup effects look first (below). The runbook says to treat every pending effect as possibly done.

### Restart

- **Durable across a restart:** the log, receipts, the outbox and its delivery attempts, timers, the lease table, the access records (session and token ids, never secrets), upload receipts, accepted heads and push snapshots.
- **Lost on a restart:** in-memory claim replies, which hold the assignment's secrets (ADR-0014 says what a retried claim gets), and the process's monotonic clock. A new **incarnation id** is chosen at every start.
- **Startup order:**
  0. read the store's authority record before replaying, verifying against or serving it (P2-F37): a replica's copy is refused by every start, and a store bound to a team's coordinator by every start but `--agents --serve-workers`;
  1. migrate the store if it is a Phase 1 store (below);
  2. sweep the lease table: revoke the git session, the data-plane grant and the model token of every lease that expired while the coordinator was down;
  3. open the data plane and the sync and worker listeners, reclaiming the data plane and any exposure factory-net still holds for this coordinator (ADR-0014, "What a restart keeps"); worker calls are served on the Unix socket and the tailnet only, never on the HTTPS listener, which serves replica sync and device enrollment;
  4. start the outbox, under the ambiguity wait (below).
- **Leases still within their TTL** renew as soon as the coordinator is back. The default TTL of 60 s covers a process restart, not a reboot.
- **MCP access ends on coordinator restart.** The broker keeps its grant vault and run registry, but the new process has new run signing keys, a new gateway client key, and new listeners. It loses the in-memory sandbox bindings. Attempts that survive the restart cannot use their old MCP access even if their leases still renew. A new attempt receives a new binding and run token.
- **Timers fire late, never twice:** a timer row is finished in the transaction that appends its event.
- **A promoted solo store can't become a team store** (P2-F20): a team coordinator on a store whose lease generation is above 1, bound or not, gets `PromotedStore` from every engine call, before binding or migrating (P2-F23 extends this to stores already bound); the store keeps working in solo mode.
- **A replica never writes a store it hasn't adopted** (P2-F20): `stored()` only reads; a replica refuses a populated, unowned store (`populated`) before any schema activation or role binding, and activates an empty Phase 1 store in the transaction that writes its replica record. A replica never converts version 1 projections or settles their marker on a read (P2-F23); one that adopts an empty version 1 store drops the leftover projection rows in that same transaction, and a replica engine binds no coordinator identity.
- **A bound store refuses an engine with no identity** (P2-F16, P2-R1a H9). Once a store is bound to a coordinator identity, an engine started without one is refused, like one with a different identity, so a copy of a team store can't be reopened as a solo writer. A store that was never bound keeps solo behaviour. Every engine of `factory up` gets the same identity (P2-20).

### Upgrading a Phase 1 store (problem 4, M2)

The migration is **one store transaction**, and the schema version moves to 3 inside it (P2-F16, P2-R1a M4): opening a Phase 1 store leaves it at version 2, so there is no separately committed intermediate state. Before it commits, the store is the Phase 1 store, untouched. After it commits, the store is fully migrated. A crash between those leaves the Phase 1 store, and the next start migrates again from the beginning. SQLite and Postgres both hold a transaction of Phase 2's sizes (tens of thousands of events).

In that transaction core writes, in order:

1. **One legacy commit per Phase 1 event,** in log order, with `legacy: true`.
   - No event is refused for its size. A legacy commit larger than a page travels as a `CommitStub`, and the replica fetches it alone (`SYNC_ROUTES.commit`, ADR-0013). Before P2-00c, an event over 64 MiB stopped the migration and left the store unusable.
2. **Legacy receipt commits.** Every Phase 1 receipt is carried over as a `CommandReceipt` with `legacy: true`, its digest computed from the stored command. A retry of a pre-migration key therefore still gets its first answer, and a different command under it is still `key-conflict`.
3. **Legacy queue commits.** Every pending outbox and timer row, each as an `enqueue`. They are split across as many commits as `SYNC_LIMITS.commitBytes` needs. Before P2-00c, one queue commit held every pending row, whatever its size.
4. **The `start` commit:** the authority record, with a `Baseline` counting the legacy events, receipts and rows above.

A store that never ran Phase 1 writes only the `start` commit, with a zero baseline.

**Replicas never serve a partial baseline.** A replica serves nothing until it has ingested the `start` commit. Its `HealthResponse.node.baseline` is `copying`, and every other route answers 503 `replica_syncing` naming the coordinator. On ingesting `start`, it checks its own counts against the baseline (`baseline-mismatch` otherwise) and begins serving.

### Receipts and queues replicate with the log (H4)

- **Receipts.** A commit carries a `CommandReceipt` for each command it decided:
  - the key;
  - a digest of the command (`{ actor, body, correlationId?, stream }`, canonical JSON);
  - the authenticated actor;
  - for worker commands, the lease holder and the digest of the worker's request (`request`, below);
  - the event ids it appended.
- **Receipts are read before the fence** (P2-01a changes `handle`). An identical retry gets its original answer even after the lease has expired or been released. Only a new mutation needs a live fence. A different command under the same key is `key-conflict`.
- **A worker's report is compared by its request, not by the command built from it.** The coordinator enriches a report before it records it: it describes the change and computes the artifact hash. The receipt therefore holds `request`, the digest of `{ worker, fence, report }` as the transport authenticated it, and core compares a retry with that (`handleWorker(command, fence, { request })`). A retry is `duplicate` exactly when the worker sent the same bytes.
- **Conflict records are idempotent.** `lease.conflict_detected` is recorded under the key `conflict:<stale lease id>:<current lease id>`.
- **Queues.** A commit carries its queue changes: each `enqueue`, each delivery `attempt`, each `finish` and each `fail`. A replica applies them to dormant queues it never runs, so its queues equal the coordinator's. Every finished row has its settlement in the log, including a revert watch that found nothing and so appended no event.

### Effects (problem 5, H3)

**Each effector declares a guarantee** (`EffectGuarantee` in the workflow contract): `idempotent`, `lookup` or `at_least_once`.

| Effector | Guarantee | Why |
| --- | --- | --- |
| `github.open_pull_request` | **lookup** | GitHub refuses a second open pull request per head and base, but not one after the first was closed. The effector's lookup must find its pull request in any state, by head branch and hidden marker (P2-02 changes `findByHead`'s `openOnly` for it). P2-00b called it idempotent; the re-check showed a lost reply plus a closed pull request gives a second one |
| `github.merge_pull_request` | idempotent | The merge is guarded by the head SHA; a second merge is refused and finds the merged one |
| `github.mark_ready` | idempotent | It sets a state |
| `github.revert` | lookup | It looks, newest first back to the original merge, for a pull request carrying its hidden marker before opening one |
| `github.comment` | lookup | It looks for its hidden marker before posting; GitHub has no conditional create |
| `github.submit_review` | lookup | It looks for its hidden marker before submitting; GitHub takes the same review twice |
| `github.add_labels`, `github.remove_labels` | idempotent | They set a state |
| `github.approve_workflow_run` | idempotent | It approves only a run that is waiting for approval, at the expected head SHA |
| Linear comments, Slack posts (P2-27, P2-26) | lookup | A marker, or message metadata |
| Outbound webhooks, web push (P2-25) | at least once | The receiver may ignore `Idempotency-Key` |

**The rules:**

1. **Only the coordinator dispatches.**
2. **Every delivery attempt is persisted before it starts.** Core's `dispatch` records an `EffectAttempt` (attempt number, incarnation, wall time) in the transaction that takes the outbox row, and passes it to `deliver` (P2-01a). It is replicated as a `QueueChange` `attempt`. Attempt *n* > 1 is a redelivery: every earlier attempt may have run.
3. **Each attempt is recorded on the run.** Phase 1 keyed the workflow's `effect_started` command `effect-start:<row key>`, so a redelivery got the first receipt and recorded nothing. And the decider emitted `effect.started` only from `requested`. P2-02 keys it `effect-start:<row key>:<attempt>`, and the decider records `effect.started` from `requested` or `started`, so the timeline shows every attempt.
4. **The ambiguity wait runs on the delivering process's own clock.** Peers may differ by up to five minutes, more than the wait itself, so no time another process wrote is ever compared. A redelivered `lookup` effect is not taken until `EffectAmbiguityMs` (2 minutes) has passed on this process's monotonic clock:
   - from this process's start, when the previous attempt was an earlier incarnation's (a restart);
   - from the previous attempt's start, when it was this incarnation's own (a visibility timeout).

   The domain marks such rows (`redeliverAfterMs` on the outbox intent, P2-02), and core holds them until the wait has passed (P2-01a), so no delivery sleeps holding a row. `idempotent` and `at_least_once` effects are redelivered at once.

   **A redelivery is any later delivery of the same effect** (P2-F16, P2-R1a H3): a new queue row for it after an ambiguous failure (the intent names the effect, `effectKey`), and a Phase 1 row carried over by the migration (whose keys the migration records). The hold is **in memory only**: core passes held rows over (`next(…, except)`) and never moves a replicated row's `due` without a journal entry (P2-R1a M3).

   **Phase 1 effects (P2-F20, P2-R1c):** the delivering engine reads the baseline's Phase 1 events with its own domain the first time a row needs it (P2-F23: whichever local engine migrated the store, the keys are found; events its domain doesn't accept are skipped), and a new row of an effect that history requested is held like a redelivery, from this process's start, until it has a recorded attempt. That covers a lookup Phase 1 failed ambiguously whose retry timer fires after the upgrade. The cost: a Phase 1 effect requested again is held up to two minutes after each start until it has an attempt, and one scan of the Phase 1 history per process start, in the first dispatch that needs it. Holds are read in pages (`due(kind, through, limit, offset)`), never as a bound list of held keys.
5. **An outcome a lookup can't settle goes to a person, durably.** After three failed lookups, the effect fails with `outcome_unknown`. Phase 1 would fail the run on any non-retryable failure of its current effect; this one doesn't.
   - A current effect blocks the run instead: `blocked`, reason `outcome_unknown`, with `blocked.effect` naming the effect's idempotency key.
   - Any other effect (a revert, an issue comment) raises an Inbox item naming it.
   - The person's action is `retry` with `effect` set (`RunActionRequest` in `api.ts`). It re-requests the effect under **the same idempotency key**, so its lookup runs first and finds the earlier result if the first call landed.
   - The block, the Inbox item and the retry are commands with their own keys, so a restart neither loses nor repeats them.
   - A non-retryable failure of a `lookup` effect after a try, or a delivery, that may have landed is `outcome_unknown` too: a later try's refused read, or a redelivery's after the delivering process died, says nothing about the earlier call (P2-F38).
   - The schema addition (`outcome_unknown` in `BlockedReason`, `effect` in `BlockedDetail`) and its web app entry are listed in the plan's contract changes. They land with P2-02's brief, because the web app keeps one entry per blocked reason.
6. **An effector that requires approval must be `idempotent`.** Today that is the merge. A `lookup` effector can still duplicate when the provider commits the first call after the wait, so it may never carry an approval. The scheduler refuses at startup an effector declared `lookup` with `requiresApproval` (P2-02).

- **The in-memory map in `packages/effectors`** that serialises overlapping deliveries stays as an optimisation. Correctness across a restart rests on the rules above.
- **Notifications stay at least once.**

### Leases and their access (H5, problem 2)

ADR-0014 has the worker side. The coordinator's side:

- **Lease ids name the fence:** `<runId>:<stage>:<attempt>:g<generation>e<lease epoch>` (`LeaseId`). With the holder in `lease.granted.worker`, the durable grant record names the full fence.
- **Every grant lapses on the clock of the process that enforces it.** So none outlives a coordinator that has stopped, and none waits for a sweep in a process that is down:

| Grant | Enforced by | Lapses |
| --- | --- | --- |
| A remote worker's data-plane grant (its node, the git session, the model token) | factory-net's data plane (P2-06, built: `DataPlaneGrant`, `renewGrant`, `revokeGrant`) | at the lease's expiry, which the coordinator moves later on every renewal |
| The git session itself | factory-net's git proxy (P2-06b: `GitProxy.extend`) | at the lease's expiry plus one TTL, moved later on every renewal, within the hard cap. This covers a sandbox on the coordinator's own host, which doesn't pass through the data plane |
| A broker run token (2c) | the broker (P2-07, built: `renewLease`, `leaseDeadline`) | at the lease deadline the broker holds, moved later on every renewal, within the cap |
| The model-proxy token | the model proxy, in the coordinator's process (P2-20) | checked against the live lease table on every request; a stopped coordinator serves nothing |

- **The hard cap** is the attempt's time limit plus ten minutes, or six hours when it has none. No renewal moves a grant, or the lease itself, past it: near the cap a renewal gives less than the TTL, and at the cap the lease runs out (P2-F28). Core enforces the cap in the transaction that renews or confirms the fence, and a lease claimed for longer is cut to the cap when its grant is recorded (P2-F38).
- **The reservation limit** (Wave 4, P2-F81): a lease whose attempt holds path reservations (a partitioned fanout's branch, ADR-0019) also ends at the reservation's last confirmed deadline. Core keeps it beside the cap (`LeaseBound.limit`): an absolute time, moved later only, applied in the same transactions. So the lease, its model token, its data-plane grant, its broker deadline and report admission all end there, and a lease that reached it isn't revived. The git session still ends one TTL after the lease, as above.
- **The coordinator also revokes all four:**
  - on release, reclaim and cancel;
  - within one heartbeat of the lease's expiry;
  - at startup, before the data plane opens.

  A revocation the adapter doesn't confirm stays owed, and the sweep retries it. That includes a `GitProxy.close` that rejects because the proxy can't confirm (P2-20 blocker 4). factory-net keeps a revoked data-plane id until its cap, so a delayed install with it is refused (blocker 6). It keeps them across its own restart: in its `--state-dir`, or, for a node started with `--socket` alone (the system Tailscale backend), in `factory-net-state` beside the socket (P2-F34, P2-R2c M2).
- **The coordinator keeps what it needs to check a report** in its store, keyed by lease id:
  - the request it built;
  - the session, grant and token ids (never the secrets), every one of them the coordinator's own and recorded before its grant is asked for (`gs:`, `mt:` and `dp:` with the lease id);
  - the frozen snapshot of the session's push records (ADR-0014);
  - the run's `AcceptedHead` per push ref, with its provenance.

## Consequences

- **Core (P2-01a), in `packages/core` and `packages/store`:**
  - the commit journal: commits, the chain, receipts and queue changes, including attempts;
  - the writer id: the store's node id, never derived;
  - receipts before fences, and worker receipts compared by `request`;
  - the authority record and its gates, written once;
  - `engine.authority()`;
  - commit ingest with dormant queues, bound to the followed authority;
  - the commit size limit, and stubs for oversized legacy commits;
  - `clock-skew` with `retryAt`, and `clock-ahead` (ADR-0013);
  - delivery attempts, the incarnation id, and holding rows marked `redeliverAfterMs`;
  - the one-transaction migration, receipts carried over, and the `start` commit's baseline;
  - `composeDomains`.
- **Workflow and effectors (P2-02):**
  - the guarantee declarations, with `open_pull_request` as `lookup` and a lookup over closed pull requests;
  - the per-attempt start key, `effect.started` per attempt, and `redeliverAfterMs` on lookup rows;
  - `outcome_unknown`: the block, the Inbox item and `retry` with `effect`;
  - `BlobReferences` for runs;
  - the lease access lifecycle: renewing and revoking data-plane grants, sessions and broker leases.
- **Sync (P2-01b):** the commit route and stubs, authority binding, `baseline()` and the `copying` state, `rebuild`.
- **Server (P2-21):** 503 `replica_syncing` until the replica holds the baseline; the replica's owner-only server.
- **factory-net (P2-06b):** `extend` and `freeze` on git sessions.
- **CLI (P2-20):** `factory replica --rebuild`; the startup order above. No `promote`, `resume` or `orphans`.
- **Architecture plan §5.9 should read:** "Phase 2 has one coordinator per team, its only writer. A restart recovers everything. Promoting a standby, handing off and recovering a lost coordinator are Phase 3."

### Conditions

1. **Tests in P2-01a:**
   - a crash at every write of the migration leaves the untouched Phase 1 store or the fully migrated one, and a retried migration then succeeds;
   - a Phase 1 receipt still answers its key after migration, and a different command under it is `key-conflict`;
   - pending rows over `commitBytes` in total split across several queue commits, and an event over a page migrates;
   - `handle`, `fireTimer`, `dispatch` and `claim` refuse on a replica;
   - an identical command after its lease ended returns its receipt, and a worker report retried with the same request bytes but a differently enriched command is a duplicate;
   - a redelivery records attempt 2 before `deliver` runs; a row marked `redeliverAfterMs` isn't taken before the wait on a fake monotonic clock, whatever the previous attempt's wall time says;
   - a replica of a copied store reproduces the original's pending outbox, attempts and timer keys from commits alone.
2. **Tests in P2-01b:**
   - a replica serves 503 `replica_syncing` until it ingests `start`, then everything; a wrong baseline is refused;
   - a tampered commit, a gap and another writer are refused;
   - a coordinator restored from a copy makes its replica stop with `ahead`, then `fork`, and `rebuild` recovers it;
   - a stub is fetched, re-chained and ingested.
3. **Tests in P2-02:**
   - a fake GitHub that commits a comment 30 s after a restart gets one comment, because the redelivery waits `EffectAmbiguityMs` from the restart, and the test names the duplicate a commit later than that can still cause;
   - a pull request opened, then closed, then redelivered after a lost reply: the lookup finds the closed one, and no second pull request opens;
   - three failed lookups block the run with `outcome_unknown`; `retry` with the effect re-requests it under the same key; both survive a restart;
   - an effector declared `lookup` with `requiresApproval` is refused at startup.
4. **Tests in P2-20, across processes:**
   - restart the coordinator while two attempts run and a comment is in flight: one pull request, one comment, one merge;
   - kill the coordinator for longer than a lease: the worker's data-plane grant and git session stop working on factory-net's clock alone.

## Not verified

- **How long GitHub keeps processing a request after the client gave up.** `EffectAmbiguityMs` assumes well under two minutes.
- **The cost of one commit row per transaction and per legacy event,** and of migrating in one transaction, at Phase 2 sizes. Not measured.
- **Whether the MCP gateway caches an exchanged upstream credential** beyond the broker's lease deadline. P2-30 checks the generated configuration (P2-09) for it.

## Open questions

- **Should `outcome_unknown` also offer "mark done"** beside `retry`, for effects a person confirms happened? A retry is safe today, because the lookup finds the earlier result. "Mark done" would need the person to supply the result (a pull request's number), which later stages read.
- **Backups.** Phase 2 doesn't support restoring a coordinator from a copy. Should it at least ship `factory backup` for disaster recovery, with the runbook's warning? It needs Phase 3's recovery to be safe.

## Appendix: deferred to Phase 3 — promotion, handoff and recovery

P2-00b designed these, and the lead deferred them in P2-00c. This keeps the design, what the re-check found wrong with it, and the types removed from the contracts, as Phase 3's starting point.

### The P2-00b design, in short

- **Authority states.** `coordinator`; `recovering` (promoted while the old coordinator was unreachable: commands but no effect dispatch until `factory coordinator resume`); `handing_off` (draining: no commands, timers, grants or new dispatch); `retired`; `replica`. Each epoch wrote under its own writer id, `<node>.e<epoch>`.
- **Planned handoff** (`factory coordinator promote` on the standby, the coordinator reachable):
  1. The standby, caught up with every referenced blob, called `POST /sync/v1/handoff`.
  2. The coordinator moved to `handing_off`, drained in-flight deliveries for up to 60 s, revoked every lease's access, committed `retire { successor, inFlight }`, and answered the final commit.
  3. The standby pulled until it held that commit, then promoted in one commit: epoch *e*+1, `adopted` = the final commit, its queues activated.
  4. It held in-flight attempts for one lease TTL, and replicas and workers followed the `retire` commit to the successor.
- **Recovery promotion** (`--recover --confirm old_coordinator_stopped[,forge_key_rotated,model_keys_rotated]`): the operator confirmed the old coordinator was stopped. The standby promoted on the last commit it held, in `recovering`, and dispatched nothing until `resume`. An old store's commits beyond `adopted` were orphans (`factory coordinator orphans`).
- **History.** Each epoch named the commit it adopted. A replica holding an unadopted tail got `orphaned`, quarantined it and rebuilt; a same-length divergence was a `fork`.
- **Equal epochs** conflicted (`epoch_conflict`); one standby at most; nodes followed only configured candidates.
- **Standby readiness.** The standby fetched every referenced blob as it ingested (`BlobReferences`), and reported `StandbyReadiness`. A handoff waited for it; a recovery needed `--allow-missing-blobs`.

### What the re-check found (P2-R0b, problems 1–4)

1. **A handoff strands both coordinators.** Retirement creates the last commit the standby needs, then closes the only route for reading it: a retired coordinator serves no log.
2. **The recovery fence covers fewer processes than the capabilities do.** The git sidecar keeps serving old grants after the coordinator stops, and an old standby isn't fenced.
3. **The per-writer chain doesn't establish the whole prefix.** Each writer's chain covers only its own commits, so two logs can agree on every writer's chain and still differ in how the writers interleave. The derived writer ids could also overflow the validator or collide.
4. **The migration can activate half of a legacy decision.** It wrote one commit per Phase 1 event and the pending queues last, so a standby promoted mid-copy held the events without their queue state.

### What Phase 3 must solve

- A handoff in which the retiring coordinator keeps serving its log until its successor holds the final commit.
- A fence over every process that holds a capability (the git sidecar, the data plane, the broker, the gateway), enforceable without the old coordinator's cooperation. Phase 2's self-lapsing grants (above) are the start of it.
- One chain over the whole log, not one per writer, so a common prefix is one comparison. Writer ids minted from a namespace node ids can't enter, within the validator's 63 characters (for example `e<epoch>-<12 hex of the key>`, with node ids of that form refused at join).
- Promotion only after the `start` commit and the whole baseline, which Phase 2's single-transaction migration already gives.
- Standby blob readiness, retention through the readiness checkpoint, and the hold on runs with missing blobs.
- Synchronous replication to an always-on standby, if a lossless recovery is wanted.

### The types removed from the contracts

```ts
// packages/workflow/src/contract.ts (P2-00b)
type CoordinatorAuthority = {
  epoch: number; coordinator: NodeId; writer: NodeId; key: string;
  adopted?: { writer: NodeId; seq: number; chain: Sha256 };
  how: "initial" | "handoff" | "recovery";
  fencedBy?: { operator: Principal; confirmed: FenceCheck[]; at: string };
};
type FenceCheck = "old_coordinator_stopped" | "forge_key_rotated" | "model_keys_rotated";
type AuthorityState =
  | { state: "coordinator"; authority: CoordinatorAuthority }
  | { state: "recovering"; authority: CoordinatorAuthority }
  | { state: "handing_off"; authority: CoordinatorAuthority; successor: NodeId }
  | { state: "retired"; authority: CoordinatorAuthority; successor: NodeId }
  | { state: "replica"; following?: CoordinatorAuthority };
// WorkerHello.epochSeen; WorkerRefusal "stale_epoch" and reason "superseded".

// packages/sync/src/contract.ts (P2-00b)
type NodeRole = "worker" | "replica" | "standby";
// SYNC_ROUTES.handoff = "/sync/v1/handoff"; SYNC_LIMITS.standbys = 1; handoffDrainMs = 60_000;
// SYNC_LIMITS.legacyCommitBytes = 64 MiB.
// SyncErrorCode: "epoch_conflict" | "stale_epoch" | "orphaned"; SyncError.epoch, .adopted.
type AuthorityChange =
  | { kind: "start"; authority: CoordinatorAuthority }
  | { kind: "retire"; epoch: number; successor: { node: NodeId; key: string }; inFlight: string[] }
  | { kind: "resume"; by: Principal };
type HandoffRequest = { epoch: number; successor: NodeId };
type HandoffResult = { final: CommitRef; epoch: number; inFlight: string[] };
type StandbyReadiness = { caughtUp: boolean; missingBlobs: number; missing?: Sha256[]; ready: boolean };
// SyncHello.epochSeen; SyncWelcome.successor; SourceLog.handoff(peer, request);
// ReplicaLog.follow refusing epoch_conflict and stale_epoch; ReplicaLog.quarantine(adopted);
// ReplicaStatus.readiness; ReplicatorOptions.candidates (a list).

// packages/contracts/src/api.ts (P2-00b)
// NodeView.authority: "active" | "recovering" | "handing_off" | "retired"; NodeView.ready;
// NodeSummary.roles including "standby"; AccessRefusal "not_coordinator" (503).
```
