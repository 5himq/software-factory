/**
 * Reviews, labels and workflow run approvals against a small model of GitHub's rules rather than a
 * list of expected calls: GitHub takes the same review twice, refuses an approval of one's own
 * pull request, removes every label at `labels/`, and approves only a run that waits for it.
 */
import { createGitHubClient } from "@agentrail/github";
import type { EffectRequest } from "@agentrail/workflow";
import { describe, expect, it } from "vitest";
import { createEffectors } from "../src/index.ts";

const slug = "example/widget";
const botLogin = "factory[bot]";
const headSha = "a".repeat(40);
const oldSha = "b".repeat(40);
const hash = `sha256:${"d".repeat(64)}`;
const web = `https://github.example/${slug}`;
const workItem: EffectRequest["workItem"] = {
  id: "wi_triage",
  title: "Triage the widget",
  source: { type: "github.issue_opened", externalId: "example/widget#5", url: `${web}/issues/5` },
  requester: { kind: "user", id: "requester" },
  domain: "software",
  repo: slug,
  createdAt: "2026-12-23T12:00:00Z",
};

type Review = { id: number; login: string; body: string; state: string; sent?: unknown };
type Run = { head_sha: string; status: string; conclusion: string | null; fork: boolean };
type Reply = [value: unknown, status?: number, headers?: Record<string, string>];
const STATES: Record<string, string> = {
  APPROVE: "APPROVED",
  REQUEST_CHANGES: "CHANGES_REQUESTED",
  COMMENT: "COMMENTED",
};

