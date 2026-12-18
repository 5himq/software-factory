import assert from "node:assert/strict";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { nativeFiles, packTar, readTar } from "../src/archive.ts";
import { guestEnvironment, verifyCanary } from "../src/env.ts";
import { canonicalPath } from "../src/paths.ts";
import { memoryTree } from "./workspace-fixture.ts";

const bytes = Uint8Array.of(0, 255, 17);
const badPaths = [
  "/tmp/file",
  "C:/file",
  "C:foo",
  "C:\\file",
  "\\\\server\\share",
  "//server/share",
  "dir/../outside",
  "file:stream",
  "NUL",
  "prn.txt",
  "nested/COM9.log",
  "LPT1.dat",
  "AUX .txt",
  "COM¹.txt",
  "hello.",
  "hello ",
  "dir\\file",
];

describe("portable staging", () => {
  for (const path of badPaths) {
    it(`rejects ${path}`, async () => {
      expect(() => canonicalPath(path)).toThrow();
      const { files } = memoryTree();
      await expect(files.read(path)).rejects.toThrow();
    });
  }

  it("is idempotent and rejects traversal at any depth", () => {
    const segment = fc
      .stringMatching(/^[a-z]{1,12}$/)
      .filter((name) => !/^(con|prn|aux|nul)$/.test(name));
    fc.assert(
      fc.property(fc.array(segment, { minLength: 1, maxLength: 8 }), (parts) => {
        const path = parts.join("/");
        expect(canonicalPath(path)).toBe(path);
        expect(() => canonicalPath(`${path}/../leaf`)).toThrow();
      }),
    );
  });

  it("round-trips files and empty directories below a staging directory", async () => {
    const { files } = memoryTree();
    await files.putTar(
      "target",
      packTar([
        { path: "nested/é.txt", kind: "file", data: bytes },
        { path: "empty", kind: "directory" },
      ]),
    );
    expect([...(await files.read("target/nested/é.txt", 2))]).toEqual([0, 255]);
    expect(await files.list("target")).toEqual(["empty", "nested"]);
    const members = await readTar(files.getTar("target"));
    expect(members.map(({ path }) => path)).toEqual(["empty", "nested", "nested/é.txt"]);
  });

  it("rejects case and Unicode collisions including implicit parents before writing", async () => {
    const { files, nodes } = memoryTree();
    for (const [left, right] of [
      ["Dir/a", "dir/b"],
      ["é/a", "e\u0301/b"],
    ] as const) {
      const archive = packTar([
        { path: left, kind: "file", data: bytes },
        { path: right, kind: "file", data: bytes },
      ]);
      await expect(files.putTar(".", archive)).rejects.toThrow();
      expect(nodes.size).toBe(1);
    }
    await files.write("Dir/é", bytes);
    await expect(files.read("dir/é")).rejects.toThrow();
    await expect(files.read("Dir/É")).rejects.toThrow();
    nodes.set("Dir/e\u0301", { kind: "file", data: bytes });
    await expect(files.read("Dir/é")).rejects.toThrow();
  });

  for (const kind of ["symlink", "reparse", "hardlink"]) {
    it(`rejects ${kind} ancestors and leaves on open and extraction`, async () => {
      const { files, nodes } = memoryTree();
      nodes.set("link", { kind });
      await expect(files.read("link")).rejects.toThrow();
      await expect(files.read("link/file")).rejects.toThrow();
      await expect(
        files.putTar(".", packTar([{ path: "link/file", kind: "file", data: bytes }])),
      ).rejects.toThrow();
      await expect(files.write("link", bytes)).rejects.toThrow();
    });
  }

  it("requests exclusive creation when a file is absent from the directory listing", async () => {
    const { tree, nodes } = memoryTree();
    nodes.set("long-link-name", { kind: "reparse" });
    const files = nativeFiles((run) =>
      run({
        ...tree,
        async write(path, _data, createOnly) {
          // Short names may resolve on NTFS despite being absent from enumeration.
          if (path === "LONG-L~1" && createOnly) throw new Error("alias already exists");
        },
      }),
    );
    await expect(files.write("LONG-L~1", bytes)).rejects.toThrow();
    await expect(
      files.putTar(".", packTar([{ path: "LONG-L~1", kind: "file", data: bytes }])),
    ).rejects.toThrow();
  });

  it("rejects raw archive traversal and link headers", async () => {
    for (const [name, type] of [
      ...badPaths.map((path) => [path, "0"] as const),
      ["link", "2"],
      ["link", "1"],
      ["file", "x"],
    ] as const) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of packTar([{ path: "safe", kind: "directory" }])) chunks.push(chunk);
      assert(chunks[0]);
      const header = Buffer.from(chunks[0]);
      header.fill(0, 0, 100);
      header.write(name, 0);
      header.write(type, 156);
      header.fill(32, 148, 156);
      header.write(
        `${header
          .reduce((sum, byte) => sum + byte, 0)
          .toString(8)
          .padStart(6, "0")}\0 `,
        148,
      );
      async function* archive() {
        yield header;
        yield* chunks.slice(1);
      }
      await expect(readTar(archive())).rejects.toThrow();
    }
  });

  it("splits long USTAR paths across an earlier directory boundary when parent exceeds 155 bytes", async () => {
    const deepNested = `${"a".repeat(80)}/${"b".repeat(80)}/${"c".repeat(10)}`;
    const maxUstar = `${"p".repeat(155)}/${"n".repeat(100)}`;
    const utf8Path = `${"\u00e9".repeat(50)}/${"\u00e9".repeat(40)}/file.txt`;

    const members = await readTar(
      packTar([
        { path: deepNested, kind: "file", data: bytes },
        { path: maxUstar, kind: "file", data: bytes },
        { path: utf8Path, kind: "file", data: bytes },
      ]),
    );
    expect(members.map(({ path }) => path)).toEqual([deepNested, maxUstar, utf8Path]);

    const { files } = memoryTree();
    await files.putTar(".", packTar([{ path: deepNested, kind: "file", data: bytes }]));
    const roundTripped = await readTar(files.getTar("."));
    expect(roundTripped.find((m) => m.kind === "file")?.path).toBe(deepNested);
  });

  it("rejects paths that cannot fit USTAR prefix and name byte limits", async () => {
    const unsplittable = `${"a".repeat(80)}/${"b".repeat(80)}/${"c".repeat(30)}`;
    const tooLong = `${"a".repeat(156)}/${"b".repeat(100)}`;
    const singleLongSegment = "a".repeat(101);
    for (const path of [unsplittable, tooLong, singleLongSegment]) {
      const collect = async () => {
        for await (const _chunk of packTar([{ path, kind: "file", data: bytes }])) {
          // drain
        }
      };
      await expect(collect()).rejects.toThrow();
    }
  });
});

describe("guest environment", () => {
  it("allows only explicit guest settings", () => {
    const allowed = ["LANG", "CI", "WSLENV", "SSH_AUTH_SOCK", "GIT_CONFIG_GLOBAL", "PATH"];
    expect({
      ...guestEnvironment(allowed, {
        LANG: "C",
        CI: "true",
        WSLENV: "X",
        SSH_AUTH_SOCK: "socket",
        GIT_CONFIG_GLOBAL: "host",
        PATH: "host",
        HOME: "host",
        OTHER: "test-token-canary",
      }),
    }).toEqual({ LANG: "C", CI: "true" });
  });

  it("requires a definitive denial for every canary channel", async () => {
    for (const channel of ["env", "files", "credentialHelpers", "agentSockets"] as const) {
      const result = await verifyCanary(async (probe) =>
        probe === channel ? "visible" : "denied",
      );
      expect(result[channel]).toBe(false);
    }
    expect(
      await verifyCanary(async () => {
        throw new Error("probe unavailable");
      }),
    ).toEqual({
      env: false,
      files: false,
      credentialHelpers: false,
      agentSockets: false,
    });
  });
});
