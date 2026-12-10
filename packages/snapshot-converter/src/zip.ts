/**
 * Reads one entry of a zip archive on disk with Node's own zlib, without a zip library: the central directory at the
 * end names the entries, and the chosen one is streamed through inflateRaw. Stored and deflated entries only; zip64,
 * encrypted entries and other methods are refused. The cap counts the unpacked bytes; the entry's CRC-32 and size are
 * checked at its end, so a damaged or cut archive fails instead of giving part of a file.
 */

import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { crc32, createInflateRaw } from "node:zlib";

export interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_COMMENT = 0xffff;

/** The entries of the archive (files only, not directories). */
export async function zipEntries(path: string): Promise<ZipEntry[]> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const tailLength = Math.min(size, 22 + MAX_COMMENT);
    const tail = Buffer.alloc(tailLength);
    await file.read(tail, 0, tailLength, size - tailLength);
    let at = -1;
    for (let i = tailLength - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD) { at = i; break; }
    }
    if (at < 0) throw new Error("Not a zip archive (no end of central directory)");
    const count = tail.readUInt16LE(at + 10);
    const dirSize = tail.readUInt32LE(at + 12);
    const dirOffset = tail.readUInt32LE(at + 16);
    if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) throw new Error("A zip64 archive is not supported");
    if (dirOffset + dirSize > size) throw new Error("A broken zip archive (central directory outside the file)");
    const dir = Buffer.alloc(dirSize);
    await file.read(dir, 0, dirSize, dirOffset);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let n = 0; n < count; n++) {
      if (p + 46 > dir.length || dir.readUInt32LE(p) !== CENTRAL) throw new Error("A broken zip archive (central directory)");
      const nameLength = dir.readUInt16LE(p + 28);
      const extraLength = dir.readUInt16LE(p + 30);
      const commentLength = dir.readUInt16LE(p + 32);
      const entry: ZipEntry = {
        name: dir.toString("utf8", p + 46, p + 46 + nameLength),
        flags: dir.readUInt16LE(p + 8),
        method: dir.readUInt16LE(p + 10),
        crc: dir.readUInt32LE(p + 16),
        compressedSize: dir.readUInt32LE(p + 20),
        size: dir.readUInt32LE(p + 24),
        localHeaderOffset: dir.readUInt32LE(p + 42)
      };
      p += 46 + nameLength + extraLength + commentLength;
      if (entry.name.endsWith("/")) continue;
      if (entry.compressedSize === 0xffffffff || entry.size === 0xffffffff || entry.localHeaderOffset === 0xffffffff) {
        throw new Error("A zip64 archive is not supported");
      }
      entries.push(entry);
    }
    return entries;
  } finally {
    await file.close();
  }
}

/** macOS's resource forks (`__MACOSX/`, `._name`), which Finder and ditto add beside each file. */
const isAppleDouble = (name: string): boolean => name.startsWith("__MACOSX/") || /(^|\/)\._[^/]*$/.test(name);

/** The entry to read: the one named, or else the only entry whose name `known` accepts (macOS's resource forks aside). */
export function chooseEntry(entries: readonly ZipEntry[], known: (name: string) => boolean, wanted?: string): ZipEntry {
  if (wanted !== undefined) {
    const found = entries.find((e) => e.name === wanted);
    if (!found) throw new Error(`The archive has no entry ${JSON.stringify(wanted)}`);
    return found;
  }
  const candidates = entries.filter((e) => known(e.name) && !isAppleDouble(e.name));
  if (candidates.length === 1) return candidates[0]!;
  const names = entries.slice(0, 20).map((e) => e.name).join(", ") + (entries.length > 20 ? ", ..." : "");
  throw new Error(
    candidates.length === 0
      ? `The archive has no RDF file by its name (${names}); give --entry and --format`
      : `The archive has ${candidates.length} RDF files (${names}); give --entry`
  );
}

/** Passes the bytes on and fails at the end when their CRC-32 or count is not what the archive records. */
function verified(input: Readable, entry: ZipEntry): Readable {
  let crc = 0;
  let size = 0;
  const check = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      crc = crc32(chunk, crc);
      size += chunk.length;
      done(null, chunk);
    },
    flush(done) {
      done(crc >>> 0 === entry.crc >>> 0 && size === entry.size ? null : new Error(`The zip entry ${JSON.stringify(entry.name)} is damaged (CRC-32 or size does not match)`));
    }
  });
  input.on("error", (e) => check.destroy(e));
  check.on("close", () => { if (!input.readableEnded) input.destroy(); });
  return input.pipe(check);
}

/** The entry's bytes, unpacked and checked against the archive's CRC-32 and size. */
export async function openEntry(path: string, entry: ZipEntry, max: number): Promise<Readable> {
  if (entry.flags & 1) throw new Error("An encrypted zip entry is not supported");
  if (entry.method !== 0 && entry.method !== 8) throw new Error(`Zip compression method ${entry.method} is not supported`);
  if (entry.size > max) throw new Error(`The dump is larger than ${max} bytes`);
  const file = await open(path, "r");
  const local = Buffer.alloc(30);
  try {
    await file.read(local, 0, 30, entry.localHeaderOffset);
  } finally {
    await file.close();
  }
  if (local.readUInt32LE(0) !== LOCAL) throw new Error("A broken zip archive (local header)");
  const start = entry.localHeaderOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  if (entry.compressedSize === 0) return verified(Readable.from([]), entry); // an empty entry
  const raw = createReadStream(path, { start, end: start + entry.compressedSize - 1 });
  if (entry.method === 0) return verified(raw, entry);
  const inflate = createInflateRaw();
  raw.on("error", (e) => inflate.destroy(e));
  inflate.on("close", () => { if (!raw.readableEnded) raw.destroy(); });
  return verified(raw.pipe(inflate), entry);
}