function forge(permissions: { actions?: "write" } = { actions: "write" }) {
  const pull = { author: "contributor", head: headSha };
  const reviews: Review[] = [];
  const labels = new Map<number, string[]>([
    [5, []],
    [8, []],
  ]);
  const run: Run = {
    head_sha: headSha,
    status: "completed",
    conclusion: "action_required",
    fork: true,
  };
  const writes: string[] = [];
  /** Answers one matching request instead of GitHub. `after` lets GitHub act first. */
  let intercept: { on: string; reply?: Reply; before?: () => void } | undefined;

  function page(target: URL, items: unknown[]): Reply {
    const size = 2;
    const at = Number(target.searchParams.get("page") ?? 1);
    const next = new URL(target);
    next.searchParams.set("page", String(at + 1));
    return [
      items.slice((at - 1) * size, at * size),
      200,
      at * size < items.length ? { link: `<${next}>; rel="next"` } : {},
    ];
  }
  const names = (list: string[]) => list.map((name) => ({ name }));
  const review = (r: Review) => ({
    id: r.id,
    user: { login: r.login },
    body: r.body,
    state: r.state,
    html_url: `${web}/pull/8#pullrequestreview-${r.id}`,
  });

  function answer(method: string, target: URL, body: Record<string, unknown>): Reply {
    const path = target.pathname.replace(`/repos/${slug}/`, "");
    if (path === "pulls/8")
      return [{ number: 8, user: { login: pull.author }, head: { sha: pull.head } }];
    if (path === "pulls/8/reviews") {
      if (method === "GET") return page(target, reviews.map(review));
      const event = String(body.event);
      if (event !== "COMMENT" && pull.author === botLogin)
        return [{ message: "Unprocessable Entity" }, 422];
      const comments = (body.comments ?? []) as { line: number }[];
      if (comments.some((c) => c.line > 100)) return [{ message: "Unprocessable Entity" }, 422];
      const created = {
        id: 100 + reviews.length,
        login: botLogin,
        body: String(body.body),
        state: STATES[event] ?? "PENDING",
        sent: body,
      };
      reviews.push(created);
      return [review(created)];
    }
    const labelled = /^issues\/(\d+)\/labels(?:\/(.*))?$/.exec(path);
    if (labelled) {
      const number = Number(labelled[1]);
      const list = labels.get(number);
      if (!list) return [{ message: "Not Found" }, 404];
      if (method === "GET") return page(target, names(list));
      if (method === "POST") {
        for (const name of body.labels as string[])
          if (!list.some((l) => l.toLowerCase() === name.toLowerCase())) list.push(name);
        return [names(list)];
      }
      // `labels` and `labels/` are "remove all labels".
      if (!labelled[2]) {
        list.length = 0;
        return [null, 204];
      }
      const name = decodeURIComponent(labelled[2]).toLowerCase();
      const index = list.findIndex((l) => l.toLowerCase() === name);
      if (index < 0) return [{ message: "Label does not exist" }, 404];
      list.splice(index, 1);
      return [names(list)];
    }
    if (path === "actions/runs/77") return [{ id: 77, html_url: `${web}/actions/runs/77`, ...run }];
    if (path === "actions/runs/77/approve") {
      if (permissions.actions !== "write")
        return [{ message: "Resource not accessible by integration" }, 403];
      if (!run.fork) return [{ message: "This run is not from a fork pull request" }, 403];
      if (run.conclusion !== "action_required")
        return [{ message: "This workflow run is not waiting for approval" }, 403];
      run.status = "queued";
      run.conclusion = null;
      return [{}, 201];
    }
    return [{ message: "Not Found" }, 404];
  }

  const client = createGitHubClient({
    baseUrl: "https://forge.example",
    tokenProvider: { getToken: async () => ({ ok: true, value: "test-token-triage" }) },
    maxRetries: 0,
    fetch: async (target, init) => {
      const method = init.method ?? "GET";
      const hit = intercept?.on === method ? intercept : undefined;
      if (hit) {
        intercept = undefined;
        hit.before?.();
      }
      const lost = hit && !hit.reply && !hit.before;
      const body = init.body ? JSON.parse(String(init.body)) : {};
      const [value, status = 200, headers = {}] = hit?.reply ?? answer(method, target, body);
      if (method !== "GET" && status < 300)
        writes.push(`${method} ${target.pathname.replace(`/repos/${slug}/`, "")}`);
      if (lost) throw new TypeError("connection reset after the write");
      return status === 204
        ? new Response(null, { status })
        : Response.json(value, { status, headers });
    },
  });
  const registry = createEffectors({
    client,
    owner: "example",
    botLogin,
    runBaseUrl: "https://factory.example",
  });
  return {
    pull,
    reviews,
    labels,
    run,
    writes,
    /** GitHub performs the next request of this method, but its reply is lost. */
    loseReply: (on: string) => {
      intercept = { on };
    },
    /** The next request of this method gets this reply, and GitHub does nothing. */
    reply: (on: string, ...reply: Reply) => {
      intercept = { on, reply };
    },
    /** Something else happens on GitHub just before the next request of this method. */
    before: (on: string, act: () => void) => {
      intercept = { on, before: act };
    },
    apply(
      name: string,
      params: Record<string, unknown>,
      fields: Partial<EffectRequest> = {},
      signal = new AbortController().signal,
    ) {
      const effector = registry.find((e) => e.name === name);
      if (!effector) throw new Error(`missing effector ${name}`);
      return effector.apply(
        {
          runId: "r_triage",
          stage: { id: "apply", attempt: 1 },
          effect: name,
          idempotencyKey: `r_triage:apply:1:${name}`,
          workItem,
          params,
          ...fields,
        },
        signal,
      );
    },
  };
}

const refusal = (code: string, retryable = false) => ({ ok: false, retryable, error: { code } });

