/**
 * A SPARQL endpoint over the engine's HTTP client: SELECT queries this adapter writes itself (the user never writes
 * SPARQL), sent as GET with `Accept: application/sparql-results+json` and no `format` parameter (the EU Publications
 * Office's endpoint answers 406 to `format=application/json`). Shapes, as recorded from that endpoint for EuroVoc
 * (tests/fixtures/sparql):
 * - The SPARQL 1.1 JSON results format: `head.vars` and `results.bindings`, each value `{ type, value, xml:lang? }`.
 * - The same triple may come back once per named graph, so every query asks for DISTINCT rows.
 */

import type { EngineContext } from "@ondata-extended/profile-contract";
import { HttpStatusError, TransportError, sparqlStringLiteral } from "@ondata-extended/core";

/** The endpoint answered, but not with SPARQL JSON results. */
export class SparqlProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SparqlProtocolError";
  }
}

/** Cache TTLs in seconds, as for the other adapters: concepts change slowly, the vocabulary's own data slower. */
export const TTL = { concept: 300, vocabulary: 3600 } as const;

export interface Binding {
  type: string;
  value: string;
  "xml:lang"?: string;
  datatype?: string;
}
export type Row = Record<string, Binding | undefined>;

function isResults(v: unknown): v is { head: { vars: unknown[] }; results: { bindings: unknown[] } } {
  if (!v || typeof v !== "object") return false;
  const o = v as { head?: { vars?: unknown }; results?: { bindings?: unknown } };
  return Array.isArray(o.head?.vars) && Array.isArray(o.results?.bindings);
}

/** SPARQL JSON results, so an error page is never cached in place of an answer. */
function acceptResults(a: { text: string }): boolean {
  try {
    return isResults(JSON.parse(a.text));
  } catch {
    return false;
  }
}

/**
 * One SELECT. `ttlSeconds` null: not cached (a random pick). Rows keep only well-formed bindings (a string `value`).
 * A 404 means the address is no SPARQL endpoint; 520-527 and 530 mean the endpoint could not be reached.
 */
export async function select(ctx: EngineContext, endpoint: string, query: string, ttlSeconds: number | null = TTL.concept): Promise<Row[]> {
  const url = new URL(endpoint);
  url.searchParams.set("query", query);
  const res = await ctx.http.request(
    url.toString(),
    { method: "GET", headers: { accept: "application/sparql-results+json" } },
    { ...(ttlSeconds === null ? {} : { cache: { ttlSeconds, accept: acceptResults } }), userAgent: "honest" }
  );
  if (res.status === 404) throw new SparqlProtocolError("The address answered 404: there is no SPARQL endpoint there.");
  if (res.status < 200 || res.status >= 300) {
    if ((res.status >= 520 && res.status <= 527) || res.status === 530) {
      throw new TransportError(`Network error: the vocabulary service could not be reached (HTTP ${res.status})`, url.toString(), true, "edge");
    }
    throw new HttpStatusError(res.status, res.statusText, url.toString(), null);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.text ?? "");
  } catch {
    throw new SparqlProtocolError("The endpoint answered with something other than JSON.");
  }
  if (!isResults(parsed)) throw new SparqlProtocolError("The endpoint answered with JSON that is not SPARQL results.");
  const rows: Row[] = [];
  for (const b of parsed.results.bindings) {
    if (!b || typeof b !== "object" || Array.isArray(b)) continue;
    const row: Row = {};
    for (const [k, v] of Object.entries(b as Record<string, unknown>)) {
      if (v && typeof v === "object" && typeof (v as Binding).value === "string" && typeof (v as Binding).type === "string") row[k] = v as Binding;
    }
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------------------------------
// Building queries

/**
 * A URI as a SPARQL IRI reference, or null when it cannot be one: an absolute http(s) URI without the characters
 * IRIREF forbids (`<>"{}|^\` and backtick, spaces, control characters). A concept id from a user goes through here,
 * so it can never close the reference and add to the query.
 */
export function iri(uri: string): string | null {
  if (!/^https?:\/\/[^\s]+$/i.test(uri)) return null;
  if (/[<>"{}|^`\\\u0000- \u007f]/.test(uri)) return null;
  return `<${uri}>`;
}

/** Text as a SPARQL string literal (the core's escaping). */
export const literal = (text: string): string => sparqlStringLiteral(text);

/** A language tag as a literal, only when it looks like one (letters, digits, hyphens). */
export const langLiteral = (lang: string): string | null => (/^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(lang) ? `"${lang.toLowerCase()}"` : null);

export const PREFIXES =
  "PREFIX skos: <http://www.w3.org/2004/02/skos/core#>\nPREFIX dct: <http://purl.org/dc/terms/>\n" +
  "PREFIX skosxl: <http://www.w3.org/2008/05/skos-xl#>\nPREFIX owl: <http://www.w3.org/2002/07/owl#>\n";

export const SKOS = "http://www.w3.org/2004/02/skos/core#";
export const SKOSXL = "http://www.w3.org/2008/05/skos-xl#";
export const DCT = "http://purl.org/dc/terms/";
