// Ported from ondata/ckan-mcp-server tests/integration/package-search-match-all.test.ts at 4ed87ef (#608; MIT),
// ahead of the baseline (docs/test-parity.md, D19). Reach (principle 1): the tool is called through the CKAN
// profile on the core (`ckanClient`), the portal answers through a fake `fetch`, and the `q` sent is read from the
// URL the portal receives instead of from axios's params. Expectations unchanged.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __setDnsResolverForTests } from "@ondata-extended/core";
import { ckanClient, jsonResponse, mockFetch, stubPublicDns } from "./helpers.js";
import packageSearchFixture from "./fixtures/responses/package-search-success.json";

let fetchMock: ReturnType<typeof mockFetch>;

async function search(q: string) {
  const client = await ckanClient();
  return client.callTool("ckan_package_search", { server_url: "https://www.dati.gov.it/opendata", q, page_size: 1 });
}

const sentQueries = () =>
  fetchMock.mock.calls
    .map(([url]) => new URL(String(url)))
    .filter((url) => url.pathname.includes("package_search"))
    .map((url) => url.searchParams.get("q"));

describe("ckan_package_search with a bare wildcard", () => {
  beforeEach(() => {
    stubPublicDns();
    fetchMock = mockFetch(async () => jsonResponse(packageSearchFixture));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    __setDnsResolverForTests(null);
  });

  it("sends q=*:* when q is *", async () => {
    await search("*");
    expect(sentQueries()).toContain("*:*");
    expect(sentQueries()).not.toContain("*");
  });

  it("leaves a real query alone", async () => {
    await search("ambiente");
    expect(sentQueries()).toContain("ambiente");
  });
});
