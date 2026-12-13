/**
 * The SPARQL adapter end to end: real engine, real MCP client (in memory), and the network replaced by answers recorded
 * from the EU Publications Office's SPARQL endpoint for EuroVoc on 2026-12-07 (tests/fixtures/sparql). Every request
 * still passes the core's guards; only `fetch` and DNS are stubbed. The stub picks a recording by what the query asks
 * (the scheme, a count, a label search, one concept, its path, labels of linked concepts, a relation, the top, a pick),
 * and records each URL so the tests can check the query sent.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { __setDnsResolverForTests, createEngine, createMcpServer, registerProfiles } from "@ondata-extended/core";
import type { InstanceEntry } from "@ondata-extended/profile-contract";
import { createSkosProfile, type VocabExt } from "../src/index.js";

const FIX = join(import.meta.dirname, "fixtures", "sparql");
const fixture = (name: string) => readFileSync(join(FIX, `${name}.body`), "utf8");
const ENDPOINT = "https://publications.europa.eu/webapi/rdf/sparql";
const SCHEME = "http://eurovoc.europa.eu/100141";
const BASE = "http://eurovoc.europa.eu/";
const BIG_DATA = `${BASE}c_bf1e2c81`;

const entry = (ext: Partial<VocabExt> = {}): InstanceEntry<VocabExt> =>
  ({ id: "eurovoc", baseUrl: SCHEME, ext: { adapter: "sparql", endpoint: ENDPOINT, conceptUriBase: BASE, defaultLang: "en", ...ext } });
const EUROVOC = [entry()];
const ALLOWED = { VOCAB_ALLOWED_DOMAINS: "publications.europa.eu" };

let requested: URL[] = [];
/** An answer that replaces the recordings for one test, by the kind of query. */
const overrides = new Map<string, (query: string) => Response>();
const json = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "application/sparql-results+json; charset=utf-8" } });
const results = (vars: string[], bindings: Record<string, unknown>[]) => json(JSON.stringify({ head: { vars }, results: { bindings } }));

/** The concept a query is about: the first IRI under the base that is not the scheme. */
function conceptIn(query: string): string | undefined {
  return [...query.matchAll(/<(http:\/\/eurovoc\.europa\.eu\/[^>]+)>/g)].map((m) => m[1]).find((u) => u !== SCHEME);
}

function kindOf(query: string): string {
  if (query.includes("COUNT(DISTINCT ?c)")) return "count";
  if (query.includes("OFFSET")) return "random";
  if (query.includes("topConceptOf")) return "top";
  if (query.includes("?c ?p ?l ?pl")) return query.includes("CONTAINS(") ? "search" : "suggest";
  if (query.includes("(skos:broader|^skos:narrower)+")) return "path";
  if (query.includes("VALUES ?r")) return "labels";
  if (query.includes("SELECT DISTINCT ?p ?o")) return conceptIn(query) ? "concept" : "scheme";
  if (query.includes("SELECT DISTINCT ?r ?l")) return /\{ <[^>]+> skos:(broader|narrower|related) \?r \}/.exec(query)?.[1] ?? "relation";
  return "unknown";
}

function answer(url: URL): Response {
  if (`${url.origin}${url.pathname}` !== ENDPOINT) return new Response("unexpected", { status: 599 });
  const query = url.searchParams.get("query") ?? "";
  const kind = kindOf(query);
  const override = overrides.get(kind);
  if (override) return override(query);
  const c = conceptIn(query)?.slice(BASE.length);
  const known = (name: string) => { try { return json(fixture(name)); } catch { return undefined; } };
  switch (kind) {
    case "scheme": return json(fixture("scheme"));
    case "count": return json(fixture("count"));
    case "search": return json(fixture("search-big-data"));
    case "suggest": return json(fixture("suggest-stordat"));
    case "top": return json(fixture("top"));
    case "random": return json(fixture("random-offset"));
    case "concept": return known(`concept-${c}`) ?? json(fixture("concept-missing"));
    case "path": return known(`path-${c}`) ?? json(fixture("path-missing"));
    case "labels": return known(c === "4488" ? "labels-c_bf1e2c81" : "labels-6062") ?? results(["r", "l"], []);
    case "broader": case "narrower": case "related": return known(`${kind}-${c}`) ?? json(fixture("concept-missing"));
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
  vi.restoreAllMocks();
  __setDnsResolverForTests(null);
});

