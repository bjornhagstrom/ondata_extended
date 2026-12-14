/**
 * The bundled index (data/index.json, built by scripts/build-ckan-ecosystem-index.mjs) and the pure functions
 * over it: lookup, search ranking, co-installation, README openings. No engine, no network.
 */

import rawIndex from "../data/index.json";

export interface Extension {
  repo: string;
  url: string;
  /** datHere's package name ("ckanext-dcat"), when their crawl matched the repository to a package. */
  package: string | null;
  plugins: string[];
  families: string[];
  description: string | null;
  topics: string[];
  stars: number | null;
  forks: number | null;
  contributors: number | null;
  open_issues: number | null;
  releases: number | null;
  latest_release: string | null;
  release_date: string | null;
  pushed_at: string | null;
  archived: boolean;
  fork_of: string | null;
  /** Portals whose reported plugins datHere matched to this package; null when not matched. */
  portals: number | null;
  portals_pct: number | null;
  /**
   * datHere's push-recency bucket: active (<180 days), recent (<365), quiet (<730), still, archived; datHere write
   * `unknown` when the push date is missing (none in the index of 2026-11-14), which the `upkeep` filter does not offer.
   */
  upkeep: string | null;
  forks_ahead: number | null;
  on_github: boolean;
}

export interface Portal {
  name: string;
  url: string;
  ckan_version: string | null;
  datasets: number | null;
  status: string | null;
  plugins: string[];
}

export interface Plugin {
  name: string;
  portals: number;
  pct: number;
  core: boolean;
  family: string | null;
}

export interface EcosystemIndex {
  about: string;
  built: string;
  source: { repository: string; commit: string; files: Record<string, string> };
  dashboard_generated: string;
  extensions_week: string;
  portals_week: string;
  reporting_portals: number;
  /** [plugin a, plugin b, portals running both]; datHere computes pairs only among the most used plugins. */
  pairs_top: [string, string, number][];
  plugins: Plugin[];
  extensions: Extension[];
  portals: Portal[];
}

export const UPKEEP = ["active", "recent", "quiet", "still", "archived"] as const;

let current: EcosystemIndex = rawIndex as unknown as EcosystemIndex;

export function getIndex(): EcosystemIndex {
  return current;
}

/** Tests only: serve a small index instead of the bundled one; `undefined` restores it. */
export function setIndexForTests(index: EcosystemIndex | undefined): void {
  current = index ?? (rawIndex as unknown as EcosystemIndex);
}

/** One line naming the data and its date; ends every answer. */
export function sourceLine(index: EcosystemIndex = current): string {
  return `Data: CKAN ecosystem crawl by datHere (POSE project, MIT), extensions week ${index.extensions_week}, portals week ${index.portals_week}; GitHub descriptions as of ${index.built}. Supported CKAN versions, licence and publisher are not in this data.`;
}

// ---------------------------------------------------------------------------------------
// Lookup

const GITHUB_URL = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i;

/**
 * An extension by `owner/repo`, a GitHub URL, a package name ("ckanext-dcat") or a plugin name ("dcat").
 * A plugin name can belong to several repositories (forks); the most used one comes first.
 */
export function findExtensions(ref: string, index: EcosystemIndex = current): Extension[] {
  const raw = ref.trim();
  const repo = (GITHUB_URL.exec(raw)?.[1] ?? raw).toLowerCase();
  const byRepo = index.extensions.filter((e) => e.repo.toLowerCase() === repo);
  if (byRepo.length) return byRepo;
  const byPackage = index.extensions.filter((e) => e.package?.toLowerCase() === repo);
  if (byPackage.length) return byPackage;
  const byName = index.extensions.filter((e) => e.repo.split("/")[1].toLowerCase() === repo);
  if (byName.length) return byName;
  return index.extensions.filter((e) => e.plugins.some((p) => p.toLowerCase() === repo));
}

export function portalsUsing(plugin: string, index: EcosystemIndex = current): Portal[] {
  const name = plugin.trim().toLowerCase();
  return index.portals
    .filter((p) => p.plugins.some((x) => x.toLowerCase() === name))
    .sort((a, b) => (b.datasets ?? -1) - (a.datasets ?? -1) || a.name.localeCompare(b.name));
}

export function pluginInfo(name: string, index: EcosystemIndex = current): Plugin | undefined {
  const key = name.toLowerCase();
  return index.plugins.find((p) => p.name.toLowerCase() === key);
}

