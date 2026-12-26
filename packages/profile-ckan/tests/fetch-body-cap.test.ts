/**
 * The response size cap, held while the body is read.
 *
 * Ported from ondata/ckan-mcp-server tests/unit/fetch-body-cap.test.ts at b8d77ed (#647, GHSA-pc6h-vm24-c8cf; MIT,
 * see NOTICE.md), D29 in docs/test-parity.md.
 *
 * How the reach changed (principle 1): ondata's `readBoundedStream` is the core's `readBoundedBytes`, which takes a
 * `Response` and throws `ResponseTooLargeError` past the cap where ondata's returned null. ondata's Workers decoder
 * test (`decodePossiblyCompressed` with `Buffer` hidden and `Content-Encoding: gzip`) goes through `makeCkanRequest`
 * here, with `Buffer` hidden and the gzip body undeclared: a declared coding is undone by the runtime's fetch, which
 * the fake `fetch` does not do, and the core unpacks an undeclared one itself (D10). There is one request path (D2),
 * so ondata's hidden `process.versions.node` is not needed. Cache and rate limit are off through the engine's config
 * instead of ondata's per-call options. The expected values are ondata's.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { __setDnsResolverForTests, readBoundedBytes, ResponseTooLargeError } from "@ondata-extended/core";
import { makeCkanRequest } from "../src/utils/http.js";
import { ckanContext, ckanEngine, mockFetch, stubPublicDns } from "./helpers.js";

const SERVER = "https://www.dati.gov.it/opendata";
const NO_CACHE = { CKAN_CACHE_ENABLED: "false", CKAN_RATE_LIMIT_ENABLED: "false" };
const CAP = 32 * 1024 * 1024;
const CHUNK = 1024 * 1024;

/** An endless stream of 1 MiB chunks that records how much was pulled and whether it was cancelled. */
function endlessStream() {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.pulled += CHUNK;
      controller.enqueue(new Uint8Array(CHUNK));
    },
    cancel() {
      state.cancelled = true;
    }
  });
  return { stream, state };
}

const request = () => makeCkanRequest<unknown>(ckanContext(ckanEngine(NO_CACHE)), SERVER, "package_search", {});

describe("readBoundedBytes (ondata's readBoundedStream)", () => {
  it("returns the bytes of a stream within the cap", async () => {
    const bytes = await readBoundedBytes(new Response(new Blob(["abc"]).stream()), 10, SERVER);
    expect(new TextDecoder().decode(bytes)).toBe("abc");
  });

  it("stops and cancels a stream past the cap", async () => {
    const { stream, state } = endlessStream();
    const err = await readBoundedBytes(new Response(stream), 4 * CHUNK, SERVER).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResponseTooLargeError);
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThanOrEqual(6 * CHUNK);
  });
});

describe("gzip without Buffer (Workers)", () => {
  beforeEach(stubPublicDns);
  afterEach(() => {
    __setDnsResolverForTests(null);
    vi.unstubAllGlobals();
  });

  it("decompresses a gzip body within the cap", async () => {
    const gz = gzipSync(Buffer.from(JSON.stringify({ success: true, result: { ok: true } })));
    mockFetch(async () => new Response(new Uint8Array(gz), { status: 200 }));
    vi.stubGlobal("Buffer", undefined);
    expect(await request()).toEqual({ ok: true });
  });
});

describe("makeCkanRequest: response size cap", () => {
  beforeEach(stubPublicDns);
  afterEach(() => {
    __setDnsResolverForTests(null);
    vi.unstubAllGlobals();
  });

  it("refuses a chunked body past the cap while reading it", async () => {
    const { stream, state } = endlessStream();
    mockFetch(async () => new Response(stream, { status: 200 }));
    const err = (await request().catch((e: unknown) => e)) as Error;
    expect(err.message).toContain(`Response too large (over ${CAP} bytes)`);
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThanOrEqual(CAP + 2 * CHUNK);
  });

  it("cancels the body when the declared length is past the cap", async () => {
    const { stream, state } = endlessStream();
    const headers = { "content-length": String(CAP + 1) };
    mockFetch(async () => new Response(stream, { status: 200, headers }));
    const err = (await request().catch((e: unknown) => e)) as Error;
    expect(err.message).toContain(`Response too large (${CAP + 1} bytes)`);
    expect(state.cancelled).toBe(true);
  });

  it("reads a chunked body within the cap", async () => {
    const body = new Blob([JSON.stringify({ success: true, result: { count: 1 } })]).stream();
    mockFetch(async () => new Response(body, { status: 200 }));
    expect(await request()).toEqual({ count: 1 });
  });
});
