/**
 * The Skosmos adapter: one vocabulary of a Skosmos installation, read through its REST API (v1), as SKOS.
 *
 * Configuration (the deployment's list): `baseUrl` is the vocabulary's REST root (e.g.
 * `https://api.finto.fi/rest/v1/yso/`), `ext.adapter` is "skosmos", and `ext.conceptUriBase` is required: the text
 * before the local id in the vocabulary's concept URIs (e.g. `http://www.yso.fi/onto/yso/`), since the tools pass a
 * local id and Skosmos is asked by URI. `ext.defaultLang` picks the labels; without it, the vocabulary's own default.
 *
 * Read only: no random concept, no changes.
 */

import type { EngineContext } from "@ondata-extended/profile-contract";
import type { AdapterTexts, Concept, ConceptRef, Label, Mapping, Note, SchemeInfo, SearchHit, VocabularyAdapter, VocabularyInstance } from "../../model.js";
import { localId } from "../../ids.js";
import { TTL, SkosmosProtocolError, callRest, inLang, literals, many, prop, uris } from "./client.js";

/** A Skosmos vocabulary listed without the concept URI base it needs. */
export class SkosmosConfigError extends Error {
  constructor(vocab: string) {
    super(`The vocabulary "${vocab}" is read through Skosmos but has no concept URI base configured.`);
    this.name = "SkosmosConfigError";
  }
}

/** Suggestions asked for at most, so a full list is called capped. */
const MAX_SUGGESTIONS = 50;
/** Search hits asked for at most. */
const MAX_HITS = 200;

const NOTE_PROPERTIES: readonly Note["type"][] = ["definition", "scopeNote", "historyNote", "editorialNote", "changeNote", "example", "note"];
const MAPPING_PROPERTIES = ["exactMatch", "closeMatch", "broadMatch", "narrowMatch", "relatedMatch"] as const;

function uriBase(instance: VocabularyInstance): string {
  if (!instance.conceptUriBase) throw new SkosmosConfigError(instance.id);
  return instance.conceptUriBase;
}

const conceptUri = (instance: VocabularyInstance, id: string) => `${uriBase(instance)}${id}`;

/** The local id of a concept URI: what follows the base, or else the URI's last segment. */
function idOf(instance: VocabularyInstance, uri: string): string {
  const base = uriBase(instance);
  return uri.startsWith(base) && uri.length > base.length ? uri.slice(base.length) : localId(uri);
}

/** The labels' language: the instance's, else the vocabulary's default as Skosmos gives it. */
async function langOf(ctx: EngineContext, instance: VocabularyInstance): Promise<string | undefined> {
  if (instance.defaultLang) return instance.defaultLang;
  const info = await callRest(ctx, instance.baseUrl, "", {}, TTL.vocabulary);
  return typeof info?.defaultLanguage === "string" ? info.defaultLanguage : undefined;
}

function ref(instance: VocabularyInstance, uri: string, label: string | undefined, lang?: string): ConceptRef {
  return { id: idOf(instance, uri), uri, prefLabel: label ?? idOf(instance, uri), ...(lang ? { lang } : {}) };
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

/** Search answers list a concept once per matching label; keep the first. */
function hitsFrom(instance: VocabularyInstance, answer: Record<string, unknown> | null): SearchHit[] {
  const seen = new Set<string>();
  const out: SearchHit[] = [];
  for (const x of many(answer?.results)) {
    if (!x || typeof x !== "object") continue;
    const r = x as Record<string, unknown>;
    if (typeof r.uri !== "string" || seen.has(r.uri)) continue;
    seen.add(r.uri);
    const matched = typeof r.altLabel === "string" ? r.altLabel : typeof r.hiddenLabel === "string" ? r.hiddenLabel : undefined;
    out.push({
      id: idOf(instance, r.uri), uri: r.uri, prefLabel: typeof r.prefLabel === "string" ? r.prefLabel : idOf(instance, r.uri),
      ...(typeof r.lang === "string" ? { lang: r.lang } : {}),
      ...(matched ? { matchedLabel: matched } : {}),
      ...(r.type !== undefined ? { ext: { skosmos: { types: many(r.type).filter((t): t is string => typeof t === "string") } } } : {})
    });
  }
  return out;
}

/** Text from a typed or plain literal (`dct:created` is `{ type, value }`). */
const plain = (v: unknown): string | undefined => literals(v)[0]?.value;

const TEXTS: AdapterTexts = {
  describeError(error) {
    if (error instanceof SkosmosConfigError) return "→ Tell the user: this server's vocabulary list needs a concept URI base for it.";
    if (!(error instanceof SkosmosProtocolError)) return null;
    return "→ The address may not be a Skosmos vocabulary's REST root (…/rest/v1/<vocabulary>/), or the service is misconfigured. Check the base URL.";
  }
};

export const skosmosAdapter: VocabularyAdapter = {
  id: "skosmos",
  texts: TEXTS,
  maxSuggestions: MAX_SUGGESTIONS,

  async schemeInfo(ctx, instance): Promise<SchemeInfo> {
    const [info, stats] = await Promise.all([
      callRest(ctx, instance.baseUrl, "", {}, TTL.vocabulary),
      callRest(ctx, instance.baseUrl, "vocabularyStatistics", {}, TTL.vocabulary).catch(() => null)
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

  async search(ctx, instance, query) {
    const lang = await langOf(ctx, instance);
    return hitsFrom(instance, await callRest(ctx, instance.baseUrl, "search", { query: `*${query}*`, lang, maxhits: String(MAX_HITS) }));
  },

  async suggest(ctx, instance, prefix) {
    const lang = await langOf(ctx, instance);
    return hitsFrom(instance, await callRest(ctx, instance.baseUrl, "search", { query: `${prefix}*`, lang, maxhits: String(MAX_SUGGESTIONS) }));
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
    const byUri = new Map(graph.filter((n) => typeof n.uri === "string").map((n) => [n.uri as string, n]));
    const labelOf = (u: string) => inLang(literals(byUri.get(u)?.prefLabel), lang)?.value;
    const refs = (name: string) => uris(prop(node, name)).map((u) => ref(instance, u, labelOf(u), lang));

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

    const self = ref(instance, uri, pref?.value, lang);
    return {
      ...self,
      ...(pref?.lang ? { lang: pref.lang } : {}),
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
    const lang = await langOf(ctx, instance);
    const a = await callRest(ctx, instance.baseUrl, "broader", { uri: conceptUri(instance, id), lang });
    return a ? refsFrom(instance, a.broader, lang) : null;
  },

  async narrower(ctx, instance, id) {
    const lang = await langOf(ctx, instance);
    const a = await callRest(ctx, instance.baseUrl, "narrower", { uri: conceptUri(instance, id), lang });
    return a ? refsFrom(instance, a.narrower, lang) : null;
  },

  async related(ctx, instance, id) {
    const lang = await langOf(ctx, instance);
    const a = await callRest(ctx, instance.baseUrl, "related", { uri: conceptUri(instance, id), lang });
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
