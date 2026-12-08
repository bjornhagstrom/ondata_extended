/**
 * RDF in, triples into a SkosCollector out, streaming (the file is never held whole): Turtle and N-Triples with N3,
 * RDF/XML with rdfxml-streaming-parser. The XML parser never fetches an external entity (a reference to one is an
 * error) and expands an internal entity one level only, so a DOCTYPE cannot make the input grow exponentially.
 */

import { Parser } from "n3";
import { RdfXmlParser } from "rdfxml-streaming-parser";
import type { SkosCollector, Term } from "./collect.js";

export type Format = "turtle" | "ntriples" | "rdfxml";
export const FORMATS: readonly Format[] = ["turtle", "ntriples", "rdfxml"];

/**
 * The format from a file name or URL path: `.ttl` Turtle, `.nt` N-Triples, `.rdf`, `.xml` or `.owl` RDF/XML (any of
 * them may end in `.gz`).
 */
export function formatOf(name: string): Format | undefined {
  const path = name.replace(/[?#].*$/, "").toLowerCase().replace(/\.gz$/, "");
  if (path.endsWith(".ttl")) return "turtle";
  if (path.endsWith(".nt")) return "ntriples";
  if (/\.(rdf|xml|owl)$/.test(path)) return "rdfxml";
  return undefined;
}

/**
 * Feeds every triple of the stream to the collector; resolves with the number of triples read. `baseIRI` resolves
 * relative IRIs (the source's URL). Without it, a relative IRI is an error in RDF/XML, and stays relative in Turtle,
 * where the collector leaves such a concept out.
 */
export function readInto(collector: SkosCollector, input: NodeJS.ReadableStream, format: Format, baseIRI?: string): Promise<number> {
  return format === "rdfxml" ? readXml(collector, input, baseIRI) : readN3(collector, input, format, baseIRI);
}

function readN3(collector: SkosCollector, input: NodeJS.ReadableStream, format: Format, baseIRI?: string): Promise<number> {
  const parser = new Parser({
    format: format === "turtle" ? "text/turtle" : "application/n-triples",
    ...(baseIRI ? { baseIRI } : {})
  });
  let count = 0;
  return new Promise((resolve, reject) => {
    let done = false;
    let bytes = 0;
    input.on("error", (e) => { if (!done) { done = true; reject(e); } });
    // N3 never calls back for an input that ends without any data; such an input has no triples.
    input.on("data", (chunk: { length: number }) => { bytes += chunk.length; });
    input.on("end", () => { if (bytes === 0 && !done) { done = true; resolve(0); } });
    parser.parse(input, (error, quad) => {
      if (done) return;
      if (error) {
        done = true;
        (input as { destroy?: () => void }).destroy?.(); // stop reading (and downloading) after a parse error
        reject(error);
        return;
      }
      if (!quad) { done = true; resolve(count); return; }
      count++;
      collector.add(quad.subject, quad.predicate, quad.object);
    });
  });
}

function readXml(collector: SkosCollector, input: NodeJS.ReadableStream, baseIRI?: string): Promise<number> {
  const parser = new RdfXmlParser(baseIRI ? { baseIRI } : {});
  let count = 0;
  return new Promise((resolve, reject) => {
    let done = false;
    const fail = (e: Error): void => {
      if (done) return;
      done = true;
      (input as { destroy?: () => void }).destroy?.();
      parser.destroy();
      reject(e);
    };
    input.on("error", fail);
    parser.on("error", fail);
    parser.on("data", (quad: { subject: Term; predicate: Term; object: Term }) => {
      if (done) return;
      count++;
      collector.add(quad.subject, quad.predicate, quad.object);
    });
    parser.on("end", () => { if (!done) { done = true; resolve(count); } });
    // The XML parser decodes each chunk by itself; decoded here, a character split between two chunks stays whole.
    input.setEncoding("utf8");
    input.pipe(parser as unknown as NodeJS.WritableStream);
  });
}
