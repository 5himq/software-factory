import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type SyncFs, syncPath } from "../src/fs-sync.ts";

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

describe("syncPath", () => {
  it("syncs a real file and directory on disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sf-fs-sync-"));
    try {
      const file = join(dir, "data.txt");
      await writeFile(file, "hello");
      await expect(syncPath(file)).resolves.toBeUndefined();
      await expect(syncPath(dir)).resolves.toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  for (const code of ["EPERM", "EINVAL", "EBADF", "EISDIR"]) {
    it(`ignores unsupported ${code} when syncing a directory and closes the handle`, async () => {
      const close = vi.fn(async () => {});
      const sync = vi.fn(async () => {
        throw errnoError(code);
      });
      const open = vi.fn(async () => ({ sync, close })) as unknown as SyncFs["open"];
      const stat = vi.fn(async () => ({
        isDirectory: () => true,
      })) as unknown as SyncFs["stat"];

      await expect(syncPath("/some/dir", { open, stat })).resolves.toBeUndefined();
      expect(open).toHaveBeenCalledWith("/some/dir", "r");
      expect(close).toHaveBeenCalledTimes(1);
    });
  }

  it("rethrows non-unsupported directory sync errors such as EIO", async () => {
    const close = vi.fn(async () => {});
    const sync = vi.fn(async () => {
      throw errnoError("EIO");
    });
    const open = vi.fn(async () => ({ sync, close })) as unknown as SyncFs["open"];
    const stat = vi.fn(async () => ({
      isDirectory: () => true,
    })) as unknown as SyncFs["stat"];

    await expect(syncPath("/some/dir", { open, stat })).rejects.toThrow("EIO");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("rethrows EPERM when syncing a regular file", async () => {
    const close = vi.fn(async () => {});
    const sync = vi.fn(async () => {
      throw errnoError("EPERM");
    });
    const open = vi.fn(async () => ({ sync, close })) as unknown as SyncFs["open"];
    const stat = vi.fn(async () => ({
      isDirectory: () => false,
    })) as unknown as SyncFs["stat"];

    await expect(syncPath("/some/file", { open, stat })).rejects.toThrow("EPERM");
    expect(open).toHaveBeenCalledWith("/some/file", "r+");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("falls back to read-only open when opening a regular file with r+ fails with EACCES", async () => {
    const close = vi.fn(async () => {});
    const sync = vi.fn(async () => {});
    const open = vi.fn(async (_path: string, flags?: string) => {
      if (flags === "r+") throw errnoError("EACCES");
      return { sync, close };
    }) as unknown as SyncFs["open"];
    const stat = vi.fn(async () => ({
      isDirectory: () => false,
    })) as unknown as SyncFs["stat"];

    await expect(syncPath("/readonly/file", { open, stat })).resolves.toBeUndefined();
    expect(open).toHaveBeenNthCalledWith(1, "/readonly/file", "r+");
    expect(open).toHaveBeenNthCalledWith(2, "/readonly/file", "r");
    expect(sync).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
