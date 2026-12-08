/**
 * The snapshot converter: triples to the NDJSON lines the SKOS profile reads (checked by the profile's own parser),
 * Turtle and N-Triples alike, the files written whole, and the source asked conditionally.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { createReadStream, readFileSync, readdirSync, mkdtempSync, existsSync, statSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkosCollector, convert, readInto, formatOf, metaPathOf, openSource, type SnapshotLine } from "../src/index.js";
import { parseSnapshot } from "../../profile-skos/src/snapshot.js";

const FIX = join(import.meta.dirname, "fixtures");
const V = "http://example.org/v/";
const TTL = join(FIX, "sample.ttl");
const NT = join(FIX, "sample.nt");

async function collect(file: string, format: "turtle" | "ntriples" = "turtle"): Promise<SkosCollector> {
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
    expect(counts).toEqual({ concepts: 4, deprecated: 1, outsideScheme: 1, prefLabelFallback: 0, linksDropped: 1 });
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

  it("reads N-Triples into the same lines as Turtle", async () => {
    expect((await collect(NT, "ntriples")).build({ scheme: V })).toEqual((await collect(TTL)).build({ scheme: V }));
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
  });
});

describe("files and sources", () => {
  it("tells the format from the name", () => {
    expect(formatOf("https://x.example/yso-skos.ttl?x=1")).toBe("turtle");
    expect(formatOf("dump.nt.gz")).toBe("ntriples");
    expect(formatOf("dump.rdf")).toBeUndefined();
  });

  it("writes the snapshot and its meta file whole, leaving no temporary file", async () => {
    const out = join(dir, "v.ndjson");
    const r = await convert({ source: TTL, out, scheme: V, license: "CC BY 4.0", attribution: "Example Library", now: () => new Date("2026-12-08T12:00:00Z") });
    expect(r.changed).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(["v.ndjson", "v.ndjson.meta.json"]);
    const lines = readFileSync(out, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.uri)).toEqual([`${V}p1`, `${V}p2`, `${V}p3`, `${V}p4`]);
    const meta = JSON.parse(readFileSync(metaPathOf(out), "utf8"));
    expect(meta).toMatchObject({ source: TTL, fetchedAt: "2026-12-08T12:00:00.000Z", license: "CC BY 4.0", attribution: "Example Library", counts: { triples: 54, concepts: 4 } });
    expect(meta.scheme.uri).toBe(V);
  });

  it("refuses an unknown format, a zip archive and data without concepts, and writes nothing", async () => {
    const out = join(dir, "v.ndjson");
    await expect(convert({ source: join(dir, "x.rdf"), out })).rejects.toThrow(/--format/);
    await expect(convert({ source: join(dir, "x.zip"), out, format: "turtle" })).rejects.toThrow(/zip/);
    const empty = join(dir, "empty.ttl");
    writeFileSync(empty, "<http://a.example/s> <http://a.example/p> <http://a.example/o> .\n");
    await expect(convert({ source: empty, out })).rejects.toThrow(/No concepts/);
    expect(existsSync(out)).toBe(false);
  });

  it("unpacks a .gz file", async () => {
    const gz = join(dir, "sample.ttl.gz");
    writeFileSync(gz, gzipSync(readFileSync(TTL)));
    const r = await convert({ source: gz, out: join(dir, "v.ndjson"), scheme: V });
    expect(r.changed && r.result.counts.concepts).toBe(4);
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

  it("asks whole when the snapshot itself is gone, and fails on an error status or a zip answer", async () => {
    const out = join(dir, "v.ndjson");
    writeFileSync(metaPathOf(out), JSON.stringify({ sourceEtag: '"e1"' }));
    const sent: Headers[] = [];
    const ok = (async (_u: string, init?: RequestInit) => { sent.push(new Headers(init?.headers)); return new Response(readFileSync(TTL), { status: 200 }); }) as typeof fetch;
    await convert({ source: "https://dumps.example/v.ttl", out, scheme: V, fetchImpl: ok });
    expect(sent[0].get("if-none-match")).toBeNull();
    const down = (async () => new Response("no", { status: 503 })) as typeof fetch;
    await expect(openSource("https://dumps.example/v.ttl", {}, down)).rejects.toThrow(/HTTP 503/);
    const zip = (async () => new Response("PK", { status: 200, headers: { "content-type": "application/zip" } })) as typeof fetch;
    await expect(openSource("https://dumps.example/v.ttl", {}, zip)).rejects.toThrow(/zip/);
  });
});
