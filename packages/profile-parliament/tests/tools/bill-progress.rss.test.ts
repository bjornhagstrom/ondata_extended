/**
 * Ported from ondata/italianparliament-mcp src/tools/bill-progress.rss.test.ts at a8384ff (#121, MIT, see NOTICE.md;
 * P15). Reach: `cameraSenatoRssUrl` and the injected query take the engine context first, so the options are the
 * third argument of the call instead of the second. Expectations unchanged.
 */
import { describe, it, expect } from "vitest";
import type { EngineContext } from "@ondata-extended/profile-contract";
import { cameraSenatoRssUrl, CAMERA_RSS_LOOKUP_OPTS } from "../../src/tools/bill-progress.js";
import type { snQuery } from "../../src/core/client.js";
import { billProgressTool } from "../../src/tools/bill-progress.js";
import { recordedExchanges, testContext } from "../helpers.js";
import { replayingFetch, unusedExchanges } from "../parity/replay.js";

const ctx = {} as EngineContext;

// Deterministico, zero rete: la query al Senato è iniettata (come in
// withSenatoLaw). Protegge il contratto del lookup facoltativo del feed
// (#121, review PR #122): un tentativo, timeout breve, e vuoto (non
// eccezione) quando il Senato non risponde.
const fake = (impl: () => Promise<unknown>) => {
  const calls: unknown[][] = [];
  const fn = ((...args: unknown[]) => {
    calls.push(args);
    return impl();
  }) as unknown as typeof snQuery;
  return { fn, calls };
};

const bindings = (uris: string[]) => ({
  head: { vars: ["a"] },
  results: { bindings: uris.map((u) => ({ a: { type: "uri", value: u } })) },
});

describe("cameraSenatoRssUrl", () => {
  it("una sola fase C.<n> → feed del DDL Senato", async () => {
    const q = fake(async () => bindings(["http://dati.senato.it/ddl/59741"]));
    await expect(cameraSenatoRssUrl(ctx, "19", "2715", q.fn)).resolves.toBe(
      "https://www.senato.it/feed-rss/documenti/ddl/rss/59741/19",
    );
  });

  it("interroga il Senato con un solo tentativo e timeout breve", async () => {
    const q = fake(async () => bindings([]));
    await cameraSenatoRssUrl(ctx, "19", "2715", q.fn);
    expect(q.calls).toHaveLength(1);
    expect(q.calls[0][2]).toEqual(CAMERA_RSS_LOOKUP_OPTS);
    expect(CAMERA_RSS_LOOKUP_OPTS.maxRetries).toBe(1);
    expect(CAMERA_RSS_LOOKUP_OPTS.timeoutMs).toBeLessThanOrEqual(10_000);
  });

  it("Senato che non risponde → stringa vuota, nessuna eccezione", async () => {
    const q = fake(async () => {
      throw new Error("SPARQL request failed after 1 attempts");
    });
    await expect(cameraSenatoRssUrl(ctx, "19", "2715", q.fn)).resolves.toBe("");
  });

  it("fase assente o ambigua → stringa vuota", async () => {
    await expect(
      cameraSenatoRssUrl(ctx, "19", "2715", fake(async () => bindings([])).fn),
    ).resolves.toBe("");
    await expect(
      cameraSenatoRssUrl(
        ctx,
        "19",
        "2715",
        fake(async () =>
          bindings(["http://dati.senato.it/ddl/1", "http://dati.senato.it/ddl/2"]),
        ).fn,
      ),
    ).resolves.toBe("");
  });
});

// New here (not in the original, whose tests of the rows hit the live Senato): the Camera timeline's rows carry the
// feed the lookup found, every row the same. The recording at fd46810 answers everything else; the lookup, made only
// after it, is answered here with one Senato DDL.
describe("bill-progress on a Camera act", () => {
  it("puts the Senato feed of the act's C.<n> phase on every row", async () => {
    const exchanges = recordedExchanges("bill-progress-camera-703");
    const misses: string[] = [];
    const keys: string[] = [];
    const replay = replayingFetch(exchanges, misses, keys);
    const lookups: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const text = decodeURIComponent(String(input).replace(/\+/g, " ")) + (typeof init?.body === "string" ? decodeURIComponent(init.body.replace(/\+/g, " ")) : "");
      if (text.includes("osr:numeroFase ?nf ; osr:ramo ?r")) {
        lookups.push(text);
        return new Response(JSON.stringify(bindings(["http://dati.senato.it/ddl/57001"])), { headers: { "content-type": "application/sparql-results+json" } });
      }
      return replay(input, init);
    }) as typeof fetch;
    try {
      const result = await billProgressTool.execute({ uri: "http://dati.camera.it/ocd/attocamera.rdf/ac19_703", limit: 100, offset: 0 } as never, testContext());
      expect([...misses, ...unusedExchanges(exchanges, keys)]).toEqual([]);
      expect(lookups).toHaveLength(1);
      expect(lookups[0]).toContain('FILTER(STR(?nf) = "703" && STR(?r) = "C")');
      expect(lookups[0]).toContain("osr:legislatura 19");
      expect(result.rows.length).toBeGreaterThan(0);
      for (const r of result.rows) expect(r.rss_url).toBe("https://www.senato.it/feed-rss/documenti/ddl/rss/57001/19");
    } finally {
      globalThis.fetch = realFetch;
    }
  }, 30000);
});
