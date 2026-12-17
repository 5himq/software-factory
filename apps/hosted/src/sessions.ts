import type { StoreTransaction } from "@agentrail/store";
import type { HostedDirectory } from "./scim.ts";
import { digest } from "./storage.ts";

export const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const maxSessions = 32;

export interface SessionRecord {
  userId: string;
  until: number;
  generation?: string;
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
export async function listSessions(
  tx: StoreTransaction,
  userId: string,
  now: number,
  directory?: HostedDirectory,
) {
  if (!tx.webSessions) throw Error("Hosted catalog requires the session lookup");
  const sessions = [];
  for (const { key, value } of await tx.webSessions(userId, now)) {
    const record: SessionRecord | null = JSON.parse(value);
    if (
      record?.userId !== userId ||
      record.until <= now ||
      (directory && !directory.eligible(userId, record.generation))
    )
      continue;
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
export async function makeSessionRoom(
  tx: StoreTransaction,
  userId: string,
  now: number,
  directory?: HostedDirectory,
) {
  const sessions = await listSessions(tx, userId, now, directory);
  for (const old of sessions.sort((a, b) => b.createdAt - a.createdAt).slice(maxSessions - 1))
    await tx.put("checkpoint", `session/${old.recordKey}`, "null");
}

/**
 * Revoke every credential the caller presented that this account owns. Clearing the cookies says
 * the browser is signed out of both names, so both nonces behind them have to be invalidated:
 * otherwise a copy of the name that was merely dropped stays usable until it expires. A nonce
 * owned by another account is left alone — the caller is not entitled to revoke it.
 */
export async function revokePresented(
  tx: StoreTransaction,
  userId: string,
  tokens: readonly string[],
) {
  const revoked: string[] = [];
  for (const token of tokens) {
    const key = `session/${digest(token)}`;
    const record: SessionRecord | null = JSON.parse((await tx.get("checkpoint", key)) ?? "null");
    if (record?.userId !== userId) continue;
    await tx.put("checkpoint", key, "null");
    revoked.push(key);
  }
  return revoked;
}

export async function revokeSession(
  tx: StoreTransaction,
  userId: string,
  id: string,
  options: { activeRecordKey?: string | undefined; directory?: HostedDirectory | undefined } = {},
) {
  const sessions = await listSessions(tx, userId, Date.now(), options.directory);
  const target = sessions.find((entry) => entry.id === id);
  if (!target) return { found: false, wasActive: false };
  await tx.put("checkpoint", `session/${target.recordKey}`, "null");
  return { found: true, wasActive: target.recordKey === options.activeRecordKey };
}
