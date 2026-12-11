/**
 * Where the dump comes from: a local file, or an http(s) URL asked conditionally. The converter runs on our own server
 * as an operator's tool, not in the MCP server, so it uses Node's fetch with its own user agent (as
 * scripts/build-ckan-ecosystem-index.mjs does) instead of the core's HTTP client, whose 32 MB cap and in-memory read
 * suit answers, not dumps.
 */

import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { formatOf } from "./read.js";
import { chooseEntry, openEntry, zipEntries } from "./zip.js";

export const USER_AGENT = "ondata-extended-snapshot-converter (one request per run)";
/**
 * Larger dumps are refused, counted after unpacking, unless the operator raises the cap (`--max-mb`): YSO's Turtle is
 * 26 MB, EuroVoc's SKOS-XL RDF/XML 456 MB, AGROVOC's N-Triples 1.09 GB.
 */
export const MAX_BYTES = 512 * 1024 * 1024;

export interface Validators {
  etag?: string;
  lastModified?: string;
}

export type Opened =
  | { changed: false }
  | {
      changed: true;
      stream: NodeJS.ReadableStream;
      validators: Validators;
      /** The name of the zip entry read, when the source was an archive (its format follows from this name). */
      entry?: string;
      /**
       * The base for relative IRIs in the dump: the URL that answered (after redirects), without user, password, query
       * or fragment, so a key in the URL cannot become part of a concept's URI.
       */
      base?: string;
    };

function isUrl(source: string): boolean {
  return /^https?:\/\//i.test(source);
}

/** A byte cap on a stream: it fails once more than `max` bytes have passed. */
function capped(input: Readable, max: number): Readable {
  let seen = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      done(seen > max ? new Error(`The dump is larger than ${max} bytes`) : null, chunk);
    }
  });
  input.on("error", (e) => cap.destroy(e));
  // Failing or destroyed, the cap ends what feeds it too: a file is closed, a download cancelled.
  cap.on("close", () => { if (!input.readableEnded) input.destroy(); });
  return input.pipe(cap);
}

/** Unpacks gzip; an error before it (the cap, the network) ends it too. The cap counts the unpacked bytes. */
function gunzipped(input: Readable, max: number): Readable {
  const g = createGunzip();
  input.on("error", (e) => g.destroy(e));
  g.on("close", () => { if (!input.readableEnded) input.destroy(); });
  return capped(input.pipe(g), max);
}

const pathOf = (source: string): string => source.replace(/[?#].*$/, "");

/** A URL without user, password, query and fragment (they may hold a key); undefined when it is not one. */
export function baseOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return undefined;
  }
}
const isGz = (name: string): boolean => /\.gz$/i.test(pathOf(name));
const isZip = (name: string): boolean => /\.zip$/i.test(pathOf(name));

/**
 * One entry of a zip archive on disk, unpacked and capped: the entry named, or the only RDF file in it. A `.gz` entry
 * is unpacked too. `removeAfter` is a temporary file to delete once the entry has been read (or has failed).
 */
async function fromZip(path: string, wanted: string | undefined, maxBytes: number, removeAfter?: string): Promise<{ stream: Readable; entry: string }> {
  try {
    const entry = chooseEntry(await zipEntries(path), (name) => formatOf(name) !== undefined, wanted);
    const raw = await openEntry(path, entry, maxBytes);
    const stream = isGz(entry.name) ? gunzipped(raw, maxBytes) : capped(raw, maxBytes);
    if (removeAfter) stream.on("close", () => { void rm(removeAfter, { recursive: true, force: true }); });
    return { stream, entry: entry.name };
  } catch (e) {
    if (removeAfter) await rm(removeAfter, { recursive: true, force: true });
    throw e;
  }
}

/**
 * Opens the dump. For a URL with `previous` validators, a 304 means unchanged and nothing is read. A `.gz` name is
 * unpacked. A zip archive (by its name or, from a URL, its content type) is downloaded to a temporary file, at most
 * `maxBytes`, because its directory is at the end; then `entry`, or its only RDF file, is read from it.
 */
export async function openSource(source: string, previous: Validators = {}, fetchImpl: typeof fetch = fetch, maxBytes = MAX_BYTES, entry?: string): Promise<Opened> {
  const gz = isGz(source);
  if (!isUrl(source)) {
    if (isZip(source)) return { changed: true, ...(await fromZip(source, entry, maxBytes)), validators: {} };
    if (entry !== undefined) throw new Error("--entry is for a zip archive");
    const file = createReadStream(source);
    return { changed: true, stream: gz ? gunzipped(file, maxBytes) : capped(file, maxBytes), validators: {} };
  }
  const headers: Record<string, string> = {
    "user-agent": USER_AGENT,
    accept: "text/turtle, application/n-triples;q=0.9, application/rdf+xml;q=0.9, */*;q=0.1"
  };
  if (previous.etag) headers["if-none-match"] = previous.etag;
  if (previous.lastModified) headers["if-modified-since"] = previous.lastModified;
  const res = await fetchImpl(source, { headers, redirect: "follow" });
  if (res.status === 304) return { changed: false };
  const refuse = async (message: string): Promise<never> => {
    await res.body?.cancel().catch(() => undefined); // do not go on downloading what is refused
    throw new Error(message);
  };
  if (!res.ok || !res.body) return refuse(`The source answered HTTP ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  // fetch has already unpacked a body sent with Content-Encoding; only a body that is itself a .gz file is unpacked here.
  const encoded = /gzip|deflate|br/i.test(res.headers.get("content-encoding") ?? "");
  const length = Number(res.headers.get("content-length") ?? "0");
  if (length > maxBytes && !encoded) return refuse(`The dump is larger than ${maxBytes} bytes`);
  const zip = isZip(source) || (/zip/i.test(type) && !/gzip/i.test(type));
  if (!zip && entry !== undefined) return refuse("--entry is for a zip archive");
  const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
  const base = baseOf(res.url || source);
  const validators: Validators = {
    ...(res.headers.get("etag") ? { etag: res.headers.get("etag")! } : {}),
    ...(res.headers.get("last-modified") ? { lastModified: res.headers.get("last-modified")! } : {})
  };
  if (zip) {
    const dir = await mkdtemp(join(tmpdir(), "snapshot-zip-"));
    const path = join(dir, "dump.zip");
    try {
      await pipeline(capped(body, maxBytes), createWriteStream(path));
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
      throw e;
    }
    return { changed: true, ...(await fromZip(path, entry, maxBytes, dir)), validators, ...(base ? { base } : {}) };
  }
  const packed = !encoded && (gz || /application\/(x-)?gzip/i.test(type));
  return { changed: true, stream: packed ? gunzipped(body, maxBytes) : capped(body, maxBytes), validators, ...(base ? { base } : {}) };
}
