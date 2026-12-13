/**
 * The KB adapter end to end: real engine, real MCP client (in memory), and the network replaced by answers recorded
 * from id.kb.se for Svenska ämnesord on 2026-12-07 (tests/fixtures/kb). Every request still passes the core's guards;
 * only `fetch` and DNS are stubbed. The stub serves a recording by path and query, and records each URL so the tests
 * can check what was asked.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { __setDnsResolverForTests, createEngine, createMcpServer, registerProfiles } from "@ondata-extended/core";
import type { InstanceEntry } from "@ondata-extended/profile-contract";
import { createSkosProfile, type VocabExt } from "../src/index.js";
import { adapterForAddress } from "../src/vocabularies.js";

const FIX = join(import.meta.dirname, "fixtures", "kb");
const fixture = (name: string) => readFileSync(join(FIX, `${name}.body`), "utf8");
const SCHEME = "https://id.kb.se/term/sao";
const SAO: InstanceEntry<VocabExt>[] = [{ id: "sao", baseUrl: SCHEME, ext: { adapter: "kb" } }];
const RECORDED_TERMS = new Set(["Datavetenskap", "RUP", "Systemutveckling"]);

let requested: URL[] = [];
/** Answers that replace the recordings for one test: by term ("Datavetenskap"), "scheme" or "find". */
const overrides = new Map<string, (url: URL) => Response>();
const ld = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "application/ld+json;charset=utf-8" } });

