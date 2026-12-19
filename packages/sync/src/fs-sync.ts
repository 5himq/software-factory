import { open, stat } from "node:fs/promises";

export type SyncFs = {
  open: typeof open;
  stat: typeof stat;
};

const UNSUPPORTED_DIR_FSYNC = new Set(["EPERM", "EINVAL", "EBADF", "EISDIR"]);
const READONLY_FILE_OPEN = new Set(["EACCES", "EROFS"]);

async function openForSync(path: string, isDir: boolean, fs: SyncFs) {
  if (isDir) return fs.open(path, "r");
  try {
    return await fs.open(path, "r+");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== undefined && READONLY_FILE_OPEN.has(code)) {
      return fs.open(path, "r");
    }
    throw error;
  }
}

/**
 * Flushes a file or directory to disk.
 * Regular files prefer `"r+"` because Windows requires write access for `FlushFileBuffers` (`fsync`),
 * falling back to `"r"` for read-only files on POSIX. Directory fsync is best-effort on platforms
 * and filesystems that disallow it (e.g. Windows).
 */
export async function syncPath(path: string, fs: SyncFs = { open, stat }): Promise<void> {
  const isDir = (await fs.stat(path)).isDirectory();
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await openForSync(path, isDir, fs);
    await handle.sync();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (isDir && code !== undefined && UNSUPPORTED_DIR_FSYNC.has(code)) {
      return;
    }
    throw error;
  } finally {
    await handle?.close();
  }
}
