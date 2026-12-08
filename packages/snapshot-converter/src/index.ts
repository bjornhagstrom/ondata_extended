/**
 * The snapshot converter: a published SKOS dump (Turtle, N-Triples or RDF/XML, from a file, a zip archive or a URL) to the NDJSON snapshot
 * the SKOS profile reads, with a file beside it naming the source, its licence and when it was read. Runs in Node on
 * our server; nothing here is bundled into a Worker.
 */

import { SkosCollector, type BuildOptions, type BuildResult } from "./collect.js";
import { formatOf, readInto, type Format } from "./read.js";
import { openSource } from "./source.js";
import { previousValidators, writeSnapshot, type RunOptions, type SnapshotMeta } from "./write.js";

export { SkosCollector, type BuildOptions, type BuildResult, type SnapshotLine, type SchemeFacts } from "./collect.js";
export { formatOf, readInto, FORMATS, type Format } from "./read.js";
export { zipEntries, chooseEntry, openEntry, type ZipEntry } from "./zip.js";
export { openSource, USER_AGENT, MAX_BYTES } from "./source.js";
export { metaPathOf, previousValidators, writeSnapshot, type RunOptions, type SnapshotMeta } from "./write.js";

export const CONVERTER = "@ondata-extended/snapshot-converter 0.1.0";

export interface ConvertOptions extends BuildOptions {
  source: string;
  out: string;
  format?: Format;
  /** The entry to read in a zip archive; without it, the archive's only RDF file. */
  entry?: string;
  license?: string;
  attribution?: string;
  /** Ask for the whole file even when the last run's validators are there. */
  force?: boolean;
  fetchImpl?: typeof fetch;
  maxBytes?: number;
  now?: () => Date;
}

export type ConvertResult =
  | { changed: false }
  | { changed: true; triples: number; result: Omit<BuildResult, "lines">; meta: SnapshotMeta };

/**
 * The source as the meta file names it, beside a published snapshot: a URL without user, password, query or fragment
 * (they may hold a key), a local file by its name only (not a path on our server).
 */
export function shownSource(source: string): string {
  if (/^https?:\/\//i.test(source)) {
    const u = new URL(source);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.toString();
  }
  return source.split(/[\\/]/).pop() ?? source;
}

export async function convert(options: ConvertOptions): Promise<ConvertResult> {
  const url = /^https?:\/\//i.test(options.source);
  const zip = /\.zip$/i.test(options.source.replace(/[?#].*$/, ""));
  const unknown = "Cannot tell the format from the name; give --format turtle, ntriples or rdfxml";
  // A local file's name settles its format now; a URL may answer with a zip archive, so its format waits for the answer.
  if (!options.format && !url && !zip && !formatOf(options.source)) throw new Error(unknown);
  const run: RunOptions = {
    source: shownSource(options.source),
    ...(options.entry !== undefined ? { entry: options.entry } : {}),
    ...(options.format ? { format: options.format } : {}),
    ...(options.scheme ? { scheme: options.scheme } : {}),
    languages: [...(options.languages ?? [])],
    ...(options.license ? { license: options.license } : {}),
    ...(options.attribution ? { attribution: options.attribution } : {})
  };
  const previous = options.force ? {} : await previousValidators(options.out, run, CONVERTER);
  const opened = await openSource(options.source, previous, options.fetchImpl, options.maxBytes, options.entry);
  if (!opened.changed) return { changed: false };
  const format = options.format ?? formatOf(opened.entry ?? options.source);
  if (!format) {
    (opened.stream as { destroy?: () => void }).destroy?.();
    throw new Error(unknown);
  }
  const collector = new SkosCollector();
  const triples = await readInto(collector, opened.stream, format, url ? options.source : undefined);
  const built = collector.build(options);
  if (built.lines.length === 0) throw new Error("No concepts found; nothing written");
  const meta: SnapshotMeta = {
    source: run.source,
    ...(opened.entry !== undefined ? { entry: opened.entry } : {}),
    fetchedAt: (options.now?.() ?? new Date()).toISOString(),
    ...(opened.validators.etag ? { sourceEtag: opened.validators.etag } : {}),
    ...(opened.validators.lastModified ? { sourceLastModified: opened.validators.lastModified } : {}),
    ...(built.scheme ? { scheme: built.scheme } : {}),
    ...(options.license ? { license: options.license } : {}),
    ...(options.attribution ? { attribution: options.attribution } : {}),
    languages: [...(options.languages ?? [])],
    counts: { triples, ...built.counts },
    converter: CONVERTER,
    options: run
  };
  await writeSnapshot(options.out, built.lines, meta);
  const { lines: _lines, ...rest } = built;
  return { changed: true, triples, result: rest, meta };
}
