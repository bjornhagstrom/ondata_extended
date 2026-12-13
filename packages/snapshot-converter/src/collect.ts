/**
 * From triples to the NDJSON snapshot the SKOS profile reads (packages/profile-skos/src/snapshot.ts): one JSON object
 * per concept, with SKOS property names. Pure: no I/O, no RDF library; a reader feeds it triples one at a time, so it
 * can later sit behind any reader (Turtle, N-Triples, RDF/XML) or become a reader in a Node host.
 *
 * What it keeps, per concept (a named node typed skos:Concept):
 * - labels and notes by language (`prefLabel: {lang: text}`, the rest `{lang: [text]}`; "" for a literal without one),
 *   plain SKOS labels and SKOS-XL labels alike: `skosxl:prefLabel`, `altLabel` and `hiddenLabel` name a label resource
 *   (a URI or a blank node) whose `skosxl:literalForm` is the text, read when the data is built, as the label's triples
 *   may come before or after the concept's; a deprecated label resource (`owl:deprecated true`) is left out, and so is
 *   a plain label of the same concept that repeats it (EuroVoc states each label both ways, its ended ones too);
 * - notes stated as resources too: a note property naming a URI or a blank node whose `rdf:value` is the text (AGROVOC
 *   states its definitions so), read when the data is built, as for SKOS-XL labels;
 * - broader, narrower, related, the five mapping properties, `topConceptOf` and `inScheme` as URI lists;
 * - `created` and `modified` from Dublin Core terms.
 * What it leaves out: blank nodes as concepts, collections, and every other property, the label and note resources'
 * own included (a note resource's source or date).
 */

export const SKOS = "http://www.w3.org/2004/02/skos/core#";
export const SKOSXL = "http://www.w3.org/2008/05/skos-xl#";
const XL_LITERAL_FORM = `${SKOSXL}literalForm`;
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
const OWL_DEPRECATED = "http://www.w3.org/2002/07/owl#deprecated";
const DCT = "http://purl.org/dc/terms/";
const DC = "http://purl.org/dc/elements/1.1/";
const RDFS_LABEL = "http://www.w3.org/2000/01/rdf-schema#label";
const CC_LICENSE = "http://creativecommons.org/ns#license";
const RDF_VALUE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#value";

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
  // Made when first needed: most subjects of a large dump are label resources or notes, with a date at most.
  texts?: Map<string, Map<string, Set<string>>>;
  links?: Map<string, Set<string>>;
  created?: string;
  modified?: string;
  /** SKOS-XL label resources by property (prefLabel, altLabel, hiddenLabel), by key (see `nodeKey`). */
  xl?: Map<string, Set<string>>;
  /** Note resources by property (definition, scopeNote, ...), by key (see `nodeKey`). */
  noteRefs?: Map<string, Set<string>>;
}

/**
 * A SKOS-XL label resource's literal forms (one by SKOS-XL; more are kept), flat: language, text, language, text. Kept
 * small, as a large vocabulary has many (AGROVOC: 1.27 million).
 */
type XlForms = string[];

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
    /** SKOS-XL labels read from their label resource, on any subject (concepts left out included). */
    xlLabels: number;
    /** SKOS-XL labels left out: the label resource is deprecated, or has no literal form in the data. */
    xlLabelsDropped: number;
    /** Plain labels left out because they repeat a deprecated SKOS-XL label of the same concept (property, language, text). */
    plainLabelsDropped: number;
    /** Notes read from a note resource's `rdf:value`, on any subject (concepts left out included). */
    noteResources: number;
    /** Note resources with no `rdf:value` text in the data, left out. */
    noteResourcesDropped: number;
  };
}

