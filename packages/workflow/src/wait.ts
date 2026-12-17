import type {
  CalendarEffectScope,
  CalendarEvidence,
  DirectoryAuthentication,
  FactoryEvent,
  StageInstance,
  WaitCalendarObservedPayload,
  WaitCompletedPayload,
  WaitEnteredPayload,
  WaitOverrideGrantedEvent,
} from "@agentrail/contracts";
import type { Json, Projections } from "@agentrail/core";
import type { CelScope } from "./cel.ts";
import { type RunView, sameStageInstance, TERMINAL } from "./state.ts";

export type RunClock = { position: number; time: number };
type WaitClocks = Record<string, RunClock>;

/** Versioning reconstructs the high-water marks for in-flight runs on an upgraded writer.
 * Ended runs have no remaining waits. A stream's position survives writer/node changes. */
export const waitClocks: Projections<{ waitClocks: WaitClocks }>["waitClocks"] = {
  initial: {},
  version: 1,
  appliesTo: (e) => e.stream.startsWith("run:"),
  reduce(clocks, envelope) {
    const e = envelope as FactoryEvent;
    const prior = clocks[e.stream];
    if (!prior && e.type !== "work_item.created") return clocks;
    if (e.type === "run.status_changed" && TERMINAL.has(e.payload.to)) {
      const active = { ...clocks };
      delete active[e.stream];
      return active;
    }
    return {
      ...clocks,
      [e.stream]: {
        position: (prior?.position ?? 0) + 1,
        time: Math.max(prior?.time ?? 0, Date.parse(e.occurredAt)),
      },
    };
  },
};
export function clockFor(rows: unknown, stream: string): RunClock | undefined {
  return (rows as WaitClocks | undefined)?.[stream];
}

/** Authority-owned immutable calendar revision. Intervals are UTC, start inclusive, end exclusive. */
export type ChangeCalendars = {
  read(
    name: string,
  ): { version: string; windows: readonly { start: string; end: string }[] } | undefined;
};

export function observeCalendar(
  calendars: ChangeCalendars | undefined,
  calendar: string,
  at: number,
): CalendarEvidence | undefined {
  const revision = calendars?.read(calendar);
  if (!revision?.version) return undefined;
  return {
    calendar,
    calendarVersion: revision.version,
    recordedAt: new Date(at).toISOString(),
    inWindow: revision.windows.some(
      ({ start, end }) => Date.parse(start) <= at && at < Date.parse(end),
    ),
  };
}

export type WaitCommand =
  | {
      type: "wait_signal";
      stage: StageInstance;
      correlationKey: string;
      deliveryId: string;
      signalType: string;
      observation: Json;
    }
  | { type: "wait_observe"; stage: StageInstance }
  | ({
      type: "wait_override";
      overrideId: string;
      reason: string;
      incidentRef: string;
      expiresAt: string;
      authenticatedBy?: DirectoryAuthentication;
    } & CalendarEffectScope);

export type ActiveWait = WaitEnteredPayload & {
  deliveries: string[];
  grant?: string;
  observation?: WaitCalendarObservedPayload;
};

/** A wait cannot read the legacy run.in_change_window or an artifact called calendar.
 * Calendar membership has its own evidence-only binding. */
export function waitScope(base: CelScope, observation?: unknown): CelScope {
  const shapes = { ...base.shapes };
  const bindings = { ...base.bindings };
  delete shapes.calendar;
  delete bindings.calendar;
  const { id, status, reason } = bindings.run as Record<string, unknown>;
  shapes.run = { id: "string", status: "string", reason: "string" };
  bindings.run = { id, status, reason };
  if (observation !== undefined) {
    shapes.event = "dyn";
    bindings.event = observation;
  }
  const artifacts = base.artifacts?.filter((name) => name !== "calendar") ?? [];
  return { shapes, bindings, ...(artifacts.length > 0 ? { artifacts } : {}) };
}

export type WaitJournal = {
  activeWait?: ActiveWait;
  calendarWakes?: WaitCompletedPayload[];
  overrides?: WaitOverrideGrantedEvent[];
  spentOverrides?: string[];
};

export function foldWait(s: RunView, e: FactoryEvent) {
  switch (e.type) {
    case "wait.entered":
      s.activeWait = { ...e.payload, deliveries: [] };
      break;
    case "wait.signal_received":
      s.activeWait?.deliveries.push(e.payload.deliveryId);
      break;
    case "wait.calendar_observed":
      if (s.activeWait && sameStageInstance(s.activeWait.stage, e.payload.stage))
        s.activeWait.observation = e.payload;
      break;
    case "wait.override_granted":
      s.overrides = [...(s.overrides ?? []), e];
      if (s.activeWait) s.activeWait.grant = e.payload.overrideId;
      break;
    case "run.status_changed":
      if (TERMINAL.has(e.payload.to)) delete s.activeWait;
      break;
    case "wait.completed":
      if (e.payload.evidence) s.calendarWakes = [...(s.calendarWakes ?? []), e.payload];
      delete s.activeWait;
      break;
    case "effect.started":
      if (e.payload.calendar?.consumedOverrideId)
        s.spentOverrides = [...(s.spentOverrides ?? []), e.payload.calendar.consumedOverrideId];
      break;
  }
}
