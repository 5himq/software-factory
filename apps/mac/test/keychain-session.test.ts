import {
  existsSync,
  linkSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type HostedSession, writeHostedSession } from "../src/hosted.ts";
import {
  hostedSessionStore,
  memoryStore,
  type SafeStorageLike,
  type SecurityRunner,
  safeStorageStore,
  secureDelete,
  securityCliStore,
} from "../src/keychain-session.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sf-keychain-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const session = (n = 1): HostedSession => ({
  origin: "https://app.agentrail.co",
  deviceId: "mac_0123456789abcdef",
  deviceSessionId: "ds_1",
  accessToken: `test-token-access-${n}`,
  refreshToken: `test-token-refresh-${n}`,
  expiresAt: "2026-12-16T12:00:00.000Z",
  user: { id: "u_1", email: "dev@example.test", name: "Dev", createdAt: "2026-01-01T00:00:00Z" },
  workspaceId: "ws_1",
  workspaces: [{ id: "ws_1", name: "Acme", slug: "acme", role: "admin" }],
});

/** Reversible, and unlike the input, so a test can tell ciphertext from plaintext. */
const fakeSafeStorage = (over: Partial<SafeStorageLike> = {}): SafeStorageLike => ({
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(text, "utf8").map((b) => b ^ 0x5a) as Buffer,
  decryptString: (data) => Buffer.from(data.map((b) => b ^ 0x5a)).toString("utf8"),
  ...over,
});

describe("safeStorageStore", () => {
  it("keeps only ciphertext on disk, in a 0600 file", () => {
    const store = safeStorageStore({ safeStorage: fakeSafeStorage(), dir: join(dir, "secrets") });
    expect(store.get("daemon")).toBeNull();
    expect(store.set("daemon", "test-token-secret")).toBe(true);
    expect(store.get("daemon")).toBe("test-token-secret");
    const [file] = readdirSync(join(dir, "secrets"));
    const path = join(dir, "secrets", file as string);
    expect(readdirSync(join(dir, "secrets"))).toEqual(["daemon.bin"]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path).includes("test-token")).toBe(false);
    store.delete("daemon");
    expect(store.get("daemon")).toBeNull();
  });

  it("writes nothing when encryption is missing or only obfuscation", () => {
    for (const safeStorage of [
      fakeSafeStorage({ isEncryptionAvailable: () => false }),
      fakeSafeStorage({ getSelectedStorageBackend: () => "basic_text" }),
    ]) {
      const store = safeStorageStore({ safeStorage, dir: join(dir, "secrets") });
      expect(store.available()).toBe(false);
      expect(store.set("daemon", "test-token-secret")).toBe(false);
      expect(existsSync(join(dir, "secrets"))).toBe(false);
    }
  });

  it("treats an undecryptable file as no secret", () => {
    const store = safeStorageStore({
      safeStorage: fakeSafeStorage({
        decryptString: () => {
          throw new Error("wrong key");
        },
      }),
      dir,
    });
    store.set("daemon", "test-token-secret");
    expect(store.get("daemon")).toBeNull();
  });

  it("refuses an account name that could leave its directory", () => {
    const store = safeStorageStore({ safeStorage: fakeSafeStorage(), dir });
    expect(() => store.set("../x", "s")).toThrow();
  });
});

describe("securityCliStore", () => {
  function fakeSecurity() {
    const items = new Map<string, string>();
    const argv: string[] = [];
    const run: SecurityRunner = (args, input) => {
      argv.push(args.join(" "));
      const words = args[0] === "-i" ? (input ?? "").trim().split(" ") : [...args];
      const at = (flag: string) => words[words.indexOf(flag) + 1] ?? "";
      const key = `${at("-s")}/${at("-a")}`;
      switch (words[0]) {
        case "add-generic-password":
          items.set(key, at("-w"));
          return { code: 0, stdout: "" };
        case "find-generic-password":
          return items.has(key)
            ? { code: 0, stdout: `${items.get(key)}\n` }
            : { code: 44, stdout: "" };
        case "delete-generic-password":
          return { code: items.delete(key) ? 0 : 44, stdout: "" };
        default:
          return { code: 0, stdout: "" };
      }
    };
    return { run, items, argv };
  }

  it("stores a long secret in parts and never puts it on a command line", () => {
    const { run, items, argv } = fakeSecurity();
    const store = securityCliStore({ service: "co.agentrail.factory", run });
    const secret = `test-token-${"é".repeat(5000)}`;
    expect(store.set("hosted-session", secret)).toBe(true);
    expect(items.size).toBeGreaterThan(1);
    expect(store.get("hosted-session")).toBe(secret);
    for (const part of items.values()) expect(argv.join("\n")).not.toContain(part);
    // A shorter one leaves no parts of the longer one behind.
    expect(store.set("hosted-session", "test-token-short")).toBe(true);
    expect(items.size).toBe(1);
    expect(store.get("hosted-session")).toBe("test-token-short");
    store.delete("hosted-session");
    expect(items.size).toBe(0);
  });

  it("reads a secret with a missing part as no secret", () => {
    const { run, items } = fakeSecurity();
    const store = securityCliStore({ service: "co.agentrail.factory", run });
    store.set("hosted-session", "x".repeat(9000));
    items.delete("co.agentrail.factory/hosted-session.2");
    expect(store.get("hosted-session")).toBeNull();
  });
});

