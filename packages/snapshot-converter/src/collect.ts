/**
 * From triples to the NDJSON snapshot the SKOS profile reads (packages/profile-skos/src/snapshot.ts): one JSON object
 * per concept, with SKOS property names. Pure: no I/O, no RDF library; a reader feeds it triples one at a time, so it
 * can later sit behind any reader (Turtle, N-Triples, RDF/XML) or become a reader in a Node host.
 *
 * What it keeps, per concept (a named node typed skos:Concept):
 * - labels and notes by language (`prefLabel: {lang: text}`, the rest `{lang: [text]}`; "" for a literal without one);
 * - broader, narrower, related, the five mapping properties, `topConceptOf` and `inScheme` as URI lists;
 * - `created` and `modified` from Dublin Core terms.
 * What it leaves out: blank nodes (SKOS-XL labels, reified statements), collections, and every other property.
 */

export const SKOS = "http://www.w3.org/2004/02/skos/core#";
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
const OWL_DEPRECATED = "http://www.w3.org/2002/07/owl#deprecated";
const DCT = "http://purl.org/dc/terms/";
const DC = "http://purl.org/dc/elements/1.1/";
const RDFS_LABEL = "http://www.w3.org/2000/01/rdf-schema#label";
const CC_LICENSE = "http://creativecommons.org/ns#license";

const LABELS = ["prefLabel", "altLabel", "hiddenLabel"] as const;
const NOTES = ["definition", "scopeNote", "note", "example", "historyNote", "editorialNote", "changeNote"] as const;
const LINKS = ["broader", "narrower", "related"] as const;
const MAPPINGS = ["exactMatch", "closeMatch", "broadMatch", "narrowMatch", "relatedMatch"] as const;
/** The key order of a line, as the TemaTres-based writer orders them. */
const ORDER = [...LABELS, ...NOTES, ...LINKS, ...MAPPINGS, "topConceptOf", "inScheme", "created", "modified"] as const;

/** One RDF term, as any reader gives it. */
export interface Term {
  termType: "NamedNode" | "BlankNode" | "Literal" | "Variable" | "DefaultGraph" | "Quad";
  value: string;
  /** Literals only; "" when the literal has none. */
  language?: string;
}

/** One line of the snapshot file. */
export type SnapshotLine = { uri: string } & Record<string, unknown>;

interface Gathered {
  concept: boolean;
  scheme: boolean;
  deprecated: boolean;
  texts: Map<string, Map<string, Set<string>>>;
  links: Map<string, Set<string>>;
  dates: Map<string, string>;
}

/** What the vocabulary says about itself, for the file beside the snapshot. */
export interface SchemeFacts {
  uri: string;
  title: Record<string, string>;
  license: string[];
  rights: Record<string, string>;
  creator: string[];
  publisher: string[];
  modified?: string;
}

export interface BuildOptions {
  /** Keep only concepts in this scheme; required when the data has more than one scheme. */
  scheme?: string;
  /** Keep labels and notes only in these languages (and those without a language). Empty or absent: all. */
  languages?: readonly string[];
}

export interface BuildResult {
  lines: SnapshotLine[];
  scheme?: SchemeFacts;
  counts: {
    concepts: number;
    deprecated: number;
    /** Concepts the profile could not read: no preferred label at all, or a URI that is not http(s). */
    unreadable: number;
    outsideScheme: number;
    /** Concepts with no preferred label in the chosen languages, kept with all their preferred labels. */
    prefLabelFallback: number;
    /** Links to a concept that is not in the file (deprecated, in another scheme, or not described), dropped. */
    linksDropped: number;
  };
}

export class SkosCollector {
  private readonly subjects = new Map<string, Gathered>();
  private readonly schemeTexts = new Map<string, Map<string, Map<string, string>>>();
  private readonly schemeLists = new Map<string, Map<string, Set<string>>>();
  /** skos:hasTopConcept, by scheme. */
  private readonly hasTop = new Map<string, Set<string>>();

  private get(uri: string): Gathered {
    let g = this.subjects.get(uri);
    if (!g) {
      g = { concept: false, scheme: false, deprecated: false, texts: new Map(), links: new Map(), dates: new Map() };
      this.subjects.set(uri, g);
    }
    return g;
  }