/** Plugins most often installed on the same portals; empty when datHere did not compute pairs for it. */
export function usedWith(plugin: string, limit: number, index: EcosystemIndex = current): { plugin: string; portals: number }[] {
  const key = plugin.toLowerCase();
  return index.pairs_top
    .filter(([a, b]) => a.toLowerCase() === key || b.toLowerCase() === key)
    .map(([a, b, n]) => ({ plugin: a.toLowerCase() === key ? b : a, portals: n }))
    .sort((x, y) => y.portals - x.portals || x.plugin.localeCompare(y.plugin))
    .slice(0, limit);
}

// ---------------------------------------------------------------------------------------
// Search

/** Words that match nearly every extension and so say nothing about what it does. */
const STOP = new Set(["ckan", "ckanext", "extension", "extensions", "plugin", "plugins", "for", "the", "a", "an", "and", "of", "to", "in", "with"]);

export function tokens(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1);
}

export interface SearchFilters {
  upkeep?: string;
  family?: string;
  min_portals?: number;
}

export interface Hit {
  extension: Extension;
  matched: number;
  score: number;
}

/**
 * Keyword ranking: each query word scores where it appears (a plugin name or the repository name weighs more than
 * a topic, a topic more than the description), plus a bonus that grows with the log of the portals running it.
 * Hits are ordered by how many query words they match, then score, then portals, then stars. A query that is
 * exactly a plugin or package name puts that plugin's repositories first, whatever else matches more words.
 */
export function search(query: string, filters: SearchFilters = {}, index: EcosystemIndex = current): Hit[] {
  const all = tokens(query);
  const words = all.filter((t) => !STOP.has(t));
  const q = words.length ? words : all;
  const exact = query.trim().toLowerCase();
  const hits: Hit[] = [];
  const exactHits = new Set<Extension>();
  for (const e of index.extensions) {
    if (filters.upkeep && e.upkeep !== filters.upkeep) continue;
    if (filters.family && !e.families.some((f) => f.toLowerCase() === filters.family!.toLowerCase())) continue;
    if (filters.min_portals !== undefined && (e.portals ?? 0) < filters.min_portals) continue;
    const name = new Set(tokens(e.repo.split("/")[1]));
    const plugins = new Set(e.plugins.flatMap(tokens));
    const topics = new Set(e.topics.flatMap(tokens));
    const desc = new Set(tokens(e.description ?? ""));
    let matched = 0, score = 0;
    for (const t of q) {
      let s = 0;
      if (name.has(t)) s += 6;
      if (plugins.has(t)) s += 6;
      if (topics.has(t)) s += 4;
      if (desc.has(t)) s += 3;
      if (!s && t.length >= 4 && [...name, ...plugins, ...topics, ...desc].some((w) => w.startsWith(t))) s += 1;
      if (s) { matched++; score += s; }
    }
    if (e.plugins.some((p) => p.toLowerCase() === exact) || e.package?.toLowerCase() === exact) {
      score += 20;
      exactHits.add(e);
    }
    if (!matched && !score) continue;
    // Use counts: an extension many portals run is the likelier answer among equal matches.
    score += 2 * Math.log2(1 + (e.portals ?? 0));
    hits.push({ extension: e, matched, score: Math.round(score * 10) / 10 });
  }
  return hits.sort((a, b) =>
    Number(exactHits.has(b.extension)) - Number(exactHits.has(a.extension)) || b.matched - a.matched || b.score - a.score || (b.extension.portals ?? 0) - (a.extension.portals ?? 0) ||
    (b.extension.stars ?? 0) - (a.extension.stars ?? 0) || a.extension.repo.localeCompare(b.extension.repo));
}

// ---------------------------------------------------------------------------------------
// README opening

export const README_FILES = ["README.md", "README.rst", "README"] as const;

export function readmeUrl(repo: string, file: string): string {
  return `https://raw.githubusercontent.com/${repo}/HEAD/${file}`;
}

