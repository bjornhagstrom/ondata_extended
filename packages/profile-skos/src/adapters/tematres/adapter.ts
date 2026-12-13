/**
 * The TemaTres adapter: TemaTres web services → the SKOS model.
 *
 * One concept = seven parallel, cached calls (fetchTermFull is an empty stub upstream):
 * fetchTerm, fetchDirectTerms (BT, RT, UF in one answer), fetchDown, fetchNotes, fetchUp,
 * fetchTargetTerms, fetchURI. Concept URIs follow the instance's own SKOS export, whose
 * pattern is configurable in TemaTres (`_URI_BASE_ID` + `_URI_SEPARATOR_ID` + id, upstream
 * fun.xml.php:312-323): a known instance declares it, otherwise it is read once from
 * `xml.php?skosMeta=1`, and the upstream default is the last resort.
 * TemaTres particulars (code, meta-term flag, relation sub-types, note types, target
 * vocabularies) pass through under `ext.tematres`.
 */

import type { EngineContext } from "@ondata-extended/profile-contract";
import { RandomConceptNotOfferedError, type Concept, type ConceptRef, type Label, type Mapping, type Note, type SchemeInfo, type SearchHit, type VocabularyAdapter, type VocabularyInstance } from "../../model.js";
import { htmlToText } from "../../text.js";
import { TTL, TemaTresProtocolError, asBool, asId, asText, callTask, inOrder } from "./client.js";
import { SERVICE_NOTE_TYPE, applyChanges, batchStatus, proposeChanges, refusalText, warningText } from "./write.js";
import type { AdapterTexts } from "../../model.js";

const NOTE_TYPES: Record<string, Note["type"]> = {
  DF: "definition",
  NA: "scopeNote",
  NH: "historyNote",
  NB: "note",
  NC: "note"
};
/** TemaTres's names for the default codes that share a SKOS property, so a change can tell them apart. */
const NOTE_TYPE_LABELS: Record<string, string> = { NB: "bibliographic note", NC: "cataloguer's note" };
/** Never shown: TemaTres private notes (NP), even if an instance exposes them. */
const PRIVATE_NOTE_TYPES = new Set(["NP"]);

const MAPPING_TYPES = new Set(["exactMatch", "closeMatch", "broadMatch", "narrowMatch", "relatedMatch"]);

function isNumericId(id: string): boolean {
  return /^\d+$/.test(id);
}

const withSlash = (u: string) => (u.endsWith("/") ? u : `${u}/`);

/**
 * Instances whose server refused the SKOS export, with the time until which it is not asked again: an hour after a 4xx
 * (e.g. a browser check), five minutes after a 200 that is not RDF/XML (an HTML page, an empty or plain-text body),
 * which is also not cached, so a passing page does not hold the default pattern for an hour. The core caches only successful answers, so without this every tool call would repeat a refused
 * request. Only a refusal by the server counts: a timeout, a 5xx or 429, or a request our own guards stopped (an
 * allow-list, the rate limit) is not remembered, so it neither sticks a working server to the default pattern nor
 * carries over between services with different allow-lists. In memory, per process or Worker isolate, at most
 * MAX_REFUSALS entries.
 */
const exportRefusedUntil = new Map<string, number>();
const MAX_REFUSALS = 200;

function rememberRefusal(base: string, seconds: number = TTL.scheme): void {
  const now = Date.now();
  for (const [key, until] of exportRefusedUntil) if (until <= now) exportRefusedUntil.delete(key);
  exportRefusedUntil.delete(base);
  while (exportRefusedUntil.size >= MAX_REFUSALS) exportRefusedUntil.delete(exportRefusedUntil.keys().next().value!);
  exportRefusedUntil.set(base, now + seconds * 1000);
}

/** Forget remembered refusals; for tests. */
export function __resetConceptUriBaseMemoForTests(): void {
  exportRefusedUntil.clear();
}

/** How many refusals are remembered; for tests. */
export function __conceptUriBaseMemoSizeForTests(): number {
  return exportRefusedUntil.size;
}

/** Whether an answer looks like the SKOS export's RDF/XML: XML, and not HTML by its content type or its first tag. */
const looksLikeRdf = (a: { headers?: Record<string, string>; text: string }): boolean =>
  !(a.headers?.["content-type"] ?? "").toLowerCase().includes("html") && /^\s*</.test(a.text) && !/^\s*(<!doctype html|<html)/i.test(a.text);

/**
 * The text before the number in the first top concept's URI that ends in one, as
 * `/hasTopConcept\s+rdf:resource="([^"]*?)(\d+)"/` gave it, without that expression's quadratic time on a long run of
 * digits with no closing quote (the answer is untrusted).
 */
