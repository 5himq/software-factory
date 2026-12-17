import { expect, it } from "vitest";
import { globCovers } from "../src/bitbucket.ts";
import {
  createBitbucketClient,
  identityKey,
  statusKey,
  unresolvedCommitters,
} from "../src/index.ts";
import {
  base,
  bitbucketBinding,
  bitbucketPr,
  bitbucketUser,
  fakeForge,
  head,
  payload,
  reply,
  repoId,
  workspaceId,
} from "./fixture.ts";

it("reads Bitbucket diffstat, review states and build status with immutable repository binding", async () => {
  const user = { uuid: "{dddddddd-dddd-dddd-dddd-dddddddddddd}", nickname: "reviewer" };
  let current: string | undefined;
  let writes = 0;
  const fake = await fakeForge(async (req, res) => {
    const path = req.url?.split("?")[0]?.split("/").slice(5).join("/");
    if (path === "pullrequests/2")
      return reply(
        res,
        bitbucketPr({
          participants: [
            { user: bitbucketUser, approved: true },
            { user, state: "changes_requested" },
          ],
        }),
      );
    if (path === "pullrequests/2/commits")
      return reply(res, { values: [{ hash: head, author: { user } }] });
    if (path === "pullrequests/2/diffstat")
      return reply(res, {
        values: [
          {
            status: "renamed",
            old: { path: "old" },
            new: { path: "new" },
            lines_added: 1,
            lines_removed: 0,
          },
        ],
      });
    if (path === "pullrequests/2/comments")
      return reply(res, { values: [{ id: 1, user, content: { raw: "Looks good" } }] });
    if (path === `commit/${head}/statuses`)
      return reply(res, { values: [{ state: "INPROGRESS" }] });
    if (path === `commit/${head}/statuses/build/${statusKey("run", "verify")}`)
      return current
        ? reply(res, { key: statusKey("run", "verify"), state: current })
        : reply(res, {}, 404);
    if (path === `commit/${head}/statuses/build`) {
      const body = await payload(req);
      current = String(body.state);
      writes++;
      return reply(res, body, 201);
    }
    return reply(res, {}, 404);
  });
  try {
    const client = createBitbucketClient({ ...fake, binding: bitbucketBinding, workspaceId });
    const key = { repoId, number: 2 };
    expect(await client.readChange(key)).toMatchObject({
      head,
      checks: "pending",
      approvals: ["user:bitbucket/cccccccc-cccc-cccc-cccc-cccccccccccc"],
    });
    expect(await client.listFiles(key)).toMatchObject([
      { path: "new", previousPath: "old", status: "renamed" },
    ]);
    expect(unresolvedCommitters(await client.listCommits(key))).toMatchObject([
      { commit: head, excluding: true },
    ]);
    expect((await client.reviews(key)).map((r) => r.kind)).toEqual([
      "approved",
      "changes_requested",
      "comment",
    ]);
    const status = {
      sha: head,
      runId: "run",
      stageId: "verify",
      name: "Verify",
      state: "pending" as const,
      url: "https://factory.example/run",
    };
    expect(await client.publishStatus(status)).toBe(
      await client.publishStatus({ ...status, state: "passed" }),
    );
    expect(writes).toBe(2);
    for (const terminal of ["SUCCESSFUL", "FAILED", "STOPPED"]) {
      current = terminal;
      expect(await client.publishStatus(status)).toBe(statusKey("run", "verify"));
      expect(current).toBe(terminal);
    }
    expect(writes).toBe(2);
    await expect(client.readChange({ ...key, repoId: "wrong" })).rejects.toThrow("repository");
  } finally {
    await fake.close();
  }
});

it("refuses a pagination URL outside the exact Bitbucket collection", async () => {
  let requests = 0;
  const fake = await fakeForge((_req, res) => {
    requests++;
    return reply(res, {
      values: [],
      next: "https://api.bitbucket.org/2.0/repositories/other/repo/pullrequests",
    });
  });
  try {
    const client = createBitbucketClient({ ...fake, binding: bitbucketBinding, workspaceId });
    await expect(client.findByHead("factory/run/build")).rejects.toThrow("escaped");
    expect(requests).toBe(1);
  } finally {
    await fake.close();
  }
});

