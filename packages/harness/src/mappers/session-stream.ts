import type { HarnessEventBody, MessageChannel, ToolKind } from "../events.ts";
import { type Rec, str } from "./util.ts";

/** Both protocols stream text chunks and refer to tool results by an earlier call ID. */
export function sessionStream() {
  let sequence = 0;
  let current: { channel: MessageChannel; text: string; messageId: string } | undefined;
  let lastText: string | undefined;
  const tools = new Map<string, { name: string; kind: ToolKind; args: Rec }>();
  function flush(): HarnessEventBody[] {
    if (!current) return [];
    const message = current;
    current = undefined;
    if (message.channel === "text") lastText = message.text;
    return [{ type: "message.completed", ...message }];
  }
  return {
    flush,
    result: () => lastText,
    pending: () => current !== undefined,
    append(channel: MessageChannel, text: string, delta = true): HarnessEventBody[] {
      const events: HarnessEventBody[] = [];
      if (current && current.channel !== channel) events.push(...flush());
      current ??= { channel, text: "", messageId: "msg_" + ++sequence };
      if (delta) {
        current.text += text;
        events.push({ type: "message.delta", channel, messageId: current.messageId, text });
      } else {
        current.text = text;
        events.push(...flush());
      }
      return events;
    },
    start(callId: string, name: string, kind: ToolKind, args: Rec): HarnessEventBody[] {
      if (tools.has(callId)) return [];
      tools.set(callId, { name, kind, args });
      return [...flush(), { type: "tool.started", callId, name, kind, input: args }];
    },
    finish(callId: string, failed: boolean, output: string, pathHint?: string): HarnessEventBody[] {
      const tool = tools.get(callId);
      if (!tool) return [];
      tools.delete(callId);
      const events: HarnessEventBody[] = [
        {
          type: "tool.completed",
          callId,
          name: tool.name,
          status: failed ? "error" : "ok",
          output: output.slice(0, 65536),
          ...(output.length > 65536 ? { truncated: true } : {}),
        },
      ];
      if (tool.kind === "command")
        events.push({
          type: "command.executed",
          callId,
          command: str(tool.args.command) ?? tool.name,
          exitCode: null,
          status: failed ? "failed" : "completed",
        });
      const path = pathHint ?? str(tool.args.file_path) ?? str(tool.args.path);
      if (tool.kind === "file_change" && !failed && path)
        events.push({ type: "file.changed", callId, path, kind: "update" });
      return events;
    },
  };
}
