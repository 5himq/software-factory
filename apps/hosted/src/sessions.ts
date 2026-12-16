/**
 * Web sessions a user can see and revoke. Mobile already has the equivalent in device families
 * (`mobile-auth.ts: deviceFamilies`); until now the web had only the raw `session/<hash>`
 * records with no way for a user to enumerate their own tokens or to kill a stolen one short
 * of a password change.
 *
 * The cookie value (`nonce`) never leaves the browser that issued it. Each session is indexed
 * by `digest(nonce)` — the same hash the auth check already uses — so revocation can erase the
 * record without ever seeing the raw cookie. The user-facing id is the first 32 hex chars of
 * that digest: a random 128-bit label, not the token itself.
 */
import type { StoreTransaction } from "@agentrail/store";
import { digest } from "./storage.ts";

const INDEX_KEY = "session-index";
const MAX_SESSIONS_PER_USER = 32;

export interface WebSession {
  /** Opaque 128-bit label a user names in `DELETE /sessions/<id>`. */
  readonly id: string;
  readonly createdAt: number;
  readonly lastSeenAt: number;
  /** The `sha256:` form, kept for revocation. Never returned to the user. */
  readonly recordKey: string;
  /** Best effort — the browser's `User-Agent`, trimmed and bounded. */
  readonly userAgent?: string;
  /** Best effort — the request's client IP. Not every hoster passes a usable one. */
  readonly ip?: string;
}

interface IndexEntry {
  id: string;
  recordKey: string;
  createdAt: number;
  lastSeenAt: number;
  until: number;
  userAgent?: string | undefined;
  ip?: string | undefined;
}

type Index = Record<string, IndexEntry[]>;

async function readIndex(tx: StoreTransaction): Promise<Index> {
  const raw = await tx.get("checkpoint", INDEX_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as Index) : {};
  } catch {
    return {};
  }
}

function writeIndex(tx: StoreTransaction, index: Index): Promise<void> {
  // Drop empty arrays so the index stays small as users log out.
  for (const [k, v] of Object.entries(index)) if (v.length === 0) delete index[k];
  return tx.put("checkpoint", INDEX_KEY, JSON.stringify(index));
}

function compact(entries: IndexEntry[], now: number): IndexEntry[] {
  const live = entries.filter((e) => e.until > now);
  // Drop the oldest first when the list overflows. The newest sessions are the ones the user is
  // most likely to recognise and to need.
  if (live.length <= MAX_SESSIONS_PER_USER) return live;
  live.sort((a, b) => b.createdAt - a.createdAt);
  return live.slice(0, MAX_SESSIONS_PER_USER);
}

/**
 * Trim a User-Agent string before storing it. Browsers routinely send 300+ characters, which is
 * noise for display and which no listing needs to carry verbatim. Control characters are
 * dropped so a crafted header can't break a later log line.
 */
export function cleanUserAgent(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a control character in a UA header is exactly what this strips.
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (cleaned === "") return undefined;
  return cleaned.length > 200 ? `${cleaned.slice(0, 200)}…` : cleaned;
}

/** Records a newly issued session and returns its public id. */
export async function recordSession(
  tx: StoreTransaction,
  userId: string,
  nonce: string,
  until: number,
  options: { now: number; userAgent?: string | undefined; ip?: string | undefined },
): Promise<string> {
  const recordKey = digest(nonce);
  const id = recordKey.replace(/^sha256:/, "").slice(0, 32);
  const index = await readIndex(tx);
  const entries = compact(index[userId] ?? [], options.now);
  entries.push({
    id,
    recordKey,
    createdAt: options.now,
    lastSeenAt: options.now,
    until,
    userAgent: cleanUserAgent(options.userAgent),
    ip: options.ip,
  });
  index[userId] = compact(entries, options.now);
  await writeIndex(tx, index);
  return id;
}

/** The sessions a user still has. Expired entries are filtered out. */
export async function listSessions(
  tx: StoreTransaction,
  userId: string,
  now: number,
): Promise<WebSession[]> {
  const index = await readIndex(tx);
  const entries = (index[userId] ?? []).filter((e) => e.until > now);
  return entries
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .map((e) => ({
      id: e.id,
      createdAt: e.createdAt,
      lastSeenAt: e.lastSeenAt,
      recordKey: e.recordKey,
      ...(e.userAgent === undefined ? {} : { userAgent: e.userAgent }),
      ...(e.ip === undefined ? {} : { ip: e.ip }),
    }));
}

/**
 * Revokes a session by its public id. Returns the result so the caller can distinguish the two
 * outcomes that matter: an unknown id (a 404 on an honest client is a typo; a stale index entry
 * is quietly swept) and a success that also tells the caller whether the revoked session was
 * the active one (so the caller can clear the current cookie).
 */
export async function revokeSession(
  tx: StoreTransaction,
  userId: string,
  id: string,
  options: { activeRecordKey?: string | undefined } = {},
): Promise<{ found: boolean; wasActive: boolean }> {
  const index = await readIndex(tx);
  const entries = index[userId] ?? [];
  const target = entries.find((e) => e.id === id);
  if (!target) return { found: false, wasActive: false };
  index[userId] = entries.filter((e) => e !== target);
  await tx.put("checkpoint", `session/${target.recordKey}`, "null");
  await writeIndex(tx, index);
  return { found: true, wasActive: options.activeRecordKey === target.recordKey };
}

/**
 * Removes a session's index entry when its token is burned in place (logout, login rotation).
 * The `session/<hash>` record is already overwritten by the caller.
 */
export async function forgetSession(
  tx: StoreTransaction,
  userId: string,
  nonce: string,
): Promise<void> {
  const recordKey = digest(nonce);
  const index = await readIndex(tx);
  const entries = index[userId];
  if (!entries) return;
  const next = entries.filter((e) => e.recordKey !== recordKey);
  if (next.length === entries.length) return;
  index[userId] = next;
  await writeIndex(tx, index);
}
