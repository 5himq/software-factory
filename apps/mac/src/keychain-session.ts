/**
 * Where the desktop keeps its credentials: the hosted session and the running daemon's token.
 * They used to sit in a plaintext `0600` file; now they are encrypted with a key the macOS
 * Keychain holds (Electron's `safeStorage`), or stored in the Keychain through `security`.
 *
 * Without working encryption nothing is written: the session then lasts as long as the app runs.
 *
 * Security invariant: no secret in a log line, an error message or a command line.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { type HostedSession, parseHostedSession } from "./hosted.ts";

export interface MacKeychainStore {
  readonly kind: "safe-storage" | "security-cli" | "memory";
  /** False when secrets can't be protected here; `set` then refuses. */
  available(): boolean;
  get(account: string): string | null;
  /** Returns whether the secret was stored. */
  set(account: string, secret: string): boolean;
  delete(account: string): void;
}

const ACCOUNT = /^[a-z][a-z0-9-]{0,63}$/;
const checkAccount = (account: string) => {
  if (!ACCOUNT.test(account)) throw new Error("invalid Keychain account name");
};

/** The part of Electron's `safeStorage` this needs. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(encrypted: Buffer): string;
  /** Linux only. `basic_text` is a fixed key, which protects nothing. */
  getSelectedStorageBackend?(): string;
}

/** Ciphertext files in `dir`, encrypted with the key `safeStorage` keeps in the Keychain. */
export function safeStorageStore(options: {
  safeStorage: SafeStorageLike;
  dir: string;
}): MacKeychainStore {
  const { safeStorage, dir } = options;
  const pathOf = (account: string) => {
    checkAccount(account);
    return join(dir, `${account}.bin`);
  };
  const available = () => {
    try {
      return (
        safeStorage.isEncryptionAvailable() &&
        safeStorage.getSelectedStorageBackend?.() !== "basic_text"
      );
    } catch {
      return false;
    }
  };
  return {
    kind: "safe-storage",
    available,
    get(account) {
      const path = pathOf(account);
      if (!available()) return null;
      try {
        return safeStorage.decryptString(readFileSync(path));
      } catch {
        return null;
      }
    },
    set(account, secret) {
      const path = pathOf(account);
      if (!available()) return false;
      const tmp = `${path}.tmp.${randomBytes(6).toString("hex")}`;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(tmp, safeStorage.encryptString(secret), { mode: 0o600, flag: "wx" });
        renameSync(tmp, path);
        return true;
      } catch {
        rmSync(tmp, { force: true });
        return false;
      }
    },
    delete(account) {
      rmSync(pathOf(account), { force: true });
    },
  };
}

export type SecurityRunner = (
  args: readonly string[],
  input?: string,
) => {
  code: number | null;
  stdout: string;
};

const runSecurity: SecurityRunner = (args, input) => {
  const r = spawnSync("/usr/bin/security", [...args], {
    encoding: "utf8",
    timeout: 15_000,
    ...(input === undefined ? {} : { input }),
  });
  return { code: r.status, stdout: r.stdout ?? "" };
};

/** `security -i` reads lines of at most 4095 bytes, so a long secret is stored in parts. */
const PART_CHARS = 3000;
const MAX_PARTS = 16;

/**
 * The login Keychain through `/usr/bin/security`, for a shell without `safeStorage`. Secrets go
 * in on standard input, since a command line is visible to every process. Any process running as
 * this user can read them back through `security` while the Keychain is unlocked.
 */
export function securityCliStore(options: {
  service: string;
  run?: SecurityRunner;
}): MacKeychainStore {
  const run = options.run ?? runSecurity;
  const { service } = options;
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(service)) throw new Error("invalid Keychain service name");
  const item = (account: string, part: number) => {
    checkAccount(account);
    return ["-s", service, "-a", `${account}.${part}`];
  };
  const remove = (account: string, from: number) => {
    for (let i = from; i < MAX_PARTS; i++)
      if (run(["delete-generic-password", ...item(account, i)]).code !== 0) return;
  };
  return {
    kind: "security-cli",
    available: () => run(["default-keychain"]).code === 0,
    get(account) {
      let encoded = "";
      for (let i = 0; i < MAX_PARTS; i++) {
        const r = run(["find-generic-password", ...item(account, i), "-w"]);
        if (r.code !== 0) break;
        // Each part says whether more follow, so a lost part isn't read as a short secret.
        const m = /^([+.])([A-Za-z0-9+/=]+)$/.exec(r.stdout.trim());
        if (!m) return null;
        encoded += m[2];
        if (m[1] === ".") return Buffer.from(encoded, "base64").toString("utf8");
      }
      return null;
    },
    set(account, secret) {
      const encoded = Buffer.from(secret, "utf8").toString("base64");
      const count = Math.ceil(encoded.length / PART_CHARS);
      if (count < 1 || count > MAX_PARTS) return false;
      for (let i = 0; i < count; i++) {
        const part = encoded.slice(i * PART_CHARS, (i + 1) * PART_CHARS);
        const value = `${i === count - 1 ? "." : "+"}${part}`;
        const line = ["add-generic-password", "-U", ...item(account, i), "-w", value].join(" ");
        if (run(["-i"], `${line}\n`).code !== 0) return false;
      }
      remove(account, count);
      return true;
    },
    delete: (account) => remove(account, 0),
  };
}