export class SkosCollector {
  private readonly subjects = new Map<string, Gathered>();
  private readonly schemeTexts = new Map<string, Map<string, Map<string, string>>>();
  private readonly schemeLists = new Map<string, Map<string, Set<string>>>();
  /** skos:hasTopConcept, by scheme. */
  private readonly hasTop = new Map<string, Set<string>>();
  /** SKOS-XL label resources, by key (see `nodeKey`); emptied once their texts are given to the concepts. */
  private readonly xlLabels = new Map<string, XlForms>();
  /** Blank label resources marked deprecated (a named one is marked as a subject). */
  private readonly xlDeprecated = new Set<string>();
  /** `rdf:value` texts by key (see `nodeKey`), flat as `XlForms`; emptied once given to the notes that name them. */
  private readonly noteValues = new Map<string, XlForms>();
  private xlCounts?: { xlLabels: number; xlLabelsDropped: number; plainLabelsDropped: number; noteResources: number; noteResourcesDropped: number };

  private get(uri: string): Gathered {
    let g = this.subjects.get(uri);
    if (!g) {
      g = { concept: false, scheme: false, deprecated: false };
      this.subjects.set(uri, g);
    }
    return g;
  }

  /** One triple. Only named subjects count, except a SKOS-XL label resource or a note resource, which may be blank nodes. */
  add(subject: Term, predicate: Term, object: Term): void {
    // SKOS-XL labels and note resources are matched once, by the first build; a triple added later could not be.
    if (this.xlCounts) throw new Error("The data was already built; add every triple before building");
    if (predicate.termType !== "NamedNode") return;
    const p = predicate.value;
    const named = object.termType === "NamedNode";
    const literal = object.termType === "Literal";
    if (p === XL_LITERAL_FORM && literal) {
      const key = nodeKey(subject);
      if (key !== undefined && object.value.trim()) {
        const forms = this.xlLabels.get(key);
        const form = [copy((object.language ?? "").toLowerCase()), copy(object.value)];
        if (forms) forms.push(...form);
        else this.xlLabels.set(key, form);
      }
      return;
    }
    // A note resource's text; on any subject, as the note's triples may come before or after the concept's.
    if (p === RDF_VALUE && literal) {
      const key = nodeKey(subject);
      if (key !== undefined && object.value.trim()) {
        const forms = this.noteValues.get(key);
        const form = [copy((object.language ?? "").toLowerCase()), copy(object.value)];
        if (forms) forms.push(...form);
        else this.noteValues.set(key, form);
      }
      return;
    }
    if (subject.termType === "BlankNode") {
      if (p === OWL_DEPRECATED && literal && isTrue(object.value)) this.xlDeprecated.add(nodeKey(subject)!);
      return;
    }
    if (subject.termType !== "NamedNode") return;
    const s = copy(subject.value);

    if (p === RDF_TYPE && named) {
      if (object.value === `${SKOS}Concept`) this.get(s).concept = true;
      else if (object.value === `${SKOS}ConceptScheme`) this.get(s).scheme = true;
      return;
    }
    if (p === OWL_DEPRECATED && literal && isTrue(object.value)) { this.get(s).deprecated = true; return; }
    if (p.startsWith(SKOSXL)) {
      const local = p.slice(SKOSXL.length);
      const key = nodeKey(object);
      if (key !== undefined && (LABELS as readonly string[]).includes(local)) {
        const g = this.get(s);
        const xl = (g.xl ??= new Map());
        let set = xl.get(local);
        if (!set) xl.set(local, (set = new Set()));
        set.add(key);
      }
      return;
    }
    if (p.startsWith(SKOS)) {
      const local = p.slice(SKOS.length);
      if (literal && ((LABELS as readonly string[]).includes(local) || (NOTES as readonly string[]).includes(local))) {
        this.text(s, local, object.language ?? "", object.value);
      } else if ((NOTES as readonly string[]).includes(local) && (named || object.termType === "BlankNode")) {
        const key = nodeKey(object);
        if (key !== undefined) {
          const g = this.get(s);
          const refs = (g.noteRefs ??= new Map());
          let set = refs.get(local);
          if (!set) refs.set(local, (set = new Set()));
          set.add(key);
        }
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
        if (g[dc] === undefined) g[dc] = copy(object.value);
      }
      if ((dc === "title" || dc === "rights") && literal) this.schemeText(s, dc, object.language ?? "", object.value);
      // A named node or a literal; a blank node's label means nothing outside the file.
      if ((dc === "license" || dc === "creator" || dc === "publisher") && (named || literal)) this.schemeList(s, dc, object.value);
      return;
    }
    if (p === CC_LICENSE && named) this.schemeList(s, "license", object.value);
    else if (p === RDFS_LABEL && literal) this.schemeText(s, "label", object.language ?? "", object.value);
  }

