import { SandboxError, type SandboxFiles } from "@agentrail/sandbox";
import {
  canonicalPath,
  createWorkspaceDirectory,
  pathKey,
  resolveWorkspacePath,
  type WithWorkspace,
  workspaceChildren,
  writeWorkspaceFile,
} from "./paths.ts";

const block = 512;
const archiveLimit = 64 * 1024 * 1024;
const memberLimit = 32_768;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export type ArchiveMember =
  | { path: string; kind: "file"; data: Uint8Array }
  | { path: string; kind: "directory" };

function invalid(): never {
  throw new SandboxError("invalid", "Unsupported or unsafe native workspace tar");
}

function textField(field: Buffer) {
  const end = field.indexOf(0);
  if (end !== -1 && field.subarray(end).some(Boolean)) invalid();
  return utf8.decode(end === -1 ? field : field.subarray(0, end));
}

function octal(field: Buffer) {
  const value = /^ *([0-7]+)[\0 ]*$/.exec(field.toString("latin1"))?.[1];
  if (!value) invalid();
  return Number.parseInt(value, 8);
}

function checksum(header: Buffer) {
  return header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0);
}

function archivePath(name: string, directory: boolean) {
  const path = name.replace(/^\.\//, "");
  if (directory && (name === "." || name === "./")) return ".";
  return canonicalPath(directory ? path.replace(/\/$/, "") : path);
}

function checkMembers(members: readonly ArchiveMember[]) {
  const seen = new Map<string, { path: string; kind: string; explicit: boolean }>();
  for (const member of members) {
    const parts = member.path.split("/");
    let path = "";
    for (const [index, part] of parts.entries()) {
      path = path ? `${path}/${part}` : part;
      const key = pathKey(path);
      const explicit = index === parts.length - 1;
      const kind = explicit ? member.kind : "directory";
      const prior = seen.get(key);
      if (prior && (prior.path !== path || prior.kind !== kind || (explicit && prior.explicit)))
        invalid();
      seen.set(key, { path, kind, explicit: explicit || (prior?.explicit ?? false) });
    }
  }
}

/** Read bounded USTAR/GNU regular-file and directory records. No metadata overrides or links. */
export async function readTar(chunks: AsyncIterable<Uint8Array>): Promise<ArchiveMember[]> {
  let buffer = Buffer.alloc(0);
  let size = 0;
  for await (const chunk of chunks) {
    const next = size + chunk.byteLength;
    if (next > archiveLimit) {
      throw new SandboxError("limit", "Native workspace tar is too large");
    }
    if (next > buffer.length) {
      const grown = Buffer.allocUnsafe(Math.min(archiveLimit, Math.max(next, buffer.length * 2)));
      buffer.copy(grown, 0, 0, size);
      buffer = grown;
    }
    buffer.set(chunk, size);
    size = next;
  }
  const tar = buffer.subarray(0, size);
  const members: ArchiveMember[] = [];
  const spellings: ArchiveMember[] = [];
  let root = false;
  for (let offset = 0; offset + 2 * block <= size; ) {
    const header = tar.subarray(offset, offset + block);
    if (!header.some(Boolean)) {
      if (tar.subarray(offset).some(Boolean) || size % block !== 0) invalid();
      checkMembers(spellings);
      return members;
    }
    if (members.length >= memberLimit || checksum(header) !== octal(header.subarray(148, 156)))
      invalid();
    const magic = header.subarray(257, 265).toString("latin1");
    if (magic !== "ustar\x0000" && magic !== "ustar  \x00") invalid();
    const basename = textField(header.subarray(0, 100));
    const prefix = magic === "ustar\x0000" ? textField(header.subarray(345, 500)) : "";
    const name = prefix ? `${prefix}/${basename}` : basename;
    const type = header[156];
    const directory = type === 53;
    if (!directory && type !== 48 && type !== 0) invalid();
    if (header.subarray(157, 257).some(Boolean)) invalid();
    const path = archivePath(name, directory);
    const length = octal(header.subarray(124, 136));
    const start = offset + block;
    offset = start + Math.ceil(length / block) * block;
    if (offset > size || (directory && length !== 0)) invalid();
    if (path === ".") {
      if (root) invalid();
      root = true;
      continue;
    }
    const member: ArchiveMember = directory
      ? { path, kind: "directory" }
      : { path, kind: "file", data: tar.subarray(start, start + length) };
    members.push(member);
    // Preserve original spelling for detecting distinct NFC/NFD entries.
    spellings.push({ ...member, path: name.replace(/^\.\//, "").replace(/\/$/, "") });
  }
  return invalid();
}

function splitUstarPath(path: string): { prefix: string; name: string } {
  const totalBytes = Buffer.byteLength(path);
  if (totalBytes <= 100) return { prefix: "", name: path };
  if (totalBytes > 256) invalid();
  // Pick the rightmost "/" whose prefix fits in 155 bytes so the remainder is minimized.
  let split = -1;
  for (let pos = path.indexOf("/"); pos !== -1; pos = path.indexOf("/", pos + 1)) {
    if (Buffer.byteLength(path.slice(0, pos)) <= 155) split = pos;
    else break;
  }
  if (split < 0) invalid();
  const prefix = path.slice(0, split);
  const name = path.slice(split + 1);
  if (!prefix || !name || Buffer.byteLength(prefix) > 155 || Buffer.byteLength(name) > 100)
    invalid();
  return { prefix, name };
}

export async function* packTar(members: Iterable<ArchiveMember>): AsyncIterable<Uint8Array> {
  let size = 2 * block;
  let count = 0;
  for (const member of members) {
    canonicalPath(member.path);
    const data = member.kind === "file" ? member.data : undefined;
    const length = data?.byteLength ?? 0;
    size += block + Math.ceil(length / block) * block;
    if (size > archiveLimit || ++count > memberLimit)
      throw new SandboxError("limit", "Native workspace tar is too large");

    const header = Buffer.alloc(block);
    const { prefix, name } = splitUstarPath(member.path);
    if (prefix) header.write(prefix, 345);
    header.write(name, 0);
    header.write(member.kind === "directory" ? "0000755\0" : "0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(`${length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("00000000000\0", 136);
    header.write(member.kind === "directory" ? "5" : "0", 156);
    header.write("ustar\x0000", 257);
    header.write(`${checksum(header).toString(8).padStart(6, "0")}\0 `, 148);
    yield header;
    if (data?.byteLength) yield data;
    if (length % block) yield Buffer.alloc(block - (length % block));
  }
  yield Buffer.alloc(2 * block);
}

function below(dir: string, name: string) {
  return dir === "." ? name : `${dir}/${name}`;
}

function directory(path: string) {
  return path === "." ? "." : canonicalPath(path);
}

export function nativeFiles(workspace: WithWorkspace): SandboxFiles {
  return {
    read: async (path, maxBytes) =>
      workspace(async (tree) => {
        if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) {
          throw new SandboxError("invalid", "Invalid workspace read limit");
        }
        return tree.read(await resolveWorkspacePath(tree, path, "file"), maxBytes);
      }),
    write: async (path, data) => workspace(async (tree) => writeWorkspaceFile(tree, path, data)),
    list: async (path = ".", maxBytes) =>
      workspace(async (tree) => {
        const dir = await resolveWorkspacePath(tree, path, "directory");
        const children = await workspaceChildren(tree, dir);
        const names = [...children.values()].map(({ name }) => name.normalize("NFC")).sort();
        if (maxBytes !== undefined && Buffer.byteLength(names.join("\n")) > maxBytes) {
          throw new SandboxError("limit", "Native workspace listing is too large");
        }
        return names;
      }),
    async putTar(path, chunks) {
      const dir = directory(path);
      const members = await readTar(chunks);
      await workspace(async (tree) => {
        await createWorkspaceDirectory(tree, dir);
        for (const member of members) {
          const target = below(dir, member.path);
          if (member.kind === "file") await writeWorkspaceFile(tree, target, member.data);
          else await createWorkspaceDirectory(tree, target);
        }
      });
    },
    async *getTar(path) {
      const members = await workspace(async (tree) => {
        const dir = await resolveWorkspacePath(tree, path, "directory");
        const result: ArchiveMember[] = [];
        let size = 2 * block;
        // Walk breadth-first to keep deeply nested trees off the call stack.
        const pending = [{ physical: dir, logical: "." }];
        for (const { physical, logical } of pending) {
          for (const { name, kind } of (await workspaceChildren(tree, physical)).values()) {
            if (kind !== "directory" && kind !== "file") invalid();
            const path = below(logical, name.normalize("NFC"));
            const target = below(physical, name);
            size += block;
            if (result.length >= memberLimit || size > archiveLimit) {
              throw new SandboxError("limit", "Native workspace tar is too large");
            }
            if (kind === "directory") {
              pending.push({ physical: target, logical: path });
              result.push({ path, kind });
            } else {
              const data = await tree.read(target, archiveLimit - size + 1);
              size += Math.ceil(data.byteLength / block) * block;
              if (size > archiveLimit)
                throw new SandboxError("limit", "Native workspace tar is too large");
              result.push({ path, kind, data });
            }
          }
        }
        return result.sort((left, right) =>
          left.path < right.path ? -1 : left.path === right.path ? 0 : 1,
        );
      });
      yield* packTar(members);
    },
  };
}