function answer(url: URL): Response {
  if (url.pathname === "/find.jsonld") {
    const o = overrides.get("find");
    if (o) return o(url);
    if (url.searchParams.get("_limit") === "0") return ld(fixture("count"));
    if (url.searchParams.get("_offset")) {
      const page = JSON.parse(fixture("search-data"));
      return ld(JSON.stringify({ ...page, items: [page.items.find((i: { "@id": string }) => i["@id"].endsWith("/Datavetenskap")) ?? page.items[0]] }));
    }
    return ld(fixture(url.searchParams.get("q")!.startsWith("datave") ? "suggest-datave" : "search-data"));
  }
  if (url.pathname === "/term/sao") return overrides.get("scheme")?.(url) ?? ld(fixture("scheme"));
  const term = decodeURIComponent(url.pathname.slice("/term/sao/".length));
  const o = overrides.get(term);
  if (o) return o(url);
  if (RECORDED_TERMS.has(term)) return ld(fixture(`concept-${term}`));
  return new Response(fixture("concept-missing"), { status: 404, headers: { "content-type": "application/json;charset=utf-8" } });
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

async function client(vocabularies: readonly InstanceEntry<VocabExt>[] = SAO, configSource: Record<string, string> = {}) {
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
/** The concepts read, by path. */
const conceptPaths = () => requested.filter((u) => u.pathname.startsWith("/term/sao/")).map((u) => u.pathname);
/** Searches and picks, not the count every answer's source line reads. */
const finds = () => requested.filter((u) => u.pathname === "/find.jsonld" && u.searchParams.get("_limit") !== "0");
const graphWith = (uri: string, node: Record<string, unknown>) => JSON.stringify({ "@graph": [{ "@id": `${uri}#record`, "@type": "Record", mainEntity: { "@id": uri } }, { "@id": uri, ...node }] });

describe("the KB adapter", () => {
  it("describes the vocabulary from its own description and a count of its concepts", async () => {
    const info = await asJson(await client(), "vocab_scheme_info", {}).then((j) => j.scheme ?? j);
    expect(info.uri).toBe(SCHEME);
    expect(info.title).toBe("Svenska ämnesord");
    expect(info.languages).toEqual(["sv"]);
    expect(info.conceptCount).toBe(34821);
    expect(info.description).toMatch(/^Svenska ämnesord \(SAO\) är ett kontrollerat ämnesordssystem/);
    expect(info.software).toBe("id.kb.se (Libris XL)");
    expect(requested.find((u) => u.pathname === "/find.jsonld")!.searchParams.get("inScheme.@id")).toBe(SCHEME);
  });

  it("reads one concept by term or URI: labels, notes, linked concepts with their labels, mappings, dates", async () => {
    const c = await client();
    for (const id of ["Datavetenskap", `${SCHEME}/Datavetenskap`]) {
      const { concept } = await asJson(c, "vocab_get_concept", { id });
      expect(concept.id).toBe("Datavetenskap");
      expect(concept.uri).toBe(`${SCHEME}/Datavetenskap`);
      expect(concept.prefLabel).toBe("Datavetenskap");
      expect(concept.altLabels).toEqual([{ value: "Datalogi" }]);
      expect(concept.notes).toEqual([{ type: "historyNote", value: "Tidigare Datalogi. Ändrat 2002-08.", sourceType: "historyNote" }]);
      expect(concept.broader).toEqual([]);
      // Narrower concepts are the ones that name it as broader, with labels from the cards in the same answer.
      expect(concept.narrower).toContainEqual({ id: "Systemutveckling", uri: `${SCHEME}/Systemutveckling`, prefLabel: "Systemutveckling" });
      expect(concept.mappings).toContainEqual({ type: "closeMatch", label: "Computer science", scheme: "lcsh" });
      expect(concept.mappings).toContainEqual({ type: "broadMatch", label: "Pu", scheme: "kssb" });
      expect(concept.path.map((r: { id: string }) => r.id)).toEqual(["Datavetenskap"]);
      expect(concept.created).toBe("2002-09-19T18:10:42+02:00");
      expect(concept.modified).toBe("2014-05-12T12:39:50+02:00");
      expect(concept.ext.kb.collections).toContainEqual({ uri: "https://id.kb.se/term/fack", label: "Facktermer" });
    }
    const md = (await call(c, "vocab_get_concept", { id: "Datavetenskap" })).text;
    expect(md).toContain("# Datavetenskap");
    expect(md).not.toContain("TemaTres");
  });

  it("follows the first broader concept up for the path, reading each in turn", async () => {
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "RUP" });
    expect(concept.broader.map((r: { prefLabel: string }) => r.prefLabel)).toEqual(["Systemutveckling"]);
    expect(concept.related.map((r: { prefLabel: string }) => r.prefLabel)).toEqual(["UML"]);
    expect(concept.altLabels).toEqual([{ value: "Rational unified process" }]);
    expect(concept.path.map((r: { prefLabel: string }) => r.prefLabel)).toEqual(["Datavetenskap", "Systemutveckling", "RUP"]);
    expect(conceptPaths().map(decodeURIComponent)).toEqual(["/term/sao/RUP", "/term/sao/Systemutveckling", "/term/sao/Datavetenskap"]);
  });

  it("stops the path at a cycle", async () => {
    const uri = (t: string) => `${SCHEME}/${t}`;
    overrides.set("A", () => ld(graphWith(uri("A"), { prefLabel: "A", broader: [{ "@id": uri("B") }] })));
    overrides.set("B", () => ld(graphWith(uri("B"), { prefLabel: "B", broader: [{ "@id": uri("C") }] })));
    overrides.set("C", () => ld(graphWith(uri("C"), { prefLabel: "C", broader: [{ "@id": uri("B") }] })));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "A" });
    expect(concept.path.map((r: { id: string }) => r.id)).toEqual(["C", "B", "A"]);
  });

  it("writes a term with spaces and parentheses into its URI as KB does, and answers an unknown one as not found", async () => {
    const c = await client();
    const r = await call(c, "vocab_get_concept", { id: "Ontologier (datavetenskap)" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('No concept with id "Ontologier (datavetenskap)"');
    expect(conceptPaths()[0]).toBe("/term/sao/Ontologier%20%28datavetenskap%29");
    const broader = await call(c, "vocab_broader", { id: "Finns inte" });
    expect(broader.isError).toBe(true);
    expect(broader.text).toContain('No concept with id "Finns inte"');
  });

  it("maps a percent-encoded URI to its decoded term", async () => {
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: `${SCHEME}/Systemutveckling` });
    expect(concept.id).toBe("Systemutveckling");
    const big = await call(await client(), "vocab_get_concept", { id: `${SCHEME}/Big%20data` });
    expect(big.text).toContain('No concept with id "Big data"');
  });

  it("searches by word prefix, keeps only concepts with a matching label, and says the service had more", async () => {
    const c = await client();
    const hits = await asJson(c, "vocab_search_concepts", { query: "data", limit: 200 });
    const raw = JSON.parse(fixture("search-data")) as { totalItems: number; items: { "@id": string; prefLabel?: string }[] };
    expect(raw.totalItems).toBeGreaterThan(raw.items.length);
    for (const h of hits.concepts as { prefLabel: string; matchedLabel?: string }[]) {
      expect(`${h.prefLabel} ${h.matchedLabel ?? ""}`.toLowerCase()).toContain("data");
    }
    // Found by the service in another field only: left out.
    expect(raw.items.some((i) => i.prefLabel === "Blockkedjor")).toBe(true);
    expect(hits.concepts.map((h: { prefLabel: string }) => h.prefLabel)).not.toContain("Blockkedjor");
    // Matched on a non-preferred label: that label is shown.
    expect(hits.concepts.find((h: { id: string }) => h.id === "DNA-register").matchedLabel).toBe("DNA-databaser");
    expect(hits.capped).toBe(true);
    expect((await call(c, "vocab_search_concepts", { query: "data" })).text).toContain("The service stopped at its limit");
    const q = finds()[0].searchParams;
    expect([q.get("q"), q.get("inScheme.@id"), q.get("_limit")]).toEqual(["data*", SCHEME, "100"]);
  });

  it("suggests concepts whose label starts with the prefix, and calls a complete list complete", async () => {
    const suggested = await asJson(await client(), "vocab_suggest", { prefix: "datave" });
    expect(suggested.concepts.map((h: { prefLabel: string }) => h.prefLabel)).toEqual(["Datavetenskap"]);
    expect(suggested.capped).toBe(false);
    expect(finds()[0].searchParams.get("_limit")).toBe("50");
  });

  it("passes no wildcard of the user's own to the service, and matches labels against the words as sent", async () => {
    const c = await client();
    await call(c, "vocab_search_concepts", { query: "da*ta ?x" });
    expect(finds()[0].searchParams.get("q")).toBe("data* x*");
    const hits = await asJson(c, "vocab_search_concepts", { query: "data*" });
    expect(hits.count).toBeGreaterThan(0);
    expect((await asJson(c, "vocab_suggest", { prefix: "datave*" })).concepts.map((h: { prefLabel: string }) => h.prefLabel)).toEqual(["Datavetenskap"]);
  });

  it("lists broader, narrower and related concepts from one description", async () => {
    const c = await client();
    expect((await asJson(c, "vocab_broader", { id: "Systemutveckling" })).concepts.map((r: { id: string }) => r.id)).toEqual(["Datavetenskap", "Systemanalys"]);
    expect((await asJson(c, "vocab_narrower", { id: "Datavetenskap" })).concepts.map((r: { id: string }) => r.id)).toEqual(["Systemutveckling", "Komplexitetsteori", "Datateknik"]);
    expect((await asJson(c, "vocab_related", { id: "RUP" })).concepts.map((r: { id: string }) => r.id)).toEqual(["UML"]);
  });

  it("lists no top concepts and says why in the tool's description", async () => {
    const c = await client();
    expect((await asJson(c, "vocab_top_concepts", {})).concepts).toEqual([]);
    const tools = (await c.listTools()).tools;
    expect(tools.find((t) => t.name === "vocab_top_concepts")!.description).toContain("most of its concepts have no broader concept");
  });

  it("picks a random concept by a random offset, never from the cache", async () => {
    // The same offset twice: a cached pick would be asked for once.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const c = await client(SAO, { VOCAB_CACHE_ENABLED: "true" });
    const first = await asJson(c, "vocab_random_concept", {});
    expect(first.concept.prefLabel).toBe("Datavetenskap");
    await call(c, "vocab_random_concept", {});
    const picks = finds().filter((u) => u.searchParams.get("_limit") === "1");
    expect(picks).toHaveLength(2);
    expect(picks.map((u) => u.searchParams.get("_offset"))).toEqual(["17410", "17410"]);
    vi.restoreAllMocks();
  });

  it("adds our own line for a compound heading, never the service's words", async () => {
    const uri = `${SCHEME}/Datavetenskap`;
    overrides.set("Datavetenskap", () => ld(graphWith(uri, { "@type": "ComplexSubject", prefLabel: "Datavetenskap--historia" })));
    const md = (await call(await client(), "vocab_get_concept", { id: "Datavetenskap" })).text;
    expect(md).toContain("A compound heading: a main term with subdivisions.");
    // A type named like an object's own property gives no line.
    overrides.set("Datavetenskap", () => ld(graphWith(uri, { "@type": "constructor", prefLabel: "Datavetenskap" })));
    const plain = (await call(await client(), "vocab_get_concept", { id: "Datavetenskap" })).text;
    expect(plain).not.toContain("native code");
    expect(plain).not.toContain("[object");
  });

  it("calls an answer that is not JSON-LD, or a 404 for the vocabulary or a search, a wrong address", async () => {
    overrides.set("find", () => new Response("<html>maintenance</html>", { status: 200, headers: { "content-type": "text/html" } }));
    let r = await call(await client(), "vocab_search_concepts", { query: "data" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("not be a vocabulary on id.kb.se");
    overrides.set("find", () => new Response("Not found", { status: 404 }));
    r = await call(await client(), "vocab_search_concepts", { query: "data" });
    expect(r.text).toContain("not be a vocabulary on id.kb.se");
    overrides.clear();
    overrides.set("scheme", () => new Response("Not found", { status: 404 }));
    r = await call(await client(), "vocab_scheme_info", {});
    expect(r.isError).toBe(true);
    expect(r.text).toContain("not be a vocabulary on id.kb.se");
  });

  it("names an unreachable service and another status plainly, and keeps the vocabulary out of the cache unless it is JSON-LD", async () => {
    overrides.set("find", () => new Response("", { status: 522 }));
    expect((await call(await client(), "vocab_search_concepts", { query: "data" })).text).toContain("did not answer");
    overrides.set("find", () => new Response("", { status: 500 }));
    expect((await call(await client(), "vocab_search_concepts", { query: "data" })).text).toContain("refused the request");
    overrides.clear();
    const c = await client(SAO, { VOCAB_CACHE_ENABLED: "true" });
    overrides.set("scheme", () => new Response('{"maintenance":true}', { status: 200, headers: { "content-type": "application/json" } }));
    expect((await call(c, "vocab_scheme_info", {})).isError).toBe(true);
    overrides.delete("scheme");
    expect((await call(c, "vocab_scheme_info", {})).isError).toBe(false);
  });
  it("never reads a URI outside the vocabulary, however the id or URI is encoded", async () => {
    const c = await client();
    for (const id of [
      `${SCHEME}/https%3A%2F%2Fid.kb.se%2Fterm%2Fbarn%2FKatter`,
      `${SCHEME}/https%3A%2F%2Fother.example%2Fx`,
      "https://id.kb.se/term/barn/Katter",
      ".."
    ]) {
      const r = await call(c, "vocab_get_concept", { id });
      expect(r.isError, id).toBe(true);
    }
    expect(requested.filter((u) => u.pathname !== "/term/sao" && u.pathname !== "/find.jsonld" && !u.pathname.startsWith("/term/sao/"))).toEqual([]);
    expect(requested.some((u) => u.hostname !== "id.kb.se")).toBe(false);
  });

  it("gives a linked concept outside the base its whole URI as id, and never reads it for the path", async () => {
    const uri = `${SCHEME}/A`;
    const elsewhere = "https://id.kb.se/term/barn/Katter";
    overrides.set("A", () => ld(graphWith(uri, { prefLabel: "A", broader: [{ "@id": elsewhere }] })));
    const { concept } = await asJson(await client(), "vocab_get_concept", { id: "A" });
    expect(concept.broader).toEqual([{ id: elsewhere, uri: elsewhere, prefLabel: elsewhere }]);
    expect(concept.path.map((r: { id: string }) => r.id)).toEqual([elsewhere, "A"]);
    expect(requested.some((u) => u.pathname.startsWith("/term/barn"))).toBe(false);
  });

  it("reads concepts under another URI base when the list names one", async () => {
    const c = await client([{ id: "x", baseUrl: "https://id.kb.se/term/sao-scheme", ext: { adapter: "kb", conceptUriBase: `${SCHEME}/` } }]);
    const { concept } = await asJson(c, "vocab_get_concept", { id: "RUP" });
    expect(concept.id).toBe("RUP");
    expect(conceptPaths()[0]).toBe("/term/sao/RUP");
  });

  it("stops the path after ten broader concepts, and where a broader one cannot be read", async () => {
    const uri = (t: string) => `${SCHEME}/${t}`;
    for (let i = 0; i < 15; i++) overrides.set(`L${i}`, () => ld(graphWith(uri(`L${i}`), { prefLabel: `L${i}`, broader: [{ "@id": uri(`L${i + 1}`) }] })));
    const deep = await asJson(await client(), "vocab_get_concept", { id: "L0" });
    expect(deep.concept.path).toHaveLength(11);
    expect(deep.concept.path.at(-1).id).toBe("L0");
    overrides.clear();
    overrides.set("A", () => ld(graphWith(uri("A"), { prefLabel: "A", broader: [{ "@id": uri("B") }] })));
    overrides.set("B", () => new Response("", { status: 500 }));
    const broken = await asJson(await client(), "vocab_get_concept", { id: "A" });
    expect(broken.concept.path.map((r: { id: string }) => r.id)).toEqual(["B", "A"]);
  });

  it("picks labels and notes by language where the service gives them so", async () => {
    const uri = `${SCHEME}/Benga`;
    overrides.set("Benga", () => ld(graphWith(uri, {
      prefLabelByLang: { sv: "Benga (språk)", en: "Benga language" },
      scopeNoteByLang: { en: "A Bantu language." }
    })));
    const en = await asJson(await client([{ id: "sao", baseUrl: SCHEME, ext: { adapter: "kb", defaultLang: "en" } }]), "vocab_get_concept", { id: "Benga" });
    expect([en.concept.prefLabel, en.concept.lang]).toEqual(["Benga language", "en"]);
    expect(en.concept.notes).toEqual([{ type: "scopeNote", value: "A Bantu language.", lang: "en", sourceType: "scopeNote" }]);
    const sv = await asJson(await client(), "vocab_get_concept", { id: "Benga" });
    expect([sv.concept.prefLabel, sv.concept.lang]).toEqual(["Benga (språk)", "sv"]);
  });

  it("says an empty vocabulary has no random concept, and keeps a count that is not a page of results out of the cache", async () => {
    overrides.set("find", () => ld(JSON.stringify({ totalItems: 0, items: [] })));
    expect((await call(await client(), "vocab_random_concept", {})).isError).toBe(true);
    overrides.clear();
    const c = await client(SAO, { VOCAB_CACHE_ENABLED: "true" });
    overrides.set("find", (u) => (u.searchParams.get("_limit") === "0" ? ld('{"maintenance":true}') : answer(u)));
    expect((await call(c, "vocab_random_concept", {})).isError).toBe(true);
    overrides.delete("find");
    expect((await call(c, "vocab_random_concept", {})).isError).toBe(false);
  });

  it("tells the model in the search description how this service matches words", async () => {
    const tools = (await (await client()).listTools()).tools;
    expect(tools.find((t) => t.name === "vocab_search_concepts")!.description).toContain("a word is found from its start only");
  });

  it("reads a vocabulary on id.kb.se by its address, though the list does not name it", async () => {
    const c = await client([]);
    const { concept } = await asJson(c, "vocab_get_concept", { vocab: SCHEME, id: "RUP" });
    expect(concept.path.map((r: { id: string }) => r.id)).toEqual(["Datavetenskap", "Systemutveckling", "RUP"]);
    expect((await asJson(c, "vocab_scheme_info", { vocab: `${SCHEME}/` }).then((j) => j.scheme ?? j)).title).toBe("Svenska ämnesord");
  });

  it("says in the answer what the descriptions do not, when the vocabulary is read by its address", async () => {
    const c = await client([]);
    const tools = (await c.listTools()).tools;
    // A deployment that lists no KB vocabulary keeps its descriptions.
    expect(tools.find((t) => t.name === "vocab_top_concepts")!.description).not.toContain("id.kb.se");
    expect(tools.find((t) => t.name === "vocab_search_concepts")!.description).not.toContain("id.kb.se");
    const top = await asJson(c, "vocab_top_concepts", { vocab: SCHEME });
    expect(top.concepts).toEqual([]);
    expect(top.note).toContain("most of its concepts have no broader concept");
    expect((await call(c, "vocab_top_concepts", { vocab: SCHEME })).text).toContain("most of its concepts have no broader concept");
    overrides.set("find", (u) => (u.searchParams.get("_limit") === "0" ? answer(u) : ld(JSON.stringify({ totalItems: 0, items: [] }))));
    const none = await asJson(c, "vocab_search_concepts", { vocab: SCHEME, query: "metadata" });
    expect(none.count).toBe(0);
    expect(none.note).toContain("a word is found from its start only");
    // Listed, the descriptions say it, and the answer adds nothing.
    overrides.clear();
    const listed = await asJson(await client(), "vocab_top_concepts", {});
    expect(listed.note).toBeUndefined();
  });

  it("reaches a recognized address only where the allowlist allows it", async () => {
    const c = await client([], { VOCAB_ALLOWED_DOMAINS: "vocab.example.org" });
    const r = await call(c, "vocab_scheme_info", { vocab: SCHEME });
    expect(r.isError).toBe(true);
    expect(requested).toEqual([]);
  });
});

