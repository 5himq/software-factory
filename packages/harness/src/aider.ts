import type { HarnessCapabilities } from "./capabilities.ts";
import { MODEL_PROXY_PLACEHOLDER_KEY, type SessionSpec } from "./driver.ts";
import { createAiderMapper } from "./mappers/aider.ts";
import { ruleMatches } from "./permission.ts";
import { type ExecProtocol, isOpenAiProxy } from "./protocols.ts";

export const AIDER_EXEC_CAPABILITIES: HarnessCapabilities = {
  harness: "aider",
  driver: "aider-exec",
  transport: "exec-jsonl",
  verified: "recorded",
  turns: {
    supportsInterrupt: true,
    interruptMechanism: "signal",
    supportsSteering: false,
    supportsQueuedTurns: false,
    processPerTurn: true,
    terminalStatusQuality: "weak",
  },
  sessions: {
    supportsResume: true,
    exposesNativeSessionId: false,
    resumeAcrossSandboxes: "native-state-files",
    supportsFork: false,
  },
  streaming: { assistantText: "delta", reasoning: "none", toolOutput: "none" },
  tools: {
    emitsToolStarted: true,
    emitsToolCompleted: true,
    exposesToolCallIds: false,
    supportsMcp: false,
    fileChanges: "derived",
    commandExitCodes: "none",
  },
  approvals: {
    enforcement: "whole-tool",
    liveCallback: false,
    reportsDenials: false,
    toolAllowlist: true,
  },
  usage: { tokens: "per-turn", costUsd: "reported", cacheTokens: true, reasoningTokens: false },
  planning: { emitsPlan: false, questions: "none" },
};

function sessionIdOf(spec: SessionSpec): string {
  return `factory-${spec.runId}-${spec.stageId}`.replace(/[^A-Za-z0-9_-]/g, "-");
}

/** Aider's only tool is editing files; without Edit and Write it may only answer. */
function canEdit(spec: SessionSpec): boolean {
  const { mode, allowTools, denyTools } = spec.permissions;
  const tools = ["Edit", "Write"];
  const denied = (tool: string) =>
    denyTools.some((rule) => ruleMatches(rule.replace(/\(.*$/s, ""), { tool, input: null }));
  const allowed = (tool: string) =>
    allowTools.some((rule) => ruleMatches(rule, { tool, input: null }));
  return !tools.some(denied) && (mode !== "allowlist" || tools.every(allowed));
}

export function aiderProtocol(): ExecProtocol {
  return {
    harness: "aider",
    driverId: "aider-exec",
    binary: "aider",
    capabilities: AIDER_EXEC_CAPABILITIES,
    invocation({ spec, prompt, resumeSessionId }) {
      // Aider runs a prompt starting with ! or / as a command, so put text in front of it.
      // Python's str.strip() also drops \x1c-\x1f and U+0085, which JS trimStart() keeps.
      // biome-ignore lint/suspicious/noControlCharactersInRegex: mirrors Python str.strip()
      const message = /^[\s\x1c-\x1f\u0085]*[!/]/.test(prompt) ? `Task: ${prompt}` : prompt;
      // The prompt can't go on stdin: aider reads it only through --message-file /dev/stdin, which
      // fails when stdin is a socket (Node's and Bun's child_process).
      // ponytail: Linux caps one argument at 128 KiB; write a prompt file if prompts outgrow it.
      // The safety pins are on argv: aider loads .env and .aider.conf.yml from the checkout,
      // and only argv outranks both.
      const args = [
        `--message=${message}`,
        "--yes-always",
        "--no-pretty",
        "--stream",
        "--no-auto-commits",
        "--no-dirty-commits",
        "--no-gitignore",
        "--no-check-update",
        "--no-analytics",
        "--no-show-release-notes",
        "--no-detect-urls",
        "--no-suggest-shell-commands",
        "--no-auto-lint",
        "--no-auto-test",
        "--no-show-model-warnings",
        "--no-notifications",
      ];
      // The stage strips the vendor, so with a proxy spec.model is the native id and litellm
      // strips one prefix: add the one the proxy URL picks (the goose driver uses the same rule).
      const proxyOpenAi = spec.modelProxy
        ? /\/(?:openai|ollama|openai-compatible)(?:\/v1)?\/?$/i.test(spec.modelProxy.baseUrl)
        : undefined;
      const openAi = proxyOpenAi ?? isOpenAiProxy(spec);
      // Without a proxy, a slash means the selector already names a provider.
      const model =
        spec.model &&
        (proxyOpenAi === undefined && spec.model.includes("/")
          ? spec.model
          : `${openAi ? "openai" : "anthropic"}/${spec.model}`);
      if (model) args.push("--model", model, "--weak-model", model);
      if (spec.modelProxy) {
        const { baseUrl } = spec.modelProxy;
        const key = MODEL_PROXY_PLACEHOLDER_KEY;
        if (openAi) args.push("--openai-api-base", baseUrl, "--api-key", `openai=${key}`);
        else
          args.push("--set-env", `ANTHROPIC_API_BASE=${baseUrl}`, "--api-key", `anthropic=${key}`);
      }
      const dir = spec.isolation?.configDir?.replace(/(^|[^/])\/+$/, "$1");
      if (dir) {
        args.push(
          "--chat-history-file",
          `${dir}/${resumeSessionId ?? sessionIdOf(spec)}.md`,
          "--input-history-file",
          `${dir}/input.history`,
        );
        if (resumeSessionId) args.push("--restore-chat-history");
      }
      if (!canEdit(spec)) args.push("--chat-mode", "ask");
      return {
        args,
        // rich wraps lines at the terminal width, which splits paths.
        env: { COLUMNS: "100000" },
        stdin: "",
      };
    },
    // Without a configDir there is no chat history to restore, so don't claim a resume: the
    // differing id makes the turn fail with resume_mismatch.
    createMapper: (spec, prior) =>
      createAiderMapper({
        sessionId: (spec.isolation?.configDir && prior?.sessionId) || sessionIdOf(spec),
      }),
    stateFiles: (sessionId) => [`${sessionId}.md`],
  };
}
