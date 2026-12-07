/**
 * Skosmos's REST API (v1) over the engine's HTTP client. The instance's base URL is one vocabulary's REST root, e.g.
 * `https://api.finto.fi/rest/v1/yso/`; every call is a GET relative to it. Shapes, as recorded from Finto
 * (tests/fixtures/skosmos):
 * - JSON-LD with a short `@context`: `prefLabel`, `altLabel`, `broader`… as keys, `skos:definition` and the other
 *   notes with their prefix; a value is a string, `{ lang, value }`, `{ uri }`, or a list of these.
 * - `data?uri=…&format=application/json`: the concept and its neighbours in one `graph`.
 * - An unknown concept: HTTP 404 with a plain-text body.
 * - `search`: `lang` limits the labels searched to that language; `labellang` only picks the labels returned.
 */

import type { EngineContext } from "@ondata-extended/profile-contract";
import { HttpStatusError, TransportError } from "@ondata-extended/core";

/** The service answered, but not with the JSON this adapter reads. */
export class SkosmosProtocolError extends Error {
  constructor(message: string, readonly path: string) {
    super(message);
    this.name = "SkosmosProtocolError";
  }
}

/** Cache TTLs in seconds, as for TemaTres: concepts change slowly, the vocabulary's own data slower. */
export const TTL = { concept: 300, vocabulary: 3600 } as const;

/** The REST endpoints this adapter uses; others are refused before a request is made. */
const PATHS = ["", "vocabularyStatistics", "search", "data", "broader", "narrower", "related", "broaderTransitive", "topConcepts"] as const;
export type SkosmosPath = (typeof PATHS)[number];
/** The endpoints about one concept, where a 404 is Skosmos's answer for a concept it does not have. */
const CONCEPT_PATHS: ReadonlySet<SkosmosPath> = new Set(["data", "broader", "narrower", "related", "broaderTransitive"]);

/** JSON that names a vocabulary (an id or a title), so a maintenance page is not cached for the vocabulary's hour. */
function namesVocabulary(a: { text: string }): boolean {
  try {
    const v = JSON.parse(a.text) as Record<string, unknown>;
    return !!v && typeof v === "object" && (typeof v.id === "string" || typeof v.title === "string");
  } catch {
    return false;
  }
}

export function restUrl(baseUrl: string, path: SkosmosPath, params: Record<string, string | undefined> = {}): string {
  const u = new URL(path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

/**
 * One GET; the parsed JSON object. Null only for a 404 from an endpoint about one concept (Skosmos's answer for an
 * unknown concept): a 404 for the vocabulary, a search or its top concepts means the address names no vocabulary, a
 * SkosmosProtocolError. Any other non-2xx is the engine's HttpStatusError; an edge answering for an unreachable origin
 * is a TransportError. The vocabulary's own data (its root and statistics) is cached only when it names a vocabulary.
 */
export async function callRest(
  ctx: EngineContext,
  baseUrl: string,
  path: SkosmosPath,
  params: Record<string, string | undefined> = {},
  ttlSeconds: number = TTL.concept
): Promise<Record<string, unknown> | null> {
  if (!(PATHS as readonly string[]).includes(path)) throw new SkosmosProtocolError(`Path "${path}" is not used by this adapter.`, path);
  const url = restUrl(baseUrl, path, params);
  const cache = path === "" || path === "vocabularyStatistics" ? { ttlSeconds, accept: namesVocabulary } : { ttlSeconds };
  const res = await ctx.http.request(url, { method: "GET", headers: { accept: "application/json" } }, { cache, userAgent: "honest" });
  if (res.status === 404 && CONCEPT_PATHS.has(path)) return null;
  if (res.status === 404) throw new SkosmosProtocolError("The vocabulary service has no vocabulary at this address.", path);
  if (res.status < 200 || res.status >= 300) {
    if ((res.status >= 520 && res.status <= 527) || res.status === 530) {
      throw new TransportError(`Network error: the vocabulary service could not be reached (HTTP ${res.status})`, url, true, "edge");
    }
    throw new HttpStatusError(res.status, res.statusText, url, null);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.text ?? "");
  } catch {
    throw new SkosmosProtocolError(`The vocabulary service answered "${path || "vocabulary"}" with something other than JSON.`, path);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SkosmosProtocolError(`The vocabulary service answered "${path || "vocabulary"}" with an unexpected shape.`, path);
  }
  return parsed as Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------
// JSON-LD values

export interface LangValue {
  value: string;
  lang?: string;
}

/** A value or a list of them, as a list. */
export const many = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** Literal values (a string, or `{ value, lang }`), skipping anything else. */
export function literals(v: unknown): LangValue[] {
  const out: LangValue[] = [];
  for (const x of many(v)) {
    if (typeof x === "string") out.push({ value: x });
    else if (x && typeof x === "object" && typeof (x as { value?: unknown }).value === "string") {
      const { value, lang } = x as { value: string; lang?: unknown };
      out.push({ value, ...(typeof lang === "string" && lang ? { lang } : {}) });
    }
  }
  return out;
}

/** URIs of node references (`{ uri }` or a plain string). */
export function uris(v: unknown): string[] {
  const out: string[] = [];
  for (const x of many(v)) {
    if (typeof x === "string") out.push(x);
    else if (x && typeof x === "object" && typeof (x as { uri?: unknown }).uri === "string") out.push((x as { uri: string }).uri);
  }
  return out;
}

/** The value in `lang`, else one without a language, else the first. */
export function inLang(values: LangValue[], lang: string | undefined): LangValue | undefined {
  return (lang ? values.find((l) => l.lang === lang) : undefined) ?? values.find((l) => !l.lang) ?? values[0];
}

/** A property under its short name or its `skos:` name. */
export const prop = (node: Record<string, unknown>, name: string): unknown => node[name] ?? node[`skos:${name}`];
