/**
 * The snapshot converter: triples to the NDJSON lines the SKOS profile reads (checked by the profile's own parser),
 * Turtle, N-Triples and RDF/XML alike, from a file, a zip archive or a URL, the files written whole, and the source
 * asked conditionally.
 */

import { describe, it, expect, afterAll, beforeAll, beforeEach } from "vitest";
import { createReadStream, readFileSync, readdirSync, mkdtempSync, existsSync, statSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { build } from "esbuild";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkosCollector, convert, readInto, formatOf, metaPathOf, openSource, shownSource, type Format, type SnapshotLine } from "../src/index.js";
import { parseSnapshot } from "../../profile-skos/src/snapshot.js";

const FIX = join(import.meta.dirname, "fixtures");
const V = "http://example.org/v/";
const TTL = join(FIX, "sample.ttl");
const NT = join(FIX, "sample.nt");
const RDF = join(FIX, "sample.rdf");
const XL_EV = join(FIX, "xl-eurovoc.rdf");
const XL_AG = join(FIX, "xl-agrovoc.nt");
const XL_BLANK = join(FIX, "xl-blank.ttl");
const EV = "http://example.org/ev/";
const AG = "http://example.org/ag/";

/** A zip archive (stored or deflated entries, optionally flagged as encrypted), as a zip tool writes it. */
function zipOf(entries: { name: string; data: Buffer; store?: boolean; flags?: number }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const body = e.store ? e.data : deflateRawSync(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(e.flags ?? 0, 6);
    local.writeUInt16LE(e.store ? 0 : 8, 8); local.writeUInt32LE(crc32(e.data), 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(e.data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(e.flags ?? 0, 8); central.writeUInt16LE(e.store ? 0 : 8, 10); central.writeUInt32LE(crc32(e.data), 16);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(e.data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const dirSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dirSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

async function collect(file: string, format: Format = "turtle"): Promise<SkosCollector> {
  const c = new SkosCollector();
  await readInto(c, createReadStream(file), format);
  return c;
}
const byUri = (lines: SnapshotLine[]) => new Map(lines.map((l) => [l.uri, l]));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "snapshot-converter-"));
});

describe("from triples to snapshot lines", () => {
  it("keeps the scheme's concepts with labels, notes, links, mappings and dates", async () => {
    const { lines, counts } = (await collect(TTL)).build({ scheme: V });
    const l = byUri(lines);
    expect([...l.keys()]).toEqual([`${V}p1`, `${V}p2`, `${V}p3`, `${V}p4`]); // sorted; no deprecated, other scheme, collection or blank node
    expect(l.get(`${V}p1`)).toEqual({
      uri: `${V}p1`, prefLabel: { en: "objects", fi: "esineet", sv: "objekt" }, definition: { en: ["Things one can <b>touch</b>."] },
      narrower: [`${V}p2`], topConceptOf: [V], inScheme: [V], created: "1990-01-01", modified: "2023-02-08"
    });
    expect(l.get(`${V}p2`)).toEqual({
      uri: `${V}p2`,
      prefLabel: { en: "tools", sv: "redskap" }, // two Swedish preferred labels: the first in order stays, the other becomes an alternative
      altLabel: { en: ["implements"], sv: ["verktyg"] }, hiddenLabel: { en: ["tols"] },
      scopeNote: { en: ["Hand tools and machines."] }, note: { sv: ["En anteckning."] },
      broader: [`${V}p1`], narrower: [`${V}p3`], related: [`${V}p3`],
      exactMatch: ["http://example.net/x/9"], closeMatch: ["http://www.wikidata.org/entity/Q39546"], inScheme: [V]
    });
    // Links filled from the other side; the link to the deprecated p9 dropped and counted.
    expect(l.get(`${V}p3`)).toMatchObject({ broader: [`${V}p2`], narrower: [`${V}p4`], related: [`${V}p2`] });
    expect(l.get(`${V}p4`)).toMatchObject({ prefLabel: { fi: "vasarat" }, broader: [`${V}p3`], example: { fi: ["kirvesmiehen vasara"] } });
    expect(counts).toEqual({ concepts: 4, deprecated: 1, unreadable: 0, outsideScheme: 1, prefLabelFallback: 0, linksDropped: 1, xlLabels: 0, xlLabelsDropped: 0, plainLabelsDropped: 0, noteResources: 0, noteResourcesDropped: 0 });
  });

  it("states what the scheme says about itself", async () => {
    const { scheme } = (await collect(TTL)).build({ scheme: V });
    expect(scheme).toEqual({
      uri: V, title: { en: "Example vocabulary", sv: "Exempelvokabulär" }, license: ["http://creativecommons.org/licenses/by/4.0/"],
      rights: {}, creator: ["Example Library"], publisher: ["http://example.org/library"], modified: "2026-12-08T00:00:00+00:00"
    });
  });

  it("needs a scheme named when the data has more than one, and takes the only one by itself", async () => {
    expect(() => new SkosCollector().build()).not.toThrow();
    const c = await collect(TTL);
    expect(() => c.build()).toThrow(/2 concept schemes.*--scheme/);
    const one = new SkosCollector();
    const n = (v: string) => ({ termType: "NamedNode" as const, value: v });
    one.add(n(V), n("http://www.w3.org/1999/02/22-rdf-syntax-ns#type"), n("http://www.w3.org/2004/02/skos/core#ConceptScheme"));
    one.add(n(`${V}a`), n("http://www.w3.org/1999/02/22-rdf-syntax-ns#type"), n("http://www.w3.org/2004/02/skos/core#Concept"));
    one.add(n(`${V}a`), n("http://www.w3.org/2004/02/skos/core#inScheme"), n(V));
    one.add(n(`${V}a`), n("http://www.w3.org/2004/02/skos/core#prefLabel"), { termType: "Literal", value: "A", language: "en" });
    expect(one.build().lines.map((l) => l.uri)).toEqual([`${V}a`]);
  });

  it("keeps only the chosen languages, and all preferred labels of a concept that has none in them", async () => {
    const { lines, counts } = (await collect(TTL)).build({ scheme: V, languages: ["sv"] });
    const l = byUri(lines);
    expect(l.get(`${V}p1`)).toMatchObject({ prefLabel: { sv: "objekt" } });
    expect(l.get(`${V}p1`)!.definition).toBeUndefined();
    expect(l.get(`${V}p2`)).toMatchObject({ altLabel: { sv: ["verktyg"] }, note: { sv: ["En anteckning."] } });
    expect(l.get(`${V}p2`)!.hiddenLabel).toBeUndefined();
    expect(l.get(`${V}p4`)).toMatchObject({ prefLabel: { fi: "vasarat" } });
    expect(l.get(`${V}p4`)!.example).toBeUndefined();
    expect(counts.prefLabelFallback).toBe(1);
  });

  it("leaves out a concept the profile could not read, and every link to it", () => {
    const c = new SkosCollector();
    const n = (v: string) => ({ termType: "NamedNode" as const, value: v });
    const lit = (v: string) => ({ termType: "Literal" as const, value: v, language: "en" });
    const S = "http://www.w3.org/2004/02/skos/core#";
    const TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
    for (const id of ["a", "b"]) {
      c.add(n(`${V}${id}`), n(TYPE), n(`${S}Concept`));
      c.add(n(`${V}${id}`), n(`${S}prefLabel`), lit(id));
    }
    c.add(n(`${V}nolabel`), n(TYPE), n(`${S}Concept`)); // SKOS-XL only, say
    c.add(n("urn:x:1"), n(TYPE), n(`${S}Concept`));
    c.add(n("urn:x:1"), n(`${S}prefLabel`), lit("urn"));
    c.add(n(`${V}a`), n(`${S}broader`), n(`${V}nolabel`));
    c.add(n(`${V}a`), n(`${S}related`), n("urn:x:1"));
    c.add(n(`${V}b`), n(`${S}broader`), n(`${V}a`));
    const { lines, counts } = c.build();
    expect(lines.map((l) => l.uri)).toEqual([`${V}a`, `${V}b`]);
    expect(lines[0]).toEqual({ uri: `${V}a`, prefLabel: { en: "a" }, narrower: [`${V}b`] });
    expect(counts).toMatchObject({ concepts: 2, unreadable: 2, linksDropped: 2 });
  });

  it("builds each scheme from what was read, whatever was built before, and drops a link to itself once", () => {
    const n = (v: string) => ({ termType: "NamedNode" as const, value: v });
    const lit = (v: string) => ({ termType: "Literal" as const, value: v, language: "en" });
    const S = "http://www.w3.org/2004/02/skos/core#";
    const TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
    const [one, two] = [`${V}one`, `${V}two`];
    const read = () => {
      const c = new SkosCollector();
      for (const s of [one, two]) c.add(n(s), n(TYPE), n(`${S}ConceptScheme`));
      const concept = (id: string, ...schemes: string[]) => {
        c.add(n(`${V}${id}`), n(TYPE), n(`${S}Concept`));
        c.add(n(`${V}${id}`), n(`${S}prefLabel`), lit(id));
        for (const s of schemes) c.add(n(`${V}${id}`), n(`${S}inScheme`), n(s));
      };
      concept("y", one, two);
      concept("x", one);
      concept("z", two);
      c.add(n(`${V}x`), n(`${S}broader`), n(`${V}y`));
      c.add(n(`${V}z`), n(`${S}related`), n(`${V}y`));
      c.add(n(`${V}z`), n(`${S}broader`), n(`${V}z`));
      c.add(n(`${V}y`), n(`${S}topConceptOf`), n(one));
      c.add(n(one), n(`${S}hasTopConcept`), n(`${V}y`));
      return c;
    };
    const fresh = read().build({ scheme: two });
    const c = read();
    const first = c.build({ scheme: one });
    expect(first.lines.find((l) => l.uri === `${V}y`)).toMatchObject({ narrower: [`${V}x`], topConceptOf: [one] });
    expect(first.counts.linksDropped).toBe(0);
    const second = c.build({ scheme: two });
    expect(second).toEqual(fresh);
    expect(second.lines.find((l) => l.uri === `${V}y`)).toEqual({ uri: `${V}y`, prefLabel: { en: "y" }, related: [`${V}z`], inScheme: [two] });
    expect(second.lines.find((l) => l.uri === `${V}z`)!.broader).toBeUndefined();
    expect(second.counts.linksDropped).toBe(1); // z broader z, once
    expect(c.build({ scheme: one })).toEqual(first);
  });

  it("names a scheme's creator, publisher and licence only by a URI or a text, never by a blank node", () => {
    const c = new SkosCollector();
    const n = (v: string) => ({ termType: "NamedNode" as const, value: v });
    c.add(n(V), n("http://www.w3.org/1999/02/22-rdf-syntax-ns#type"), n("http://www.w3.org/2004/02/skos/core#ConceptScheme"));
    c.add(n(V), n("http://purl.org/dc/terms/creator"), { termType: "BlankNode", value: "b0_b1" });
    c.add(n(V), n("http://purl.org/dc/terms/creator"), { termType: "Literal", value: "A Library", language: "" });
    c.add(n(V), n("http://purl.org/dc/terms/license"), { termType: "BlankNode", value: "b0_b2" });
    expect(c.build().scheme).toMatchObject({ creator: ["A Library"], license: [] });
  });

  it("reads N-Triples into the same lines as Turtle", async () => {
    expect((await collect(NT, "ntriples")).build({ scheme: V })).toEqual((await collect(TTL)).build({ scheme: V }));
  });

  it("reads RDF/XML into the same lines as Turtle", async () => {
    const xml = new SkosCollector();
    expect(await readInto(xml, createReadStream(RDF), "rdfxml")).toBe(54); // as many triples as sample.ttl
    expect(xml.build({ scheme: V })).toEqual((await collect(TTL)).build({ scheme: V }));
  });

  it("resolves relative IRIs against the base it is given, and fails on them without one", async () => {
    const xml = (about: string) => `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:skos="http://www.w3.org/2004/02/skos/core#"><skos:Concept rdf:about="${about}"><skos:prefLabel xml:lang="en">a</skos:prefLabel></skos:Concept></rdf:RDF>`;
    const based = new SkosCollector();
    await readInto(based, Readable.from([xml("c/1")]), "rdfxml", "https://dumps.example/v/dump.rdf");
    expect(based.build({}).lines.map((l) => l.uri)).toEqual(["https://dumps.example/v/c/1"]);
    await expect(readInto(new SkosCollector(), Readable.from([xml("c/1")]), "rdfxml")).rejects.toThrow(/relative IRI/);
  });

  it("fails on RDF/XML cut short, and on a file in another encoding than UTF-8", async () => {
    const NS = `xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:skos="http://www.w3.org/2004/02/skos/core#"`;
    const cut = `<rdf:RDF ${NS}><skos:Concept rdf:about="http://x.example/1"><skos:prefLabel xml:lang="en">a</skos:prefLabel></skos:Concept><skos:Concept rdf:about="http://x.example/2">`;
    await expect(readInto(new SkosCollector(), Readable.from([cut]), "rdfxml")).rejects.toThrow();
    const latin1 = Buffer.from(`<?xml version="1.0" encoding="ISO-8859-1"?><rdf:RDF ${NS}><skos:Concept rdf:about="http://x.example/1"><skos:prefLabel xml:lang="sv">vokabulär</skos:prefLabel></skos:Concept></rdf:RDF>`, "latin1");
    await expect(readInto(new SkosCollector(), Readable.from([latin1]), "rdfxml")).rejects.toThrow(/ISO-8859-1; only UTF-8/);
    const utf8 = Buffer.from(latin1.toString("latin1").replace("ISO-8859-1", "UTF-8"));
    expect(await readInto(new SkosCollector(), Readable.from([utf8]), "rdfxml")).toBe(2);
  });

  it("keeps a character whole when a chunk of RDF/XML ends inside it", async () => {
    const doc = Buffer.from(`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:skos="http://www.w3.org/2004/02/skos/core#"><skos:Concept rdf:about="http://x.example/1"><skos:prefLabel xml:lang="sv">Exempelvokabulär</skos:prefLabel></skos:Concept></rdf:RDF>`);
    const split = doc.indexOf(Buffer.from("ä")) + 1; // between the two bytes of "ä"
    const c = new SkosCollector();
    await readInto(c, Readable.from([doc.subarray(0, split), doc.subarray(split)], { objectMode: false }), "rdfxml");
    expect(c.build({}).lines[0]!.prefLabel).toEqual({ sv: "Exempelvokabulär" });
  });

  it("never reads an external XML entity, and expands an internal one a single level", async () => {
    const head = `<?xml version="1.0"?><!DOCTYPE rdf:RDF [ <!ENTITY a "AAAA"> <!ENTITY b "&a;&a;&a;&a;"> <!ENTITY ext SYSTEM "file://${TTL}"> ]>`;
    const doc = (label: string) => `${head}<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:skos="http://www.w3.org/2004/02/skos/core#"><skos:Concept rdf:about="http://x.example/1"><skos:prefLabel xml:lang="en">${label}</skos:prefLabel></skos:Concept></rdf:RDF>`;
    const c = new SkosCollector();
    await readInto(c, Readable.from([doc("&b;")]), "rdfxml");
    expect(c.build({}).lines[0]!.prefLabel).toEqual({ en: "&a;&a;&a;&a;" });
    await expect(readInto(new SkosCollector(), Readable.from([doc("x&ext;y")]), "rdfxml")).rejects.toThrow(/entity/);
  });

  it("writes what the profile's own parser reads in full", async () => {
    const { lines } = (await collect(TTL)).build({ scheme: V });
    const s = parseSnapshot(lines.map((l) => JSON.stringify(l)).join("\n"))!;
    expect(s.byUri.size).toBe(4);
    expect(s.hasTopConceptOf).toBe(true);
    const p2 = s.byUri.get(`${V}p2`)!;
    expect(p2.labels).toEqual({ en: "tools", sv: "redskap" });
    expect(p2.hiddenLabels).toEqual([{ value: "tols", lang: "en" }]);
    expect(p2.narrower).toEqual([`${V}p3`]);
    expect(p2.mappings).toEqual([{ type: "exactMatch", uri: "http://example.net/x/9" }, { type: "closeMatch", uri: "http://www.wikidata.org/entity/Q39546" }]);
    expect(s.byUri.get(`${V}p1`)!.notes).toEqual([{ type: "definition", value: "Things one can touch.", lang: "en" }]);
  });

  it("fails on data that is not the format it was told", async () => {
    await expect(collect(join(FIX, "sample.ttl"), "ntriples")).rejects.toThrow();
    await expect(collect(join(FIX, "sample.ttl"), "rdfxml")).rejects.toThrow();
    await expect(collect(RDF, "turtle")).rejects.toThrow();
  });
});

describe("SKOS-XL labels", () => {
  it("reads labels stated as label resources after the concept, as EuroVoc does, and drops an ended one with its plain twin", async () => {
    const { lines, counts } = (await collect(XL_EV, "rdfxml")).build({ scheme: `${EV}100141` });
    expect(lines).toEqual([
      {
        uri: `${EV}4488`, prefLabel: { en: "information technology", sv: "informationsteknik" },
        // "Datenverarbeitung" only by a deprecated label resource (and its plain twin); "EDV" by a deprecated one and a current one.
        altLabel: { de: ["EDV"], en: ["IT"] },
        narrower: [`${EV}c_bf1e2c81`], topConceptOf: [`${EV}100141`], inScheme: [`${EV}100141`], created: "1995-10-02"
      },
      { uri: `${EV}c_bf1e2c81`, prefLabel: { en: "big data", sv: "stordata" }, broader: [`${EV}4488`], inScheme: [`${EV}100141`] }
    ]);
    expect(counts).toEqual({ concepts: 2, deprecated: 0, unreadable: 0, outsideScheme: 1, prefLabelFallback: 0, linksDropped: 0, xlLabels: 7, xlLabelsDropped: 2, plainLabelsDropped: 1, noteResources: 0, noteResourcesDropped: 0 });
  });

  it("gives the same lines from the label resources alone as from both ways of stating them", async () => {
    const both = (await collect(XL_EV, "rdfxml")).build({ scheme: `${EV}100141` });
    const plainGone = readFileSync(XL_EV, "utf8").replace(/\s*<(prefLabel|altLabel) xmlns="http:\/\/www\.w3\.org\/2004\/02\/skos\/core#"[^>]*>[^<]*<\/\1>/g, "");
    expect(plainGone).not.toMatch(/skos\/core#" xml:lang/);
    const xl = new SkosCollector();
    await readInto(xl, Readable.from([plainGone]), "rdfxml");
    const alone = xl.build({ scheme: `${EV}100141` });
    expect(alone.lines).toEqual(both.lines);
    expect(alone.counts).toEqual({ ...both.counts, plainLabelsDropped: 0 });
    // Without the label resources' texts (the converter before SKOS-XL), these concepts had no line at all.
    expect(alone.lines.every((l) => l.prefLabel)).toBe(true);
  });

  it("reads labels stated only as label resources before the concept, as AGROVOC does: hidden, deprecated and missing ones", async () => {
    const { lines, counts } = (await collect(XL_AG, "ntriples")).build();
    const l = byUri(lines);
    expect([...l.keys()]).toEqual([`${AG}c_12332`, `${AG}c_1474`]); // no label resource became a line, though one has a date
    expect(l.get(`${AG}c_12332`)).toEqual({
      uri: `${AG}c_12332`,
      prefLabel: { en: "maize", es: "maíz", fr: "blé d'Inde" }, // two French preferred labels: the second becomes an alternative
      altLabel: { en: ["corn"], fr: ["maïs"] }, // "Indian corn" deprecated, xl_en_nowhere without a literal form
      hiddenLabel: { "pt-br": ["milho"] },
      broader: [`${AG}c_1474`], inScheme: ["http://example.org/ag"],
      definition: { en: ["A cereal."] } // stated as a resource, with its text as rdf:value
    });
    expect(l.get(`${AG}c_1474`)).toEqual({ uri: `${AG}c_1474`, prefLabel: { en: "cereals" }, narrower: [`${AG}c_12332`], topConceptOf: ["http://example.org/ag"] });
    expect(counts).toMatchObject({ concepts: 2, xlLabels: 7, xlLabelsDropped: 2, plainLabelsDropped: 0, noteResources: 1, noteResourcesDropped: 0 });
    const en = byUri((await collect(XL_AG, "ntriples")).build({ languages: ["en"] }).lines);
    expect(en.get(`${AG}c_12332`)).toMatchObject({ prefLabel: { en: "maize" }, altLabel: { en: ["corn"] } });
    expect(en.get(`${AG}c_12332`)!.hiddenLabel).toBeUndefined();
  });

  it("reads blank label resources, and leaves out a deprecated one, its plain twin and one without a literal form", async () => {
    const { lines, counts } = (await collect(XL_BLANK)).build();
    expect(lines).toEqual([{ uri: "http://example.org/b/a", prefLabel: { en: "apples" }, altLabel: { fr: ["pomes"] }, hiddenLabel: { en: ["pomes"] } }]);
    expect(counts).toMatchObject({ xlLabels: 1, xlLabelsDropped: 2, plainLabelsDropped: 1 });
  });

  it("gives the same lines when built twice, takes no triple after building, and matches the profile's own parser", async () => {
    const c = await collect(XL_AG, "ntriples");
    const first = c.build();
    expect(c.build()).toEqual(first);
    expect(() => c.add({ termType: "NamedNode", value: `${AG}c_1474` }, { termType: "NamedNode", value: "http://www.w3.org/2008/05/skos-xl#altLabel" }, { termType: "BlankNode", value: "late" })).toThrow(/already built/);
    const s = parseSnapshot(first.lines.map((l) => JSON.stringify(l)).join("\n"))!;
    const maize = s.byUri.get(`${AG}c_12332`)!;
    expect(maize.labels).toEqual({ en: "maize", es: "maíz", fr: "blé d'Inde" });
    expect(maize.hiddenLabels).toEqual([{ value: "milho", lang: "pt-br" }]);
  });

  it("never takes a label resource's literal form for a label of a concept that does not name it", () => {
    const c = new SkosCollector();
    const n = (v: string) => ({ termType: "NamedNode" as const, value: v });
    const XLNS = "http://www.w3.org/2008/05/skos-xl#";
    c.add(n(`${V}x`), n("http://www.w3.org/1999/02/22-rdf-syntax-ns#type"), n("http://www.w3.org/2004/02/skos/core#Concept"));
    c.add(n(`${V}x`), n(`${XLNS}prefLabel`), { termType: "BlankNode", value: "b1" });
    c.add({ termType: "BlankNode", value: "b1" }, n(`${XLNS}literalForm`), { termType: "Literal", value: "x", language: "en" });
    // Nor a deprecated named node like it for that blank label resource.
    c.add(n("_:b1"), n("http://www.w3.org/2002/07/owl#deprecated"), { termType: "Literal", value: "true", language: "" });
    // A named node whose IRI looks like a blank node's key is another resource.
    c.add(n("_:b2"), n(`${XLNS}literalForm`), { termType: "Literal", value: "wrong", language: "en" });
    c.add(n(`${V}x`), n(`${XLNS}altLabel`), { termType: "BlankNode", value: "b2" });
    c.add(n(`${V}x`), n(`${XLNS}altLabel`), { termType: "Literal", value: "a literal is no label resource", language: "en" });
    const { lines, counts } = c.build();
    expect(lines).toEqual([{ uri: `${V}x`, prefLabel: { en: "x" } }]);
    expect(counts).toMatchObject({ xlLabels: 1, xlLabelsDropped: 1 });
  });
});

describe("files and sources", () => {
  it("tells the format from the name", () => {
    expect(formatOf("https://x.example/yso-skos.ttl?x=1")).toBe("turtle");
    expect(formatOf("dump.nt.gz")).toBe("ntriples");
    expect(formatOf("dump.rdf")).toBe("rdfxml");
    expect(formatOf("eurovoc_in_skos_core_concepts.xml")).toBe("rdfxml");
    expect(formatOf("dump.owl.gz")).toBe("rdfxml");
    expect(formatOf("dump.json")).toBeUndefined();
    expect(formatOf("dump.zip")).toBeUndefined();
  });

  it("writes the snapshot and its meta file whole, leaving no temporary file", async () => {
    const out = join(dir, "v.ndjson");
    const r = await convert({ source: TTL, out, scheme: V, license: "CC BY 4.0", attribution: "Example Library", now: () => new Date("2026-12-08T12:00:00Z") });
    expect(r.changed).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(["v.ndjson", "v.ndjson.meta.json"]);
    const lines = readFileSync(out, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.uri)).toEqual([`${V}p1`, `${V}p2`, `${V}p3`, `${V}p4`]);
    const meta = JSON.parse(readFileSync(metaPathOf(out), "utf8"));
    expect(meta).toMatchObject({ source: "sample.ttl", fetchedAt: "2026-12-08T12:00:00.000Z", license: "CC BY 4.0", attribution: "Example Library", counts: { triples: 54, concepts: 4 } });
    expect(meta.scheme.uri).toBe(V);
  });

  it("refuses an unknown format, --entry without a zip archive and data without concepts, and writes nothing", async () => {
    const out = join(dir, "v.ndjson");
    await expect(convert({ source: join(dir, "x.json"), out })).rejects.toThrow(/--format/);
    await expect(convert({ source: TTL, out, entry: "a.ttl" })).rejects.toThrow(/--entry is for a zip/);
    const empty = join(dir, "empty.ttl");
    writeFileSync(empty, "<http://a.example/s> <http://a.example/p> <http://a.example/o> .\n");
    await expect(convert({ source: empty, out })).rejects.toThrow(/No concepts/);
    expect(existsSync(out)).toBe(false);
  });

  it("fails on an empty file instead of waiting for ever", async () => {
    const empty = join(dir, "empty.ttl");
    writeFileSync(empty, "");
    await expect(convert({ source: empty, out: join(dir, "v.ndjson") })).rejects.toThrow(/No concepts/);
  });

  it("keeps the snapshot it has when writing the new one fails", async () => {
    const out = join(dir, "v.ndjson");
    writeFileSync(out, "OLD\n");
    mkdirSync(`${out}.tmp-${process.pid}`); // the temporary name cannot be written
    await expect(convert({ source: TTL, out, scheme: V })).rejects.toThrow();
    expect(readFileSync(out, "utf8")).toBe("OLD\n");
  });

  it("names the source without credentials, query or local path", () => {
    expect(shownSource("https://u:p@dumps.example/v.ttl?key=s#x")).toBe("https://dumps.example/v.ttl");
    expect(shownSource("/home/op/dumps/yso-skos.ttl")).toBe("yso-skos.ttl");
  });

  it("unpacks a .gz file", async () => {
    const gz = join(dir, "sample.ttl.gz");
    writeFileSync(gz, gzipSync(readFileSync(TTL)));
    const r = await convert({ source: gz, out: join(dir, "v.ndjson"), scheme: V });
    expect(r.changed && r.result.counts.concepts).toBe(4);
  });

  it("caps the unpacked size of a .gz file, not only the packed one", async () => {
    const gz = join(dir, "big.ttl.gz");
    const body = readFileSync(TTL);
    writeFileSync(gz, gzipSync(Buffer.concat([body, Buffer.from(`# ${"x".repeat(20_000)}\n`)])));
    expect(statSync(gz).size).toBeLessThan(5_000);
    await expect(convert({ source: gz, out: join(dir, "v.ndjson"), scheme: V, maxBytes: 10_000 })).rejects.toThrow(/larger than 10000 bytes/);
  });

  it("stops at the byte cap", async () => {
    await expect(convert({ source: TTL, out: join(dir, "v.ndjson"), scheme: V, maxBytes: 100 })).rejects.toThrow(/larger than 100 bytes/);
    expect(existsSync(join(dir, "v.ndjson"))).toBe(false);
  });

  it("asks a URL conditionally once it has a copy, keeps the files on 304, and asks whole with force", async () => {
    const body = readFileSync(TTL, "utf8");
    const sent: Headers[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      sent.push(h);
      if (h.get("if-none-match") === '"e1"') return new Response(null, { status: 304 });
      return new Response(body, { status: 200, headers: { "content-type": "text/turtle", etag: '"e1"', "last-modified": "Tue, 08 Dec 2026 00:03:08 GMT" } });
    }) as typeof fetch;
    const out = join(dir, "v.ndjson");
    const source = "https://dumps.example/v.ttl";
    const first = await convert({ source, out, scheme: V, fetchImpl });
    expect(first.changed).toBe(true);
    expect(sent[0].get("if-none-match")).toBeNull();
    expect(sent[0].get("user-agent")).toMatch(/^ondata-extended-snapshot-converter/);
    expect(JSON.parse(readFileSync(metaPathOf(out), "utf8"))).toMatchObject({ sourceEtag: '"e1"', sourceLastModified: "Tue, 08 Dec 2026 00:03:08 GMT" });
    const written = statSync(out).mtimeMs;
    expect(await convert({ source, out, scheme: V, fetchImpl })).toEqual({ changed: false });
    expect(sent[1].get("if-none-match")).toBe('"e1"');
    expect(sent[1].get("if-modified-since")).toBe("Tue, 08 Dec 2026 00:03:08 GMT");
    expect(statSync(out).mtimeMs).toBe(written);
    expect((await convert({ source, out, scheme: V, fetchImpl, force: true })).changed).toBe(true);
    expect(sent[2].get("if-none-match")).toBeNull();
  });

  it("asks whole again when the options changed since the last run", async () => {
    const sent: Headers[] = [];
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      sent.push(h);
      if (h.get("if-none-match") === '"e1"') return new Response(null, { status: 304 });
      return new Response(readFileSync(TTL), { status: 200, headers: { etag: '"e1"' } });
    }) as typeof fetch;
    const out = join(dir, "v.ndjson");
    const source = "https://dumps.example/v.ttl";
    await convert({ source, out, scheme: V, fetchImpl });
    const r = await convert({ source, out, scheme: V, license: "CC BY 4.0", fetchImpl });
    expect(r.changed).toBe(true);
    expect(sent[1].get("if-none-match")).toBeNull();
    expect(JSON.parse(readFileSync(metaPathOf(out), "utf8")).license).toBe("CC BY 4.0");
    expect(await convert({ source, out, scheme: V, license: "CC BY 4.0", fetchImpl })).toEqual({ changed: false });
    expect((await convert({ source, out, scheme: V, license: "CC BY 4.0", languages: ["sv"], fetchImpl })).changed).toBe(true);
  });

  it("unpacks by content type, never twice, and refuses a declared length over the cap", async () => {
    const packed = gzipSync(readFileSync(TTL));
    const asGzip = (async () => new Response(packed, { status: 200, headers: { "content-type": "application/gzip" } })) as typeof fetch;
    const a = await convert({ source: "https://dumps.example/v.ttl", out: join(dir, "a.ndjson"), scheme: V, fetchImpl: asGzip });
    expect(a.changed && a.result.counts.concepts).toBe(4);
    // A body fetch has already unpacked (Content-Encoding) is not unpacked again, even under a .gz name.
    const decoded = (async () => new Response(readFileSync(TTL), { status: 200, headers: { "content-encoding": "gzip" } })) as typeof fetch;
    const b = await convert({ source: "https://dumps.example/v.ttl.gz", out: join(dir, "b.ndjson"), scheme: V, fetchImpl: decoded });
    expect(b.changed && b.result.counts.concepts).toBe(4);
    const long = (async () => new Response("x", { status: 200, headers: { "content-length": "99999" } })) as typeof fetch;
    await expect(openSource("https://dumps.example/v.ttl", {}, long, 1000)).rejects.toThrow(/larger than 1000 bytes/);
  });

  it("resolves relative IRIs against the URL that answered, without its query, so a key in it is never written", async () => {
    const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:skos="http://www.w3.org/2004/02/skos/core#"><skos:ConceptScheme rdf:about=""/><skos:Concept rdf:about="#c1"><skos:inScheme rdf:resource=""/><skos:prefLabel xml:lang="en">a</skos:prefLabel></skos:Concept></rdf:RDF>`;
    const ttl = `@prefix skos: <http://www.w3.org/2004/02/skos/core#> . <> a skos:ConceptScheme . <#c1> a skos:Concept ; skos:inScheme <> ; skos:prefLabel "a"@en .`;
    for (const [name, body] of [["d.rdf", xml], ["d.ttl", ttl]] as const) {
      const answered = `https://mirror.example/dumps/${name}?key=s`;
      const fetchImpl = (async () => {
        const r = new Response(body, { status: 200 });
        Object.defineProperty(r, "url", { value: answered }); // as after a redirect
        return r;
      }) as typeof fetch;
      const out = join(dir, `${name}.ndjson`);
      const r = await convert({ source: `https://dumps.example/${name}?key=s`, out, fetchImpl });
      expect(r.changed && r.result.counts.concepts).toBe(1);
      expect(JSON.parse(readFileSync(out, "utf8")).uri).toBe(`https://mirror.example/dumps/${name}#c1`);
      expect(readFileSync(out, "utf8") + readFileSync(metaPathOf(out), "utf8")).not.toContain("key=s");
    }
  });

  it("cancels the download when it fails partway: an unknown format, the cap, a parse error", async () => {
    let cancelled = 0;
    const endless = (async () => new Response(new ReadableStream({
      pull(c) { c.enqueue(new TextEncoder().encode("<http://a.example/s> <http://a.example/p> <http://a.example/o> .\n")); },
      cancel() { cancelled++; }
    }), { status: 200 })) as typeof fetch;
    const out = join(dir, "v.ndjson");
    await expect(convert({ source: "https://dumps.example/download", out, fetchImpl: endless })).rejects.toThrow(/--format/);
    await expect(convert({ source: "https://dumps.example/v.nt", out, fetchImpl: endless, maxBytes: 10_000 })).rejects.toThrow(/larger than/);
    await expect(convert({ source: "https://dumps.example/v.rdf", out, fetchImpl: endless })).rejects.toThrow();
    for (let i = 0; i < 100 && cancelled < 3; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(cancelled).toBe(3);
  });

  it("asks whole when the snapshot itself is gone, and fails on an error status", async () => {
    const out = join(dir, "v.ndjson");
    writeFileSync(metaPathOf(out), JSON.stringify({ sourceEtag: '"e1"' }));
    const sent: Headers[] = [];
    const ok = (async (_u: string, init?: RequestInit) => { sent.push(new Headers(init?.headers)); return new Response(readFileSync(TTL), { status: 200 }); }) as typeof fetch;
    await convert({ source: "https://dumps.example/v.ttl", out, scheme: V, fetchImpl: ok });
    expect(sent[0].get("if-none-match")).toBeNull();
    const down = (async () => new Response("no", { status: 503 })) as typeof fetch;
    await expect(openSource("https://dumps.example/v.ttl", {}, down)).rejects.toThrow(/HTTP 503/);
  });
});

