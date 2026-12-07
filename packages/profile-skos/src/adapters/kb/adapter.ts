/**
 * The KB adapter: one vocabulary of KB's linked-data service id.kb.se (Libris XL), e.g. Svenska ämnesord, read as SKOS.
 *
 * Configuration (the deployment's list): `baseUrl` is the vocabulary's own URI (e.g. `https://id.kb.se/term/sao`),
 * `ext.adapter` is "kb". Concept URIs are the base URL, a slash and the term (`https://id.kb.se/term/sao/Big%20data`);
 * `ext.conceptUriBase` overrides that. A concept's id is the term, decoded ("Big data"). `ext.defaultLang` picks a
 * label where the service gives labels by language; most of its labels have none.
 *
 * Read only: no changes. Top concepts are not listed (see `topConcepts`).
 */

import type { EngineContext } from "@ondata-extended/profile-contract";
import type { AdapterTexts, Concept, ConceptRef, HitList, Label, Mapping, Note, SchemeInfo, SearchHit, VocabularyAdapter, VocabularyInstance } from "../../model.js";
import { KbProtocolError, TTL, byLang, find, findNode, getDescription, ids, many, nodesOf, recordOf, sameUri, strings, type JsonNode } from "./client.js";

/** Search hits asked for at most (a hit is a full description, about 5 kB). */
const MAX_HITS = 100;
/** Suggestions asked for at most. */
const MAX_SUGGESTIONS = 50;
/** Ancestors read at most for a concept's path (one request each; Svenska ämnesord is shallow). */
const MAX_PATH = 10;

const NOTE_PROPERTIES: readonly Note["type"][] = ["definition", "scopeNote", "historyNote", "editorialNote", "changeNote", "example", "note"];
const MAPPING_PROPERTIES = ["exactMatch", "closeMatch", "broadMatch", "narrowMatch", "relatedMatch"] as const;

/** The scheme's URI: the base URL without a trailing slash. */
const schemeUri = (instance: VocabularyInstance) => instance.baseUrl.replace(/\/+$/, "");
const uriBase = (instance: VocabularyInstance) => instance.conceptUriBase ?? `${schemeUri(instance)}/`;

const isUri = (v: string) => /^https?:\/\//i.test(v);

/** A term as KB writes it in a URI: percent-encoded, parentheses too. */
const encodeTerm = (term: string) => encodeURIComponent(term).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The concept URI for an id; an id that is itself a URI (a concept outside the base, see idOf) as it is. */
const conceptUri = (instance: VocabularyInstance, id: string) => (isUri(id) ? id : `${uriBase(instance)}${encodeTerm(id)}`);

/**
 * The term after the concept URI base, when the URI starts with it as written (http and https alike); only the term is
 * then decoded. Compared before decoding, so an encoded slash or URL in the term (`sao%2F..`, `sao/https%3A%2F%2F…`)
 * can never make a URI elsewhere look like one of this vocabulary's.
 */
function afterBase(instance: VocabularyInstance, uri: string): string | undefined {
  const base = uriBase(instance).replace(/^https?:/i, "");
  const u = uri.replace(/^https?:/i, "");
  return u.startsWith(base) && u.length > base.length ? decoded(u.slice(base.length)) : undefined;
}

/** A concept's id: its term; a concept outside the base keeps its whole URI, so no id names another concept. */
const idOf = (instance: VocabularyInstance, uri: string): string => afterBase(instance, uri) ?? uri;

/** A node's label: `prefLabel`, else by language (the instance's, Swedish, the first), else its title or code. */
function labelOf(node: JsonNode | undefined, lang: string | undefined): { value: string; lang?: string } | undefined {
  if (!node) return undefined;
  const plain = strings(node.prefLabel)[0];
  if (plain) return { value: plain };
  for (const key of ["prefLabelByLang", "titleByLang"]) {
    const all = byLang(node[key]);
    const pick = (lang ? all.find((l) => l.lang === lang) : undefined) ?? all.find((l) => l.lang === "sv") ?? all[0];
    if (pick) return pick;
  }
  const title = strings(node.title)[0] ?? strings(node.code)[0];
  return title ? { value: title } : undefined;
}

function ref(instance: VocabularyInstance, uri: string, node: JsonNode | undefined, lang: string | undefined): ConceptRef {
  const l = labelOf(node, lang);
  return { id: idOf(instance, uri), uri, prefLabel: l?.value ?? idOf(instance, uri), ...(l?.lang ? { lang: l.lang } : {}) };
}

