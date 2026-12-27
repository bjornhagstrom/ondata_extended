// Ported from ondata/ckan-mcp-server tests/integration/datastore-lost-filters.test.ts at be308a2 (#656; MIT), ahead
// of the baseline (docs/test-parity.md, D32). Reach (principle 1): the tool is called through the CKAN profile on the
// core, the portal answers through a fake `fetch` (GET and POST told apart by method, as ondata's axios.get and
// axios.post). One client per test, so the second search of the first test meets the first one's cache.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __setDnsResolverForTests } from "@ondata-extended/core";
import { ckanClient, jsonResponse, mockFetch, stubPublicDns } from "./helpers.js";

const ALL = { success: true, result: { resource_id: "r1", fields: [{ id: "type", type: "text" }], records: [{ type: "Restaurant" }, { type: "Bar" }], total: 2 } };
const FILTERED = { success: true, result: { ...ALL.result, records: [{ type: "Bar" }], total: 1, filters: { type: "Bar" } } };

/** The portal answers `get` to GET and `post` to POST. */
function portal(get: unknown, post: unknown = get) {
  return mockFetch(async (_input, init) => jsonResponse((init?.method ?? "GET") === "POST" ? post : get));
}

const posts = (fn: ReturnType<typeof mockFetch>) => fn.mock.calls.filter(([, init]) => init?.method === "POST");

async function searcher() {
  const client = await ckanClient({ CKAN_CACHE_ENABLED: "true" });
  return async (args: Record<string, unknown> = {}) => {
    const res = await client.callTool("ckan_datastore_search", {
      server_url: "https://donnees.montreal.ca", resource_id: "r1", response_format: "json", ...args
    });
    return { isError: Boolean(res.isError), json: JSON.parse(res.content[0].text) };
  };
}

// donnees.montreal.ca drops `filters` on GET and answers with the whole table (2026-12-24).
// CKAN repeats in its answer the filters it applied: that is how the loss shows.
describe("ckan_datastore_search when the portal loses the filters", () => {
  beforeEach(() => {
    stubPublicDns();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    __setDnsResolverForTests(null);
  });

  it("sends the same query by POST, and does it again from the cache", async () => {
    const fetch = portal(ALL, FILTERED);
    const search = await searcher();

    for (let i = 0; i < 2; i++) {
      const { json } = await search({ filters: { type: "Bar" } });
      expect(json.total).toBe(1);
      expect(json.records).toEqual([{ type: "Bar" }]);
    }

    expect(posts(fetch)).toHaveLength(1);
    expect(JSON.parse(String(posts(fetch)[0][1]?.body))).toMatchObject({ resource_id: "r1", filters: '{"type":"Bar"}' });
  });

  it("fails instead of returning unfiltered rows when POST loses them too", async () => {
    portal(ALL);
    const { isError, json } = await (await searcher())({ filters: { type: "Bar" } });

    expect(isError).toBe(true);
    expect(json.error).toContain("ignored `filters`");
    expect(json).not.toHaveProperty("records");
  });

  it("does not send a second request when the filters were applied", async () => {
    const fetch = portal(FILTERED);
    expect((await (await searcher())({ filters: { type: "Bar" } })).json.total).toBe(1);
    expect(posts(fetch)).toHaveLength(0);
  });

  it.each([["no filters", {}], ["empty filters", { filters: {} }]])("does not send a second request with %s", async (_label, args) => {
    const fetch = portal(ALL);
    expect((await (await searcher())(args)).json.total).toBe(2);
    expect(posts(fetch)).toHaveLength(0);
  });
});
