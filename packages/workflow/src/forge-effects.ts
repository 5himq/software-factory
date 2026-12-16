/**
 * Recognises a forge effect by what it does, whichever forge it goes to (#94).
 *
 * GitHub's effect names are unchanged. `@agentrail/forges` names its effectors
 * `<forge>.<operation>`, where GitLab says "merge request" and the others say
 * "pull request": `gitlab.open_merge_request`, `bitbucket.merge_pull_request`.
 * Only known forges match, so an unrelated `slack.merge_pull_request` does not.
 */
const FORGES = ["github", "gitlab", "bitbucket", "forgejo"];

export type ForgeOperation = "open_change" | "merge_change";

const VERBS: Record<ForgeOperation, string> = { open_change: "open", merge_change: "merge" };

export function isForgeEffect(effect: string | undefined, operation: ForgeOperation): boolean {
  if (effect === undefined) return false;
  const dot = effect.indexOf(".");
  const forge = effect.slice(0, dot);
  if (dot < 0 || !FORGES.includes(forge)) return false;
  const change = forge === "gitlab" ? "merge_request" : "pull_request";
  return effect.slice(dot + 1) === `${VERBS[operation]}_${change}`;
}
