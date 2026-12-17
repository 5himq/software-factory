/**
 * One open session: its chat cards, its terminal, the composer and, for a hosted run, take
 * control. The server or the desktop decides what is allowed; this only avoids asking for what
 * would be refused.
 *
 * Pure TypeScript: no React Native imports.
 */
import type { ControlView } from "@agentrail/contracts";
import type { TerminalPalette } from "@agentrail/design-tokens";
import type { PairedClientMessage, PairedHostMessage } from "@agentrail/relay/e2e-pairing";
import type { FactoryClient } from "@agentrail/sdk";
import { createTerminalBuffer, DEFAULT_FONT_SIZE, stepFontSize } from "../terminal/model.ts";
import { insertTranscript } from "../voice/controller.ts";
import { appendCard, applyHarnessEvent, type ChatCard } from "./chat.ts";
import type { DesktopBackend, LiveSession, SessionsController } from "./controller.ts";
import type { HostedSessionApi } from "./hosted.ts";

export type SessionView = "chat" | "terminal";
export type DeliveryMode = "queue" | "interrupt";

export type ControlState = {
  phase: "none" | "taking" | "pausing" | "held" | "closing";
  /** A command is running and hasn't reported its exit. */
  running: boolean;
  expiresAt?: number;
};

export type DetailState = {
  session?: LiveSession;
  view: SessionView;
  cards: ChatCard[];
  /** Bumped when the terminal's contents change. */
  terminalVersion: number;
  draft: string;
  delivery: DeliveryMode;
  sending: boolean;
  control: ControlState;
  fontSize: number;
  /** Set when typing isn't allowed, with the reason. */
  readOnlyReason?: string;
  streamNotice?: string;
  error?: string;
};

export type SessionDetailOptions = {
  /** A session's key, or the bare id from a deep link. */
  sessionKey: string;
  feed: SessionsController;
  desktop: DesktopBackend;
  client?: Pick<FactoryClient, "getRun" | "actOnRun"> | undefined;
  hosted?: HostedSessionApi | undefined;
  /**
   * Face ID, Touch ID or the device passcode. Asked once per session before the first input to a
   * terminal outside a sandbox, which is remote control of that computer (ADR-0031).
   */
  confirmUser: () => Promise<boolean>;
  /** Runs `task` after `ms`; returns a cancel. */
  schedule?: (task: () => void, ms: number) => () => void;
};

/** `guide` accepts this much live guidance. */
const GUIDANCE_CHARS = 4_000;
/** A terminal prompt frame accepts this much. */
const PROMPT_CHARS = 16_384;

const timer = (task: () => void, ms: number) => {
  const handle = setTimeout(task, ms);
  return () => clearTimeout(handle);
};