describe("zip archives", () => {
  const rdf = () => readFileSync(RDF);
  const temporary = () => readdirSync(tmpdir()).filter((n) => n.startsWith("snapshot-zip-")).length;
  /** The removal follows the stream's close and is not awaited; wait for it, up to a second. */
  async function removed(before: number): Promise<void> {
    for (let i = 0; i < 100 && temporary() !== before; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(temporary()).toBe(before);
  }

  it("reads the only RDF file of an archive, deflated or stored, beside other files and directories", async () => {
    for (const store of [false, true]) {
      const zip = join(dir, `v-${store}.zip`);
      writeFileSync(zip, zipOf([
        { name: "README.txt", data: Buffer.from("read me") }, { name: "data/", data: Buffer.alloc(0), store: true },
        { name: "data/v.rdf", data: rdf(), store }, { name: "data/._v.rdf", data: Buffer.from("fork") }, { name: "__MACOSX/data/v.rdf", data: Buffer.from("fork") }
      ]));
      const out = join(dir, `v-${store}.ndjson`);
      const r = await convert({ source: zip, out, scheme: V });
      expect(r.changed && r.result.counts.concepts).toBe(4);
      expect(readFileSync(out, "utf8")).toBe(readFileSync(join(dir, "v-false.ndjson"), "utf8"));
      expect(JSON.parse(readFileSync(metaPathOf(out), "utf8"))).toMatchObject({ source: `v-${store}.zip`, entry: "data/v.rdf" });
    }
  });

  it("asks for --entry when the archive has several RDF files, or none it knows, and then reads the one named", async () => {
    const zip = join(dir, "two.zip");
    writeFileSync(zip, zipOf([{ name: "v.rdf", data: rdf() }, { name: "v.ttl", data: readFileSync(TTL) }, { name: "v.data", data: rdf() }]));
    const out = join(dir, "v.ndjson");
    await expect(convert({ source: zip, out, scheme: V })).rejects.toThrow(/2 RDF files.*--entry/);
    await expect(convert({ source: zip, out, scheme: V, entry: "nope.rdf" })).rejects.toThrow(/no entry "nope.rdf"/);
    expect((await convert({ source: zip, out, scheme: V, entry: "v.ttl" })).changed).toBe(true);
    await expect(convert({ source: zip, out, scheme: V, entry: "v.data" })).rejects.toThrow(/--format/);
    expect((await convert({ source: zip, out, scheme: V, entry: "v.data", format: "rdfxml" })).changed).toBe(true);
    const none = join(dir, "none.zip");
    writeFileSync(none, zipOf([{ name: "v.data", data: rdf() }]));
    await expect(convert({ source: none, out, scheme: V })).rejects.toThrow(/no RDF file.*v\.data/);
  });

  it("unpacks a .gz entry", async () => {
    const zip = join(dir, "gz.zip");
    writeFileSync(zip, zipOf([{ name: "v.ttl.gz", data: gzipSync(readFileSync(TTL)), store: true }]));
    const r = await convert({ source: zip, out: join(dir, "v.ndjson"), scheme: V });
    expect(r.changed && r.result.counts.concepts).toBe(4);
  });

  it("caps the unpacked size of an entry, whatever size the archive declares", async () => {
    const big = Buffer.concat([rdf(), Buffer.from(`<!-- ${"x".repeat(50_000)} -->`)]);
    const zip = join(dir, "big.zip");
    writeFileSync(zip, zipOf([{ name: "v.rdf", data: big }]));
    expect(statSync(zip).size).toBeLessThan(5_000);
    await expect(convert({ source: zip, out: join(dir, "v.ndjson"), scheme: V, maxBytes: 10_000 })).rejects.toThrow(/larger than 10000 bytes/);
    // An archive that understates the unpacked size is still stopped at the cap.
    const lying = zipOf([{ name: "v.rdf", data: big }]);
    const at = lying.length - 22 - 46 - "v.rdf".length; // the central directory entry
    lying.writeUInt32LE(100, at + 24);
    writeFileSync(zip, lying);
    await expect(convert({ source: zip, out: join(dir, "v.ndjson"), scheme: V, maxBytes: 10_000 })).rejects.toThrow(/larger than 10000 bytes/);
    expect(existsSync(join(dir, "v.ndjson"))).toBe(false);
  });

  it("fails on an entry whose CRC-32 or size does not match the archive, stored or deflated", async () => {
    const out = join(dir, "v.ndjson");
    const zip = join(dir, "x.zip");
    const stored = zipOf([{ name: "v.rdf", data: rdf(), store: true }]);
    stored[30 + "v.rdf".length + rdf().indexOf(Buffer.from("objects"))] ^= 0x01; // "objects" becomes "nbjects"
    writeFileSync(zip, stored);
    await expect(convert({ source: zip, out, scheme: V })).rejects.toThrow(/damaged/);
    const deflated = zipOf([{ name: "v.rdf", data: rdf() }]);
    deflated.writeUInt32LE((deflated.readUInt32LE(deflated.length - 22 - 46 - "v.rdf".length + 16) ^ 1) >>> 0, deflated.length - 22 - 46 - "v.rdf".length + 16);
    writeFileSync(zip, deflated);
    await expect(convert({ source: zip, out, scheme: V })).rejects.toThrow(/damaged/);
    expect(existsSync(out)).toBe(false);
  });

  it("refuses an encrypted entry, another compression method, zip64 and a file that is not an archive", async () => {
    const out = join(dir, "v.ndjson");
    const zip = join(dir, "x.zip");
    writeFileSync(zip, zipOf([{ name: "v.rdf", data: rdf(), flags: 1 }]));
    await expect(convert({ source: zip, out })).rejects.toThrow(/encrypted/);
    const other = zipOf([{ name: "v.rdf", data: rdf(), store: true }]);
    other.writeUInt16LE(12, other.length - 22 - 46 - "v.rdf".length + 10); // bzip2
    writeFileSync(zip, other);
    await expect(convert({ source: zip, out })).rejects.toThrow(/method 12/);
    const z64 = zipOf([{ name: "v.rdf", data: rdf() }]);
    z64.writeUInt32LE(0xffffffff, z64.length - 22 + 16);
    writeFileSync(zip, z64);
    await expect(convert({ source: zip, out })).rejects.toThrow(/zip64/);
    writeFileSync(zip, readFileSync(TTL));
    await expect(convert({ source: zip, out })).rejects.toThrow(/Not a zip archive/);
    expect(existsSync(out)).toBe(false);
  });

  it("downloads an archive from a URL to a temporary file and removes it afterwards", async () => {
    const before = temporary();
    const body = zipOf([{ name: "dump.rdf", data: rdf() }]);
    const sent: Headers[] = [];
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers));
      return new Response(new Uint8Array(body), { status: 200, headers: { "content-type": "application/zip", etag: '"z1"' } });
    }) as typeof fetch;
    const out = join(dir, "v.ndjson");
    const r = await convert({ source: "https://dumps.example/download?id=7", out, scheme: V, fetchImpl });
    expect(r.changed && r.result.counts.concepts).toBe(4);
    expect(sent[0].get("accept")).toMatch(/application\/rdf\+xml/);
    expect(JSON.parse(readFileSync(metaPathOf(out), "utf8"))).toMatchObject({ source: "https://dumps.example/download", entry: "dump.rdf", sourceEtag: '"z1"' });
    await removed(before);
    // A broken archive is removed too, and an archive over the cap is not kept on disk.
    const broken = (async () => new Response("PK nothing", { status: 200, headers: { "content-type": "application/zip" } })) as typeof fetch;
    await expect(convert({ source: "https://dumps.example/v.zip", out: join(dir, "b.ndjson"), scheme: V, fetchImpl: broken })).rejects.toThrow(/Not a zip archive/);
    await expect(convert({ source: "https://dumps.example/v.zip", out: join(dir, "b.ndjson"), scheme: V, fetchImpl, maxBytes: 100 })).rejects.toThrow(/larger than 100 bytes/);
    await removed(before);
  });

  it("asks whole again when the entry changed since the last run", async () => {
    const sent: Headers[] = [];
    const body = zipOf([{ name: "a.rdf", data: rdf() }, { name: "b.ttl", data: readFileSync(TTL) }]);
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      sent.push(h);
      if (h.get("if-none-match") === '"z1"') return new Response(null, { status: 304 });
      return new Response(new Uint8Array(body), { status: 200, headers: { etag: '"z1"' } });
    }) as typeof fetch;
    const out = join(dir, "v.ndjson");
    const source = "https://dumps.example/v.zip";
    await convert({ source, out, scheme: V, entry: "a.rdf", fetchImpl });
    expect(await convert({ source, out, scheme: V, entry: "a.rdf", fetchImpl })).toEqual({ changed: false });
    expect((await convert({ source, out, scheme: V, entry: "b.ttl", fetchImpl })).changed).toBe(true);
    expect(sent[2].get("if-none-match")).toBeNull();
  });
});

