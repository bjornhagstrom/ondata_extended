/**
 * The Skosmos adapter: one vocabulary of a Skosmos installation, read through its REST API (v1), as SKOS.
 *
 * Configuration (the deployment's list): `baseUrl` is the vocabulary's REST root (e.g.
 * `https://api.finto.fi/rest/v1/yso/`), `ext.adapter` is "skosmos", and `ext.conceptUriBase`, the text before the
 * local id in the vocabulary's concept URIs (e.g. `http://www.yso.fi/onto/yso/`), gives short ids. Without it (a
 * vocabulary listed without one, or read by its address alone) every concept is named by its whole URI, as the answers
 * give it, and Skosmos itself says whether a URI is one of the vocabulary's concepts. `ext.defaultLang` picks the
 * labels; without it, the vocabulary's own default.
 *
 * Read only: no random concept, no changes.
 */

import type { EngineContext } from "@ondata-extended/profile-contract";
import type { AdapterTexts, Concept, ConceptRef, HitList, Label, Mapping, Note, SchemeInfo, SearchHit, VocabularyAdapter, VocabularyInstance } from "../../model.js";
import { TTL, SkosmosProtocolError, callRest, inLang, literals, many, prop, uris } from "./client.js";

/** A short id given for a Skosmos vocabulary without a concept URI base, where a concept is named by its whole URI. */
export class SkosmosUriNeededError extends Error {
  constructor(vocab: string, id: string) {
    super(`The vocabulary "${vocab}" has no concept URI base here, so "${id}" cannot be turned into a concept URI.`);
    this.name = "SkosmosUriNeededError";
  }
}

/** Suggestions asked for at most, so a full list is called capped. */
const MAX_SUGGESTIONS = 50;
/** Search hits asked for at most. */
const MAX_HITS = 200;

const NOTE_PROPERTIES: readonly Note["type"][] = ["definition", "scopeNote", "historyNote", "editorialNote", "changeNote", "example", "note"];
const MAPPING_PROPERTIES = ["exactMatch", "closeMatch", "broadMatch", "narrowMatch", "relatedMatch"] as const;

const isUri = (v: string) => /^https?:\/\//i.test(v);
/** A URI without its scheme, so `http:` and `https:` forms of one concept compare equal. */
const schemeless = (u: string) => u.replace(/^https?:/i, "");

/**
 * The concept URI for an id: an id that is itself a URI (a concept outside the base, or any concept where there is no
 * base, see idOf) as it is; a local id after the base. A local id without a base is refused before any request.
 */
function conceptUri(instance: VocabularyInstance, id: string): string {
  if (isUri(id)) return id;
  if (!instance.conceptUriBase) throw new SkosmosUriNeededError(instance.id, id);
  return `${instance.conceptUriBase}${id}`;
}

/** What follows the concept URI base, when there is one and the URI starts with it. */
function afterBase(instance: VocabularyInstance, uri: string): string | undefined {
  if (!instance.conceptUriBase) return undefined;
  const base = schemeless(instance.conceptUriBase);
  const u = schemeless(uri);
  return u.startsWith(base) && u.length > base.length ? u.slice(base.length) : undefined;
}

/**
 * The local id of a concept URI: what follows the base. A concept outside the base (a relation into another namespace)
 * keeps its whole URI as its id, so no id ever names a different concept of this vocabulary.
 */
const idOf = (instance: VocabularyInstance, uri: string): string => afterBase(instance, uri) ?? uri;

/** The labels' language: the instance's, else the vocabulary's default as Skosmos gives it. */
async function langOf(ctx: EngineContext, instance: VocabularyInstance): Promise<string | undefined> {
  if (instance.defaultLang) return instance.defaultLang;
  const info = await callRest(ctx, instance.baseUrl, "", {}, TTL.vocabulary);
  return typeof info?.defaultLanguage === "string" ? info.defaultLanguage : undefined;
}

function ref(instance: VocabularyInstance, uri: string, label: string | undefined, lang?: string): ConceptRef {
  return { id: idOf(instance, uri), uri, prefLabel: label ?? idOf(instance, uri), ...(label && lang ? { lang } : {}) };
}

/** `[{ uri, prefLabel | label }]` from a relation endpoint, as references. */
function refsFrom(instance: VocabularyInstance, list: unknown, lang: string | undefined): ConceptRef[] {
  const out: ConceptRef[] = [];
  for (const x of many(list)) {
    if (!x || typeof x !== "object") continue;
    const node = x as Record<string, unknown>;
    if (typeof node.uri !== "string") continue;
    const label = typeof node.prefLabel === "string" ? node.prefLabel : typeof node.label === "string" ? node.label : undefined;
    out.push(ref(instance, node.uri, label, lang));
  }
  return out;
}