/** All labels of a node: preferred, then non-preferred (`hasVariant`), each with its language where given. */
function variantLabels(node: JsonNode): Label[] {
  const out: Label[] = [];
  for (const v of many(node.hasVariant)) {
    if (!v || typeof v !== "object") continue;
    const variant = v as JsonNode;
    for (const s of strings(variant.prefLabel)) out.push({ value: s });
    for (const l of byLang(variant.prefLabelByLang)) out.push(l);
  }
  return out;
}

/**
 * Hits from a page of `find`, keeping only concepts with a label that `matches` (the service's free text also finds
 * notes and other fields). A hit matched only on a non-preferred label shows it. `capped` when the service had more
 * than it returned.
 */
function hitsFrom(instance: VocabularyInstance, page: { totalItems: number; items: JsonNode[] }, lang: string | undefined, matches: (label: string) => boolean): HitList {
  const hits: HitList = [];
  for (const item of page.items) {
    const uri = item["@id"];
    if (typeof uri !== "string") continue;
    const pref = labelOf(item, lang);
    const onPref = pref !== undefined && matches(pref.value);
    const other = onPref ? undefined : variantLabels(item).find((l) => matches(l.value))?.value;
    if (!onPref && other === undefined) continue;
    const hit: SearchHit = { ...ref(instance, uri, item, lang), ...(other !== undefined ? { matchedLabel: other } : {}) };
    const type = strings(item["@type"])[0];
    if (type) hit.ext = { kb: { type } };
    hits.push(hit);
  }
  hits.capped = page.totalItems > page.items.length;
  return hits;
}

/** The words the user typed, without the service's wildcard characters. */
const wordsOf = (text: string) => text.split(/\s+/).map((w) => w.replace(/[*?]/g, "")).filter(Boolean);
/** The free-text query for those words: each as a prefix. */
const prefixQuery = (words: string[]) => words.map((w) => `${w}*`).join(" ");

/**
 * One concept's description and its nodes; null when the service has no such concept. Only a concept of this
 * vocabulary is read: a URI outside its base (an id that is a whole URI, a broader concept or random pick elsewhere,
 * a term that resolves out of the base) is "not found", never a request.
 */
async function describe(ctx: EngineContext, instance: VocabularyInstance, id: string) {
  let uri: string;
  try {
    uri = new URL(conceptUri(instance, id)).href;
  } catch {
    return null;
  }
  if (afterBase(instance, uri) === undefined) return null;
  const answer = await getDescription(ctx, uri, "concept", true);
  if (!answer) return null;
  const nodes = nodesOf(answer);
  const node = findNode(nodes, uri);
  if (!node) return null;
  return { uri: typeof node["@id"] === "string" ? node["@id"] : uri, node, nodes };
}

const refsOf = (instance: VocabularyInstance, list: unknown, nodes: Map<string, JsonNode>, lang: string | undefined) =>
  ids(list).map((u) => ref(instance, u, findNode(nodes, u), lang));

const narrowerOf = (node: JsonNode) => [...ids(node.narrower), ...ids((node["@reverse"] as JsonNode | undefined)?.broader)];

/** A mapping from a link that is a node (`@id`) or an inline description (a heading in another scheme, a class code). */
function mappingsOf(node: JsonNode, nodes: Map<string, JsonNode>, lang: string | undefined): Mapping[] {
  const out: Mapping[] = [];
  for (const type of MAPPING_PROPERTIES) {
    for (const x of many(node[type])) {
      if (!x || typeof x !== "object") continue;
      const m = x as JsonNode;
      const id = typeof m["@id"] === "string" ? m["@id"] : undefined;
      const target = id ? findNode(nodes, id) ?? m : m;
      const label = labelOf(target, lang)?.value;
      // The scheme is often a reference only; its card in the same answer has its code (e.g. "lcsh").
      const schemeRef = (target.inScheme ?? undefined) as JsonNode | undefined;
      const schemeId = typeof schemeRef?.["@id"] === "string" ? schemeRef["@id"] : undefined;
      const inScheme = (schemeId ? findNode(nodes, schemeId) : undefined) ?? schemeRef;
      const scheme = (inScheme && (strings(inScheme.code)[0] ?? (typeof inScheme["@id"] === "string" ? inScheme["@id"] : undefined)))
        ?? (typeof target["@type"] === "string" && target["@type"] !== "Topic" ? target["@type"] : undefined);
      if (!id && !label) continue;
      out.push({ type, ...(id ? { uri: id } : {}), ...(label ? { label } : {}), ...(scheme ? { scheme } : {}) });
    }
  }
  return out;
}

