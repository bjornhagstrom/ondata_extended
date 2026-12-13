/**
 * The SPARQL adapter: one SKOS concept scheme behind a SPARQL endpoint (e.g. EuroVoc at the EU Publications Office),
 * read with SELECT queries this adapter writes.
 *
 * Configuration (the deployment's list): `baseUrl` is the concept scheme's URI (e.g. `http://eurovoc.europa.eu/100141`),
 * which names the vocabulary and is never requested; `ext.endpoint` is the SPARQL endpoint (its host must be allowed);
 * `ext.adapter` is "sparql". `ext.conceptUriBase`, the text before the local id in concept URIs, gives short ids;
 * without it every concept is named by its whole URI. `ext.defaultLang` picks the labels (else English).
 *
 * A concept's own labels are read both as plain SKOS and as SKOS-XL (`skosxl:prefLabel` and the others, through
 * `skosxl:literalForm`); a deprecated SKOS-XL label is left out, with a plain label that repeats it, as the snapshot
 * converter does, unless every preferred label of the concept is deprecated (then all are shown as stated). Search, suggestions and linked concepts' names read plain labels only (faster; EuroVoc's and AGROVOC's
 * endpoints state every current label both ways). Every concept query requires `skos:inScheme` the scheme, so a URI of
 * another vocabulary on the same endpoint is not found. Read only: no changes.
 */

import type { EngineContext } from "@ondata-extended/profile-contract";
import type { AdapterTexts, Concept, ConceptRef, HitList, Label, Mapping, Note, SchemeInfo, VocabularyAdapter, VocabularyInstance } from "../../model.js";
import { DCT, PREFIXES, SKOS, SKOSXL, SparqlProtocolError, TTL, iri, langLiteral, literal, select, type Row } from "./client.js";

/** A SPARQL vocabulary listed without its endpoint, or with a scheme URI that is not an http(s) IRI. */
export class SparqlConfigError extends Error {
  constructor(vocab: string, what = "no endpoint configured") {
    super(`The vocabulary "${vocab}" is read over SPARQL but has ${what}.`);
    this.name = "SparqlConfigError";
  }
}

/** A short id given for a vocabulary without a concept URI base, where a concept is named by its whole URI. */
export class SparqlUriNeededError extends Error {
  constructor(vocab: string, id: string) {
    super(`The vocabulary "${vocab}" has no concept URI base here, so "${id}" cannot be turned into a concept URI.`);
    this.name = "SparqlUriNeededError";
  }
}

/** Concepts in a search answer at most, and rows asked for (a row per matching label). */
const MAX_HITS = 100;
const MAX_ROWS = 500;
/** Suggestions at most, and rows asked for. */
const MAX_SUGGESTIONS = 50;
const MAX_SUGGESTION_ROWS = 250;
/** Labels read for linked concepts at most, and per query. */
const MAX_LINKED = 300;
const LABEL_BATCH = 100;
/** Concepts read on a path at most. */
const MAX_PATH = 20;
/** Rows for one concept (labels in every language, notes, relations, mappings) and for the top concepts, at most. */
const MAX_CONCEPT_ROWS = 10_000;
const MAX_TOP_ROWS = 10_000;

const NOTE_PROPERTIES: readonly Note["type"][] = ["definition", "scopeNote", "historyNote", "editorialNote", "changeNote", "example", "note"];
const MAPPING_PROPERTIES = ["exactMatch", "closeMatch", "broadMatch", "narrowMatch", "relatedMatch"] as const;
const LABEL_PROPERTIES = ["prefLabel", "altLabel", "hiddenLabel"] as const;

function endpointOf(instance: VocabularyInstance): string {
  if (!instance.endpoint) throw new SparqlConfigError(instance.id);
  return instance.endpoint;
}

/** The scheme as an IRI reference; a scheme URI that cannot be one is a configuration error. */
function schemeIri(instance: VocabularyInstance): string {
  const s = iri(instance.baseUrl);
  if (!s) throw new SparqlConfigError(instance.id, "a concept scheme URI that is not an http(s) IRI");
  return s;
}

function shownEndpoint(endpoint: string): string {
  try {
    const u = new URL(endpoint);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return "";
  }
}

const isUri = (v: string) => /^https?:\/\//i.test(v);
const schemeless = (u: string) => u.replace(/^https?:/i, "");