describe("github.submit_review", () => {
  const effect = "github.submit_review";
  const marker = `<!-- factory:effect r_triage:apply:1:${effect} -->`;
  const comment = { number: 8, event: "COMMENT", body: "Two remarks." };
  const approve = { number: 8, event: "APPROVE", commit_id: headSha };

  it("submits the review with its inline comments", async () => {
    const github = forge();
    const result = await github.apply(effect, {
      ...comment,
      commit_id: headSha.toUpperCase(),
      comments: [
        { path: "src/a.ts", line: 9, side: "RIGHT", start_line: 7, body: "Simplify." },
        {
          path: "src/b.ts",
          line: 3,
          side: null,
          start_line: null,
          body: "Rename.",
          severity: "low",
        },
        { path: "src/c.ts", line: 4, side: "LEFT", start_line: 4, body: "Keep this." },
      ],
    });
    const url = `${web}/pull/8#pullrequestreview-100`;
    expect(result).toEqual({
      ok: true,
      result: { id: 100, number: 8, url, state: "COMMENTED" },
      externalUrl: url,
    });
    expect(github.reviews[0]?.sent).toEqual({
      event: "COMMENT",
      commit_id: headSha,
      body: `${marker}\n\nTwo remarks.`,
      comments: [
        {
          path: "src/a.ts",
          line: 9,
          side: "RIGHT",
          start_line: 7,
          start_side: "RIGHT",
          body: "Simplify.",
        },
        { path: "src/b.ts", line: 3, side: "RIGHT", body: "Rename." },
        { path: "src/c.ts", line: 4, side: "LEFT", body: "Keep this." },
      ],
    });
  });

  it("submits once across a lost reply and duplicate deliveries, on any page", async () => {
    const github = forge();
    for (let id = 1; id <= 4; id++)
      github.reviews.push({ id, login: "someone", body: "Hi.", state: "COMMENTED" });
    github.loseReply("POST");
    expect(await github.apply(effect, comment)).toMatchObject({ ok: false, retryable: true });
    expect(github.reviews).toHaveLength(5);
    const again = await Promise.all([github.apply(effect, comment), github.apply(effect, comment)]);
    for (const result of again) expect(result).toMatchObject({ ok: true, result: { id: 104 } });
    expect(github.reviews).toHaveLength(5);
  });

  it("recovers its approval after the head moved and the review was dismissed", async () => {
    const github = forge();
    github.loseReply("POST");
    expect(await github.apply(effect, approve)).toMatchObject({ ok: false, retryable: true });
    expect(github.reviews[0]?.body).toBe(marker);
    github.pull.head = oldSha;
    if (github.reviews[0]) github.reviews[0].state = "DISMISSED";
    expect(await github.apply(effect, approve)).toMatchObject({
      ok: true,
      result: { id: 100, state: "DISMISSED" },
    });
    expect(github.reviews).toHaveLength(1);
  });

  it("trusts only the bot's own marker, at the start of the review", async () => {
    const github = forge();
    github.reviews.push(
      { id: 1, login: "someone", body: `${marker}\n\nMine.`, state: "APPROVED" },
      { id: 2, login: botLogin, body: `Quoted:\n\n${marker}`, state: "COMMENTED" },
    );
    expect(await github.apply(effect, comment)).toMatchObject({ ok: true, result: { id: 102 } });
  });

  it("escapes markers in the text an agent wrote", async () => {
    const github = forge();
    const forged = "<!-- factory:effect other -->";
    await github.apply(effect, {
      ...comment,
      body: forged,
      comments: [{ path: "a.ts", line: 1, body: forged }],
    });
    const escaped = "&lt;!-- factory:effect other -->";
    expect(github.reviews[0]?.sent).toMatchObject({
      body: `${marker}\n\n${escaped}`,
      comments: [{ body: escaped }],
    });
  });

  it("approves only the pull request's current head", async () => {
    const github = forge();
    expect(await github.apply(effect, { ...approve, commit_id: oldSha })).toMatchObject(
      refusal("head_moved"),
    );
    expect(github.reviews).toEqual([]);
    expect(await github.apply(effect, approve)).toMatchObject({
      ok: true,
      result: { state: "APPROVED" },
    });
  });

  it("says why it can't approve or request changes on a pull request the bot opened", async () => {
    const github = forge();
    github.pull.author = botLogin;
    for (const event of ["APPROVE", "REQUEST_CHANGES"])
      expect(await github.apply(effect, { ...approve, event, body: "No." })).toMatchObject(
        refusal("own_pull_request"),
      );
    expect(github.reviews).toEqual([]);
    expect(await github.apply(effect, comment)).toMatchObject({ ok: true });
  });

  it("refuses malformed parameters before calling GitHub", async () => {
    const line = { path: "a.ts", line: 1, body: "x" };
    const cases: Record<string, unknown>[] = [
      { event: undefined },
      { event: "approve" },
      { event: "PENDING" },
      { body: undefined },
      { body: " " },
      { body: 7 },
      { event: "REQUEST_CHANGES", body: "" },
      { event: "APPROVE" },
      { event: "APPROVE", commit_id: "abc123" },
      { commit_id: "main" },
      { commit_id: 7 },
      { number: "8" },
      { number: 0 },
      { comments: "none" },
      { comments: [null] },
      { comments: [{ ...line, path: "" }] },
      { comments: [{ ...line, body: "" }] },
      { comments: [{ ...line, line: "1" }] },
      { comments: [{ ...line, line: 1.5 }] },
      { comments: [{ ...line, side: "right" }] },
      { comments: [{ ...line, start_line: 2 }] },
      { comments: [{ ...line, start_line: 0 }] },
    ];
    for (const params of cases) {
      const github = forge();
      // Any call would fail as a server error, not as invalid parameters.
      github.reply("GET", { message: "unexpected" }, 500);
      expect(
        await github.apply(effect, { ...comment, ...params }),
        JSON.stringify(params),
      ).toMatchObject(refusal("invalid_params"));
    }
    const github = forge();
    expect(
      await github.apply(effect, { ...comment, comments: [line, { ...line, line: 0 }] }),
    ).toMatchObject({ error: { message: "Review comment 2 needs a positive integer line" } });
  });

  it("reports a line outside the diff for good, and an outage as retryable", async () => {
    const github = forge();
    const outside = { ...comment, comments: [{ path: "a.ts", line: 900, body: "x" }] };
    expect(await github.apply(effect, outside)).toMatchObject(refusal("review_refused"));
    github.reply("GET", {}, 502);
    expect(await github.apply(effect, comment)).toMatchObject(refusal("github_unavailable", true));
    github.reply("POST", { message: "You have exceeded a secondary rate limit" }, 403);
    expect(await github.apply(effect, comment)).toMatchObject(refusal("rate_limited", true));
    expect(await github.apply(effect, comment, {}, AbortSignal.abort())).toMatchObject(
      refusal("effect_aborted", true),
    );
    expect(github.reviews).toEqual([]);
  });
});

