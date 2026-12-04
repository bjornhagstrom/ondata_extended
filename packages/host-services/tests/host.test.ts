/**
 * The several-service Worker: five services from two real profiles (CKAN ecosystem and the TemaTres demo, public;
 * SKOS vocabulary Svada, the write test and the write demo, private) in one Worker, kept apart by path and by engine. The network is replaced by answers recorded from begrepp.hagstrom.nu (the SKOS
 * profile's fixtures); every request still passes the core's guards.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { __setDnsResolverForTests, serverInstructions } from "@ondata-extended/core";
import en from "../src/i18n/en.json";
import sv from "../src/i18n/sv.json";
import { DEMO, DEMO_VOCAB, ECOSYSTEM, SKRIVPROV, SKRIVPROV_VOCAB, SVADA, TEMATRES, VOCAB } from "../src/services.js";

const FIX = join(import.meta.dirname, "..", "..", "profile-skos", "tests", "fixtures", "tematres");
const recorded = new Map<string, { body: string; contentType: string }>();
for (const f of readdirSync(FIX).filter((n) => n.endsWith(".meta.json"))) {
  const meta = JSON.parse(readFileSync(join(FIX, f), "utf8")) as { url: string; contentType: string };
  recorded.set(meta.url, { body: readFileSync(join(FIX, f.replace(".meta.json", ".body")), "utf8"), contentType: meta.contentType });
}

// One answer recorded live from the lunfardo lexicon (TemaTres 4.0, web service 2.2), 2026-11-16.
recorded.set("https://terminologias.filo.uba.ar/apps/dicrodriguez/services.php?task=search&arg=chorro&output=json", {
  body: readFileSync(join(import.meta.dirname, "fixtures", "lunfardo-search-chorro.json"), "utf8"), contentType: "application/json"
});

// One answer recorded live from the project's own test instance (TemaTres 4.0, web service 2.2), 2026-11-17.
recorded.set("https://vocab.hagstrom.nu/unesco/services.php?task=search&arg=universal&output=json", {
  body: readFileSync(join(import.meta.dirname, "fixtures", "unesco-test-search-universal.json"), "utf8"), contentType: "application/json"
});

// The test instance's snapshot: 17 lines of its UNESCO dump (the SKOS profile's fixture), served where the dump lives.
const UNESCO_DUMP = "https://vocab.hagstrom.nu/dumps/unesco.ndjson";
const unescoDump = { body: readFileSync(join(import.meta.dirname, "..", "..", "profile-skos", "tests", "fixtures", "snapshot", "unesco-sample.ndjson"), "utf8"), contentType: "application/x-ndjson" };
recorded.set(UNESCO_DUMP, unescoDump);

const SVADA_DUMP = "https://begrepp.hagstrom.nu/dumps/svada.ndjson";
const SVADA_SCHEME = "https://begrepp.hagstrom.nu/services.php?task=fetchVocabularyData&output=json";
const isScheme = (u: string) => u.includes("task=fetchVocabularyData");
/** Requests for the answer itself, in order; the source line's scheme read (once an hour) is counted apart. */
const answerRequests = () => requested.filter((u) => !isScheme(u));
const schemeRequests = () => requested.filter(isScheme);