function notesOf(node: JsonNode): Note[] {
  const notes: Note[] = [];
  for (const type of NOTE_PROPERTIES) {
    for (const value of strings(node[type])) notes.push({ type, value, sourceType: type });
    for (const l of byLang(node[`${type}ByLang`])) notes.push({ type, value: l.value, lang: l.lang, sourceType: type });
  }
  return notes;
}

/** Our sentence for a kind of heading KB tells apart from a plain topic; nothing for a plain one or an unknown kind. */
const KIND_LINES: ReadonlyMap<string, string> = new Map([
  ["ComplexSubject", "A compound heading: a main term with subdivisions."],
  ["Geographic", "A geographic name."],
  ["Temporal", "A time period."],
  ["GenreForm", "A genre or form term."]
]);

const TEXTS: AdapterTexts = {
  search: "On id.kb.se a word is found from its start only (\"data\" finds \"Databaser\", not \"Metadata\"): if nothing is found, try another form of the word before saying the vocabulary has no such concept.",
  topConcepts: "For a vocabulary on id.kb.se this lists nothing: most of its concepts have no broader concept, so there is no top level to browse; search instead.",
  conceptLines(concept) {
    const kb = concept.ext.kb as { type?: unknown } | undefined;
    const line = typeof kb?.type === "string" ? KIND_LINES.get(kb.type) : undefined;
    return line ? [line] : [];
  },
  describeError(error) {
    if (!(error instanceof KbProtocolError)) return null;
    return "→ The address may not be a vocabulary on id.kb.se (e.g. https://id.kb.se/term/sao), or the service is misconfigured. Check the base URL.";
  }
};

