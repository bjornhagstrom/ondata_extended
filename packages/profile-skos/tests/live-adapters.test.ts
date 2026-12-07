/**
 * Known answers from the live services for the Skosmos and KB adapters (tests/smoke/adapters.json): a real engine with
 * the cases' allowlist, a real MCP client in memory, the real network. Runs only with SKOS_LIVE=1
 * (`npm run smoke:skos-adapters`), paced (SKOS_LIVE_PAUSE_MS, default 1500 ms between cases) so the services see a
 * few requests a second at most, with the engine's honest user agent. SKOS_LIVE_CASES=<text> runs only the cases whose
 * name contains it.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createEngine, createMcpServer, registerProfiles } from "@ondata-extended/core";
import type { InstanceEntry } from "@ondata-extended/profile-contract";
import { createSkosProfile, type VocabExt } from "../src/index.js";

const LIVE = process.env.SKOS_LIVE === "1";
const PAUSE_MS = Number(process.env.SKOS_LIVE_PAUSE_MS ?? 1500);
/** Only the cases whose name contains this text (SKOS_LIVE_CASES=sao). */
const ONLY = process.env.SKOS_LIVE_CASES?.toLowerCase();

interface Expect {
  isError?: boolean;
  textContains?: string;
  jsonPath?: string;
  equals?: unknown;
  containsId?: string;
  firstId?: string;
  idsEqual?: string[];
  length?: number;
  startsWith?: string;
}
interface Case { name: string; tool: string; args: Record<string, unknown>; expect: Expect }
const smoke = JSON.parse(readFileSync(join(import.meta.dirname, "smoke", "adapters.json"), "utf8")) as {
  vocabularies: InstanceEntry<VocabExt>[];
  allowedDomains: string;
  cases: Case[];
};

const at = (obj: unknown, path: string) => path.split(".").reduce<unknown>((o, k) => (o == null ? o : (o as Record<string, unknown>)[k]), obj);
const idsOf = (v: unknown) => (Array.isArray(v) ? v.map((x: { id?: unknown }) => x.id) : undefined);

/** What is wrong with a tool's answer for this case; null when it is the known answer. */
function problem(c: Case, text: string, isError: boolean): string | null {
  const e = c.expect;
  if (e.isError) {
    if (!isError) return "expected an error";
    return e.textContains && !text.includes(e.textContains) ? `error text lacks "${e.textContains}": ${text.slice(0, 200)}` : null;
  }
  if (isError) return `tool error: ${text.slice(0, 300)}`;
  const data = JSON.parse(text) as Record<string, unknown>;
  // vocab_scheme_info answers the scheme at the top level or under `scheme`.
  const v = at(data, e.jsonPath!) ?? (e.jsonPath!.startsWith("scheme.") ? at(data, e.jsonPath!.slice("scheme.".length)) : undefined);
  if ("equals" in e && v !== e.equals) return `${e.jsonPath} = ${JSON.stringify(v)}, expected ${JSON.stringify(e.equals)}`;
  if (e.containsId && !idsOf(v)?.includes(e.containsId)) return `${e.jsonPath} lacks ${e.containsId}: ${JSON.stringify(idsOf(v)?.slice(0, 20))}`;
  if (e.firstId && idsOf(v)?.[0] !== e.firstId) return `${e.jsonPath}[0] is ${JSON.stringify(idsOf(v)?.[0])}, expected ${e.firstId}`;
  if (e.idsEqual && JSON.stringify(idsOf(v)) !== JSON.stringify(e.idsEqual)) return `${e.jsonPath} ids ${JSON.stringify(idsOf(v))}, expected ${JSON.stringify(e.idsEqual)}`;
  if (e.length !== undefined && (!Array.isArray(v) || v.length !== e.length)) return `${e.jsonPath} has ${Array.isArray(v) ? v.length : "no"} items, expected ${e.length}`;
  if (e.startsWith && !(typeof v === "string" && v.startsWith(e.startsWith))) return `${e.jsonPath} = ${JSON.stringify(v)}, expected to start with ${e.startsWith}`;
  return null;
}

describe.skipIf(!LIVE)("the Skosmos and KB adapters against the live services", () => {
  it("gives the known answer for every case, in JSON and in Markdown", async () => {
    const engine = createEngine({ configPrefixes: ["VOCAB"], configSource: { VOCAB_ALLOWED_DOMAINS: smoke.allowedDomains }, cacheOrigin: "https://t.internal" });
    const server = createMcpServer({ name: "smoke", version: "0" });
    registerProfiles(server, [createSkosProfile({ vocabularies: smoke.vocabularies })], engine);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "smoke", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);

    const failures: string[] = [];
    const cases = ONLY ? smoke.cases.filter((c) => c.name.toLowerCase().includes(ONLY)) : smoke.cases;
    expect(cases.length).toBeGreaterThan(0);
    for (const [i, c] of cases.entries()) {
      if (i > 0) await new Promise((r) => setTimeout(r, PAUSE_MS));
      const format = c.expect.isError ? "markdown" : "json";
      const r = await client.callTool({ name: c.tool, arguments: { ...c.args, response_format: format } });
      const text = (r.content as { text: string }[])[0]?.text ?? "";
      let p = problem(c, text, r.isError === true);
      // The Markdown answer too, for every case that is not an error: it must render, not fail.
      if (!p && !c.expect.isError) {
        const md = await client.callTool({ name: c.tool, arguments: { ...c.args, response_format: "markdown" } });
        if (md.isError) p = `Markdown answer is an error: ${(md.content as { text: string }[])[0]?.text.slice(0, 200)}`;
      }
      console.log(`${p ? "FAIL" : "ok  "} ${c.name}${p ? `\n     ${p}` : ""}`);
      if (p) failures.push(`${c.name}: ${p}`);
    }
    expect(failures).toEqual([]);
  }, 300_000);
});
