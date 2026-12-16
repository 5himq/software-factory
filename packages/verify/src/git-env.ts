/**
 * The environment every factory `git` call runs under: git's ambient configuration, prompts,
 * user-supplied transports and replacement objects are off. The verify pipeline and the CLI use
 * this one definition, so their hardening cannot drift apart.
 */
export function isolatedGitEnv(home?: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    ...(home === undefined ? {} : { HOME: home }),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    // Only transports git allows by default: no `ext::` or other user-allowed protocols.
    GIT_PROTOCOL_FROM_USER: "0",
    // A local clone's `refs/replace/*` could make the base SHA name other bytes on a laptop than
    // in a fresh Action checkout (R1 finding GIT-01). Read the objects themselves.
    GIT_NO_REPLACE_OBJECTS: "1",
    // Reads take no optional locks, so they never race another git process in the same repo.
    GIT_OPTIONAL_LOCKS: "0",
  };
}
