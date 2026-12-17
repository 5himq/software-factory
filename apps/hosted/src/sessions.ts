import type { StoreTransaction } from "@agentrail/store";

export const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const maxSessions = 32;

interface SessionRecord {
  userId: string;
  until: number;
  createdAt?: number;
  lastSeenAt?: number;
  userAgent?: string;
  ip?: string;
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

// The credential records are authoritative, including sessions issued by older servers.
export async function listSessions(tx: StoreTransaction, userId: string, now: number) {
  if (!tx.entries) throw Error("The hosted catalog must support checkpoint enumeration");
  const sessions = [];
  for (const { key, value } of await tx.entries("checkpoint")) {
    if (!key.startsWith("session/")) continue;
    const record: SessionRecord | null = JSON.parse(value);
    if (record?.userId !== userId || record.until <= now) continue;
    const recordKey = key.slice("session/".length);
    const createdAt = record.createdAt ?? record.until - sessionLifetime;
    sessions.push({
      recordKey,
      id: recordKey.slice("sha256:".length, "sha256:".length + 32),
      createdAt,
      lastSeenAt: record.lastSeenAt ?? createdAt,
      userAgent: record.userAgent,
      ip: record.ip,
    });
  }
  return sessions.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}

// Run before inserting the new credential in the same transaction, including on timestamp ties.
export async function makeSessionRoom(tx: StoreTransaction, userId: string, now: number) {
  const sessions = await listSessions(tx, userId, now);
  for (const old of sessions.sort((a, b) => b.createdAt - a.createdAt).slice(maxSessions - 1))
    await tx.put("checkpoint", `session/${old.recordKey}`, "null");
}

export async function revokeSession(
  tx: StoreTransaction,
  userId: string,
  id: string,
  options: { activeRecordKey?: string | undefined } = {},
) {
  const sessions = await listSessions(tx, userId, Date.now());
  const target = sessions.find((entry) => entry.id === id);
  if (!target) return { found: false, wasActive: false };
  await tx.put("checkpoint", `session/${target.recordKey}`, "null");
  return { found: true, wasActive: target.recordKey === options.activeRecordKey };
}