describe("hostedSessionStore", () => {
  const legacyPath = () => join(dir, "hosted-session.json");

  it("imports the plaintext file once and destroys it", () => {
    writeHostedSession(legacyPath(), session());
    const store = memoryStore();
    const hosted = hostedSessionStore({ store, legacyPath: legacyPath() });
    expect(hosted.migrate()).toBe("migrated");
    expect(existsSync(legacyPath())).toBe(false);
    expect(hosted.read()).toEqual(session());
    expect(hosted.migrate()).toBe("none");
    // A later launch reads it from the Keychain.
    expect(hostedSessionStore({ store, legacyPath: legacyPath() }).read()).toEqual(session());
  });

  it("prefers the session already in the Keychain over a leftover file", () => {
    const store = memoryStore();
    hostedSessionStore({ store, legacyPath: legacyPath() }).write(session(2));
    writeHostedSession(legacyPath(), session(1));
    const hosted = hostedSessionStore({ store, legacyPath: legacyPath() });
    expect(hosted.migrate()).toBe("discarded");
    expect(existsSync(legacyPath())).toBe(false);
    expect(hosted.read()?.accessToken).toBe("test-token-access-2");
  });

  it("destroys a file it can't use, since it can still hold a token", () => {
    writeFileSync(legacyPath(), '{"accessToken":"test-token-broken"');
    const hosted = hostedSessionStore({ store: memoryStore(), legacyPath: legacyPath() });
    expect(hosted.migrate()).toBe("discarded");
    expect(existsSync(legacyPath())).toBe(false);
    expect(hosted.read()).toBeNull();
  });

  it("keeps the person signed in, and writes no plaintext, when there is no Keychain", () => {
    writeHostedSession(legacyPath(), session(1));
    const hosted = hostedSessionStore({ store: memoryStore(false), legacyPath: legacyPath() });
    expect(hosted.migrate()).toBe("deferred");
    expect(existsSync(legacyPath())).toBe(true);
    expect(hosted.read()).toEqual(session(1));
    // The next refresh spends the old token, so the file goes and the new one stays in memory.
    expect(hosted.write(session(2))).toBe(false);
    expect(existsSync(legacyPath())).toBe(false);
    expect(hosted.read()).toEqual(session(2));
  });

  it("reads only the session for the expected server, and clears everything", () => {
    const store = memoryStore();
    const hosted = hostedSessionStore({ store, legacyPath: legacyPath() });
    expect(hosted.write(session())).toBe(true);
    expect(hosted.read("https://app.agentrail.co")).toEqual(session());
    expect(hosted.read("https://other.example.test")).toBeNull();
    hosted.clear();
    expect(hosted.read()).toBeNull();
    expect(store.get("hosted-session")).toBeNull();
  });
});

describe("secureDelete", () => {
  it("overwrites the contents before it removes the name", () => {
    const path = join(dir, "secret");
    const copy = join(dir, "same-file");
    writeFileSync(path, "test-token-plaintext");
    // A second name for the same file shows what is left of its contents.
    linkSync(path, copy);
    expect(secureDelete(path)).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(copy).includes("test-token")).toBe(false);
  });

  it("removes a symlink without touching what it points to", () => {
    const target = join(dir, "target");
    writeFileSync(target, "keep me");
    symlinkSync(target, join(dir, "link"));
    expect(secureDelete(join(dir, "link"))).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("keep me");
    expect(secureDelete(join(dir, "missing"))).toBe(true);
  });
});