  /** One triple. Only named subjects count. */
  add(subject: Term, predicate: Term, object: Term): void {
    if (subject.termType !== "NamedNode" || predicate.termType !== "NamedNode") return;
    const s = copy(subject.value);
    const p = predicate.value;
    const named = object.termType === "NamedNode";
    const literal = object.termType === "Literal";

    if (p === RDF_TYPE && named) {
      if (object.value === `${SKOS}Concept`) this.get(s).concept = true;
      else if (object.value === `${SKOS}ConceptScheme`) this.get(s).scheme = true;
      return;
    }
    if (p === OWL_DEPRECATED && literal && /^(true|1)$/i.test(object.value.trim())) { this.get(s).deprecated = true; return; }
    if (p.startsWith(SKOS)) {
      const local = p.slice(SKOS.length);
      if (literal && ((LABELS as readonly string[]).includes(local) || (NOTES as readonly string[]).includes(local))) {
        this.text(s, local, object.language ?? "", object.value);
      } else if (named && ((LINKS as readonly string[]).includes(local) || (MAPPINGS as readonly string[]).includes(local) || local === "inScheme" || local === "topConceptOf")) {
        this.link(s, local, object.value);
      } else if (named && local === "hasTopConcept") {
        let set = this.hasTop.get(s);
        if (!set) this.hasTop.set(s, (set = new Set()));
        set.add(copy(object.value));
      }
      return;
    }
    const dc = p.startsWith(DCT) ? p.slice(DCT.length) : p.startsWith(DC) ? p.slice(DC.length) : undefined;
    if (dc !== undefined) {
      if ((dc === "created" || dc === "modified") && literal) {
        const g = this.get(s);
        if (!g.dates.has(dc)) g.dates.set(dc, copy(object.value));
      }
      if ((dc === "title" || dc === "rights") && literal) this.schemeText(s, dc, object.language ?? "", object.value);
      // A named node or a literal; a blank node's label means nothing outside the file.
      if ((dc === "license" || dc === "creator" || dc === "publisher") && (named || literal)) this.schemeList(s, dc, object.value);
      if (dc === "modified" && literal) this.schemeText(s, "modified", "", object.value);
      return;
    }
    if (p === CC_LICENSE && named) this.schemeList(s, "license", object.value);
    else if (p === RDFS_LABEL && literal) this.schemeText(s, "label", object.language ?? "", object.value);
  }

  private text(s: string, key: string, lang: string, value: string): void {
    if (!value.trim()) return;
    const texts = this.get(s).texts;
    let byLang = texts.get(key);
    if (!byLang) texts.set(key, (byLang = new Map()));
    const l = copy(lang.toLowerCase());
    let set = byLang.get(l);
    if (!set) byLang.set(l, (set = new Set()));
    set.add(copy(value));
  }

  private link(s: string, key: string, uri: string): void {
    const links = this.get(s).links;
    let set = links.get(key);
    if (!set) links.set(key, (set = new Set()));
    set.add(copy(uri));
  }

  // Facts about a possible scheme are kept for every subject until the end, when the scheme is known; they are few.
  private schemeText(s: string, key: string, lang: string, value: string): void {
    let byKey = this.schemeTexts.get(s);
    if (!byKey) this.schemeTexts.set(s, (byKey = new Map()));
    let byLang = byKey.get(key);
    if (!byLang) byKey.set(key, (byLang = new Map()));
    const l = lang.toLowerCase();
    if (!byLang.has(l)) byLang.set(copy(l), copy(value));
  }

  private schemeList(s: string, key: string, value: string): void {
    let byKey = this.schemeLists.get(s);
    if (!byKey) this.schemeLists.set(s, (byKey = new Map()));
    let set = byKey.get(key);
    if (!set) byKey.set(key, (set = new Set()));
    set.add(copy(value));
  }

  /** The schemes the data declares (typed skos:ConceptScheme). */
  schemes(): string[] {
    return [...this.subjects].filter(([, g]) => g.scheme).map(([uri]) => uri).sort();
  }