const SECRET = "k3P_9xQ-vR7tW2yZ5bN8mL4hJ6gF1dSa0cE"; // 35 characters
const SKRIVPROV_PATH = "w7Rt_2pQ-9xLm4Kd8vB3nY6hJ1gF5sA0zC"; // 34 characters
// Made up, and built so that no scanner needs an exception for these lines.
const DEMO_PATH = ["Dm4_xK8", "pQ2wR7tY5nB3vL9hJ6gF1sA0zE"].join("-"); // 34 characters
const ENV = { VOCAB_ALLOWED_DOMAINS: "begrepp.hagstrom.nu", ECOSYSTEM_ALLOWED_DOMAINS: "raw.githubusercontent.com", SERVICES_VOCAB_PATH: SECRET,
  TEMATRES_ALLOWED_DOMAINS: "vocabularyserver.com,terminologias.filo.uba.ar,vocab.hagstrom.nu",
  VOCAB_RATE_LIMIT_ENABLED: "false", ECOSYSTEM_RATE_LIMIT_ENABLED: "false", TEMATRES_RATE_LIMIT_ENABLED: "false",
  SERVICES_SKRIVPROV_PATH: SKRIVPROV_PATH, SKRIVPROV_ALLOWED_DOMAINS: "vocab.hagstrom.nu", SKRIVPROV_RATE_LIMIT_ENABLED: "false",
  SKRIVPROV_LOGIN_PASSWORD: "a-test-password-of-some-length", SKRIVPROV_LOGIN_SIGNING_SECRET: "s1gn1ng-s3cr3t_for-tests-only-0123456789",
  // Made up, and built so that no scanner needs an exception for this line.
  SKRIVPROV_WRITE_KEY: "9f8e7d6c".repeat(8),
  // The deployment's rate limiting binding for the write test's login; one that always lets through.
  SKRIVPROV_LOGIN_LIMITER: { limit: async (_: { key: string }) => ({ success: true }) },
  SERVICES_DEMO_PATH: DEMO_PATH, DEMO_ALLOWED_DOMAINS: "vocab.hagstrom.nu", DEMO_RATE_LIMIT_ENABLED: "false",
  DEMO_LOGIN_PASSWORD: ["another", "test", "password", "for", "the", "demo"].join("-"), DEMO_LOGIN_SIGNING_SECRET: ["d3m0", "s1gn1ng_for", "tests", "only", "9876543210"].join("-"),
  DEMO_WRITE_KEY: "0a1b2c3d".repeat(8),
  DEMO_LOGIN_LIMITER: { limit: async (_: { key: string }) => ({ success: true }) } };

let requested: string[] = [];
let startedAt: { url: string; at: number }[] = [];
beforeEach(() => {
  requested = [];
  startedAt = [];
  __setDnsResolverForTests(async () => [{ address: "93.184.216.34", family: 4 }]);
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    requested.push(url);
    startedAt.push({ url, at: Date.now() });
    const hit = recorded.get(url);
    if (!hit) return new Response(`no fixture for ${url}`, { status: 599 });
    return new Response(hit.body, { status: 200, headers: { "content-type": hit.contentType } });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  __setDnsResolverForTests(null);
});

/** A fresh Worker module, so each test gets new engines (the engines live per isolate). */
const worker = async () => { vi.resetModules(); return (await import("../src/worker.js")).default as { fetch(r: Request, env: Record<string, unknown>): Promise<Response> }; };
const post = (path: string, body: unknown) => new Request(`https://s.example${path}`, {
  method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body)
});
const call = async (w: Awaited<ReturnType<typeof worker>>, path: string, name: string, args: Record<string, unknown>) => {
  const body = await (await w.fetch(post(path, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), ENV)).json() as
    { result: { isError?: boolean; content: { text: string }[] } };
  return { text: body.result.content[0].text, isError: body.result.isError === true };
};
const tools = async (w: Awaited<ReturnType<typeof worker>>, path: string) =>
  ((await (await w.fetch(post(path, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), ENV)).json()) as { result: { tools: { name: string }[] } })
    .result.tools.map((t) => t.name).sort();

