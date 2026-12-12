// Ported from ondata/ckan-mcp-server tests/integration/worker-rate-limit.test.ts at 2dfa1c9 (#609, MIT; D22).
// Reach: ondata's Worker is our CKAN Worker on the core's handler (`requestLimit`); the env is cast, since the
// Worker's Env type holds strings only. Expectations unchanged.
// New here: the deployment's own refusal text (`CKAN_RATE_LIMITED_MESSAGE`).
import { describe, it, expect, vi } from "vitest";
import worker, { RATE_LIMITED_MESSAGE } from "../src/worker.js";

const INIT = JSON.stringify({
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } }
});

const mcpRequest = (ip?: string) => new Request("https://example.workers.dev/mcp", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
    ...(ip ? { "CF-Connecting-IP": ip } : {})
  },
  body: INIT
});

const limiter = (success: boolean) => ({ limit: vi.fn().mockResolvedValue({ success }) });
// The Worker's Env type is its config source (strings); a binding is an object, as on Cloudflare.
const asEnv = (env: object) => env as Parameters<typeof worker.fetch>[1];

describe("Worker per-IP rate limit", () => {
  it("answers 429 with a JSON-RPC error when the limiter refuses", async () => {
    const env = { MCP_RATE_LIMITER: limiter(false) };
    const res = await worker.fetch(mcpRequest("203.0.113.7"), asEnv(env));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    const body = await res.json() as { error: { message: string } };
    expect(body.error.message).toContain("200 per minute");
    expect(env.MCP_RATE_LIMITER.limit).toHaveBeenCalledWith({ key: "203.0.113.7" });
  });

  // New here: the whole refusal against ondata's text as written in 2dfa1c9, not the code's own constant.
  it("the refusal is ondata's, byte for byte", async () => {
    const res = await worker.fetch(mcpRequest("203.0.113.7"), asEnv({ MCP_RATE_LIMITER: limiter(false) }));
    expect(await res.text()).toBe(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message:
      "Too many requests from this address to the free hosted instance of CKAN MCP Server " +
      "(limit: 200 per minute). It is meant for interactive use, not bulk work. " +
      "For bulk access install the server locally or call the portal's CKAN API directly: " +
      "https://github.com/ondata/ckan-mcp-server" } }));
    expect([...res.headers.keys()].sort()).toEqual(["access-control-allow-origin", "content-type", "retry-after"]);
  });

  it("serves the request when the limiter allows it", async () => {
    const res = await worker.fetch(mcpRequest("203.0.113.7"), asEnv({ MCP_RATE_LIMITER: limiter(true) }));
    expect(res.status).toBe(200);
  });

  it("serves the request when the binding is missing", async () => {
    const res = await worker.fetch(mcpRequest("203.0.113.7"), {});
    expect(res.status).toBe(200);
  });

  it("serves the request when the limiter throws (fail open)", async () => {
    const env = { MCP_RATE_LIMITER: { limit: vi.fn().mockRejectedValue(new Error("down")) } };
    const res = await worker.fetch(mcpRequest("203.0.113.7"), asEnv(env));
    expect(res.status).toBe(200);
  });

  it("refuses with the deployment's own text when CKAN_RATE_LIMITED_MESSAGE is set", async () => {
    const res = await worker.fetch(mcpRequest("203.0.113.7"), asEnv({ MCP_RATE_LIMITER: limiter(false), CKAN_RATE_LIMITED_MESSAGE: "Test instance: slow down." }));
    expect(res.status).toBe(429);
    expect((await res.json() as { error: { message: string } }).error.message).toBe("Test instance: slow down.");
  });

  it("an empty, blank or non-string CKAN_RATE_LIMITED_MESSAGE keeps ondata's text", async () => {
    for (const value of ["", "   ", 5]) {
      const res = await worker.fetch(mcpRequest("203.0.113.7"), asEnv({ MCP_RATE_LIMITER: limiter(false), CKAN_RATE_LIMITED_MESSAGE: value }));
      expect((await res.json() as { error: { message: string } }).error.message).toBe(RATE_LIMITED_MESSAGE);
    }
  });
});
