/**
 * KB's linked-data service (id.kb.se, Libris XL) over the engine's HTTP client. Shapes, as recorded from id.kb.se
 * (tests/fixtures/kb):
 * - A concept is read at its own URI with `Accept: application/ld+json`: a `@graph` with its record (`Record`, whose
 *   `mainEntity` is the concept, with `created` and `modified`), the concept itself, and a card for every node it links
 *   to (`{ "@id": "…?lens=card", "@graph": [record, node] }`), so linked concepts come with their labels.
 * - KB's vocabulary (KBV), not SKOS by name: `prefLabel`, `hasVariant` (non-preferred labels), `broader`, `related`,
 *   narrower ones as `@reverse.broader`, notes as `scopeNote`, `historyNote`…, a string or a list of strings.
 * - An unknown concept: HTTP 404.
 * - Search: `/find.jsonld?q=…&inScheme.@id=<scheme>&_limit=…&_offset=…` gives `totalItems` and `items` (full nodes).
 *   `q` is a free-text query over every field, not only labels.
 */

import type { EngineContext } from "@ondata-extended/profile-contract";
import { HttpStatusError, TransportError } from "@ondata-extended/core";

/** The service answered, but not with the JSON-LD this adapter reads. */
export class KbProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KbProtocolError";
  }
}

/** Cache TTLs in seconds, as for the other adapters: concepts change slowly, the vocabulary's own data slower. */
export const TTL = { concept: 300, vocabulary: 3600 } as const;

export type JsonNode = Record<string, unknown>;

/** JSON-LD with a graph, so a maintenance page is not cached in place of a description. */
function hasGraph(a: { text: string }): boolean {
  try {
    const v = JSON.parse(a.text) as JsonNode;
    return !!v && typeof v === "object" && Array.isArray(v["@graph"]);
  } catch {
    return false;
  }
}