describe("two profiles in one Worker", () => {
  it("each path lists only its own service's tools", async () => {
    const w = await worker();
    expect(await tools(w, "/ecosystem/mcp")).toEqual(ECOSYSTEM.profile.tools.map((t) => t.name).sort());
    expect(await tools(w, `/${SECRET}/mcp`)).toEqual(VOCAB.profile.tools.map((t) => t.name).sort());
    for (const name of await tools(w, "/ecosystem/mcp")) expect(name.startsWith("ecosystem_")).toBe(true);
    for (const name of await tools(w, `/${SECRET}/mcp`)) expect(name.startsWith("vocab_")).toBe(true);
  });

  it("both services answer in the same isolate: a vocabulary search over the network, an extension search from the index", async () => {
    const w = await worker();
    const vocab = await call(w, `/${SECRET}/mcp`, "vocab_search_concepts", { query: "data" });
    expect(vocab.isError).toBe(false);
    // Svada's snapshot has no recording here, so the search goes to the live service after asking for it; the source
    // line reads the scheme alongside, counted apart.
    expect(answerRequests()).toEqual([SVADA_DUMP, "https://begrepp.hagstrom.nu/services.php?task=search&arg=data&output=json"]);
    expect(schemeRequests()).toEqual([SVADA_SCHEME]);
    const eco = await call(w, "/ecosystem/mcp", "ecosystem_search_extensions", { query: "harvest dcat", limit: 3 });
    expect(eco.text).toContain("ckan/ckanext-dcat");
    expect(requested).toHaveLength(3); // the ecosystem search made no request
  });

  it("answers Svada from its snapshot on begrepp.hagstrom.nu when there is one", async () => {
    recorded.set(SVADA_DUMP, { body: JSON.stringify({ uri: "https://begrepp.hagstrom.nu/skos/77", prefLabel: { sv: "Dataförmedlare" }, topConceptOf: ["https://begrepp.hagstrom.nu/"] }), contentType: "application/x-ndjson" });
    try {
      const w = await worker();
      const r = await call(w, `/${SECRET}/mcp`, "vocab_search_concepts", { query: "förmedl" });
      expect(r.text).toContain("Dataförmedlare (id `77`)");
      // The answer from the snapshot; only the source line's scheme read goes live.
      expect(answerRequests()).toEqual([SVADA_DUMP]);
      expect(schemeRequests()).toEqual([SVADA_SCHEME]);
    } finally {
      recorded.delete(SVADA_DUMP);
    }
  });

  it("keeps the allowed hosts apart: the vocabulary service may not reach a host only the ecosystem service may", async () => {
    const w = await worker();
    const r = await call(w, `/${SECRET}/mcp`, "vocab_search_concepts", { query: "data", vocab: "https://raw.githubusercontent.com/x/y/" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('Domain "raw.githubusercontent.com" is not in the allowed list (VOCAB_ALLOWED_DOMAINS)');
    expect(requested).toEqual([]);
  });

  it("calling one service's tool on the other's path is an unknown tool", async () => {
    const w = await worker();
    const body = await (await w.fetch(post("/ecosystem/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "vocab_search_concepts", arguments: { query: "data" } } }), ENV)).text();
    expect(body).toMatch(/not found|unknown/i);
    expect(requested).toEqual([]);
  });
});

describe("the TemaTres demo service", () => {
  it("reads the UNESCO Thesaurus by default and names its known vocabularies in the vocab argument", async () => {
    const w = await worker();
    const list = (await (await w.fetch(post("/tematres/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), ENV)).json()) as
      { result: { tools: { name: string; inputSchema: { properties: Record<string, { description?: string }> } }[] } };
    const desc = list.result.tools.find((t) => t.name === "vocab_search_concepts")!.inputSchema.properties.vocab.description!;
    expect(desc).toContain("'unesco' (UNESCO Thesaurus (English))");
    expect(desc).toContain("'iso25964'");
    expect(desc).not.toContain("svada");
    await call(w, "/tematres/mcp", "vocab_search_concepts", { query: "libraries" });
    expect(requested.length).toBeGreaterThan(0);
    for (const url of requested) expect(url.startsWith("https://vocabularyserver.com/unesco/en/"), url).toBe(true);
  });

  it("names the lunfardo lexicon on terminologias.filo.uba.ar and keeps UNESCO the default", async () => {
    const w = await worker();
    const list = (await (await w.fetch(post("/tematres/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), ENV)).json()) as
      { result: { tools: { name: string; inputSchema: { properties: Record<string, { description?: string }> } }[] } };
    const desc = list.result.tools.find((t) => t.name === "vocab_search_concepts")!.inputSchema.properties.vocab.description!;
    expect(desc).toContain("'lunfardo' (Lexicón de 12.500 voces");
    expect(desc.indexOf("'unesco'")).toBeLessThan(desc.indexOf("'lunfardo'"));
    const found = await call(w, "/tematres/mcp", "vocab_search_concepts", { query: "chorro", vocab: "lunfardo" });
    expect(found.isError).toBe(false);
    expect(found.text).toContain("chorro (id `2753`)");
    expect(found.text).toContain("cachorro (id `2384`)");
    expect(requested.length).toBeGreaterThan(0);
    for (const url of requested) expect(url.startsWith("https://terminologias.filo.uba.ar/apps/dicrodriguez/"), url).toBe(true);
  });

  it("names the UNESCO test copy on vocab.hagstrom.nu after the lexicon, and answers from its snapshot", async () => {
    const w = await worker();
    const list = (await (await w.fetch(post("/tematres/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), ENV)).json()) as
      { result: { tools: { name: string; inputSchema: { properties: Record<string, { description?: string }> } }[] } };
    const desc = list.result.tools.find((t) => t.name === "vocab_search_concepts")!.inputSchema.properties.vocab.description!;
    expect(desc).toContain("'unesco-test' (UNESCO Thesaurus (English), test copy on vocab.hagstrom.nu)");
    expect(desc.indexOf("'lunfardo'")).toBeLessThan(desc.indexOf("'unesco-test'"));
    const found = await call(w, "/tematres/mcp", "vocab_search_concepts", { query: "universal", vocab: "unesco-test" });
    expect(found.isError).toBe(false);
    expect(found.text).toContain("Universal education (id `5`)");
    const asJson = JSON.parse((await call(w, "/tematres/mcp", "vocab_search_concepts", { query: "universal", vocab: "unesco-test", response_format: "json" })).text) as
      { concepts: { id: string; uri: string }[] };
    // The instance's own URI form, as its SKOS export writes it (hasTopConcept .../unesco/skos/1, checked 2026-11-17).
    expect(asJson.concepts.find((c) => c.id === "5")?.uri).toBe("https://vocab.hagstrom.nu/unesco/skos/5");
    // One request for the snapshot and one for the source line's scheme read, none for the second call.
    expect(answerRequests()).toEqual([UNESCO_DUMP]);
    expect(schemeRequests()).toEqual(["https://vocab.hagstrom.nu/unesco/services.php?task=fetchVocabularyData&output=json"]);
  });

  it("reads the UNESCO test copy live, only from its base, while its snapshot cannot be had", async () => {
    recorded.delete(UNESCO_DUMP);
    try {
      const w = await worker();
      const found = await call(w, "/tematres/mcp", "vocab_search_concepts", { query: "universal", vocab: "unesco-test" });
      expect(found.isError).toBe(false);
      expect(found.text).toContain("Universal education (id `5`)");
      expect(found.text).toContain("Internet universality (id `4819`)");
      expect(answerRequests()[0]).toBe(UNESCO_DUMP);
      expect(answerRequests().length).toBeGreaterThan(1);
      for (const url of requested.filter((u) => u !== UNESCO_DUMP)) expect(url.startsWith("https://vocab.hagstrom.nu/unesco/"), url).toBe(true);
    } finally {
      recorded.set(UNESCO_DUMP, unescoDump);
    }
  });

  it("spaces requests to terminologias.filo.uba.ar at least 500 ms apart, and leaves vocabularyserver.com unthrottled", async () => {
    expect(TEMATRES.profile.hostPolicies).toEqual({ "terminologias.filo.uba.ar": { minIntervalMs: 500, maxQueueMs: 30_000 } });
    const w = await worker();
    await Promise.all([
      call(w, "/tematres/mcp", "vocab_search_concepts", { query: "chorro", vocab: "lunfardo" }),
      call(w, "/tematres/mcp", "vocab_search_concepts", { query: "merengue", vocab: "lunfardo" })
    ]);
    const uba = startedAt.filter((s) => s.url.startsWith("https://terminologias.filo.uba.ar/")).map((s) => s.at);
    expect(uba.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < uba.length; i++) expect(uba[i] - uba[i - 1]).toBeGreaterThanOrEqual(450);
    startedAt = [];
    await Promise.all([
      call(w, "/tematres/mcp", "vocab_search_concepts", { query: "libraries" }),
      call(w, "/tematres/mcp", "vocab_search_concepts", { query: "archives" })
    ]);
    const vs = startedAt.filter((s) => s.url.startsWith("https://vocabularyserver.com/")).map((s) => s.at);
    expect(vs.length).toBeGreaterThanOrEqual(2);
    expect(vs[1] - vs[0]).toBeLessThan(300);
  }, 20_000);

  it("is kept apart from the Svada service both ways", async () => {
    const w = await worker();
    const fromVocab = await call(w, `/${SECRET}/mcp`, "vocab_search_concepts", { query: "libraries", vocab: "https://vocabularyserver.com/unesco/en/" });
    expect(fromVocab.text).toContain("not in the allowed list (VOCAB_ALLOWED_DOMAINS)");
    const fromDemo = await call(w, "/tematres/mcp", "vocab_search_concepts", { query: "data", vocab: "https://begrepp.hagstrom.nu/" });
    expect(fromDemo.text).toContain("not in the allowed list (TEMATRES_ALLOWED_DOMAINS)");
    const svadaId = await call(w, "/tematres/mcp", "vocab_search_concepts", { query: "data", vocab: "svada" });
    expect(svadaId.isError).toBe(true);
    expect(requested).toEqual([]);
    // The demo's refused call to Svada's base URL leaves Svada's own source untouched (each service keeps its own
    // memory of sources, pinned in profile-skos's tests; here the whole Worker is checked).
    const svada = JSON.parse((await call(w, `/${SECRET}/mcp`, "vocab_search_concepts", { query: "data", response_format: "json" })).text) as { source: { title: string; creator?: string } };
    expect(svada.source).toMatchObject({ title: "Svada - termer och begrepp", creator: "Testredaktion" });
  });
});

describe("server instructions", () => {
  it("each service sends its own: the demo names UNESCO, the Svada service names Svada, the ecosystem service none", async () => {
    const w = await worker();
    const init = async (path: string) => ((await (await w.fetch(post(path, { jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }), ENV)).json()) as
      { result: { instructions?: string } }).result.instructions;
    const demo = await init("/tematres/mcp");
    expect(demo).toContain("'unesco' (UNESCO Thesaurus (English))");
    expect(demo).toContain("vocabularyserver.com");
    expect(demo).not.toMatch(/svada/i);
    const vocab = await init(`/${SECRET}/mcp`);
    expect(vocab).toContain("'svada'");
    expect(vocab).toContain("for the SVADA project");
    expect(vocab).not.toMatch(/unesco/i);
    expect(await init("/ecosystem/mcp")).toBeUndefined();
  });
});

describe("visibility", () => {
  it("GET / and /health name the two public services (ecosystem, TemaTres demo) and nothing of the private one", async () => {
    const w = await worker();
    const page = await (await w.fetch(new Request("https://s.example/"), ENV)).text();
    const health = await (await w.fetch(new Request("https://s.example/health"), ENV)).text();
    expect(page).toContain("https://s.example/ecosystem/mcp");
    expect(page).toContain("<code>ecosystem_search_extensions</code>");
    expect(JSON.parse(health)).toEqual({ status: "ok", runtime: "cloudflare-workers", services: [{ id: "ecosystem", endpoint: "/ecosystem/mcp" }, { id: "tematres", endpoint: "/tematres/mcp" }] });
    expect(page).toContain("https://s.example/tematres/mcp");
    expect(page).toContain(en.tematresTitle);
    for (const text of [page, health]) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toMatch(/svada|begrepp|skrivprov/i);
      expect(text).not.toContain(SKRIVPROV_PATH);
      expect(text).not.toContain(DEMO_PATH);
      expect(text).not.toMatch(/write demo|vocab\.hagstrom\.nu\/demo/i);
    }
  });

  it("without the secret the vocabulary service is off and the ecosystem service still answers", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const w = await worker();
    const env = { ...ENV, SERVICES_VOCAB_PATH: "" };
    expect((await w.fetch(post(`/${SECRET}/mcp`, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), env)).status).toBe(404);
    expect((await w.fetch(post("/ecosystem/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), env)).status).toBe(200);
  });

  it("logs a call with the service id and never the secret path", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const w = await worker();
    await call(w, `/${SECRET}/mcp`, "vocab_search_concepts", { query: "data" });
    const lines = log.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
    expect(lines).toContain('"service":"vocab"');
    expect(lines).toContain('"query":"data"');
    expect(lines).not.toContain(SECRET);
  });
});

describe("landing page", () => {
  it("has the same keys in en and sv, and is Swedish for ?lang=sv", async () => {
    expect(Object.keys(sv).sort()).toEqual(Object.keys(en).sort());
    const w = await worker();
    const page = await (await w.fetch(new Request("https://s.example/?lang=sv"), ENV)).text();
    expect(page).toContain(`<html lang="sv">`);
    expect(page).toContain(sv.limits);
  });
});

describe("Svada's own note types", () => {
  it("declares its change notes (CH) as skos:changeNote, as its SKOS export writes them", () => {
    expect(SVADA[0].ext.noteTypes).toEqual({ CH: "changeNote" });
  });
});

describe("the write test (skrivprov)", () => {
  const mcp = `/${SKRIVPROV_PATH}/mcp`;
  const list = () => post(mcp, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

  it("lets no MCP request in without an access token, and points the client to the login", async () => {
    const w = await worker();
    const res = await w.fetch(list(), ENV);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`https://s.example/.well-known/oauth-protected-resource/${SKRIVPROV_PATH}/mcp`);
    const meta = await (await w.fetch(new Request(`https://s.example/.well-known/oauth-protected-resource/${SKRIVPROV_PATH}/mcp`), ENV)).json() as { resource: string };
    expect(meta.resource).toBe(`https://s.example${mcp}`);
    expect(requested).toEqual([]);
  });

  it("is off, like an unknown path, without any one of its secrets", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const missing of ["SERVICES_SKRIVPROV_PATH", "SKRIVPROV_LOGIN_PASSWORD", "SKRIVPROV_LOGIN_SIGNING_SECRET", "SKRIVPROV_LOGIN_LIMITER"]) {
      const w = await worker();
      expect((await w.fetch(list(), { ...ENV, [missing]: "" })).status, missing).toBe(404);
    }
  });

  it("registers clients only for claude.ai and this computer, and shows its login page in Swedish for ?lang=sv", async () => {
    const w = await worker();
    const register = (uri: string) => w.fetch(new Request(`https://s.example/${SKRIVPROV_PATH}/register`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [uri], token_endpoint_auth_method: "none" })
    }), ENV);
    expect((await register("https://claude.ai/api/mcp/auth_callback")).status).toBe(201);
    expect((await register("http://localhost:33418/callback")).status).toBe(201);
    expect((await register("https://evil.example/callback")).status).toBe(400);
    const client = await (await register("https://claude.ai/api/mcp/auth_callback")).json() as { client_id: string };
    const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", state: "s", lang: "sv" });
    const page = await (await w.fetch(new Request(`https://s.example/${SKRIVPROV_PATH}/authorize?${q}`), ENV)).text();
    expect(page).toContain(`lang="sv"`);
    expect(page).toContain(sv.loginTitle);
    expect(page).toContain("claude.ai");
    expect(page).not.toContain(ENV.SKRIVPROV_LOGIN_PASSWORD);
    q.delete("lang");
    const english = await (await w.fetch(new Request(`https://s.example/${SKRIVPROV_PATH}/authorize?${q}`), ENV)).text();
    expect(english).toContain(`lang="en"`);
    expect(english).toContain(en.loginTitle);
    const asked = await (await w.fetch(new Request(`https://s.example/${SKRIVPROV_PATH}/authorize?${q}`, { headers: { "accept-language": "sv-SE,sv;q=0.9" } }), ENV)).text();
    expect(asked).toContain(sv.loginTitle);
  });

  it("limits password attempts with the deployment's binding, and says so in the person's language", async () => {
    const w = await worker();
    const keys: string[] = [];
    const env = { ...ENV, SKRIVPROV_LOGIN_LIMITER: { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: false }; } } };
    const reg = await w.fetch(new Request(`https://s.example/${SKRIVPROV_PATH}/register`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none" })
    }), env);
    const { client_id } = await reg.json() as { client_id: string };
    const body = new URLSearchParams({ response_type: "code", client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", state: "s", password: ENV.SKRIVPROV_LOGIN_PASSWORD });
    const res = await w.fetch(new Request(`https://s.example/${SKRIVPROV_PATH}/authorize`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "CF-Connecting-IP": "198.51.100.4", "accept-language": "sv-SE,sv;q=0.9" }, body
    }), env);
    expect(res.status).toBe(429);
    expect(await res.text()).toContain(sv.loginTooMany);
    expect(keys).toEqual(["skrivprov:198.51.100.4"]);
    expect(en.loginTooMany).toMatch(/wait a minute/i);
  });

  it("is, with the write demo, the only service with the change tools, for skrivprov only, with its key under the SKRIVPROV prefix", () => {
    const names = (setup: typeof VOCAB) => setup.profile.tools.map((t) => t.name);
    expect(names(SKRIVPROV)).toEqual(expect.arrayContaining(["vocab_propose_changes", "vocab_apply_changes", "vocab_change_status", "vocab_get_concept"]));
    for (const other of [VOCAB, TEMATRES, ECOSYSTEM]) expect(names(other).filter((n) => /change/.test(n)), other.id).toEqual([]);
    expect(names(DEMO)).toEqual(names(SKRIVPROV));
    expect(SKRIVPROV.configPrefix).toBe("SKRIVPROV");
    expect(SKRIVPROV_VOCAB.map((v) => v.id)).toEqual(["skrivprov"]);
    expect(SKRIVPROV_VOCAB[0].ext.write).toEqual({ url: "https://vocab.hagstrom.nu/skrivprov/write.php", keySetting: "WRITE_KEY" });
    expect(SKRIVPROV_VOCAB[0].ext.snapshotUrl).toBeUndefined();
  });
});

describe("the write demo", () => {
  const mcp = `/${DEMO_PATH}/mcp`;
  const list = () => post(mcp, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const register = (w: Awaited<ReturnType<typeof worker>>, path: string, env: Record<string, unknown> = ENV) => w.fetch(new Request(`https://s.example/${path}/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none" })
  }), env as typeof ENV);

  it("lets no MCP request in without an access token, and points the client to its own login", async () => {
    const w = await worker();
    const res = await w.fetch(list(), ENV);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`https://s.example/.well-known/oauth-protected-resource/${DEMO_PATH}/mcp`);
    expect(requested).toEqual([]);
  });

  it("is off, like an unknown path, without any one of its own secrets, and the write test is not", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const missing of ["SERVICES_DEMO_PATH", "DEMO_LOGIN_PASSWORD", "DEMO_LOGIN_SIGNING_SECRET", "DEMO_LOGIN_LIMITER"]) {
      const w = await worker();
      expect((await w.fetch(list(), { ...ENV, [missing]: "" })).status, missing).toBe(404);
      expect((await w.fetch(post(`/${SKRIVPROV_PATH}/mcp`, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), { ...ENV, [missing]: "" })).status, missing).toBe(401);
    }
  });

  it("shows its own login page, in English by default and in Swedish when asked, and never the write test's", async () => {
    const w = await worker();
    const { client_id } = await (await register(w, DEMO_PATH)).json() as { client_id: string };
    const q = new URLSearchParams({ response_type: "code", client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", state: "s" });
    const english = await (await w.fetch(new Request(`https://s.example/${DEMO_PATH}/authorize?${q}`), ENV)).text();
    expect(english).toContain(en.demoLoginTitle);
    expect(english).toContain(en.demoLoginIntro);
    expect(english).not.toMatch(/skrivprov|write test/i);
    expect(english).not.toContain(ENV.DEMO_LOGIN_PASSWORD);
    const swedish = await (await w.fetch(new Request(`https://s.example/${DEMO_PATH}/authorize?${q}&lang=sv`), ENV)).text();
    expect(swedish).toContain(sv.demoLoginTitle);
  });

  it("does not take a client registered with the write test, nor the write test's password", async () => {
    const w = await worker();
    const { client_id } = await (await register(w, SKRIVPROV_PATH)).json() as { client_id: string };
    const q = new URLSearchParams({ response_type: "code", client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", state: "s" });
    const page = await (await w.fetch(new Request(`https://s.example/${DEMO_PATH}/authorize?${q}`), ENV)).text();
    expect(page).toContain(en.loginBadRequest);
    const own = await (await register(w, DEMO_PATH)).json() as { client_id: string };
    const body = new URLSearchParams({ response_type: "code", client_id: own.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", state: "s", password: ENV.SKRIVPROV_LOGIN_PASSWORD });
    const res = await w.fetch(new Request(`https://s.example/${DEMO_PATH}/authorize`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }), ENV);
    expect(res.status).not.toBe(302);
    expect(await res.text()).toContain(en.loginWrong);
  });

  it("registers clients only for claude.ai and this computer", async () => {
    const w = await worker();
    const at = (uri: string) => w.fetch(new Request(`https://s.example/${DEMO_PATH}/register`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [uri], token_endpoint_auth_method: "none" })
    }), ENV);
    expect((await at("https://claude.ai/api/mcp/auth_callback")).status).toBe(201);
    expect((await at("http://127.0.0.1:33418/callback")).status).toBe(201);
    expect((await at("https://evil.example/callback")).status).toBe(400);
  });

  it("tells the model what the vocabulary is and how to suggest a term for review", () => {
    const text = serverInstructions([DEMO.profile]) ?? "";
    expect(text).toContain("'demo' (UNESCO Thesaurus (demo))");
    expect(text).toContain("copy of the UNESCO Thesaurus");
    expect(text).toContain("propose it as a candidate (proposeConcept)");
    expect(text).not.toMatch(/svada|skrivprov/i);
  });

  it("counts password attempts on its own limiter", async () => {
    const w = await worker();
    const keys: string[] = [];
    const env = { ...ENV, DEMO_LOGIN_LIMITER: { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: false }; } } };
    const { client_id } = await (await register(w, DEMO_PATH, env)).json() as { client_id: string };
    const body = new URLSearchParams({ response_type: "code", client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", state: "s", password: ENV.DEMO_LOGIN_PASSWORD });
    const res = await w.fetch(new Request(`https://s.example/${DEMO_PATH}/authorize`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "CF-Connecting-IP": "198.51.100.4" }, body
    }), env);
    expect(res.status).toBe(429);
    expect(keys).toEqual(["demo:198.51.100.4"]);
  });

  it("offers the change tools for the demo vocabulary only, read live, with its key under the DEMO prefix", () => {
    expect(DEMO.configPrefix).toBe("DEMO");
    expect(DEMO_VOCAB.map((v) => v.id)).toEqual(["demo"]);
    expect(DEMO_VOCAB[0].baseUrl).toBe("https://vocab.hagstrom.nu/demo/");
    expect(DEMO_VOCAB[0].ext.write).toEqual({ url: "https://vocab.hagstrom.nu/demo/write.php", keySetting: "WRITE_KEY" });
    expect(DEMO_VOCAB[0].ext.snapshotUrl).toBeUndefined();
    expect(DEMO.profile.tools.find((t) => t.name === "vocab_propose_changes")).toBeDefined();
  });
});