describe("github.add_labels and github.remove_labels", () => {
  const add = "github.add_labels";
  const remove = "github.remove_labels";

  it("labels the issue it triages, or a numbered pull request", async () => {
    const github = forge();
    expect(await github.apply(add, { labels: ["bug", " Bug ", "needs info"] })).toEqual({
      ok: true,
      result: { number: 5, labels: ["bug", "needs info"] },
    });
    expect(await github.apply(add, { number: 8, labels: ["bug"] })).toEqual({
      ok: true,
      result: { number: 8, labels: ["bug"] },
    });
  });

  it("ends in the same state after lost replies and duplicate deliveries", async () => {
    const github = forge();
    github.labels.set(5, ["triage", "bug"]);
    for (const [name, method, labels, expected] of [
      [add, "POST", ["docs"], ["triage", "bug", "docs"]],
      [remove, "DELETE", ["triage", "docs"], ["bug"]],
    ] as const) {
      github.loseReply(method);
      expect(await github.apply(name, { labels })).toMatchObject({ ok: false, retryable: true });
      for (let delivery = 0; delivery < 2; delivery++)
        expect(await github.apply(name, { labels })).toEqual({
          ok: true,
          result: { number: 5, labels: expected },
        });
      expect(github.labels.get(5)).toEqual(expected);
    }
  });

  it("removes names that need encoding, in any case and on any page, and nothing else", async () => {
    const github = forge();
    const odd = ["area/ui & api", "50%", "what?#1", "été 🎉", "%2e"];
    github.labels.set(5, ["keep", "area", ...odd]);
    expect(
      await github.apply(remove, { labels: ["AREA/ui & API", ...odd.slice(1), "absent"] }),
    ).toEqual({ ok: true, result: { number: 5, labels: ["keep", "area"] } });
  });

  it("never turns a dot label into removing every label", async () => {
    const github = forge();
    github.labels.set(5, [".", "..", "keep"]);
    for (const label of [".", "..", " . "])
      expect(await github.apply(remove, { labels: [label] })).toMatchObject(
        refusal("invalid_params"),
      );
    expect(github.labels.get(5)).toEqual([".", "..", "keep"]);
  });

  it("accepts a label someone else removed meanwhile, but not one GitHub kept", async () => {
    const github = forge();
    github.labels.set(5, ["bug", "docs"]);
    github.before("DELETE", () => github.labels.set(5, ["docs"]));
    expect(await github.apply(remove, { labels: ["bug"] })).toEqual({
      ok: true,
      result: { number: 5, labels: ["docs"] },
    });
    github.reply("DELETE", { message: "Not Found" }, 404);
    expect(await github.apply(remove, { labels: ["docs"] })).toMatchObject(
      refusal("github_request"),
    );
  });

  it("does nothing for an empty list, and refuses a missing issue or malformed labels", async () => {
    const github = forge();
    github.labels.set(5, ["bug"]);
    for (const name of [add, remove]) {
      expect(await github.apply(name, { labels: [] })).toEqual({
        ok: true,
        result: { number: 5, labels: ["bug"] },
      });
      expect(await github.apply(name, { number: 404, labels: ["bug"] })).toMatchObject(
        refusal("github_request"),
      );
      for (const params of [
        {},
        { labels: "bug" },
        { labels: [""] },
        { labels: ["bug", 7] },
        { labels: [{ name: "bug" }] },
        { labels: ["bug"], number: "5" },
      ])
        expect(await github.apply(name, params), JSON.stringify(params)).toMatchObject(
          refusal("invalid_params"),
        );
    }
    expect(github.writes).toEqual([]);
  });
});