  private text(s: string, key: string, lang: string, value: string): void {
    if (!value.trim()) return;
    const g = this.get(s);
    const texts = (g.texts ??= new Map());
    let byLang = texts.get(key);
    if (!byLang) texts.set(key, (byLang = new Map()));
    const l = copy(lang.toLowerCase());
    let set = byLang.get(l);
    if (!set) byLang.set(l, (set = new Set()));
    set.add(copy(value));
  }

  private link(s: string, key: string, uri: string): void {
    const g = this.get(s);
    const links = (g.links ??= new Map());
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

  /**
   * Gives each subject the texts of its note resources and then of its SKOS-XL labels, as if they were plain notes and
   * labels, once: then the resources are let go, as a large vocabulary has more of them than concepts (AGROVOC: 1.27
   * million label resources).
   */
  private resolveXl(): { xlLabels: number; xlLabelsDropped: number; plainLabelsDropped: number; noteResources: number; noteResourcesDropped: number } {
    if (this.xlCounts) return this.xlCounts;
    const counts = { xlLabels: 0, xlLabelsDropped: 0, plainLabelsDropped: 0, noteResources: 0, noteResourcesDropped: 0 };
    // Note resources first: their texts join the plain notes, which nothing below removes.
    for (const [s, g] of this.subjects) {
      if (!g.noteRefs) continue;
      for (const [local, keys] of g.noteRefs) {
        for (const key of keys) {
          const forms = this.noteValues.get(key);
          if (!forms?.length) { counts.noteResourcesDropped++; continue; }
          counts.noteResources++;
          for (let i = 0; i < forms.length; i += 2) this.text(s, local, forms[i], forms[i + 1]);
        }
      }
      delete g.noteRefs;
    }
    this.noteValues.clear();
    for (const [s, g] of this.subjects) {
      if (!g.xl) continue;
      const current: [string, XlForms][] = [];
      const twins: [string, string, string][] = [];
      for (const [local, keys] of g.xl) {
        for (const key of keys) {
          const forms = this.xlLabels.get(key) ?? [];
          // A named label resource marked deprecated was recorded as a subject; a blank one apart.
          const deprecated = key.startsWith("_:") ? this.xlDeprecated.has(key) : this.subjects.get(key)?.deprecated === true;
          if (!forms.length || deprecated) {
            counts.xlLabelsDropped++;
            // Its plain twin goes too; a current label resource with the same text puts it back below.
            for (let i = 0; deprecated && i < forms.length; i += 2) {
              if (g.texts?.get(local)?.get(forms[i])?.delete(forms[i + 1])) twins.push([local, forms[i], forms[i + 1]]);
            }
            continue;
          }
          current.push([local, forms]);
        }
      }
      for (const [local, forms] of current) {
        counts.xlLabels++;
        for (let i = 0; i < forms.length; i += 2) this.text(s, local, forms[i], forms[i + 1]);
      }
      for (const [local, lang, value] of twins) if (!g.texts?.get(local)?.get(lang)?.has(value)) counts.plainLabelsDropped++;
      for (const [key, byLang] of g.texts ?? []) {
        for (const [l, set] of byLang) if (!set.size) byLang.delete(l);
        if (!byLang.size) g.texts!.delete(key);
      }
      delete g.xl;
    }
    this.xlLabels.clear();
    this.xlDeprecated.clear();
    return (this.xlCounts = counts);
  }

  /** The schemes the data declares (typed skos:ConceptScheme). */
  schemes(): string[] {
    return [...this.subjects].filter(([, g]) => g.scheme).map(([uri]) => uri).sort();
  }

  /** The snapshot lines, sorted by URI, and what was left out. Building again gives the same; adding after it throws. */
  build(options: BuildOptions = {}): BuildResult {
    const xlCounts = this.resolveXl();
    const declared = this.schemes();
    let scheme = options.scheme;
    if (!scheme) {
      if (declared.length > 1) throw new Error(`The data has ${declared.length} concept schemes; name one with --scheme: ${declared.join(", ")}`);
      scheme = declared[0];
    }
    const languages = new Set((options.languages ?? []).map((l) => l.toLowerCase()));
    const counts = { concepts: 0, deprecated: 0, unreadable: 0, outsideScheme: 0, prefLabelFallback: 0, linksDropped: 0, ...xlCounts };
    const tops = scheme ? this.hasTop.get(scheme) ?? new Set<string>() : new Set<string>();

    // Which concepts go in.
    const kept = new Map<string, Gathered>();
    for (const [uri, g] of this.subjects) {
      if (!g.concept) continue;
      if (g.deprecated) { counts.deprecated++; continue; }
      // Left out before links are kept, so no line links to a concept the file does not hold.
      if (!/^https?:\/\//i.test(uri) || !g.texts?.get("prefLabel")?.size) { counts.unreadable++; continue; }
      if (scheme && !g.links?.get("inScheme")?.has(scheme) && !g.links?.get("topConceptOf")?.has(scheme) && !tops.has(uri)) { counts.outsideScheme++; continue; }
      kept.set(uri, g);
    }

    // Links within the file only, each hierarchy and relation filled from both sides. The other side goes into a map of
    // this build, not into the gathered data, so a second build (another scheme) starts from what was read; a link of a
    // concept to itself gets no other side, so it is dropped (and counted) once.
    const inverse = new Map<string, Map<string, Set<string>>>();
    const add = (from: string, key: string, to: string) => {
      if (from === to || !kept.has(from)) return;
      let links = inverse.get(from);
      if (!links) inverse.set(from, (links = new Map()));
      let set = links.get(key);
      if (!set) links.set(key, (set = new Set()));
      set.add(to);
    };
    for (const [uri, g] of kept) {
      for (const b of g.links?.get("broader") ?? []) add(b, "narrower", uri);
      for (const n of g.links?.get("narrower") ?? []) add(n, "broader", uri);
      for (const r of g.links?.get("related") ?? []) add(r, "related", uri);
      if (scheme && tops.has(uri)) add(uri, "topConceptOf", scheme);
    }

    const lines: SnapshotLine[] = [];
    for (const uri of [...kept.keys()].sort()) {
      const g = kept.get(uri)!;
      const line: SnapshotLine = { uri };
      for (const key of ORDER) {
        if (key === "created" || key === "modified") {
          const d = g[key];
          if (d) line[key] = d;
          continue;
        }
        if ((LABELS as readonly string[]).includes(key) || (NOTES as readonly string[]).includes(key)) {
          const byLang = g.texts?.get(key);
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
        const set = new Set([...(g.links?.get(key) ?? []), ...(inverse.get(uri)?.get(key) ?? [])]);
        if (!set.size) continue;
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
    const prefLabels = Object.fromEntries([...(this.subjects.get(uri)?.texts?.get("prefLabel") ?? [])].map(([l, v]) => [l, [...v].sort()[0]]));
    const title = Object.keys(obj("title")).length ? obj("title") : Object.keys(obj("label")).length ? obj("label") : prefLabels;
    // The first dct:modified, kept on every subject (a scheme's is not kept apart, as most subjects of a dump have one).
    const modified = this.subjects.get(uri)?.modified;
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
 * A label or note resource's key: its URI, or `_:` and a blank node's label (unique within one parse, and a run reads one file).
 * A named node whose IRI starts with `_:` (a relative IRI left as it was) is no such resource, so the two cannot meet.
 */
function nodeKey(t: Term): string | undefined {
  if (t.termType === "NamedNode") return t.value.startsWith("_:") ? undefined : copy(t.value);
  if (t.termType === "BlankNode") return `_:${t.value}`;
  return undefined;
}

function isTrue(value: string): boolean {
  return /^(true|1)$/i.test(value.trim());
}

/**
 * A string of its own. A parser's values can be slices of its read buffers, and a slice keeps the whole buffer alive
 * (the pre-study measured 176 MB instead of 57 MB for YSO); a value kept for the whole run is copied.
 */
function copy(s: string): string {
  return s.length < 13 ? s : (" " + s).slice(1);
}
