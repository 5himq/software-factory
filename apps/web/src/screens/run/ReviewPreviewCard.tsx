import { TEAM_API_ROUTES } from "@agentrail/contracts";
import { useEffect, useState } from "react";
import { Section } from "../../components/bits.tsx";
import { Button } from "../../components/ui/button.tsx";
import { useNow } from "../../data/react.tsx";

export async function runRequest<T>(
  url: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch(url, {
    method,
    credentials: "same-origin",
    redirect: "error",
    ...(signal ? { signal } : {}),
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!r.ok) {
    if (r.status === 405 || r.status === 501) {
      throw Error("This feature is unavailable on this coordinator.");
    }
    const data = await r.json().catch(() => ({}));
    throw Error(
      typeof data.error === "string"
        ? data.error
        : "This feature is unavailable on this coordinator.",
    );
  }
  return r.status === 204 ? (undefined as T) : r.json();
}
type Review = {
  reviewId: string;
  state: string;
  headSha: string;
  artifactHash: string;
  expiresAt: number;
  requestedBy: { id: string };
  url?: string;
  reason?: string;
};
export function reviewOrigin(value?: string) {
  if (!value) return;
  try {
    const u = new URL(value);
    if (
      ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      u.pathname === "/" &&
      !u.search &&
      !u.hash
    )
      return u.origin;
  } catch {}
}
export function ReviewPreviewCard({
  runId,
  target,
  actor,
  steerer,
  canRequest = true,
}: {
  runId: string;
  target: { artifactHash: string; headSha: string };
  actor: string;
  steerer: boolean;
  canRequest?: boolean;
}) {
  const url = TEAM_API_ROUTES.runPreviews.replace(":id", encodeURIComponent(runId));
  const [reviews, setReviews] = useState<Review[]>([]),
    [supported, setSupported] = useState(true),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const now = useNow();
  useEffect(() => {
    const stop = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    async function read() {
      try {
        const data = await runRequest<{ reviews?: Review[] }>(url, undefined, "GET", stop.signal);
        if (stop.signal.aborted) return;
        if (!Array.isArray(data.reviews)) {
          setSupported(false);
          if (timer !== undefined) {
            clearInterval(timer);
            timer = undefined;
          }
          return;
        }
        setSupported(true);
        setReviews(data.reviews);
      } catch {
        if (!stop.signal.aborted) setError("Review previews are unavailable.");
      }
    }
    void read();
    timer = setInterval(read, 3000);
    return () => {
      stop.abort();
      if (timer !== undefined) clearInterval(timer);
    };
  }, [url]);
  const r = reviews.findLast(
    (x) => x.artifactHash === target.artifactHash && x.headSha === target.headSha,
  );
  const active = r && ["queued", "starting", "open"].includes(r.state) && r.expiresAt > now;
  const open = active && r?.state === "open" ? reviewOrigin(r.url) : undefined;
  async function change(stop: boolean) {
    setBusy(true);
    setError("");
    try {
      if (stop && r) {
        await runRequest(`${url}/${encodeURIComponent(r.reviewId)}`, undefined, "DELETE");
        setReviews((rows) =>
          rows.map((x) => (x.reviewId === r.reviewId ? { ...x, state: "closed" } : x)),
        );
      } else {
        const v = await runRequest<Review>(url, { ...target, key: crypto.randomUUID() });
        setReviews((rows) => [...rows.filter((x) => x.reviewId !== v.reviewId), v]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Preview request failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title="Review preview">
      <p>
        <code>{target.headSha.slice(0, 8)}</code>
        {r && (
          <>
            {" "}
            · {r.state}
            {r.reason && ` · ${r.reason}`}
          </>
        )}
      </p>
      {active && (
        <p>
          Expires{" "}
          <time dateTime={new Date(r.expiresAt).toISOString()}>
            {new Date(r.expiresAt).toLocaleTimeString()}
          </time>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {!supported ? (
        <p className="sf-muted">Review previews are not enabled on this coordinator.</p>
      ) : (
        <div className="sf-row-actions">
          {open && (
            <a href={open} target="_blank" rel="noopener noreferrer">
              Open preview
            </a>
          )}
          {active ? (
            (steerer || r.requestedBy.id === actor) && (
              <Button disabled={busy} onClick={() => change(true)}>
                Stop
              </Button>
            )
          ) : canRequest ? (
            <Button disabled={busy} onClick={() => change(false)}>
              Request preview
            </Button>
          ) : null}
        </div>
      )}
    </Section>
  );
}