export const kbAdapter: VocabularyAdapter = {
  id: "kb",
  texts: TEXTS,

  idFromUri: (instance, uri) => afterBase(instance, uri),

  // A vocabulary's own URI on id.kb.se: https://id.kb.se/term/<vocabulary>, nothing after it.
  recognizes: (url) => url.protocol === "https:" && url.hostname === "id.kb.se" && /^\/term\/[^/]+\/?$/.test(url.pathname) && !/[?#]/.test(url.href),

  async schemeInfo(ctx, instance): Promise<SchemeInfo> {
    const uri = schemeUri(instance);
    const [answer, count] = await Promise.all([
      getDescription(ctx, uri, "vocabulary", false, TTL.vocabulary),
      find(ctx, uri, { q: "*", limit: 0 }, TTL.vocabulary).then((p) => p.totalItems).catch(() => undefined)
    ]);
    const nodes = nodesOf(answer!);
    const node = findNode(nodes, uri);
    if (!node) throw new KbProtocolError("The vocabulary service has no vocabulary at this address.");
    // The scheme's record dates are when KB loaded the scheme's own description, not when its concepts changed; left out.
    const titles = byLang(node.titleByLang);
    const descriptions = byLang(node.descriptionByLang);
    const pick = <T extends { lang: string }>(all: T[]) => all.find((l) => l.lang === instance.defaultLang) ?? all.find((l) => l.lang === "sv") ?? all[0];
    const description = pick(descriptions)?.value.trim().replace(/\s+/g, " ");
    return {
      uri,
      title: labelOf(node, instance.defaultLang)?.value ?? instance.id,
      languages: [...new Set(titles.map((t) => t.lang))],
      ...(count !== undefined ? { conceptCount: count } : {}),
      ...(description ? { description } : {}),
      software: "id.kb.se (Libris XL)",
      ext: { kb: { ...(strings(node.code)[0] ? { code: strings(node.code)[0] } : {}), ...(ids(node.page)[0] ? { page: ids(node.page)[0] } : {}) } }
    };
  },

  // The labels are matched against the words as sent, so a wildcard or a double space the user typed does not empty the list.
  async search(ctx, instance, query) {
    const words = wordsOf(query);
    if (!words.length) return Object.assign([], { capped: false });
    const wanted = words.join(" ").toLowerCase();
    const page = await find(ctx, schemeUri(instance), { q: prefixQuery(words), limit: MAX_HITS });
    return hitsFrom(instance, page, instance.defaultLang, (l) => l.toLowerCase().includes(wanted));
  },

  async suggest(ctx, instance, prefix) {
    const words = wordsOf(prefix);
    if (!words.length) return Object.assign([], { capped: false });
    const wanted = words.join(" ").toLowerCase();
    const page = await find(ctx, schemeUri(instance), { q: prefixQuery(words), limit: MAX_SUGGESTIONS });
    return hitsFrom(instance, page, instance.defaultLang, (l) => l.toLowerCase().startsWith(wanted));
  },

  async getConcept(ctx, instance, id) {
    const lang = instance.defaultLang;
    const found = await describe(ctx, instance, id);
    if (!found) return null;
    const { uri, node, nodes } = found;
    const record = recordOf(nodes, uri);
    const self = ref(instance, uri, node, lang);
    const created = strings(record?.created)[0];
    const modified = strings(record?.modified)[0];
    const type = strings(node["@type"])[0];
    const collections = ids(node.inCollection).map((c) => ({ uri: c, ...(labelOf(findNode(nodes, c), lang) ? { label: labelOf(findNode(nodes, c), lang)!.value } : {}) }));
    return {
      ...self,
      altLabels: variantLabels(node),
      hiddenLabels: [],
      notes: notesOf(node),
      broader: refsOf(instance, node.broader, nodes, lang),
      narrower: narrowerOf(node).map((u) => ref(instance, u, findNode(nodes, u), lang)),
      related: refsOf(instance, node.related, nodes, lang),
      mappings: mappingsOf(node, nodes, lang),
      path: [...(await pathTo(ctx, instance, uri, node, nodes, lang)), self],
      ...(created ? { created } : {}),
      ...(modified ? { modified } : {}),
      ext: { kb: { ...(type ? { type } : {}), ...(collections.length ? { collections } : {}), ...(ids(node.sameAs).length ? { sameAs: ids(node.sameAs) } : {}) } }
    } satisfies Concept;
  },

  async broader(ctx, instance, id) {
    const found = await describe(ctx, instance, id);
    return found ? refsOf(instance, found.node.broader, found.nodes, instance.defaultLang) : null;
  },

  async narrower(ctx, instance, id) {
    const found = await describe(ctx, instance, id);
    return found ? narrowerOf(found.node).map((u) => ref(instance, u, findNode(found.nodes, u), instance.defaultLang)) : null;
  },

  async related(ctx, instance, id) {
    const found = await describe(ctx, instance, id);
    return found ? refsOf(instance, found.node.related, found.nodes, instance.defaultLang) : null;
  },

  // Most concepts of these vocabularies have no broader one (about half of Svenska ämnesord's 35,000), so a list of
  // them would be the vocabulary, not its top; none is listed, and the tool's description says why (TEXTS), or the
  // answer itself when the vocabulary is read by its address and not listed.
  async topConcepts() {
    return [];
  },

  async randomConcept(ctx, instance) {
    const scheme = schemeUri(instance);
    const total = (await find(ctx, scheme, { q: "*", limit: 0 }, TTL.vocabulary)).totalItems;
    if (total < 1) return null;
    // The service pages at most this far into a result.
    const offset = Math.floor(Math.random() * Math.min(total, 100_000));
    const page = await find(ctx, scheme, { q: "*", limit: 1, offset }, null);
    const uri = page.items[0]?.["@id"];
    if (typeof uri !== "string") return null;
    return kbAdapter.getConcept(ctx, instance, idOf(instance, uri));
  }
};

/**
 * The path from the top down to (not including) the concept: the first broader concept, then its first broader one,
 * each read in turn, stopping at a repeat or after MAX_PATH (polyhierarchy gives one path, not all). A broader
 * concept that cannot be read ends the path there.
 */
async function pathTo(ctx: EngineContext, instance: VocabularyInstance, uri: string, node: JsonNode, nodes: Map<string, JsonNode>, lang: string | undefined): Promise<ConceptRef[]> {
  const chain: ConceptRef[] = [];
  const seen: string[] = [uri];
  let next = ids(node.broader)[0];
  let known = nodes;
  while (next && chain.length < MAX_PATH && !seen.some((s) => sameUri(s, next!))) {
    seen.push(next);
    const up = await describe(ctx, instance, idOf(instance, next)).catch(() => null);
    chain.push(ref(instance, next, up?.node ?? findNode(known, next), lang));
    if (!up) break;
    known = up.nodes;
    next = ids(up.node.broader)[0];
  }
  return chain.reverse();
}
