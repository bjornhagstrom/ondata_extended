/**
 * The Skosmos adapter end to end: real engine, real MCP client (in memory), and the network replaced by answers
 * recorded from Finto's REST API for YSO on 2026-12-07 (tests/fixtures/skosmos; search answers with and without `unique`). Every request still passes the core's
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
const overrides = new Map<string, (url: URL) => Response>();
const json = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "application/json; charset=utf-8" } });

function answer(url: URL): Response {
  const endpoint = url.pathname.slice(new URL(REST).pathname.length);
  const override = overrides.get(endpoint);
  if (override) return override(url);
  const uri = url.searchParams.get("uri");
  if (uri && uri !== BIG_DATA) return new Response(fixture("data-missing"), { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  switch (endpoint) {
    case "": return json(fixture("vocab"));
    case "vocabularyStatistics": return json(fixture("statistics"));
    // Recorded with and without `unique` (one row per concept, or one per matching label).
    case "search": return json(fixture(`${url.searchParams.get("query")!.startsWith("*") ? "search" : "suggest-dat"}${url.searchParams.get("unique") === "true" ? "-unique" : ""}`));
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

async function client(vocabularies: readonly InstanceEntry<VocabExt>[] = YSO, configSource: Record<string, string> = {}) {
  const engine = createEngine({ configPrefixes: ["VOCAB"], configSource, cacheOrigin: "https://t.internal" });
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
    // In the instance's language: the root is asked with `lang`.
    expect(info.title).toBe("YSO - General Finnish ontology");
    expect(asked("")[0].searchParams.get("lang")).toBe("en");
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
    const broader = await call(await client(), "vocab_broader", { id: "p999999999" });
    expect(broader.isError).toBe(true);
    expect(broader.text).toContain('No concept with id "p999999999"');
  });

  it("searches labels in every language, once per concept, without collections, and says when the list was cut", async () => {
    // An installation that ignores `unique`: a row per matching label (Finto's answer without it).
    overrides.set("search", () => json(fixture("search")));
    const c = await client();
    const hits = await asJson(c, "vocab_search_concepts", { query: "data", limit: 200 });
    const ids: string[] = hits.concepts.map((h: { id: string }) => h.id);
    const raw = JSON.parse(fixture("search")).results as { uri: string; type: string[] }[];
    expect(new Set(ids).size).toBe(ids.length);
    // p22051 matched on a hidden label and on its preferred label: no matched label shown.
    expect(hits.concepts.find((h: { id: string }) => h.id === "p22051").matchedLabel).toBeUndefined();
    // data compression (p38702) also matched on its preferred label; open data (p26655) only on "avoin data".
    expect(hits.concepts.find((h: { id: string }) => h.id === "p38702").matchedLabel).toBeUndefined();
    expect(hits.concepts.find((h: { id: string }) => h.id === "p26655").matchedLabel).toBe("avoin data");
    // The recording's concept groups are not hits.
    expect(raw.some((r) => r.uri.endsWith("/p26553"))).toBe(true);
    expect(ids).not.toContain("p26553");
    // 200 rows came back, the limit asked for: the list may be cut, and the answer says so.
    expect(raw).toHaveLength(200);
    expect(hits.capped).toBe(true);
    expect((await call(c, "vocab_search_concepts", { query: "data" })).text).toContain("The service stopped at its limit");
    const q = asked("search")[0].searchParams;
    expect([q.get("query"), q.get("labellang"), q.get("lang"), q.get("maxhits"), q.get("unique")]).toEqual(["*data*", "en", null, "200", "true"]);
    // The recording has several rows per concept (as from an installation that ignores `unique`): still one hit each.
    expect(raw.length).toBeGreaterThan(ids.length);
  });

  it("reads Finto's answers with one row per concept: every row a hit, cut only at the limit", async () => {
    const c = await client();
    const hits = await asJson(c, "vocab_search_concepts", { query: "data", limit: 200 });
    const raw = JSON.parse(fixture("search-unique")).results as { uri: string; type: string[] }[];
    expect(new Set(raw.map((r) => r.uri)).size).toBe(raw.length);
    // 164 rows, below the 200 asked for: not cut. The two concept groups (p26553, p26542) are still left out.
    expect(raw).toHaveLength(164);
    expect(hits.capped).toBeUndefined();
    expect(hits.count).toBe(162);
    expect(hits.concepts.map((h: { id: string }) => h.id)).not.toContain("p26542");
    expect(hits.concepts.find((h: { id: string }) => h.id === "p22051").matchedLabel).toBeUndefined();
    const suggested = await asJson(c, "vocab_suggest", { prefix: "dat" });
    const rows50 = JSON.parse(fixture("suggest-dat-unique")).results as { uri: string }[];
    expect(rows50).toHaveLength(50);
    expect(suggested.count).toBe(50);
    expect(suggested.capped).toBe(true);
  });

  /** A search answer of these rows: uri under the YSO base, preferred label, and the other label that matched with its field. */
  const rows = (...r: [string, string, string?, string?][]) =>
    json(JSON.stringify({ uri: "", results: r.map(([id, pref, other, field = "altLabel"]) => ({ uri: `${BASE}${id}`, type: ["skos:Concept"], prefLabel: pref, lang: "en", ...(other ? { [field]: other } : {}) })) }));

  it("asks a phrase that found nothing once more by its longest word, and keeps the rows whose label holds the phrase", async () => {
    // As on a Lucene text index: a phrase with a wildcard finds nothing, a single word does.
    overrides.set("search", (url) => {
      const q = url.searchParams.get("query");
      if (q === "*computerized*") return rows(["c1", "Library automation", "Computerized documentation"], ["c1", "Library automation", "Computerized libraries"], ["c2", "Catalogues", "Computerized catalogues"]);
      return rows();
    });
    const c = await client();
    const hits = await asJson(c, "vocab_search_concepts", { query: "Computerized  Libraries" });
    expect(hits.concepts.map((h: { id: string; matchedLabel?: string }) => [h.id, h.matchedLabel])).toEqual([["c1", "Computerized libraries"]]);
    const qs = asked("search").map((u) => [u.searchParams.get("query"), u.searchParams.get("unique")]);
    // The second request lists every matching label (no `unique`), since the one holding the phrase may not be shown.
    expect(qs).toEqual([["*Computerized  Libraries*", "true"], ["*computerized*", null]]);
  });

  it("suggests from the longest word when a phrase found nothing, keeping labels that start with the phrase", async () => {
    overrides.set("search", (url) => (url.searchParams.get("query") === "library*"
      ? rows(["c1", "Library automation"], ["c3", "Library administration"], ["c4", "Library", "Library automation systems"])
      : rows()));
    const suggested = await asJson(await client(), "vocab_suggest", { prefix: "library aut" });
    expect(suggested.concepts.map((h: { id: string }) => h.id)).toEqual(["c1", "c4"]);
    expect(suggested.capped).toBe(false);
    expect(asked("search").map((u) => u.searchParams.get("query"))).toEqual(["library aut*", "library*"]);
  });

  it("asks by the longest word wherever it stands, split as a text index splits it", async () => {
    overrides.set("search", (url) => (url.searchParams.get("query") === "*education*" || url.searchParams.get("query") === "*educ*"
      ? rows(["c1", "Art education"], ["c2", "Music education"], ["c3", "Education", "Art education (general)"])
      : rows()));
    const c = await client();
    expect((await asJson(c, "vocab_search_concepts", { query: "art education" })).concepts.map((h: { id: string }) => h.id)).toEqual(["c1", "c3"]);
    // Suggestions: the longest word is not the first, so it is asked anywhere in a label, and labels must start with the phrase.
    expect((await asJson(c, "vocab_suggest", { prefix: "art educ" })).concepts.map((h: { id: string }) => h.id)).toEqual(["c1", "c3"]);
    expect(asked("search").map((u) => u.searchParams.get("query"))).toEqual(["*art education*", "*education*", "art educ*", "*educ*"]);
    requested = [];
    overrides.set("search", () => rows());
    await asJson(c, "vocab_search_concepts", { query: "computer-aided  design" });
    expect(asked("search").map((u) => u.searchParams.get("query"))).toEqual(["*computer-aided  design*", "*computer*"]);
  });

  it("keeps a row matched on a preferred label in another language or a hidden label, and ignores the user's wildcards", async () => {
    overrides.set("search", (url) => (url.searchParams.get("query") === "*computerized*"
      ? rows(["c1", "Library automation", "Computerized libraries", "matchedPrefLabel"], ["c2", "Catalogues", "computerized  libraries", "hiddenLabel"], ["c3", "Computers"])
      : rows()));
    const hits = await asJson(await client(), "vocab_search_concepts", { query: "computerized libraries*" });
    expect(hits.concepts.map((h: { id: string; matchedLabel?: string }) => [h.id, h.matchedLabel])).toEqual([["c1", "Computerized libraries"], ["c2", undefined]]);
  });

  it("cuts suggestions from the second request at 50, and calls them capped", async () => {
    const many = Array.from({ length: 60 }, (_, i) => [`c${i}`, `Library automation ${i}`] as [string, string]);
    overrides.set("search", (url) => (url.searchParams.get("query") === "library*" ? rows(...many) : rows()));
    const suggested = await asJson(await client(), "vocab_suggest", { prefix: "library aut" });
    expect(suggested.count).toBe(50);
    expect(suggested.capped).toBe(true);
  });

  it("answers nothing found, not \"there may be more\", when the second request kept nothing from a full answer", async () => {
    // Finto finds no "qq data"; asked again by "data", its 200 recorded rows hold no label with the phrase.
    overrides.set("search", (url) => (url.searchParams.get("query") === "*data*" ? json(fixture("search")) : rows()));
    const c = await client();
    const hits = await asJson(c, "vocab_search_concepts", { query: "qq data" });
    expect([hits.count, hits.capped]).toEqual([0, undefined]);
    const md = (await call(c, "vocab_search_concepts", { query: "qq data" })).text;
    expect(md).not.toContain("there may be more");
    overrides.set("search", (url) => (url.searchParams.get("query") === "dat*" ? json(fixture("suggest-dat")) : rows()));
    const suggested = await asJson(c, "vocab_suggest", { prefix: "dat qq" });
    expect([suggested.count, suggested.capped]).toEqual([0, false]);
  });

  it("asks only once when one word found nothing, or when a phrase found something", async () => {
    overrides.set("search", () => rows());
    const c = await client();
    expect((await asJson(c, "vocab_search_concepts", { query: "nothing" })).concepts).toEqual([]);
    expect(asked("search")).toHaveLength(1);
    overrides.set("search", () => rows(["c1", "big data"]));
    requested = [];
    expect((await asJson(c, "vocab_search_concepts", { query: "big data" })).concepts).toHaveLength(1);
    expect(asked("search")).toHaveLength(1);
  });

  it("suggests by prefix, and calls a list of 50 rows capped though fewer concepts remain", async () => {
    overrides.set("search", () => json(fixture("suggest-dat")));
    const c = await client();
    const suggested = await asJson(c, "vocab_suggest", { prefix: "dat" });
    const rows = JSON.parse(fixture("suggest-dat")).results as { uri: string }[];
    expect(rows).toHaveLength(50);
    expect(suggested.count).toBe(new Set(rows.map((r) => r.uri)).size);
    expect(suggested.capped).toBe(true);
    const q = asked("search")[0].searchParams;
    expect([q.get("query"), q.get("labellang"), q.get("maxhits"), q.get("unique")]).toEqual(["dat*", "en", "50", "true"]);
  });

  it("lists broader, narrower, related and top concepts from their endpoints", async () => {
    const c = await client();
    expect((await asJson(c, "vocab_broader", { id: "p27202" })).concepts.map((r: { id: string }) => r.id)).toEqual(["p27250"]);
    expect((await asJson(c, "vocab_narrower", { id: "p27202" })).concepts).toEqual([]);
    expect((await asJson(c, "vocab_related", { id: "p27202" })).concepts.map((r: { id: string }) => r.id)).toEqual(["p39975", "p40081"]);
    const top = (await asJson(c, "vocab_top_concepts", {})).concepts;
    expect(top.map((r: { id: string; prefLabel: string }) => [r.id, r.prefLabel])).toContainEqual(["p4762", "objects"]);
  });

  it("offers no random concept, and says what to do", async () => {
    const r = await call(await client(), "vocab_random_concept", {});
    expect(r.isError).toBe(true);
    expect(r.text).toContain("browse from vocab_top_concepts");
  });

  it("without a concept URI base, names concepts by their whole URI, and asks for one before any request when given a short id", async () => {
    const c = await client([{ id: "yso", baseUrl: REST, ext: { adapter: "skosmos" } }]);
    const r = await call(c, "vocab_get_concept", { id: "p27202" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Give the concept's full URI as id");
    expect(asked("data")).toEqual([]);
    const { concept } = await asJson(c, "vocab_get_concept", { vocab: "yso", id: BIG_DATA });
    expect([concept.id, concept.uri, concept.prefLabel]).toEqual([BIG_DATA, BIG_DATA, "big data"]);
    expect(concept.broader.map((r: { id: string }) => r.id)).toEqual([`${BASE}p27250`]);
  });

  it("without a base, takes any URI and lets Skosmos say whether it is one of the vocabulary's concepts", async () => {
    const c = await client([{ id: "yso", baseUrl: REST, ext: { adapter: "skosmos" } }]);
    // Another vocabulary's concept: the stub answers 404, as FAO's installation did live for a UNESCO URI (the smoke)
    // and UNESCO's for an AGROVOC URI (tried by hand, 2026-12-07); so not found, never a concept of this one.
    const other = await call(c, "vocab_get_concept", { vocab: "yso", id: "http://aims.fao.org/aos/agrovoc/c_12332" });
    expect(other.isError).toBe(true);
    expect(other.text).toContain("No concept with id");
    // A node in the answer that is not typed as a concept (an untyped reference, a concept group): not a concept here.
    const match = "http://www.yso.fi/onto/koko/p33496";
    const group = `${BASE}p26553`;
    overrides.set("data", () => json(JSON.stringify({ graph: [{ uri: match }, { uri: group, type: ["skos:Collection", "isothes:ConceptGroup"], prefLabel: "groups" }, { uri: BIG_DATA, type: ["skos:Concept"], exactMatch: { uri: match } }] })));
    overrides.set("broaderTransitive", () => json(JSON.stringify({ broaderTransitive: [] })));
    expect((await call(c, "vocab_get_concept", { vocab: "yso", id: match })).text).toContain("No concept with id");
    expect((await call(c, "vocab_get_concept", { vocab: "yso", id: group })).text).toContain("No concept with id");
    // With a base, a URI outside it is still refused before any request.
    requested = [];
    const listed = await call(await client(), "vocab_get_concept", { id: "http://aims.fao.org/aos/agrovoc/c_12332" });
    expect(listed.text).toContain("does not belong to vocabulary");
    expect(requested.filter((u) => u.pathname.endsWith("/data"))).toEqual([]);
  });

  it("calls an answer that is not JSON a wrong address, in Skosmos's words", async () => {
    overrides.set("search", () => new Response("<html>maintenance</html>", { status: 200, headers: { "content-type": "text/html" } }));
    const r = await call(await client(), "vocab_search_concepts", { query: "data" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Skosmos vocabulary's REST root");
  });

  it("tags a relation's label with its own language when the wanted one is missing", async () => {
    const c = await client([{ id: "yso", baseUrl: REST, ext: { adapter: "skosmos", conceptUriBase: BASE, defaultLang: "se" } }]);
    const { concept } = await asJson(c, "vocab_get_concept", { id: "p27202" });
    // research data (p40081) has no Sami label: its Finnish one, tagged fi, not se.
    expect(concept.related.find((r: { id: string }) => r.id === "p40081")).toMatchObject({ prefLabel: "tutkimusdata", lang: "fi" });
    expect(concept.related.find((r: { id: string }) => r.id === "p39975")).toMatchObject({ prefLabel: "datafika\u0161uvdna", lang: "se" });
  });

  it("tags the concept, also as the end of its path, with its label's own language, and an untagged label with none", async () => {
    const withLabel = (prefLabel: unknown) => () => {
      const d = JSON.parse(fixture("data-p27202"));
      for (const n of d.graph) if (n.uri === BIG_DATA) n.prefLabel = prefLabel;
      return json(JSON.stringify(d));
    };
    overrides.set("data", withLabel([{ lang: "fi", value: "massadata" }]));
    const fi = (await asJson(await client(), "vocab_get_concept", { id: "p27202" })).concept;
    expect(fi).toMatchObject({ prefLabel: "massadata", lang: "fi" });
    expect(fi.path.at(-1)).toEqual({ id: "p27202", uri: BIG_DATA, prefLabel: "massadata", lang: "fi" });
    overrides.set("data", withLabel("big data"));
    const plain = (await asJson(await client(), "vocab_get_concept", { id: "p27202" })).concept;
    expect(plain.prefLabel).toBe("big data");
    expect(plain.lang).toBeUndefined();
    expect(plain.path.at(-1)).toEqual({ id: "p27202", uri: BIG_DATA, prefLabel: "big data" });
  });

  it("maps a URI to its id by the concept URI base: an id with a slash, a hash URI", async () => {
    const slash = await client([{ id: "yso", baseUrl: REST, ext: { adapter: "skosmos", conceptUriBase: "http://www.yso.fi/onto/", defaultLang: "en" } }]);
    const { concept } = await asJson(slash, "vocab_get_concept", { id: BIG_DATA });
    expect(concept.id).toBe("yso/p27202");
    expect(asked("data")[0].searchParams.get("uri")).toBe(BIG_DATA);
    requested = [];
    const hash = await client([{ id: "voc", baseUrl: REST, ext: { adapter: "skosmos", conceptUriBase: "http://ex.org/voc#", defaultLang: "en" } }]);
    expect((await call(hash, "vocab_get_concept", { id: "http://ex.org/voc#c1" })).text).toContain('No concept with id "c1"');
    expect(asked("data")[0].searchParams.get("uri")).toBe("http://ex.org/voc#c1");
    // The "#" is part of the base: a URI that only shares the text before it belongs elsewhere.
    requested = [];
    const longer = await call(hash, "vocab_get_concept", { id: "http://ex.org/vocabulary/10" });
    expect(longer.text).toContain('does not belong to vocabulary "voc"');
    expect(requested).toEqual([]);
  });

  it("gives a concept outside the URI base its whole URI as id, never another concept's id", async () => {
    overrides.set("broader", () => json(JSON.stringify({ uri: BIG_DATA, broader: [{ uri: "http://www.yso.fi/onto/koko/p72649", prefLabel: "elsewhere" }] })));
    const refs = (await asJson(await client(), "vocab_broader", { id: "p27202" })).concepts;
    expect(refs).toEqual([{ id: "http://www.yso.fi/onto/koko/p72649", uri: "http://www.yso.fi/onto/koko/p72649", prefLabel: "elsewhere", lang: "en" }]);
  });

  it("follows one broader chain for the path and stops at a cycle", async () => {
    const up = (b: Record<string, string[]>) => Object.fromEntries(Object.entries(b).map(([k, v]) => [`${BASE}${k}`, { uri: `${BASE}${k}`, prefLabel: k, broader: v.map((x) => `${BASE}${x}`) }]));
    overrides.set("broaderTransitive", () => json(JSON.stringify({ uri: BIG_DATA, broaderTransitive: up({ p27202: ["a", "b"], a: ["c"], b: ["c"], c: ["a"] }) })));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "p27202" });
    expect(concept.path.map((r: { id: string }) => r.id)).toEqual(["c", "a", "p27202"]);
  });

  it("keeps the vocabulary's hour-long data out of the cache unless it names a vocabulary", async () => {
    // Without a default language every call first reads the vocabulary root, cached for an hour.
    const noLang = [{ id: "yso", baseUrl: REST, ext: { adapter: "skosmos", conceptUriBase: BASE } }] as InstanceEntry<VocabExt>[];
    const c = await client(noLang, { VOCAB_CACHE_ENABLED: "true" });
    overrides.set("", () => new Response("<html>maintenance</html>", { status: 200, headers: { "content-type": "text/html" } }));
    expect((await call(c, "vocab_get_concept", { id: "p27202" })).isError).toBe(true);
    overrides.delete("");
    expect((await call(c, "vocab_get_concept", { id: "p27202" })).isError).toBe(false);
  });

  it("answers a 404 for a search, the top concepts or the vocabulary as a wrong address, not as nothing found", async () => {
    const notFound = () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
    for (const [endpoint, tool, args] of [["search", "vocab_search_concepts", { query: "data" }], ["topConcepts", "vocab_top_concepts", {}], ["", "vocab_scheme_info", {}]] as const) {
      overrides.clear();
      overrides.set(endpoint, notFound);
      const r = await call(await client(), tool, args);
      expect(r.isError, endpoint).toBe(true);
      expect(r.text, endpoint).toContain("Skosmos vocabulary's REST root");
    }
  });

  it("names an unreachable service, another status, a JSON list and missing statistics plainly", async () => {
    overrides.set("search", () => new Response("", { status: 522 }));
    expect((await call(await client(), "vocab_search_concepts", { query: "data" })).text).toContain("did not answer");
    overrides.set("search", () => new Response("", { status: 500 }));
    expect((await call(await client(), "vocab_search_concepts", { query: "data" })).text).toContain("refused the request");
    overrides.set("search", () => json("[]"));
    expect((await call(await client(), "vocab_search_concepts", { query: "data" })).text).toContain("Skosmos vocabulary's REST root");
    overrides.clear();
    overrides.set("vocabularyStatistics", () => new Response("", { status: 500 }));
    const info = await asJson(await client(), "vocab_scheme_info", {});
    expect((info.scheme ?? info).title).toBe("YSO - General Finnish ontology");
    expect((info.scheme ?? info).conceptCount).toBeUndefined();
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

  it("takes any URI only for a named vocabulary: without `vocab`, a URI goes by prefix and is refused, not asked", async () => {
    const A = "https://other.example.org/rest/v1/a/";
    const c = await client([{ id: "a", baseUrl: A, ext: { adapter: "skosmos" } }, { id: "yso", baseUrl: REST, ext: { adapter: "skosmos" } }]);
    const r = await call(c, "vocab_get_concept", { id: BIG_DATA });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('does not belong to vocabulary "a"');
    expect(requested.filter((u) => u.pathname.endsWith("/data"))).toEqual([]);
    expect((await asJson(c, "vocab_get_concept", { vocab: "yso", id: BIG_DATA })).concept.prefLabel).toBe("big data");
  });

  it("refuses a short id without a base before any request about it, even when the service does not answer", async () => {
    overrides.set("", () => new Response("", { status: 522 }));
    const c = await client([]);
    for (const tool of ["vocab_get_concept", "vocab_broader", "vocab_narrower", "vocab_related"] as const) {
      requested = [];
      const r = await call(c, tool, { vocab: REST, id: "p27202", response_format: "json" });
      expect(r.text, tool).toContain("Give the concept's full URI as id");
      // Only the source line's vocabulary data (read beside every tool call) may be asked; nothing about the concept.
      expect(requested.filter((u) => !["", "vocabularyStatistics"].includes(u.pathname.slice(new URL(REST).pathname.length))), tool).toEqual([]);
    }
  });

  it("reads a Skosmos REST root by its address alone, naming concepts by their whole URI", async () => {
    const c = await client([]);
    const info = await asJson(c, "vocab_scheme_info", { vocab: REST });
    expect((info.scheme ?? info).title).toBe("YSO - General Finnish ontology");
    const hits = await asJson(c, "vocab_search_concepts", { vocab: REST, query: "data", limit: 200 });
    expect(hits.concepts.map((h: { id: string }) => h.id)).toContain(BIG_DATA);
    expect((await asJson(c, "vocab_suggest", { vocab: REST, prefix: "dat" })).concepts.every((h: { id: string }) => h.id.startsWith(BASE))).toBe(true);
    const { concept } = await asJson(c, "vocab_get_concept", { vocab: REST, id: BIG_DATA });
    expect(concept.prefLabel).toBe("big data");
    expect(concept.path.map((r: { id: string }) => r.id).at(-1)).toBe(BIG_DATA);
    expect((await asJson(c, "vocab_broader", { vocab: REST, id: BIG_DATA })).concepts.map((r: { id: string }) => r.id)).toEqual([`${BASE}p27250`]);
    expect((await asJson(c, "vocab_narrower", { vocab: REST, id: BIG_DATA })).concepts).toEqual([]);
    expect((await asJson(c, "vocab_related", { vocab: REST, id: BIG_DATA })).concepts.map((r: { id: string }) => r.id)).toContain(`${BASE}p40081`);
    expect((await asJson(c, "vocab_top_concepts", { vocab: REST })).concepts.map((r: { id: string }) => r.id)).toContain(`${BASE}p4762`);
    // A short id cannot be turned into a URI: said before any request about it.
    requested = [];
    for (const tool of ["vocab_get_concept", "vocab_broader", "vocab_narrower", "vocab_related"] as const) {
      const r = await call(c, tool, { vocab: REST, id: "p27202" });
      expect(r.isError, tool).toBe(true);
      expect(r.text, tool).toContain("Give the concept's full URI as id");
    }
    expect(requested.filter((u) => !["", "vocabularyStatistics"].includes(u.pathname.slice(new URL(REST).pathname.length)))).toEqual([]);
    expect(requested.some((u) => u.pathname.endsWith("services.php"))).toBe(false);
  });

});

