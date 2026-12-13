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

/**
 * The first match of `re` (global) at or after a position, for positions asked in rising order: an answer is kept
 * while it is still the first one ahead, so the text is searched about once in all, and nothing is stored per match.
 * Asked out of order, it searches again (still right, only slower).
 */
function searcher(s: string, re: RegExp): (at: number) => { start: number; end: number } | null {
  let askedAt = -1;
  let found: { start: number; end: number } | null | undefined;
  return (at) => {
    if (found !== undefined && at >= askedAt && (found === null || at <= found.start)) return found;
    askedAt = at;
    re.lastIndex = at;
    const m = re.exec(s);
    found = m ? { start: m.index, end: m.index + m[0].length } : null;
    return found;
  };
}

/** Script and style elements removed: each opening to the first end tag of its kind after it. */
function withoutScriptAndStyle(s: string): string {
  const open = /<(script|style)\b/gi;
  const ends: Record<string, ReturnType<typeof searcher>> = {};
  let out = "", from = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const tag = m[1].toLowerCase();
    const end = (ends[tag] ??= searcher(s, new RegExp(`<\\/${tag}\\s*>`, "gi")))(open.lastIndex);
    if (!end) continue;
    out += s.slice(from, m.index);
    from = open.lastIndex = end.end;
  }
  return out + s.slice(from);
}

/** Index of the first number in the sorted `list` that is at least `at`, or -1. */
function firstAtOrAfter(list: readonly number[], at: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < at) lo = mid + 1; else hi = mid;
  }
  return lo < list.length ? lo : -1;
}

/**
 * Each link (`<a ... href="target" ...>label</a>`) replaced by `render(target, label)`. As the expression did: the
 * last `href` before the opening tag's first ">" that leads to a complete link is used; the target runs to the next
 * quote of either kind, the opening tag to the next ">" after it, the label to the first `</a>` after that.
 */
function linksAsText(s: string, render: (href: string, label: string) => string): string {
  const rest = /\s*=\s*["']/y;
  // Where an href's target starts, its quote, the ">" after it and the end tag after that. Asked in rising order: an
  // href's target starts after the one before it, so its quote, ">" and end tag do too.
  const linkOf = () => {
    const quote = searcher(s, /["']/g), gt = searcher(s, />/g), endTag = searcher(s, /<\/a\s*>/gi);
    return (hrefEnd: number) => {
      rest.lastIndex = hrefEnd;
      if (!rest.test(s)) return null;
      const valueStart = rest.lastIndex;
      const q = quote(valueStart);
      const g = q && gt(q.start + 1);
      const e = g && endTag(g.end);
      return e ? { valueStart, valueEnd: q.start, labelStart: g.end, end: e } : null;
    };
  };
  // Every `href` that leads to a complete link, wherever its opening tag starts: only its position is kept (one
  // number each), and the link is found again for an href that is rendered.
  const at: number[] = [];
  const href = /\bhref/gi, complete = linkOf();
  for (let h = href.exec(s); h; h = href.exec(s)) if (complete(href.lastIndex)) at.push(h.index);
  const open = /<a\b/gi, tagEnd = searcher(s, />/g), rendered = linkOf();
  let out = "", from = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const limit = tagEnd(open.lastIndex)?.start ?? s.length;
    // The last link whose `href` lies between the opening and its first ">".
    const after = firstAtOrAfter(at, limit);
    const i = (after < 0 ? at.length : after) - 1;
    if (i < 0 || at[i] < open.lastIndex) continue;
    const link = rendered(at[i] + 4)!;
    out += s.slice(from, m.index) + render(s.slice(link.valueStart, link.valueEnd), s.slice(link.labelStart, link.end.start));
    from = open.lastIndex = link.end.end;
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
