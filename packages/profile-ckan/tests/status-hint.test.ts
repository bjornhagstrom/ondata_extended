// Ported from ondata/ckan-mcp-server tests/integration/status-hint.test.ts at 09e8cdc (MIT).
// Reach: the fake network moved from axios to fetch (helpers.ts) and the tool is called through
// the CKAN profile on the core; ondata's axios timeout (ECONNABORTED) becomes a fetch that never
// answers until the 50 ms CKAN_TIMEOUT_MS aborts it, its 404 rejection a 404 response.
// Expectations unchanged. Includes the test added in ondata 81fad15 (#600, D16) and those of 294145e (#630, D19).
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { __setDnsResolverForTests } from "@ondata-extended/core";
import { ckanClient, fetchedUrl, jsonResponse, mockFetch, stubPublicDns } from "./helpers.js";

const hang = (_input: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    // The 50 ms can run out before `fetch` is called (a cold start): an aborted signal fires no more events.
    if (init?.signal?.aborted) return reject(new DOMException("aborted", "AbortError"));
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });

async function callStatus(serverUrl: string) {
  const client = await ckanClient({ CKAN_TIMEOUT_MS: "50" });
  return client.callTool("ckan_status_show", { server_url: serverUrl });
}

describe("ckan_status_show on a site that is not the CKAN API", () => {
  beforeEach(() => {
    stubPublicDns();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    __setDnsResolverForTests(null);
  });

  it.each([
    ["timeout", hang, "Request timeout"],
    ["404", async () => jsonResponse({}, { status: 404 }), "CKAN API error (404)"]
  ])("on %s points at discovery, not at itself", async (_label, impl, message) => {
    mockFetch(impl as never);

    const result = await callStatus("https://open.ottawa.ca");
    const text = result.content[0].text;

    expect(result.isError).toBe(true);
    expect(text).toContain(message);
    expect(text).toContain("ckan_find_portals");
    expect(text).not.toContain("call `ckan_status_show`");
  });

  it("keeps the migration notice when a migrated portal times out", async () => {
    mockFetch(hang as never);

    const result = await callStatus("https://catalog.data.gov");
    const text = result.content[0].text;

    expect(result.isError).toBe(true);
    expect(text).toContain("stopped being a CKAN portal");
    expect(text).not.toContain("ckan_find_portals");
  });

  it("on data.europa.eu says it is not CKAN, not that it is offline", async () => {
    mockFetch(async () => jsonResponse({}, { status: 404 }));

    const result = await callStatus("https://data.europa.eu");
    const text = result.content[0].text;

    expect(result.isError).toBe(true);
    expect(text).toContain("not a CKAN portal");
    expect(text).not.toContain("offline");
  });

  it("routes open.toronto.ca to its CKAN API host", async () => {
    const fetch = mockFetch(async () =>
      jsonResponse({ success: true, result: { ckan_version: "2.10", site_title: "Toronto", site_url: "https://open.toronto.ca" } })
    );

    const result = await callStatus("https://open.toronto.ca");

    expect(result.isError).toBeFalsy();
    expect(fetchedUrl(fetch)).toContain("ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/status_show");
  });
});

// ondata 294145e (#630, D19). Reach: the portal answers per action through a fake `fetch` (a status and an empty
// JSON body for a refusal) instead of axios rejections; the probe's `rows` is read from the URL the portal receives.
describe("ckan_status_show when only status_show is blocked (#628)", () => {
  beforeEach(() => {
    stubPublicDns();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    __setDnsResolverForTests(null);
  });

  const byAction = (status: number, searchOk: boolean) => async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/status_show")) return jsonResponse({}, { status, statusText: "Forbidden" });
    if (searchOk) return jsonResponse({ success: true, result: { count: 61365, results: [] } });
    return jsonResponse({}, { status: 404 });
  };

  it.each([403, 404])("%s on status_show with a working search: online, with the dataset count", async (status) => {
    const fetch = mockFetch(byAction(status, true));

    const result = await callStatus("https://example.org/data");
    const text = result.content[0].text;

    expect(result.isError).toBeFalsy();
    expect(text).toContain("✅ Online (the CKAN API answers searches)");
    expect(text).toContain("**Datasets**: 61365");
    expect(text).toContain(`CKAN API error (${status})`);
    expect(text).not.toContain("offline or not a valid CKAN instance");
    const search = fetch.mock.calls.map(([u]) => new URL(String(u))).find((u) => u.pathname.endsWith("/package_search"));
    expect(search?.searchParams.get("rows")).toBe("0");
  });

  // New here (not in ondata, whose 294145e reads the text only): the structured answer.
  it("structured answer says status_show is blocked and gives the dataset count", async () => {
    mockFetch(byAction(403, true));

    const result = await callStatus("https://example.org/data");

    expect(result.structuredContent).toEqual({
      status_show_available: false,
      status_show_error: expect.stringContaining("CKAN API error (403)"),
      package_count: 61365,
    });
  });

  it("caps the text like every other answer", async () => {
    mockFetch(byAction(403, true));

    const result = await callStatus(`https://example.org/${"a".repeat(60000)}`);
    const text = result.content[0].text;

    expect(result.isError).toBeFalsy();
    expect(text).toContain("[Response truncated at 50000 characters]");
    expect(text.length).toBeLessThan(50100);
  });

  it("search failing too keeps the not-CKAN message", async () => {
    mockFetch(byAction(403, false));

    const result = await callStatus("https://example.org/data");

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("offline or not a valid CKAN instance");
    expect(result.content[0].text).toContain("ckan_find_portals");
  });

  it("a 500 on status_show is not probed", async () => {
    const fetch = mockFetch(async (input) => {
      if (new URL(String(input)).pathname.endsWith("/status_show")) return jsonResponse({}, { status: 500 });
      return jsonResponse({ success: true, result: { count: 1, results: [] } });
    });

    const result = await callStatus("https://example.org/data");

    expect(result.isError).toBe(true);
    expect(fetch.mock.calls.some(([u]) => new URL(String(u)).pathname.endsWith("/package_search"))).toBe(false);
  });
});