export function topConceptBase(text: string): string | undefined {
  const open = /hasTopConcept\s+rdf:resource="/g;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const close = text.indexOf('"', open.lastIndex);
    if (close < 0) return undefined; // no later quote: no later occurrence can close either
    let digits = close;
    while (digits > open.lastIndex && text.charCodeAt(digits - 1) >= 48 && text.charCodeAt(digits - 1) <= 57) digits--;
    if (digits < close) return text.slice(open.lastIndex, digits).replace(/&amp;/g, "&");
  }
  return undefined;
}

/** The text before the id in this instance's concept URIs. */
export async function conceptUriBase(ctx: EngineContext, instance: VocabularyInstance): Promise<string> {
  if (instance.conceptUriBase) return instance.conceptUriBase;
  const base = withSlash(instance.baseUrl);
  const fallback = `${base}xml.php?schema=skos&term_id=`;
  if ((exportRefusedUntil.get(base) ?? 0) > Date.now()) return fallback;
  try {
    const res = await ctx.http.request(`${base}xml.php?skosMeta=1`, { method: "GET" }, { cache: { ttlSeconds: TTL.scheme, accept: looksLikeRdf }, userAgent: "honest" });
    if (res.status >= 400 && res.status < 500 && res.status !== 429) {
      rememberRefusal(base);
    } else if (res.status === 200 && !looksLikeRdf({ headers: res.headers, text: res.text ?? "" })) {
      rememberRefusal(base, TTL.term);
    } else {
      const found = res.status === 200 && res.text ? topConceptBase(res.text) : undefined;
      if (found !== undefined) return found;
    }
  } catch { /* no answer, or stopped by our own guards: not remembered */ }
  return fallback;
}

function ref(row: Record<string, unknown>, base: string, idKey = "term_id"): ConceptRef {
  const id = asId(row[idKey]);
  const lang = asText(row.lang);
  return { id, uri: `${base}${id}`, prefLabel: String(row.string ?? ""), ...(lang ? { lang } : {}) };
}

/**
 * Target-vocabulary tag → SKOS mapping property, as TemaTres' own export does (fun.xml.php:466 and 1584). The tag is
 * the short name an administrator gives the target vocabulary ("tag for the reference", e.g. an acronym), so it is
 * usually none of these words and the mapping is exact: TemaTres's default, kept so the live answer and a snapshot made
 * from the export agree.
 */
function targetMappingType(tag: unknown): Mapping["type"] {
  const t = String(tag ?? "").toLowerCase();
  if (t === "partial") return "unknown"; // TemaTres would write skos:partialMatch, which SKOS does not define
  const known: Record<string, Mapping["type"]> = { exact: "exactMatch", close: "closeMatch", related: "relatedMatch", broad: "broadMatch", narrow: "narrowMatch" };
  return known[t] ?? "exactMatch";
}

/**
 * `metaFlag: false` for fetchDirectTerms rows: there `isMetaTerm` is the *queried* term's
 * flag, not the related term's (upstream fun.api.php:149 reads `tema.isMetaTerm`; the related
 * term's `BT_isMetaTerm` is selected in fun.sql.php:735 but not returned). See
 * docs/tematres-api-derisking.md.
 */
function relationExt(row: Record<string, unknown>, metaFlag: boolean): Record<string, unknown> | undefined {
  const ext: Record<string, unknown> = {};
  if (asText(row.relation_code)) ext.relationCode = row.relation_code;
  if (asText(row.relation_label)) ext.relationLabel = row.relation_label;
  if (metaFlag && asBool(row.isMetaTerm)) ext.isMetaTerm = true;
  return Object.keys(ext).length ? ext : undefined;
}

function refWithExt(row: Record<string, unknown>, base: string, metaFlag = true): ConceptRef {
  const ext = relationExt(row, metaFlag);
  return ext ? { ...ref(row, base), ext: { tematres: ext } } : ref(row, base);
}

function mappingType(raw: unknown): Mapping["type"] {
  const t = String(raw ?? "").replace(/^skos:/i, "");
  const match = [...MAPPING_TYPES].find((m) => m.toLowerCase() === t.toLowerCase());
  return (match as Mapping["type"]) ?? "unknown";
}

