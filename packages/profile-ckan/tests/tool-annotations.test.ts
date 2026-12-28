/**
 * Ported from ondata/ckan-mcp-server tests/integration/tool-annotations.test.ts (3c9b135, #663):
 * every tool that queries a caller-supplied CKAN portal is marked open world in tools/list.
 */

import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createEngine, createMcpServer, registerProfiles } from "@ondata-extended/core";
import { createCkanProfile } from "../src/index.js";

describe("tools/list annotations", () => {
  it("marks tools that query a caller-supplied CKAN portal as open world", async () => {
    const engine = createEngine({ configPrefixes: ["CKAN"], configSource: { VITEST: "true" }, cacheOrigin: "https://ckan-mcp-cache.internal" });
    const server = createMcpServer({ name: "ckan-mcp-server", version: "0.0.0" });
    registerProfiles(server, [createCkanProfile()], engine);
    const client = new Client({ name: "test-client", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const { tools } = await client.listTools();
      const portalTools = tools.filter(tool => tool.inputSchema.properties?.server_url);
      expect(portalTools.length).toBeGreaterThan(0);
      for (const tool of portalTools) {
        expect(tool.annotations?.openWorldHint, tool.name).toBe(true);
      }
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });
});
