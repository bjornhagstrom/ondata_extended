/**
 * htmlToText on untrusted HTML. Review 2026-12-13 (Antigravity, verified): `&constructor;` decoded to the text of a
 * function, and the link and script expressions took quadratic time on many openings with no end. The steps are now
 * linear scans; these tests hold them to the expressions they replace, on random input.
 */

import { describe, it, expect } from "vitest";
import { htmlToText } from "../src/text.js";
import { markupOf } from "../src/change-tools.js";
import { topConceptBase } from "../src/adapters/tematres/adapter.js";

/** The steps as they were (regular expressions), up to entity decoding and line tidying, which did not change. */
function reference(html: string): string {
  let s = String(html);
  s = s.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "");
  s = s.replace(/<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, href: string, label: string) => {
    const text = label.replace(/<[^>]*>/g, "").trim();
    return text && text !== href ? `${text} (${href})` : href;
  });
  s = s.replace(/<li\b[^>]*>/gi, "\n- ");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(p|div|h[1-6]|li|ul|ol|tr|table|blockquote)\s*>/gi, "\n");
  return s.replace(/<[^>]*>/g, "");
}

/** htmlToText's tail, applied to the reference so that the two can be compared whole. */
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…" };
function tail(s: string): string {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
      if (code[0] === "#") {
        const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
      }
      return Object.hasOwn(ENTITIES, code.toLowerCase()) ? ENTITIES[code.toLowerCase()] : whole;
    })
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^(- .*)\n\n(?=- )/gm, "$1\n")
    .trim();
}

/** A small seeded generator, so that a failure can be run again. */
function random(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x6d2b79f5) >>> 0;
    let t = x;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  "<a", "<A", " ", "\n", " ", "href", "HREF", "xhref", "=", "\"", "'", ">", "x", "é", "<", "</a>", "</A >", "</a", "</a\n>",
  "<b>", "</b>", "<script>", "</SCRIPT>", "<style", "</style >", "<scripts>", "<li>", "<LI class='x'>", "<br/>", "</p>", "&amp;", "a",
  // Whole parts of links, so that many inputs hold one or several (two hrefs in a tag, ">" in a target, and so on).
  "<a href=\"", "<A HREF = '", " href='u'", " href=\"v>w\"", "\">", "'>", "label", "</a>", "</a>"
];

describe("htmlToText", () => {
  it("gives what the regular expressions gave, on random HTML", () => {
    const next = random(20261213);
    let withLink = 0;
    for (let n = 0; n < 20_000; n++) {
      const parts: string[] = [];
      const length = 1 + Math.floor(next() * 24);
      for (let i = 0; i < length; i++) parts.push(PIECES[Math.floor(next() * PIECES.length)]);
      const html = parts.join("");
      if (/<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/i.test(html)) withLink++;
      expect(htmlToText(html), JSON.stringify(html)).toBe(tail(reference(html)));
    }
    // The comparison holds for links only if many inputs have one.
    expect(withLink).toBeGreaterThan(2000);
  });

  it("chooses the target and the label as the expression did", () => {
    for (const html of [
      `<a href="first" href="second">two targets</a>`,
      `<a href="a>b">target with a ">"</a>`,
      `<a href="x'>quotes that differ</a>`,
      `<a>no target</a> <a href="u">then one</a>`,
      `href="u">stray</a> <a href="v">link</a>`,
      `<A HREF = 'u'>upper case</A >`,
      `<a title="t">x</a> href="late">after the tag</a>`,
      `<a href="u" <a href="v">nested opening</a>`,
      `<a href="u">one</a><a href="u">u</a>`,
      `<a href="u">no end`
    ]) {
      expect(htmlToText(html), html).toBe(tail(reference(html)));
    }
  });

  it("keeps links, lists and breaks as before", () => {
    const html = `<p>See <a class="x" href='https://a.example/'>the <b>page</b></a>.</p><ul><li>one</li><li>two</li></ul>` +
      `<script>alert(1)</script><a href="https://b.example/">https://b.example/</a><br>end`;
    expect(htmlToText(html)).toBe(tail(reference(html)));
    expect(htmlToText(html)).toBe("See the page (https://a.example/).\n\n- one\n- two\n\nhttps://b.example/\nend");
  });

  it("does not take names from the object prototype for entities", () => {
    for (const name of ["constructor", "toString", "hasOwnProperty", "valueOf", "isPrototypeOf"]) {
      expect(htmlToText(`a &${name}; b`)).toBe(`a &${name}; b`);
    }
    expect(htmlToText("&amp; &LT; &hellip;")).toBe("& < …");
  });

  it("runs in linear time on many openings with no end", () => {
    // 200 kB: each took seconds with the expressions (quadratic: 0.2 s at 56 kB for "<a href"), and fails soon.
    const inputs = ["<script>", "<a href='x'>", "<a href", "<a ", "<li ", "<", "<style href='"].map((unit) => unit.repeat(Math.ceil(200_000 / unit.length)));
    inputs.push(`<a href='x'>${"<".repeat(200_000)}</a>`); // the label's tags
    for (const html of inputs) {
      const start = performance.now();
      htmlToText(html);
      expect(performance.now() - start, html.slice(0, 20)).toBeLessThan(500);
    }
  });
});

describe("other readings of untrusted text", () => {
  it("markupOf lists the tags as before, in linear time", () => {
    const html = `<p class="a">x</p> < y <b>z`;
    expect(markupOf(html)).toBe((html.match(/<[^>]*>/g) ?? []).join(""));
    const start = performance.now();
    expect(markupOf("<".repeat(200_000))).toBe("");
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("topConceptBase gives what its expression gave, in linear time", () => {
    const reference = (t: string) => {
      const m = t.match(/hasTopConcept\s+rdf:resource="([^"]*?)(\d+)"/);
      return m ? m[1].replace(/&amp;/g, "&") : undefined;
    };
    const pieces = ["hasTopConcept", " ", "\n", "rdf:resource=", "\"", "https://v.example/?a=1&amp;tema=", "12", "x", "/", "'",
      "hasTopConcept rdf:resource=\"", "hasTopConcept\n  rdf:resource=\"", "3\""];
    const next = random(42);
    let found = 0;
    for (let n = 0; n < 20_000; n++) {
      const parts: string[] = [];
      for (let i = 1 + Math.floor(next() * 16); i > 0; i--) parts.push(pieces[Math.floor(next() * pieces.length)]);
      const text = parts.join("");
      if (reference(text) !== undefined) found++;
      expect(topConceptBase(text), JSON.stringify(text)).toBe(reference(text));
    }
    expect(found).toBeGreaterThan(2000);
    expect(topConceptBase(`<skos:hasTopConcept rdf:resource="https://v.example/?tema=7"/>`)).toBe("https://v.example/?tema=");
    const start = performance.now();
    topConceptBase(`hasTopConcept rdf:resource="${"1".repeat(200_000)}`);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
