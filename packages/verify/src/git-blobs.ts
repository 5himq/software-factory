/**
 * Reads many git blobs with one `git cat-file --batch` process, instead of one process per blob:
 * starting a process costs far more than reading a small file (#261).
 */
import { spawn } from "node:child_process";

const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

/** What a failed `execFile` gives: a `code`, so callers that hide git's own messages still do. */
function gitFailed(code: number | null): Error {
  return Object.assign(new Error("git cat-file --batch failed"), { code: code ?? "killed" });
}

/**
 * The contents of `blobs`, in the order given. Each is checked against the object id and size
 * `git ls-tree --long` reported; anything else (a missing object, another type, extra output)
 * throws.
 */
export async function readBlobs(
  gitDir: string,
  blobs: readonly { oid: string; size: number }[],
  options: { env: NodeJS.ProcessEnv; signal?: AbortSignal },
): Promise<Buffer[]> {
  if (blobs.length === 0) return [];
  // Standard input names objects one per line, so only a bare object id may go there.
  for (const { oid, size } of blobs)
    if (!OID.test(oid) || !Number.isSafeInteger(size) || size < 0)
      throw new Error("not a git blob entry");
  // Per record: "<oid> blob <size>\n", the bytes, "\n".
  const expected = blobs.reduce(
    (sum, b) => sum + b.oid.length + ` blob ${b.size}\n`.length + b.size + 1,
    0,
  );
  const out = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn("git", ["-C", gitDir, "cat-file", "--batch"], {
      env: options.env,
      stdio: ["pipe", "pipe", "ignore"],
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const chunks: Buffer[] = [];
    let received = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (received > expected) child.kill();
      else chunks.push(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 && received === expected
        ? resolve(Buffer.concat(chunks))
        : reject(gitFailed(code)),
    );
    // Git may exit before it has read everything (a missing object): the close handler reports it.
    child.stdin.on("error", () => {});
    child.stdin.end(`${blobs.map((b) => b.oid).join("\n")}\n`);
  });
  let at = 0;
  return blobs.map(({ oid, size }) => {
    const header = `${oid} blob ${size}\n`;
    const start = at + header.length;
    if (out.toString("latin1", at, start) !== header || out[start + size] !== 0x0a)
      throw new Error(`unexpected git object ${oid.slice(0, 12)}`);
    at = start + size + 1;
    return out.subarray(start, start + size);
  });
}