/** The first `n` UTF-16 units of a text, without leaving half of a character that takes two. */
export function wholePrefix(text: string, n: number): string {
  const p = text.slice(0, n);
  const last = p.charCodeAt(p.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? p.slice(0, -1) : p;
}

/**
 * The first index of `ch` at or after a position, for positions asked in rising order: an answer is reused until the
 * position passes it, so a scan asks `indexOf` once per occurrence, not once per position.
 */
function nextOf(s: string, ch: string): (from: number) => number {
  let at = -2;
  return (from) => {
    if (at === -2 || (at !== -1 && at < from)) at = s.indexOf(ch, from);
    return at;
  };
}

/** `s.replace(/<open>[\s\S]*?<close>/g, "")`, in linear time: with no `close` left, no later `open` can match either. */
function withoutSpans(s: string, open: string, close: string): string {
  let out = "";
  let pos = 0;
  for (;;) {
    const i = s.indexOf(open, pos);
    if (i < 0) break;
    const j = s.indexOf(close, i + open.length);
    if (j < 0) break;
    out += s.slice(pos, i);
    pos = j + close.length;
  }
  return out + s.slice(pos);
}

/**
 * `s.replace(/!\[[^\]]*\]\([^)]*\)/g, "")` (`image`) or `s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")`, in linear time.
 * A bracket's text runs to the first "]" after it and the address to the first ")" after its "(", so each opening has
 * one possible match; those characters are found in rising order.
 */
function linksReplaced(s: string, image: boolean): string {
  const close = nextOf(s, "]");
  const paren = nextOf(s, ")");
  let out = "";
  let pos = 0;
  for (let p = s.indexOf(image ? "![" : "[", 0); p >= 0; p = s.indexOf(image ? "![" : "[", p + 1)) {
    const textStart = p + (image ? 2 : 1);
    if (!image && s[textStart] === "]") continue; // `[^\]]+` needs a character
    const r = close(textStart);
    if (r < 0) break; // no "]" left for this or any later opening
    if (s[r + 1] !== "(") continue;
    const q = paren(r + 2);
    if (q < 0) break; // no ")" left
    out += s.slice(pos, p) + (image ? "" : s.slice(textStart, r));
    pos = q + 1;
    p = q;
  }
  return out + s.slice(pos);
}

/** `s.replace(/<[^>]+>/g, "")`, in linear time. */
function withoutTags(s: string): string {
  const gt = nextOf(s, ">");
  let out = "";
  let pos = 0;
  for (let p = s.indexOf("<", 0); p >= 0; p = s.indexOf("<", p + 1)) {
    if (s[p + 1] === ">" || p + 1 >= s.length) continue;
    const r = gt(p + 1);
    if (r < 0) break;
    out += s.slice(pos, p);
    pos = r + 1;
    p = r;
  }
  return out + s.slice(pos);
}

/**
 * The first prose paragraph of a README: headings, badges, images, HTML, code blocks, tables, lists and
 * reStructuredText directives skipped; links reduced to their text. At most `max` characters, cut on a word. Linear
 * in the README's length: comments, images, links and tags are found by scans, not by expressions that
 * a backtracking engine runs in quadratic time on many openings with no end.
 */
export function readmeOpening(text: string, max = 600): string | null {
  // Code blocks keep their expression: their fences pair up with each other, so it is linear already.
  const lines = withoutSpans(text.replace(/\r\n?/g, "\n"), "<!--", "-->").replace(/```[\s\S]*?```/g, "").split("\n");
  const paragraphs: string[] = [];
  let buf: string[] = [];
  const flush = () => { if (buf.length) paragraphs.push(buf.join(" ")); buf = []; };
  // Inside a reStructuredText directive or comment (`.. image::`, `.. a comment`): its indented lines belong to it.
  let directive = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const next = (lines[i + 1] ?? "").trim();
    if (!line) { flush(); continue; }
    if (directive && /^\s/.test(lines[i])) continue;
    directive = /^\.\. /.test(line);
    const skip =
      /^#/.test(line) || /^[=\-~^*+#`'"]{3,}$/.test(line) || /^[=\-~^]{3,}$/.test(next) ||
      /^\.\. /.test(line) || /^:\w+:/.test(line) || /^\|/.test(line) || /^[-*+] |^\d+\. /.test(line) ||
      /^<\/?\w/.test(line) || /^!\[|^\[!\[/.test(line) || /^>/.test(line) || /^ {4}|^\t/.test(lines[i]);
    if (skip) { flush(); continue; }
    buf.push(line);
  }
  flush();
  // The backquote and emphasis expressions are linear already: their openings pair up with each other.
  const clean = (p: string) => withoutTags(linksReplaced(linksReplaced(p, true), false)
    .replace(/`([^`]+)`_?/g, "$1"))
    // Emphasis: `*` anywhere, `_` only at a word's edge, so snake_case names (dcat_rdf_harvester) keep theirs.
    .replace(/\*{1,2}([^*]+)\*{1,2}/g, "$1")
    .replace(/(?<!\w)_{1,2}([^_]+)_{1,2}(?!\w)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const para = paragraphs.map(clean).find((p) => p.length >= 40 && /[a-z]{3}/i.test(p) && !/^(pip|git|cd|python|ckan) /i.test(p));
  if (!para) return null;
  if (para.length <= max) return para;
  const cut = para.slice(0, max); // only searched for a space; the cut below decides where the text ends
  return `${wholePrefix(cut, Math.max(cut.lastIndexOf(" "), max - 40)).trimEnd()}…`;
}
