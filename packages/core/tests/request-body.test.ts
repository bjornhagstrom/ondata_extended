/**
 * Request bodies read only up to a cap: the login's forms (core/src/request-body.ts) and POST /mcp, whose log line
 * reads a copy of the body with the MCP transport's own reader and cap (core/src/worker.ts). Review 2026-12-13 (Antigravity, checked against the code): the login's forms and a public
 * service's /mcp were read whole before any size check, so a client needing no secret could make a Worker hold a body
 * up to the platform's request limit.
 */
import { describe, it, expect } from "vitest";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createMcpServer, createServicesHandler, createWorkerHandler } from "../src/index.js";
import { readCappedBody } from "../src/request-body.js";

/** A body in chunks of `size` bytes (filled with `a`), up to `total`, counting what was pulled. */
function streamed(size: number, total: number, pulled = { bytes: 0 }) {
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (pulled.bytes >= total) return c.close();
      const n = Math.min(size, total - pulled.bytes);
      pulled.bytes += n;
      c.enqueue(new Uint8Array(n).fill(0x61));
    }
  });
  return { body, pulled };
}

/** A body given as these chunks, in order. */
function chunked(chunks: Uint8Array[]) {
  let i = 0;
  return new ReadableStream<Uint8Array>({ pull(c) { if (i < chunks.length) c.enqueue(chunks[i++]); else c.close(); } });
}

const post = (body: BodyInit | null, headers: Record<string, string> = {}, url = "https://w.example/mcp") =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body, duplex: "half" } as RequestInit);

describe("readCappedBody", () => {
  it("stops at the cap when the body passes it on a later chunk", async () => {
    const { body, pulled } = streamed(8 * 1024, 100 * 1024 * 1024);
    expect(await readCappedBody(post(body), 64 * 1024)).toBeUndefined();
    expect(pulled.bytes).toBeLessThanOrEqual(64 * 1024 + 2 * 8 * 1024); // the cap, the chunk past it and one queued
  });

  it("does not read a body whose declared length is over the cap, and reads one exactly at it", async () => {
    const over = streamed(1024, 100 * 1024 * 1024);
    expect(await readCappedBody(post(over.body, { "content-length": "65537" }), 65_536)).toBeUndefined();
    expect(over.pulled.bytes).toBeLessThanOrEqual(1024); // a stream may pull once before it is cancelled
    const at = await readCappedBody(post("a".repeat(65_536), { "content-length": "65536" }), 65_536);
    expect(at?.byteLength).toBe(65_536);
  });

  it("joins a body read in several chunks, a character split between two of them included", async () => {
    const bytes = new TextEncoder().encode("{\"name\":\"Göteborg €\"}");
    const split = bytes.indexOf(0xe2) + 1; // inside the three bytes of €
    const got = await readCappedBody(post(chunked([bytes.subarray(0, 5), bytes.subarray(5, split), bytes.subarray(split)])), 1024);
    expect(new TextDecoder().decode(got)).toBe("{\"name\":\"Göteborg €\"}");
  });

  it("gives an empty body for a request without one", async () => {
    expect((await readCappedBody(new Request("https://w.example/", { method: "POST" }), 10))?.byteLength).toBe(0);
  });
});

describe("POST /mcp: the log line reads the body only up to the transport's own cap", () => {
  const buildServer = () => createMcpServer({ name: "t", version: "0" });
  const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "0" } } });
  const CAP = 4 * 1024 * 1024; // the MCP SDK's DEFAULT_MAX_REQUEST_BODY_SIZE
  /** What the transport alone answers to this request, and what the Worker answers to an identical one. */
  const both = async (make: () => Request) => {
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await buildServer().connect(transport);
    const direct = await transport.handleRequest(make());
    const worker = await createWorkerHandler({ buildServer, health: () => ({}) }).fetch(make(), {});
    return { direct: { status: direct.status, body: await direct.text() }, worker: { status: worker.status, body: await worker.text() } };
  };

  it("an endless body is read only up to about the cap, and refused with the transport's own 413", async () => {
    const h = createWorkerHandler({ buildServer, health: () => ({}), extraHeaders: { "X-Notice": "n" } });
    const { body, pulled } = streamed(64 * 1024, 100 * 1024 * 1024);
    const res = await h.fetch(post(body), {});
    expect(res.status).toBe(413);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("X-Notice")).toBe("n");
    expect(await res.json()).toEqual({ jsonrpc: "2.0", error: { code: -32000, message: `Payload Too Large: Request body must not exceed ${CAP} bytes` }, id: null });
    expect(pulled.bytes).toBeLessThanOrEqual(CAP + 4 * 64 * 1024);
  });

  it("answers as the transport alone does: too large, too large with a wrong Accept, a failing body, invalid UTF-8", async () => {
    const cases: [string, () => Request][] = [
      ["too large", () => post(init + " ".repeat(CAP))],
      ["wrong Accept", () => post(init + " ".repeat(CAP), { accept: "application/json" })],
      ["failing body", () => post(new ReadableStream({ pull(c) { c.error(new Error("aborted")); } }))],
      ["invalid UTF-8", () => {
        const head = new TextEncoder().encode(init.slice(0, -2) + ',"x":"');
        const bad = new Uint8Array(1_500_000).fill(0xff);
        const tail = new TextEncoder().encode('"}}');
        return post(chunked([head, bad, tail]));
      }]
    ];
    for (const [name, make] of cases) {
      const { direct, worker } = await both(make);
      expect(worker, name).toEqual(direct);
    }
  });

  it("serves a body under the cap as before, also one in several chunks with its declared length", async () => {
    const h = createWorkerHandler({ buildServer, health: () => ({}) });
    const bytes = new TextEncoder().encode(init);
    const res = await h.fetch(post(chunked([bytes.subarray(0, 10), bytes.subarray(10)]), { "content-length": String(bytes.byteLength) }), {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name).toBe("t");
  });

  it("does the same in a several-service Worker", async () => {
    const services = createServicesHandler({ services: [{ id: "a", path: "a", buildServer, health: () => ({}) }] });
    const { body, pulled } = streamed(64 * 1024, 100 * 1024 * 1024);
    expect((await services.fetch(post(body, {}, "https://w.example/a/mcp"), {})).status).toBe(413);
    expect(pulled.bytes).toBeLessThanOrEqual(CAP + 4 * 64 * 1024);
  });
});