describe("the command line", () => {
  let cli: string;
  beforeAll(async () => {
    // Inside the package (dist/ is ignored by git), so the bundle finds n3 in node_modules.
    cli = join(import.meta.dirname, "..", "dist", `cli-test-${process.pid}.mjs`);
    await build({ entryPoints: [join(import.meta.dirname, "..", "src", "cli.ts")], bundle: true, platform: "node", format: "esm", packages: "external", outfile: cli, logLevel: "silent" });
  });
  afterAll(() => rmSync(cli, { force: true }));
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", cwd: join(import.meta.dirname, "..") });

  it("exits 2 on bad arguments, 1 on an error and 0 when written, with the licence warning only when none is known", () => {
    expect(run().status).toBe(2);
    expect(run("--source", TTL, "--out", join(dir, "v.ndjson"), "--format", "xml").status).toBe(2);
    expect(run("--source", TTL, "--out", join(dir, "v.ndjson"), "--bogus").status).toBe(2);
    const failed = run("--source", TTL, "--out", join(dir, "v.ndjson")); // two schemes, none named
    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(/--scheme/);
    const ok = run("--source", NT, "--out", join(dir, "v.ndjson"), "--scheme", V, "--lang", " sv , en ");
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/"concepts":4/);
    expect(ok.stderr).toBe(""); // the sample names its licence
    expect(JSON.parse(readFileSync(metaPathOf(join(dir, "v.ndjson")), "utf8")).languages).toEqual(["sv", "en"]);
  });

  it("takes --max-mb as the cap on the dump's size, a whole number of megabytes", () => {
    const out = join(dir, "v.ndjson");
    for (const bad of ["0", "-1", "1.5", "x", "1e3", "1000000"]) expect(run("--source", XL_AG, "--out", out, "--max-mb", bad).status).toBe(2);
    const big = join(dir, "big.nt");
    writeFileSync(big, readFileSync(XL_AG, "utf8") + `# ${"x".repeat(1024 * 1024)}\n`);
    const capped = run("--source", big, "--out", out, "--max-mb", "1");
    expect(capped.status).toBe(1);
    expect(capped.stderr).toMatch(/larger than 1048576 bytes/);
    const ok = run("--source", big, "--out", out, "--max-mb", "2");
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/"concepts":2,.*"xlLabels":7/);
  });

  it("reads one entry of a zip archive as RDF/XML when told", () => {
    const zip = join(dir, "v.zip");
    writeFileSync(zip, zipOf([{ name: "v.data", data: readFileSync(RDF) }]));
    const ok = run("--source", zip, "--entry", "v.data", "--format", "rdfxml", "--out", join(dir, "v.ndjson"), "--scheme", V);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/"concepts":4/);
    expect(JSON.parse(readFileSync(metaPathOf(join(dir, "v.ndjson")), "utf8"))).toMatchObject({ entry: "v.data", options: { entry: "v.data", format: "rdfxml" } });
  });
});