describe("github.approve_workflow_run", () => {
  const effect = "github.approve_workflow_run";
  const params = { run_id: 77, head_sha: headSha };
  // The approval binds the artifact an agent wrote, not a git change: the pull request's head is
  // in someone's fork, and the repository comes from the work item.
  const approved = {
    artifactHash: hash,
    approval: { approvalId: "ap_ci", bindsTo: [{ name: "triage", hash }] },
  } as Partial<EffectRequest>;

  it("approves a waiting run once across a lost reply and duplicate deliveries", async () => {
    const github = forge();
    github.loseReply("POST");
    expect(await github.apply(effect, params, approved)).toMatchObject({
      ok: false,
      retryable: true,
    });
    const url = `${web}/actions/runs/77`;
    for (let delivery = 0; delivery < 2; delivery++)
      expect(await github.apply(effect, params, approved)).toEqual({
        ok: true,
        result: {
          runId: 77,
          url,
          headSha,
          status: "not_waiting",
          runStatus: "queued",
          conclusion: null,
        },
        externalUrl: url,
      });
    expect(github.writes).toEqual(["POST actions/runs/77/approve"]);
  });

  it("reports the approval it made", async () => {
    expect(await forge().apply(effect, params, approved)).toMatchObject({
      ok: true,
      result: { runId: 77, headSha, status: "approved" },
    });
  });

  it("accepts a run a person approved just before it", async () => {
    const github = forge();
    github.before("POST", () => {
      github.run.status = "in_progress";
      github.run.conclusion = null;
    });
    expect(await github.apply(effect, params, approved)).toMatchObject({
      ok: true,
      result: { status: "not_waiting", runStatus: "in_progress" },
    });
    expect(github.writes).toEqual([]);
  });

  it("refuses without an approval bound to what it applies", async () => {
    const github = forge();
    expect(await github.apply(effect, params)).toMatchObject(refusal("approval_required"));
    for (const artifactHash of [undefined, `sha256:${"e".repeat(64)}`])
      expect(
        await github.apply(effect, params, { ...approved, artifactHash } as Partial<EffectRequest>),
      ).toMatchObject(refusal("stale_approval"));
    expect(github.writes).toEqual([]);
  });

  it("refuses a run of another commit, waiting or not", async () => {
    const github = forge();
    for (const conclusion of ["action_required", "success"]) {
      github.run.conclusion = conclusion;
      expect(await github.apply(effect, { ...params, head_sha: oldSha }, approved)).toMatchObject(
        refusal("head_moved"),
      );
    }
    expect(github.writes).toEqual([]);
  });

  it("refuses malformed parameters", async () => {
    const github = forge();
    for (const bad of [
      { run_id: "77" },
      { run_id: -1 },
      { run_id: undefined },
      { head_sha: undefined },
      { head_sha: "a".repeat(7) },
    ])
      expect(
        await github.apply(effect, { ...params, ...bad }, approved),
        JSON.stringify(bad),
      ).toMatchObject(refusal("invalid_params"));
    expect(github.writes).toEqual([]);
  });

  it("says which permission an App without actions: write is missing", async () => {
    const result = await forge({}).apply(effect, params, approved);
    expect(result).toMatchObject(refusal("actions_permission_required"));
    if (!result.ok) expect(result.error.message).toContain("actions: write");
  });

  it("reports a run GitHub won't approve, a missing run and an outage", async () => {
    const github = forge();
    github.run.fork = false;
    expect(await github.apply(effect, params, approved)).toMatchObject(refusal("github_request"));
    expect(await github.apply(effect, { ...params, run_id: 78 }, approved)).toMatchObject(
      refusal("github_request"),
    );
    github.reply("POST", {}, 503);
    expect(await github.apply(effect, params, approved)).toMatchObject(
      refusal("github_unavailable", true),
    );
  });
});