it("canonicalizes Bitbucket identities from braced UUIDs", () => {
  expect(
    identityKey({ kind: "bitbucket", accountUuid: bitbucketUser.uuid.toUpperCase(), login: "bot" }),
  ).toBe("user:bitbucket/cccccccc-cccc-cccc-cccc-cccccccccccc");
});

it("resolves abbreviated pull request SHAs and refuses an unrelated or missing commit", async () => {
  const pr = bitbucketPr();
  let resolved = head;
  const client = createBitbucketClient({
    binding: bitbucketBinding,
    workspaceId,
    credential: () => "test-token-forge",
    fetch: async (url) => {
      if (url.pathname.endsWith("/pullrequests/2"))
        return Response.json(
          bitbucketPr({
            state: "MERGED",
            source: { ...pr.source, commit: { hash: head.slice(0, 12) } },
            destination: { ...pr.destination, commit: { hash: base.slice(0, 12) } },
            merge_commit: { hash: head.slice(0, 12) },
          }),
        );
      if (url.pathname.endsWith(`/commit/${head.slice(0, 12)}`)) {
        return resolved ? Response.json({ hash: resolved }) : new Response(null, { status: 404 });
      }
      if (url.pathname.endsWith(`/commit/${base.slice(0, 12)}`))
        return Response.json({ hash: base });
      throw Error("Unexpected path");
    },
  });
  const key = { repoId, number: 2 };
  expect(await client.readChangeState(key)).toMatchObject({ head, base, landed: head });
  resolved = base;
  await expect(client.readChangeState(key)).rejects.toThrow(/prefix/);
  resolved = "";
  await expect(client.readChangeState(key)).rejects.toThrow(/404/);
});

it("covers a branch with a restriction glob only when Bitbucket certainly applies it", () => {
  expect(globCovers("factory/run/build", "factory/run/build")).toBe(true);
  expect(globCovers("factory/**", "factory/run/build")).toBe(true);
  expect(globCovers("factory/*/build", "factory/run/build")).toBe(true);
  expect(globCovers("**", "factory/run/build")).toBe(true);
  // `*` stays within one path segment, so a narrower reading of the rule never counts as a fence.
  expect(globCovers("factory/*", "factory/run/build")).toBe(false);
  expect(globCovers("*", "factory/run/build")).toBe(false);
  expect(globCovers("factory/run", "factory/run/build")).toBe(false);
  expect(globCovers("", "factory/run/build")).toBe(false);
  // Regex metacharacters in a pattern are literal.
  expect(globCovers("factory.run/**", "factoryXrun/build")).toBe(false);
  expect(globCovers("fix(1)/*", "fix(1)/a")).toBe(true);
  // The loose reading lets `*` cross segments, so a grant is never dropped for an unclear rule.
  expect(globCovers("*", "factory/run/build", true)).toBe(true);
  expect(globCovers("factory/*", "factory/run/build", true)).toBe(true);
  expect(globCovers("release/*", "factory/run/build", true)).toBe(false);
  expect(globCovers("factory/***", "factory/run/build")).toBe(true);
  expect(globCovers("factory/*/", "factory/run/")).toBe(true);
  expect(globCovers("factory/*/", "factory/run")).toBe(false);
  // Many wildcards stay linear in the pattern and branch, with no regex backtracking.
  const slow = `factory/${"a".repeat(2000)}/${"a".repeat(2000)}`;
  const started = performance.now();
  expect(globCovers(`factory/${"*a".repeat(40)}*z`, slow, true)).toBe(false);
  expect(globCovers(`factory/${"**a".repeat(40)}**z`, slow)).toBe(false);
  expect(globCovers(`factory/${"*a".repeat(40)}*`, slow, true)).toBe(true);
  expect(performance.now() - started).toBeLessThan(1000);
});