function hits(rows: Record<string, unknown>[], base: string): SearchHit[] {
  return inOrder(rows).map((row) => {
    const matched = asText(row.no_term_string);
    const ext: Record<string, unknown> = {};
    if (asBool(row.isMetaTerm)) ext.isMetaTerm = true;
    if (asText(row.index)) ext.index = row.index;
    return {
      ...ref(row, base),
      ...(matched ? { matchedLabel: matched } : {}),
      ...(Object.keys(ext).length ? { ext: { tematres: ext } } : {})
    };
  });
}

/**
 * A TemaTres build from between 3.6.1 and upstream 474c499 (2026-11-16, part of the 4.0 work) answers fetchDirectTerms
 * with the term's narrower terms labelled "BT" as well as its own broader terms; 3.6.1 and builds from 474c499 on
 * return only its own. Such a build and 4.0 both report "TemaTres 4.0", so the version cannot tell them apart: a "BT"
 * row that fetchDown also lists is a narrower term, not a broader one.
 */
function isNarrowerAsBroader(row: Record<string, unknown>, narrowerIds: ReadonlySet<string>): boolean {
  return row.relation_type === "BT" && narrowerIds.has(asId(row.term_id));
}

/** TemaTres's own sentences for the tools (AdapterTexts). */
const TEXTS: AdapterTexts = {
  suggest: "TemaTres returns at most 50 suggestions, so the count is not a total.",
  topConcepts: "In TemaTres these are often grouping terms rather than concepts for indexing.",
  conceptLines(concept) {
    const ext = concept.ext.tematres as Record<string, unknown> | undefined;
    return ext?.isMetaTerm ? ["- **Grouping term**: yes (a TemaTres meta-term: it groups concepts and is not meant for indexing)"] : [];
  },
  describeError(error) {
    if (!(error instanceof TemaTresProtocolError)) return null;
    // TemaTres answers a search text shorter than its minimum (CFG_MIN_SEARCH_SIZE) with the same XML page.
    if (error.task === "search" || error.task === "suggestDetails") {
      return "→ The service refused the search text: use a longer one (TemaTres has a minimum search length, often 2-3 characters). If that does not help, check the vocabulary address.";
    }
    return "→ The address may not be a TemaTres vocabulary service, or the service is misconfigured. Check the base URL.";
  },
  refusal: refusalText,
  warning: warningText
};

