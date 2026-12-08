/**
 * Where the dump comes from: a local file, or an http(s) URL asked conditionally. The converter runs on our own server
 * as an operator's tool, not in the MCP server, so it uses Node's fetch with its own user agent (as
 * scripts/build-ckan-ecosystem-index.mjs does) instead of the core's HTTP client, whose 32 MB cap and in-memory read
 * suit answers, not dumps.
 */

import { createReadStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { createGunzip } from "node:zlib";

export const USER_AGENT = "ondata-extended-snapshot-converter (one request per run)";
/** Larger dumps are refused, counted after unpacking (YSO's Turtle is 26 MB; AGROVOC's N-Triples, 1.09 GB, is out of scope). */
export const MAX_BYTES = 512 * 1024 * 1024;

export interface Validators {
  etag?: string;
  lastModified?: string;
}

export type Opened =
  | { changed: false }
  | { changed: true; stream: NodeJS.ReadableStream; validators: Validators };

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
  return input.pipe(cap);
}

/** Unpacks gzip; an error before it (the cap, the network) ends it too. The cap counts the unpacked bytes. */
function gunzipped(input: Readable, max: number): Readable {
  const g = createGunzip();
  input.on("error", (e) => g.destroy(e));
  return capped(input.pipe(g), max);
}

/**
 * Opens the dump. For a URL with `previous` validators, a 304 means unchanged and nothing is read. A `.gz` name is
 * unpacked; a zip archive is refused (Node has no zip reader, and the dumps that come zipped are out of scope).
 */
export async function openSource(source: string, previous: Validators = {}, fetchImpl: typeof fetch = fetch, maxBytes = MAX_BYTES): Promise<Opened> {
  const gz = /\.gz$/i.test(source.replace(/[?#].*$/, ""));
  if (/\.zip$/i.test(source.replace(/[?#].*$/, ""))) throw new Error("A zip archive is not supported; unpack it and give the file");
  if (!isUrl(source)) {
    const file = createReadStream(source);
    return { changed: true, stream: gz ? gunzipped(file, maxBytes) : capped(file, maxBytes), validators: {} };
  }
  const headers: Record<string, string> = { "user-agent": USER_AGENT, accept: "text/turtle, application/n-triples;q=0.9, */*;q=0.1" };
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
  if (/zip/i.test(type) && !/gzip/i.test(type)) return refuse("The source answered with a zip archive, which is not supported");
  // fetch has already unpacked a body sent with Content-Encoding; only a body that is itself a .gz file is unpacked here.
  const encoded = /gzip|deflate|br/i.test(res.headers.get("content-encoding") ?? "");
  const length = Number(res.headers.get("content-length") ?? "0");
  if (length > maxBytes && !encoded) return refuse(`The dump is larger than ${maxBytes} bytes`);
  const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
  const packed = !encoded && (gz || /application\/(x-)?gzip/i.test(type));
  const validators: Validators = {
    ...(res.headers.get("etag") ? { etag: res.headers.get("etag")! } : {}),
    ...(res.headers.get("last-modified") ? { lastModified: res.headers.get("last-modified")! } : {})
  };
  return { changed: true, stream: packed ? gunzipped(body, maxBytes) : capped(body, maxBytes), validators };
}
