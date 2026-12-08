/** RDF in, triples into a SkosCollector out, with N3 (streaming: the file is never held whole). */

import { Parser } from "n3";
import type { SkosCollector } from "./collect.js";

export type Format = "turtle" | "ntriples";

/** The format from a file name or URL path: `.ttl` Turtle, `.nt` N-Triples (either may end in `.gz`). */
export function formatOf(name: string): Format | undefined {
  const path = name.replace(/[?#].*$/, "").toLowerCase().replace(/\.gz$/, "");
  if (path.endsWith(".ttl")) return "turtle";
  if (path.endsWith(".nt")) return "ntriples";
  return undefined;
}

/** Feeds every triple of the stream to the collector; resolves with the number of triples read. */
export function readInto(collector: SkosCollector, input: NodeJS.ReadableStream, format: Format): Promise<number> {
  const parser = new Parser({ format: format === "turtle" ? "text/turtle" : "application/n-triples" });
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