/** What follows the concept URI base, when there is one and the URI starts with it. */
function afterBase(instance: VocabularyInstance, uri: string): string | undefined {
  if (!instance.conceptUriBase) return undefined;
  const base = schemeless(instance.conceptUriBase);
  const u = schemeless(uri);
  return u.startsWith(base) && u.length > base.length ? u.slice(base.length) : undefined;
}

/** A concept's id: what follows the base, else its whole URI (so no id names another concept). */
const idOf = (instance: VocabularyInstance, uri: string): string => afterBase(instance, uri) ?? uri;

/** The concept URI for an id; a short id without a base is refused before any request. */
function conceptUri(instance: VocabularyInstance, id: string): string {
  if (isUri(id)) return id;
  if (!instance.conceptUriBase) throw new SparqlUriNeededError(instance.id, id);
  return `${instance.conceptUriBase}${id}`;
}

/** The labels' language: the instance's, else English. */
const langOf = (instance: VocabularyInstance) => instance.defaultLang ?? "en";

/** The label in the wanted language, else its base language, English, one without a language, the first. */
function pick(labels: Label[], lang: string): Label | undefined {
  const base = lang.split("-")[0].toLowerCase();
  const by = (f: (l: string) => boolean) => labels.find((l) => f((l.lang ?? "").toLowerCase()));
  return by((l) => l === lang.toLowerCase()) ?? by((l) => l.split("-")[0] === base) ?? by((l) => l === "en") ?? by((l) => l === "") ?? labels[0];
}

const labelFrom = (b: Row[string]): Label | undefined =>
  b && b.type !== "uri" && b.type !== "bnode" ? { value: b.value, ...(b["xml:lang"] ? { lang: b["xml:lang"] } : {}) } : undefined;

/** `owl:deprecated` given as true: `true` (AGROVOC) or `1` (EuroVoc), as xsd:boolean or plain, as the converter reads it. */
const isTrue = (b: Row[string]) => !!b && b.type !== "uri" && b.type !== "bnode" && /^(true|1)$/i.test(b.value.trim());

/**
 * A concept's labels of one property from its plain and SKOS-XL rows: the plain ones, without those that only a
 * deprecated label resource states (same language, in any case, and text), then the current SKOS-XL ones not already
 * there. `keepEnded`: deprecated label resources count as current ones.
 */
function mergedLabels(rows: Row[], prop: (typeof LABEL_PROPERTIES)[number], keepEnded = false): Label[] {
  const key = (l: Label) => `${(l.lang ?? "").toLowerCase()}\u0000${l.value}`;
  const current = new Map<string, Label>();
  const ended = new Set<string>();
  const plain: Label[] = [];
  for (const r of rows) {
    const l = labelFrom(r.o);
    if (!l) continue;
    if (r.p?.value === `${SKOS}${prop}`) plain.push(l);
    else if (r.p?.value === `${SKOSXL}${prop}`) {
      if (isTrue(r.d) && !keepEnded) ended.add(key(l));
      else if (!current.has(key(l))) current.set(key(l), l);
    }
  }
  const kept = plain.filter((l) => current.has(key(l)) || !ended.has(key(l)));
  const have = new Set(kept.map(key));
  return [...kept, ...[...current].filter(([k]) => !have.has(k)).map(([, l]) => l)];
}

/**
 * A FILTER keeping labels in the wanted language's base language and English, with any region or script (`langMatches`
 * is SPARQL's case-insensitive range match: "en" takes "en-GB"), and labels without a language: fewer rows from
 * multilingual data. A vocabulary with neither language gives ids where a linked concept's label would be; its list
 * entry names its language (`defaultLang`).
 */
function langFilter(variable: string, lang: string): string {
  const ranges = [...new Set([lang.split("-")[0].toLowerCase(), "en"])].map(langLiteral).filter(Boolean);
  return `FILTER(${[...ranges.map((r) => `langMatches(LANG(${variable}), ${r})`), `LANG(${variable}) = ""`].join(" || ")})`;
}

function ref(instance: VocabularyInstance, uri: string, label: Label | undefined): ConceptRef {
  return { id: idOf(instance, uri), uri, prefLabel: label?.value ?? idOf(instance, uri), ...(label?.lang ? { lang: label.lang } : {}) };
}

