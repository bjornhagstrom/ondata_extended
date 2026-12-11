// Ported from ondata/ckan-mcp-server tests/integration/http-status-phrase.test.ts at 7c327d3
// (#633; MIT), ahead of the baseline (docs/test-parity.md, D18). Reach (principle 1): every request
// goes through the core and a stubbed `fetch`, so the CKAN answers that ondata's test took from a
// mocked axios are routed by URL here; ondata's separate "CKAN on Workers" case is the same path
// as its Node case here (D2, D9), so its 400 is the 400 below. The DNS stub and the expectations
// are ondata's; 423 and 503 are ours.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setDnsResolverForTests } from "@ondata-extended/core";
import { httpStatusPhrase, makeCkanRequest } from "../src/utils/http.js";
import { querySparqlEndpoint } from "../src/tools/sparql.js";
import { getMqaQuality } from "../src/tools/quality.js";
import { ckanClient, ckanContext, jsonResponse, mockFetch, stubPublicDns } from "./helpers.js";

// The reason phrase is free text chosen by the server that answers: error messages
// name the standard phrase for the status instead.
const PHRASE = `Custom phrase from the server ${"x".repeat(300)}`;
const SERVER = "https://www.dati.gov.it/opendata";
const NO_CACHE = { cache: false, rateLimit: false };

const answer = (status: number, body = "<html></html>") =>
  new Response(body, { status, statusText: PHRASE, headers: { "content-type": "text/html" } });

/** CKAN's package_show answers; every other request gets `other()`. */
const ckanThen = (other: () => Response) => async (input: string | URL | Request) =>
  String(input).includes("/api/3/action/package_show")
    ? jsonResponse({ success: true, result: { id: "x", name: "x", identifier: "x" } })
    : other();

describe("HTTP status phrase in error messages", () => {
  beforeEach(() => {
    mockFetch(async () => answer(400));
    // Resolve every hostname to a public IP so tests stay offline.
    stubPublicDns();
  });
  afterEach(() => {
    __setDnsResolverForTests(null);
    vi.unstubAllGlobals();
  });

  it('names the standard phrase, or "Unknown error" for an unassigned status', () => {
    expect(httpStatusPhrase(404)).toBe("Not Found");
    expect(httpStatusPhrase(503)).toBe("Service Unavailable");
    expect(httpStatusPhrase(499)).toBe("Unknown error");
  });

  // ondata's list, not the core's: the core names 423 "Locked", ondata does not.
  it("keeps ondata's list where the core's names more statuses", () => {
    expect(httpStatusPhrase(423)).toBe("Unknown error");
  });

  it.each([[400, "Bad Request"], [499, "Unknown error"], [503, "Service Unavailable"]])("CKAN: %i", async (status, phrase) => {
    mockFetch(async () => answer(status));
    const err = await makeCkanRequest(ckanContext(), SERVER, "package_search", {}, NO_CACHE).then(() => new Error("resolved"), (e: Error) => e);
    expect(err.message).toBe(`CKAN API error (${status}): ${phrase}`);
  });

  it("SPARQL endpoint", async () => {
    const err = await querySparqlEndpoint(ckanContext(), "https://query.wikidata.org/sparql", "SELECT * WHERE { }").catch(e => e);
    expect(err.message).toBe("SPARQL endpoint error (400): Bad Request");
  });

  it("MQA score", async () => {
    mockFetch(ckanThen(() => answer(400)));
    const err = await getMqaQuality(ckanContext(), SERVER, "x").catch(e => e);
    expect(err.message).toBe("MQA API error: 400 Bad Request");
  });

  it("MQA metrics, read when the v2 score is missing", async () => {
    let mqaCalls = 0;
    mockFetch(ckanThen(() => (mqaCalls++ === 0 ? new Response("No v2 metrics found", { status: 404 }) : answer(400))));
    const err = await getMqaQuality(ckanContext(), SERVER, "x").catch(e => e);
    expect(err.message).toContain("MQA metrics error: 400 Bad Request");
  });

  it("datashades.info portal list", async () => {
    const client = await ckanClient();
    const result = await client.callTool("ckan_find_portals", { country: "Italy" });
    expect(result.content[0].text).toContain("datashades.info returned 400 Bad Request");
    expect(result.content[0].text).not.toContain("Custom phrase");
  });
});
