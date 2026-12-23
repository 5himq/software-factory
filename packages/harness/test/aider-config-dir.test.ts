import { describe, expect, it } from "vitest";
import {
  aiderProtocol,
  createTurnTracker,
  DEFAULT_PERMISSION_POLICY,
  type SessionSpec,
  UNKNOWN_COST,
  ZERO_USAGE,
} from "../src/index.ts";

const spec = (over: Partial<SessionSpec> = {}): SessionSpec => ({
  runId: "r1",
  stageId: "s1",
  cwd: "/workspace/repo",
  env: { PATH: "/usr/bin" },
  permissions: DEFAULT_PERMISSION_POLICY,
  ...over,
});

const started = (s: SessionSpec) => {
  const tracker = createTurnTracker({
    turn: 1,
    firstSeq: 1,
    mapper: aiderProtocol().createMapper(s, {
      sessionId: "factory-old-1",
      usage: ZERO_USAGE,
      cost: UNKNOWN_COST,
    }),
    permissions: DEFAULT_PERMISSION_POLICY,
    resumeSessionId: "factory-old-1",
  });
  const events = [
    ...tracker.line("Aider v0.86.0").events,
    ...tracker.finish({ kind: "exited", exit: { code: 0, signal: null } }),
  ];
  return events.find((e) => e.type === "session.started");
};

describe("aider resume without a configDir", () => {
  it("reports the prior session id when chat history is configured", () => {
    const e = started(spec({ isolation: { configDir: "/run/aider" } }));
    expect(e).toMatchObject({ sessionId: "factory-old-1" });
  });

  it("reports the derived id when there is no history to restore", () => {
    const e = started(spec());
    expect(e).toMatchObject({ sessionId: "factory-r1-s1" });
  });
});
