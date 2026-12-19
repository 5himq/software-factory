/** Reading terminal text: removing control sequences and recognizing when a program wants input. */

// biome-ignore lint/suspicious/noControlCharactersInRegex: control sequences are what it removes.
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\|$)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control sequences are what it removes.
const CSI = /\u001b\[[0-?]*[ -/]*(?:[@-~]|$)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control sequences are what it removes.
const ESCAPES = /\u001b(?:[ -/]+[0-~]?|[0-~]|$)/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes.
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Plain text: no escape sequences or control characters, and `\n` line endings. */
export function stripTerminal(text: string): string {
  return text
    .replace(OSC, "")
    .replace(CSI, "")
    .replace(ESCAPES, "")
    .replaceAll("\r\n", "\n")
    .replace(CONTROLS, "");
}

const CONFIRMATION = /[[(]\s*y(?:es)?\s*\/\s*no?\b.*[\])][\s:?]*$|\?\s*$/i;
const KEYPRESS = /\b(?:press|hit) (?:enter|return|any key)/i;
const SECRET = /\b(?:password|passphrase|passcode|pin|verification code|token)\b[^:]*:\s*$/i;
const MENU = /^\s*[❯›>]\s*\d+[.)]\s/;
const READY = /(?:^|[\s\w\])~:\\/])(?:[$#>❯›»]|(?<!\d)%)\s+$|^\s*[$#%>❯›»]+\s*$/;

/**
 * Whether the end of a session's output asks for input. A `question` (a confirmation, a menu or a
 * password) needs a person's answer; `ready` is an empty prompt that takes the next instruction.
 */
export function detectPrompt(tail: string): "question" | "ready" | undefined {
  const lines = stripTerminal(tail)
    .split("\n")
    // A bare carriage return redraws the line, so only what follows it shows.
    .map((line) => line.slice(line.lastIndexOf("\r") + 1));
  if (lines.slice(-8).some((line) => MENU.test(line))) return "question";
  const last = lines.at(-1) ?? "";
  // Some programs end the question with a newline and read from the next line.
  const asked = last.trim() === "" ? (lines.at(-2) ?? "") : last;
  if (CONFIRMATION.test(asked) || SECRET.test(last) || KEYPRESS.test(last)) return "question";
  return READY.test(last) ? "ready" : undefined;
}
