"use client";

/*
 * Toaster and toast(): short notices that stack in a corner of the screen and leave on a timer.
 * Written for Agentrail; Apache-2.0 like the rest of the repo.
 *
 * `toast()` and its helpers write to a small module-level store, so any code can raise a notice
 * without a context provider; every mounted <Toaster> reads the store and shows the toasts sent
 * to it. The newest toast sits nearest the edge; older ones tuck behind it until the stack is
 * hovered or focused (or `expand` is set). Timers pause while the stack is open or the page is
 * hidden. A toast leaves by its timer, its close button, Esc, a sideways swipe or toast.dismiss().
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

export type ToastId = string | number;

export type ToastType = "default" | "success" | "error" | "info" | "loading";

export type ToastPosition = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";

export type ToastAction = {
  label: string;
  /** Runs on click; the toast then closes unless the handler calls event.preventDefault() */
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
};

export type ToastOptions = {
  /** Reuse an id to update that toast in place */
  id?: ToastId;
  description?: ReactNode;
  action?: ToastAction;
  /** Time on screen in ms; Infinity keeps it until dismissed. Defaults to the Toaster's duration */
  duration?: number;
  /** Replaces the type's icon */
  icon?: ReactNode;
  /** Sends the toast to the <Toaster id="…"> with this id */
  toaster?: string;
  /** Called once the toast closes, however it closes */
  onDismiss?: (id: ToastId) => void;
};

/** A title, or a title with a description */
export type ToastContent = ReactNode | { title: ReactNode; description?: ReactNode };

export type ToastPromiseMessages<T> = {
  loading: ToastContent;
  success: ToastContent | ((value: T) => ToastContent);
  error: ToastContent | ((error: unknown) => ToastContent);
};

export type ToasterProps = {
  /** Where the stack sits */
  position?: ToastPosition;
  /** Position inside the nearest positioned ancestor instead of the viewport */
  inline?: boolean;
  /** Only show toasts sent with { toaster: id } */
  id?: string;
  /** Default time on screen in ms */
  duration?: number;
  /** How many toasts show at once; the rest wait */
  visibleToasts?: number;
  /** Keep the stack fanned out */
  expand?: boolean;
  /** Distance from the edges in px */
  offset?: number;
  /** Space between fanned-out toasts in px */
  gap?: number;
  /** Key (KeyboardEvent.key or .code) that moves focus to the newest toast; null disables it */
  hotkey?: string | null;
  /** A thin line along the bottom that runs down with the timer */
  hairline?: boolean;
  /** A close button on hover and focus (always visible on touch screens) */
  closeButton?: boolean;
  /** Accessible name of the region */
  label?: string;
  className?: string;
};

/* ------------------------------------------------------------------ store */

type Toast = {
  id: ToastId;
  type: ToastType;
  title: ReactNode;
  description?: ReactNode;
  action?: ToastAction;
  duration?: number;
  icon?: ReactNode;
  toaster?: string;
  onDismiss?: (id: ToastId) => void;
  /** Bumps on every update so the timer restarts */
  version: number;
  closing: boolean;
};

let toasts: Toast[] = [];
const listeners = new Set<() => void>();
let counter = 0;
const EMPTY: Toast[] = [];
const EXIT_MS = 180;

