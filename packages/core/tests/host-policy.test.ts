/**
 * Per-host policy (throttle, retry, timeout) and row-based output. New in the contract after the
 * third-backend contract spike (see docs/DECISIONS.md); each test names the property it protects.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  HttpClient,
  TransportError,
  createHostThrottle,
  formatTable,
  truncateTextKeeping,
  type HttpClientSettings,
  type NetPolicy
} from "../src/index.js";
import type { HostPolicy } from "@ondata-extended/profile-contract";

const policy: NetPolicy = {
  allowedDomains: [],
  privateHosts: ["127.0.0.1"],
  names: { allowedDomains: "APP_ALLOWED_DOMAINS", privateHosts: "APP_PRIVATE_HOSTS", httpAllowAll: "APP_HTTP_ALLOW_ALL" }
};

let server: http.Server;
let base: string;
const hits: Record<string, number> = {};
const startTimes: number[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    hits[path] = (hits[path] ?? 0) + 1;
    if (path === "/flaky") {
      // 503 twice, then 200
      res.statusCode = hits[path] <= 2 ? 503 : 200;
      res.end(res.statusCode === 200 ? "ok" : "down");
    } else if (path === "/busy") {
      res.statusCode = hits[path] <= 1 ? 429 : 200;
      res.end("x");
    } else if (path === "/missing") {
      res.statusCode = 404;
      res.end("no");
    } else if (path === "/always-down") {
      res.statusCode = 503;
      res.end("down");
    } else if (path === "/timed") {
      startTimes.push(Date.now());
      res.end("t");
    } else if (path === "/to-metadata") {
      res.statusCode = 302;
      res.setHeader("location", "http://169.254.169.254/latest/meta-data/");
      res.end();
    } else if (path === "/huge") {
      res.setHeader("content-length", String(50 * 1024 * 1024));
      res.write("x");
    } else if (path === "/loop") {
      res.statusCode = 302;
      res.setHeader("location", "/loop");
      res.end();
    } else if (path === "/anubis-then-down") {
      if (String(req.headers["user-agent"]) === "H") { res.statusCode = 503; res.end("down"); }
      else { res.end("<html>anubis_challenge</html>"); }
    } else if (path === "/stall") {
      res.write("x"); // never ends
    } else {
      res.end("ok");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const client = (hostPolicy?: HostPolicy, throttle = createHostThrottle()) => new HttpClient({
  policy,
  cache: null,
  maxCacheEntryBytes: 1e6,
  rateLimiter: null,
  maxResponseBytes: 1e6,
  maxDecompressedBytes: 1e6,
  maxErrorBodyBytes: 1024,
  timeoutMs: 2000,
  userAgents: { browser: "B", honest: "H" },
  hostPolicy: () => hostPolicy,
  throttle
} satisfies HttpClientSettings);
const P = { allowPrivateHosts: true } as const;
const fastRetry = (attempts: number) => ({ retry: { attempts, baseDelayMs: 5, maxDelayMs: 20 } });

describe("host retry policy", () => {
  it("retries 5xx until it succeeds", async () => {
    hits["/flaky"] = 0;
    const res = await client(fastRetry(5)).request(`${base}/flaky`, {}, P);
    expect(res.status).toBe(200);
    expect(hits["/flaky"]).toBe(3);
  });

  it("retries 429", async () => {
    hits["/busy"] = 0;
    expect((await client(fastRetry(3)).request(`${base}/busy`, {}, P)).status).toBe(200);
    expect(hits["/busy"]).toBe(2);
  });

  it("never retries another 4xx: a refused request is not transient", async () => {
    hits["/missing"] = 0;
    expect((await client(fastRetry(5)).request(`${base}/missing`, {}, P)).status).toBe(404);
    expect(hits["/missing"]).toBe(1);
  });

  it("returns the last 5xx after the last attempt", async () => {
    hits["/always-down"] = 0;
    expect((await client(fastRetry(3)).request(`${base}/always-down`, {}, P)).status).toBe(503);
    expect(hits["/always-down"]).toBe(3);
  });

  it("retries a timeout, then gives up with the transport error", async () => {
    hits["/stall"] = 0;
    const error = await client({ ...fastRetry(2), timeoutMs: 100 }).request(`${base}/stall`, {}, P).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TransportError);
    expect(hits["/stall"]).toBe(2);
  });

  it("does not retry without a policy, and a request's own retry overrides the host's", async () => {
    hits["/always-down"] = 0;
    await client().request(`${base}/always-down`, {}, P);
    expect(hits["/always-down"]).toBe(1);
    hits["/always-down"] = 0;
    await client(fastRetry(5)).request(`${base}/always-down`, {}, { ...P, retry: { attempts: 1 } });
    expect(hits["/always-down"]).toBe(1);
  });
});

describe("what is never retried (no amplification)", () => {
  it("a redirect to a refused destination: one request", async () => {
    hits["/to-metadata"] = 0;
    await expect(client(fastRetry(5)).request(`${base}/to-metadata`, {}, P)).rejects.toThrow("private/internal");
    expect(hits["/to-metadata"]).toBe(1);
  });

  it("an oversized body: one request", async () => {
    hits["/huge"] = 0;
    await expect(client(fastRetry(5)).request(`${base}/huge`, {}, P)).rejects.toThrow("Response too large");
    expect(hits["/huge"]).toBe(1);
  });

  it("a redirect loop: one run of hops, not one per attempt", async () => {
    hits["/loop"] = 0;
    await expect(client(fastRetry(5)).request(`${base}/loop`, {}, { ...P, maxHops: 3 })).rejects.toThrow("Too many redirects");
    expect(hits["/loop"]).toBe(4);
  });

  it("an Anubis page gets one honest request, not a second retry loop", async () => {
    hits["/anubis-then-down"] = 0;
    const res = await client(fastRetry(5)).request(`${base}/anubis-then-down`, {}, P);
    expect(res.status).toBe(503);
    expect(hits["/anubis-then-down"]).toBe(2);
  });

  it("a nonsensical attempt count is bounded", async () => {
    hits["/always-down"] = 0;
    await client({ retry: { attempts: Infinity, baseDelayMs: 1, maxDelayMs: 1 } }).request(`${base}/always-down`, {}, P);
    expect(hits["/always-down"]).toBe(1);
    hits["/always-down"] = 0;
    await client({ retry: { attempts: 1000, baseDelayMs: 1, maxDelayMs: 1 } }).request(`${base}/always-down`, {}, P);
    expect(hits["/always-down"]).toBe(10);
  });
});

describe("host throttle", () => {
  it("spaces the start of requests to one host, also when they are concurrent", async () => {
    startTimes.length = 0;
    const c = client({ minIntervalMs: 120 });
    await Promise.all([1, 2, 3].map(() => c.request(`${base}/timed`, {}, P)));
    expect(startTimes).toHaveLength(3);
    for (let i = 1; i < startTimes.length; i++) expect(startTimes[i] - startTimes[i - 1]).toBeGreaterThanOrEqual(110);
  });

  it("is shared by clients of the same engine (one throttle), not per client", async () => {
    startTimes.length = 0;
    const shared = createHostThrottle();
    await Promise.all([client({ minIntervalMs: 120 }, shared), client({ minIntervalMs: 120 }, shared)].map((c) => c.request(`${base}/timed`, {}, P)));
    expect(startTimes[1] - startTimes[0]).toBeGreaterThanOrEqual(110);
  });

  it("throttles each retry too: that is what the host counts", async () => {
    hits["/flaky"] = 0;
    const t0 = Date.now();
    await client({ minIntervalMs: 100, retry: { attempts: 5, baseDelayMs: 1, maxDelayMs: 1 } }).request(`${base}/flaky`, {}, P);
    expect(hits["/flaky"]).toBe(3);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(190);
  });

  it("with maxQueueMs, a request whose turn is further away fails at once and takes no turn", async () => {
    const throttle = createHostThrottle();
    await throttle("q.example", 100, 150); // now
    const second = throttle("q.example", 100, 150); // +100 ms: within the bound
    await expect(throttle("q.example", 100, 150)).rejects.toThrow(/Rate limit exceeded for q\.example/); // +200 ms: refused
    await second;
    const t0 = Date.now();
    await throttle("q.example", 100, 150); // the refused one reserved nothing: this one gets the +200 ms turn
    expect(Date.now() - t0).toBeLessThan(150);
  });

  it("a waiter whose timer never fires (a request that ended on Workers) does not hold up later ones", async () => {
    const throttle = createHostThrottle();
    await throttle("h.example", 100); // takes the first slot at once
    const realSetTimeout = globalThis.setTimeout;
    let dropped = false;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if (!dropped) { dropped = true; return 0 as unknown as ReturnType<typeof setTimeout>; } // the dropped one
      return realSetTimeout(fn, ms);
    }) as typeof setTimeout);
    try {
      void throttle("h.example", 100); // waits for the second slot; its timer never fires
      const t0 = Date.now();
      await throttle("h.example", 100); // the third slot: must still come, about 100 ms after the second
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(150);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("table output", () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ id: String(i), name: `name ${i}`.padEnd(30, ".") }));

  it("shows the empty text instead of rows when there are none", () => {
    expect(formatTable([], { emptyText: "Nothing. Do not invent a value.", notice: "N" }, 1000).text).toBe("Nothing. Do not invent a value.");
  });

  it("renders JSONL with the notice after the rows", () => {
    const t = formatTable(rows.slice(0, 2), { emptyText: "-", notice: "[cut at limit 2]" }, 1000);
    expect(t.text).toBe('{"id":"0","name":"name 0........................"}\n{"id":"1","name":"name 1........................"}\n[cut at limit 2]');
  });

  it("cuts on whole rows, keeps the notice, and says how many rows were shown", () => {
    const t = formatTable(rows, { emptyText: "-", notice: "[NOTICE]" }, 600);
    expect(t.text.length).toBeLessThanOrEqual(600);
    expect(t.text.endsWith("[NOTICE]")).toBe(true);
    const lines = t.text.split("\n");
    const dataLines = lines.filter((l) => l.startsWith("{"));
    for (const l of dataLines) expect(() => JSON.parse(l)).not.toThrow();
    expect(t.text).toMatch(new RegExp(`\\[${dataLines.length} of 50 rows shown`));
    expect(t.structured).toMatchObject({ total: 50, truncated: true });
    expect(t.structured.rows).toHaveLength(dataLines.length);
  });

  it("renders CSV with a header and escapes quotes, commas and newlines", () => {
    const t = formatTable([{ a: 'x,"y"', b: "l1\nl2" }], { emptyText: "-", format: "csv" }, 1000);
    expect(t.text).toBe('a,b\n"x,""y""","l1\nl2"');
  });

  it("text with a trailer keeps the trailer when the text is cut", () => {
    const out = truncateTextKeeping("x".repeat(500), "[MUST SEE]", 200);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith("[MUST SEE]")).toBe(true);
    expect(out).toContain("Response truncated");
  });

  // Review 2026-12-11: a cut inside a fenced block (an untrusted note, `wrapUntrusted`) left it open, so the marker
  // and the trailer (the source line) were read as part of the block.
  it("closes a code block the cut leaves open, before the marker and the trailer", () => {
    const text = "Intro\n\n```text\n" + "note ".repeat(100) + "\n```\nafter";
    const out = truncateTextKeeping(text, "[SOURCE]", 200);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith("[SOURCE]")).toBe(true);
    const beforeMarker = out.slice(0, out.indexOf("\n\n... [Response truncated"));
    expect(beforeMarker.endsWith("\n```")).toBe(true);
    expect((out.match(/^```/gm) ?? []).length).toBe(2);
  });

  it("uses the opening fence (tildes, a longer run) and leaves closed blocks alone", () => {
    const tildes = truncateTextKeeping("~~~~\n" + "y".repeat(400), "[S]", 120);
    expect(tildes.slice(0, tildes.indexOf("\n\n... [Response")).endsWith("\n~~~~")).toBe(true);
    const closed = truncateTextKeeping("```\ncode\n```\n" + "z".repeat(400), "[S]", 120);
    expect((closed.match(/^```/gm) ?? []).length).toBe(2);
    expect(closed.slice(0, closed.indexOf("\n\n... [Response")).endsWith("z")).toBe(true);
    for (const out of [tildes, closed]) expect(out.length).toBeLessThanOrEqual(120);
  });

  it("a cut that ends right after the opening fence still closes it within the limit", () => {
    // From limit 50 the shorter cut can end before the opening fence, where nothing is left to close.
    for (let limit = 50; limit <= 90; limit++) {
      const out = truncateTextKeeping("abc\n```text\n" + "w".repeat(300), "[S]", limit);
      expect(out.length).toBeLessThanOrEqual(limit);
      const head = out.slice(0, out.indexOf("\n\n... [Response"));
      const fences = (head.match(/^```/gm) ?? []).length;
      expect(fences % 2).toBe(0);
    }
  });

  it("follows CommonMark's fence rules: what closes a block, and what opens one", () => {
    const head = (out: string) => out.slice(0, out.indexOf("\n\n... [Response"));
    const body = "w".repeat(400);
    // Inside an open block, a fence of the other character, a shorter run, a run with an info string or one indented
    // four spaces does not close it, so the cut still closes the block with its own fence.
    for (const inside of ["~~~~~", "```", "```` x", "    ````"]) {
      const out = truncateTextKeeping(`a\n\`\`\`\`\n${inside}\n${body}`, "[S]", 150);
      expect(head(out).endsWith("\n````"), inside).toBe(true);
      expect(out.length).toBeLessThanOrEqual(150);
    }
    // A closing fence indented up to three spaces, or longer than the opener, closes it: nothing is added.
    for (const closer of ["   ```", "`````"]) {
      const out = truncateTextKeeping(`a\n\`\`\`\nb\n${closer}\n${body}`, "[S]", 150);
      expect(head(out).endsWith("w"), closer).toBe(true);
    }
    // A backtick run with a backtick in the rest of its line opens nothing, so nothing is added after it.
    const notFence = truncateTextKeeping("x\n```a`b\n" + body, "[S]", 200);
    expect(head(notFence).endsWith("w")).toBe(true);
    expect(truncateTextKeeping("x\n~~~a`b\n" + body, "[S]", 200)).toContain("\n~~~\n\n... [Response");
  });
});

describe("table channels agree (review fix)", () => {
  it("near the limit, the structured channel holds exactly the rows the text shows", () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ id: String(i), v: "x".repeat(20) }));
    const full = rows.map((r) => JSON.stringify(r)).join("\n").length;
    for (const limit of [full - 20, full, full + 10, full + 60]) {
      const t = formatTable(rows, { emptyText: "-" }, limit);
      const textRows = t.text.split("\n").filter((l) => l.startsWith("{")).length;
      expect(t.structured.rows).toHaveLength(textRows);
      expect(t.structured.truncated).toBe(textRows < rows.length);
      expect(JSON.stringify(t.structured).length).toBeLessThanOrEqual(limit);
      expect(t.text.length).toBeLessThanOrEqual(limit);
    }
  });

  it("columns select and order the fields in JSONL too", () => {
    expect(formatTable([{ b: "2", a: "1", z: "x" }], { columns: ["a", "b"], emptyText: "-" }, 100).text).toBe('{"a":"1","b":"2"}');
  });
});
