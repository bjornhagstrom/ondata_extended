/**
 * The Skosmos adapter end to end: real engine, real MCP client (in memory), and the network replaced by answers
 * recorded from Finto's REST API for YSO on 2026-12-07 (tests/fixtures/skosmos). Every request still passes the core's
 * guards; only `fetch` and DNS are stubbed. The stub serves a recording by endpoint and concept, and records each URL
 * so the tests can check what was asked.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { __setDnsResolverForTests, createEngine, createMcpServer, registerProfiles } from "@ondata-extended/core";
import type { InstanceEntry } from "@ondata-extended/profile-contract";
import { createSkosProfile, type VocabExt } from "../src/index.js";

const FIX = join(import.meta.dirname, "fixtures", "skosmos");
const fixture = (name: string) => readFileSync(join(FIX, `${name}.body`), "utf8");
const REST = "https://api.finto.fi/rest/v1/yso/";
const BASE = "http://www.yso.fi/onto/yso/";
const BIG_DATA = `${BASE}p27202`;

const YSO: InstanceEntry<VocabExt>[] = [{ id: "yso", baseUrl: REST, ext: { adapter: "skosmos", conceptUriBase: BASE, defaultLang: "en" } }];

let requested: URL[] = [];
/** Answers that replace the recordings for one test, by endpoint. */
const overrides = new Map<string, () => Response>();
const json = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "application/json; charset=utf-8" } });

function answer(url: URL): Response {
  const endpoint = url.pathname.slice(new URL(REST).pathname.length);
  const override = overrides.get(endpoint);
  if (override) return override();
  const uri = url.searchParams.get("uri");
  if (uri && uri !== BIG_DATA) return new Response("404 Bad Request : no concept found with given uri", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  switch (endpoint) {
    case "": return json(fixture("vocab"));
    case "vocabularyStatistics": return json(fixture("statistics"));
    case "search": return json(fixture(url.searchParams.get("query")!.startsWith("*") ? "search" : "suggest-dat"));
    case "data": return json(fixture("data-p27202"));
    case "broader": case "narrower": case "related": case "broaderTransitive": return json(fixture(`${endpoint}-p27202`));
    case "topConcepts": return json(fixture("topConcepts"));
    default: return new Response("unexpected", { status: 599 });
  }
}

beforeEach(() => {
  requested = [];
  overrides.clear();
  __setDnsResolverForTests(async () => [{ address: "93.184.216.34", family: 4 }]);
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    requested.push(url);
    return answer(url);
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  __setDnsResolverForTests(null);
});

async function client(vocabularies: readonly InstanceEntry<VocabExt>[] = YSO) {
  const engine = createEngine({ configPrefixes: ["VOCAB"], configSource: {}, cacheOrigin: "https://t.internal" });
  const server = createMcpServer({ name: "t", version: "0" });
  registerProfiles(server, [createSkosProfile({ vocabularies })], engine);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), c.connect(b)]);
  return c;
}
const call = async (c: Client, name: string, args: Record<string, unknown>) => {
  const r = await c.callTool({ name, arguments: args });
  return { text: (r.content as { text: string }[])[0].text, isError: r.isError === true };
};
const asJson = async (c: Client, name: string, args: Record<string, unknown>) =>
  JSON.parse((await call(c, name, { ...args, response_format: "json" })).text);
const asked = (endpoint: string) => requested.filter((u) => u.pathname === `${new URL(REST).pathname}${endpoint}`);