describe("an unlisted address, by its shape", () => {
  it("goes to the adapter that recognizes it, and to TemaTres otherwise", () => {
    const of = (u: string) => adapterForAddress(new URL(u)).id;
    expect(of("https://id.kb.se/term/sao")).toBe("kb");
    expect(of("https://id.kb.se/term/barn/")).toBe("kb");
    expect(of("https://api.finto.fi/rest/v1/yso/")).toBe("skosmos");
    expect(of("https://skosmos.example.org/rest/v1/thesaurus")).toBe("skosmos");
    // TemaTres's addresses, and near misses of the others.
    for (const u of [
      "https://vocabularyserver.com/unesco/en/",
      "https://begrepp.hagstrom.nu/",
      "https://vocab.example.org/tematres/services.php",
      "https://id.kb.se/term/sao/RUP",
      "https://id.kb.se/term/sao?x=1",
      "https://id.kb.se/term/sao?",
      "https://id.kb.se/term/sao#it",
      "http://id.kb.se/term/sao",
      "https://id.kb.se.example.org/term/sao",
      "https://api.finto.fi/rest/v1/yso/search",
      "https://api.finto.fi/rest/v1/yso/?lang=en",
      "https://api.finto.fi/rest/v1/yso?",
      "https://api.finto.fi/rest/v1/yso#top",
      "https://api.finto.fi/rest/v1/yso/#"
    ]) expect(of(u), u).toBe("tematres");
  });
});
