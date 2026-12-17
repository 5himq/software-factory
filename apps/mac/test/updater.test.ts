import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  compareVersions,
  createUpdater,
  type ReleaseManifest,
  type UpdaterOptions,
  type UpdaterState,
} from "../src/updater.ts";

const keys = generateKeyPairSync("ed25519");
const otherKeys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }) as string;
const MANIFEST_URL = "https://get.example.test/desktop.json";
const archive = new TextEncoder().encode("the new app ".repeat(500));

const release = (over: Partial<ReleaseManifest> = {}): ReleaseManifest => ({
  version: "1.3.0",
  url: "https://get.example.test/desktop-1.3.0.zip",
  sha256: createHash("sha256").update(archive).digest("hex"),
  size: archive.byteLength,
  ...over,
});

const signed = (manifest: unknown, key = keys.privateKey) => {
  const text = JSON.stringify(manifest);
  const signature = sign(null, Buffer.from(text, "utf8"), key).toString("base64");
  return JSON.stringify({ manifest: text, signature });
};

function setup(over: Partial<UpdaterOptions> & { body?: string; archive?: Uint8Array } = {}) {
  const events: string[] = [];
  const states: UpdaterState[] = [];
  const requested: string[] = [];
  let body = over.body ?? signed(release());
  const updater = createUpdater({
    currentVersion: "1.2.0",
    manifestUrl: MANIFEST_URL,
    publicKey,
    fetch: async (url) => {
      requested.push(url);
      return new Response(url === MANIFEST_URL ? body : (over.archive ?? archive));
    },
    stage: async () => ({
      write: async () => {},
      commit: async () => {
        events.push("commit");
        return "/staging/update.zip";
      },
      discard: async () => void events.push("discard"),
    }),
    activeSessions: () => 0,
    daemonPersists: () => true,
    install: async (path) => void events.push(`install ${path}`),
    onState: (s) => states.push(s),
    ...over,
  });
  return {
    updater,
    events,
    states,
    requested,
    setBody: (next: string) => {
      body = next;
    },
  };
}

describe("checking for an update", () => {
  it("downloads, checks and stages a newer signed release", async () => {
    const { updater, events, states } = setup({ body: signed(release({ notes: "Faster" })) });
    expect(await updater.check()).toEqual({ state: "ready", version: "1.3.0", notes: "Faster" });
    expect(events).toEqual(["commit"]);
    expect(states.map((s) => s.state)).toEqual(
      expect.arrayContaining(["checking", "downloading", "ready"]),
    );
  });

  it("never goes to the same version or back to an older one", async () => {
    for (const version of ["1.2.0", "1.1.9", "1.2.0-beta.1"]) {
      const { updater, requested } = setup({ body: signed(release({ version })) });
      expect(await updater.check()).toEqual({ state: "up-to-date" });
      expect(requested).toEqual([MANIFEST_URL]);
    }
  });

  it("refuses a release that isn't signed with the release key", async () => {
    const tampered = JSON.parse(signed(release())) as { manifest: string };
    tampered.manifest = tampered.manifest.replace("desktop-1.3.0", "evil");
    for (const body of [
      signed(release(), otherKeys.privateKey),
      JSON.stringify(tampered),
      JSON.stringify(release()),
      "not json",
      signed(null),
    ]) {
      const { updater, requested } = setup({ body });
      expect((await updater.check()).state, body.slice(0, 40)).toBe("error");
      expect(requested).toEqual([MANIFEST_URL]);
    }
  });

  it("refuses a manifest with an insecure URL or a malformed field", async () => {
    for (const bad of [
      { url: "http://get.example.test/x.zip" },
      { sha256: "abc" },
      { size: 0 },
      { size: 1e13 },
      { version: "v1.3" },
    ]) {
      const { updater } = setup({ body: signed(release(bad)) });
      expect((await updater.check()).state, JSON.stringify(bad)).toBe("error");
    }
  });

  it("discards a download that is wrong, short or too long", async () => {
    const wrong = archive.slice();
    wrong[0] = 0;
    for (const bytes of [wrong, archive.slice(1), new Uint8Array(archive.byteLength + 1)]) {
      const { updater, events } = setup({ archive: bytes });
      expect((await updater.check()).state).toBe("error");
      expect(events).toEqual(["discard"]);
      expect(await updater.restart()).toEqual({ ok: false, error: "no update is ready" });
    }
  });

  it("is off without a release key or over plain HTTP", async () => {
    const noKey = setup({ publicKey: undefined });
    expect((await noKey.updater.check()).state).toBe("disabled");
    const http = setup({ manifestUrl: "http://get.example.test/desktop.json" });
    expect((await http.updater.check()).state).toBe("disabled");
    expect([...noKey.requested, ...http.requested]).toEqual([]);
  });

  it("shares one check between callers and keeps a staged update through a failed one", async () => {
    const { updater, events, setBody } = setup();
    await Promise.all([updater.check(), updater.check()]);
    expect(events).toEqual(["commit"]);
    setBody("not json");
    expect((await updater.check()).state).toBe("ready");
  });
});

describe("restarting into the update", () => {
  it("restarts at once when nothing is running", async () => {
    const { updater, events } = setup();
    await updater.check();
    expect(await updater.restart()).toEqual({ ok: true });
    expect(events.at(-1)).toBe("install /staging/update.zip");
    expect(updater.state).toEqual({ state: "installing", version: "1.3.0" });
  });

  it("asks first while sessions run, and says whether they survive", async () => {
    for (const survive of [true, false]) {
      const { updater, events } = setup({ activeSessions: () => 2, daemonPersists: () => survive });
      await updater.check();
      expect(await updater.restart()).toEqual({
        ok: false,
        needsConfirmation: true,
        activeSessions: 2,
        sessionsSurvive: survive,
      });
      expect(events).toEqual(["commit"]);
      expect(await updater.restart({ confirmed: true })).toEqual({ ok: true });
    }
  });

  it("can be tried again when installing fails", async () => {
    const { updater } = setup({
      install: async () => {
        throw new Error("no permission for /Applications");
      },
    });
    await updater.check();
    expect((await updater.restart()).ok).toBe(false);
    expect(updater.state.state).toBe("ready");
  });
});

describe("compareVersions", () => {
  it("follows semantic versioning", () => {
    const order = [
      "0.9.9",
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-alpha.beta",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0",
      "1.0.1",
      "1.10.0",
    ];
    for (const [i, a] of order.entries())
      for (const [j, b] of order.entries())
        expect(compareVersions(a, b), `${a} ${b}`).toBe(Math.sign(i - j));
    expect(compareVersions("1.0", "1.0.0")).toBeUndefined();
  });
});
