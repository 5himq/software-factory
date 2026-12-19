/**
 * A session as a conversation: the prompts sent from this pane and the text the program printed
 * after each. A terminal has no messages, so this is read off the screen; a program that takes
 * over the whole screen has nothing to read here.
 */
import { createScreen } from "./terminal-screen.ts";

export type ChatEntry = { id: number; from: "you" | "program"; text: string };

const MAX_TEXT = 20_000;

const tidy = (text: string) =>
  text
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(-MAX_TEXT);

export function chatTrail(size = { cols: 120, rows: 40 }) {
  const screen = createScreen(size, { scrollback: 5000 });
  let prompts: { id: number; text: string; line: number }[] = [];
  let seq = 0;
  return {
    /** The program's output so far, or more of it. */
    write: (data: string) => screen.write(data),
    /** The stream started over: the same output comes again, the prompts stay. */
    replay(data: string, size: { cols: number; rows: number }) {
      const now = screen.size;
      screen.reset();
      screen.resize(size);
      screen.write(data);
      screen.resize(now);
      // Their places in the new text are unknown, so they go to its end.
      prompts = prompts.map((p) => ({ ...p, line: Number.MAX_SAFE_INTEGER }));
    },
    resize: (next: { cols: number; rows: number }) => screen.resize(next),
    prompt(text: string) {
      // The line the cursor is on will hold the prompt's echo, so it belongs to the answer.
      prompts.push({ id: ++seq, text, line: screen.lineCount - 1 });
    },
    get fullScreen() {
      return screen.fullScreen;
    },
    entries(): ChatEntry[] {
      const out: ChatEntry[] = [];
      const lines = screen.textFrom(0).split("\n");
      const dropped = screen.lineCount - lines.length;
      let at = 0;
      const program = (end: number, id: number) => {
        const text = tidy(lines.slice(at, end).join("\n"));
        if (text) out.push({ id, from: "program", text });
        at = Math.max(at, end);
      };
      for (const { id, text, line } of prompts) {
        program(Math.min(lines.length, Math.max(0, line - dropped)), id * 2 - 1);
        out.push({ id: id * 2, from: "you", text });
      }
      program(lines.length, seq * 2 + 1);
      return out;
    },
  };
}
