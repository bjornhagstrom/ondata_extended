// Ported from ondata/ckan-mcp-server tests/integration/worker-cache-telemetry.test.ts at ae59839 (#652, MIT; D30).
// Reach: ondata's Worker is our CKAN Worker on the core's handler; ondata mocked axios for CKAN and `fetch` for the
// registry and MQA, here one fake `fetch` answers every request by its URL, and "axios was called once" is "one
// CKAN request went out". ondata reset its module caches per test; here the Worker module (and with it its
// engine, cache and scheming state) is loaded afresh per test. Cache on through the Worker's env, as ondata's
// `CKAN_CACHE_ENABLED` stub. Expectations unchanged.
// New here: a call that waits on a registry download another call started is not a hit either, nor is one whose
// request fails without an answer (ondata notes the miss before sending).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import packageShowFixture from "../../profile-ckan/tests/fixtures/responses/package-show-success.json";
import mqaFixture from "../../profile-ckan/tests/fixtures/responses/mqa-v2-quality-success.json";
import packageWithIdentifier from "../../profile-ckan/tests/fixtures/responses/package-show-with-identifier.json";
import packageSearchFixture from "../../profile-ckan/tests/fixtures/responses/package-search-success.json";

const SERVER = "https://ckan.example.org";
const SCHEMA = { success: true, result: { dataset_fields: [{ field_name: "title", label: "Title" }], resource_fields: [] } };
const PORTALS = {
  portals: [{ Href: "https://a.example.org", SiteInfo: { site_title: "A", locale_default: "it" }, Coordinates: { country_name: "Italy" }, Version: "2.10", Plugins: [], DatasetsNumber: 1, OrgNumber: 1, status: "active" }]
};
const ENV = { CKAN_CACHE_ENABLED: "true" }; // off by default under Vitest

type Answer = (url: URL) => unknown | Promise<unknown>;
let lines: string[];
let worker: { fetch(request: Request, env: Record<string, string>): Promise<Response> };
let fetchMock: ReturnType<typeof vi.fn>;
let setDns: (typeof import("@ondata-extended/core"))["__setDnsResolverForTests"];

/** Answers CKAN actions as ondata's axios mock did, the registry and MQA as its `fetch` stub. */
function answer(ckan: Answer, other: Answer = () => PORTALS): void {
  fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = url.pathname.includes("/api/3/action/") ? await ckan(url) : await other(url);
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
}

const defaultCkan: Answer = (url) => {
  if (url.pathname.endsWith("scheming_dataset_schema_show")) return SCHEMA;
  if (url.pathname.endsWith("package_search")) return packageSearchFixture;
  return packageShowFixture;
};

async function callTool(name: string, args: Record<string, unknown>): Promise<void> {
  const request = new Request("https://worker.example.org/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
  });
  await (await worker.fetch(request, ENV)).text();
}

/** The Worker's log lines, one per tool call, in the order they were written. */
const logged = () => lines.map((l) => JSON.parse(l) as { tool: string; id?: string; cache_hit?: boolean; status: string });
const show = (id: string) => callTool("ckan_package_show", { server_url: SERVER, id });
const ckanRequests = () =>
  fetchMock.mock.calls.filter(([input]) => String(input instanceof Request ? input.url : input).includes("/api/3/action/")).length;

describe("Worker telemetry: cache_hit", () => {
  beforeEach(async () => {
    vi.resetModules();
    worker = (await import("../src/worker.js")).default as unknown as typeof worker;
    // The core module the fresh Worker loaded, not a copy from before the reset.
    setDns = (await import("@ondata-extended/core")).__setDnsResolverForTests;
    setDns(async () => [{ address: "93.184.216.34", family: 4 }]);
    lines = [];
    vi.spyOn(console, "log").mockImplementation((line) => { lines.push(String(line)); });
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer(defaultCkan);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setDns(null);
  });

  it("package_show: a cached schema does not make an uncached dataset a hit", async () => {
    await show("one");
    await show("two"); // schema from the cache, dataset from the portal
    await show("two"); // both from the cache
    expect(logged().map((l) => [l.status, l.cache_hit])).toEqual([["ok", false], ["ok", false], ["ok", true]]);
  });

  it("find_portals reports its own cache, not the previous call's", async () => {
    await show("one");
    await show("one");
    await callTool("ckan_find_portals", { country: "Italy" });
    await callTool("ckan_find_portals", { country: "Italy" });
    expect(logged().map((l) => l.cache_hit)).toEqual([false, true, false, true]);
  });

  // The metadata comes from the cache, the quality data from data.europa.eu every time.
  it.each(["ckan_get_mqa_quality", "ckan_get_mqa_quality_details"])("%s is not a hit when only the metadata is cached", async (tool) => {
    answer(() => packageWithIdentifier, () => mqaFixture);
    const args = { server_url: "https://www.dati.gov.it/opendata", dataset_id: "example-dataset-italia" };
    await callTool(tool, args);
    await callTool(tool, args);
    expect(ckanRequests()).toBe(1);
    expect(logged().map((l) => [l.status, l.cache_hit])).toEqual([["ok", false], ["ok", false]]);
  });

  it("is absent for a call that never looks anything up", async () => {
    await show("one");
    await callTool("ckan_package_show", {});
    expect(logged()[1].status).toBe("error");
    expect(logged()[1]).not.toHaveProperty("cache_hit");
  });

  it("keeps concurrent requests apart", async () => {
    await show("cached");
    lines = [];
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    answer(async (url) => {
      if (url.pathname.endsWith("package_show")) await gate;
      return defaultCkan(url);
    });
    const slow = show("slow");
    await show("cached"); // starts and ends while the slow one waits for the portal
    release();
    await slow;
    expect(logged().map((l) => [l.id, l.cache_hit])).toEqual([["cached", true], ["slow", false]]);
  });

  // Ours: a request that fails without an answer still went out (review 2026-12-26).
  it("a cached lookup and a failed request make a miss", async () => {
    answer(() => packageWithIdentifier, () => { throw new TypeError("fetch failed"); });
    const args = { server_url: "https://www.dati.gov.it/opendata", dataset_id: "example-dataset-italia" };
    await callTool("ckan_get_mqa_quality", args);
    await callTool("ckan_get_mqa_quality", args); // metadata from the cache, MQA fails again
    expect(ckanRequests()).toBe(1);
    expect(logged().map((l) => [l.status, l.cache_hit])).toEqual([["error", false], ["error", false]]);
  });

  it("a call whose only request fails is a miss, as in ondata", async () => {
    answer(() => { throw new TypeError("fetch failed"); });
    await show("one");
    expect(logged().map((l) => [l.status, l.cache_hit])).toEqual([["error", false]]);
  });

  // Ours: the second call sends nothing itself, so only the profile's own note says it was no hit.
  it("find_portals sharing another call's download is not a hit", async () => {
    answer(defaultCkan, async () => { await new Promise((r) => setTimeout(r, 20)); return PORTALS; });
    await Promise.all([
      callTool("ckan_find_portals", { country: "Italy" }),
      callTool("ckan_find_portals", { country: "Italy" })
    ]);
    const registry = fetchMock.mock.calls.filter(([input]) => String(input instanceof Request ? input.url : input).includes("datashades")).length;
    expect(registry).toBe(1);
    expect(logged().map((l) => l.cache_hit)).toEqual([false, false]);
  });
});
