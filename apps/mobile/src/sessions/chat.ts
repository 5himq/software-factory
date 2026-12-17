/**
 * Turns harness events into the chat view's cards, and Markdown into blocks a native view can
 * draw. Events come from an agent, so every field is checked and nothing here follows a link.
 *
 * Pure TypeScript: no React Native imports.
 */

export type ToolCardStatus = "running" | "done" | "failed";

export type ChatCard = { id: string } & (
  | { kind: "message"; role: "assistant" | "reasoning" | "you"; text: string; queued?: boolean }
  | { kind: "tool"; name: string; input: string; output: string; status: ToolCardStatus }
  | { kind: "file"; path: string; change: string }
  | { kind: "plan"; items: { text: string; done: boolean }[] }
  | { kind: "question"; text: string }
  | { kind: "notice"; tone: "info" | "error"; text: string }
);

const MAX_CARDS = 500;
const MAX_TEXT = 32_000;
const MAX_DETAIL = 4_000;

const text = (value: unknown, max = MAX_TEXT) =>
  typeof value === "string" ? value.slice(0, max) : "";

function detail(value: unknown): string {
  if (typeof value === "string") return value.slice(0, MAX_DETAIL);
  if (value === undefined) return "";
  try {
    return (JSON.stringify(value, null, 2) ?? "").slice(0, MAX_DETAIL);
  } catch {
    return "";
  }
}

export function appendCard(cards: readonly ChatCard[], card: ChatCard): ChatCard[] {
  return [...cards, card].slice(-MAX_CARDS);
}

/** Replaces the card with this id, or adds it at the end. */
function upsert(cards: readonly ChatCard[], id: string, next: (old?: ChatCard) => ChatCard) {
  const index = cards.findLastIndex((card) => card.id === id);
  if (index < 0) return appendCard(cards, next());
  return cards.with(index, next(cards[index]));
}

/** `seq` identifies an event that has no id of its own. */
export function applyHarnessEvent(
  cards: readonly ChatCard[],
  event: Record<string, unknown>,
  seq: string,
): ChatCard[] {
  const call = `tool:${text(event.callId, 128) || seq}`;
  switch (event.type) {
    case "message.delta":
    case "message.completed": {
      const role = event.channel === "reasoning" ? "reasoning" : "assistant";
      const complete = event.type === "message.completed";
      return upsert(cards, `message:${role}:${text(event.messageId, 128) || seq}`, (old) => {
        const before = !complete && old?.kind === "message" ? old.text : "";
        return {
          id: `message:${role}:${text(event.messageId, 128) || seq}`,
          kind: "message",
          role,
          text: (before + text(event.text)).slice(0, MAX_TEXT),
        };
      });
    }
    case "tool.started":
      return upsert(cards, call, () => ({
        id: call,
        kind: "tool",
        name: text(event.name, 128) || "tool",
        input: detail(event.input),
        output: "",
        status: "running",
      }));
    case "tool.completed":
    case "command.executed":
      return upsert(cards, call, (old) => {
        const previous = old?.kind === "tool" ? old : undefined;
        return {
          id: call,
          kind: "tool",
          name: previous?.name ?? (text(event.name, 128) || "Command"),
          input: previous?.input || text(event.command, MAX_DETAIL),
          output: text(event.output, MAX_DETAIL) || (previous?.output ?? ""),
          status: event.status === "completed" || event.status === "ok" ? "done" : "failed",
        };
      });
    case "file.changed":
      return appendCard(cards, {
        id: `file:${seq}`,
        kind: "file",
        path: text(event.path, 1024),
        change: text(event.kind, 32),
      });
    case "plan.updated": {
      const items = Array.isArray(event.items) ? event.items.slice(0, 100) : [];
      return upsert(cards, "plan", () => ({
        id: "plan",
        kind: "plan",
        items: items.map((item) => ({
          text: text((item as { text?: unknown } | null)?.text, 512),
          done: (item as { done?: unknown } | null)?.done === true,
        })),
      }));
    }
    case "question.asked":
      return appendCard(cards, { id: `question:${seq}`, kind: "question", text: text(event.text) });
    case "error": {
      const message = (event.error as { message?: unknown } | null)?.message;
      return appendCard(cards, {
        id: `error:${seq}`,
        kind: "notice",
        tone: "error",
        text: text(message, MAX_DETAIL) || "The agent reported an error.",
      });
    }
    case "turn.completed":
      return appendCard(cards, {
        id: `turn:${seq}`,
        kind: "notice",
        tone: event.status === "failed" ? "error" : "info",
        text: `Turn ${text(event.status, 32) || "completed"}`,
      });
    default:
      return [...cards];
  }
}

export type MarkdownBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "heading"; text: string }
  | { kind: "quote"; text: string }
  | { kind: "item"; marker: string; text: string }
  | { kind: "code"; language: string; text: string }
  | { kind: "image"; alt: string; uri: string; remote: boolean };

/**
 * An image is embedded only from a data URI, or offered as "tap to load" from HTTPS: fetching a
 * URL an agent wrote would tell that server something just by being opened.
 */
function image(alt: string, uri: string): MarkdownBlock | undefined {
  if (/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(uri)) {
    return { kind: "image", alt, uri, remote: false };
  }
  if (/^https:\/\/[^\s]+$/.test(uri)) return { kind: "image", alt, uri, remote: true };
}

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  let code: { language: string; lines: string[] } | undefined;
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };
  for (const line of source.split(/\r?\n/)) {
    const fence = /^\s*```\s*([\w+-]*)/.exec(line);
    if (code) {
      if (fence) {
        blocks.push({ kind: "code", language: code.language, text: code.lines.join("\n") });
        code = undefined;
      } else code.lines.push(line);
      continue;
    }
    if (fence) {
      flush();
      code = { language: fence[1] ?? "", lines: [] };
      continue;
    }
    const picture = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line);
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const item = /^\s*([-*+]|\d{1,3}\.)\s+(.*)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    const embedded = picture && image(picture[1] ?? "", picture[2] ?? "");
    if (embedded) {
      flush();
      blocks.push(embedded);
    } else if (heading) {
      flush();
      blocks.push({ kind: "heading", text: heading[1] ?? "" });
    } else if (item) {
      flush();
      const marker = item[1] ?? "-";
      blocks.push({
        kind: "item",
        marker: /\d/.test(marker) ? marker : "•",
        text: item[2] ?? "",
      });
    } else if (quote) {
      flush();
      blocks.push({ kind: "quote", text: quote[1] ?? "" });
    } else if (!line.trim()) flush();
    else paragraph.push(line);
  }
  // An unclosed fence is still code, as it is while a message streams in.
  if (code) blocks.push({ kind: "code", language: code.language, text: code.lines.join("\n") });
  flush();
  return blocks;
}
