/**
 * `requestLimit` on POST /mcp (core/src/worker.ts): counted per client address, only for a POST that would be served,
 * failing open; the same in a several-service Worker. Derived from ondata 2dfa1c9 (#609, D22); ondata's own tests are
 * ported with the host that uses it.
 */
import { describe, it, expect, vi } from "vitest";
import { createMcpServer, createServicesHandler, createWorkerHandler, type RequestLimit } from "../src/index.js";

type Env = { LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> }; TEXT?: string };

const limiter = (success: boolean) => ({ limit: vi.fn().mockResolvedValue({ success }) });
const limit: RequestLimit<Env> = { limiter: (env) => env.LIMITER, message: (env) => env.TEXT ?? "slow down", retryAfterSeconds: 30 };
const buildServer = () => createMcpServer({ name: "t", version: "0" });

const req = (method: string, path = "/mcp", ip: string | null = "198.51.100.1") => new Request(`https://w.example${path}`, {
  method,
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(ip ? { "CF-Connecting-IP": ip } : {}) },
  body: method === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "c", version: "0" } } }) : undefined
});

describe("requestLimit", () => {
  const handler = createWorkerHandler<Env>({ buildServer, health: () => ({ status: "ok" }), requestLimit: limit, extraHeaders: { "X-Notice": "n" } });

  it("a refusal: 429, Retry-After from the option, the JSON-RPC error with the message, CORS, no extra headers", async () => {
    const res = await handler.fetch(req("POST"), { LIMITER: limiter(false), TEXT: "too many" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("X-Notice")).toBeNull();
    expect(await res.json()).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "too many" } });
  });

  it("does not count a preflight, a 405 or another path", async () => {
    const env = { LIMITER: limiter(false) };
    expect((await handler.fetch(req("OPTIONS"), env)).status).toBe(204);
    expect((await handler.fetch(req("GET"), env)).status).toBe(405);
    expect((await handler.fetch(req("GET", "/health"), env)).status).toBe(200);
    expect(env.LIMITER.limit).not.toHaveBeenCalled();
  });

  it("serves without the client address header, without asking the limiter", async () => {
    const env = { LIMITER: limiter(false) };
    expect((await handler.fetch(req("POST", "/mcp", null), env)).status).toBe(200);
    expect(env.LIMITER.limit).not.toHaveBeenCalled();
  });

  it("a host without the option is not limited", async () => {
    const plain = createWorkerHandler<Env>({ buildServer, health: () => ({}) });
    const env = { LIMITER: limiter(false) };
    expect((await plain.fetch(req("POST"), env)).status).toBe(200);
    expect(env.LIMITER.limit).not.toHaveBeenCalled();
  });

  it("applies per service in a several-service Worker", async () => {
    const services = createServicesHandler<Env>({
      services: [
        { id: "a", path: "a", buildServer, health: () => ({}), requestLimit: limit },
        { id: "b", path: "b", buildServer, health: () => ({}) }
      ]
    });
    const env = { LIMITER: limiter(false) };
    expect((await services.fetch(req("POST", "/a/mcp"), env)).status).toBe(429);
    expect((await services.fetch(req("POST", "/b/mcp"), env)).status).toBe(200);
  });
});