describe("the Skosmos adapter", () => {
  it("describes the vocabulary from its REST root and statistics", async () => {
    const { info } = await asJson(await client(), "vocab_scheme_info", {}).then((j) => ({ info: j.scheme ?? j }));
    expect(info.title).toBe("YSO - Yleinen suomalainen ontologia");
    expect(info.uri).toBe(BASE);
    expect(info.languages).toEqual(["en", "fi", "se", "sv"]);
    expect(info.conceptCount).toBe(33320);
    expect(info.software).toBe("Skosmos");
  });

  it("reads one concept by local id or URI: labels, relations with their labels, mappings, path and dates", async () => {
    const c = await client();
    for (const id of ["p27202", BIG_DATA]) {
      const { concept } = await asJson(c, "vocab_get_concept", { id });
      expect(concept.id).toBe("p27202");
      expect(concept.uri).toBe(BIG_DATA);
      expect(concept.prefLabel).toBe("big data");
      expect(concept.lang).toBe("en");
      expect(concept.altLabels).toEqual([{ value: "iso data", lang: "fi" }, { value: "massadata", lang: "fi" }]);
      expect(concept.broader).toEqual([{ id: "p27250", uri: `${BASE}p27250`, prefLabel: "data", lang: "en" }]);
      expect(concept.related.map((r: { prefLabel: string }) => r.prefLabel).sort()).toEqual(["datafication", "research data"]);
      expect(concept.narrower).toEqual([]);
      expect(concept.mappings).toHaveLength(5);
      expect(concept.mappings).toContainEqual({ type: "closeMatch", uri: "http://www.wikidata.org/entity/Q858810" });
      expect(concept.path.map((r: { prefLabel: string }) => r.prefLabel)).toEqual(["objects", "abstract objects", "societal objects", "data", "big data"]);
      expect(concept.created).toBe("2013-10-10");
      expect(concept.modified).toBe("2023-08-30");
      expect(concept.ext.skosmos.groups.map((g: { label: string }) => g.label)).toContain("43 Information Technology. Data processing");
    }
    // Asked by URI, in the instance's language; the URI percent-encoded by the URL API.
    expect(asked("data")[0].searchParams.get("uri")).toBe(BIG_DATA);
    expect(asked("broaderTransitive")[0].searchParams.get("lang")).toBe("en");
    const md = (await call(c, "vocab_get_concept", { id: "p27202" })).text;
    expect(md).toContain("# big data");
    expect(md).not.toContain("TemaTres");
  });

  it("picks labels in the vocabulary's own default language when the instance names none", async () => {
    const c = await client([{ id: "yso", baseUrl: REST, ext: { adapter: "skosmos", conceptUriBase: BASE } }]);
    const { concept } = await asJson(c, "vocab_get_concept", { id: "p27202" });
    expect(concept.lang).toBe("fi");
    expect(concept.related.map((r: { prefLabel: string }) => r.prefLabel).sort()).toEqual(["datafikaatio", "tutkimusdata"]);
    expect(asked("broaderTransitive")[0].searchParams.get("lang")).toBe("fi");
  });

  it("answers an unknown concept as not found, from Skosmos's 404", async () => {
    const r = await call(await client(), "vocab_get_concept", { id: "p999999999" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('No concept with id "p999999999"');
    expect((await call(await client(), "vocab_broader", { id: "p999999999" })).isError).toBe(true);
  });

  it("searches labels containing the text, once per concept, and suggests by prefix", async () => {
    const c = await client();
    const hits = await asJson(c, "vocab_search_concepts", { query: "data" });
    const ids = hits.concepts.map((h: { id: string }) => h.id);
    expect(ids).toContain("p27202");
    expect(ids.filter((id: string) => id === "p22051")).toHaveLength(1);
    expect(hits.concepts.find((h: { id: string }) => h.id === "p38702").matchedLabel).toBe("compression of data");
    expect(asked("search")[0].searchParams.get("query")).toBe("*data*");
    expect(asked("search")[0].searchParams.get("lang")).toBe("en");
    const suggested = await asJson(c, "vocab_suggest", { prefix: "dat" });
    expect(suggested.concepts.length).toBeGreaterThan(0);
    expect(asked("search")[1].searchParams.get("query")).toBe("dat*");
    expect(asked("search")[1].searchParams.get("maxhits")).toBe("50");
  });

  it("lists broader, narrower, related and top concepts from their endpoints", async () => {
    const c = await client();
    expect((await asJson(c, "vocab_broader", { id: "p27202" })).concepts.map((r: { id: string }) => r.id)).toEqual(["p27250"]);
    expect((await asJson(c, "vocab_narrower", { id: "p27202" })).concepts).toEqual([]);
    expect((await asJson(c, "vocab_related", { id: "p27202" })).concepts.map((r: { id: string }) => r.id)).toEqual(["p39975", "p40081"]);
    const top = (await asJson(c, "vocab_top_concepts", {})).concepts;
    expect(top.map((r: { prefLabel: string }) => r.prefLabel)).toContain("objects");
  });

  it("offers no random concept, and says what to do", async () => {
    const r = await call(await client(), "vocab_random_concept", {});
    expect(r.isError).toBe(true);
    expect(r.text).toContain("browse from vocab_top_concepts");
  });

  it("needs the concept URI base, and says so in its own words", async () => {
    const r = await call(await client([{ id: "yso", baseUrl: REST, ext: { adapter: "skosmos" } }]), "vocab_get_concept", { id: "p27202" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("needs a concept URI base");
  });

  it("calls an answer that is not JSON a wrong address, in Skosmos's words", async () => {
    overrides.set("search", () => new Response("<html>maintenance</html>", { status: 200, headers: { "content-type": "text/html" } }));
    const r = await call(await client(), "vocab_search_concepts", { query: "data" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Skosmos vocabulary's REST root");
  });

  it("reads notes in every SKOS note property, with their language", async () => {
    const data = JSON.parse(fixture("data-p27202"));
    const node = data.graph.find((n: { uri: string }) => n.uri === BIG_DATA);
    node["skos:definition"] = [{ lang: "en", value: "Very large data sets." }, { lang: "fi", value: "Suuret aineistot." }];
    node["skos:scopeNote"] = { lang: "en", value: "Use for the phenomenon." };
    overrides.set("data", () => json(JSON.stringify(data)));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "p27202" });
    expect(concept.notes).toEqual([
      { type: "definition", value: "Very large data sets.", lang: "en", sourceType: "skos:definition" },
      { type: "definition", value: "Suuret aineistot.", lang: "fi", sourceType: "skos:definition" },
      { type: "scopeNote", value: "Use for the phenomenon.", lang: "en", sourceType: "skos:scopeNote" }
    ]);
  });
});