const SKOS_CONCEPT = "http://www.w3.org/2004/02/skos/core#Concept";
const typesOf = (v: unknown) => many(v).filter((t): t is string => typeof t === "string");
/** A concept group or other collection, not a concept (Skosmos's search returns both). */
const isCollection = (types: string[]) => types.some((t) => /(^|[#/:])Collection$|ConceptGroup$/.test(t)) && !types.some((t) => /(^|[#/:])Concept$/.test(t));

/**
 * Hits from a search answer. Skosmos lists a concept once per matching label: one hit per concept, matched on its
 * preferred label when any row was, else on the first other label (alternative, or preferred in another language); a
 * hidden label is never shown as the match.
 * Collections are left out. `capped` when the rows reached the limit asked for, so the list may be cut.
 */
function hitsFrom(instance: VocabularyInstance, answer: Record<string, unknown> | null, maxRows: number, keep?: (row: Record<string, unknown>) => boolean): HitList {
  const byUri = new Map<string, SearchHit & { onPref: boolean }>();
  const rows = many(answer?.results);
  for (const x of rows) {
    if (!x || typeof x !== "object") continue;
    const r = x as Record<string, unknown>;
    if (typeof r.uri !== "string") continue;
    const types = typesOf(r.type);
    if (isCollection(types) || (keep && !keep(r))) continue;
    // A row matched on the preferred label shown has no altLabel, hiddenLabel or matchedPrefLabel (a preferred label in
    // another language, which counts as another label here).
    const other = typeof r.altLabel === "string" ? r.altLabel : typeof r.matchedPrefLabel === "string" ? r.matchedPrefLabel : undefined;
    const onPref = other === undefined && typeof r.hiddenLabel !== "string";
    const seen = byUri.get(r.uri);
    if (seen) {
      if (onPref && !seen.onPref) {
        delete seen.matchedLabel;
        seen.onPref = true;
      } else if (!seen.onPref && !seen.matchedLabel && other !== undefined) seen.matchedLabel = other;
      continue;
    }
    byUri.set(r.uri, {
      id: idOf(instance, r.uri), uri: r.uri, prefLabel: typeof r.prefLabel === "string" ? r.prefLabel : idOf(instance, r.uri),
      ...(typeof r.lang === "string" ? { lang: r.lang } : {}),
      ...(other !== undefined ? { matchedLabel: other } : {}),
      ...(types.length ? { ext: { skosmos: { types } } } : {}),
      onPref
    });
  }
  const hits: HitList = [...byUri.values()].map(({ onPref: _onPref, ...hit }) => hit);
  if (rows.length >= maxRows) hits.capped = true;
  return hits;
}

const LABEL_FIELDS = ["prefLabel", "altLabel", "hiddenLabel", "matchedPrefLabel"] as const;
/** Lower case, without wildcards, single spaces: how a query and a label are compared here. */
const folded = (v: string) => v.replace(/[*?]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Some installations find nothing for a phrase with a wildcard (`*library automation*` on a Lucene text index), though
 * they find each word. So a phrase of several words that found nothing is asked once more by its longest word, and the
 * rows are kept whose label holds the phrase (`search`) or starts with it (`suggest`). One request more, only when the
 * first found nothing. When the second keeps nothing either, the first answer stands: nothing found, and not "there may
 * be more", which only the second request's own limit would suggest.
 */
async function byLongestWord(ctx: EngineContext, instance: VocabularyInstance, text: string, labellang: string | undefined, mode: "search" | "suggest"): Promise<HitList | null> {
  const phrase = folded(text);
  // Words as a text index splits them: at anything but a letter or a digit ("computer-aided" is two).
  const words = phrase.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length < 2) return null;
  const longest = words.reduce((a, b) => (b.length > a.length ? b : a));
  const query = mode === "suggest" && longest === words[0] ? `${longest}*` : `*${longest}*`;
  const holds = (label: string) => (mode === "search" ? label.includes(phrase) : label.startsWith(phrase));
  const keep = (r: Record<string, unknown>) => LABEL_FIELDS.some((f) => typeof r[f] === "string" && holds(folded(r[f] as string)));
  // Without `unique`: one row per matching label, since the label that holds the phrase may not be the one a unique
  // row shows.
  const answer = await callRest(ctx, instance.baseUrl, "search", { query, labellang, maxhits: String(MAX_HITS) });
  const hits = hitsFrom(instance, answer, MAX_HITS, keep);
  return hits.length ? hits : null;
}

/** Text from a typed or plain literal (`dct:created` is `{ type, value }`). */
const plain = (v: unknown): string | undefined => literals(v)[0]?.value;

const TEXTS: AdapterTexts = {
  describeError(error) {
    if (error instanceof SkosmosUriNeededError) return "→ Give the concept's full URI as id, as vocab_search_concepts and vocab_top_concepts give it.";
    if (!(error instanceof SkosmosProtocolError)) return null;
    return "→ The address may not be a Skosmos vocabulary's REST root (…/rest/v1/<vocabulary>/), or the service is misconfigured. Check the base URL.";
  }
};

export const skosmosAdapter: VocabularyAdapter = {
  id: "skosmos",
  texts: TEXTS,
  maxSuggestions: MAX_SUGGESTIONS,

  // Without a base, the whole URI is the id.
  idFromUri: (instance, uri) => (instance.conceptUriBase ? afterBase(instance, uri) : uri.trim()),
  // Without a base, any URI: Skosmos answers only for the vocabulary's own concepts (404 or no such node otherwise).
  acceptsAnyUri: (instance) => !instance.conceptUriBase,

  // A vocabulary's REST root: …/rest/v1/<vocabulary>/. Read by its address, it has no concept URI base, so its concepts
  // are named by their whole URIs.
  // Not with a query or a fragment (even a lone "?" or "#"): the vocabulary would be read from another address.
  recognizes: (url) => /\/rest\/v1\/[^/]+\/?$/.test(url.pathname) && !/[?#]/.test(url.href),

  async schemeInfo(ctx, instance): Promise<SchemeInfo> {
    // In the instance's language when it names one (the title of the source line of every answer); else the default.
    const lang = instance.defaultLang;
    const [info, stats] = await Promise.all([
      callRest(ctx, instance.baseUrl, "", { lang }, TTL.vocabulary),
      callRest(ctx, instance.baseUrl, "vocabularyStatistics", { lang }, TTL.vocabulary).catch(() => null)
    ]);
    if (!info) throw new SkosmosProtocolError("The vocabulary service has no vocabulary at this address.", "");
    const schemes = many(info.conceptschemes).filter((s): s is Record<string, unknown> => !!s && typeof s === "object");
    const main = schemes.find((s) => typeof s.title === "string") ?? schemes[0];
    const concepts = stats?.concepts as { count?: unknown } | undefined;
    const count = typeof concepts?.count === "number" ? concepts.count : undefined;
    return {
      uri: typeof main?.uri === "string" ? main.uri : instance.baseUrl,
      title: typeof info.title === "string" ? info.title : instance.id,
      languages: many(info.languages).filter((l): l is string => typeof l === "string"),
      ...(count !== undefined ? { conceptCount: count } : {}),
      software: "Skosmos",
      ext: { skosmos: { id: info.id, ...(typeof info.defaultLanguage === "string" ? { defaultLanguage: info.defaultLanguage } : {}) } }
    };
  },

  // Labels in every language are searched (`lang` would limit that); `labellang` picks the labels shown. `unique` asks
  // for one row per concept, so a vocabulary with many languages fills the limit with concepts, not with one concept's
  // labels (an installation that ignores it still gets one hit per concept, see hitsFrom).
  async search(ctx, instance, query) {
    const labellang = await langOf(ctx, instance);
    const hits = hitsFrom(instance, await callRest(ctx, instance.baseUrl, "search", { query: `*${query}*`, labellang, maxhits: String(MAX_HITS), unique: "true" }), MAX_HITS);
    return hits.length ? hits : ((await byLongestWord(ctx, instance, query, labellang, "search")) ?? hits);
  },

  async suggest(ctx, instance, prefix) {
    const labellang = await langOf(ctx, instance);
    const hits = hitsFrom(instance, await callRest(ctx, instance.baseUrl, "search", { query: `${prefix}*`, labellang, maxhits: String(MAX_SUGGESTIONS), unique: "true" }), MAX_SUGGESTIONS);
    if (hits.length) return hits;
    const again = await byLongestWord(ctx, instance, prefix, labellang, "suggest");
    if (!again) return hits;
    // At most as many suggestions as asked for; capped when the second answer was, or had more.
    const out: HitList = again.slice(0, MAX_SUGGESTIONS);
    if (again.capped || again.length > MAX_SUGGESTIONS) out.capped = true;
    return out;
  },

  async getConcept(ctx, instance, id) {
    const uri = conceptUri(instance, id);
    const lang = await langOf(ctx, instance);
    const [data, up] = await Promise.all([
      callRest(ctx, instance.baseUrl, "data", { uri, format: "application/json" }),
      callRest(ctx, instance.baseUrl, "broaderTransitive", { uri, lang })
    ]);
    if (!data) return null;
    const graph = many(data.graph).filter((n): n is Record<string, unknown> => !!n && typeof n === "object");
    const node = graph.find((n) => n.uri === uri);
    if (!node) return null;
    // Without a base any URI may be asked, and an answer may describe it only as another concept's match: a concept of
    // this vocabulary is typed as one.
    if (!instance.conceptUriBase && !typesOf(node.type).some((t) => t === "skos:Concept" || t === SKOS_CONCEPT)) return null;
    const byUri = new Map(graph.filter((n) => typeof n.uri === "string").map((n) => [n.uri as string, n]));
    const labelOf = (u: string) => inLang(literals(byUri.get(u)?.prefLabel), lang);
    // Each reference tagged with its label's own language, which may differ when the wanted one is missing.
    const refs = (name: string) => uris(prop(node, name)).map((u) => { const l = labelOf(u); return ref(instance, u, l?.value, l?.lang); });

    const pref = inLang(literals(node.prefLabel), lang);
    const labels = (v: unknown): Label[] => literals(v).map((l) => ({ value: l.value, ...(l.lang ? { lang: l.lang } : {}) }));
    const notes: Note[] = [];
    for (const type of NOTE_PROPERTIES) {
      for (const l of literals(prop(node, type))) notes.push({ type, value: l.value, ...(l.lang ? { lang: l.lang } : {}), sourceType: `skos:${type}` });
    }
    const mappings: Mapping[] = [];
    for (const type of MAPPING_PROPERTIES) for (const u of uris(prop(node, type))) mappings.push({ type, uri: u });
    const groups = graph.filter((n) => uris(n["skos:member"]).includes(uri))
      .map((n) => ({ uri: n.uri, label: inLang(literals(n.prefLabel), lang)?.value }));
    const created = plain(node["dct:created"]);
    const modified = plain(node["dct:modified"]);

    // Tagged with the label's own language (the wanted one may be missing), none for an untagged label.
    const self = ref(instance, uri, pref?.value, pref?.lang);
    return {
      ...self,
      altLabels: labels(node.altLabel),
      hiddenLabels: labels(node.hiddenLabel),
      notes,
      broader: refs("broader"),
      narrower: refs("narrower"),
      related: refs("related"),
      mappings,
      path: [...pathTo(instance, uri, up, lang), self],
      ...(created ? { created } : {}),
      ...(modified ? { modified } : {}),
      ext: { skosmos: { types: many(node.type).filter((t): t is string => typeof t === "string"), ...(groups.length ? { groups } : {}) } }
    } satisfies Concept;
  },

  async broader(ctx, instance, id) {
    const uri = conceptUri(instance, id); // a short id without a base is refused before any request
    const lang = await langOf(ctx, instance);
    const a = await callRest(ctx, instance.baseUrl, "broader", { uri, lang });
    return a ? refsFrom(instance, a.broader, lang) : null;
  },

  async narrower(ctx, instance, id) {
    const uri = conceptUri(instance, id); // a short id without a base is refused before any request
    const lang = await langOf(ctx, instance);
    const a = await callRest(ctx, instance.baseUrl, "narrower", { uri, lang });
    return a ? refsFrom(instance, a.narrower, lang) : null;
  },

  async related(ctx, instance, id) {
    const uri = conceptUri(instance, id); // a short id without a base is refused before any request
    const lang = await langOf(ctx, instance);
    const a = await callRest(ctx, instance.baseUrl, "related", { uri, lang });
    return a ? refsFrom(instance, a.related, lang) : null;
  },

  async topConcepts(ctx, instance) {
    const lang = await langOf(ctx, instance);
    const a = await callRest(ctx, instance.baseUrl, "topConcepts", { lang });
    return a ? refsFrom(instance, a.topconcepts, lang) : [];
  }
};

/**
 * The path from the top down to (not including) the concept, from `broaderTransitive`: each ancestor names its own
 * broader ones; follow the first from the concept up, stopping at a repeat (polyhierarchy gives one path, not all).
 */
function pathTo(instance: VocabularyInstance, uri: string, up: Record<string, unknown> | null, lang: string | undefined): ConceptRef[] {
  const index = up?.broaderTransitive;
  if (!index || typeof index !== "object") return [];
  const nodes = index as Record<string, { uri?: unknown; prefLabel?: unknown; broader?: unknown }>;
  const self = nodes[uri];
  const chain: ConceptRef[] = [];
  const seen = new Set<string>([uri]);
  let next = uris(self?.broader)[0];
  while (next && !seen.has(next) && nodes[next]) {
    seen.add(next);
    const n = nodes[next];
    chain.push(ref(instance, next, typeof n.prefLabel === "string" ? n.prefLabel : undefined, lang));
    next = uris(n.broader)[0];
  }
  return chain.reverse();
}
