// Ported from ondata/ckan-mcp-server tests/integration/package-search-include-private.test.ts at bae0228 (#649;
// MIT), ahead of the baseline (docs/test-parity.md, D30). Reach (principle 1): the tool is called through the CKAN
// profile on the core (`ckanClient`), the portal answers through a fake `fetch`, and the parameters sent are read
// from the URL the portal receives instead of from axios's params, so `true` arrives as the text "true".
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __setDnsResolverForTests } from "@ondata-extended/core";
import { ckanClient, jsonResponse, mockFetch, stubPublicDns } from "./helpers.js";
import packageSearchFixture from "./fixtures/responses/package-search-success.json";

let fetchMock: ReturnType<typeof mockFetch>;

async function sentParams(args: Record<string, unknown>) {
  const client = await ckanClient();
  await client.callTool("ckan_package_search", {
    server_url: "https://www.dati.gov.it/opendata", q: "ambiente", query_parser: "default", ...args
  });
  const url = fetchMock.mock.calls.map(([u]) => new URL(String(u))).find((u) => u.pathname.includes("package_search"));
  return Object.fromEntries(url!.searchParams);
}

describe("ckan_package_search include_private", () => {
  beforeEach(() => {
    stubPublicDns();
    fetchMock = mockFetch(async () => jsonResponse(packageSearchFixture));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    __setDnsResolverForTests(null);
  });

  // podatki.gov.si answers 400 "Invalid search parameters: ['include_private']" even to `false`.
  it("is not sent by default", async () => {
    expect(await sentParams({})).not.toHaveProperty("include_private");
  });

  it("is sent when include_drafts is true", async () => {
    // A query string carries text: ondata's `true` arrives as "true".
    expect(await sentParams({ include_drafts: true })).toHaveProperty("include_private", "true");
  });
});