/** For tests and for a session that must not outlive the app. */
export function memoryStore(available = true): MacKeychainStore {
  const secrets = new Map<string, string>();
  return {
    kind: "memory",
    available: () => available,
    get: (account) => secrets.get(account) ?? null,
    set(account, secret) {
      if (available) secrets.set(account, secret);
      return available;
    },
    delete: (account) => void secrets.delete(account),
  };
}

/**
 * Overwrites a plaintext secret and removes it. On APFS and SSDs the old blocks can survive an
 * overwrite, and so can a backup, so a leaked file still calls for signing out. Returns false
 * when the file is still there.
 */
export function secureDelete(path: string): boolean {
  try {
    if (lstatSync(path).isFile()) {
      // Never through a symlink: it could point at someone else's file.
      const fd = openSync(path, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const { size } = fstatSync(fd);
        for (let at = 0; at < size; ) at += writeSync(fd, randomBytes(Math.min(size - at, 65_536)));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    // Not overwritten; removing it is still worth doing.
  }
  try {
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

const HOSTED_ACCOUNT = "hosted-session";

export type MigrationOutcome = "none" | "migrated" | "discarded" | "deferred";

/**
 * The hosted session, kept in the Keychain store. The plaintext file of earlier versions is
 * imported once, read back to be sure, and then destroyed.
 */
export function hostedSessionStore(options: { store: MacKeychainStore; legacyPath: string }) {
  const { store, legacyPath } = options;
  /** The only copy when secrets can't be stored here. */
  let memory: HostedSession | null = null;

  function readLegacy(): HostedSession | null | undefined {
    let text: string;
    try {
      text = readFileSync(legacyPath, "utf8");
    } catch {
      return undefined;
    }
    try {
      return parseHostedSession(JSON.parse(text));
    } catch {
      return null;
    }
  }

  function readStored(): HostedSession | null {
    const text = store.get(HOSTED_ACCOUNT);
    if (text === null) return null;
    try {
      return parseHostedSession(JSON.parse(text));
    } catch {
      return null;
    }
  }

  function save(session: HostedSession): boolean {
    return (
      store.available() &&
      store.set(HOSTED_ACCOUNT, JSON.stringify(session)) &&
      readStored()?.refreshToken === session.refreshToken
    );
  }

  return {
    /** Run once at launch, before `read`. */
    migrate(): MigrationOutcome {
      const legacy = readLegacy();
      if (legacy === undefined) return "none";
      // A session already in the Keychain is newer: the old file is a leftover.
      if (legacy === null || readStored()) {
        secureDelete(legacyPath);
        return "discarded";
      }
      if (save(legacy)) {
        secureDelete(legacyPath);
        return "migrated";
      }
      // Signing the person out would be worse than trying again at the next launch.
      memory = legacy;
      return "deferred";
    },
    read(expectedOrigin?: string): HostedSession | null {
      const session = memory ?? readStored();
      return session && (!expectedOrigin || session.origin === expectedOrigin) ? session : null;
    },
    /** Returns false when the session is only kept in memory. */
    write(session: HostedSession): boolean {
      const stored = save(session);
      memory = stored ? null : session;
      if (!stored) store.delete(HOSTED_ACCOUNT);
      // A refresh rotates the tokens, so what the old file holds is spent.
      secureDelete(legacyPath);
      return stored;
    },
    clear() {
      memory = null;
      store.delete(HOSTED_ACCOUNT);
      secureDelete(legacyPath);
    },
  };
}

export type HostedSessionStore = ReturnType<typeof hostedSessionStore>;
