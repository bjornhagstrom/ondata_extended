// Ported from ondata/ckan-mcp-server tests/integration/package-search-accent-fallback.test.ts at 1daefce (#636; MIT),
// ahead of the baseline (docs/test-parity.md, D25), and the three telemetry tests of 8f2c6ba (#638, D27). Reach
// (principle 1): the tool is called through the CKAN profile on the core (`ckanClient`), the portal answers through a
// fake `fetch`, and the `q` sent is read from the URL the portal receives instead of from axios's params; each call
// gets a new engine, so no cache reset is needed. The telemetry is read with `takeSearchResults` on the call's server
// instance. Expectations unchanged.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __setDnsResolverForTests } from "@ondata-extended/core";
import { ckanClient, jsonResponse, mockFetch, stubPublicDns, takeSearchResults } from "./helpers.js";
import packageSearchFixture from "./fixtures/responses/package-search-success.json";

let fetchMock: ReturnType<typeof mockFetch>;
let lastServer: object;

const emptyResult = { ...packageSearchFixture, result: { ...packageSearchFixture.result, count: 0, results: [] } };

async function search(args: Record<string, unknown>) {
  const client = await ckanClient();
  lastServer = client.server;
  // query_parser fixed so that no parser probe is sent: only the search and its retry.
  const result = await client.callTool("ckan_package_search", {
    server_url: "https://www.dati.gov.it/opendata", page_size: 1, query_parser: "default", ...args
  });
  return result.content[0].text;
}

const sentQueries = () =>
  fetchMock.mock.calls
    .map(([url]) => new URL(String(url)))
    .filter((url) => url.pathname.includes("package_search"))
    .map((url) => String(url.searchParams.get("q")));

describe("ckan_package_search accent fallback", () => {
  beforeEach(() => {
    stubPublicDns();
    // The accented query finds nothing, the accent-stripped one finds the fixture.
    fetchMock = mockFetch(async (input) => {
      const q = String(new URL(String(input)).searchParams.get("q"));
      return jsonResponse(/città/.test(q) ? emptyResult : packageSearchFixture);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    __setDnsResolverForTests(null);
  });

  it("keeps the content_recent date clause in the retry", async () => {
    await search({ q: "città", content_recent: true, content_recent_days: 1 });
    const [first, retry] = sentQueries();
    expect(first).toContain("città");
    expect(retry).toContain("citta");
    expect(retry).not.toContain("città");
    expect(retry).toContain("issued:[");
    expect(retry).toContain("metadata_created:[NOW-1DAYS TO NOW]");
    expect(retry).toBe(first.replace("città", "citta"));
  });

  it("reports the retried query as effective_query in JSON", async () => {
    const text = await search({ q: "città", content_recent: true, content_recent_days: 1, response_format: "json" });
    const retry = sentQueries()[1];
    expect(JSON.parse(text).effective_query).toBe(retry);
  });

  it("reports the retried query as the Effective Query in markdown", async () => {
    const text = await search({ q: "città", content_recent: true, content_recent_days: 1 });
    const retry = sentQueries()[1];
    expect(text).toContain(`**Effective Query**: ${retry}`);
    expect(text).not.toMatch(/\*\*Effective Query\*\*: .*città/);
  });

  describe("with the clock fixed", () => {
    // Both requests resolve NOW on their own; a fixed clock makes them comparable.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-15T12:00:00.000Z"));
    });
    afterEach(() => vi.useRealTimers());

    it("converts NOW on issued in the retry as in the first request", async () => {
      await search({ q: "città AND issued:[NOW-1YEAR TO *]" });
      const [first, retry] = sentQueries();
      expect(first).toBe("città AND issued:[2025-12-15T12:00:00.000Z TO *]");
      expect(retry).toBe("citta AND issued:[2025-12-15T12:00:00.000Z TO *]");
    });
  });

  it("keeps the first query when the retry finds nothing too", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(emptyResult));
    const json = JSON.parse(await search({ q: "città", content_recent: true, content_recent_days: 1, response_format: "json" }));
    const [first, retry] = sentQueries();
    expect(retry).toContain("issued:[");
    expect(json.count).toBe(0);
    expect(json.effective_query).toBe(first);

    fetchMock.mockClear();
    const plain = JSON.parse(await search({ q: "città", response_format: "json" }));
    expect(sentQueries()).toEqual(["città", "citta"]);
    expect(plain.effective_query).toBeUndefined();

    const markdown = await search({ q: "città" });
    expect(markdown).not.toContain("retried with accent-stripped query");
  });

  describe("telemetry accent_retry", () => {
    it("is 'used' when the retry found results", async () => {
      await search({ q: "città", response_format: "json" });
      expect(takeSearchResults(lastServer)?.accent_retry).toBe("used");
    });

    it("is 'empty' when the retry found nothing too", async () => {
      fetchMock.mockImplementation(async () => jsonResponse(emptyResult));
      await search({ q: "città", content_recent: true, content_recent_days: 1 });
      expect(takeSearchResults(lastServer)?.accent_retry).toBe("empty");
    });

    it("is absent when no retry ran", async () => {
      await search({ q: "citta", response_format: "json" });
      const taken = takeSearchResults(lastServer);
      expect(taken).not.toBeNull();
      expect(taken).not.toHaveProperty("accent_retry");
    });
  });

  it("retries a plain accented query without a date clause", async () => {
    const text = await search({ q: "città", response_format: "json" });
    expect(sentQueries()).toEqual(["città", "citta"]);
    expect(JSON.parse(text).effective_query).toBe("citta");
  });
});