/** Labels of these concepts in the wanted language (one query), by URI. */
async function labelsOf(ctx: EngineContext, instance: VocabularyInstance, uris: string[]): Promise<Map<string, Label>> {
  const out = new Map<string, Label>();
  const refs = [...new Set(uris)].map(iri).filter((r): r is string => r !== null).slice(0, MAX_LINKED);
  if (!refs.length) return out;
  const lang = langOf(instance);
  // In batches, so a request line stays short (a GET of 300 IRIs would pass 8 kB); a batch that fails leaves its
  // concepts with their ids as labels rather than failing the concept.
  const batches: string[][] = [];
  for (let i = 0; i < refs.length; i += LABEL_BATCH) batches.push(refs.slice(i, i + LABEL_BATCH));
  const answers = await Promise.all(batches.map((b) => select(ctx, endpointOf(instance), `${PREFIXES}SELECT DISTINCT ?r ?l WHERE {
  VALUES ?r { ${b.join(" ")} }
  ?r skos:prefLabel ?l . ${langFilter("?l", lang)}
}`).catch(() => [] as Row[])));
  const rows = answers.flat();
  const all = new Map<string, Label[]>();
  for (const r of rows) {
    const l = labelFrom(r.l);
    if (!r.r || !l) continue;
    all.set(r.r.value, [...(all.get(r.r.value) ?? []), l]);
  }
  for (const [u, ls] of all) {
    const p = pick(ls, lang);
    if (p) out.set(u, p);
  }
  return out;
}

/**
 * Hits from label rows (`?c ?p ?l`, and `?pl` for the preferred label in the wanted language): one per concept, in the
 * order of the first row; matched on the preferred label when any row was, else on the first alternative one (a hidden
 * label is never shown). Exact matches first. `capped` when the rows reached the limit asked for.
 */
function hitsFrom(instance: VocabularyInstance, rows: Row[], text: string, maxRows: number, maxHits: number): HitList {
  const lang = langOf(instance);
  const wanted = text.toLowerCase();
  const byUri = new Map<string, { uri: string; prefs: Label[]; onPref: boolean; matched?: string; exact: boolean }>();
  for (const r of rows) {
    const c = r.c?.type === "uri" ? r.c.value : undefined;
    const l = labelFrom(r.l);
    if (!c || !l) continue;
    const hit = byUri.get(c) ?? { uri: c, prefs: [], onPref: false, exact: false };
    byUri.set(c, hit);
    const pl = labelFrom(r.pl);
    if (pl && !hit.prefs.some((p) => p.value === pl.value && p.lang === pl.lang)) hit.prefs.push(pl);
    const prop = r.p?.value;
    if (l.value.toLowerCase() === wanted && prop !== `${SKOS}hiddenLabel`) hit.exact = true;
    if (prop === `${SKOS}prefLabel`) {
      hit.prefs.push(l);
      if (!l.lang || l.lang.toLowerCase().split("-")[0] === lang.toLowerCase().split("-")[0]) hit.onPref = true;
      else if (!hit.matched) hit.matched = l.value;
    } else if (prop === `${SKOS}altLabel` && !hit.matched) hit.matched = l.value;
  }
  const all = [...byUri.values()];
  const ordered = [...all.filter((h) => h.exact), ...all.filter((h) => !h.exact)];
  const hits: HitList = ordered.slice(0, maxHits).map((h) => {
    const p = pick(h.prefs, lang);
    const shown = p?.value;
    const matched = !h.onPref && h.matched && h.matched !== shown ? h.matched : undefined;
    return { ...ref(instance, h.uri, p), ...(matched ? { matchedLabel: matched } : {}) };
  });
  if (rows.length >= maxRows || all.length > maxHits) hits.capped = true;
  return hits;
}

/**
 * Label rows of the scheme's concepts whose label passes `test` (a FILTER on `?lc`, the lower-cased label), a label
 * equal to the text first, so an exact match is in the rows even when more than the limit match.
 */
function labelQuery(instance: VocabularyInstance, test: string, text: string, limit: number): string {
  return `${PREFIXES}SELECT DISTINCT ?c ?p ?l ?pl WHERE {
  ?c skos:inScheme ${schemeIri(instance)} .
  VALUES ?p { skos:prefLabel skos:altLabel skos:hiddenLabel }
  ?c ?p ?l .
  BIND(LCASE(STR(?l)) AS ?lc)
  FILTER(${test})
  OPTIONAL { ?c skos:prefLabel ?pl . ${langFilter("?pl", langOf(instance))} }
}
ORDER BY DESC(LCASE(STR(?l)) = ${literal(text)})
LIMIT ${limit}`;
}