export const temaTresAdapter: VocabularyAdapter = {
  id: "tematres",
  texts: TEXTS,
  maxSuggestions: 50,

  async schemeInfo(ctx, instance): Promise<SchemeInfo> {
    const a = await callTask(ctx, instance.baseUrl, "fetchVocabularyData", undefined, TTL.scheme);
    const r = a.record ?? {};
    const base = asText(r.uri) ?? instance.baseUrl;
    // adminEmail is left out on purpose: a contact address is not ours to repeat.
    const ext: Record<string, unknown> = {};
    for (const key of ["vocabulary_id", "status", "status_date", "keywords", "contributor"]) {
      if (asText(r[key])) ext[key] = r[key];
    }
    return {
      uri: base,
      title: String(r.title ?? ""),
      languages: asText(r.lang) ? [String(r.lang)] : [],
      // cant_terms counts every accepted term, alternative (non-preferred) terms included: not the number of concepts.
      ...(asText(String(r.cant_terms ?? "")) && Number.isFinite(Number(r.cant_terms)) ? { termCount: Number(r.cant_terms) } : {}),
      ...(asText(r.createDate) ? { created: String(r.createDate) } : {}),
      ...(asText(r.lastMod) ? { modified: String(r.lastMod) } : {}),
      ...(asText(r.author) ? { creator: String(r.author) } : {}),
      ...(asText(r.publisher) ? { publisher: String(r.publisher) } : {}),
      ...(asText(r.rights) ? { rights: String(r.rights) } : {}),
      ...(asText(r.scope) ? { description: String(r.scope) } : {}),
      ...(a.resume.version ? { software: a.resume.version } : {}),
      ext: { tematres: ext }
    };
  },

  async search(ctx, instance, query) {
    const [base, a] = await Promise.all([conceptUriBase(ctx, instance), callTask(ctx, instance.baseUrl, "search", query)]);
    return hits(a.rows, base);
  },

  async suggest(ctx, instance, prefix) {
    const [base, a] = await Promise.all([conceptUriBase(ctx, instance), callTask(ctx, instance.baseUrl, "suggestDetails", prefix)]);
    return hits(a.rows, base);
  },

  async getConcept(ctx, instance, id) {
    if (!isNumericId(id)) return null;
    const call = (task: Parameters<typeof callTask>[2]) => callTask(ctx, instance.baseUrl, task, id);
    // All in parallel; settled first, so an unknown id is "not found" even if the other
    // calls fail, and only then does a failure of a part count.
    const settled = await Promise.allSettled([
      conceptUriBase(ctx, instance),
      call("fetchTerm"), call("fetchDirectTerms"), call("fetchDown"), call("fetchNotes"),
      call("fetchUp"), call("fetchTargetTerms"), call("fetchURI")
    ]);
    const termResult = settled[1];
    if (termResult.status === "rejected") throw termResult.reason;
    const row = termResult.value.rows[0];
    if (!row) return null;
    const failed = settled.find((r) => r.status === "rejected");
    if (failed) throw (failed as PromiseRejectedResult).reason;
    type Answer = Awaited<ReturnType<typeof callTask>>;
    const values = settled.map((r) => (r as PromiseFulfilledResult<unknown>).value);
    const base = values[0] as string;
    const [direct, down, notes, up, target, uris] = values.slice(2) as Answer[];

    const self = ref(row, base);
    const altLabels: Label[] = [];
    const hiddenLabels: Label[] = [];
    const broader: ConceptRef[] = [];
    const related: ConceptRef[] = [];
    const otherRelations: Record<string, unknown>[] = [];
    const narrowerIds = new Set(down.rows.map((r) => asId(r.term_id)));
    for (const r of direct.rows) {
      const type = String(r.relation_type ?? "");
      if (isNarrowerAsBroader(r, narrowerIds)) continue;
      if (type === "UF") {
        const lang = asText(r.lang);
        // Sub-relation code H marks a hidden term (SKOS hiddenLabel): TemaTres's default $CFG["HIDDEN_EQ"], compared
        // exactly as its SKOS export does. TemaTres 4.0 (from its commit 62d85b9) returns the code empty; such rows
        // stay altLabels, as before.
        const hidden = r.relation_code === "H";
        (hidden ? hiddenLabels : altLabels).push({ value: String(r.string ?? ""), ...(lang ? { lang } : {}) });
      } else if (type === "BT") broader.push(refWithExt(r, base, false));
      else if (type === "RT") related.push(refWithExt(r, base, false));
      // Other relation types (TemaTres' SQL also returns e.g. EQ) are kept, not dropped.
      else otherRelations.push({ id: asId(r.term_id), label: String(r.string ?? ""), relationTypeId: asId(r.relation_type_id), ...(asText(r.relation_label) ? { relationLabel: r.relation_label } : {}) });
    }

    const conceptNotes: Note[] = [];
    for (const n of notes.rows) {
      const sourceType = String(n.note_type ?? "");
      if (PRIVATE_NOTE_TYPES.has(sourceType)) continue;
      const lang = asText(n.note_lang);
      conceptNotes.push({
        // Own keys only, in the declaration and in the built-in codes: a code such as "constructor" is no note type.
        type: (Object.hasOwn(instance.noteTypes ?? {}, sourceType) ? instance.noteTypes![sourceType]
          : Object.hasOwn(NOTE_TYPES, sourceType) ? NOTE_TYPES[sourceType] : undefined) ?? "note",
        value: htmlToText(String(n.note_text ?? "")),
        ...(lang ? { lang } : {}),
        sourceType
      });
    }

    const mappings: Mapping[] = [
      ...target.rows.map((t): Mapping => ({
        // Terms linked in another vocabulary; the property comes from the target vocabulary's tag.
        type: targetMappingType(t.target_vocabulary_tag),
        ...(asText(t.uri) ? { uri: String(t.uri) } : asText(t.url) ? { uri: String(t.url) } : {}),
        ...(asText(t.string) ? { label: String(t.string) } : {}),
        ...(asText(t.target_vocabulary_title) ? { scheme: String(t.target_vocabulary_title) } : {})
      })),
      ...uris.rows.map((u): Mapping => ({ type: mappingType(u.link_type), ...(asText(u.link) ? { uri: String(u.link) } : {}) }))
    ];

    const path = inOrder(up.rows).map((r) => ref(r, base));
    const ext: Record<string, unknown> = {};
    if (asText(row.code)) ext.code = row.code;
    if (asBool(row.isMetaTerm)) ext.isMetaTerm = true;
    if (target.rows.length) ext.targetVocabularies = [...new Set(target.rows.map((t) => t.target_vocabulary_title).filter(Boolean))];
    const unknownUriTypes = uris.rows.map((u) => u.link_type).filter((t) => mappingType(t) === "unknown");
    if (unknownUriTypes.length) ext.uriLinkTypes = unknownUriTypes;
    if (otherRelations.length) ext.otherRelations = otherRelations;
    const partial = target.rows.filter((t) => String(t.target_vocabulary_tag ?? "").toLowerCase() === "partial");
    if (partial.length) ext.partialMatches = partial.map((t) => t.uri ?? t.url);

    return {
      ...self,
      altLabels,
      hiddenLabels,
      notes: conceptNotes,
      broader,
      narrower: inOrder(down.rows).map((r) => refWithExt(r, base)),
      related,
      mappings,
      path: path.length ? path : [self],
      ...(asText(row.date_create) ? { created: String(row.date_create) } : {}),
      ...(asText(row.date_mod) ? { modified: String(row.date_mod) } : {}),
      ext: { tematres: ext }
    } satisfies Concept;
  },

  async broader(ctx, instance, id) {
    if (!isNumericId(id)) return null;
    // fetchDown only checks the BT rows (isNarrowerAsBroader): its failure counts only when there is a BT row to check.
    const [[base, term, direct], down] = await Promise.all([
      Promise.all([conceptUriBase(ctx, instance), callTask(ctx, instance.baseUrl, "fetchTerm", id), callTask(ctx, instance.baseUrl, "fetchDirectTerms", id)]),
      callTask(ctx, instance.baseUrl, "fetchDown", id).then((answer) => ({ answer }), (error: unknown) => ({ error }))
    ]);
    if (!term.rows[0]) return null;
    const rows = direct.rows.filter((r) => r.relation_type === "BT");
    if (!rows.length) return [];
    if ("error" in down) throw down.error;
    const narrowerIds = new Set(down.answer.rows.map((r) => asId(r.term_id)));
    return rows.filter((r) => !isNarrowerAsBroader(r, narrowerIds)).map((r) => refWithExt(r, base, false));
  },

  async narrower(ctx, instance, id) {
    if (!isNumericId(id)) return null;
    const [base, term, down] = await Promise.all([
      conceptUriBase(ctx, instance), callTask(ctx, instance.baseUrl, "fetchTerm", id), callTask(ctx, instance.baseUrl, "fetchDown", id)
    ]);
    if (!term.rows[0]) return null;
    return inOrder(down.rows).map((r) => refWithExt(r, base));
  },

  async related(ctx, instance, id) {
    if (!isNumericId(id)) return null;
    const [base, term, direct] = await Promise.all([
      conceptUriBase(ctx, instance), callTask(ctx, instance.baseUrl, "fetchTerm", id), callTask(ctx, instance.baseUrl, "fetchDirectTerms", id)
    ]);
    if (!term.rows[0]) return null;
    return direct.rows.filter((r) => r.relation_type === "RT").map((r) => refWithExt(r, base, false));
  },

  /**
   * services.php `randomTerm` (TemaTres SQLrandomTerms: one accepted, preferred term, ORDER BY rand()), never cached,
   * then the concept as getConcept gives it. A TemaTres without the task answers with its XML page for an unknown task.
   */
  async randomConcept(ctx, instance) {
    let picked;
    try {
      picked = await callTask(ctx, instance.baseUrl, "randomTerm", undefined, 0);
    } catch (error) {
      if (error instanceof TemaTresProtocolError && error.unknownTask) throw new RandomConceptNotOfferedError(instance.id);
      throw error;
    }
    const id = asId(picked.rows[0]?.term_id);
    return isNumericId(id) ? temaTresAdapter.getConcept(ctx, instance, id) : null;
  },

  async topConcepts(ctx, instance) {
    const [base, a] = await Promise.all([conceptUriBase(ctx, instance), callTask(ctx, instance.baseUrl, "fetchTopTerms")]);
    return inOrder(a.rows).map((r) => refWithExt(r, base));
  },

  // Through the instance's write endpoint, when the deployment gives one (write.ts).
  proposeChanges,
  applyChanges,
  batchStatus,

  noteTypeCodes(instance) {
    const known = { ...NOTE_TYPES, ...(instance.noteTypes ?? {}) };
    const codes = Object.entries(known).filter(([code]) => !PRIVATE_NOTE_TYPES.has(code)).map(([code, type]) => ({
      code, type,
      // The default name only where the instance has not given the code a meaning of its own.
      ...(Object.hasOwn(NOTE_TYPE_LABELS, code) && !Object.hasOwn(instance.noteTypes ?? {}, code) ? { label: NOTE_TYPE_LABELS[code] } : {})
    }));
    return {
      writable: codes.filter((c) => c.code !== SERVICE_NOTE_TYPE),
      serviceOnly: [{ code: SERVICE_NOTE_TYPE, type: known[SERVICE_NOTE_TYPE] ?? "changeNote" }]
    };
  }
};