async function getJson(
  ctx: EngineContext,
  url: string,
  what: string,
  options: { ttlSeconds: number | null; accept?: (a: { text: string }) => boolean; notFoundIsNull: boolean }
): Promise<JsonNode | null> {
  const cache = options.ttlSeconds === null ? undefined
    : options.accept ? { ttlSeconds: options.ttlSeconds, accept: options.accept } : { ttlSeconds: options.ttlSeconds };
  const res = await ctx.http.request(url, { method: "GET", headers: { accept: "application/ld+json" } }, { ...(cache ? { cache } : {}), userAgent: "honest" });
  if (res.status === 404 && options.notFoundIsNull) return null;
  if (res.status === 404) throw new KbProtocolError("The vocabulary service has no vocabulary at this address.");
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
    throw new KbProtocolError(`The vocabulary service answered "${what}" with something other than JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new KbProtocolError(`The vocabulary service answered "${what}" with an unexpected shape.`);
  }
  return parsed as JsonNode;
}

/** A node's description (concept or scheme) at its own URI; null for a 404 when `notFoundIsNull`. */
export async function getDescription(ctx: EngineContext, uri: string, what: string, notFoundIsNull: boolean, ttlSeconds: number = TTL.concept): Promise<JsonNode | null> {
  const answer = await getJson(ctx, uri, what, { ttlSeconds, accept: hasGraph, notFoundIsNull });
  if (answer && !Array.isArray(answer["@graph"])) throw new KbProtocolError(`The vocabulary service answered "${what}" with an unexpected shape.`);
  return answer;
}

export interface FindPage {
  totalItems: number;
  items: JsonNode[];
}

/** A page of `find` as this adapter reads it, so nothing else is cached in its place. */
function isFindPage(a: { text: string }): boolean {
  try {
    const v = JSON.parse(a.text) as JsonNode;
    return !!v && typeof v === "object" && Array.isArray(v.items) && typeof v.totalItems === "number";
  } catch {
    return false;
  }
}

/**
 * One page of `/find.jsonld` within one scheme, cached only when it is a page of results. `ttlSeconds` null: not
 * cached at all (a random pick). A 404 here means the address is not the service's, so it is an error, not "nothing
 * found".
 */
export async function find(
  ctx: EngineContext,
  schemeUri: string,
  params: { q: string; limit: number; offset?: number },
  ttlSeconds: number | null = TTL.concept
): Promise<FindPage> {
  const u = new URL("/find.jsonld", schemeUri);
  u.searchParams.set("q", params.q);
  u.searchParams.set("inScheme.@id", schemeUri);
  u.searchParams.set("_limit", String(params.limit));
  if (params.offset) u.searchParams.set("_offset", String(params.offset));
  const answer = await getJson(ctx, u.toString(), "find", { ttlSeconds, accept: isFindPage, notFoundIsNull: false });
  const items = answer?.items;
  const total = answer?.totalItems;
  if (!Array.isArray(items) || typeof total !== "number") throw new KbProtocolError('The vocabulary service answered "find" with an unexpected shape.');
  return { totalItems: total, items: items.filter((i): i is JsonNode => !!i && typeof i === "object" && !Array.isArray(i)) };
}

// ---------------------------------------------------------------------------------------
// JSON-LD values

/** A value or a list of them, as a list. */
export const many = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** Strings in a value or a list, skipping anything else. */
export const strings = (v: unknown): string[] => many(v).filter((x): x is string => typeof x === "string");

/** `@id`s of node references in a value or a list. */
export function ids(v: unknown): string[] {
  const out: string[] = [];
  for (const x of many(v)) {
    if (x && typeof x === "object" && typeof (x as JsonNode)["@id"] === "string") out.push((x as JsonNode)["@id"] as string);
  }
  return out;
}

/** `{ lang: text }` maps (`prefLabelByLang`, `titleByLang`…) as a list. */
export function byLang(v: unknown): { value: string; lang: string }[] {
  if (!v || typeof v !== "object" || Array.isArray(v)) return [];
  return Object.entries(v as Record<string, unknown>)
    .flatMap(([lang, value]) => strings(value).map((s) => ({ value: s, lang })));
}

/**
 * A URI in one form for comparing: percent-decoded, without the scheme, so `Big%20data`, `Big data` and the
 * `http:` form name the same concept. A malformed escape is compared as it is.
 */
export function sameUri(a: string, b: string): boolean {
  const norm = (u: string) => {
    let d = u;
    try {
      d = decodeURIComponent(u);
    } catch {
      // as it is
    }
    return d.replace(/^https?:/i, "");
  };
  return norm(a) === norm(b);
}

/**
 * Every node in an answer by its `@id`: the top level of the graph and each card's own graph, so a linked concept's
 * label is at hand. The first description of a node wins (the concept itself before a card of it).
 */
export function nodesOf(answer: JsonNode): Map<string, JsonNode> {
  const out = new Map<string, JsonNode>();
  const add = (n: unknown) => {
    if (!n || typeof n !== "object" || Array.isArray(n)) return;
    const node = n as JsonNode;
    if (Array.isArray(node["@graph"])) {
      for (const inner of node["@graph"]) add(inner);
      return;
    }
    const id = node["@id"];
    if (typeof id === "string" && !out.has(id)) out.set(id, node);
  };
  for (const n of many(answer["@graph"])) add(n);
  return out;
}

/** The node with this URI among `nodes`, by `sameUri`. */
export function findNode(nodes: Map<string, JsonNode>, uri: string): JsonNode | undefined {
  const exact = nodes.get(uri);
  if (exact) return exact;
  for (const [id, n] of nodes) if (sameUri(id, uri)) return n;
  return undefined;
}

/** The record describing `uri` (its `mainEntity`), for the dates. */
export function recordOf(nodes: Map<string, JsonNode>, uri: string): JsonNode | undefined {
  for (const n of nodes.values()) {
    if (n["@type"] !== "Record") continue;
    const main = ids(n.mainEntity)[0];
    if (main && sameUri(main, uri)) return n;
  }
  return undefined;
}