/** The user's text as searched: wildcards dropped, spaces single, lower case. */
const searchText = (text: string) => text.replace(/[*?]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

const TEXTS: AdapterTexts = {
  search: "Over SPARQL, labels in every language are matched anywhere in the text, without wildcards.",
  describeError(error) {
    if (error instanceof SparqlConfigError) return "→ Tell the user: this server's vocabulary list needs a SPARQL endpoint and a concept scheme URI for it.";
    if (error instanceof SparqlUriNeededError) return "→ Give the concept's full URI as id, as vocab_search_concepts and vocab_top_concepts give it.";
    if (!(error instanceof SparqlProtocolError)) return null;
    return "→ The vocabulary's SPARQL endpoint did not answer with SPARQL results; the service may be down or the endpoint misconfigured.";
  }
};

/** A concept's relation to another, read in both directions (EuroVoc states narrower only as the other's broader). */
const RELATIONS = {
  broader: "{ ?s skos:broader ?r } UNION { ?r skos:narrower ?s }",
  narrower: "{ ?s skos:narrower ?r } UNION { ?r skos:broader ?s }",
  related: "{ ?s skos:related ?r } UNION { ?r skos:related ?s }"
} as const;

/**
 * Concepts related to one: [] when it has none, null when it is not a concept of the scheme. One query: the concept's
 * own `inScheme` row is always there when it exists, with the related ones (and their labels) optional.
 */
async function relatedOf(ctx: EngineContext, instance: VocabularyInstance, id: string, kind: keyof typeof RELATIONS): Promise<ConceptRef[] | null> {
  const uri = conceptUri(instance, id);
  const s = iri(uri);
  if (!s) return null;
  const lang = langOf(instance);
  const rows = await select(ctx, endpointOf(instance), `${PREFIXES}SELECT DISTINCT ?r ?l WHERE {
  ${s} skos:inScheme ${schemeIri(instance)} .
  OPTIONAL {
    ${RELATIONS[kind].replaceAll("?s", () => s)}
    FILTER(isIRI(?r))
    OPTIONAL { ?r skos:prefLabel ?l . ${langFilter("?l", lang)} }
  }
}`);
  if (!rows.length) return null;
  const labels = new Map<string, Label[]>();
  for (const r of rows) {
    if (!r.r) continue;
    const l = labelFrom(r.l);
    labels.set(r.r.value, [...(labels.get(r.r.value) ?? []), ...(l ? [l] : [])]);
  }
  return [...labels].map(([u, ls]) => ref(instance, u, pick(ls, lang)));
}

async function conceptCount(ctx: EngineContext, instance: VocabularyInstance): Promise<number | undefined> {
  const rows = await select(ctx, endpointOf(instance), `${PREFIXES}SELECT (COUNT(DISTINCT ?c) AS ?n) WHERE { ?c skos:inScheme ${schemeIri(instance)} }`, TTL.vocabulary);
  const n = Number(rows[0]?.n?.value);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

export const sparqlAdapter: VocabularyAdapter = {
  id: "sparql",
  texts: TEXTS,
  maxSuggestions: MAX_SUGGESTIONS,

  idFromUri: (instance, uri) => (instance.conceptUriBase ? afterBase(instance, uri) : uri.trim()),
  // Without a base, any URI: every concept query requires it to be in the scheme.
  acceptsAnyUri: (instance) => !instance.conceptUriBase,

  async schemeInfo(ctx, instance): Promise<SchemeInfo> {
    const s = schemeIri(instance);
    const [rows, count] = await Promise.all([
      select(ctx, endpointOf(instance), `${PREFIXES}SELECT DISTINCT ?p ?o WHERE {
  VALUES ?p { skos:prefLabel dct:title dct:description dct:created dct:modified dct:creator dct:publisher dct:license dct:rights }
  ${s} ?p ?o .
}
LIMIT 500`, TTL.vocabulary),
      conceptCount(ctx, instance).catch(() => undefined)
    ]);
    const lang = langOf(instance);
    const of = (prop: string) => rows.filter((r) => r.p?.value === prop).map((r) => r.o).filter((o): o is NonNullable<typeof o> => !!o);
    const text = (prop: string) => pick(of(prop).map(labelFrom).filter((l): l is Label => !!l), lang)?.value;
    const value = (prop: string) => of(prop)[0]?.value;
    const titles = [...of(`${DCT}title`), ...of(`${SKOS}prefLabel`)].map(labelFrom).filter((l): l is Label => !!l);
    const title = text(`${DCT}title`) ?? text(`${SKOS}prefLabel`) ?? instance.id;
    const optional = (key: string, v: string | undefined) => (v ? { [key]: v } : {});
    return {
      uri: instance.baseUrl,
      title,
      // The languages the scheme's own title is given in: a hint, not a count of every label (that query is heavy).
      languages: [...new Set(titles.map((l) => l.lang).filter((l): l is string => !!l))].sort(),
      ...(count !== undefined ? { conceptCount: count } : {}),
      ...optional("description", text(`${DCT}description`)),
      ...optional("created", value(`${DCT}created`)),
      ...optional("modified", value(`${DCT}modified`)),
      ...optional("creator", text(`${DCT}creator`) ?? value(`${DCT}creator`)),
      ...optional("publisher", text(`${DCT}publisher`) ?? value(`${DCT}publisher`)),
      ...optional("rights", value(`${DCT}license`) ?? text(`${DCT}rights`)),
      software: "SPARQL endpoint",
      // Without a query string or credentials, in case a deployment's endpoint carries a key there.
      ext: { sparql: { endpoint: shownEndpoint(endpointOf(instance)) } }
    };
  },

  async search(ctx, instance, query) {
    const text = searchText(query);
    if (!text) return [];
    const rows = await select(ctx, endpointOf(instance), labelQuery(instance, `CONTAINS(?lc, ${literal(text)})`, text, MAX_ROWS));
    return hitsFrom(instance, rows, text, MAX_ROWS, MAX_HITS);
  },

  async suggest(ctx, instance, prefix) {
    const text = searchText(prefix);
    if (!text) return [];
    const rows = await select(ctx, endpointOf(instance), labelQuery(instance, `STRSTARTS(?lc, ${literal(text)}) && ?p != skos:hiddenLabel`, text, MAX_SUGGESTION_ROWS));
    return hitsFrom(instance, rows, text, MAX_SUGGESTION_ROWS, MAX_SUGGESTIONS);
  },

  async getConcept(ctx, instance, id) {
    const uri = conceptUri(instance, id);
    const s = iri(uri);
    if (!s) return null;
    const endpoint = endpointOf(instance);
    const scheme = schemeIri(instance);
    // inScheme too, so a concept with none of the others still has a row.
    const props = [...LABEL_PROPERTIES, ...NOTE_PROPERTIES, ...MAPPING_PROPERTIES, "broader", "related", "inScheme"].map((p) => `skos:${p}`);
    const [rows, up] = await Promise.all([
      // SKOS-XL labels with their deprecation (`?d`), so ended labels can be left out.
      select(ctx, endpoint, `${PREFIXES}SELECT DISTINCT ?p ?o ?d WHERE {
  ${s} skos:inScheme ${scheme} .
  { VALUES ?p { ${props.join(" ")} dct:created dct:modified } ${s} ?p ?o . }
  UNION { VALUES ?p { skosxl:prefLabel skosxl:altLabel skosxl:hiddenLabel } ${s} ?p ?x . ?x skosxl:literalForm ?o . OPTIONAL { ?x owl:deprecated ?d } }
  UNION { ?o skos:broader ${s} . BIND(skos:narrower AS ?p) }
  UNION { ${s} skos:narrower ?o . BIND(skos:narrower AS ?p) }
  UNION { ?o skos:related ${s} . BIND(skos:related AS ?p) }
  UNION { ?o skos:narrower ${s} . BIND(skos:broader AS ?p) }
}
LIMIT ${MAX_CONCEPT_ROWS}`),
      // Each ancestor with its own broader ones, within the scheme (polyhierarchy: one path, the first).
      // A hierarchy stated as broader, as narrower, or both.
      select(ctx, endpoint, `${PREFIXES}SELECT DISTINCT ?a ?b WHERE {
  ${s} (skos:broader|^skos:narrower)+ ?a .
  ?a skos:inScheme ${scheme} .
  OPTIONAL { ?a (skos:broader|^skos:narrower) ?b . ?b skos:inScheme ${scheme} }
}
LIMIT 500`).catch(() => [] as Row[])
    ]);
    if (!rows.length) return null;
    const lang = langOf(instance);
    const values = (prop: string) => rows.filter((r) => r.p?.value === `${SKOS}${prop}`).map((r) => r.o).filter((o): o is NonNullable<typeof o> => !!o);
    const labels = (prop: string): Label[] => values(prop).map(labelFrom).filter((l): l is Label => !!l);
    // A concept whose preferred labels are all ended (EuroVoc's 5757, the EMCDDA) is itself an ended one, which this
    // adapter shows like any other: then its labels are given as stated, ended ones too, rather than none.
    const concluded = mergedLabels(rows, "prefLabel").length === 0;
    const own = (prop: (typeof LABEL_PROPERTIES)[number]) => mergedLabels(rows, prop, concluded);
    const uris = (prop: string) => [...new Set(values(prop).filter((o) => o.type === "uri").map((o) => o.value))];

    // The path: from the concept up through the first broader concept, until a top or a repeat.
    const parents = new Map<string, string[]>();
    for (const r of up) {
      if (!r.a) continue;
      if (!parents.has(r.a.value)) parents.set(r.a.value, []);
      if (r.b) parents.get(r.a.value)!.push(r.b.value);
    }
    const chain: string[] = [];
    const seen = new Set([uri]);
    let next = uris("broader").find((u) => parents.has(u));
    while (next && !seen.has(next) && chain.length < MAX_PATH) {
      seen.add(next);
      chain.unshift(next);
      next = parents.get(next)?.[0];
    }

    // Narrower last: a hub concept may have more than MAX_LINKED of them, and the path and related concepts keep their labels.
    const linked = [...uris("broader"), ...chain, ...uris("related"), ...uris("narrower")];
    const names = await labelsOf(ctx, instance, linked);
    const refsOf = (prop: string) => uris(prop).map((u) => ref(instance, u, names.get(u)));
    const pref = pick(own("prefLabel"), lang);
    const notes: Note[] = [];
    for (const type of NOTE_PROPERTIES) {
      for (const l of labels(type)) notes.push({ type, value: l.value, ...(l.lang ? { lang: l.lang } : {}), sourceType: `skos:${type}` });
    }
    const mappings: Mapping[] = [];
    for (const type of MAPPING_PROPERTIES) for (const u of uris(type)) mappings.push({ type, uri: u });
    const self = ref(instance, uri, pref);
    const date = (prop: string) => rows.find((r) => r.p?.value === `${DCT}${prop}`)?.o?.value;
    const created = date("created");
    const modified = date("modified");
    return {
      ...self,
      altLabels: own("altLabel"),
      hiddenLabels: own("hiddenLabel"),
      notes,
      broader: refsOf("broader"),
      narrower: refsOf("narrower"),
      related: refsOf("related"),
      mappings,
      path: [...chain.map((u) => ref(instance, u, names.get(u))), self],
      ...(created ? { created } : {}),
      ...(modified ? { modified } : {}),
      ext: {}
    } satisfies Concept;
  },

  broader: (ctx, instance, id) => relatedOf(ctx, instance, id, "broader"),
  narrower: (ctx, instance, id) => relatedOf(ctx, instance, id, "narrower"),
  related: (ctx, instance, id) => relatedOf(ctx, instance, id, "related"),

  async topConcepts(ctx, instance) {
    const scheme = schemeIri(instance);
    const lang = langOf(instance);
    const rows = await select(ctx, endpointOf(instance), `${PREFIXES}SELECT DISTINCT ?c ?l WHERE {
  { ?c skos:topConceptOf ${scheme} } UNION { ${scheme} skos:hasTopConcept ?c }
  FILTER(isIRI(?c))
  OPTIONAL { ?c skos:prefLabel ?l . ${langFilter("?l", lang)} }
}
LIMIT ${MAX_TOP_ROWS}`, TTL.vocabulary);
    const labels = new Map<string, Label[]>();
    for (const r of rows) {
      if (!r.c) continue;
      const l = labelFrom(r.l);
      labels.set(r.c.value, [...(labels.get(r.c.value) ?? []), ...(l ? [l] : [])]);
    }
    return [...labels].map(([u, ls]) => ref(instance, u, pick(ls, lang)));
  },

  async randomConcept(ctx, instance) {
    const total = await conceptCount(ctx, instance);
    if (!total) return null;
    const offset = Math.floor(Math.random() * total);
    const rows = await select(ctx, endpointOf(instance), `${PREFIXES}SELECT DISTINCT ?c WHERE { ?c skos:inScheme ${schemeIri(instance)} } OFFSET ${offset} LIMIT 1`, null);
    const uri = rows[0]?.c?.type === "uri" ? rows[0].c.value : undefined;
    return uri ? sparqlAdapter.getConcept(ctx, instance, idOf(instance, uri)) : null;
  }
};