async function client(vocabularies: readonly InstanceEntry<VocabExt>[] = EUROVOC, configSource: Record<string, string> = ALLOWED) {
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
const queries = (kind?: string) => requested.map((u) => u.searchParams.get("query") ?? "").filter((q) => !kind || kindOf(q) === kind);
const ids = (list: { id: string }[]) => list.map((r) => r.id);

describe("the SPARQL adapter", () => {
  it("describes the scheme from its own labels and a count, asking only the endpoint, without a format parameter", async () => {
    const { scheme } = await asJson(await client(), "vocab_scheme_info", {});
    expect([scheme.uri, scheme.title, scheme.conceptCount, scheme.software]).toEqual([SCHEME, "EuroVoc", 7515, "SPARQL endpoint"]);
    expect(scheme.languages).toContain("sv");
    expect(requested.every((u) => `${u.origin}${u.pathname}` === ENDPOINT && !u.searchParams.has("format"))).toBe(true);
    // The scheme's URI names the vocabulary and is never requested.
    expect(requested.some((u) => u.hostname === "eurovoc.europa.eu")).toBe(false);
  });

  it("asks for SPARQL JSON results with an honest user agent", async () => {
    await call(await client(), "vocab_top_concepts", {});
    const init = (vi.mocked(fetch).mock.calls[0] as [unknown, RequestInit])[1];
    const headers = new Headers(init.headers);
    expect(headers.get("accept")).toBe("application/sparql-results+json");
    expect(headers.get("user-agent")).not.toMatch(/Mozilla/);
  });

  it("searches labels in every language anywhere in the text, one hit per concept, exact matches first", async () => {
    const hits = await asJson(await client(), "vocab_search_concepts", { query: "Big*  Data" });
    expect(ids(hits.concepts)[0]).toBe("c_bf1e2c81");
    expect(hits.concepts[0]).toMatchObject({ prefLabel: "big data", lang: "en" });
    expect(hits.concepts[0].matchedLabel).toBeUndefined();
    expect(new Set(ids(hits.concepts)).size).toBe(hits.concepts.length);
    const q = queries("search")[0];
    // The user's wildcards dropped, spaces single, lower case, as an escaped literal; the scheme required.
    expect(q).toContain('CONTAINS(?lc, "big data")');
    expect(q).toContain(`?c skos:inScheme <${SCHEME}>`);
    expect(q).toMatch(/LIMIT 500\s*$/);
  });

  it("calls a search cut when the rows reach the limit, or the concepts pass a hundred", async () => {
    const rows = (n: number, per: number) => results(["c", "p", "l"], Array.from({ length: n }, (_, i) => ({
      c: { type: "uri", value: `${BASE}c${Math.floor(i / per)}` }, p: { type: "uri", value: "http://www.w3.org/2004/02/skos/core#altLabel" }, l: { type: "literal", value: `data ${i}`, "xml:lang": "en" }
    })));
    overrides.set("search", () => rows(500, 10));
    const c = await client();
    const full = await asJson(c, "vocab_search_concepts", { query: "data", limit: 200 });
    expect([full.count, full.capped]).toEqual([50, true]);
    overrides.set("search", () => rows(150, 1));
    const many = await asJson(c, "vocab_search_concepts", { query: "datas", limit: 200 });
    expect([many.count, many.capped]).toEqual([100, true]);
  });

  it("suggests by the start of a label, never a hidden one, shown in the instance's language", async () => {
    const en = await asJson(await client(), "vocab_suggest", { prefix: "stordat" });
    expect(en.concepts[0]).toMatchObject({ id: "c_bf1e2c81", prefLabel: "big data", matchedLabel: "stordata" });
    expect(queries("suggest")[0]).toContain('STRSTARTS(?lc, "stordat") && ?p != skos:hiddenLabel');
    requested = [];
    const sv = await asJson(await client([entry({ defaultLang: "sv" })]), "vocab_suggest", { prefix: "stordat" });
    expect(sv.concepts[0]).toMatchObject({ prefLabel: "stordata", lang: "sv" });
    expect(sv.concepts[0].matchedLabel).toBeUndefined();
    expect(queries("suggest")[0]).toContain('FILTER(langMatches(LANG(?pl), "sv") || langMatches(LANG(?pl), "en") || LANG(?pl) = "")');
  });

  it("reads one concept: labels, notes, relations both ways with labels, mappings, dates and its path", async () => {
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "c_bf1e2c81" });
    expect([concept.id, concept.uri, concept.prefLabel, concept.lang]).toEqual(["c_bf1e2c81", BIG_DATA, "big data", "en"]);
    expect(concept.altLabels).toContainEqual({ value: "stordataanalys", lang: "sv" });
    expect(concept.notes).toContainEqual(expect.objectContaining({ type: "definition", lang: "sv", sourceType: "skos:definition" }));
    expect(concept.broader).toEqual([{ id: "4488", uri: `${BASE}4488`, prefLabel: "data processing", lang: "en" }]);
    expect(ids(concept.related).sort()).toEqual(["2629", "c_6f7bbe63", "c_c586f36c"]);
    expect(concept.mappings).toContainEqual({ type: "exactMatch", uri: "http://id.loc.gov/authorities/subjects/sh2012003227" });
    expect(ids(concept.path)).toEqual(["4488", "c_bf1e2c81"]);
    expect([concept.created, concept.modified]).toEqual(["2017-12-20", "2020-11-18"]);
    // Narrower ones are read from the others' broader too (EuroVoc states them only that way).
    expect(queries("concept")[0]).toContain(`?o skos:broader <${BIG_DATA}>`);
    expect(queries("concept")[0]).toContain(`<${BIG_DATA}> skos:inScheme <${SCHEME}>`);
  });

  it("reads a concept's SKOS-XL labels, leaving out deprecated ones and the plain labels that repeat them", async () => {
    const S = "http://www.w3.org/2004/02/skos/core#";
    const X = "http://www.w3.org/2008/05/skos-xl#";
    const row = (p: string, value: string, lang: string, d?: string) => ({
      p: { type: "uri", value: p }, o: { type: "literal", value, "xml:lang": lang },
      ...(d ? { d: { type: "typed-literal", value: d, datatype: "http://www.w3.org/2001/XMLSchema#boolean" } } : {})
    });
    overrides.set("concept", () => results(["p", "o", "d"], [
      { p: { type: "uri", value: `${S}inScheme` }, o: { type: "uri", value: SCHEME } },
      row(`${S}prefLabel`, "drug monitoring", "en"), row(`${X}prefLabel`, "drug monitoring", "en"),
      // Ended (EuroVoc writes 1, AGROVOC true), stated plain too: both left out.
      row(`${S}altLabel`, "EMCDDA", "en"), row(`${X}altLabel`, "EMCDDA", "en", "1"),
      row(`${S}altLabel`, "ECNN", "sv"), row(`${X}altLabel`, "ECNN", "sv", "true"),
      // Ended in one label resource, current in another: kept.
      row(`${S}altLabel`, "EUDA", "en"), row(`${X}altLabel`, "EUDA", "en", "true"), row(`${X}altLabel`, "EUDA", "en"),
      // The same text ended as another property, or in another language: kept.
      row(`${S}altLabel`, "drugs agency", "en"), row(`${X}hiddenLabel`, "drugs agency", "en", "1"),
      row(`${S}altLabel`, "Drogenagentur", "de"), row(`${X}altLabel`, "Drogenagentur", "en", "1"),
      // Not deprecated (false), and only in SKOS-XL: kept.
      row(`${X}altLabel`, "drug agency", "en", "false"), row(`${X}hiddenLabel`, "durg agency", "en")
    ]));
    overrides.set("path", () => results(["a", "b"], []));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "5757" });
    expect(concept.prefLabel).toBe("drug monitoring");
    expect(concept.altLabels).toEqual([
      { value: "EUDA", lang: "en" }, { value: "drugs agency", lang: "en" }, { value: "Drogenagentur", lang: "de" }, { value: "drug agency", lang: "en" }
    ]);
    expect(concept.hiddenLabels).toEqual([{ value: "durg agency", lang: "en" }]);
    const q = queries("concept")[0];
    expect(q).toContain(`<${BASE}5757> ?p ?x . ?x skosxl:literalForm ?o . OPTIONAL { ?x owl:deprecated ?d }`);
    expect(q).toContain("PREFIX skosxl: <http://www.w3.org/2008/05/skos-xl#>");
  });

  it("shows a concept whose preferred labels are all deprecated with its labels as stated", async () => {
    const S = "http://www.w3.org/2004/02/skos/core#";
    const X = "http://www.w3.org/2008/05/skos-xl#";
    const ended = { type: "typed-literal", value: "1", datatype: "http://www.w3.org/2001/XMLSchema#boolean" };
    const lit = (value: string) => ({ type: "literal", value, "xml:lang": "en" });
    overrides.set("concept", () => results(["p", "o", "d"], [
      { p: { type: "uri", value: `${S}inScheme` }, o: { type: "uri", value: SCHEME } },
      { p: { type: "uri", value: `${S}prefLabel` }, o: lit("European Monitoring Centre for Drugs and Drug Addiction") },
      { p: { type: "uri", value: `${X}prefLabel` }, o: lit("European Monitoring Centre for Drugs and Drug Addiction"), d: ended },
      { p: { type: "uri", value: `${S}altLabel` }, o: lit("EMCDDA") },
      { p: { type: "uri", value: `${X}altLabel` }, o: lit("EMCDDA"), d: ended }
    ]));
    overrides.set("path", () => results(["a", "b"], []));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "5757" });
    expect([concept.prefLabel, concept.altLabels]).toEqual(["European Monitoring Centre for Drugs and Drug Addiction", [{ value: "EMCDDA", lang: "en" }]]);
  });

  it("shows an ended concept's labels stated only in SKOS-XL too", async () => {
    const X = "http://www.w3.org/2008/05/skos-xl#";
    const ended = { type: "typed-literal", value: "1", datatype: "http://www.w3.org/2001/XMLSchema#boolean" };
    overrides.set("concept", () => results(["p", "o", "d"], [
      { p: { type: "uri", value: "http://www.w3.org/2004/02/skos/core#inScheme" }, o: { type: "uri", value: SCHEME } },
      { p: { type: "uri", value: `${X}prefLabel` }, o: { type: "literal", value: "EMCDDA", "xml:lang": "en" }, d: ended },
      { p: { type: "uri", value: `${X}altLabel` }, o: { type: "literal", value: "drugs centre", "xml:lang": "en" }, d: ended }
    ]));
    overrides.set("path", () => results(["a", "b"], []));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "5757" });
    expect([concept.prefLabel, concept.altLabels]).toEqual(["EMCDDA", [{ value: "drugs centre", lang: "en" }]]);
  });

  it("reads deprecation in any case and matches a label's language in any case, as the converter does", async () => {
    const S = "http://www.w3.org/2004/02/skos/core#";
    const X = "http://www.w3.org/2008/05/skos-xl#";
    overrides.set("concept", () => results(["p", "o", "d"], [
      { p: { type: "uri", value: `${S}inScheme` }, o: { type: "uri", value: SCHEME } },
      { p: { type: "uri", value: `${S}prefLabel` }, o: { type: "literal", value: "lorry", "xml:lang": "en-GB" } },
      { p: { type: "uri", value: `${S}altLabel` }, o: { type: "literal", value: "motor lorry", "xml:lang": "en-GB" } },
      { p: { type: "uri", value: `${X}altLabel` }, o: { type: "literal", value: "motor lorry", "xml:lang": "en-gb" }, d: { type: "literal", value: " TRUE " } }
    ]));
    overrides.set("path", () => results(["a", "b"], []));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "c_1" });
    expect([concept.prefLabel, concept.altLabels]).toEqual(["lorry", []]);
  });

  it("reads a concept whose labels are only in SKOS-XL", async () => {
    const X = "http://www.w3.org/2008/05/skos-xl#";
    overrides.set("concept", () => results(["p", "o", "d"], [
      { p: { type: "uri", value: "http://www.w3.org/2004/02/skos/core#inScheme" }, o: { type: "uri", value: SCHEME } },
      { p: { type: "uri", value: `${X}prefLabel` }, o: { type: "literal", value: "majs", "xml:lang": "sv" } },
      { p: { type: "uri", value: `${X}prefLabel` }, o: { type: "literal", value: "maize", "xml:lang": "en" } },
      { p: { type: "uri", value: `${X}altLabel` }, o: { type: "literal", value: "corn", "xml:lang": "en" } }
    ]));
    overrides.set("path", () => results(["a", "b"], []));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "c_12332" });
    expect([concept.prefLabel, concept.lang, concept.altLabels]).toEqual(["maize", "en", [{ value: "corn", lang: "en" }]]);
  });

  it("reads a concept by URI, and one with a longer path", async () => {
    const c = await client();
    expect((await asJson(c, "vocab_get_concept", { id: BIG_DATA })).concept.id).toBe("c_bf1e2c81");
    const { concept } = await asJson(c, "vocab_get_concept", { id: "6062" });
    expect([concept.prefLabel, ids(concept.path)]).toEqual(["commercial arbitration", ["524", "6062"]]);
  });

  it("answers a concept outside the scheme or unknown as not found", async () => {
    const r = await call(await client(), "vocab_get_concept", { id: "9999999999" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('No concept with id "9999999999"');
  });

  it("still reads a concept when its path cannot be read, with the concept alone as its path", async () => {
    overrides.set("path", () => new Response("", { status: 500 }));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "c_bf1e2c81" });
    expect(ids(concept.path)).toEqual(["c_bf1e2c81"]);
    expect(ids(concept.broader)).toEqual(["4488"]);
  });

  it("lists broader, narrower (both ways) and related concepts, and top concepts", async () => {
    const c = await client();
    expect(ids((await asJson(c, "vocab_broader", { id: "c_bf1e2c81" })).concepts)).toEqual(["4488"]);
    const narrower = (await asJson(c, "vocab_narrower", { id: "4488" })).concepts;
    expect(ids(narrower)).toContain("c_bf1e2c81");
    expect(queries("narrower")[0]).toContain(`{ ?r skos:broader <${BASE}4488> }`);
    expect(ids((await asJson(c, "vocab_related", { id: "c_bf1e2c81" })).concepts).sort()).toEqual(["2629", "c_6f7bbe63", "c_c586f36c"]);
    // 551 in the recording; the core's output limit may cut the JSON answer.
    const top = (await asJson(c, "vocab_top_concepts", {})).concepts;
    expect(top.length).toBeGreaterThan(500);
    expect(top).toContainEqual({ id: "4157", uri: `${BASE}4157`, prefLabel: "parliamentary seat", lang: "en" });
  });

  it("answers a relation of a concept outside the scheme as not found, and one without any as empty", async () => {
    const c = await client();
    expect((await call(c, "vocab_broader", { id: "9999999999" })).text).toContain("No concept with id");
    overrides.set("narrower", () => results(["r", "l"], [{}]));
    expect((await asJson(c, "vocab_narrower", { id: "c_bf1e2c81" })).concepts).toEqual([]);
  });

  it("picks a random concept by offset into the scheme, never from the cache", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5553);
    const c = await client();
    const { concept } = await asJson(c, "vocab_random_concept", {});
    expect(concept.prefLabel).toBe("commercial arbitration");
    expect(queries("random")[0]).toContain(`OFFSET ${Math.floor(0.5553 * 7515)} LIMIT 1`);
    await asJson(c, "vocab_random_concept", {});
    expect(queries("random")).toHaveLength(2);
    expect(queries("count")).toHaveLength(1);
  });

  it("puts an id with `$` into a relation query as it is (no replacement patterns)", async () => {
    const c = await client();
    for (const [tool, kind] of [["vocab_broader", "broader"], ["vocab_narrower", "narrower"], ["vocab_related", "related"]] as const) {
      for (const id of ["$'", "a$&b", "$$x"]) {
        requested = [];
        await call(c, tool, { id });
        const q = queries(kind)[0];
        expect(q, `${tool} ${id}`).toContain(`{ <${BASE}${id}> skos:${kind} ?r }`);
        expect(q.split(`<${BASE}${id}>`).length - 1, `${tool} ${id}`).toBe(3);
      }
    }
  });

  it("keeps labels with a region or script in the language filter, and asks for an exact label first", async () => {
    await call(await client([entry({ defaultLang: "pt-BR" })]), "vocab_search_concepts", { query: "Dados" });
    const q = queries("search")[0];
    expect(q).toContain('langMatches(LANG(?pl), "pt") || langMatches(LANG(?pl), "en")');
    expect(q).toMatch(/ORDER BY DESC\(LCASE\(STR\(\?l\)\) = "dados"\)\s*LIMIT 500/);
  });

  it("puts a concept whose label is the text before one that only contains it, whatever the row order", async () => {
    const SKOSNS = "http://www.w3.org/2004/02/skos/core#";
    overrides.set("search", () => results(["c", "p", "l"], [
      { c: { type: "uri", value: `${BASE}c1` }, p: { type: "uri", value: `${SKOSNS}prefLabel` }, l: { type: "literal", value: "data processing", "xml:lang": "en" } },
      // Every row is a matching label; the preferred label to show comes as ?pl.
      { c: { type: "uri", value: `${BASE}c2` }, p: { type: "uri", value: `${SKOSNS}altLabel` }, l: { type: "literal", value: "Data", "xml:lang": "en" }, pl: { type: "literal", value: "information", "xml:lang": "en" } }
    ]));
    const hits = await asJson(await client(), "vocab_search_concepts", { query: "data" });
    expect(hits.concepts.map((h: { id: string; matchedLabel?: string }) => [h.id, h.matchedLabel])).toEqual([["c2", "Data"], ["c1", undefined]]);
  });

  it("reads the path through narrower too, and a concept whose linked labels cannot be read with ids as labels", async () => {
    const SKOSNS = "http://www.w3.org/2004/02/skos/core#";
    const row = (p: string, o: Record<string, string>) => ({ p: { type: "uri", value: `${SKOSNS}${p}` }, o });
    overrides.set("concept", () => results(["p", "o"], [
      row("inScheme", { type: "uri", value: SCHEME }), row("prefLabel", { type: "literal", value: "child", "xml:lang": "en" }),
      row("broader", { type: "uri", value: `${BASE}top` })
    ]));
    overrides.set("path", () => results(["a", "b"], [{ a: { type: "uri", value: `${BASE}top` } }]));
    overrides.set("labels", () => new Response("", { status: 414 }));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "child" });
    expect(ids(concept.path)).toEqual(["top", "child"]);
    expect(concept.broader).toEqual([{ id: "top", uri: `${BASE}top`, prefLabel: "top" }]);
    expect(queries("path")[0]).toContain("(skos:broader|^skos:narrower)+");
  });

  it("asks labels of many linked concepts in batches of a hundred", async () => {
    const SKOSNS = "http://www.w3.org/2004/02/skos/core#";
    overrides.set("concept", () => results(["p", "o"], [
      { p: { type: "uri", value: `${SKOSNS}inScheme` }, o: { type: "uri", value: SCHEME } },
      ...Array.from({ length: 250 }, (_, i) => ({ p: { type: "uri", value: `${SKOSNS}related` }, o: { type: "uri", value: `${BASE}r${i}` } }))
    ]));
    overrides.set("path", () => results(["a", "b"], []));
    overrides.set("labels", () => results(["r", "l"], []));
    await asJson(await client(), "vocab_get_concept", { id: "hub" });
    // The batches are sent at once, so they may arrive in any order.
    expect(queries("labels").map((q) => (q.match(/<http:\/\/eurovoc\.europa\.eu\//g) ?? []).length).sort((x, y) => y - x)).toEqual([100, 100, 50]);
  });

  it("labels the path and related concepts first when a hub has more narrower concepts than are labelled", async () => {
    const SKOSNS = "http://www.w3.org/2004/02/skos/core#";
    const rel = (p: string, o: string) => ({ p: { type: "uri", value: `${SKOSNS}${p}` }, o: { type: "uri", value: `${BASE}${o}` } });
    overrides.set("concept", () => results(["p", "o"], [
      { p: { type: "uri", value: `${SKOSNS}inScheme` }, o: { type: "uri", value: SCHEME } },
      rel("broader", "mid"), rel("related", "rel"),
      ...Array.from({ length: 310 }, (_, i) => rel("narrower", `n${i}`))
    ]));
    // A path of two: the top is no direct broader concept, so only its place in the order labels it.
    overrides.set("path", () => results(["a", "b"], [
      { a: { type: "uri", value: `${BASE}mid` }, b: { type: "uri", value: `${BASE}top` } },
      { a: { type: "uri", value: `${BASE}top` } }
    ]));
    overrides.set("labels", (q) => results(["r", "l"], [...q.matchAll(/<http:\/\/eurovoc\.europa\.eu\/([^>]+)>/g)]
      .map((m) => ({ r: { type: "uri", value: `${BASE}${m[1]}` }, l: { type: "literal", value: `L-${m[1]}`, "xml:lang": "en" } }))));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "hub" });
    expect(concept.path.map((r: { prefLabel: string }) => r.prefLabel)).toEqual(["L-top", "L-mid", "hub"]);
    expect(concept.related).toEqual([{ id: "rel", uri: `${BASE}rel`, prefLabel: "L-rel", lang: "en" }]);
    expect(concept.narrower).toHaveLength(310);
    expect(concept.narrower.filter((r: { prefLabel: string }) => r.prefLabel.startsWith("L-"))).toHaveLength(297);
  });

  it("shows the endpoint without a query string", async () => {
    const { scheme } = await asJson(await client([entry({ endpoint: `${ENDPOINT}?key=secret` })]), "vocab_scheme_info", {});
    expect(scheme.ext.sparql.endpoint).toBe(ENDPOINT);
  });

  it("never lets an id or a text out of its place in the query", async () => {
    const c = await client();
    for (const id of ["x> } ; DROP ALL ; <y", "a b", 'q"r', "{x}", "x\\y"]) {
      requested = [];
      const r = await call(c, "vocab_get_concept", { id });
      expect(r.isError, id).toBe(true);
      expect(queries("concept"), id).toEqual([]);
    }
    await call(c, "vocab_search_concepts", { query: 'a" ) } DROP ALL { ("' });
    expect(queries("search").at(-1)).toContain('CONTAINS(?lc, "a\\" ) } drop all { (\\"")');
  });

  it("puts only a well-formed language tag into a filter", async () => {
    await call(await client([entry({ defaultLang: 'en") } DROP ALL { ("' })]), "vocab_suggest", { prefix: "data" });
    expect(queries("suggest")[0]).toContain('FILTER(langMatches(LANG(?pl), "en") || LANG(?pl) = "")');
    expect(queries("suggest")[0].toLowerCase()).not.toContain("drop all");
  });

  it("without a concept URI base names concepts by their whole URI, and refuses a short id before any request", async () => {
    const c = await client([entry({ conceptUriBase: undefined })]);
    expect(ids((await asJson(c, "vocab_broader", { vocab: "eurovoc", id: BIG_DATA })).concepts)).toEqual([`${BASE}4488`]);
    requested = [];
    const r = await call(c, "vocab_get_concept", { vocab: "eurovoc", id: "c_bf1e2c81" });
    expect(r.text).toContain("Give the concept's full URI as id");
    expect(queries().filter((q) => !["scheme", "count"].includes(kindOf(q)))).toEqual([]);
  });

  it("needs an endpoint, and says so in its own words", async () => {
    const r = await call(await client([entry({ endpoint: undefined })]), "vocab_top_concepts", {});
    expect(r.isError).toBe(true);
    expect(r.text).toContain("needs a SPARQL endpoint");
  });

  it("is stopped by the allowlist like any other service", async () => {
    const r = await call(await client(EUROVOC, { VOCAB_ALLOWED_DOMAINS: "example.org" }), "vocab_top_concepts", {});
    expect(r.isError).toBe(true);
    expect(requested).toEqual([]);
  });

  it("calls a 404, a page that is not JSON or JSON that is not results a wrong endpoint, and does not cache them", async () => {
    const c = await client();
    overrides.set("top", () => new Response("not here", { status: 404 }));
    expect((await call(c, "vocab_top_concepts", {})).text).toContain("did not answer with SPARQL results");
    overrides.set("top", () => new Response("<html>maintenance</html>", { status: 200, headers: { "content-type": "text/html" } }));
    expect((await call(c, "vocab_top_concepts", {})).text).toContain("did not answer with SPARQL results");
    overrides.set("top", () => json('{"error":"busy"}'));
    expect((await call(c, "vocab_top_concepts", {})).text).toContain("did not answer with SPARQL results");
    overrides.delete("top");
    expect((await asJson(c, "vocab_top_concepts", {})).concepts.length).toBeGreaterThan(500);
    expect(queries("top")).toHaveLength(4);
  });

  it("names an unreachable endpoint and another status as the core does", async () => {
    const c = await client();
    overrides.set("top", () => new Response("", { status: 522 }));
    expect((await call(c, "vocab_top_concepts", {})).text).toContain("did not answer");
    overrides.set("top", () => new Response("", { status: 500 }));
    expect((await call(c, "vocab_top_concepts", {})).text).toContain("refused the request");
  });

  it("adds its sentence to the search description when a deployment lists a SPARQL vocabulary", async () => {
    const tools = (await (await client()).listTools()).tools;
    expect(tools.find((t) => t.name === "vocab_search_concepts")?.description).toContain("Over SPARQL, labels in every language are matched anywhere");
  });
});