export function createSessionDetail(options: SessionDetailOptions) {
  const { feed, desktop, client, hosted } = options;
  const schedule = options.schedule ?? timer;
  const listeners = new Set<() => void>();
  const terminal = createTerminalBuffer();
  let cards: ChatCard[] = [];
  let terminalVersion = 0;
  let view: SessionView = "chat";
  let draft = "";
  let delivery: DeliveryMode = "queue";
  let sending = false;
  let fontSize = DEFAULT_FONT_SIZE;
  let streamNotice: string | undefined;
  let error: string | undefined;
  let session: LiveSession | undefined;
  let control: ControlState = { phase: "none", running: false };
  let held: { leaseId: string; controlId: string } | undefined;
  let authorized = false;
  let attached = false;
  let cardId = 0;
  let stops: (() => void)[] = [];
  let stopBeat: (() => void) | undefined;
  let abort: AbortController | undefined;
  let outputAbort: AbortController | undefined;
  /** Keystrokes keep their order, even while the first one waits for Face ID. */
  let typing: Promise<unknown> = Promise.resolve();

  function readOnlyReason(): string | undefined {
    if (session?.source !== "desktop" || !session.hostId) return;
    if (!session.connected) return "The desktop is disconnected. Pair again to reconnect.";
    if (session.status === "ended") return "This session has ended.";
    if (!feed.getSnapshot().allowRemoteInput[session.hostId]) {
      return "Read-only. Allow remote input for this phone on the desktop.";
    }
  }

  let state: DetailState;
  function snapshot(): DetailState {
    const reason = readOnlyReason();
    return {
      ...(session ? { session } : {}),
      view,
      cards,
      terminalVersion,
      draft,
      delivery,
      sending,
      control,
      fontSize,
      ...(reason ? { readOnlyReason: reason } : {}),
      ...(streamNotice ? { streamNotice } : {}),
      ...(error ? { error } : {}),
    };
  }
  state = snapshot();

  function publish() {
    state = snapshot();
    for (const listener of listeners) listener();
  }

  function fail(message: string): false {
    error = message;
    publish();
    return false;
  }

  function note(text: string, tone: "info" | "error" = "info") {
    cards = appendCard(cards, { id: `local:${++cardId}`, kind: "notice", tone, text });
  }

  function writeTerminal(data: string) {
    terminal.write(data);
    terminalVersion++;
  }

  const toDesktop = (message: PairedClientMessage) =>
    session?.hostId
      ? desktop.send(session.hostId, message)
      : Promise.resolve({ ok: false as const, error: "Not a desktop session." });

  function attach() {
    if (attached || session?.source !== "desktop" || !session.connected) return;
    attached = true;
    void toDesktop({ kind: "attach", sessionId: session.id });
  }

  function onDesktopMessage(hostId: string, message: PairedHostMessage) {
    if (!session || hostId !== session.hostId) return;
    if (message.kind === "snapshot" && message.session.id === session.id) {
      terminal.reset();
      writeTerminal(message.data);
    } else if (message.kind === "output" && message.sessionId === session.id) {
      writeTerminal(message.data);
    } else if (message.kind === "exit" && message.sessionId === session.id) {
      note(`The session ended with code ${message.exitCode}.`);
    } else if (message.kind === "error" && message.sessionId === session.id) {
      note(message.message, "error");
    } else return;
    publish();
  }

  /** A run that finished, or a desktop that was forgotten, leaves the list but not this screen. */
  function gone(last: LiveSession): LiveSession {
    return last.source === "hosted"
      ? { ...last, status: "ended", statusLabel: "Finished", statusKey: "neutral", running: false }
      : { ...last, connected: false, statusLabel: "Disconnected", statusKey: "stale" };
  }

  function onFeedChange() {
    const next = feed.find(options.sessionKey);
    const first = !session && next !== undefined;
    session = next ?? (session && gone(session));
    if (next) feed.markSeen(next.key);
    if (!session?.connected) attached = false;
    if (first) void load();
    else attach();
    publish();
  }

  async function load() {
    if (!session) return;
    if (session.source === "desktop") return attach();
    const runId = session.id;
    const signal = abort?.signal;
    if (!signal) return;
    const found = await client?.getRun(runId);
    if (signal.aborted) return;
    if (found?.ok) {
      const { run, workItem } = found.value;
      const summary = workItem?.title ?? run.workItem.title;
      note(run.detail ? `${summary}: ${run.detail}` : summary);
      publish();
    }
    if (!hosted) return;
    /** A stream has no resume, so a new one repeats recent events. */
    const last = new Map<string, number>();
    const result = await hosted.streamSession(runId, signal, (event) => {
      if (event.seq <= (last.get(event.leaseId) ?? -1)) return;
      last.set(event.leaseId, event.seq);
      cards = applyHarnessEvent(cards, event.event, `${event.leaseId}:${event.seq}`);
      publish();
    });
    if (signal.aborted) return;
    streamNotice = result.ok
      ? "No agent attempt is running."
      : `Live transcript unavailable. ${result.error}`;
    publish();
  }

  async function authorize(): Promise<boolean> {
    if (session?.mode === "sandbox" || authorized) return true;
    try {
      authorized = await options.confirmUser();
    } catch {
      authorized = false;
    }
    return authorized;
  }

  const UNVERIFIED =
    "Couldn’t verify it’s you, so nothing was sent to this computer. Direct input needs Face ID, Touch ID or the device passcode.";

  async function sendPrompt(text: string): Promise<boolean> {
    if (!session) return false;
    if (session.source === "desktop") {
      const reason = readOnlyReason();
      if (reason) return fail(reason);
      if (text.length > PROMPT_CHARS) return fail("That prompt is too long.");
      if (!(await authorize())) return fail(UNVERIFIED);
      const busy = session.running;
      // Interrupt first: the other order could cancel the new prompt itself.
      if (delivery === "interrupt" && busy) {
        const stopped = await toDesktop({ kind: "interrupt", sessionId: session.id });
        if (!stopped.ok) return fail(stopped.error);
      }
      const sent = await toDesktop({ kind: "queue_prompt", sessionId: session.id, prompt: text });
      if (!sent.ok) return fail(sent.error);
      cards = appendCard(cards, {
        id: `local:${++cardId}`,
        kind: "message",
        role: "you",
        text,
        queued: busy && delivery === "queue",
      });
      return true;
    }
    if (!client) return fail("Sign in to send guidance.");
    if (text.length > GUIDANCE_CHARS) return fail("Guidance is at most 4,000 characters.");
    const live = session.running
      ? delivery === "interrupt"
        ? ("interrupt" as const)
        : ("next_turn" as const)
      : undefined;
    const result = await client.actOnRun(session.id, {
      kind: "guide",
      message: text,
      ...(live ? { live } : {}),
    });
    if (!result.ok) return fail(result.error.message);
    cards = appendCard(cards, {
      id: `local:${++cardId}`,
      kind: "message",
      role: "you",
      text,
      queued: live === "next_turn",
    });
    return true;
  }

  async function send(): Promise<boolean> {
    const typed = draft;
    const text = typed.trim();
    if (!text || sending) return false;
    sending = true;
    error = undefined;
    publish();
    const sent = await sendPrompt(text).catch(() => fail("Couldn’t send that."));
    sending = false;
    // Keep anything typed while this was on its way.
    if (sent && draft === typed) draft = "";
    publish();
    return sent;
  }

  function dropControl(message?: string) {
    stopBeat?.();
    outputAbort?.abort();
    held = undefined;
    control = { phase: "none", running: false };
    if (message) error = message;
    publish();
  }

  function follow(next: ControlView) {
    held = { leaseId: next.leaseId, controlId: next.controlId };
    const started = control.phase !== "held" && next.state === "held";
    control = { phase: next.state, running: control.running, expiresAt: next.expiresAt };
    stopBeat?.();
    // It reports progress only when asked, and lapses when we stop asking.
    stopBeat = schedule(() => void beat(), next.state === "held" ? 20_000 : 3_000);
    if (started) watchOutput(next.controlId);
    publish();
  }

  async function beat() {
    if (!held || !hosted || !session) return;
    const ref = held;
    const result = await hosted.heartbeat(session.id, ref);
    if (held !== ref) return;
    if (result.ok) return follow(result.value);
    dropControl(control.phase === "closing" ? undefined : result.error);
  }

  function watchOutput(controlId: string) {
    if (!hosted || !session) return;
    outputAbort?.abort();
    outputAbort = new AbortController();
    void hosted.controlOutput(session.id, controlId, outputAbort.signal, {
      onOutput(text) {
        writeTerminal(text);
        publish();
      },
      onDone(exitCode) {
        control = { ...control, running: false };
        writeTerminal(`\r\nExit ${exitCode ?? "unknown"}\r\n`);
        publish();
      },
    });
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    terminalLines: (palette: TerminalPalette) => terminal.lines(palette),

    open() {
      if (abort && !abort.signal.aborted) return;
      abort = new AbortController();
      session = undefined;
      cards = [];
      terminal.reset();
      stops = [desktop.onMessage(onDesktopMessage), feed.subscribe(onFeedChange)];
      onFeedChange();
    },

    close() {
      if (attached && session?.source === "desktop") {
        void toDesktop({ kind: "detach", sessionId: session.id });
      }
      attached = false;
      authorized = false;
      abort?.abort();
      for (const stop of stops) stop();
      stops = [];
      dropControl();
    },

    setView(next: SessionView) {
      view = next;
      publish();
    },
    setDraft(next: string) {
      draft = next;
      publish();
    },
    insertTranscript(transcript: string) {
      draft = insertTranscript(draft, transcript);
      publish();
    },
    setDelivery(next: DeliveryMode) {
      delivery = next;
      publish();
    },
    changeFontSize(step: 1 | -1) {
      fontSize = stepFontSize(fontSize, step);
      publish();
    },

    send,
    /** Sends this now if the agent is free, or after its current turn. */
    queuePrompt(text: string) {
      draft = text;
      delivery = "queue";
      return send();
    },

    /** Raw keys for a desktop terminal. */
    sendTerminal(data: string): Promise<boolean> {
      const result = typing.then(async () => {
        if (session?.source !== "desktop" || !data) return false;
        const reason = readOnlyReason();
        if (reason) return fail(reason);
        if (!(await authorize())) return fail(UNVERIFIED);
        const sent = await toDesktop({ kind: "input", sessionId: session.id, data });
        return sent.ok || fail(sent.error);
      });
      typing = result.catch(() => {});
      return result;
    },

    async takeControl(): Promise<boolean> {
      if (session?.source !== "hosted" || !client || !hosted || control.phase !== "none") {
        return false;
      }
      const runId = session.id;
      control = { phase: "taking", running: false };
      error = undefined;
      publish();
      const found = await client.getRun(runId);
      const sandbox = found.ok ? found.value.sandbox : undefined;
      if (!sandbox) {
        dropControl("This run has no sandbox to take over right now.");
        return false;
      }
      const taken = await hosted.take(runId, sandbox.leaseId);
      if (abort?.signal.aborted) return false;
      if (!taken.ok) {
        dropControl(taken.error);
        return false;
      }
      terminal.reset();
      terminalVersion++;
      follow(taken.value);
      return true;
    },

    async runCommand(command: string): Promise<boolean> {
      if (!held || !hosted || !session || control.phase !== "held" || control.running) return false;
      const text = command.trim();
      if (!text) return false;
      if (new TextEncoder().encode(text).length > 4096) return fail("Commands are at most 4 KB.");
      control = { ...control, running: true };
      error = undefined;
      writeTerminal(`$ ${text}\r\n`);
      publish();
      const result = await hosted.command(session.id, held, text);
      if (result.ok) return true;
      control = { ...control, running: false };
      return fail(result.error);
    },

    /** `resume` hands the workspace back to the agent; `submit` sends it as the change. */
    async release(disposition: "resume" | "submit"): Promise<boolean> {
      if (!held || !hosted || !session || control.phase !== "held") return false;
      const result = await hosted.release(session.id, held, disposition);
      if (!result.ok) return fail(result.error);
      control = { ...control, phase: "closing" };
      publish();
      return true;
    },
  };
}

export type SessionDetailController = ReturnType<typeof createSessionDetail>;
