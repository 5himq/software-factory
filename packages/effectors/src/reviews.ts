import {
  applied,
  array,
  asEffect,
  type Context,
  fail,
  link,
  number,
  object,
  positiveInt,
  string,
  transportError,
} from "./github.ts";
import { escapeMarkers, hasMarker, resolvePullNumber } from "./pulls.ts";

export const commitSha = (value: unknown): string | undefined =>
  typeof value === "string" && /^[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : undefined;

/** One inline comment as GitHub takes it, or what is wrong with it. An agent's `null` is absent. */
function inlineComment(value: unknown): Record<string, unknown> | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "must be an object";
  const { path, line, side, start_line, body } = value as Record<string, unknown>;
  if (typeof path !== "string" || !path.trim()) return "needs a path";
  if (typeof body !== "string" || !body.trim()) return "needs a body";
  if (!positiveInt(line)) return "needs a positive integer line";
  const on = side ?? "RIGHT";
  if (on !== "LEFT" && on !== "RIGHT") return "has a side other than LEFT or RIGHT";
  const start = start_line ?? line;
  if (!positiveInt(start) || start > line)
    return "has a start_line that is not a positive integer up to its line";
  return {
    path,
    line,
    side: on,
    ...(start < line ? { start_line: start, start_side: on } : {}),
    body: escapeMarkers(body),
  };
}

export async function submitReview(context: Context) {
  const {
    request: { params },
    options: { client, botLogin },
    path,
    signal,
    marker,
  } = context;
  const { event } = params;
  if (event !== "COMMENT" && event !== "APPROVE" && event !== "REQUEST_CHANGES")
    return fail("invalid_params", "The review event must be COMMENT, APPROVE or REQUEST_CHANGES");
  const text = params.body ?? "";
  if (typeof text !== "string") return fail("invalid_params", "The review body must be text");
  if (event !== "APPROVE" && !text.trim())
    return fail("invalid_params", `A ${event} review requires a body`);
  const commit = commitSha(params.commit_id);
  if (params.commit_id != null && !commit)
    return fail("invalid_params", "The review commit_id must be a full commit SHA");
  if (event === "APPROVE" && !commit)
    return fail("invalid_params", "An APPROVE review requires the commit_id that was reviewed");
  const given = params.comments ?? [];
  if (!Array.isArray(given)) return fail("invalid_params", "The review comments must be a list");
  const comments: Record<string, unknown>[] = [];
  for (const [index, value] of given.entries()) {
    const comment = inlineComment(value);
    if (typeof comment === "string")
      return fail("invalid_params", `Review comment ${index + 1} ${comment}`);
    comments.push(comment);
  }

  const target = await resolvePullNumber(context);
  if (typeof target !== "number") return target;
  const endpoint = `${path}/pulls/${target}/reviews`;
  const decode = (value: unknown) => {
    const review = object(value);
    return {
      id: number(review.id),
      number: target,
      url: link(review.html_url),
      state: string(review.state),
    };
  };
  const prior = await client.pages(
    `${endpoint}?per_page=100`,
    (value) => array(value).map(object),
    { signal },
  );
  if (!prior.ok) return transportError(prior.error);
  const existing = prior.value.find((review) => hasMarker(review, context, "start"));
  if (existing) return applied(decode(existing));

  if (event !== "COMMENT") {
    const pull = await client.request(
      `${path}/pulls/${target}`,
      (value) => {
        const pull = object(value);
        return {
          author: pull.user == null ? undefined : string(object(pull.user).login),
          head: string(object(pull.head).sha).toLowerCase(),
        };
      },
      { signal },
    );
    if (!pull.ok) return transportError(pull.error);
    if (pull.value.author?.toLowerCase() === botLogin.toLowerCase())
      return fail(
        "own_pull_request",
        `GitHub doesn't let ${botLogin} submit ${event} on a pull request it opened. Use COMMENT.`,
      );
    // An approval pinned to an older commit may still count towards the branch's required reviews.
    if (event === "APPROVE" && pull.value.head !== commit)
      return fail("head_moved", "The pull request head is no longer the reviewed commit_id.");
  }

  const created = await client.request(endpoint, decode, {
    method: "POST",
    body: {
      event,
      body: text.trim() ? `${marker}\n\n${escapeMarkers(text)}` : marker,
      ...(commit ? { commit_id: commit } : {}),
      ...(comments.length ? { comments } : {}),
    },
    signal,
  });
  if (!created.ok && created.error.status === 422)
    return fail(
      "review_refused",
      `GitHub refused the review: ${created.error.message}. Check that every comment's path and line are in the pull request's diff.`,
    );
  return asEffect(created);
}