describe("notes stated as resources", () => {
  const NR = "http://example.org/n/";
  const ttl = `@prefix skos: <http://www.w3.org/2004/02/skos/core#> . @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
<${NR}d1> rdf:value "Fruit of the apple tree."@en, "Frukt av äppelträdet."@SV ; <http://purl.org/dc/terms/source> <${NR}src> .
<${NR}a> a skos:Concept ; skos:prefLabel "apples"@en ;
  skos:definition <${NR}d1>, "Plain definition."@en ;
  skos:scopeNote [ rdf:value "Use for the fruit only."@en ] ;
  skos:note <${NR}missing>, [ rdf:value "  " ] ;
  skos:example <${NR}e1> .
<${NR}e1> rdf:value "Plain definition."@en .
<${NR}b> a skos:Concept ; skos:prefLabel "pears"@en ; skos:editorialNote <${NR}d1> .`;

  it("reads a note resource's rdf:value, named or blank, before or after the concept, and leaves out one without text", async () => {
    const c = new SkosCollector();
    await readInto(c, Readable.from([ttl]), "turtle");
    const { lines, counts } = c.build({});
    const l = byUri(lines);
    expect(l.get(`${NR}a`)).toEqual({
      uri: `${NR}a`, prefLabel: { en: "apples" },
      definition: { en: ["Fruit of the apple tree.", "Plain definition."], sv: ["Frukt av äppelträdet."] },
      scopeNote: { en: ["Use for the fruit only."] },
      example: { en: ["Plain definition."] }
    });
    // A resource named by two concepts gives its text to both; its other properties (the source) are not read.
    expect(l.get(`${NR}b`)).toEqual({ uri: `${NR}b`, prefLabel: { en: "pears" }, editorialNote: { en: ["Fruit of the apple tree."], sv: ["Frukt av äppelträdet."] } });
    expect(counts).toMatchObject({ concepts: 2, noteResources: 4, noteResourcesDropped: 2 });
    expect(c.build({ languages: ["en"] }).lines.find((x) => x.uri === `${NR}a`)!.definition).toEqual({ en: ["Fruit of the apple tree.", "Plain definition."] });
  });
});
