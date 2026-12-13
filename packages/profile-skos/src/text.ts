/**
 * HTML from a vocabulary backend (TemaTres notes are HTML when the instance allows HTML in
 * data) turned into plain text. Not a sanitizer: the result is still untrusted and is fenced
 * with `wrapUntrusted` before it reaches a model. The aim is readable text with the
 * structure (headings, paragraphs, list items, link targets) kept as line breaks.
 */

// No prototype: `&constructor;` and the like are not entities.
const ENTITIES: Readonly<Record<string, string>> = Object.assign(Object.create(null), {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…"
});

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/*
 * The text is untrusted and may be large (a note, a snapshot), so every step is linear. The steps give what these
 * regular expressions gave, which a backtracking engine runs in quadratic time on many openings with no end:
 *   /<(script|style)\b[\s\S]*?<\/\1\s*>/gi   (removed)
 *   /<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/gi   (label and target)
 *   /<li\b[^>]*>/gi and /<[^>]*>/g   (applied only up to the last ">")
 * tests/text.test.ts compares them with these expressions on random input.
 */

/** `edit` applied to the text up to its last ">": the same result for a pattern whose matches end in ">", without
 * the retries from each "<" that has no ">" after it. */
function beforeLastGt(s: string, edit: (head: string) => string): string {
  const end = s.lastIndexOf(">") + 1;
  return end === 0 ? s : edit(s.slice(0, end)) + s.slice(end);
}

/** Tags removed. */
function stripTags(s: string): string {
  return beforeLastGt(s, (h) => h.replace(/<[^>]*>/g, ""));
}

/** Start positions of `re`'s matches (global), with their ends. */
function matchesOf(s: string, re: RegExp): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let m = re.exec(s); m; m = re.exec(s)) {
    out.push({ start: m.index, end: m.index + m[0].length });
    if (m[0].length === 0) re.lastIndex++;
  }
  return out;
}

/** Index of the first entry whose `key` is at least `at`, or -1. */
function firstAtOrAfter<T>(list: T[], key: (t: T) => number, at: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(list[mid]) < at) lo = mid + 1; else hi = mid;
  }
  return lo < list.length ? lo : -1;
}

/** Script and style elements removed: each opening to the first end tag of its kind after it. */
function withoutScriptAndStyle(s: string): string {
  const open = /<(script|style)\b/gi;
  const ends: Record<string, { start: number; end: number }[]> = {};
  let out = "", from = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const tag = m[1].toLowerCase();
    const list = (ends[tag] ??= matchesOf(s, new RegExp(`<\\/${tag}\\s*>`, "gi")));
    const i = firstAtOrAfter(list, (e) => e.start, open.lastIndex);
    if (i < 0) continue;
    out += s.slice(from, m.index);
    from = open.lastIndex = list[i].end;
  }
  return out + s.slice(from);
}

/**
 * Each link (`<a ... href="target" ...>label</a>`) replaced by `render(target, label)`. As the expression did: the
 * last `href` before the opening tag's first ">" that leads to a complete link is used; the target runs to the next
 * quote of either kind, the opening tag to the next ">" after it, the label to the first `</a>` after that.
 */
function linksAsText(s: string, render: (href: string, label: string) => string): string {
  const gts = matchesOf(s, />/g).map((m) => m.start);
  const quotes = matchesOf(s, /["']/g).map((m) => m.start);
  const ends = matchesOf(s, /<\/a\s*>/gi);
  const next = (list: number[], at: number) => {
    const i = firstAtOrAfter(list, (n) => n, at);
    return i < 0 ? -1 : list[i];
  };
  // Every `href` that leads to a complete link, wherever its opening tag starts.
  const links: { at: number; href: string; label: string; end: number }[] = [];
  const rest = /\s*=\s*["']/y;
  for (const h of matchesOf(s, /\bhref/gi)) {
    rest.lastIndex = h.end;
    if (!rest.test(s)) continue;
    const valueStart = rest.lastIndex;
    const valueEnd = next(quotes, valueStart);
    if (valueEnd < 0) continue;
    const gt = next(gts, valueEnd + 1);
    if (gt < 0) continue;
    const e = firstAtOrAfter(ends, (x) => x.start, gt + 1);
    if (e < 0) continue;
    links.push({ at: h.start, href: s.slice(valueStart, valueEnd), label: s.slice(gt + 1, ends[e].start), end: ends[e].end });
  }
  const open = /<a\b/gi;
  let out = "", from = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const firstGt = next(gts, open.lastIndex);
    const limit = firstGt < 0 ? s.length : firstGt;
    // The last link whose `href` lies between the opening and its first ">".
    const after = firstAtOrAfter(links, (l) => l.at, limit);
    const i = (after < 0 ? links.length : after) - 1;
    if (i < 0 || links[i].at < open.lastIndex) continue;
    out += s.slice(from, m.index) + render(links[i].href, links[i].label);
    from = open.lastIndex = links[i].end;
  }
  return out + s.slice(from);
}

export function htmlToText(html: string): string {
  let s = String(html);
  s = withoutScriptAndStyle(s);
  s = linksAsText(s, (href, label) => {
    const text = beforeLastGt(label, (h) => h.replace(/<[^>]*>/g, "")).trim();
    return text && text !== href ? `${text} (${href})` : href;
  });
  s = beforeLastGt(s, (h) => h.replace(/<li\b[^>]*>/gi, "\n- "));
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(p|div|h[1-6]|li|ul|ol|tr|table|blockquote)\s*>/gi, "\n");
  s = stripTags(s);
  s = decodeEntities(s);
  return s
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^(- .*)\n\n(?=- )/gm, "$1\n") // consecutive list items stay together
    .trim();
}
