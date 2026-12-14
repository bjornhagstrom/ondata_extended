/**
 * `readmeOpening` reads a README in linear time and gives what the regular expressions it replaced gave: compared with
 * them (kept below as the reference) on random READMEs built from the characters they react to, and timed on inputs
 * that took those expressions seconds.
 */
import { describe, it, expect } from "vitest";
import { readmeOpening, wholePrefix } from "../src/data.js";

/** `readmeOpening` as it was, with the expressions that a backtracking engine runs in quadratic time. */
function reference(text: string, max = 600): string | null {
  const lines = text.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "").replace(/```[\s\S]*?```/g, "").split("\n");
  const paragraphs: string[] = [];
  let buf: string[] = [];
  const flush = () => { if (buf.length) paragraphs.push(buf.join(" ")); buf = []; };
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
  const clean = (p: string) => p
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`_?/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\*{1,2}([^*]+)\*{1,2}/g, "$1")
    .replace(/(?<!\w)_{1,2}([^_]+)_{1,2}(?!\w)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const para = paragraphs.map(clean).find((p) => p.length >= 40 && /[a-z]{3}/i.test(p) && !/^(pip|git|cd|python|ckan) /i.test(p));
  if (!para) return null;
  if (para.length <= max) return para;
  const cut = para.slice(0, max);
  return `${wholePrefix(cut, Math.max(cut.lastIndexOf(" "), max - 40)).trimEnd()}…`;
}

/** A seeded generator (mulberry32), so a failure can be repeated. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  "<!--", "-->", "```", "![", "[", "]", "(", ")", "](", "<", ">", "<a href=\"x\">", "</a>", "`", "*", "**", "_", "__",
  "\n", "\n\n", "\r\n", " ", "  ", "\t", "word", "extension", "data", "abc", "# ", "- ", "1. ", "> ", ".. ", ":x:", "|",
  "===", "---", "a_b", "x", "😀", "pip ", "!"
];

describe("readmeOpening", () => {
  it("gives what the old expressions gave, on 20,000 random READMEs", () => {
    const next = rng(20261214);
    let found = 0;
    let linked = 0;
    for (let n = 0; n < 20_000; n++) {
      const parts: string[] = [];
      const len = 1 + Math.floor(next() * 80);
      for (let i = 0; i < len; i++) parts.push(PIECES[Math.floor(next() * PIECES.length)]);
      const text = parts.join("");
      const max = next() < 0.5 ? 600 : 20 + Math.floor(next() * 80);
      const want = reference(text, max);
      expect(readmeOpening(text, max), JSON.stringify(text)).toBe(want);
      if (want !== null) found++;
      if (/\[[^\]]+\]\([^)]*\)/.test(text)) linked++;
    }
    // Enough of them have an opening, and enough a link, for the comparison to mean something.
    expect(found).toBeGreaterThan(2_000);
    expect(linked).toBeGreaterThan(2_000);
  });

  it("gives the same on hand-picked links, images, tags and comments", () => {
    const opening = "This extension adds a map view to resources with geographic data, ";
    for (const tail of [
      "[map](https://x.example) and ![badge](https://b.example/b.svg) here.",
      "[[nested]](x) and [a]b](c) and [](empty) and [x](y)(z).",
      "![](x)![a](b) [![img](i)](link) done.",
      "<b>bold</b> <a href=\"x\">link</a> <> < b > a<b<c>d.",
      "`code` and `` and `a`_ and [`x`](y).",
      "[open ( and ] later ) here.",
      "unclosed [ and ![ and < and ( at the end ["
    ]) {
      const text = `# T\n\n${opening}${tail}\n\n<!-- a -->kept <!-- b\n\n${opening}after\n`;
      expect(readmeOpening(text), tail).toBe(reference(text));
    }
    // Comments inside the paragraph that is returned: closed, spanning lines, nested openings, one left open.
    for (const middle of ["<!-- x -->", "<!-- a\nb -->", "<!-- <!-- x -->", "<!-->x-->", "<!-- open to the end"]) {
      const text = `# T\n\n${opening}${middle} and more text after it.\n`;
      expect(readmeOpening(text), middle).toBe(reference(text));
    }
    expect(readmeOpening(`# T\n\n${opening}<!-- x --> and more.\n`)).toBe(`${opening} and more.`.replace(/\s+/g, " ").trim());
  });

  it("reads 200 kB of openings with no end in linear time", () => {
    const words = "This extension adds a map view to resources. ";
    for (const [name, body] of Object.entries({
      comments: "<!--".repeat(50_000),
      images: words + "![".repeat(100_000),
      links: words + "[".repeat(199_999) + "]",
      linksNoParen: words + "[a]".repeat(66_000),
      linksNoClose: words + "[a](".repeat(50_000),
      tags: words + "<a".repeat(100_000)
    })) {
      const t0 = performance.now();
      readmeOpening(body);
      expect(performance.now() - t0, name).toBeLessThan(500);
    }
  });
});
