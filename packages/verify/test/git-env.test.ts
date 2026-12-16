import { describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../src/index.ts";

const HARDENING = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_PROTOCOL_FROM_USER: "0",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_OPTIONAL_LOCKS: "0",
};

describe("isolatedGitEnv", () => {
  it("turns off ambient config, prompts, user transports and replacement objects", () => {
    expect(isolatedGitEnv("/tmp/factory-home")).toEqual({
      PATH: process.env.PATH,
      HOME: "/tmp/factory-home",
      ...HARDENING,
    });
  });

  it("sets no HOME when none is given", () => {
    const env = isolatedGitEnv();
    expect("HOME" in env).toBe(false);
    expect(env).toEqual({ PATH: process.env.PATH, ...HARDENING });
  });
});
