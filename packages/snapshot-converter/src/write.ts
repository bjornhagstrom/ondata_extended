/** Writes the snapshot and the file beside it so that a reader never sees half a file: a temporary name, then rename. */

import { createWriteStream } from "node:fs";
import { access, readFile, rename, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import type { SchemeFacts, SnapshotLine } from "./collect.js";
import type { Validators } from "./source.js";

/** The file beside the snapshot (`<snapshot>.meta.json`): where it came from, when, and on what terms. */
export interface SnapshotMeta {
  source: string;
  /** The zip entry read, when the source was an archive. */
  entry?: string;
  fetchedAt: string;
  sourceEtag?: string;
  sourceLastModified?: string;
  scheme?: SchemeFacts;
  /** The licence the operator states, when the data names none or a different one must be shown. */
  license?: string;
  attribution?: string;
  languages: string[];
  counts: Record<string, number>;
  converter: string;
  /** What the run was asked to do; a later run with other options asks for the whole file again. */
  options: RunOptions;
}

/** The options that shape the files; equal options and an unchanged source give equal files. */
export interface RunOptions {
  source: string;
  entry?: string;
  format?: string;
  scheme?: string;
  languages: string[];
  license?: string;
  attribution?: string;
}

const sameOptions = (a: unknown, b: RunOptions): boolean => JSON.stringify(a) === JSON.stringify(b);

export const metaPathOf = (out: string): string => `${out}.meta.json`;

/**
 * The validators of the last run, if its files are there and it was made by this converter with the same options;
 * otherwise none, so the whole file is asked for and written anew.
 */
export async function previousValidators(out: string, options: RunOptions, converter: string): Promise<Validators> {
  try {
    const meta = JSON.parse(await readFile(metaPathOf(out), "utf8")) as Partial<SnapshotMeta>;
    if (meta.converter !== converter || !sameOptions(meta.options, options)) return {};
    await access(out); // the snapshot itself must exist too
    return {
      ...(typeof meta.sourceEtag === "string" ? { etag: meta.sourceEtag } : {}),
      ...(typeof meta.sourceLastModified === "string" ? { lastModified: meta.sourceLastModified } : {})
    };
  } catch {
    return {};
  }
}

async function atomically(path: string, write: (tmp: string) => Promise<void>): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}`;
  try {
    await write(tmp);
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** The snapshot first, then its meta file (a reader of the meta file finds the snapshot it describes). */
export async function writeSnapshot(out: string, lines: readonly SnapshotLine[], meta: SnapshotMeta): Promise<void> {
  await atomically(out, async (tmp) => {
    const stream = createWriteStream(tmp, { encoding: "utf8" });
    for (const line of lines) {
      if (!stream.write(`${JSON.stringify(line)}\n`)) await once(stream, "drain");
    }
    stream.end();
    await once(stream, "finish");
  });
  await atomically(metaPathOf(out), (tmp) => writeFile(tmp, `${JSON.stringify(meta, null, 2)}\n`, "utf8"));
}
