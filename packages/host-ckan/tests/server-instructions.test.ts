// Ported from ondata/ckan-mcp-server tests/unit/server-instructions.test.ts at 7884ccc (#607, MIT; D21).
// Reach: ondata's `createServer(options)` is our `buildServer(engine, options)`, the CKAN profile on the core.
// Expectations unchanged. New here: the Worker sends them at initialize, and a deployment's own text replaces them.
import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer, createCkanEngine, HOSTED_ENDPOINT_INSTRUCTIONS } from "../src/server.js";
import worker from "../src/worker.js";

async function instructionsOf(server: ReturnType<typeof buildServer>) {
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client.getInstructions();
}

describe("server instructions", () => {
  it("default server (stdio, Node HTTP) sends none", async () => {
    expect(await instructionsOf(buildServer(createCkanEngine({})))).toBeUndefined();
  });

  it("hosted endpoint sends the fair-use instructions", async () => {
    const text = await instructionsOf(buildServer(createCkanEngine({}), { instructions: HOSTED_ENDPOINT_INSTRUCTIONS }));
    expect(text).toBe(HOSTED_ENDPOINT_INSTRUCTIONS);
    expect(text).toContain("Do not use it for bulk work");
  });
});

describe("the Worker's initialize", () => {
  const initialize = (env: Record<string, string>) => worker.fetch(new Request("https://c.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } })
  }), env);
  const instructionsIn = async (res: Response) => {
    const body = await res.text();
    const json = body.startsWith("{") ? body : body.split("\n").find((l) => l.startsWith("data: "))!.slice(6);
    return (JSON.parse(json) as { result: { instructions?: string } }).result.instructions;
  };

  it("sends ondata's fair-use instructions by default", async () => {
    expect(await instructionsIn(await initialize({}))).toBe(HOSTED_ENDPOINT_INSTRUCTIONS);
  });

  it("sends the deployment's own text when CKAN_HOSTED_INSTRUCTIONS is set", async () => {
    expect(await instructionsIn(await initialize({ CKAN_HOSTED_INSTRUCTIONS: "Test instance: interactive use only." })))
      .toBe("Test instance: interactive use only.");
  });

  it("an empty, blank or non-string CKAN_HOSTED_INSTRUCTIONS keeps the default", async () => {
    for (const value of ["", "   ", 5]) {
      const env = { CKAN_HOSTED_INSTRUCTIONS: value } as unknown as Record<string, string>;
      expect(await instructionsIn(await initialize(env))).toBe(HOSTED_ENDPOINT_INSTRUCTIONS);
    }
  });
});