function emit() {
  for (const fn of listeners) fn();
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function isTitled(content: ToastContent): content is { title: ReactNode; description?: ReactNode } {
  return typeof content === "object" && content !== null && !Array.isArray(content) && "title" in content && !("$$typeof" in content);
}

function show(type: ToastType, content: ToastContent, options: ToastOptions = {}): ToastId {
  const titled = isTitled(content);
  const title = titled ? content.title : content;
  const description = options.description ?? (titled ? content.description : undefined);
  const id = options.id ?? `t${++counter}`;
  const existing = toasts.find((t) => t.id === id);
  const next: Toast = {
    id,
    type,
    title,
    description,
    action: options.action,
    duration: options.duration,
    icon: options.icon,
    toaster: options.toaster ?? existing?.toaster,
    onDismiss: options.onDismiss ?? existing?.onDismiss,
    version: (existing?.version ?? 0) + 1,
    closing: false,
  };
  toasts = existing ? toasts.map((t) => (t.id === id ? next : t)) : [...toasts, next];
  emit();
  return id;
}

function dismiss(id?: ToastId) {
  const leaving = toasts.filter((t) => !t.closing && (id === undefined || t.id === id));
  if (leaving.length === 0) return;
  const ids = new Set(leaving.map((t) => t.id));
  toasts = toasts.map((t) => (ids.has(t.id) ? { ...t, closing: true } : t));
  emit();
  for (const t of leaving) t.onDismiss?.(t.id);
  setTimeout(() => {
    toasts = toasts.filter((t) => !(ids.has(t.id) && t.closing));
    emit();
  }, EXIT_MS);
}

function resolve<V>(content: ToastContent | ((value: V) => ToastContent), value: V): ToastContent {
  return typeof content === "function" ? (content as (value: V) => ToastContent)(value) : content;
}

/** Raise a notice. Returns its id, for updates and dismiss(). */
export const toast = Object.assign((title: ToastContent, options?: ToastOptions) => show("default", title, options), {
  message: (title: ToastContent, options?: ToastOptions) => show("default", title, options),
  success: (title: ToastContent, options?: ToastOptions) => show("success", title, options),
  error: (title: ToastContent, options?: ToastOptions) => show("error", title, options),
  info: (title: ToastContent, options?: ToastOptions) => show("info", title, options),
  loading: (title: ToastContent, options?: ToastOptions) => show("loading", title, options),
  /** Shows the loading message, then turns the same toast into the success or error one */
  promise: <T,>(work: Promise<T> | (() => Promise<T>), messages: ToastPromiseMessages<T>, options?: ToastOptions): ToastId => {
    const id = show("loading", messages.loading, options);
    const rest = { ...options, id };
    Promise.resolve()
      .then(() => (typeof work === "function" ? work() : work))
      .then(
        (value) => {
          show("success", resolve(messages.success, value), rest);
        },
        (error: unknown) => {
          show("error", resolve(messages.error, error), rest);
        },
      );
    return id;
  },
  /** Closes one toast, or all of them without an id */
  dismiss,
});

/* --------------------------------------------------------------- Toaster */

function TypeIcon({ type }: { type: ToastType }) {
  if (type === "default") return null;
  if (type === "loading") return <span className="ar-toast__spin" aria-hidden="true" />;
  const path =
    type === "success"
      ? "M5 8.5l2 2 4-5"
      : type === "error"
        ? "M6 6l4 4M10 6l-4 4"
        : "M8 7.5v3.5M8 5v.01";
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

type ItemProps = {
  t: Toast;
  index: number;
  open: boolean;
  offsetY: number;
  frontHeight: number;
  fromTop: boolean;
  duration: number;
  paused: boolean;
  hairline: boolean;
  closeButton: boolean;
  hidden: boolean;
  onHeight: (id: ToastId, h: number) => void;
  register: (id: ToastId, el: HTMLLIElement | null) => void;
};

function ToastItem({ t, index, open, offsetY, frontHeight, fromTop, duration, paused, hairline, closeButton, hidden, onHeight, register }: ItemProps) {
  const ref = useRef<HTMLLIElement>(null);
  const life = t.duration ?? (t.type === "loading" ? Number.POSITIVE_INFINITY : duration);
  const timed = Number.isFinite(life) && life > 0;

  // Timer: counts down only while not paused; restarts on update
  const left = useRef(life);
  useEffect(() => {
    left.current = life;
  }, [t.version, life]);
  useEffect(() => {
    if (!timed || paused || t.closing || hidden) return;
    const started = Date.now();
    const timer = setTimeout(() => dismiss(t.id), left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(0, left.current - (Date.now() - started));
    };
  }, [timed, paused, t.closing, t.version, hidden, t.id]);

  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => onHeight(t.id, el.getBoundingClientRect().height);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [t.id]);

  // Swipe sideways to dismiss
  const drag = useRef<{ x: number; id: number } | null>(null);
  const [dx, setDx] = useState(0);
  const onPointerDown = (e: ReactPointerEvent<HTMLLIElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, a, input, textarea")) return;
    drag.current = { x: e.clientX, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLLIElement>) => {
    if (drag.current?.id === e.pointerId) setDx(e.clientX - drag.current.x);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLLIElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    if (Math.abs(dx) > 72) dismiss(t.id);
    else setDx(0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLLIElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      dismiss(t.id);
    }
  };

  const stacked = !open && index > 0;
  const shift = open ? offsetY : index * 10;
  const scale = open ? 1 : 1 - index * 0.05;
  const style: CSSProperties = {
    transform: `translate(${dx}px, ${fromTop ? shift : -shift}px) scale(${scale})`,
    zIndex: 100 - index,
    opacity: t.closing ? 0 : hidden ? 0 : dx ? Math.max(0.2, 1 - Math.abs(dx) / 200) : 1,
    height: stacked && frontHeight ? frontHeight : undefined,
    pointerEvents: hidden ? "none" : undefined,
    transition: drag.current ? "none" : undefined,
  };

  return (
    <li
      ref={(el) => {
        ref.current = el;
        register(t.id, el);
      }}
      className="ar-toast"
      data-type={t.type}
      data-stacked={stacked ? "" : undefined}
      data-closing={t.closing ? "" : undefined}
      data-from={fromTop ? "top" : "bottom"}
      role={t.type === "error" ? "alert" : "status"}
      aria-atomic="true"
      aria-hidden={hidden || undefined}
      tabIndex={hidden ? -1 : 0}
      style={style}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div className="ar-toast__inner">
        {(t.icon ?? t.type !== "default") && (
          <span className="ar-toast__icon">{t.icon ?? <TypeIcon type={t.type} />}</span>
        )}
        <div className="ar-toast__text">
          <div className="ar-toast__title">{t.title}</div>
          {t.description != null && t.description !== "" && <div className="ar-toast__desc">{t.description}</div>}
        </div>
        {t.action && (
          <button
            type="button"
            className="ar-toast__action"
            onClick={(e) => {
              t.action?.onClick(e);
              if (!e.defaultPrevented) dismiss(t.id);
            }}
          >
            {t.action.label}
          </button>
        )}
        {closeButton && (
          <button type="button" className="ar-toast__close" aria-label="Close notification" onClick={() => dismiss(t.id)}>
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        )}
      </div>
      {hairline && timed && !t.closing && (
        <span
          key={t.version}
          className="ar-toast__hair"
          style={{ animationDuration: `${life}ms`, animationPlayState: paused || hidden ? "paused" : "running" }}
          aria-hidden="true"
        />
      )}
    </li>
  );
}

export function Toaster({
  position = "bottom-right",
  inline = false,
  id,
  duration = 4000,
  visibleToasts = 3,
  expand = false,
  offset = 16,
  gap = 8,
  hotkey = "F8",
  hairline = false,
  closeButton = true,
  label = "Notifications",
  className,
}: ToasterProps) {
  const all = useSyncExternalStore(subscribe, () => toasts, () => EMPTY);
  const mine = all.filter((t) => (t.toaster ?? undefined) === id);
  // Newest first
  const ordered = [...mine].reverse();

  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pageHidden, setPageHidden] = useState(false);
  const open = expand || hovered || focused;
  const [heights, setHeights] = useState<Record<string, number>>({});
  const nodes = useRef(new Map<ToastId, HTMLLIElement>());
  const listRef = useRef<HTMLOListElement>(null);

  const onHeight = useCallback((tid: ToastId, h: number) => {
    setHeights((prev) => (prev[String(tid)] === h ? prev : { ...prev, [String(tid)]: h }));
  }, []);
  const register = useCallback((tid: ToastId, el: HTMLLIElement | null) => {
    if (el) nodes.current.set(tid, el);
    else nodes.current.delete(tid);
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => setPageHidden(document.visibilityState === "hidden");
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);

  useEffect(() => {
    if (!hotkey) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== hotkey && e.code !== hotkey) return;
      const newest = ordered.find((t) => !t.closing);
      const el = newest ? nodes.current.get(newest.id) : undefined;
      if (!el) return;
      e.preventDefault();
      el.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkey, ordered]);

  // Once the stack empties, focus can't stay inside it
  useEffect(() => {
    if (ordered.length === 0) {
      setFocused(false);
      setHovered(false);
    }
  }, [ordered.length]);

  const [vertical, horizontal] = position.split("-") as ["top" | "bottom", "left" | "center" | "right"];
  const fromTop = vertical === "top";
  const visible = ordered.filter((t) => !t.closing).slice(0, visibleToasts);
  const visibleIds = new Set(visible.map((t) => t.id));
  const frontHeight = heights[String(visible[0]?.id)] ?? 0;

  let running = 0;
  const offsets = new Map<ToastId, number>();
  for (const t of ordered) {
    offsets.set(t.id, running);
    if (!t.closing && visibleIds.has(t.id)) running += (heights[String(t.id)] ?? 0) + gap;
  }
  const stackHeight = open ? Math.max(0, running - gap) : frontHeight + Math.max(0, visible.length - 1) * 10;

  const regionLabel = hotkey ? `${label} (${hotkey})` : label;
  const style: CSSProperties = {
    position: inline ? "absolute" : "fixed",
    [vertical]: offset,
    ...(horizontal === "center" ? { left: "50%", transform: "translateX(-50%)" } : { [horizontal]: offset }),
  };

  return (
    <>
      <style href="ar-toaster" precedence="default">
        {css}
      </style>
      <section
        className={["ar-toaster", className].filter(Boolean).join(" ")}
        aria-label={regionLabel}
        tabIndex={-1}
        style={style}
        data-position={position}
      >
        <ol
          ref={listRef}
          className="ar-toaster__list"
          style={{ height: stackHeight }}
          data-open={open ? "" : undefined}
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
          onFocus={() => setFocused(true)}
          onBlur={(e) => {
            if (!listRef.current?.contains(e.relatedTarget as Node | null)) setFocused(false);
          }}
        >
          {ordered.map((t) => {
            const index = visible.findIndex((v) => v.id === t.id);
            return (
              <ToastItem
                key={t.id}
                t={t}
                index={index < 0 ? visibleToasts : index}
                open={open}
                offsetY={offsets.get(t.id) ?? 0}
                frontHeight={frontHeight}
                fromTop={fromTop}
                duration={duration}
                paused={open || pageHidden}
                hairline={hairline}
                closeButton={closeButton}
                hidden={!t.closing && index < 0}
                onHeight={onHeight}
                register={register}
              />
            );
          })}
        </ol>
      </section>
    </>
  );
}

const css = `
.ar-toaster {
  z-index: 1000;
  width: min(360px, calc(100vw - 32px));
  font-family: var(--aui-font, system-ui, sans-serif);
  outline: none;
}
.ar-toaster__list { position: relative; list-style: none; margin: 0; padding: 0; transition: height 200ms var(--aui-ease, ease); }
.ar-toaster[data-position^="top"] .ar-toast { top: 0; transform-origin: top center; }
.ar-toaster[data-position^="bottom"] .ar-toast { bottom: 0; transform-origin: bottom center; }
.ar-toast {
  position: absolute;
  left: 0;
  right: 0;
  box-sizing: border-box;
  overflow: hidden;
  border-radius: var(--aui-radius-lg, 6px);
  background: var(--aui-overlay, #fff);
  box-shadow: var(--aui-shadow-popover, 0 8px 24px rgba(0,0,0,.14));
  color: var(--aui-ink, #0f1419);
  font-size: 13px;
  touch-action: pan-y;
  transition: transform 200ms var(--aui-ease, ease), opacity 180ms ease, height 200ms var(--aui-ease, ease);
  animation: ar-toast-in 200ms var(--aui-ease, ease);
  outline: none;
}
.ar-toast[data-from="top"] { animation-name: ar-toast-in-top; }
.ar-toast:focus-visible { box-shadow: var(--aui-shadow-popover, 0 8px 24px rgba(0,0,0,.14)), 0 0 0 2px var(--aui-focus, #3d5a99); }
.ar-toast[data-stacked] .ar-toast__inner { opacity: 0; }
.ar-toast__inner { display: flex; align-items: flex-start; gap: 10px; padding: 12px 14px; transition: opacity 150ms ease; }
.ar-toast__icon { flex: none; display: inline-flex; margin-top: 1px; }
.ar-toast[data-type="success"] .ar-toast__icon { color: var(--aui-success, #277350); }
.ar-toast[data-type="error"] .ar-toast__icon { color: var(--aui-danger, #c23838); }
.ar-toast[data-type="info"] .ar-toast__icon { color: var(--aui-info, #3d5a99); }
.ar-toast[data-type="loading"] .ar-toast__icon { color: var(--aui-muted, #52606d); }
.ar-toast__text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.ar-toast__title { font-weight: 600; line-height: 18px; }
.ar-toast__desc { margin-top: 2px; color: var(--aui-muted, #52606d); line-height: 18px; }
.ar-toast__action {
  flex: none;
  align-self: center;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--aui-radius, 4px);
  background: var(--aui-primary, #101a38);
  color: var(--aui-on-primary, #fff);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.ar-toast__action:focus-visible, .ar-toast__close:focus-visible { outline: 2px solid var(--aui-focus, #3d5a99); outline-offset: 1px; }
.ar-toast__close {
  position: absolute;
  top: 6px;
  right: 6px;
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: var(--aui-radius-sm, 3px);
  background: var(--aui-subtle, #f4f6f8);
  color: var(--aui-muted, #52606d);
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease;
}
.ar-toast:hover .ar-toast__close, .ar-toast:focus-within .ar-toast__close { opacity: 1; }
@media (hover: none) { .ar-toast__close { opacity: 1; } }
.ar-toast__hair {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: currentColor;
  opacity: 0.35;
  transform-origin: left center;
  animation-name: ar-toast-hair;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}
.ar-toast__spin {
  display: inline-block;
  width: 14px;
  height: 14px;
  margin: 1px;
  border-radius: 50%;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  animation: ar-toast-spin 0.8s linear infinite;
}
@keyframes ar-toast-in { from { opacity: 0; translate: 0 12px; } }
@keyframes ar-toast-in-top { from { opacity: 0; translate: 0 -12px; } }
@keyframes ar-toast-hair { to { transform: scaleX(0); } }
@keyframes ar-toast-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .ar-toaster__list, .ar-toast, .ar-toast__inner { transition: none; animation: none; }
  .ar-toast__spin { animation-duration: 2.4s; }
}
`;