  /** The snapshot lines, sorted by URI, and what was left out. */
  build(options: BuildOptions = {}): BuildResult {
    const declared = this.schemes();
    let scheme = options.scheme;
    if (!scheme) {
      if (declared.length > 1) throw new Error(`The data has ${declared.length} concept schemes; name one with --scheme: ${declared.join(", ")}`);
      scheme = declared[0];
    }
    const languages = new Set((options.languages ?? []).map((l) => l.toLowerCase()));
    const counts = { concepts: 0, deprecated: 0, unreadable: 0, outsideScheme: 0, prefLabelFallback: 0, linksDropped: 0 };
    const tops = scheme ? this.hasTop.get(scheme) ?? new Set<string>() : new Set<string>();

    // Which concepts go in.
    const kept = new Map<string, Gathered>();
    for (const [uri, g] of this.subjects) {
      if (!g.concept) continue;
      if (g.deprecated) { counts.deprecated++; continue; }
      // Left out before links are kept, so no line links to a concept the file does not hold.
      if (!/^https?:\/\//i.test(uri) || !g.texts.get("prefLabel")?.size) { counts.unreadable++; continue; }
      if (scheme && !g.links.get("inScheme")?.has(scheme) && !g.links.get("topConceptOf")?.has(scheme) && !tops.has(uri)) { counts.outsideScheme++; continue; }
      kept.set(uri, g);
    }

    // Links within the file only, each hierarchy and relation filled from both sides.
    const add = (from: string, key: string, to: string) => {
      const g = kept.get(from);
      if (!g) return;
      let set = g.links.get(key);
      if (!set) g.links.set(key, (set = new Set()));
      set.add(to);
    };
    for (const [uri, g] of kept) {
      for (const b of g.links.get("broader") ?? []) add(b, "narrower", uri);
      for (const n of g.links.get("narrower") ?? []) add(n, "broader", uri);
      for (const r of g.links.get("related") ?? []) add(r, "related", uri);
      if (scheme && tops.has(uri)) add(uri, "topConceptOf", scheme);
    }

    const lines: SnapshotLine[] = [];
    for (const uri of [...kept.keys()].sort()) {
      const g = kept.get(uri)!;
      const line: SnapshotLine = { uri };
      for (const key of ORDER) {
        if (key === "created" || key === "modified") {
          const d = g.dates.get(key);
          if (d) line[key] = d;
          continue;
        }
        if ((LABELS as readonly string[]).includes(key) || (NOTES as readonly string[]).includes(key)) {
          const byLang = g.texts.get(key);
          if (!byLang) continue;
          let langs = [...byLang.keys()].filter((l) => !languages.size || l === "" || languages.has(l) || languages.has(l.split("-")[0]));
          if (key === "prefLabel" && langs.length === 0 && byLang.size) {
            counts.prefLabelFallback++;
            langs = [...byLang.keys()];
          }
          if (!langs.length) continue;
          const out: Record<string, unknown> = {};
          for (const l of langs.sort()) {
            const values = [...byLang.get(l)!].sort();
            // One preferred label per language (SKOS); a second one becomes an alternative label.
            if (key === "prefLabel") {
              out[l] = values[0];
              if (values.length > 1) {
                const alt = (line.altLabel ??= {}) as Record<string, string[]>;
                (alt[l] ??= []).push(...values.slice(1));
              }
            } else out[l] = values;
          }
          if (key === "altLabel" && line.altLabel) {
            // Merge with extra preferred labels moved here above.
            const merged = line.altLabel as Record<string, string[]>;
            for (const [l, v] of Object.entries(out as Record<string, string[]>)) merged[l] = [...new Set([...(merged[l] ?? []), ...v])].sort();
          } else line[key] = out;
          continue;
        }
        const set = g.links.get(key);
        if (!set?.size) continue;
        let values = [...set];
        if ((LINKS as readonly string[]).includes(key)) {
          const inside = values.filter((v) => kept.has(v) && v !== uri);
          counts.linksDropped += values.length - inside.length;
          values = inside;
        } else if (key === "topConceptOf" || key === "inScheme") {
          values = scheme ? values.filter((v) => v === scheme) : values;
        }
        if (values.length) line[key] = values.sort();
      }
      lines.push(line);
    }
    counts.concepts = lines.length;
    return { lines, counts, ...(scheme ? { scheme: this.schemeFacts(scheme) } : {}) };
  }

  private schemeFacts(uri: string): SchemeFacts {
    const texts = this.schemeTexts.get(uri);
    const lists = this.schemeLists.get(uri);
    const obj = (key: string) => Object.fromEntries([...(texts?.get(key) ?? [])].sort(([a], [b]) => a.localeCompare(b)));
    // dct:title, else rdfs:label, else the scheme's own skos:prefLabel.
    const prefLabels = Object.fromEntries([...(this.subjects.get(uri)?.texts.get("prefLabel") ?? [])].map(([l, v]) => [l, [...v].sort()[0]]));
    const title = Object.keys(obj("title")).length ? obj("title") : Object.keys(obj("label")).length ? obj("label") : prefLabels;
    const modified = texts?.get("modified")?.get("");
    return {
      uri,
      title,
      license: [...(lists?.get("license") ?? [])].sort(),
      rights: obj("rights"),
      creator: [...(lists?.get("creator") ?? [])].sort(),
      publisher: [...(lists?.get("publisher") ?? [])].sort(),
      ...(modified ? { modified } : {})
    };
  }
}

/**
 * A string of its own. A parser's values can be slices of its read buffers, and a slice keeps the whole buffer alive
 * (the pre-study measured 176 MB instead of 57 MB for YSO); a value kept for the whole run is copied.
 */
function copy(s: string): string {
  return s.length < 13 ? s : (" " + s).slice(1);
}
