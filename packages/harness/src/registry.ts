import { createAcpDriver } from "./acp.ts";
import { createExecDriver, type ExecDriverOptions } from "./exec-driver.ts";
import { createGeminiDriver } from "./gemini.ts";
import {
  claudeCodeProtocol,
  codexProtocol,
  cursorProtocol,
  type ExecProtocol,
  opencodeProtocol,
  piProtocol,
} from "./protocols.ts";

function execFactory(protocol: ExecProtocol) {
  return (options: Omit<ExecDriverOptions, "protocol">) =>
    createExecDriver({ ...options, protocol });
}

/** Constructors keyed by the harness name used in runner profiles. ACP needs a configured executable. */
export const harnessDriverFactories = {
  "claude-code": execFactory(claudeCodeProtocol()),
  codex: execFactory(codexProtocol()),
  cursor: execFactory(cursorProtocol()),
  opencode: execFactory(opencodeProtocol()),
  pi: execFactory(piProtocol()),
  gemini: createGeminiDriver,
  acp: createAcpDriver,
};
