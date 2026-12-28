# Decisions

Dated record of why things are the way they are. Owner: Björn Hagström.

## 2026-11-09: project start

- **Repository**: private and local to begin with; working name `ondata_extended` (the directory name). No remote,
  no npm publishing, no hosted deployment until decided. Names may change later.
- **Language**: everything in English (code, comments, commits, docs, review material). User-facing GUI text
  (landing page and similar) goes through language files, `en` and `sv`.
- **AI disclosure**: AI assistance is disclosed in this repository (commit trailers, PR texts) and in anything sent
  upstream to ondata, in line with ondata's `CONTRIBUTING.md` ("AI-Assisted Contributions").
- **SDK**: `@modelcontextprotocol/sdk` 1.x (1.32.2), wrapped inside core so that a later move to v2
  (`@modelcontextprotocol/server`) is a core-only change.
- **SKOS profile tool prefix**: `vocab_`.
- **MVP tool set**: chosen by us for now; every tool name and argument is reviewed and decided before anything is
  sent to ondata.
- **Live smoke tests** (CKAN portals): nightly and before release, not on every change.
- **Smoke target for SKOS**: begrepp.hagstrom.nu. Its content will change, but only slightly; smoke cases name
  stable concepts (2, 10, 36).
- **Hosting**: deferred. Work is local (stdio, local Node HTTP, `wrangler dev` to prove Workers compatibility).
- **License**: derivative of ondata/ckan-mcp-server (MIT, copyright onData association); MIT LICENSE and NOTICE
  with attribution from the first commit.

## 2026-11-09: test rule

Tests must be at least as comprehensive as ondata's today and cover new code and features; new code may create the
need for new or changed tests. Three principles: (1) how a test reaches the code may change; (2) expectations,
fixtures and smoke cases for existing behaviour are not weakened, and any deliberate change is logged with its
reason; (3) black-box parity for every CKAN tool against ondata at `09e8cdc`. Details and the deviation list:
`docs/test-parity.md`.

## 2026-11-09: core design (step 3)

- **Layout**: npm workspaces. `packages/profile-contract` (types only), `packages/core` (engine; Node-only
  transports under the `./node` export), `packages/profile-skos`. Profiles import the contract and the core, never
  each other. `scripts/check-boundaries.mjs` enforces it, plus "no backend words in the core" and "no static Node
  imports outside `core/src/node`". `scripts/check-worker-bundle.mjs` proves the Workers bundle still builds.
- **Config prefixes instead of fixed names**: a setting has an unprefixed name (`ALLOWED_DOMAINS`); each deployment
  lists its prefixes in lookup order. The CKAN deployment will use `["CKAN"]` (identical names for users), the
  vocabulary deployment its own. Messages name the primary variable.
- **One HTTP path (fetch) on Node and Workers.** ondata used axios on Node; on Node the fetch path gets the same DNS
  pinning through the undici dispatcher, so axios is not needed in the core. Consequence: ondata tests that mock
  axios will be re-reached through a fake `ctx.http` or a local server when the CKAN profile is ported (principle 1).
- **`request` never throws on an HTTP status**; the profile interprets status and envelope. `json` is a convenience
  that throws `HttpStatusError`/`TransportError`. The core never echoes an upstream body in a message (GHSA-6f9w).
- **The private-host exemption is per request** (deviation D1 in `docs/test-parity.md`). Found by a new test: the
  strict path could reach a listed private IP literal, because Node skips the DNS lookup for literals.
- **Size cap on decompressed bytes while streaming** (D2).
- **Per-call telemetry is keyed by McpServer instance** (generalized from ondata's search telemetry), which also
  replaces ondata's module-global "last cache hit".
- **Registration checks**: unique tool names across profiles, the profile prefix (unless a tool is `shared`), and
  that every tool a prompt names exists (would have caught ondata's `ckan_resource_show` reference).
- **TemaTres: JSON from `services.php` only**, parsed with document order kept (integer-like keys would otherwise be
  reordered by `JSON.parse`); recorded answers from begrepp.hagstrom.nu are the fixtures.

## 2026-11-09: SKOS profile MVP (step 4)

- **Eight tools**: `vocab_search_concepts`, `vocab_get_concept`, `vocab_broader`, `vocab_narrower`, `vocab_related`,
  `vocab_top_concepts`, `vocab_suggest`, `vocab_scheme_info`. All read-only; `response_format` markdown|json; a
  concept by local id or concept URI; `vocab` optional (known id or service base URL). Names are provisional until
  decided before anything goes to ondata.
- **TemaTres adapter**: a concept is seven parallel cached calls (`fetchTerm`, `fetchDirectTerms`, `fetchDown`,
  `fetchNotes`, `fetchUp`, `fetchTargetTerms`, `fetchURI`) plus the cached scheme data; an unknown id is "not
  found" even if the other calls fail. Notes: HTML → text, fenced as untrusted; TemaTres private notes (`NP`) are
  never shown; the vocabulary's admin e-mail is not repeated. Quirks found on the way are in
  `docs/tematres-api-derisking.md`.
- **Deployment package** `packages/host-vocab`: stdio binary `vocab-mcp-server`, Node HTTP (`TRANSPORT=http`), Worker
  entry with `/`, `/health`, `/mcp`; landing page and health counts generated from the profile; GUI text in
  `src/i18n/{en,sv}.json`. Config prefixes `VOCAB_*`, then `ENGINE_*`. `wrangler.toml` is for local `wrangler dev`
  only.
- **Proof**: `npm run smoke:vocab` (10 known-answer cases against begrepp.hagstrom.nu, run 2026-11-09: 10/10);
  profile tests end to end through a real MCP client with recorded answers; `evals/skos/` holds 16 tool-selection
  cases, with no automated runner yet (needs an API key: owner's decision).
- **Known limit**: JSON truncation shrinks only top-level arrays, so a huge concept (thousands of narrower terms)
  is cut by the generic fallback rather than by shrinking `concept.narrower`. Fine for the test vocabulary; revisit
  with nested shrink paths in the contract if a real vocabulary needs it. Changed 2026-11-19: see "one concept in JSON is cut
  inside the concept".

## 2026-11-09: reviewer model

`mcp-reviewer` runs on `fable` (Björn's decision), not on the author's model (`opus`).

## 2026-11-09: Node versions

Tested by running the full suite (278 tests) and a standalone dispatcher check on Node 20.18.1, 20.20.2, 22.23.4 and
24.15.0: all green. Node 20/22 bundle undici 6; their `fetch` drives our undici 7 `Agent` through undici 7's
legacy-handler adapter (`dispatcher-base.js`, `wrap-handler.js`), a supported path. Keep `undici@^7` (not `>=7`):
an undici 8 that drops the adapter would break Node 20/22. `engines.node` set to `^20.19.0 || >=22.12.0` to match
vite 8's declared floor.

## 2026-11-09: contract spike against a third backend (parliament)

Björn decided to run the pre-study's spike: four tools of ondata's italianparliament-mcp on the core
(`packages/spike-parliament`, throwaway). Contract changes driven by it, each the smallest that worked: optional
`toolPrefix` (C1), `hostPolicies` and `FetchOptions.retry` (C2), `ctx.output.table` and `text(..., { trailer })`
(C3), `ToolSpec.examples` (C4), shared SPARQL helpers in the core (C5). Not added because the spike did not need
them: capability gating, manifest, per-host counters. Open: a row-level tool result for CLI parity. Details:
`docs/spike-parliament.md`. Björn's direction for the pitch: aim at the family (both TS servers, shared modules),
with Andrea Borruso as the natural owner of the core, since it reduces the code he maintains today.

## 2026-11-09: backlog and repository contents

- **Eval runner: backlog.** `evals/skos/` holds the 16 tool-selection cases; a runner that asks a model and scores
  its tool choices would be new work, measures our tool descriptions (not TemaTres), and costs per run. Not now.
- **`.claude/` and `review/` stay out of the repository** (Björn's decision): listed in `.git/info/exclude`, so they
  live only in this working copy. `CLAUDE.md`, `AGENTS.md` and `docs/testing-application.md` pointed to them until
  2026-12-07 (below).
- **Upstream candidate (backlog, Björn 2026-11-09): ondata's typecheck.** At 09e8cdc `tsc --noEmit` runs out of
  memory (also with `--max-old-space-size=8192`), so the code is never typechecked; its build (esbuild) does not
  check types. Porting found type errors that `strict` would report (optional fields read as required, fields the
  CKAN interfaces lack). Cause of the memory use not yet established (suspected: zod/SDK type instantiation in
  `registerTool`). A possible small PR: make `tsc` complete, fix what it then reports. Nothing goes upstream
  without Björn's ok.
- **Upstream candidate (backlog): a prompt names a tool that does not exist.** ondata's `ckan-analyze-dataset` prompt
  (src/prompts/dataset-analysis.ts:19-21 at 09e8cdc) tells the model to call `ckan_resource_show`, which ondata does
  not register. The port keeps the text (parity) and lists only registered tools as the prompt's references (the core
  checks them). A one-line fix upstream; nothing goes upstream without Björn's ok.
- **Row-level tool results: yes** (Björn's decision), so a profile can serve both MCP and a CLI. Next step.

## 2026-11-09: row-level tool results (C6), built

`ToolSpec` has `handler` (a finished MCP result) or `rows` (data the host formats); exactly one. `RowsResult`,
`Profile.emptyText`, and `runRowsTool` for CLIs. The spike's tools use `rows`; the SKOS tools keep `handler`
(their output is a document). See `docs/spike-parliament.md` (C6).

## 2026-11-09: CKAN profile, round 1 (parity harness)

Björn: CKAN before the parliament set; work in reviewed rounds, a commit after each. Round 1 is the black-box parity
harness and the recordings (`docs/test-parity.md`, principle 3). Port approach for the next rounds: the profile
keeps ondata's file layout and code, and threads the engine context through instead of a module-global HTTP client
(no hidden per-request state in Workers); a profile-level `makeCkanRequest(ctx, ...)` rebuilds ondata's CKAN
errors and texts on top of `ctx.http`.

## 2026-11-09: CKAN profile, round 2 (request layer, status, tags, organizations)

`packages/profile-ckan` registers `ckan_status_show`, `ckan_tag_list` and the three organization tools, ported
from ondata's files (headers name the source and commit). `makeCkanRequest(ctx, ...)` keeps ondata's fetch path and
its error classes and texts, and sends through `ctx.http`. The axios path is not ported: the parity check now also
replays ondata's own Node path (axios, the npm package) and finds it gives the same observation as its fetch path in
all recorded cases, so one path serves both. The request headers differ (D9 in `docs/test-parity.md`).

Contract and core changes, each the smallest the port needed:

- `ToolSpec.strictInput`: reject unknown arguments, as ondata's `.strict()` schemas do (`inputSchemaOf` in the core,
  also used by `runRowsTool`).
- `EngineHttp.validateUrl(url, { allowPrivateHosts })`: a profile that builds its own URLs checks the caller's URL
  with the exemption its requests use.
- `EngineCache.defaultTtlSeconds`: ondata's per-action TTL table falls back to the configured default.
- `FetchOptions.allowlistedAs`: the domain allowlist is checked on the caller's host, not on the API host a
  registry rewrites it to (portals.json: `open.toronto.ca` → `ckan0.cf.opendata.inter.prod-toronto.ca`), first hop
  only, as ondata did; redirects and the literal guards still see the real URL (found in review).
- `TransportError.kind` (`timeout`, `network`, `not-found`, `too-many-redirects`, `edge`): a profile words transport
  failures in its own terms (ondata names the portal as the caller wrote it, not the API URL) without parsing
  messages.

The argument validation error text comes from the SDK and is shorter in 1.32.2 than in ondata's 1.27.1 (D8).

## 2026-11-09: CKAN profile, round 3 (groups, datasets, DataStore)

The group, package (search, relevant datasets, show, list resources) and DataStore tools are ported from ondata's
files; with round 2 that is 14 of ondata's 20 tools. What changed in the port, beyond threading `ctx`:

- **Scheming fields** use the core's generic field renderer (`renderFields`, `formatFieldsMarkdown`), which was
  extracted from ondata's `scheming.ts` in step 3; the profile keeps ondata's never-added fields, labels, notes, and
  the schema fetch with its negative cache.
- **Search telemetry** goes through `ctx.telemetry` (the core keys it per server instance, as ondata's WeakMap did).
- **Module-level state stays module-level** where ondata had it (the per-portal Solr parser probe, the "no schema"
  cache): it is a cache across requests, not request state, and per isolate on Workers as in ondata.
- **Types**: the CKAN interfaces gain the optional fields the tools read (`owner_org`, `groups`, `extras`, ...), and
  the core's `formatDate` accepts `undefined`. Types only: ondata's own `tsc` runs out of memory before it reports anything (see the backlog),
  and its build (esbuild) does not typecheck, so its code had never been checked under `strict`.

## 2026-11-09: CKAN profile, round 4 (quality, analysis, SPARQL, portal discovery)

All 20 of ondata's tools are ported. ondata's direct `safeFetch` calls (MQA on data.europa.eu, SPARQL endpoints,
the datashades.info registry) go through `fetchAsResponse` (`packages/profile-ckan/src/utils/fetch.ts`): the core's
request with what ondata's call had (its identity, its timeout, at most three redirects, no rate token, no honest
retry), returned as a `Response` so the ported code reads it unchanged, with fetch-style errors. Contract additions,
each the smallest that worked:

- `FetchOptions.userAgent: { fixed }`: send exactly this identity (ondata's SPARQL calls name themselves
  `Mozilla/5.0 (compatible; CKAN-MCP-Server/1.0)`), with no honest retry.
- `FetchOptions.fixedUpstream`: the URL is the profile's own constant upstream, so the domain allowlist (which limits
  where callers may send requests) does not apply to its first hop, as ondata never checked it there. Redirects and
  the literal guards still apply. Without it, `CKAN_ALLOWED_DOMAINS` would have switched off MQA and portal
  discovery.

The parity harness treats a request without `Accept` as `Accept: */*`, which is what `fetch` sends (Fetch
standard), since the core always sets one. `sparql_query` keeps ondata's unprefixed name (`shared`).

## 2026-11-09: CKAN profile, round 5 (resources and prompts): the port is complete

The seven resource templates and six prompts are ported; with rounds 2-4 the CKAN profile registers everything
ondata's server registers at 09e8cdc (20 tools, 7 resource templates, 6 prompts) and the parity check requires the
same lists. Not ported: the DataStore table UI resource, which ondata does not register. Still to do before the
profile can replace ondata's server: the CKAN hosts (stdio/HTTP bin `ckan-mcp-server`, `/`, `/health`, `/mcp`, the
Worker with ondata's telemetry fields, `CKAN_*` env names), and the smoke run against the live portals.

## 2026-11-09: CKAN deployment (`packages/host-ckan`)

The CKAN profile deployed as ondata's server: the `ckan-mcp-server` binary (stdio; `TRANSPORT=http` for Streamable
HTTP on `/mcp`, with ondata's `CKAN_HTTP_*` settings and status lines) and the Cloudflare Worker (`/`, `/health`,
`/mcp`, CORS, ondata's log line and Analytics Engine data point per tool call, its response headers). Every
`CKAN_*` name ondata reads is read by the core under the CKAN prefix. Checks: the Worker answers exactly as ondata's
for the same requests, including the log line and the data point (`packages/host-ckan/tests/worker-parity.test.ts`);
ondata's smoke cases (copied unchanged) pass live against our binary, 18/18 (`npm run smoke:ckan`, 2026-11-09).

Björn's decisions (2026-11-09):

- **Version: Claude chooses.** One semver for the whole platform, starting at `0.1.0` (all packages, the profiles,
  `initialize` and `/health`). The deployment reproduces ondata/ckan-mcp-server 0.4.138 (README,
  `packages/host-ckan/src/server.ts`); the version field says ours (D13).
- **Landing page `/` stays English**, so ondata's people can read it: ondata's page, unchanged.
- **Deploy, to test fully.** Choice: Cloudflare Workers, as ondata, so what is tested is what would replace ondata's
  service: `ondata-extended-ckan` and `ondata-extended-vocab` on the account's `workers.dev` subdomain
  (`npm run deploy:ckan`, `npm run deploy:vocab`; `npx wrangler login` once, by Björn). wrangler sends no usage
  telemetry (`send_metrics = false`). The service notices are the deployment's settings
  (`CKAN_SERVICE_NOTICE`, `CKAN_SERVICE_RECOMMENDATION`, `CKAN_DEMO_NOTICE`), ondata's texts by default; ours say
  "Test instance of ondata-extended, not ondata's service" and point to ondata's installation guide for a stable
  server. Checked before deploying: `wrangler deploy --dry-run` for both, and the CKAN Worker in Cloudflare's runtime
  locally (`wrangler dev --local`) against a live portal.
- **No domain allowlist on the CKAN test Worker** (Claude's choice, flagged in review): like ondata's public Worker,
  it accepts any public CKAN portal a caller names, so it can be tested against any portal and against what
  `ckan_find_portals` returns. The SSRF guards apply to every request; the URL is not announced. If it is abused,
  set `CKAN_ALLOWED_DOMAINS` in `packages/host-ckan/wrangler.toml` and redeploy. The vocabulary Worker keeps its
  allowlist (`begrepp.hagstrom.nu`).
- **The landing page carries no test-instance notice** (Björn's decision: ondata's page unchanged). The notices are
  in the `/mcp` headers and the Markdown footer.


## 2026-11-10: parliament profile, round 1 (`packages/profile-parliament`)

Björn's direction (2026-11-09): not the whole profile, but a representative hard set built for real; round 1 is the
spike's four tools (`legislatures`, `deputies`, `search`, `sparql`) ported fully from italianparliament-mcp at
`fd46810`, with ranking and birthplace. Details: `docs/parliament-port.md`; tests and P1-P5: `docs/test-parity.md`.
The throwaway `packages/spike-parliament` is deleted; its tests moved onto the port.

Choices made in the round (Claude's, flagged for Björn):

- **`handler`, not `rows`, for exact output.** The core's table output (C3) and row tools (C6) order keys by the
  column list, add `structuredContent` and cut at the character limit; the original prints each row in its own key
  order, has no `structuredContent` and no cap. A faithful port registers the original's `makeHandler`. Contract
  finding: a ported server of this kind uses neither `rows`, `output.table` nor `HostPolicy.retry`. Options for
  later: a "rows as they are, text only" flag and a retry predicate on the host policy, or accept `handler` for
  ported servers. Not decided; the issue draft says so.
- **Retries stay in the profile** (the original's loop retries everything except a 4xx other than 429, including an
  unparsable 2xx); the core's narrower retry is switched off per request. The host policies carry the Senato
  throttle and the 60 s timeouts. All requests still go through the core's client and its guards (P3).
- **The original's identity on the wire** (`User-Agent: italianparliament-mcp/0.38.0`), for parity, as the CKAN
  profile keeps ondata's. A release of ours may want its own (cf. D13).
- **No `sanitizeInline`/`wrapUntrusted` on the parliament tools' output**, as in the original: the output is JSONL
  (`JSON.stringify` escapes newlines; no Markdown structure to break), and parity requires the original's bytes.
  `untrustedSourceLabel` is declared for core messages. Revisit if a tool gains Markdown output.
- **Italian comments and Italian test names kept in files ported from the original** (an exception to "everything
  in English" for ported code only): the files mirror the original file by file, so a reader can diff them against
  upstream, and a translated comment would be a change the original's maintainer has to read past. New code and
  every non-ported file are English. Björn may reverse this; translating is mechanical.
- **Senato data synthetic only**: no request to any senato.it host (it blocks an IP permanently); the recorder
  refuses one. One synthetic Senato row reuses a real deputy's name with an invented id, to exercise the
  Camera-before-Senato tie-break; it is marked synthetic.
- **The parity reference** is a copy of the original at fd46810 with its dependencies in
  `../ondata-italianparliament-mcp/repo` (beside ondata's CKAN clone), so `npm run check` runs the parity tests here.

Core changes (generic, no backend named): `SparqlValidationError.keyword`, so a profile words the refusal in its own
language; the SDK gets the raw input shape unless a tool is strict (an empty shape then lists as the original's).

## 2026-11-10: parliament profile, round 2 (`bill-progress`)

`bill-progress` ported with its helpers (details and parity: `docs/parliament-port.md`, "Round 2"; P6, P7 in
`docs/test-parity.md`). It reaches only the two SPARQL endpoints. Decisions:

- **Untrusted text in notices (revises round 1's "no sanitizing" choice).** Round 1's argument held because every
  upstream value sat inside a JSON string. `bill-progress` quotes endpoint values (phases, states, dates, DDL ids,
  act URIs) in plain-text notices after the rows; a line break there would start a line of its own in the tool
  output. Line breaks in those values are folded into a space (P7), the smallest change that closes it; nothing
  else in the original's text changes, and the rows stay the original's. Rule: a parliament tool that puts upstream
  values outside JSON escaping folds line breaks; Markdown output would need `sanitizeInline`.
- **Parity run time.** The parity file takes about 3 minutes (`npm run check` about 3 min), because the Senato
  throttle (≥ 2 s) applies on both sides. Kept for now: shortening it would mean changing the original's throttle
  in the harness. Open for Björn.

## 2026-11-10: parliament profile, round 3 (`camera-amendments`)

`camera-amendments` ported (details: `docs/parliament-port.md`, "Round 3"; P8 in `docs/test-parity.md`). This is the
round that tests the contract on a tool the original runs outside its client: HTML fetched with the global `fetch`
and parsed with cheerio. Decisions:

- **HTML through the core's client** (`ctx.http.request` with the original's headers, fixed User-Agent, one attempt,
  60 s timeout): the guards apply (P8). The original's texts are kept, including `fetch failed` for a socket or
  DNS failure.
- **cheerio as a profile dependency** (`^1.2.0`, `cheerio/slim` as in the original, which chose it to keep Node's
  `buffer` out of its Worker bundle). The Worker probe bundle grows from 574 to 772 KiB; the CKAN and vocabulary
  Workers are unchanged, since they do not bundle this profile. Licences listed in `NOTICE.md` (MIT, BSD-2-Clause,
  ISC). The contract needed no change: a profile may bring its own parser.
- **The profile's constant upstreams are `fixedUpstream`**: the two SPARQL endpoints and the Camera site hosts, so a
  deployment's domain allowlist (which limits caller-chosen URLs) does not block them; redirects and off-host links
  are still checked. As profile-ckan does for MQA and the portal registry.
- **Recording from the Camera's public sites** (`www.camera.it`, `documenti.camera.it`), 14 requests in all, gently;
  Senato never. The amendment lists are cumulative, so a future re-recording may change the counts the original's
  tests assert; they would then fail, as the original's live tests would.

## 2026-11-10: parliament profile, round 4 (`packages/host-parliament`)

The parliament profile as the original's server: the stdio binary `italianparliament-mcp` and a Worker with the
original's routes (details: `docs/parliament-port.md`, "Round 4: host"; P9-P13 in `docs/test-parity.md`). Built and
tested locally; **not deployed** (deploying it would send Cloudflare traffic to Senato, whose blocks do not decay;
that needs Björn's decision). Decisions:

- **Core hosts where they fit, a small router where the original differs.** `GET /`, `/health` and `POST /mcp` are
  the core's `createWorkerHandler`; the original's preflight (200, `POST, OPTIONS`) and bare 404s differ from
  ckan-mcp-server's and sit in a router in front. Two generic core options: `jsonResponse: false` (answer as an SSE
  stream) and `runStdio(server, label?)` (no status line). A core fix to those two routes would not reach this host.
- **One engine per isolate**, so the Senato throttle covers every request an isolate serves (tested).
- **The core's upstream rate limit stays on by default** (P13), as on the other hosts; it can be turned off.
- **No HTTP mode on Node and no service-notice field**, as the original; the info document and the 404 text are the
  original's bytes (English, not in language files), as the CKAN landing page is ondata's.
- **The binary loads the stdio module only** (`@ondata-extended/core/node/stdio`), so it does not need express.

## 2026-11-10: the proposal to ondata (issue draft, Björn's direction)

- **Preferred path: ondata adopts the core** (a new ondata repository; ckan-mcp-server and italianparliament-mcp
  become profiles over time). We do not want to maintain a separate copy; keeping it ourselves is the last option.
- **Side by side, then switch**: the new version runs as separate test Workers and npm tags next to the current
  servers until the maintainer is satisfied; rollback is redeploying the old version.
- **PR size is the maintainer's choice**: one large PR that starts the new track, or small steps. The earlier "no
  large PR" line is withdrawn.
- **Maintenance offer**: Björn does the work until ondata's services run stably on the core and documents maintenance
  after that; no indefinite co-maintenance promise.
- **Behaviour unchanged for parliament users too**, where possible; differences listed (P1-P13).
- **The issue states plainly that this is a prototype**, with a status per part (CKAN complete, parliament 6 of 43
  tools, core gaps named).
- The plan (`docs/upstream/ondata-issue-plan.md`) is a working note, not part of the issue (public with the repository).
- **Confirmed by Björn**: the parity run time (~3 min) stays; the round 1-4 choices stand (Italian comments in ported
  files, the original's User-Agent, the core rate limit on by default for parliament, P13). `bill-text` waits; the
  issue describes it as not built.

## 2026-11-10: example profile and publishing for review

- **The repository is published publicly for Andrea's review** (Björn, 2026-11-10), with full credit to ondata
  (NOTICE.md, file headers). The push itself still needs Björn's ok at the time, after the pre-publication checks.
- **The issue words security points generally**; details for italianparliament-mcp go to Andrea privately if he
  asks.
- **Example profile** (`packages/profile-example`, `packages/host-example`; guide `docs/writing-a-profile.md`): two
  `akn_*` tools over the Senate's Akoma Ntoso bulk data on GitHub (CC BY 4.0). Chosen because it is a real, keyless,
  Workers-reachable source relevant to ondata, and it shows every part a profile needs (rows and handler tools,
  host policies, `fixedUpstream`, a secret through config, telemetry fields, error hints, untrusted text). A regular
  expression reads the XML instead of a parser, to keep the example free of dependencies. Not deployed.
- **GitHub token as `AKN_GITHUB_TOKEN`** (optional): GitHub's anonymous limit is 60 requests an hour per IP, which a
  shared Worker IP can exhaust. Sent to api.github.com only; never in output, logs or telemetry (tested).
- **Senato and Workers**: the original's own Worker already queries dati.senato.it's SPARQL endpoint from Cloudflare;
  the GitHub bulk data covers documents (texts, amendments, reports), not the linked data most tools query. Our rule
  of no live senato.it requests from this machine stands.

## 2026-11-10: plan for a stable, documented contract

The profile contract is the API others will build on, so it gets a written plan to 1.0: `docs/contract-stability.md`
(Björn). In brief: 0.x until two profiles run in production, the open contract questions are decided and the
contract is reviewed with its future owner; then semver, deprecation before removal and a changelog; safeguards
(an API snapshot checked in `npm run check`, a conformance test per profile, the example profile as living
reference); TypeDoc reference plus the guide. The issue mentions the plan in one sentence, without details.

## 2026-11-10: proposal issue posted

Posted to ondata/ckan-mcp-server as #590, with Björn's ok, after the final review and the numbers refreshed on the
day (1803 tests; smoke 17/18 on our Worker and on ondata's alike, the MQA case failing on data.europa.eu's HTTP 500;
live comparison 20/21, D5). The text is `docs/upstream/ondata-issue-draft.md`. Next: answer within a day, keep
follow-ups short; log his answer and our decision here (`docs/upstream/ondata-issue-plan.md`, "After posting").

## 2026-11-10: Andrea's answer on #590

Andrea Borruso answered on #590 the same day:
- **No shared core for now**, neither path A nor the full path B; italianparliament-mcp stays as it is. Reason: he
  does not expect many more TypeScript MCP servers, and with two servers the benefits do not cover a contract, a
  dependency between them and the work of keeping them in step, which would stay with him.
- **Yes to the first step of path B as a small PR**: split `src/utils/http.ts` into a backend-free part and a CKAN
  part, no export changes, `npm test` and `npm run smoke` green, smoke file untouched; no OpenSpec proposal needed.
- **Revisit** when the core runs in production with at least two profiles, or if he needs a third TypeScript server.
- **Yes to the security details for italianparliament-mcp, privately**, through its private vulnerability reporting.

Next (Björn, 2026-11-10): a short thank-you reply on #590, then the `http.ts` split PR. Both, and the private report,
leave the machine only with Björn's ok each time. What happens to our core (path C in practice) is Björn's decision,
open.

## 2026-11-11: #591 merged; private report sent

- `ondata/ckan-mcp-server#591` (the `http.ts` split, first step of path B) was approved and merged by Andrea Borruso
  on 2026-11-11. He checked the verbatim move, the unchanged 20 exports and the absence of a circular import, and
  wrote that he looks forward to the next steps of path B.
- His two non-blocking notes for those steps: `safe-http.ts` still reads the `CKAN_*` settings and names CKAN and
  `sparql_query` in its messages, so making it backend-free means injecting that configuration; and the SSRF tests
  still reach it through the `http.ts` re-exports and could move next to `safe-http.ts` once it has its own consumers.
- The security details for italianparliament-mcp were sent privately on 2026-11-11, as agreed on #590.
- Next step upstream: Björn's decision, each step agreed with Andrea before a PR.

## 2026-11-12: Andrea's answer on step 2

On #590 (comment 6820640188), Andrea Borruso:
- **Yes to step 2**, kept to one purpose: `safe-http.ts` free of CKAN.
- **Settings passed explicitly, per call:** `http.ts` reads the `CKAN_*` variables and hands them to the
  `safe-http.ts` functions. No module-level `configure()` with mutable state in the security code (a missing or late
  call is easy to miss).
- **Messages byte-identical**, shown by the unchanged tests. The SSRF tests stay where they are for this step.
- **He stops after step 2.** Steps 3 and 4 (hint texts out of the HTTP layer, the profile type) lead towards the
  shared core, and his answer on that is unchanged; his "looking forward to the next steps" on #591 was broader than
  he meant. Revisit only on his earlier conditions: the core in production with two profiles, or a third TypeScript
  server.

So: step 2 is the last upstream step for now. Our core continues on its own (path C in practice).


## 2026-11-12: step 2 merged (#594)

Andrea approved and merged #594 the same day
([review](https://github.com/ondata/ckan-mcp-server/pull/594#pullrequestreview-5875531397)). He checked it against
the base himself: the same 20 exports, no `process.env` or CKAN in `safe-http.ts`, read timing as before, defaults
that fail closed, messages unchanged, tests and both builds green.

- **Path B upstream is done** as far as he wants it: `safe-http.ts` is a backend-free module in ondata's server.
- **Open, optional, his call:** a nit (the redundant `const raw = privateHosts;` in `isPrivateHostAllowed`) and the
  missing test that `CKAN_PRIVATE_HOSTS` reaches the axios agents' lookup ("can come separately if you feel like
  it"). Either would be one small PR; not started.

## 2026-11-14: the vocabulary service goes to production

Björn: build on the core with the TemaTres profile as a production service. This is also the path to the condition
Andrea set for revisiting a shared core (the core in production with two profiles). Björn's decisions:

- **Vocabularies: an approved list only.** The production Worker reaches only the vocabularies in
  `KNOWN_VOCABULARIES` and `VOCAB_ALLOWED_DOMAINS` (today `begrepp.hagstrom.nu`); others are added one at a time,
  each with fixtures and a smoke case. Not an open proxy to any TemaTres, unlike ondata's open CKAN Worker.
- **Hosting: a Cloudflare Worker on an own domain.** `[env.production]` in `packages/host-vocab/wrangler.toml`,
  Worker `vocab-mcp`, deployed with `npm run deploy:vocab:production`; the test Worker `ondata-extended-vocab` stays
  for trying changes. The own domain needs its DNS zone on the Cloudflare account; `hagstrom.nu` is on Loopia
  (checked 2026-11-14), so the route is prepared but commented out until the domain is settled. Until then the
  Worker answers on workers.dev.
- **Users: Björn and invited users.** The URL is shared, not announced; no access control (public vocabulary
  content; the allowlist and the core's upstream rate limit bound what a caller can do). The landing page says
  "a private service for invited users" when `VOCAB_SERVICE_STATUS=service`, and "test service" otherwise.
- **The eight `vocab_` tools are frozen**: names, arguments, types, ranges, defaults, required arguments and
  annotation hints, checked against `packages/profile-skos/tests/frozen-tools.json` (fails on any change; tested by
  renaming a tool in the file). Titles and descriptions are not frozen. A breaking change needs a decision and migration help.
- Operating guide for users and for deploys, rollback, logs and adding a vocabulary: `docs/vocab-service.md`.

## 2026-11-14: watching ondata's servers for changes to follow

- **Why**: `profile-ckan`/`host-ckan` behave as ckan-mcp-server at `09e8cdc` and `profile-parliament` as
  italianparliament-mcp at `fd46810`; both have moved on (v0.4.142 and v0.38.1 on 2026-11-14), and nothing told us.
- **How**: `scripts/upstream-watch.mjs` lists the upstream commits since the baselines in
  `scripts/upstream-watch.json` and maps the files each touches to our packages; bot data updates, docs and other
  ignored paths are counted, not listed. A daily GitHub Action (`.github/workflows/upstream-watch.yml`) keeps one
  issue in this repository up to date: opened when there is something to review, a comment when new commits appear
  (the notification), closed when nothing is left. It decides nothing and uses no model.
- **Follow-up**: each listed commit is reviewed in a session (port, note in the deviation list, or dismiss), then the
  baseline is moved by hand. Our own upstream PRs (#591, #594, #596) appear too; they only move the baseline.
- Run by hand: `GH_TOKEN=$(gh auth token) node scripts/upstream-watch.mjs` (report only, writes nothing).

## 2026-11-14: a CKAN ecosystem profile, a proof of concept for datHere

- **Why**: CKAN's extension registry, the CKAN Ecosystem Catalog (`ecosystem.ckan.org`, run by datHere in the POSE
  project), has no MCP server, and its CKAN API sits behind a Cloudflare bot challenge that datHere's own pipeline
  passes with a secret token. Björn wants a proof of concept for datHere, read-only search only. We do not scrape the
  catalog or route around the challenge.
- **What**: `packages/profile-ckan-ecosystem` (tools `ecosystem_search_extensions`, `ecosystem_get_extension`,
  `ecosystem_portals_using`, `ecosystem_overview`) and `packages/host-ckan-ecosystem`. Prefix `ecosystem_` (Björn),
  not `ckanext_`, to stay clear of the CKAN profile's `ckan_`. Not deployed.
- **Data**: a committed index, `data/index.json`, built by `npm run build:ecosystem-index` from datHere's open
  pipeline files (`dathere/pose-ckanext-metadata`, MIT) at one pinned commit, plus each repository's GitHub
  description and topics. Rebuilt by hand, weekly at most. The build fails when a field it reads is missing. README
  openings are not in the index: `ecosystem_get_extension` reads them at call time, attributed, wrapped as untrusted.
- **Changed after Fable's review of the proposal** (2026-11-14, verdict "go with changes"): no run-time read of
  `dashboard.json` (1.7 MB; above the core cache's 1 MB entry cap, and a wire format datHere change often); the index
  committed, not git-ignored, so a clone builds and the bundle is traceable; README text kept out of the bundle
  (licences, prompt injection); datHere's own push-recency buckets (`active`, `recent`, `quiet`, `still`,
  `archived`) instead of an invented maintenance status; co-installation folded into the extension card with a note
  that datHere compute it for the most used plugins only; four tools instead of six (no portal card, no separate
  used-with tool).
- **Exception to rule 6** (all outbound traffic via the core HTTP client): the index build script calls GitHub
  directly. It is a maintainer's build tool run by hand with a local token, not part of any server; the token is read
  from the environment and never written out (the index test checks for token patterns).
- **Open**: Fable also proposed making first contact a small PR to datHere's pipeline adding repository descriptions
  and topics, so the profile could read them from datHere's own files. That is outward-facing and Björn's call.
- **Backlog (Björn, 2026-11-14): outreach to datHere.** datHere opened
  https://github.com/ckan/ckanext-pose_ecosystem_catalog/issues/222 ("Add MCP server so AI assistants can search the
  Ecosystem Catalog") after Björn's comment in https://github.com/ckan/ckan/discussions/9542; it proposes evaluating
  ckanext-mcp. The plan when it is picked up: a "Try it" guide with a real example, then a comment on #222 that offers
  the test Worker to try, what the usage data adds, what only the catalog has, and design advice (a small read-only
  tool set for an anonymous endpoint), with no demand. The test Worker runs on workers.dev since 2026-11-14.
- **Posted (Björn's ok, 2026-11-14)**: the comment on #222,
  https://github.com/ckan/ckanext-pose_ecosystem_catalog/issues/222#issuecomment-6877656547, after the "Try it"
  guide was pushed.
- **Backlog (Björn, 2026-11-14): several services on one MCP server without mixing them.** Built 2026-11-15; see the
  entry of that date.

## 2026-11-14: no authentication on the deployed services, for now

- **What**: `vocab-mcp` and the CKAN ecosystem test Worker stay open: anyone with the URL can call their read-only
  tools. Björn's call: take the risk and state the limits clearly wherever a service is published.
- **Why acceptable**: public data only, read-only tools, no secret in either Worker, outbound requests limited to
  one host each (`begrepp.hagstrom.nu`, `raw.githubusercontent.com`). For the ecosystem service anonymity is the
  point (ckanext-pose_ecosystem_catalog#222 asks for an anonymous read-only endpoint).
- **The risk taken**: both Workers share one Cloudflare account and its request quota, so heavy use of one can stop
  the other for the rest of the day; the per-isolate rate limit does not cap total traffic to an upstream; repeated
  README reads could get Cloudflare's addresses limited by GitHub.
- **When publishing**: say that it is a proof of concept with no availability promise, that it may be rate-limited or
  taken down, that search text is logged, and what data it does not cover.
- **If it goes wrong**: a secret MCP path for `vocab-mcp`, a token header, or the demo on a separate Cloudflare
  account (options weighed in the session of 2026-11-14).

## 2026-11-14: ondata's CKAN changes since 09e8cdc reviewed (upstream watch, issue #1)

29 commits on ondata/ckan-mcp-server between `09e8cdc` and `cb2119d`: nine code and release commits, reviewed below, and twenty data and docs commits, which the watch ignores. The watch baseline moves to `cb2119d`. The
parity reference stays at `09e8cdc` (the recordings and the clone are unchanged).

- **Ported: `3369eac`** (#593, SPARQL: a `#` in an IRI is not a comment, the endpoint's reason in errors, a clear
  timeout, `"col"::float` in the SQL hint, "endpoint error" classified as `upstream_http`). Deviation D14 in
  `docs/test-parity.md`, checked case by case in the parity test; it leaves the list when the parity baseline moves
  past it. To read only the head of an error body as ondata does, the core's request options gain
  `errorBodyPrefixBytes` (generic: the first N bytes of a non-2xx body, the rest never downloaded; what had arrived
  if it stalls). A change to the profile contract, allowed while it is 0.x.
- **Dismissed: `15517e5`** (#587, CKAN_PRIVATE_HOSTS): its source and test files are byte-identical to `09e8cdc`, which
  was the head of the same pull request branch (only AGENTS.md, CONTRIBUTING.md, LOG.md and a data file differ). Already
  ported.
- **Dismissed: `205ba4a`, `2667613`, `c6ab095`** (#591, #594, #596, ours): refactors with no behaviour change, and a test
  of ondata's axios agents, which our core does not have (it pins connections in its own dispatcher).
- **Dismissed: `d504359`, `3fbc431`, `c58817f`, `48b9003`**: releases v0.4.139 to v0.4.142: version bumps plus release
  notes in LOG.md, no other runtime change. The new baseline `cb2119d` changes only download data.
- **Not reviewed: italianparliament-mcp** (`5ebcc84`, `3699753`). Björn, 2026-11-14: nothing more on the parliament
  or the Senate for now; its watch baseline stays at `fd46810`, so the issue keeps listing them.

## 2026-11-15: several services in one Worker, public and private

The backlog item of 2026-11-14, on Björn's go: some services should be hidden (private), others open for anyone to
find.

- **What**: the core gains `createServicesHandler`: one Worker, several services, each at its own path
  (`/<path>/mcp`, `/<path>/health`). A public service has a fixed path and is listed on `/` and `/health`. A private
  service is served only at a path read from a secret of the deployment and is named nowhere a caller sees; every miss
  (wrong secret, unknown path, the service's id as a path) is the same 404. A missing or short secret (under 32
  characters) switches the private service off, with one warning that does not contain the value; it never falls back to
  a guessable path. The one-service `createWorkerHandler` is unchanged in behaviour (its MCP code is now shared).
- **Kept apart**: each service has its own MCP server and, as the host builds it, its own engine: its own config prefix
  (no shared `ENGINE_*` alias), allowed hosts, cache and rate limit. Tested with the two real profiles in one Worker
  (`packages/host-services/tests/host.test.ts`): each path lists only its own tools, a tool of one service is unknown on
  the other's path, and the vocabulary service is refused a host that only the ecosystem service may reach.
- **`packages/host-services`**: the CKAN ecosystem service public at `/ecosystem/mcp`, the vocabulary service private at
  the secret `SERVICES_VOCAB_PATH`. Workers only (the Node hosts serve one service each, as before). Deployed
  2026-11-15 at `https://ondata-extended-services.ondata-extended.workers.dev` (`npm run deploy:services`, Björn's ok);
  smoke: ecosystem 7/7, vocabulary 10/10 at the private path, `/health` lists the ecosystem service only.
- **Logs**: Cloudflare attaches the request URL, and so the secret path, to what it stores for a request (invocation
  logs, traces, and as far as we can tell the metadata of our own log lines too; only the query string can be
  redacted). So Workers Logs and traces are off for this Worker (`[observability] enabled = false`): nothing is stored
  at Cloudflare. Our log line per tool call (service, tool, arguments, never the path) is still printed and can be
  watched live with `wrangler tail` by the account owner; tail events carry the URL too, so treat a tail session as
  showing the secret. If stored logs are wanted later, check first on a test deployment with a throwaway secret
  whether the stored record holds the URL.
- **What a secret path is**: a capability URL, like a shared link. It keeps a service out of sight; it is not
  authentication, and anyone given the URL can use it. It sits in the client's settings (a claude.ai connector, for
  example), so treat it like a password and rotate it (set a new secret, update the connectors) if it spreads.
- **Migration (done 2026-11-15)**: Björn's connector "Begrepp svada" moved to the private URL (a call seen arriving
  there with `wrangler tail`); the Worker `vocab-mcp` was then deleted (Björn's ok; it had not been shared). Its
  `[env.production]` section stays in `packages/host-vocab/wrangler.toml`, so it can be redeployed. The ecosystem
  test Worker stays, because ckanext-pose_ecosystem_catalog#222 links its URL.
- **Not built**: a combined endpoint with the tools of several services; authentication (decision of 2026-11-14).
- **Also**: `scripts/smoke-vocab.mjs` paces its cases against a deployed server (`SMOKE_PAUSE_MS`, default 1500 ms), so a
  cold cache no longer makes the last case fail on the rate limit.

## 2026-11-15: the SKOS profile knows no vocabulary; a TemaTres demo for its maintainer

- **Standing constraint (Björn)**: every profile is as generic as possible, and so are the interfaces between core,
  contract and profiles and the guides. Instance data (which vocabularies, portals, defaults) comes from the deployment.
- **The SKOS profile**: `createSkosProfile({ vocabularies })` takes the deployment's list; the profile ships none
  (`KNOWN_VOCABULARIES` and `SKOS_TOOLS` are gone; `createSkosTools(entries)` builds the tools). The first entry is the
  default; the `DEFAULT_VOCAB` setting is gone (the order of the deployment's list is the setting, so the generated
  description always names the right default; no deployment had set it). With no list and no `vocab`, a call fails
  with a clear error.
  The `vocab` argument's description is generated from the list (ids and titles, at most 20), so a model sees which
  vocabularies exist; no deployment name is in the profile's text any more. Svada's entry moved to
  `packages/host-vocab/src/vocabularies.ts` (and `host-services`). Tool names and arguments are unchanged (frozen test
  green); only model-facing text changed.
- **A fix found on the way**: a concept URI picked its vocabulary by host, so with several vocabularies on one host (as
  on vocabularyserver.com) a URI of one could silently resolve in another with the same id. Now the longest matching
  base URL (as a directory) or concept URI base (exactly as given, e.g. ending in `?tema=`) wins, and a URI must start
  with one of the chosen vocabulary's; the scheme (http or https) and repeated slashes are ignored. Tested, with mutation
  checks (host-only matching, first match instead of longest, and no concept URI base each fail a test).
- **The TemaTres demo**: a third service in `packages/host-services`, private at the secret `SERVICES_TEMATRES_PATH`
  until the maintainer (Diego Ferreyra) has seen it. It reaches only `vocabularyserver.com`, his server, which
  publishes 391 vocabularies through TemaTres's web service; known by id: the UNESCO Thesaurus (English, the default;
  Spanish; French) and the ISO 25964-1 and Z39.19 glossaries. Others are reachable by their base URL. Rate limit 2
  requests a second with no burst (Björn: at most 2 a second before we tell him), one hostname only, since the limit
  is per hostname; a request waits up to 10 s for its turn. A cold `vocab_get_concept` takes about 7 requests, so
  about 3.5 s. Our tools worked unchanged against his
  instances (TemaTres 3.6.1 for UNESCO, 3.3 for an older glossary). His HTML pages and SKOS export sit behind a
  Cloudflare challenge; `services.php` answered, also from the Worker.
- **Live test through the Worker, 2026-11-15** (six calls): UNESCO scheme info, search "libraries" (32 hits), the
  concept Libraries with path, 9 narrower, related and en/es/fr mappings; the ISO 25964 scope note for "thesaurus"; a
  Spanish UNESCO concept URI resolved to `unesco-es` without `vocab`. A cold `vocab_get_concept` took about 3.5 s.
- **Contact**: test first, keep tests short; then a short note with a couple of concrete examples (Björn's ok before
  anything is posted).

## 2026-11-15: the SKOS profile calls vocabulary servers under its own name

- **What**: the TemaTres adapter's requests (the web service and the SKOS export probe) send the profile's honest user
  agent, `Vocab-MCP-Server/<version>`, instead of the core's default browser identity, which the adapter had used since
  the first version with no recorded reason (inherited from the CKAN side, where some portals block non-browsers). A
  vocabulary server should see who calls it, and the TemaTres maintainer is about to be asked about the demo.
- **Checked**: vocabularyserver.com and begrepp.hagstrom.nu answer `services.php` with 200 to that identity (curl,
  2026-11-15); through the Worker after the deploy (version 78ea66f2, 22:18 UTC): four calls answered, among them
  Public libraries with its scope note, Agricultural libraries under Special libraries, and AGROVOC by its address. Consequence: a TemaTres behind a browser-only firewall
  now gets no browser attempt; such a deployment would need the identity as a setting.
- **The draft** `docs/upstream/tematres-mcp-demo-issue-draft.md`: first contact as a public issue (Björn), so the demo
  becomes public at `/tematres/mcp` when it is posted; its landing texts (en, sv) are ready. Observation in it, from the
  raw web service: `fetchNotes` on The Dictionary of Knowledge Organization gave `cant_result` 0 for ids 129, 132, 407
  and 737.

## 2026-11-15: server instructions, so an assistant picks the vocabulary

- **Why**: Björn's first screenshots showed Claude answering the demo's questions from the web and from memory with the
  connector switched on. An assistant decides for itself whether to use a connector.
- **What**: the contract gains `Profile.instructions` (server instructions, sent as MCP `instructions` in the initialize
  result; a client may pass them to the model and decides their weight). Core: `ServerInfo.instructions` and
  `serverInstructions(profiles)`; the host passes them to `createMcpServer` (not `registerProfiles`, which runs after
  the server exists; a host that does not pass them sends none). Contract 0.x, so allowed.
- **The SKOS profile** builds them from the deployment's list (`skosInstructions`): when the user asks about one of
  these vocabularies or the work uses one, look it up instead of answering from memory or the web; quote definitions;
  name the vocabulary; say when a concept is missing; and, against over-triggering, that general word questions not
  involving these vocabularies do not need the tools. The deployment adds one sentence of its own
  (`SkosProfileOptions.instructions`). `vocab_search_concepts`' description names the deployment's vocabularies.
- **Deployments' sentences**: Svada "a Swedish vocabulary of terms and concepts for the SVADA project" (kept modest:
  the repo has no source for more); the TemaTres demo "published with TemaTres on vocabularyserver.com, the server of
  TemaTres's maintainer". CKAN and parliament send none (their initialize answer is compared with the originals').
- **Three levels** (README, "Steering the assistant"): tool descriptions, server instructions, and the user's project
  instructions, which remain the dependable way for a piece of work. Tried in Claude Desktop after the deploy (2026-11-16): in a plain
  chat with web search on, the server instructions alone did not make Claude use the demo (it searched UNESCO's own
  site); naming the connector did, and so did a project instruction without naming it. So the guidance is: name the
  connector in a single chat, a project instruction for real work. No tool-selection eval runner yet (backlog).

## 2026-11-16: the TemaTres demo goes public with the issue to its maintainer

- **What** (Björn: "kör när du är redo"): the demo moves from its secret path to `/tematres/mcp`, listed on `/` and
  `/health`, and its rate limit to vocabularyserver.com goes from 2 to 5 requests a second (no burst, 10 s wait), as
  the issue says; it offers to lower it. The secret `SERVICES_TEMATRES_PATH` is no longer read (delete it with
  `wrangler secret delete` when convenient).
- **A refused SKOS export is remembered**: for a vocabulary given by address, the adapter asks `xml.php?skosMeta=1`
  for the concept URI pattern. On vocabularyserver.com a browser check refuses it, and the core caches only successful
  answers, so the request was repeated on every call. The adapter now remembers a refusal (a 4xx answer, not 429) for an
  hour per instance and uses TemaTres's default pattern meanwhile. Timeouts, 5xx, 429 and requests our own guards stop
  are not remembered (so a transient error does not stick, and one service's allow-list does not reach another); the
  memory is capped at 200 entries. Tested, with a mutation check.
- **README**: how to run the vocabulary server against one's own TemaTres (checked locally).
- **Posted** 2026-11-16 as tematres/TemaTres-Vocabulary-Server#137, after the deploy (version 5e3a82ec) and a check of
  `/`, `/health` and the conversation's calls at `/tematres/mcp`.

## 2026-11-16: the maintainer's lunfardo lexicon in the TemaTres demo, at most two requests a second

- **Why** (Björn, after the maintainer's answer on #137): build on his work rather than beside it. He pointed to his
  lexicon-based text annotator and its demo on the tango "Cambalache"; the lexicon it uses is a TemaTres vocabulary,
  so the demo can read it live. The plan for the reply: his annotator marks the words (deterministic, every mark tied
  to an entry), the assistant with the vocabulary tools checks each mark against the same lexicon, rejects false
  matches, picks the sense and adds what exact matching misses.
- **What**: the TemaTres demo (`/tematres/mcp`) also knows `lunfardo`, the "Lexicón de 12.500 voces y locuciones
  lunfardas, populares, jergales y extranjeras" (Adolfo Enrique Rodríguez, 1989) at
  `https://terminologias.filo.uba.ar/apps/dicrodriguez/` (TemaTres 4.0, 14,932 terms). UNESCO stays the default.
  `TEMATRES_ALLOWED_DOMAINS` gains `terminologias.filo.uba.ar`; the allow-list is the host, so the other TemaTres
  vocabularies there (his annotator's other lexicons) are reachable by address too, under the same limit.
- **Gentle use** (Björn's ok, 2026-11-16): at most two requests a second to that server from each running copy, with
  the honest user agent, read live and quoted, never copied (its rights field is empty). Done with the contract's
  existing `hostPolicies` (`minIntervalMs: 500`), which the SKOS profile now takes from the deployment
  (`SkosProfileOptions.hostPolicies`, keys lower-cased); vocabularyserver.com keeps its 5 a second.
  A concept costs about seven requests, so about 3.5 s there.
- **Checked** live from a local Worker (`wrangler dev`): searches and concepts for chorro, merengue (five senses), su
  ("Hipoc. de Susana") and cambalache. Tests: the lexicon is listed after UNESCO, its requests go only to its base, and
  requests there start at least 450 ms apart while vocabularyserver.com is not throttled (mutation-checked), and a
  search answer recorded live from the lexicon is read correctly.
- **The core's host throttle no longer chains promises** (review, 2026-11-16). This is its first use in a deployed
  Worker, and on Workers a timer can be dropped when the request that set it ends (a tool that fails while a sibling
  call still waits, a client that disconnects); with a promise chain every later request to that host would then wait
  for the rest of the isolate's life. Each caller now reserves its start time synchronously and waits only on its own
  timer: the same spacing and order, no shared promise. A test drops one waiter's timer and checks that the next one
  still starts (it hangs on the old code). The stall did not show in `wrangler dev`; the change removes the possibility.
- **A bound on the queue** (second review): the throttle had no maximum wait, so on a public endpoint a burst could
  push a host's next turn far ahead and later calls would hang without an error. `HostPolicy.maxQueueMs` (contract,
  optional, 0.x) makes a request whose turn is further away fail at once with a rate-limit error, reserving nothing.
  The demo sets 30 s for the lexicon host (10 s at first; raised 2026-11-17, Björn, after a test conversation left two
  lookups unchecked: the assistant fired a batch of searches at once and the later ones were refused; the server still
  sees at most two requests a second); without it the queue stays unbounded, so the parliament profile behaves as
  before.
- **Reply posted** 2026-11-17 on #137 (Björn's ok): the demo on his lexicon and tango, his proxy (dates that do not
  move, PR offers), questions (`docs/upstream/tematres-137-reply-draft.md`).

## 2026-11-17: the project's TemaTres test instance in the TemaTres demo

- **Why** (Björn, 2026-11-17): the second reply on tematres/TemaTres-Vocabulary-Server#137
  (`docs/upstream/tematres-137-reply-2-draft.md`) offers the maintainer changes to TemaTres's side to try before they
  become PRs, first a session-free web service. They are tried on the project's own instance, run from the tematres-test
  project, so the demo should reach it too.
- **What**: `unesco-test`, "UNESCO Thesaurus (English), test copy on vocab.hagstrom.nu", at
  `https://vocab.hagstrom.nu/unesco/` (a plain TemaTres 4.0 with the UNESCO Thesaurus, CC BY-SA 3.0 IGO, attribution in
  its rights field; concept URIs `/unesco/skos/<id>`). Listed after the lexicon; UNESCO on vocabularyserver.com stays
  the default. `TEMATRES_ALLOWED_DOMAINS` gains `vocab.hagstrom.nu`; no host policy, as it is our own server, so the
  service's 5 a second applies.
- **Checked**: a search answer recorded live from the instance (`tests/fixtures/unesco-test-search-universal.json`) is
  read correctly, and requests go only to its base. The recorded answer already came with `Cache-Control: public` and
  no cookie, the session-free web service being in place there.

## 2026-11-18: a vocabulary can be answered from a snapshot, revalidated once a minute

- **Why** (Björn, 2026-11-18): a vocabulary tool call took 0.3-0.5 s, and repeated calls were no faster. The core's
  cache uses the Workers Cache API, which does nothing on a `*.workers.dev` host, so every call went to TemaTres (the
  Worker logs showed `cache_hit: false` on three identical calls in a row). A small vocabulary fits in memory whole,
  and its server can say cheaply whether it changed.
- **What**: `VocabExt.snapshotUrl` names a full snapshot of a known vocabulary: NDJSON, one SKOS concept per line
  (`packages/profile-skos/src/snapshot.ts`). It is loaded once per process or isolate and kept in memory; after a
  minute the next call asks again with `If-None-Match`/`If-Modified-Since`, a 304 keeps the copy, a 200 replaces it.
  Generic: any server that publishes such a file can be a source; the adapter stays the vocabulary's own.
- **Only complete answers from the snapshot**: an id or a search the snapshot has no answer for (a concept added since
  the file was written), a concept that refers to one the snapshot lacks, scheme information, and every call while the
  file cannot be had go to the live adapter as before. A failed refresh keeps the copy and asks a minute later (a
  changed file that is no snapshot leaves none since 2026-12-08, see that entry); a
  failed first load is not retried for a minute. The URL passes the deployment's guards on every call, so one service's
  loaded snapshot is never used by a service that may not reach its host.
- **What changes in answers** (before/after, rule 8), when the snapshot answers:
  - a concept's `ext` is `{ snapshot: { lastModified } }` instead of `ext.tematres`: no code, meta-term flag, relation
    sub-types, other relation types, target vocabularies or partial matches, as the SKOS export does not carry them;
  - mappings carry type and URI only, without the label and target vocabulary name the live service gives;
  - search and suggestion hits have `lang` and no `ext.tematres` (index, meta-term flag);
  - `hiddenLabels` are filled and searched, and never shown as the matched label (live: filled from TemaTres's
    sub-relation code H since 2026-12-08, see that entry, but search is TemaTres's own and may name a hidden term as
    the matched label);
  - relations are in label order (root collation at base strength, so "ä" sorts as "a", as TemaTres orders them;
    Svada's known answer for the narrower concepts of 36 stays the same), and the path follows the first broader concept by URI (in a polyhierarchy it may
    differ from TemaTres's `fetchUp`);
  - search hits: preferred-label matches first (exact, prefix, a word start anywhere in the label, inside a word), then
    matches on other labels with the label that matched; suggestions: prefix or word-start matches only, at most 50;
  - editorial notes are shown, as from the live service, but typed `editorialNote` (live: `note` with
    `sourceType: "ED"`; likewise `changeNote`/`example` for CH/EX), and no note has a `sourceType` (TemaTres's export writes its editorial notes, ED, as
    `skos:editorialNote` and never writes private ones, NP; tematres-test, 2026-11-18); NB notes are missing, as the
    export writes them as `dc:source`;
  - a grouping (meta) term is a plain concept in the export, so answers from the snapshot do not mark it (Svada's
    three top concepts are such terms);
  - top concepts come from the snapshot only when it marks them with `topConceptOf`; otherwise from the live service
    (a concept without a broader one may be outside the hierarchy, and TemaTres does not list those);
  - a change in the vocabulary shows after the server rewrites the file plus at most a minute. The server must replace
    the file atomically: a partial file that still parses would be taken as the whole vocabulary.
  - The log line gains `source` and `snapshot_loaded`. Not changed: the server instructions still say the tools read
    "live from the vocabulary service", and `vocab_suggest` still says "start with or contain"; the copy is at most a
    minute behind the file, and a suggestion that only matches inside a word goes to the live service when nothing
    else matches.
- **A load other calls wait for** (review, 2026-11-18): on Workers a request's I/O ends with the request, so a load
  started by a request that went away may never settle. Each caller waits on its own timer for at most 15 s and then
  answers from the copy it has or live, and a load older than that is started afresh; the same rule as the core's host
  throttle (2026-11-16).
- **Measured**: parsing the UNESCO test copy's 2 MB snapshot (4,500 concepts) takes about 10 ms on a laptop. Against
  the live file: the three known answers of `tematres-test/testinstans/kanda-svar/unesco.json` match; the first call
  took 370 ms (the load), the next 0-3 ms, and the conditional request a minute later got `304`.
- **Where**: `unesco-test` in the TemaTres demo, whose server already publishes `dumps/unesco.ndjson`; Svada since
  begrepp.hagstrom.nu publishes `dumps/svada.ndjson` (tematres-test, 2026-11-18: rewritten every minute when changed,
  `topConceptOf` on its top concepts, 304 through Caddy with and without gzip; checked here the same day), in both the
  several-service Worker and host-vocab.

## 2026-11-18: every vocabulary answer names its source: the vocabulary, its creator and URI

- **Why** (Björn, 2026-11-18): in tematres/TemaTres-Vocabulary-Server#137 the maintainer explained "accreditation" as
  attribution to a responsible subject, and our reply of 2026-11-17 promised that every answer would name the lexicon
  and its authors, not only the entry's URI. Until now the answer named only the vocabulary's id.
- **What** (`packages/profile-skos/src/tools.ts`): every tool that answers about concepts (search, suggest, get
  concept, broader, narrower, related, top concepts) adds `source` to its JSON (`title`, `creator`, `publisher`, `uri`,
  `modified`, each as the vocabulary's own scheme data gives it, each capped at 300 characters) and a closing Markdown
  line "Source: <title>, by <creator>. <URI> (last changed …)", passed as the trailer so truncation keeps it.
  `vocab_scheme_info` is unchanged: it is the source. The server instructions now ask the model to name the source as
  each answer gives it, with the concept URIs.
- **Memory**: per set of tools (one service), so two services in one isolate never share it (the TemaTres demo cannot
  touch the Svada service's source), keyed by vocabulary id, adapter and base URL (a vocabulary reached by base URL by
  adapter and base URL without its final slash, so `/vocab` and `/vocab/` are one). The deployment's own vocabularies
  are never evicted; besides them at most 100 reached by base URL are kept, the oldest evicted first. The scheme
  is read once per vocabulary and hour, in parallel with the first answer; calls racing on a cold memory share one read.
- **Waiting**: the source's read starts before the answer's own requests (so on a throttled host it is not queued
  behind them). An answer waits for it only while the vocabulary's entry is not fresh, and only until 3 s after that
  read began, so a burst of answers arriving during a hang waits once, together. Each answer has its own timer, set to
  the time left until that moment: on Workers a timer dies with the request that set it (as recorded for the throttle
  and the snapshot), so no answer waits on another's. A
  read that fails, answers with nothing usable, or is not done in 3 s leaves the last source (or the stand-in) standing
  for five minutes, so while a vocabulary service hangs answers wait at most once in five minutes, and then at most
  3 s. A read pending for 15 s is taken as lost (on Workers it dies with the request that started it) and started
  again; only the latest read may write. Cost on the demo: one 200 ms
  rate-limit token (its burst is 1), and on terminologias.filo.uba.ar one 500 ms throttle slot, once an hour.
- **Failure**: a source never fails an answer, and an answer's own error wins. If the scheme cannot be read, or
  answers with neither title, creator nor publisher, the last
  source read stands (or, the first time, the deployment's title, else the id, with the base URL), and the read is
  tried again after five minutes.
- **Text from upstream**: each field is cleaned when read, for JSON as for Markdown: line breaks and control
  characters become spaces, at most 300 characters (the stand-in's title too). The URI is never cut, since a cut one
  names nothing: it is kept only if http(s), without spaces or control characters and at most 300 characters, else
  the last good one or the base URL; the stand-in's base URL as given (at most 500 characters, as the argument allows). In Markdown title, creator, publisher and date are also shown with `sanitizeInline`, as
  labels are; the URI with `safeUrlText`.
- **Left as they are** (Codex, 2026-11-19): (1) a `vocab_get_concept` JSON answer too large for the character limit
  (default 50,000) is replaced whole by the core's truncation notice, source included, as is a list answer that does
  not fit even with `concepts` emptied; there is then no answer to attribute. The other six tools shrink their
  top-level `concepts` and keep `source`. (The profile's other shrinkable keys sit inside `concept`, where the core does
  not look; a separate matter.) (2) At a character limit too small for the source line and the truncation marker
  together (at most about 2,800 characters with every field 300 pipes, each escaped to two; the default is 50,000) the
  core keeps only the start of the trailer. (3) The core cached any 2xx answer before the adapter parsed it, so a
  malformed 200, or a well-formed one with nothing usable, came back from the cache for the scheme TTL. Fixed
  separately on 2026-11-19 (next entry): such answers are no longer cached. (1) changed for `vocab_get_concept` on
  2026-11-19: see "one concept in JSON is cut inside the concept".
- **Output change**: a new field in JSON and a new last line in Markdown for seven tools; nothing removed or renamed.
  Not a CKAN tool, so rule 4 does not apply. Tests: `packages/profile-skos/tests/profile.test.ts` ("the source of every
  answer", twenty-four tests), a smoke case (`source.title` of Svada concept 10), the snapshot and host tests now count the
  scheme read apart from the answer's requests, and `host.test.ts` checks that the demo's refused call leaves Svada's
  source untouched. Mutations caught: the hour, the five minutes, the retry, the key, a memory shared between
  services, the trailer, the 3 s bound, recording a slow read, the 15 s restart, latest-read-only writes, protecting
  the deployment's vocabularies, the error waiting for the source, the field cap, keeping the last source; after the
  Codex pass also a timer per answer instead of per read, evicting any entry, the final-slash key, the stand-in cap,
  an empty scheme overwriting the last source, a non-http URI, control characters, and the production timings
  (pinned in a test); after the second mcp-reviewer pass also an answer with no timer of its own (its request's timer
  dropped, as on Workers), a timed-out wait forgetting the read (so a late read could not write), the last good URI,
  and a cut URI.
- **Reviewed** (mcp-reviewer, 2026-11-18): the first version kept one memory per module, awaited a shared read without
  a timer (a read lost with another request could hold every answer for an hour), appended the line to the body (cut by
  truncation) and pinned too little in tests; the second pass found that a wait that ran out recorded nothing (so every
  later answer waited 3 s), eviction of the deployment's own vocabularies and late writes by superseded reads; all
  changed as above. Codex (OpenAI, 2026-11-19, run by Björn on 6ded2ba): JSON fields not cleaned, a burst waiting 3 s
  each (one timer per answer), the deployment's vocabularies evictable when they alone fill the memory, an empty scheme
  answer overwriting the last source, `/vocab` and `/vocab/` as two vocabularies, the stand-in not capped, timings not
  pinned; all changed as above; three points left as they are (above). mcp-reviewer on those changes (2026-11-19): one
  timer per read let an answer on Workers wait on a timer dropped with another request (so it could hang until the
  runtime cancelled it); changed back to a timer per answer, ending when the read's 3 s end. Also: a URI over 300
  characters was cut (now never cut), no test for a late read writing or for the last good URI (added), and the three
  points left as they are were stated wider or narrower than the code (corrected).

## 2026-11-19: the HTTP cache keeps only answers the caller can use

- **Why**: Codex and mcp-reviewer (review of the source of every answer, above): the core cached every 2xx body before
  the adapter parsed it. A TemaTres service that answered once with a maintenance page, invalid JSON or an empty scheme
  record under status 200 kept failing from the cache for the TTL (an hour for the scheme and the SKOS export, five minutes for terms),
  for every cached TemaTres call, after the service had recovered.
- **What**: `FetchOptions.cache` takes an optional `accept(answer)` (`packages/profile-contract/src/index.ts`); the core
  caches a 2xx body only when it returns exactly `true`, and not when it throws (`packages/core/src/net/client.ts`).
  Without it, every 2xx is cached as before, so no other profile changes (CKAN untouched; rule 4). The core names no
  backend: the check is the caller's.
- **TemaTres** (`packages/profile-skos/src/adapters/tematres/`): the vocabulary's own data (`fetchVocabularyData`, an
  hour) is cached only if it parses and names the vocabulary (a title, author or publisher with a character that is
  neither white space nor a control character, the rule the source of every answer uses). The term tasks keep the
  core's default (every 2xx, five minutes): checking them would make a service that keeps answering with a page be
  asked on every call. The SKOS export (`xml.php?skosMeta=1`, an hour) is cached only if it looks like RDF/XML (it
  starts with a tag, and is not HTML by content type or by a leading doctype or html tag). A 200 that does not is not
  cached and is remembered as a refusal for five minutes (a 4xx for an hour, as before), so a passing page does not hold
  the default URI pattern for an hour, and a page that stays is asked once in five minutes, not on every call. RDF/XML
  without a top concept is the vocabulary's real answer and is cached.
- **Cost**: the scheme is parsed twice on a cache miss (once to accept it, once to use it). A vocabulary reached by
  base URL whose scheme never parses (not a TemaTres service) is asked for it on each `vocab_scheme_info` call; the
  source of every answer asks at most once in five minutes.
- **Tests**: `packages/core/tests/client.test.ts` (refused, accepted, a check that throws, a truthy non-boolean);
  `packages/profile-skos/tests/profile.test.ts` ("the HTTP cache keeps only answers the profile can use", six tests,
  with the cache on). Mutations caught: the core ignoring `accept`, a truthy result accepted, a throwing check caching,
  the scheme rule reduced to the title, blanks counted as a name, term tasks not cached, each of the three halves of
  the RDF check, a 200 page not remembered, remembered for an hour, and the export cached whatever it is.
- **Also in this commit**: the test "a burst of answers during a hang waits once" (the source of every answer) no
  longer measures wall-clock time, which failed once under a full parallel run; it records the delay each answer's
  timer is set to and requires each at most the time left of the read's wait.
- **Reviewed** (mcp-reviewer, 2026-11-19): a page that stays was asked on every call (now five minutes); the RDF check's
  halves and the author- or publisher-only scheme were untested; the scheme rule differed from the source's (blanks);
  an empty or plain-text export answer was cached for the hour; a doc comment displaced in the core client; the burst
  test's rewrite unrecorded. All changed as above.

## 2026-11-19: one concept in JSON is cut inside the concept, and keeps its source

- **Why**: a `vocab_get_concept` JSON answer is `{ vocab, concept, source }`. The core shrinks top-level lists only,
  so an answer above the character limit (default 50,000; thousands of narrower concepts, or very long notes) was
  replaced whole by the core's notice: the model got neither the concept nor its source. Markdown already kept its
  start and its source line.
- **What**: `fitConceptAnswer` in `packages/profile-skos/src/tools.ts`, called for JSON only, before
  `ctx.output.json`, with `ctx.limits.characterLimit`. An answer that fits is passed on untouched (no new field).
  Otherwise the answer is rebuilt from its frame (`vocab`, the concept's `id`, `uri`, `prefLabel`, `lang`, and
  `source`, never cut) by filling in order of value: (1) the notes: as many as fit at their shortest, with room kept
  for the least everything else can cost, and up to half the room; (2) `created` and `modified`, each only if what
  follows can still be paid for at its least; (3) the lists in the order `broader`, `path`, `altLabels`, `hiddenLabels`, `mappings`, `related`, `narrower`:
  a list is taken whole only if the least the lists after it can cost still fits, otherwise the longest start that
  fits, and the ones after it get nothing; (4) `ext`, if it fits; (5) the notes again, with all that is left. Notes are
  fitted in their order and shared like water: a note smaller than the level stays whole, a note whose shortest cut is
  above it gets that, the others are cut to the level. A cut note keeps at least 200 characters (code points: an emoji
  counts as one), is never cut inside a character, and ends in " … [cut]"; notes that do not fit at their shortest are
  left out from the end. The answer then carries `_truncated: true` (the core's name), `_cut`
  (`{ <list or field>: { shown, total } }` for every list, field or `ext` cut or left out) and `_note`, a sentence for
  the model that names `vocab_narrower`, `vocab_related` and `vocab_broader` ("one list each, themselves within the
  same limit"). The order is by what the model can get elsewhere and what says least: the notes (the definition) are
  only here. Every step keeps room for what follows at its least (each later part whole or its `_cut` entry,
  whichever is less; for the lists, the next ones whole up to one cut with all after it), so neither the optional
  fields, the lists nor `ext` can cost a whole note, only characters of a cut one; and once a limit gives a fitted
  answer, every larger limit does. An empty list is never reported as cut.
- **Fitting**: one fill. The bare frame (with an empty `_cut`) decides first whether anything can fit. `_cut` is paid
  for as it grows (the notes' entry at its widest, a few digits at most to spare), each entry at its exact size with a comma; the first entry has none, so that character is given
  back, and in the one case where no entry is made the fill is repeated without it. When something divisible takes
  the remainder (a list, a note), the answer ends within a single entry of the limit; when what is left out is
  indivisible (a label of 60,000 characters), the answer is as short as what remains. If even the frame and what
  `_cut` must say do not fit, the answer is left to the core's notice, which then carries neither the concept nor its
  source.
- **Both channels**: unchanged mechanism. The fitted object is at most the limit as compact JSON, so the core sends
  it as it is and builds `structuredContent` by parsing that text.
- **Rejected**: (a) nested shrink paths in the core and the contract (`concept.narrower` in `shrinkableKeys`), the
  idea noted on 2026-11-09: it changes the profile API and the function CKAN's output passes through (rule 4), cuts
  lists only, so one long definition would still empty every list before it and then be dropped whole, and the core
  cannot say which tool gives the rest (profiles own model-facing text, rule 3). (b) Running the core's
  `truncateJson` on the concept alone with the profile's keys: same weakness with long notes, and `_original_count`
  names one list without saying which. (c) Moving `source` first or flattening the concept to the top level: changes
  the JSON shape of every answer to help the rare one. (d) Paging arguments on `vocab_get_concept`: a change to the
  frozen tool surface. (e) Cutting the text and closing the JSON by hand: fragile, and the two channels would differ.
- **Limits**: a character limit too small for the frame (about 1,000 characters with ordinary values and every
  list filled; a hostile label is not cut) still gets the core's notice, as before, decided before any other work.
  With too little room for even the first note at 200 characters, the lists may take what there is.
  `vocab_narrower` and the other list tools are themselves cut at the limit (their `concepts` shrink, with the
  count), so a list above the limit cannot be read whole through any tool; paging would be a separate decision. The
  profile's `shrinkableKeys` still lists keys that sit inside `concept`, where the core does not look; left as is. A
  list answer that does not fit even with `concepts` emptied is unchanged (not reachable with the source capped).
- **Cost** (of `fitConceptAnswer`; when it leaves the answer to the core, the core then serializes it as before):
  nothing when the answer fits beyond one `JSON.stringify`. Otherwise, linear in what upstream sent: each list entry
  measured once (at most the limit's count of entries per list) and each note once (its fixed part, which comes from
  upstream too, and its text capped at the limit); a note that cannot fit even at its shortest in the most room there
  is is left out at once, and of the rest at most the limit's count are fitted. The rest is bounded by the limit, not
  by upstream: at most two fills, each with two note fits; the number of notes comes from their shortest sizes, the
  water level by binary search, and each cut note is searched by serializing only its text's prefix. A label of
  megabytes is decided after two serializations. Tests bound the call count (a list of 200,000, a 2 MB label), the
  characters serialized (a note with a 1 MB `sourceType` among 600) and the time (50,000 tiny notes).
- **Output change**: only answers that were replaced by the notice before; three new top-level fields on those.
  Markdown and the six other tools unchanged; the frozen tool surface unchanged.
- **Tests**: `packages/profile-skos/tests/profile.test.ts`, "one concept in JSON at the character limit"
  (thirty tests, end to end through MCP and on the function). Cases: 3,000 narrower concepts (one more would pass
  the limit); a 120,000-character note taking the room left; long notes and a long list (the notes about half); lists
  given up in order, end to end and at every limit (a list partly kept, those after it empty; once one is cut, a later
  list of tiny entries gets nothing); a small limit; huge `created`, `modified` and `ext` left out and reported with a
  short definition kept, and never pushing the answer over the limit at any limit; `created` and `modified` before the
  lists and `ext` after them; 300 notes; equal notes of emoji; notes of emoji keeping 200 emoji; a note whose 200th
  character is an emoji, at every limit; notes before any list at every limit; `ext` never costing a whole note at
  every limit; more room never fewer notes; an exact-fit limit and one a little larger; a cut list coming back whole at
  an exact fit; a useful note after 1,000 that never fit; a note fitting the limit but not the room; bounded work
  (time, characters, calls); a limit below the frame; Markdown unchanged, also for an oversized concept; and, at every
  limit, once an answer is fitted every larger limit gives a fitted one (never left to the core), also with optional
  fields of 19 to 300 characters and an adapter's empty `ext`, at every limit; an optional field never costing the
  definition, nor dropped again with more room. Mutations caught:
  the entry for `ext` reserved through the lists, the later lists' entries, a whole list ignoring the rest, the notes
  ignoring the rest, an optional field's entry, an entry one character short, the comma given back, the floor in
  UTF-16 units, the cap before the filter, `modified` treated as optional, the first pass sized for the count, the
  level ignoring minimums, strict list order, the frame floor, the 200-character floor, the half-character guard, the
  list cap, hopeless notes kept, a swap in the list order, `ext` always kept, `ext`'s entry unpaid, an optional field taking room blindly, `ext`'s entry reserved when it
  whole is cheaper, an empty list cut, the notes' reserve, the lists' least ignored.
- **Reviewed** (2026-11-19): written by a Fable agent without our proposal (nested shrink paths in the core),
  which it rejected (above); then mcp-reviewer and Codex on that version. They found: every probe re-serialized the
  whole answer (70 to 120 serializations for an answer that could never fit); an optional field or a large `ext`
  could cost the whole concept, and `ext` was emptied only after the notes; the half-limit note budget left room
  unused; the note-length search was not monotonic and could cut inside a character; three behaviours and the order
  were not pinned by tests; cost and limits stated wrongly. Rewritten as a fill by value. Second pass,
  mcp-reviewer and Codex on def7d55: fitting notes tried every count with a sort each (quadratic; 50,000 tiny notes,
  about 1 MB, took tens of seconds) and re-serialized a note's other upstream fields with every probe (a 1 MB
  `sourceType`, gigabytes); the floor used the largest `_cut` and gave up when a smaller answer fitted; the candidate
  was chosen by size; a cut note could keep 199 characters when the 200th split a character; the test of 3,000
  narrower concepts had been loosened; cost and closeness stated wider than the code. All changed as above. Third
  pass, mcp-reviewer: the notes' second fit could lose a note; parts of the order and Markdown for an oversized
  concept were not pinned; a note fitting the limit but never the room could keep the others out; four fills, not
  three; cost stated as arithmetic. Codex on the result: a cut list could not come back whole (its own reserve), the
  floor counted UTF-16 units (100 emoji passed), the note cap came before the filter, `modified` was untested, the cost
  claim stopped at the function. Fixing those, property tests over every limit found the multi-pass reserves
  overrunning or under-using the limit at boundaries; rewritten as one fill paying for `_cut` exactly, with notes
  counted by their shortest sizes and shared like water. Fourth pass, mcp-reviewer on that: an optional field was taken
  without keeping room for what follows (left to the core, or costing the definition, with any date longer than
  TemaTres' 19 characters); `ext`'s entry was reserved even when `ext` whole is cheaper; an empty list could be
  reported as cut; stale comments. All changed as above. The steps (Fable's version and the rewrites) are one commit.

## 2026-11-19: follow-ups from the reviews

- **The CKAN ecosystem's README cache keeps only READMEs** (`packages/profile-ckan-ecosystem/src/tools.ts`). A README
  from raw.githubusercontent.com was cached for a day as any 2xx, so an HTML page in its place (a proxy's or a
  firewall's page under status 200) would stand for the day. Now the cache's `accept` refuses an HTML answer (by
  content type or a leading doctype or html tag), and such an answer is reported as an unreadable README instead of
  being read for its opening (no "HTTP 200" in the note). A README with no prose is still a real answer and is cached.
  Same failure class as "the HTTP cache keeps only answers the caller can use" (above). A README whose file itself
  begins with an html tag or doctype would count as a page (none known in the index). Test:
  `packages/profile-ckan-ecosystem/tests/contract.test.ts`: a page refused by either signal, in Markdown and JSON; a
  README with no prose, or opening with its own `<p align="center">`, `<h1>` or a comment, still cached and read.
  Mutations caught: accepting everything, no HTML check on reading, any leading tag taken for HTML, a no-prose README
  not cached.
- **The SKOS profile's shrinkable keys are only `concepts`.** The others (`results`, `narrower`, `related`, `broader`,
  `altLabels`, `notes`, `mappings`) are never top-level in any answer, so the core never used them; one concept's lists
  are fitted by the profile ("one concept in JSON is cut inside the concept", above). No behaviour change; a test now
  pins that a list tool at the limit shrinks `concepts` and keeps its source (the `_note` relies on it).
- **A source field is cut at a whole character** (`field()` in `packages/profile-skos/src/tools.ts`), with the same
  `prefix` as the notes, so a 300-character cap never leaves half of an emoji. Test: the hostile-text source test, with
  a title of 400 emoji; mutation caught: the old `slice`.
- **The CKAN ecosystem cuts at whole characters too** (follow-up, same day). `short()` (descriptions and plugin lists
  in search rows) and the end of `readmeOpening` cut by UTF-16 unit and could leave half of an emoji; both now use
  `wholePrefix` (`packages/profile-ckan-ecosystem/src/data.ts`), the same rule as the SKOS profile's `prefix` (profiles
  do not share code; the core has no such helper). The first slice in `readmeOpening` stays as it is: it is only
  searched for a space. The helper is a copy of the SKOS profile's `prefix`; moving it into the core would change the
  core's surface for three lines, left for when a third profile needs it. Tests: `data.test.ts` (cuts at whole
  characters, exact values, a late space), `contract.test.ts` (a long description, exact value); mutations caught at
  both cut sites.


## 2026-11-19: ondata's CKAN changes since cb2119d reviewed (upstream watch, issue #1)

23 commits on ondata/ckan-mcp-server between `cb2119d` and `c3d7dc0` (origin/main on 2026-11-19): three code
commits, ported below, two release commits, and eighteen data and docs commits (`chore(data):` telemetry and download
updates, two `docs(log):` live-check notes), which the watch ignores. The watch baseline moves to `c3d7dc0`. The
parity reference stays at `09e8cdc` (the recordings and the clone are unchanged).

- **Ported: `9e52cfa`** (#598): `ckan_find_portals` reads null registry fields as empty (the `language` filter failed
  on every call: 3 of 945 active portals have no default locale); data.gov.au routed to its `/data` API base, Data.NSW
  added to `portals.json`; the "Full JSON metadata" links and `api_json_url` built on the routed base
  (`getPortalActionBase`, in `packages/profile-ckan/src/utils/portal-config.ts`). Deviation D15. ondata has no test
  for the links; two new ones in `package-show-formatting.test.ts`.
- **Ported: `81fad15`** (#600): data.europa.eu in `portals.json` as a migrated portal whose notice says it is not
  CKAN and points to `sparql_query`; `ckan_find_portals` takes `response_format` (JSON through the core's JSON result,
  errors through `formatError`). Deviation D16; the `tools/list` entry is checked against ondata's with exactly this
  change applied. ondata's `docs/JSON-OUTPUT.md` change has no counterpart here.
- **Ported: `bbb4a26`** (#603): `ckan_datastore_search` `q` as a string or `{ column: word }` (sent JSON-encoded); a
  409 hint on `datastore_search` for "full text search is not supported". Deviation D17, `tools/list` checked as D16.
- **Dismissed: `ae9cab2`, `2f84a9d`** (v0.4.143, v0.4.144): version bumps and release notes, releasing #598 and #600;
  no other runtime change. Our version is our own (D13).
- `portals.json` is now byte-identical to ondata's at `c3d7dc0`; the tool texts of `ckan_find_portals` and
  `ckan_datastore_search` and the new hint are ondata's, byte for byte. 14 ondata tests (grep count) ported with
  unchanged expectations, each failing with its change reverted except two that pin existing behaviour; five new
  tests for branches ondata does not test (`docs/test-parity.md`). Reviewed by `mcp-reviewer` before the commit. D15 to D17 leave the deviation list when the parity baseline moves past them.

## 2026-11-20: D10 (undeclared gzip) is not worth reporting to ondata

Checked whether ondata's Worker users meet the gap D10 closes (a gzip body without `Content-Encoding` is unpacked by
ondata's Node path, not by its Worker). ondata added the magic-byte unpacking on 2026-02-01 ("Fix compressed datastore
responses", v0.4.29) for the DataStore of dati.comune.messina.it. Two requests on 2026-11-20 (honest User-Agent, two
seconds apart): with `Accept-Encoding: identity` (ondata's Worker) Messina answers plain JSON; with `gzip, deflate,
br` (ondata's Node path) it answers Brotli and says so in `Content-Encoding: br`. No portal in our 133 recorded
requests to 9 hosts sends undeclared gzip either. So no user-facing failure is known; D10 stays a deviation, not a
report. Revisit only if a portal is seen sending gzip without the header.


## 2026-11-21: TemaTres's term count is not a concept count; a tool for a random concept

- **Why**: `vocab_scheme_info` gave TemaTres's `cant_terms` as the number of concepts (`scheme.conceptCount`,
  Markdown `- **Concepts**: N`). `cant_terms` counts every accepted term, alternative (non-preferred) terms included
  (`ARRAYcantTerms4Thes`, fun.sql.php: `count(*)` over `tema` with `estado_id = 13`): Svada has 23 concepts and 16
  alternative terms, and `cant_terms` is 39. A model told a user "the vocabulary has 39 concepts".
- **What, scheme information** (a JSON shape change in our own profile; rule 4 does not apply, but clients of the
  production service see it):
  - `scheme.conceptCount` (from `cant_terms`) is now `scheme.termCount`; Markdown `- **Terms, preferred and
    alternative**: 39 (not the number of concepts, which is not known here)` replaces `- **Concepts**: 39`; with a
    loaded snapshot, which gives the number of concepts, the line ends at "(not the number of concepts)". The tool description says that
    `termCount` is not the number of concepts.
  - `scheme.conceptCount` is given only where the number is known: when the vocabulary's snapshot is loaded, the
    number of concepts it holds, with `scheme.ext.snapshot.lastModified`; Markdown `- **Concepts**: 17 (in the
    vocabulary's snapshot of <Last-Modified>)`. Scheme information never loads the snapshot for this (it reads only a
    copy already in memory, through the same URL guards), and a file cut at the 200,000 concepts read gives no count.
  - Before/after (rule 8), Svada from the recorded answers: JSON `"conceptCount": 39` → `"termCount": 39`; Markdown
    line as above; nothing else changes. Migration: a client that read `conceptCount` reads `termCount` for the same
    number, and treats it as terms.
- **What, `vocab_random_concept`**: one concept picked at random, answered as `vocab_get_concept` (the same concept
  JSON and Markdown, the source, JSON fitted by `fitConceptAnswer`). Arguments `vocab` and `response_format`.
  Read-only, not idempotent (a new entry in the frozen surface, `tests/frozen-tools.json`; nothing existing changes).
  - The adapter contract gets an optional `randomConcept`; a backend without it, or one that cannot pick, gives
    `RandomConceptNotOfferedError` ("does not offer a random concept", with a hint to browse or search instead).
  - TemaTres: services.php `randomTerm` (in TemaTres 3.6.1 and 4.0; SQLrandomTerms picks one accepted, preferred term,
    `ORDER BY rand()`), added to the adapter's task list and asked without the HTTP cache (a cached pick would always
    be the same one), then the concept by its id as `vocab_get_concept` reads it. A TemaTres without the task answers
    with its XML page for an unknown task ("invalid task param"); that, and only that, becomes the not-offered error.
  - Snapshot: when a snapshot is loaded, a concept is picked among its concepts with equal chance, without a request;
    one the snapshot cannot answer whole (a relation outside it) is read live by its id. Without a snapshot the live
    service picks.
  - Server instructions name the tool for "show me a random term". Smoke: one case with a known part of the answer
    (`source.title`), since the concept varies.
- **Reviewed** (mcp-reviewer, 2026-11-21): no BLOCKER. Fixed: `randomTerm` was tested only against a shape the test
  wrote, so the real answer is now recorded (`fixtures/tematres/random-term.body`, TemaTres 4.0) and the tests build
  on it, with a row in `docs/tematres-api-derisking.md`; a cut snapshot giving no concept count now has a test through
  `vocab_scheme_info`; a concept picked from the snapshot that the live service no longer has now lets the live
  service pick, instead of "the vocabulary may be empty"; the description and the Markdown line say that without
  `conceptCount` the number of concepts is not known and must not be derived from `termCount`; `docs/vocab-service.md`
  names the random tool's concept id in the log and that its pick is not cached. The snapshot's count is the number of
  lines it could read (a line without a usable label or URI is skipped), recorded as such.
- **Meta-terms.** The recorded `randomTerm` answer was a meta-term ("Styrning och regler", `isMetaTerm: 1`, a grouping
  term): TemaTres picks among them too, and the SKOS export (so the snapshot) carries them as ordinary concepts
  without the flag. Both paths therefore may give a grouping term. Kept on purpose (Björn, 2026-11-21): a grouping
  term is a concept in the SKOS export, the answer shows its narrower concepts, and the snapshot could only guess
  which concepts are grouping terms, so skipping them on one path would make the two paths disagree.

## 2026-11-23: An instance's own note types; Svada's change notes as skos:changeNote

- **Why**: TemaTres's web service gives a custom note type by its code only. Svada's change notes (`CH`) came out as
  plain notes (`note`) when a concept was read live (concept 55, recorded as `fixtures/tematres/notes-55.body`), while its SKOS export, and so the
  snapshot, has them as `skos:changeNote`. The same concept read two ways gave two note types.
- **What**: a deployment may declare the SKOS property of an instance's own note codes (`VocabExt.noteTypes`, e.g.
  `{ CH: "changeNote" }`); the TemaTres adapter uses it before its built-in codes, and only for the instance's own
  keys (an inherited key is no declaration). Private notes (`NP`) stay hidden. Both hosts declare it for Svada.
- **Before/after** (rule 8): a live answer for a concept with a `CH` note gives that note `type: "changeNote"`
  instead of `type: "note"`, and in Markdown the heading `## Change note (sv)` instead of `## Note (sv)`; nothing else
  changes. A snapshot answer is unchanged.
- **Only CH for Svada**: the live/snapshot difference recorded for `ED` and `EX` (2026-11-18 entry) does not arise
  there: Svada's dump of 2026-11-23 holds 27 change notes and no editorial notes or examples. Another instance with
  such codes declares them the same way.
- **Also**: a code that is an inherited key of the built-in table (`constructor`, `__proto__`) was taken as a note
  type (JSON without `type`, Markdown heading `undefined`); now only the table's own keys count, as for the
  declaration.

## 2026-11-22: Changes to a vocabulary through the MCP: prepared against a proposed format

- **Why**: Björn wants Svada changed through the MCP. TemaTres has no write API; the two rounds of 2026-11-22 were made
  with php-cli scripts on the server. The tematres-test project builds a write API (preliminary study and plan first,
  the plan approved by Björn); the order and our requirements are in its handoff file of 2026-11-22. This side is
  prepared meanwhile, against the format we proposed there, so that only one file changes when the format is agreed.
- **What**:
  - `vocab_propose_changes` (a dry run: before, after and the change note per change, conflicts, a batch id; writes
    nothing) and `vocab_apply_changes` (the batch id only; `destructiveHint: true`). Offered only when a deployment
    gives a vocabulary `write: { url, keySetting }`, and only for those vocabularies, named by id in every call (no
    default: the reading tools' default may be another vocabulary with the same numeric ids; a base URL is refused, so
    a call never writes to a service the deployment did not name). No deployment has it yet.
  - The key is read from the core config at call time (`<PREFIX>_<keySetting>`) and must be printable ASCII without
    spaces; anything else counts as no key, so a malformed value never reaches an error message (a header value with a
    line break would). Sent only in the Authorization header, only over HTTPS; never in an instance object, an answer,
    an error or the telemetry. A write follows no redirect and is sent once, whatever the host's retry policy.
  - A refusal is answered with our text for its code; the service's message is never shown, neither for a refusal nor
    for a conflict.
  - The dry run is read fail-closed: an answer that does not account for every operation (by a change or a conflict),
    or that cannot be read whole, is an error with no id. A proposal too large to show whole is answered without its
    id. Conflicts come first, so no cut can lose them; a proposal with conflicts says not to apply it. Stopping such an
    apply is the service's job (the handoff asks for it); the MCP holds no state between the calls.
  - Markup is shown as stored whenever the markup written differs from the markup replaced (the plain text would hide
    a script or a dropped link attribute).
  - Apply takes no text, so nothing read from the vocabulary can shape a write: what is written is what the dry run
    showed. The descriptions say to change only what the user's material gives, to show the dry run, and to apply only
    after the user's explicit ok for that batch. A confirmed write is reported as written even if the rest of the
    answer is odd; an answer that does not say (a 5xx, an unreadable 2xx, no answer) is "may or may not have been
    written", with the hint to read back and not to apply again.
  - After an apply that may have written (not after a refusal that says nothing was written, nor when nothing was sent)
    the vocabulary is read live for an hour, the longest TTL of a cached live answer (TemaTres's scheme data): no
    snapshot, no cache read or write (`src/fresh.ts`), and the source line's memory reads the scheme again once. Every
    cached answer is then older than the write by more than its TTL. Per isolate; another isolate may answer from its
    cache until it expires, as before any write.
  - The wire format is provisional (replaced by the agreed one, 2026-11-23 entry) and kept in `src/adapters/tematres/write.ts` alone. The operation set follows the
    TemaTres proposal (`createMetaTerm`, note type codes, the three statuses); it is generalized when a second backend
    writes.
- **Who may call them**: the decision of 2026-11-14 to run without authentication rests on read-only tools and no
  secret in either Worker. A deployment with write access holds a key, and anyone with its URL could propose and
  apply. Decided 2026-11-22 (Björn): a password, see the next entry.
- **Reviewed**: mcp-reviewer, 2026-11-22: one blocker (a malformed key echoed by the runtime's header check) and eight
  should-fixes (fail-open dry-run parsing, truncation losing conflicts, a confirmed write reported as refused, the
  fresh window shorter than the scheme TTL and the source memory, `httpsOnly` without effect, markup hidden, no test
  for no-retry, a deployment's example in profile text), all fixed with a test each that fails without the fix.
- **Not yet**: a deployment with write access (first the test copy on vocab.hagstrom.nu, Svada only with Björn's ok;
  see who may call), the agreed format, smoke cases and evals for the change tools, and the frozen surface (the tools
  are absent from every deployment until then).

## 2026-11-22: The change tools sit behind a login, once, kept alive by refresh

**Decision (Björn)**: writing through the MCP needs a password; he does not want to log in regularly.

- **What**: a service of the several-service Worker may have a `login` (core `src/login.ts`). Its `/mcp` then answers
  only a request with an access token; anything else gets 401 with where to log in (RFC 9728). The login is OAuth 2.1
  with PKCE (S256), the way MCP clients (claude.ai, Claude Code) connect to a protected server: the client registers
  itself (RFC 7591), sends the person to a page where they type the password, and gets an access token (one hour) and
  a refresh token. Its endpoints sit under the service's path (`/<path>/authorize`, `/token`, `/register`); the
  discovery documents at the addresses RFC 9728 and RFC 8414 derive from it. It works the same for a private service
  at its secret path; the secret path then hides the service and the password guards it.
- **Logged in once**: a refresh token lives 90 days unused and is replaced at every refresh, so a client used at
  least once a quarter never asks again. The person logs in again only when the connector is added anew, or after
  the password or the signing secret changes, which ends every login at once.
- **Stateless, no library**: client ids, codes and tokens are HMAC-signed with a key derived from a signing secret, the
  service's id and the password, and carry their expiry. No storage is needed, every isolate accepts what another
  issued, and it runs on Workers and Node alike (Web Crypto only). Cloudflare's `workers-oauth-provider`, named to
  Björn first, was not used: it needs a KV namespace (eventually consistent, up to a minute, for rotating refresh
  tokens), wraps the whole Worker and fixes its routes when the Worker loads, which fits neither a secret path read at
  request time nor the several-service handler. The price of statelessness: a code can be redeemed more than once in
  its two minutes (PKCE still binds it to the client that asked), and a replaced refresh token stays valid until it
  expires. Revocation is the password or the signing secret.
- **Rules**: a password of at least 16 characters and a signing secret of 32-256 characters (generated at random),
  both secrets of the deployment; otherwise the service is off (404, one warning without a value). Redirect addresses
  are HTTPS, or HTTP to this machine for a command-line client; never a redirect to an address the client did not
  register, and a broken request to log in is shown on our own page, never sent to the client's address (registration
  is open, so a registered address is not a trusted one). Registration is open to anyone, so the login page names the
  host the code goes to, and a deployment can list the only hosts a client may be sent to (`redirectHosts`, e.g.
  claude.ai and localhost); a loopback address matches on any port (RFC 8252). The login page forbids framing, sends no
  referrer and is not cached; the password is compared in constant time and never shown or logged. No rate limit on
  the page (stateless): the password's length carries that.
- **The profile**: the SKOS profile offers the change tools only with `offerChanges: true`, which a host sets only
  for a service behind a login; a vocabulary's write access alone no longer offers them.
- **Reviewed**: mcp-reviewer, 2026-11-22: no blocker; a phishing path (a stranger registers their own address and
  sends the person a link to the genuine page) and missing tests, fixed with the host shown on the page, the
  deployment's redirect hosts and the tests; an open redirect for broken requests, two limits that contradicted each
  other, an unset login still listed, loopback ports and an optional `redirect_uri` at the token endpoint, all fixed
  with a test each that fails without the fix.
- **Not yet**: the host's write service (its login page text in `en`/`sv`, the secrets, the writable test
  vocabulary) waits for the write API on vocab.hagstrom.nu; a live check that claude.ai and Claude Code register,
  log in and refresh as expected.

## 2026-11-23: The change tools speak the write API's agreed format

- **Why**: tematres-test's plan for the write API (`docs/skriv-api-plan.md` there, sections 2.1-2.8 and 14) set the
  format, with our answers to its questions recorded in the handoff log of 2026-11-23. The provisional format of
  2026-11-22 is replaced, in `src/adapters/tematres/write.ts` and in the tools' schema; nothing else changes.
- **Request**: `POST <vocabulary>/write.php`, `{ action: "dryRun", vocabulary: <base URI>, reason, source, operations }`
  (flat, not under `batch`) and `{ action: "apply", batchId }`. The tools take the plan's operation fields as they are:
  a concept by `conceptId` (a number) or `conceptRef` (a concept the batch creates), a target likewise
  (`targetId`/`targetRef`), a place in a note by `heading` and one of `paragraph`, `listItemContaining`,
  `paragraphContaining`; `replaceNoteText` (words inside a paragraph, links kept), `addNote` with `sections` or
  `paragraphs`, `moveConcept` with `expectedBroaderId`, `setStatus` with `expectedStatus`, and per operation
  `reason`, `source`, `field` (`comment` on a new concept). Exactly one of each pair is checked before any request;
  a label with `<`, `>` or `"` is refused here as the service would. Texts are plain text, never HTML.
- **Dry run, fail-closed**: `ok: true` and `applicable` are required; `applicable` must be true exactly when there is
  no conflict, and only then is there a batch id (with conflicts the answer has none, and ours neither). Every
  operation still has to be accounted for. A new concept has no id until written; it is shown by its `conceptRef`.
  The service's warning codes are shown with our text (`linkRemoved`), an unknown one by its code.
- **Apply**: a 2xx with `applied: true` (and not `ok: false`) is a write, reported with the time, the backup, the changed concepts and the
  new concepts' ids (`created`). A 4xx with a known code, and a 503 with `transactionsUnavailable`, `dumpFailed` or
  `notInstalled` (refused before the transaction, the plan says), mean nothing was written: not marked, refused with our
  text, the conflict's place (`index`) and the wait the service asks for (`Retry-After`) passed on. Anything else,
  `serverError` and `outcomeUnknown` included, may have written: read fresh, "may or may not have been written".
  `serverError` is counted so on purpose: the plan says nothing was written, but the MCP cannot tell a rollback from a
  lost one, and the cost of the caution is one read back. `batchUsed` ("already written or used up", the plan says)
  is refused as nothing written now, but the vocabulary is read fresh after it and the hint says to read back and
  never to apply the batch again, since it may have been written earlier.
- **Fields from the service** are read as strictly as the request: a new concept's `conceptRef` by the request's
  pattern, `expiresAt` and `appliedAt` as ISO 8601 times (a malformed `expiresAt` makes the dry run unreadable, a
  malformed `appliedAt` is left out of a confirmed write).
- **Key**: exactly 64 hex characters, the API's form; anything else is no key and is never sent.
- **Reviewed**: mcp-reviewer, 2026-11-23: no blocker; seven of ten operation kinds and four groups of hints untested,
  and the too-large JSON answer's conflicts no longer asserted: tests added (every kind sent and compared field by
  field). The `batchUsed` hint claimed a write; "nothing written" accepted for any 5xx with the three codes (now 503
  only); `conceptRef` and `appliedAt` read loosely; a comment and two model-facing texts out of date: all fixed, each
  with a test that fails without it. The reviewer could not read the plan (outside the repository); its open points
  were checked against the plan by hand.
- **Not used**: the API's `info` action. The tools are offered by the deployment's configuration (and a login); a key
  without the right gets 403 `forbidden`, shown as such.


## 2026-11-24: The write test service, and a batch's status

- **Why**: tematres-test put the write API on the test instance (`https://vocab.hagstrom.nu/skrivprov/write.php`, a
  copy of Svada) with a key for this server, and added the `status` action we asked for (their plan, 2.5b).
- **Service**: `skrivprov` in host-services, private (secret path `SERVICES_SKRIVPROV_PATH`) and behind the core login
  (`SKRIVPROV_LOGIN_PASSWORD`, `SKRIVPROV_LOGIN_SIGNING_SECRET`; clients sent back only to claude.ai, localhost and
  127.0.0.1), with its own engine (`SKRIVPROV_*`, allowed host vocab.hagstrom.nu only). The only service that offers
  the change tools, for one vocabulary, `skrivprov`, read live (no snapshot) with the key `SKRIVPROV_WRITE_KEY`.
  Without the path, the password or the signing secret it is off (404); without the key it reads only.
- **Status**: a third change tool, `vocab_change_status`, asks `{ action: "status", batchId }` what became of a batch:
  `proposed` (not written so far), `applied` (with the apply's result; the vocabulary is then read fresh, as after an
  apply), `expired`, `stale`, `failed` (not written). Read fail-closed: `ok: true`, the same batch id and a known status
  are required. Only a refusal about the key or the id (401, 403, 404) is passed on; anything else (a server error, a
  limit, a code meant for apply, no answer) is "did not say what became of the batch", never "nothing was written". The
  hints after an unknown outcome or a used batch now send the model to this tool instead of reading back.
- **`serverError` at apply, changed from 2026-11-23**: a 500 with `serverError` now counts as nothing written by that
  request, not marked. The caution of 2026-11-23 rested on the MCP not being able to tell a rollback from a lost one;
  the plan (2.6, and tematres-test's log of 2026-11-24) now separates them: every failure after a commit has begun is
  `outcomeUnknown`, and `serverError` is given only before it, with the transaction rolled back. The batch may be
  `failed` or still `proposed` afterwards, which the status tool tells; the hint says to ask it first. A `serverError`
  on any other 5xx, `outcomeUnknown` and any other 5xx still count as possibly written.
- **Fields shown**: a backup's name and a log id are shown only in a safe form (file-name and id characters), in JSON as
  in Markdown.
- **Tried live**, from Björn's computer through a real MCP client and the real engine (not deployed), 2026-11-24:
  reading concept 18; a dry run of `replaceNoteText` on it (before, after, change note, an id); a dry run with a wrong
  `expected` (`staleText`, no id); status `proposed` for the first and `unknownBatch` for an invented id; with Björn's
  ok, that batch applied (backup, log entry, concept 18 changed, the change note written by the service), status
  `applied`, a second apply refused as `batchUsed`, and the concept read back with the new text. The three status
  answers are recorded as fixtures (`tests/fixtures/write/`).
- **Reviewed**: mcp-reviewer, 2026-11-24: no blocker. A status `applied` promised live reads without marking them; the
  `serverError` hint also given after a dry run; a rate-limited or busy status call answered "nothing was written";
  four new behaviours and the login page's language untested; status answers only in shapes the test wrote; this entry
  and the test table missing; two misleading `wrangler.toml` comments and three stale ones; a backup name or log id
  passed into JSON unchecked. All fixed; each new behaviour has a test, and eight mutations were each caught.
- **Deployed** 2026-11-24 with Björn's ok: the four secrets set (the path and the password kept in the Keychain), the
  login, refresh, a wrong password, a foreign redirect and a status call checked live through the Worker; claude.ai
  added the service as a connector, logged in and answered a status question with the tool. That answer read "Changed
  concepts: `18`" as eighteen concepts; the line now counts them and names the ids ("1 (id `18`)").
- **First trial round in claude.ai** (2026-11-24): asked to add a change note, the model guessed the code `CN` and the
  dry run gave only `invalidOperation`. The reading tools' Markdown shows a note's type, not its code, and a change note
  (`CH`) is written by the service itself and refused in a change. So the adapter now names the codes it knows per
  instance (`noteTypeCodes`: its defaults and the instance's own, private ones left out, the service's change note apart,
  TemaTres's own names where two codes share a SKOS property, as `NB` and `NC`), and `vocab_propose_changes` lists them in
  its description; the refusal text names an unknown note type as an example. The model also wrote a reason and a source
  of its own when the user gave none; `reason` and `source` now say to ask. The round then went through with `NA`: dry
  run, the model waited for the user's ok, apply, status `applied`, read back.
- **Not yet**: Claude Code as a client, smoke cases for the change tools, and the frozen surface of the three tools
  (after the first trial batches, while their text may still change).

## 2026-11-24: Secrets: a review, and what changed

- **Review** (read-only, values never shown): every secret is a Worker secret in production and a Keychain entry on
  the maintainer's machine; none is in the repository or its history (99 commits; gitleaks and a comparison against
  the real values), none in `[vars]`, and the write key travels only in a header and is never echoed. Level: the
  platform's secrets, the right level for one maintainer on Cloudflare Workers. Findings: the vocabulary service's
  secret path had been shown in a chat session (2026-11-18) when its connector address was handed over; the write
  test's login had no limit on password attempts; no local scanning; no written routine for changing a secret.
- **Changed**: the vocabulary service's secret path replaced (the old one answers 404); connector addresses are now
  handed over through the clipboard, never in a chat. The core login takes an optional `attemptLimiter` (structural,
  so the core names no platform), counted per service and client address before the password is checked, right or
  wrong, answering 429 with `Retry-After`; a limiter that fails lets nobody past. The services Worker gives the write
  test a Workers rate limiting binding, five attempts a minute. `.gitignore` covers `.dev.vars.*` and key files; a
  local gitleaks pre-commit hook, with `.gitleaksignore` for the checked test values; the routine is in
  [rotation-routine.md](rotation-routine.md).
- **Deployed and tried** 2026-11-24 with Björn's ok: the services Worker runs the limit, and the vocabulary service
  answers at its new path. At first the limit seemed not to hold: 32 wrong passwords from one address over a few
  minutes, each from a new `curl` process, all got 401, while the local simulator gave 429 after five. Changing the
  key's NUL separator to ":" (a service id is lower-case letters, digits and "-") changed nothing.
- **What it was** (found the same evening with a separate probe Worker, deleted afterwards, and then on the login):
  the binding counts in the instance that serves the request and passes the count to other instances in the
  background. Calls in one instance are counted exactly (six allowed, then only refusals, in one request and on one
  kept-alive connection). Requests on new connections land on other instances, so refusals start late and leak: 30
  probe requests at two a second gave the first refusal at the 19th; 40 login attempts four at a time on new
  connections gave 26 × 401 and 14 × 429, the first ten all allowed. Our first trials (at most 14 a minute, each on a
  new connection) stayed under that. On the login, eight attempts on one connection gave 401 six times, then 429.
  So the limit works as Cloudflare describes it: exact for a browser, loose against a client that opens a new
  connection per attempt. That is enough as a brake; the password's 32 random characters remain the main defence. A
  strict limit would need a Durable Object, not needed now. Lesson: a security control is tried with the client it
  is meant for, and a simulator's answer is not the platform's.
- **Not changed**: GitHub's non-provider patterns could not be turned on for a personal repository (part of GitHub
  Secret Protection); the local hook covers them. A managed secret store (Cloudflare Secrets Store) or revocable
  tokens wait until more people deploy or more services share secrets.

## 2026-12-03: A proposed concept becomes a candidate in one operation

- **Why**: a recommender flow, in which an assistant suggests a concept and the vocabulary's editors accept or reject
  it in TemaTres's own candidate list, should not depend on the model remembering three operations in the right
  order. A candidate is not shown to readers until accepted, and TemaTres refuses a candidate with a relation or an
  alternative label, so the suggested place has to travel in a note.
- **What**: `vocab_propose_changes` takes a new operation, `proposeConcept` (`conceptRef`, `prefLabel`, `noteType`,
  optional `lang`, `paragraphs`, and the usual `comment`, `reason`, `source`, `field`). The tool sends it as three
  operations of the agreed write API: `createConcept`, `addNote` with the paragraphs, and `setStatus` from accepted to
  candidate. The proposal shows all three, so the user sees exactly what will be written. No other operation of the
  batch may name the proposed concept (refused before any request), and a proposal counts as three toward the limit
  of 100. The write API is unchanged; tematres-test confirmed the sequence through the write test service (a
  candidate written with a note, absent from the published view).
- **Not frozen**: the change tools are offered only behind a login and are outside the frozen surface; the operation
  is additive.
- **Not done**: a deployment option that allows only proposals (no `createConcept`) for a given vocabulary, and a
  server-side guarantee in the write API (a key that creates candidates only), which belongs to tematres-test.
- **Reviewed**: mcp-reviewer, 2026-12-04: no blocker or should-fix above the threshold. Fixed: two new concepts with
  the same `conceptRef` are refused (this held for plain `createConcept` before, too); a conflict line names the
  change it is about as sent, since a proposal makes the service's numbers differ from the model's; the result and
  the apply description say a candidate is not found by the reading tools until accepted; the limit of exactly 100
  and the test table. Added 2026-12-07: a test that the dry run's telemetry counts the operations sent (a proposal
  as three), not those the model gave.
- **Tried live**, 2026-12-04: after the deploy, tematres-test sent the three operations through the connector (dry
  run, 0 conflicts); then, with Björn's ok, one `proposeConcept` was sent through the real engine from Björn's
  computer (dry run only, never applied): 3 changes, 0 conflicts, the status from accepted to candidate. The raw
  answer is recorded as a fixture (`tests/fixtures/write/propose-candidate-dryrun.body`) with a test that reads it.

## 2026-12-04: A write demo for people outside the project

- **Why**: the recommender flow (a term proposed as a candidate, accepted or rejected by an editor in TemaTres) is to
  be tried by people outside the project, the TemaTres maintainer first. The write test cannot be handed out: it is a
  copy of Svada, and its one password is shared by everyone who uses it.
- **What**: a fifth service in the services Worker, `demo`, built like the write test: its own secret path
  (`SERVICES_DEMO_PATH`), its own login (`DEMO_LOGIN_PASSWORD`, `DEMO_LOGIN_SIGNING_SECRET`, the attempt limiter
  `DEMO_LOGIN_LIMITER`), its own engine allowed to reach only `vocab.hagstrom.nu`, and the change tools for one
  vocabulary: a copy of the UNESCO Thesaurus (English, CC BY-SA 3.0 IGO) at `vocab.hagstrom.nu/demo/`, set up by
  tematres-test with its own tables and its own write key (`DEMO_WRITE_KEY`). A token or client of one login never
  opens the other, since each signs with its own secret. The login page has its own title and text, in English by
  default. The server's instructions point to `proposeConcept` for suggesting a term.
- **Full tool set**: Björn's decision, 2026-12-04: the demo offers every change operation, not only `proposeConcept`;
  the maintainer judges whether that is good. A server-side flag that makes new concepts candidates (tematres-test's
  R2) stays theirs to decide.
- **Not public**: it is not listed on `/` or `/health`. Its address and password go to each tester by email, never in a
  GitHub thread; one password for all testers, so withdrawing one person's access means a new password for all.
- **Reading by address**: like every SKOS service here, the demo also reads any TemaTres on its allowed host by base
  URL, so its testers can read the other vocabularies on `vocab.hagstrom.nu` (among them the write test's Svada copy).
  That exposes nothing new: those vocabularies are public on the web and through the public `/tematres/mcp` service.
  Writing is limited to the id `demo`.
- **Without the write key** the demo reads, and its change tools answer that changes are not offered, as the write
  test does; only the path, the password, the signing secret and the limiter turn it off.
- **Reviewed**: mcp-reviewer, 2026-12-04: no blocker. Fixed: tests for the demo's allowed redirect hosts and its
  instructions, made-up test secrets built in code, three texts that still called the write test the only writing
  service. Recorded above: reading by address and a missing key.
- **Tried live**, 2026-12-05: tematres-test through a claude.ai connector: read, a dry run of one `proposeConcept`,
  applied, accepted in the admin UI and read back. Sent to the maintainer by email on 2026-12-06.

## 2026-12-07: An HTTP error names the standard reason phrase

- **Why**: `HttpStatusError`'s message, which the core shows as the error text, carried the reason phrase as the
  server sent it, so one status read differently from server to server (and over HTTP/2 there is no phrase at all).
- **What**: the message is `HTTP <status>` and the standard phrase for that status (RFC 9110 and common extensions,
  a fixed table in the core), or the number alone for a status without one. `statusText` keeps the phrase as sent for
  a caller that needs it. Telemetry counts such a message (`HTTP 405 …`) as `upstream_http`, not by the words of its
  fixed phrase (`not allowed`, `timeout`).

## 2026-12-07: Narrower terms labelled BT by some TemaTres builds are not taken for broader ones

- **Why**: TemaTres builds from between 3.6.1 and upstream 474c499 (2026-11-16, part of the 4.0 work) answer
  `fetchDirectTerms` with the term's narrower terms labelled `BT` beside its own broader terms; 3.6.1 (our recording
  of 2026-11-09) and builds from 474c499 on return only its own. Such a build reports "TemaTres 4.0", like 4.0, so
  the version cannot tell them apart. The adapter took every `BT` row as broader, so `vocab_get_concept` and
  `vocab_broader` listed narrower terms as broader whenever such a build was read live. Found by tematres-test.
  begrepp.hagstrom.nu runs such a build: Svada is answered from its snapshot, but a call falls back to the live
  service when the snapshot is not loaded or lacks the concept, and an unlisted address is always read live.
- **What**: a `BT` row whose id `fetchDown` also lists is dropped. `vocab_get_concept` already fetches `fetchDown`;
  `vocab_broader` now fetches it too, and its failure counts only when there is a `BT` row to check. Answers from
  3.6.1 and from builds from 474c499 on are unchanged. The tests use `fetchDirectTerms` and `fetchDown` answers
  recorded from such a build (`tests/fixtures/tematres-before-474c499`) and a synthetic mid-level term with both a
  real broader term and a narrower one labelled `BT`.
- **Not done**: such a build also answers a non-preferred term's id with its preferred term, as `UF`, which the
  adapter shows as an alternative label of the non-preferred term; 3.6.1 and later builds return nothing there. Not
  changed here.
- **Reviewed**: mcp-reviewer, 2026-12-07: no blocker or should-fix. Fixed: the wording (3.6.1 is not affected), a
  failing `fetchDown` no longer fails `vocab_broader` when nothing needs it, the live fallback noted above, a recorded
  `fetchDown` from the same build and a mixed case.

## 2026-12-07: CLAUDE.md and AGENTS.md describe the project, not the maintainer's working methods

- **What**: the public `CLAUDE.md` and `AGENTS.md` keep the project description, where to read first (decisions,
  test parity, testing application), the commit format and the build rules. The maintainer's own working methods
  (review order, when an ok is needed, local paths and the local review material) are no longer in them; they are
  kept locally, outside the repository.
- **Why**: a public repository describes the project and its code; how one maintainer works with it is not part of
  that, and pointed to material readers cannot see.
- **Also `docs/testing-application.md`** (2026-12-07, a second change): it now says how the project tests (done for
  a change, the hard rules, identification, live checks, status before a release, flaky cases) and no longer
  follows the maintainer's question list, ok rules or local review material; those parts, and the open reviewer
  work, are kept locally.

## 2026-12-07: A backend's own words come from its adapter

- **Why**: the SKOS profile should be able to read other SKOS systems than TemaTres. Its tools and error hints named
  TemaTres directly (the cap on suggestions, top concepts as grouping terms, the meta-term line, the hints for a
  refused search or a wrong address), and the change tools took their refusal and warning texts from the TemaTres
  write module. A second adapter would have had to change the tools.
- **What**: an adapter may carry `texts` (`AdapterTexts` in `src/model.ts`): sentences for the descriptions of
  vocab_suggest and vocab_top_concepts, extra lines for a concept, a next step for its own errors, and its texts
  for the write API's refusal and warning codes; and `maxSuggestions`, the cap on its suggestions. The description
  sentences come from the adapters a deployment can reach (those of its list and the one for an unlisted address),
  a concept's lines and the change tools' texts from the adapter that answered, and an error hint from the first
  registered adapter that knows the error as its own. Without them the tools say nothing about the backend, the
  change tools use a plain text, and vocab_suggest calls no list capped. An unlisted base URL is still read as
  TemaTres, through one named constant (`ADDRESS_ADAPTER` in `src/vocabularies.ts`), since the service cannot yet
  tell backends apart by address. The TemaTres adapter carries its old texts and a cap of 50, so every description
  and answer is unchanged (compared before and after for all twelve tools, and asserted in the tests).
- **Not done**: a second adapter (Skosmos first, then a plain SKOS file or SPARQL). Still shaped by TemaTres: the
  `limit` of vocab_suggest (1-50, frozen surface); `localId` reading `term_id` and `tema` from a URI; the snapshot's
  rules for TemaTres's SKOS export (private notes, ordering, a default cap of 50); and the change tools' next steps,
  which follow the codes of the write API agreed with tematres-test.
- **Reviewed**: mcp-reviewer, 2026-12-07: no blocker. Fixed: tests for the top-concepts sentence, the grouping-term
  line, the texts through a snapshot and the plain fallbacks; the cap of 50 moved into the adapter; this entry's
  wording; the fallback warning code sanitized.

## 2026-12-07: A second adapter: Skosmos

- **Why**: the SKOS profile is meant to read SKOS systems in general, and until a second backend ran, the adapter
  contract had only been shaped by TemaTres (build rule 5's reasoning, applied inside a profile). Skosmos is the most
  widely used open SKOS browser with a REST API (Finto, where it was developed, and many national and institutional
  vocabularies).
- **What**: `src/adapters/skosmos/` reads one vocabulary through Skosmos's REST API v1: `baseUrl` is the
  vocabulary's REST root (e.g. `https://api.finto.fi/rest/v1/yso/`), `ext.adapter` is `skosmos`, and
  `ext.conceptUriBase` is required, since the tools pass a local id and Skosmos is asked by URI. Labels follow
  `ext.defaultLang`, else the vocabulary's own default. Search covers labels in every language (`labellang`, not
  `lang`, which would limit the labels searched; checked live), one hit per concept, collections left out. All nine
  reading tools work through it except vocab_random_concept (not offered); it has no change tools. A 404 means "no
  such concept" only from the endpoints about one concept; elsewhere it is a wrong address. The vocabulary's own data
  is cached for its hour only when it names a vocabulary, as for TemaTres.
- **Contract**: two additions, both optional and generic. `HitList.capped`: a backend may say it cut a list at its
  limit (Skosmos returns one row per matching label, so 50 rows may be fewer concepts); vocab_search_concepts then
  adds `capped: true` and a line, and says nothing new for TemaTres. `idFromUri`: a backend may map a concept URI to
  its id when the id is not the URI's last path segment (a hash URI, an id with a slash). A concept outside the URI
  base keeps its whole URI as its id, so no id names another concept. No tool was otherwise changed for it.
- **Fixtures**: answers recorded from Finto's public API for YSO on 2026-12-07 (about fifteen GET requests, two
  seconds apart, with an honest user agent), each `.meta.json` naming its request; notes, a cycle and errors are
  tested with synthetic answers. YSO is CC BY 4.0 (its concept scheme's `dct:license`, read through Finto's API on
  2026-12-07); Finto's API has no usage restrictions beyond asking for one request at a time. Attribution, licence
  and creators in `NOTICE.md`; the MIT licence covers the code, not these recordings.
- **Not done**: no deployment lists a Skosmos vocabulary yet (a host adds one to its list and allows its domain);
  an unlisted address is still read as TemaTres; Skosmos's own search options (several vocabularies, type and group
  filters) are not used; the path follows one broader chain where a concept has several; a concept outside the URI
  base can be listed but not opened by its id.
- **Reviewed**: mcp-reviewer, 2026-12-07: no blocker. Fixed: attribution; `capped` counted on rows, not concepts; the
  hour-long cache guarded; 404 outside the concept endpoints a wrong address; a hit's matched label preferring the
  preferred-label row, never a hidden label; ids outside the base and URIs with a hash or slash; tests for each
  (the cycle guard, the error statuses, the shape check, missing statistics); a relation label tagged with its own
  language; the root and statistics asked in the instance's language; the requests named in the fixtures.

## 2026-12-07: A third adapter: KB's id.kb.se

- **Why**: a second backend that is not a SKOS server at all tests whether the contract is general: id.kb.se (Libris
  XL, the National Library of Sweden) publishes Svenska ämnesord and other Swedish vocabularies as linked data in KB's
  own vocabulary (KBV), not by SKOS names, and with its own search. Svenska ämnesord is also the vocabulary most Swedish
  users would ask about.
- **What**: `src/adapters/kb/` reads one vocabulary: `baseUrl` is the vocabulary's own URI (e.g.
  `https://id.kb.se/term/sao`), `ext.adapter` is `kb`; concept URIs are the base URL, a slash and the term, so no
  further setting is needed (`ext.conceptUriBase` overrides it). A concept's id is its term, decoded ("Big data"), and
  is written into the URI percent-encoded with parentheses too, as KB writes it. A concept is read at its own URI as
  JSON-LD: the answer carries a card for every linked node, so broader, narrower (`@reverse.broader`) and related
  concepts, mapped headings and their schemes come with their labels in one request. `hasVariant` becomes alternative
  labels, KBV's notes their SKOS notes, the record's dates the concept's. The path is read upward one concept at a
  time (first broader, at most ten, stopping at a repeat). Search uses `/find.jsonld` within the scheme: the service's
  free text covers every field, so each word is sent as a prefix and only concepts with a matching label are kept;
  `capped` when the service had more than the page (100 for a search, 50 for suggestions; a full description is about
  5 kB, and KB's shorter "chips" form drops the non-preferred labels the match needs). A random concept is one at a
  random offset in the scheme, past the cache. Only a URI under the vocabulary's base is ever read: the base is compared
  before the term is decoded, and a concept outside it (an id that is a whole URI, a broader concept or a random pick
  elsewhere) is "not found", never a request. The scheme's record dates are left out: they say when KB loaded the
  scheme's description, not when its concepts changed. Read only: no change tools.
- **Top concepts**: none listed. About half of Svenska ämnesord's 35,000 concepts have no broader one, so a list of
  them would be the vocabulary, not a top level; the tool's description says so for these vocabularies (`texts`).
- **Contract**: one optional addition, `AdapterTexts.search`, a sentence for vocab_search_concepts' description: here,
  that a word is found from its start only, so the model tries another form before saying a concept is missing. The
  adapter otherwise uses what Skosmos added (`HitList.capped`, `idFromUri`) and `texts` for its top-concept sentence,
  error hint and a line for compound, geographic and time headings (our words, by KB's type).
- **Fixtures**: answers recorded from id.kb.se on 2026-12-07 (eight GET requests, two seconds apart, with an honest
  user agent), each `.meta.json` naming its request and status; cycles, other kinds of heading and errors are tested
  with synthetic answers. KB's authority records are CC0 (KB's Libris data page, read on 2026-12-07); in `NOTICE.md`.
- **Not done**: no deployment lists a KB vocabulary yet (a host adds one and allows `id.kb.se`); a word inside a
  label is found only from its start ("data" finds "Öppna data" and "Databaser", not "Metadata"); the path follows
  one broader chain where a concept has several; a concept outside the vocabulary's base can be listed but not
  opened; KB's other filters (collections, kinds of heading) are not used.
- **Reviewed**: mcp-reviewer, 2026-12-07. Blocker fixed: a percent-encoded URL inside a concept URI of the vocabulary
  (`…/sao/https%3A%2F%2F…`) was decoded into an id and requested as it was, so a concept elsewhere (or any URL the
  core let through) was answered as one of this vocabulary's; now the base is compared before decoding and nothing
  outside it is read. Also fixed: labels matched against the words as sent (a `*` or a double space emptied the
  list); the random pick really past the cache; every cached answer (count, search, description) only when it has
  the expected shape; the search description's sentence; the scheme's load dates left out; a heading kind looked up
  only among our own; tests for each, and for the URI base override, the path's limit and an unreadable broader
  concept, labels and notes by language, an empty vocabulary.

## 2026-12-07: An unlisted address goes to the adapter that recognizes it

- **Why**: an address not on the deployment's list was always read as TemaTres, so the profile could reach another
  SKOS system only once a deployment listed it, and a Skosmos or KB address failed with TemaTres's errors.
- **What**: an optional contract method, `recognizes(url)`, lets an adapter claim an address by its shape alone, with
  no request; the resolver takes the first that does, else TemaTres (whose services.php may sit at any path, so it has
  no shape of its own). KB claims `https://id.kb.se/term/<vocabulary>` and reads it fully with no configuration.
  Skosmos claims a REST root (`…/rest/v1/<vocabulary>/`): its scheme information works, and its other tools say,
  before any request about concepts, that the vocabulary must be listed with a concept URI base, which its root answer
  does not give in general. An address with a query or fragment is not claimed. The deployment's
  allowlist still decides what is reachable, so nothing becomes reachable that was not.
- **Descriptions**: an adapter reached only by recognizing an address adds no sentence to the tools' descriptions,
  so a deployment that lists only TemaTres vocabularies keeps its descriptions as they are. Where such an adapter's
  sentence explains an answer, the answer carries it as `note`: an empty top-concept list (KB has none by design) and
  an empty search (KB finds a word from its start only).
- **Not done**: a Skosmos vocabulary by address alone (it would need its URI space, from the vocabulary's own data or
  a first concept); a Skosmos concept URI given with such an address is refused as not belonging to it, since it is
  not under the REST root; TemaTres still takes every other address.
- **Reviewed**: mcp-reviewer, 2026-12-07: no blocker. Fixed: a KB vocabulary read by address lacked the sentences
  that explain its empty top list and prefix search (now `note` in those answers); unlisted Skosmos failed only after
  requests, and not for every tool (now before any request about concepts, in all seven); KB claimed an address with
  `#` or a bare `?` it then could not read; a test that the allowlist still stops a recognized address.

## 2026-12-07: Known answers from the live services for the Skosmos and KB adapters

- **Why**: build rule 8 asks for a smoke file with known answers per profile; the Skosmos and KB adapters had only
  recorded answers, and no deployment lists their vocabularies, so `smoke:vocab` (Svada's deployment) cannot reach
  them.
- **What**: `packages/profile-skos/tests/smoke/adapters.json` lists two vocabularies (YSO on Finto, Svenska ämnesord on
  id.kb.se), the allowlist and 25 cases; `tests/live-adapters.test.ts` runs them through a real engine and MCP client
  against the live services, only with `SKOS_LIVE=1` (`npm run smoke:skos-adapters`; `SKOS_LIVE_CASES=<text>` for a
  subset). The JSON answer is checked against the known answer; the Markdown answer must not be an error. No host or
  deployment changes. A wrong expected answer was checked to fail it.
- **Pace and cadence**: Finto and id.kb.se are third parties, so the same rule as for live CKAN portals applies: run
  on request, before a release that changes the SKOS adapters, never in a loop or in `npm run check`. A run is one
  case every 1.5 seconds and at least half a second between two requests to one service (a host policy in the test),
  about 15 requests to Finto and 25 to id.kb.se. Finto asks for one request at a time; the adapter's scheme
  information and concept reads send two at once, which the host policy now spaces out.
- **Tried live**: 2026-12-07, 25/25.

## 2026-12-07: Skosmos search on more installations than Finto

- **Why**: the Skosmos adapter was built and tried against Finto only. Tried live against two more installations, the
  UNESCO Thesaurus on UNESCO's own Skosmos and FAO's AGROVOC, every reading tool worked except search: on UNESCO's
  installation a phrase with a wildcard (`*computerized libraries*`, `library aut*`) finds nothing, though each word
  finds its concepts (as on a Lucene text index), and on AGROVOC, with labels in 42 languages, Skosmos sends a row per
  matching label, so the 200 rows asked for held 13 concepts and `corn` did not find maize.
- **What**: search and suggestions ask for one row per concept (`unique`, a Skosmos search parameter); an installation
  that ignores it still gives one hit per concept, as before. A phrase of several words that found nothing is asked once
  more by its longest word, without `unique` so every matching label comes back, and the rows are kept whose label holds
  the phrase (search) or starts with it (suggestions). One request more, and only when the first found nothing; Finto
  and AGROVOC find phrases as they are and never ask again for one that found something. Words are split at anything
  but a letter or a digit, as a text index splits them. When the second request keeps nothing, the answer is the first
  one: nothing found, never "there may be more" (the second request's own limit says nothing about the phrase).
- **Smoke**: `tests/smoke/adapters.json` has the UNESCO Thesaurus and AGROVOC as well, 39 cases. A third candidate,
  Loterre, did not answer (a time-out at both its addresses) and is left out.
- **Tried live**: 2026-12-07, 39/39, also after the review fixes.
- **Reviewed**: mcp-reviewer, 2026-12-07: no blocker. Fixed: an empty second request reported a cut list, so a phrase
  that is nowhere on Finto answered "there may be more"; tests now pin the longest word when it is not the first, the
  suggestion cut from the second request, the hidden and other-language label fields and the user's wildcards; the
  `unique` answers recorded from Finto (`search-unique`, `suggest-dat-unique`) are served when the parameter is sent;
  words split at punctuation; the AGROVOC smoke case asks for 200 hits, and the smoke's time limit is ten minutes.

## 2026-12-07: A Skosmos vocabulary read by its address alone

- **Why**: an unlisted Skosmos REST root was recognized but could only give its scheme information; its other tools
  said it had to be listed with a concept URI base, which Skosmos's REST answers do not give.
- **What**: without a concept URI base (read by its address, or listed without one) a Skosmos vocabulary names every
  concept by its whole URI, as its answers give it, and takes any concept URI when it is named (`vocab`): Skosmos
  itself says whether a URI is one of the vocabulary's concepts. Tried on 2026-12-07: FAO's installation answered 404
  for a UNESCO concept (a smoke case), UNESCO's for an AGROVOC concept and Finto's `broader` for a KOKO concept (by
  hand); Finto's `data` answered 200 for that KOKO URI, which it holds only as a YSO concept's match, so without a
  base a node must be typed `skos:Concept` to be a concept. A new optional adapter method, `acceptsAnyUri(instance)`,
  lets the resolver skip its own check that a URI belongs to the vocabulary, only then and only when `vocab` names
  the vocabulary: a URI alone never picks such a vocabulary (it has no prefix), so without `vocab` it goes by prefix
  as before and is refused with the hint to name the vocabulary, never asked of the default and called not found.
  With a base, a URI outside it is refused before any request, as before. A short id without a base is refused
  before any request about it, with the hint to give the full URI.
- **Unchanged**: listed vocabularies with a base keep their short ids; the deployment's allowlist still decides what
  is reachable.
- **Not done**: a Skosmos vocabulary without a base behind a snapshot (the snapshot gives short ids; no deployment
  has one); the `skos:Concept` check with a base, where ids are confined to the base already.
- **Reviewed**: mcp-reviewer, 2026-12-07: no blocker. Fixed: the snapshot wrapper forwarded the new methods untested
  and only halfway -> removed, recorded under Not done; a whole URI without `vocab` could go to a baseless default
  and be "not found" there -> taken only when the vocabulary is named, tested with two entries; broader, narrower and
  related read the vocabulary's root before refusing a short id -> refused first, tested with the root not
  answering; the 404 claim named installations not tried -> says what was tried; a concept group is not a concept
  either, tested. Not changed: the Deviation list holds CKAN and parliament rows only (SKOS-only changes are in
  DECISIONS).
- **Smoke**: a case can set `"unlisted": true` to go to a second server with an empty list (same engine, so the same
  pacing); five such cases read the UNESCO Thesaurus and AGROVOC by address alone. Tried live 2026-12-07, 44/44.

## 2026-12-07: A fourth adapter: SKOS over SPARQL, EuroVoc first

- **Why**: many public vocabularies have no Skosmos or service of their own but sit behind a SPARQL endpoint; one
  adapter that reads plain SKOS over SPARQL reaches them with a line in a deployment's list, no code per service. A
  pre-study (local) compared this with reading concepts at their URIs (linked data), where search is not standard.
- **What**: `packages/profile-skos/src/adapters/sparql`. `baseUrl` is the concept scheme's URI, which names the
  vocabulary and is never requested; the new `ext.endpoint` is the SPARQL endpoint (its host allowed like any other),
  so several schemes on one endpoint are several entries. Queries are written by the adapter (the user never writes
  SPARQL): GET with `Accept: application/sparql-results+json` and no `format` parameter (the Publications Office's
  endpoint answers 406 to `format=application/json`, so the core's `sparqlSelect` is not used), DISTINCT rows (that
  endpoint repeats a triple per named graph), and every concept query requires `skos:inScheme` the scheme. Search
  matches labels in every language anywhere (`CONTAINS` on the lower-cased label), suggestions by label start; one
  hit per concept, a label equal to the text first (also in the query's ORDER BY, so it is among the rows when more
  match than the limit). Narrower and related concepts are read both ways (EuroVoc states narrower only as the
  other's broader). The path comes from one property-path query (`(skos:broader|^skos:narrower)+`); a concept is
  still read when that fails. Labels are kept by `langMatches` for the wanted language's base and English (so
  `en-GB` and `pt-BR` count), and linked concepts' labels are read in batches of a hundred (a short request line); a
  batch that fails leaves ids. A random concept is a count and an offset. Without `conceptUriBase`, ids are whole URIs
  (`acceptsAnyUri`, as for Skosmos). Only plain SKOS labels (not SKOS-XL).
- **Safety**: a concept id from the user enters a query only as an IRI reference after a check that it is an absolute
  http(s) URI without the characters IRIREF forbids, else it is not found; text enters only as an escaped string
  literal (the core's `sparqlStringLiteral`); a language tag only when well formed. A test checks each (the IRI test
  fails without the check).
- **Cost**: a search on EuroVoc took about 4 seconds live (every label in 24 languages); other calls under 1.5 s.
- **Data**: the recordings are EuroVoc under the Commission's reuse policy, attributed in NOTICE.md.
- **Smoke**: `tests/smoke/adapters.json` lists EuroVoc in Swedish, 11 cases. Tried live 2026-12-07, 11/11, also after
  the review fixes. The recordings were made with the first version's queries (their `.meta.json` names them); the
  stub serves them by the kind of query, and the answers' shape is the same.
- **Not done**: SKOS-XL labels (a concept's own: done, 2026-12-11); a text index per endpoint (`bif:contains`, `text:query`) for faster search; a SPARQL
  vocabulary by address alone (an endpoint does not name its scheme); a note when a concept's or the top list's rows
  reach their limit (10 000), which no EuroVoc answer comes near.
- **Reviewed**: mcp-reviewer, 2026-12-07: no blocker. Fixed: a user id with `$'` or `$&` was expanded by `replaceAll`
  after the IRI check (a malformed or different query; no injection found) -> a replacement function, tested for all
  three relations; the language filter was an exact `IN`, so `en-GB` labels never passed -> `langMatches`; exact
  matches first had no failing test and could fall outside 500 rows -> tested, and asked first in the query; the path
  ignored a hierarchy stated as narrower -> both ways; row limits of 2000 -> 10 000; 300 IRIs in one GET (over 8 kB)
  that failed the concept -> batches of 100, a failed batch leaves ids; the endpoint shown with its query string ->
  without it; the scheme URI error named the endpoint -> its own words.

## 2026-12-08: TemaTres hidden terms as hiddenLabels on the live path

TemaTres marks a hidden non-preferred term (often a misspelling kept for search) as a UF relation with sub-relation
code `H`, given as `relation_code` by `fetchDirectTerms`; its maintainer's own portal leaves such rows out of the
alternative terms it shows. The live adapter put every UF row in `altLabels` and returned `hiddenLabels` empty, so a
hidden term was shown to the user as an alternative label. The snapshot path was already right (the SKOS export
carries `skos:hiddenLabel`).

- **Decision**: a UF row whose `relation_code` is exactly `H` goes to `hiddenLabels`; every other UF row stays in
  `altLabels`. `H` is TemaTres's default for `$CFG["HIDDEN_EQ"]`, which its SKOS export compares exactly
  (`in_array`, `common/include/fun.xml.php:448`, `vocab/config.tematres.php:62`, read in the tematres-test copy).
- **Before/after** (rule 8): only concepts with hidden terms change, and only in `vocab_get_concept` (and the random
  concept): those labels move from `altLabels` to `hiddenLabels`, so the Markdown no longer shows them. Search is
  TemaTres's own and unchanged.
- **Limit**: TemaTres 4.0 (released 2026-12-08; from its commit 62d85b9) returns `relation_code` and `lang` empty from
  `fetchDirectTerms`, so on 4.0 hidden terms still show as alternative labels; nothing else can tell them apart
  through that task. 3.6.2 and earlier return them, and so do 4.0.1 (pre-release, tag `v4.0.01`, 2026-12-11) and
  4.0.2, which carry TemaTres #154 (`058bca6`), so there an `H` row reaches `hiddenLabels` with no change here. Svada
  runs master `79cf99d`, which returns the fields (checked live by the tematres-test session on 2026-12-12; our smoke
  against it passed 12/12, though no smoke case has a hidden term). Found by the tematres-test session.
- **Not done**: an installation that sets `HIDDEN_EQ` to other codes would need a per-instance declaration (as for
  note types); no known instance does. Live search may still name a hidden term as the matched label.
- **Test**: profile.test.ts, a synthetic `fetchDirectTerms` answer with code null, `H`, empty, `h` and ` H`. No
  recorded answer has a hidden term (Svada's recordings have none, and master returned the code empty when this was
  written), so the shape of an `H` row is taken from TemaTres's source, not from a recording.

## 2026-12-08: A snapshot refresh never holds the old and the new copy at once

A Worker has 128 MB of memory. When a snapshot file changed, the refresh read the new file while the old copy was still
in memory, and split the whole text into an array of lines first. For a vocabulary the size of YSO (33,000 concepts,
about 70 MB once loaded) that peak is over the limit, whatever format the file comes in (pre-study of the snapshot
format, 2026-12-07, kept locally).

- **Decision**: on a 200 answer the old copy is let go before the new file is read, and the file is read line by line
  (`indexOf`) instead of `split`. A 304, a failed request and a non-200 answer keep the copy as before. Only the latest
  refresh may change the state: a refresh that settles after a newer one was started (it took longer than the 15 s
  wait) is ignored, so a late error page cannot drop a newer good copy.
- **Before/after** (rule 8): answers are the same. One behaviour changes: when the file changed and the new one is no
  snapshot (an error page served with 200), the old copy is no longer kept; the live service answers and the file is
  asked for again, whole, a minute later. Keeping it would mean holding both copies, which is the peak this removes.
- **Measured** (Node 24, a synthetic file of 33,000 concepts in three languages, 18 MB, three loads in a row): the
  smallest heap that loads it went from 180 MB to 110 MB; in the middle of reading the new file the old copy is no
  longer reachable (heap 169 MB before, 100 MB after). Workers were not measured.
- **What remains of the peak**: the old copy is still held while the new file is downloaded and decoded (the core's
  client holds the bytes and then the text, together about twice the file size, more for text outside Latin-1), since
  the conditional headers and the 304 and failure paths need it. A Node heap limit may not count those byte buffers;
  a Worker's does. A random pick that waits on the live service also holds the copy it picked from until it returns.
- **Not done**: a size cap per snapshot or a total cap across snapshots (today `MAX_SNAPSHOTS` 20 by count only);
  streaming the body (the core's client reads it whole into one string, a decision of its own); a converter from other
  services' dumps to the NDJSON format.
- **Tests**: snapshot.test.ts, a changed file that is not a snapshot, no copy held while the new file is parsed
  (checked to fail when the copy is dropped only after a failed parse), a late load ignored (checked to fail without
  the guard), and every line read (CRLF, blank lines, no final newline).

## 2026-12-08: A converter from published SKOS dumps to the snapshot format

The snapshot (2026-11-18) is NDJSON in our own format, so far written only from TemaTres's SKOS export. A pre-study of
the formats of five vocabularies published elsewhere (YSO, Svenska ämnesord, AGROVOC, UNESCO, EuroVoc; 2026-12-07,
kept locally) found four different formats and packagings, two that a Worker could parse at all, and parse cost and
memory that belong outside the Worker. Its recommendation: convert, outside the Worker; NDJSON stays the only format
the snapshot wrapper reads.

- **Decision**: a new package, `packages/snapshot-converter`, run in Node on the server that serves the file
  (`npm run snapshot:convert`). Turtle and N-Triples in (`.gz` too), NDJSON out, read with N3 (MIT, streaming).
  N3 is a dependency of this package only; it is not imported by any profile, host or Worker bundle.
- **What it writes**: per concept (typed `skos:Concept`, in the scheme named with `--scheme`, or the only scheme),
  labels and notes by language, broader, narrower and related filled from both sides and kept to concepts in the file
  (a link to a deprecated or foreign concept is dropped and counted), mappings, `topConceptOf` (also from the scheme's
  `hasTopConcept`), `inScheme`, created and modified. Left out: deprecated concepts (`owl:deprecated true`), concepts
  of other schemes, concepts the profile could not read (no preferred label, or a URI that is not http(s); links to
  them are dropped too), blank nodes (SKOS-XL labels), collections. A second preferred label in one language becomes an
  alternative label. `--lang` keeps the chosen languages (and text without a language); a concept with no preferred
  label in them keeps all of its own, so it still has a line.
- **Beside it** `<file>.meta.json`: source (a URL without user, password, query or fragment; a local file by its
  name only, as the file may be served), time, the source's ETag and Last-Modified, the scheme's title, licence,
  rights, creators and publishers, and an operator's `--license` and `--attribution`. Both files are written under a
  temporary name and renamed. Run again with the same options (recorded in the meta file) and the same converter,
  it asks a URL conditionally and writes nothing on 304; other options ask for the whole file.
- **Outbound traffic**: Node's fetch with its own user agent, not the core's HTTP client (rule 6): the converter is an
  operator's tool on our server, not part of an MCP server, its source is set by the operator, and the core client's
  32 MB in-memory read does not fit dumps (as `scripts/build-ckan-ecosystem-index.mjs`). A cap of 512 MB applies,
  counted after unpacking; a refused answer's body is cancelled, and a parse error stops the read.
- **Proof with YSO** (its Turtle dump read once from api.finto.fi on 2026-12-08, not kept in the repository):
  781,241 triples to 31,574 concepts in 0.9 s, peak RSS about 450 MB, NDJSON 21 MB (19 MB with `--lang sv,en`).
  The count matches Finto's statistics (33,321 concepts, 1,747 deprecated); the three top concepts match Finto's
  `topConcepts`; for three concepts the Swedish label, broader and narrower concepts match Finto's REST answers; the
  profile's `parseSnapshot` reads all 31,574 in 114 ms and holds 67 MB. The licence (CC BY 4.0) is in the dump.
- **Not done**: RDF/XML (EuroVoc's dump) and zip archives (done, entry below); SKOS-XL labels (done, 2026-12-11); a schedule on the server; publishing
  any converted file (a decision per source; the licence's terms, such as attribution, go with the file);
  a Skosmos vocabulary without a URI base cannot use a snapshot yet (entry of 2026-12-07).
- **Tests**: converter.test.ts (23), with a Turtle sample written for the tests and its N-Triples twin, and the
  built command line run in a child process.

## 2026-12-08: The snapshot converter reads RDF/XML and zip archives

RDF/XML is the format most publishers of SKOS put out (EuroVoc, AGROVOC, UNESCO), and some of them only in a zip
archive (EuroVoc). The converter of the entry above read Turtle and N-Triples only.

- **Decision, RDF/XML**: read with rdfxml-streaming-parser 3.3.0 (MIT, streaming, the RDF/JS parser that Comunica
  uses), pinned exactly, a dependency of the converter package only, like N3. Its new transitive packages are in
  `NOTICE.md` (with `@types/node` and `undici-types`, until now development dependencies only, which two of them
  declare); all are MIT or ISC, and every version was published more than two weeks before it was added. The
  format follows from `.rdf`, `.xml` or `.owl`, or `--format rdfxml`.
- **XML safety**: the parser never fetches an external entity (a reference to one is a parse error), and expands an
  internal entity one level only, so a DOCTYPE cannot make the input grow exponentially (both tested). A long internal
  entity repeated many times still grows the input linearly; the converter is an operator's tool run on sources the
  operator chose, and a run that runs out of memory writes nothing. The parser never closes its XML reader, which
  reports a document cut short only when closed; the converter closes it at the end of the input, so a cut file fails
  instead of giving part of a snapshot (found in review; tested).
- **Character decoding**: the stream is decoded as UTF-8 before the XML parser, which decodes each chunk by itself;
  without it, a character split between two chunks became U+FFFD (found on the UNESCO dump, 27 concepts; tested). A
  file whose XML declaration names another encoding (other than US-ASCII) is refused rather than misread.
- **Relative IRIs**: for a URL source, the URL that answered (after redirects) is the base IRI for both parsers
  (`xml:base` and `@base` in the file still win), without user, password, query and fragment: a key in the URL would
  otherwise become part of every relative concept URI in the published snapshot (found in review; tested). A relative
  IRI without a base (a local file) is an error in RDF/XML, and stays relative, so the concept is left out, in Turtle.
  This changes the output of a Turtle dump with relative IRIs and no `@base`; the converter's version string is
  unchanged, so a run against an unchanged source (304) keeps the old snapshot until `--force`.
- **Decision, zip**: read with Node's own zlib, no zip library (`src/zip.ts`, about 120 lines): the central directory
  names the entries, and the chosen entry is streamed through `inflateRaw`. Stored and deflated entries only; zip64,
  encrypted entries and other methods are refused with a message. A zip from a URL is downloaded to a temporary
  directory (at most the cap), because the directory is at the end of the file, and removed when the entry has been
  read or has failed. The entry read is `--entry`, or the archive's only RDF file by its name (macOS resource forks,
  `__MACOSX/` and `._name`, aside); the meta file names it, and a changed `--entry` or `--format` asks for the whole
  file again. A `.gz` entry is unpacked too. The cap counts the unpacked bytes, whatever size the archive declares.
  The entry's CRC-32 and size are checked at its end, so a damaged or cut archive fails (found in review; tested).
- **Ending a failed read**: the cap and the unpackers now end what feeds them when they fail or are destroyed, so a
  download is cancelled after an unknown format, the cap or a parse error (before, the body was only unpiped; found
  in review; tested).
- **Proof**: the UNESCO Thesaurus's RDF/XML dump (read once from vocabularies.unesco.org on 2026-12-08, not kept in the
  repository): 99,700 triples to 4,500 concepts, byte for byte the same NDJSON as from its Turtle dump; the counts
  (4,500 concepts, 585 top concepts) match its Skosmos REST statistics. YSO's Turtle dump packed by `zip -9`, by `zip`
  from standard input (with data descriptors) and by macOS `ditto` (with a resource fork) gives byte for byte the same
  NDJSON as the unpacked file. EuroVoc itself was not tried: its download page builds its links with script, and no
  direct link to the dump was found.
- **Not done**: SKOS-XL labels (EuroVoc's and AGROVOC's labels are SKOS-XL; done, entry of 2026-12-11); zip64. RDF/XML is read more slowly than
  Turtle (UNESCO: 0.2 s from the Turtle file, 5.5 s from the RDF/XML URL including the download), not measured apart.
- **Tests**: converter.test.ts (39): RDF/XML equal to Turtle (54 triples each), a base IRI, the answering URL as base
  without its key (RDF/XML and Turtle), entities, a document cut short, another encoding, a character split between
  chunks, the format by name, a download cancelled on failure; a damaged entry (CRC-32, stored and deflated); zip archives stored and deflated, beside other files, directories and resource
  forks, several RDF files and `--entry`, an unknown entry name with `--format`, a `.gz` entry, the unpacked size
  capped even when the archive understates it, encrypted, other method, zip64 and not-an-archive refused, a zip from a
  URL by content type with its temporary file removed (also on failure and over the cap), a changed entry asking whole,
  and the command line with `--entry` and `--format rdfxml`.

## 2026-12-11: The snapshot converter reads SKOS-XL labels

EuroVoc and AGROVOC state their labels as SKOS-XL label resources: `skosxl:prefLabel`, `altLabel` and `hiddenLabel`
name a resource whose `skosxl:literalForm` is the text. AGROVOC states them no other way, so the converter found no
concept in its dump; EuroVoc's SKOS-XL dump states each label twice, also as a plain SKOS label on the concept.

- **Decision**: the converter reads a label resource's literal form as a plain label of the concept that names it, for
  the three label properties, whether the resource is a URI or a blank node and whether its triples come before or after
  the concept's (they are matched when the data is built). A deprecated label resource (`owl:deprecated true`) is left
  out, and so is a plain label of the same concept that repeats it (same property, language and text) unless a current
  label resource states it too: EuroVoc's flat labels include its ended ones (136 in the dump read; for example a
  German alternative label ended in 2019). Nothing else of a label resource is read (its dates, EuroVoc's `dct:type`
  and status, AGROVOC's term types). New counts in the meta file: `xlLabels`, `xlLabelsDropped` (deprecated or without
  a literal form) and `plainLabelsDropped`.
- **Cap**: `--max-mb` sets the cap on the unpacked dump (512 MB by default), as AGROVOC's N-Triples is 1.09 GB.
- **Memory**: a subject's maps are made only when it needs them, a scheme's `dct:modified` is read from the subject's
  own date instead of a second copy kept for every subject, and a label resource is kept as a flat list of language
  and text, let go once all labels are matched (the collector then takes no more triples). Before that, every label resource with a date held three
  maps: AGROVOC's peak RSS went from 2.86 GB to 1.8 GB, EuroVoc's from 1.1 GB to 740 to 790 MB (815 MB before
  SKOS-XL), same output and the same scheme facts.
- **Before/after** (rule 8): a dump with plain labels only gives the same file as before (the tests' samples, unchanged
  apart from the new counts). EuroVoc gives the same 7,398 concepts; 76 of them lose ended alternative labels (136
  labels, 74 of them German, the rest in 23 other languages), and nothing else changes. The converter's version string is unchanged: a run against an unchanged source (304) keeps the
  old snapshot until `--force`, as in the entry of 2026-12-08 on RDF/XML.
- **Proof with EuroVoc** (`eurovoc_skos.zip` from the Publications Office, read once on 2026-12-11, 456 MB of RDF/XML,
  not kept in the repository; scheme `http://eurovoc.europa.eu/100141`): 3,783,479 triples to 7,398 concepts in 17 s.
  The same file with every plain label removed gives byte for byte the same NDJSON (the converter before this change
  found no concept in it). The known answers of the SPARQL adapter's smoke file hold in the snapshot (`stordata` and
  `big data` for `c_bf1e2c81`, its broader `4488` and related `2629`, the path `524` > `6062`). NDJSON 20 MB, 3.4 MB
  with `--lang sv,en`.
- **Proof with AGROVOC** (`agrovoc_core.nt.zip` from FAO, read once on 2026-12-11, 1.09 GB of N-Triples, not kept;
  `--max-mb 1100`): 7,435,284 triples to 42,120 concepts in 8 s, 1,269,608 labels read and 363 left out. With the one
  deprecated concept that is the 42,121 concepts AGROVOC's SPARQL endpoint counts (pre-study, 2026-12-07). The Skosmos
  smoke answers hold (`maize` with `corn`, broader `c_1474`, narrower `c_7552`, top concept `c_4788`, `big data` for
  `c_7c4a6cf2`), and the 28 preferred labels of `c_12332` match AGROVOC's own Skosmos (one request). NDJSON 52 MB, 18
  MB with `--lang en,sv`; the profile's `parseSnapshot` holds 166 MB and 54 MB for them, so AGROVOC in every language
  does not fit a Worker's 128 MB.
- **Not done**: notes stated as resources (AGROVOC's 26,810 definitions are `skos:definition` to a resource with
  `rdf:value`), so AGROVOC's snapshot has no definitions; the SPARQL adapter still read plain labels only (EuroVoc's
  endpoint has them; done for a concept's own labels, entry below); publishing either file (a decision per source).
- **Tests**: converter.test.ts (46): samples written for the tests, shaped like EuroVoc's RDF/XML and AGROVOC's
  N-Triples (example.org URIs, not recorded data), a Turtle sample with blank label resources, and `--max-mb` on the
  command line.

## 2026-12-11: The SPARQL adapter reads a concept's SKOS-XL labels

The snapshot converter reads SKOS-XL labels (entry above); the SPARQL adapter read plain SKOS labels only. Both
endpoints we use state every label both ways, so the adapter found every concept, but it also showed the labels
EuroVoc and AGROVOC have ended, which they mark only on the SKOS-XL label resource (`owl:deprecated`, as `1` at
EuroVoc and `true` at AGROVOC): EuroVoc's endpoint has 206 deprecated label resources, 125 of them repeated as plain
alternative labels; AGROVOC's 363.

- **Decision**: `vocab_get_concept` (and the random concept) reads the concept's SKOS-XL labels in the same query, with
  their deprecation, and keeps the converter's rule: a deprecated label resource is left out, and so is a plain label
  of the same property, language and text, unless a current label resource states it too; a label stated only in
  SKOS-XL is added. A concept whose preferred labels are all deprecated (EuroVoc's `5757`, the EMCDDA, renamed) is an
  ended concept, which this adapter shows like any other: its labels are then given as stated, ended ones too, rather
  than none (the converter leaves such a concept out, as it has no preferred label left).
- **Search, suggestions and linked concepts' names stay on plain labels**, for speed. Measured live on 2026-12-11 (two
  runs each, the adapter's search query with the labels read through `skosxl:literalForm` and deprecated ones
  filtered): AGROVOC 10 and 12 s plain against 24 and 19 s through SKOS-XL, EuroVoc 3.3 and 3.0 s against 7.6 and
  3.9 s. The concept query with SKOS-XL took the same time as without (0.25 against 0.29 to 0.32 s at EuroVoc, about
  0.09 s at AGROVOC). So a search can still match an ended label and name it as the matched label; the concept it
  leads to is current. An endpoint with SKOS-XL labels only would find no concept in search; none is known, and a
  setting for it is not added until one is.
- **AGROVOC over SPARQL works without code**: FAO's endpoint (`https://agrovoc.fao.org/sparql`) states plain labels
  too, so AGROVOC needs no snapshot to be read in full by a Worker. Its search is slow: 9 to 12 s through the adapter
  (the core's timeout is 30 s), where AGROVOC's own Skosmos answers the same search in 0.05 to 0.2 s. A vocabulary
  with its own search service is better read through it; SPARQL is for those without one.
- **Before/after** (rule 8): only `vocab_get_concept` and `vocab_random_concept` change, and only for concepts with a
  deprecated label: EuroVoc's `5860` (Czechia) no longer shows the German alternative label "die Tschechische
  Republik"; `5757` and `5430` (NAFTA) show the same labels as before. The recordings are unchanged (they have no
  SKOS-XL rows, so the answers from them are the same).
- **Smoke**: `tests/smoke/adapters.json` adds AGROVOC over SPARQL (5 cases: scheme, search, concept, broader, top) and
  EuroVoc's `5860` with its Swedish alternative label and without the ended German one (new checks `hasValue` and
  `lacksValue`; the case fails with the adapter before this change). Run live on 2026-12-11: 60/60 before the review,
  the new case after it.
- **Not done**: SKOS-XL in search and suggestions (for an endpoint with SKOS-XL labels only); notes stated as resources
  (AGROVOC's definitions, `rdf:value`), so AGROVOC's concepts have no definitions over SPARQL either.
- **Tests**: sparql.test.ts (31): ended labels left out with their plain twins (`1` and `true`), kept when a current
  label resource states them, kept for another property or language, a label only in SKOS-XL added, `false` not ended,
  a concept with only SKOS-XL labels, a concept whose preferred labels are all ended shown as stated (also labels
  stated only in SKOS-XL), deprecation read in any case and language tags matched in any case, as the converter does.
- **User documentation**: `docs/vocabulary-data.md`, new, says per source what an answer leaves out or changes from
  the vocabulary's own data.
- **Reviewed**: mcp-reviewer, 2026-12-11: no blocker. Fixed: an ended concept's labels stated only in SKOS-XL were
  dropped although the rule says all are shown -> kept, tested; the new page said other preferred labels are in the
  JSON answer (no source returns them) and that answers are never cut mid-value (true for JSON only) -> corrected,
  with the label choice per source, the SPARQL and KB hit limits, suggestions' start match, the snapshot's HTML notes
  and TemaTres's term count; deprecation and language tags compared more narrowly than the converter -> the same;
  the testing notes and the smoke file's date did not name the new endpoint -> named; no live check of an ended label
  -> the `5860` smoke case.

## 2026-12-11: ondata's security fix #616 and status phrases #633 ported first (upstream watch, issue #1)

ondata/ckan-mcp-server has 109 commits between `c3d7dc0` and `619089c` (origin/main on 2026-12-11). Most are data
updates (`chore(data):`), logs and releases. 27 touch code or tool text. Two of them come first, on their own branch,
because they close holes our CKAN profile shares with ondata's code at `09e8cdc`:

- **Ported: `55e6f57`** (#616, ondata's advisories GHSA-3x8h-9fx2-x647 and GHSA-r5rr-xv9x-8mj8, published):
  - Portal, registry and endpoint strings stay on their Markdown line (`sanitizeInline`) in seven tools.
  - `ckan_find_portals` builds its links with `markdownLink`. It is a generic Markdown helper, so it went into the core
    next to `sanitizeInline`, byte for byte as ondata's.
  - A SPARQL answer is refused past 8 MiB decoded. Our core already capped every body at 32 MiB (D11). The lower cap
    needed a new per-request option in the contract, `FetchOptions.maxResponseBytes`. It counts decoded bytes and can
    only lower the engine's caps (the wire cap, and the decompressed cap for gzip the server did not declare). It is
    part of the cache key, so an answer cached under a larger cap is never served under a smaller one.
    The refusal reads as ondata's.
- **Ported: `7c327d3`** (#633): error messages name the standard phrase for a status, never the phrase the server
  sent: CKAN, SPARQL, MQA and the registry. The core has its own phrase table (`reasonPhrase`), but it names five
  statuses ondata's does not (423 to 425, 507, 508). Rule 4 asks for ondata's text, so the profile keeps ondata's list
  (`httpStatusPhrase`). We reported the free-text phrase to ondata ourselves.
- Deviation D18, with the parity case `package-search-or-md` checked against ondata's answer with exactly the notes
  change applied. 20 ondata tests ported (ondata's Workers status case is the Node case here) (`docs/test-parity.md`).
- **Not yet ported**, each its own round later. The watch baseline stays at `c3d7dc0` until they are done or dismissed:
  - CKAN error hints and behaviour: #608, #611, #617, #622 to #625, #629, #630.
  - `CKAN_AUDIT_LOG` (#606).
  - The Worker's fair-use instructions (#607) and per-IP rate limit (#609).
  - From italianparliament-mcp: `destructiveHint=false` (#130) and `rss_url` (#121).

## 2026-12-11: ondata's CKAN error hints and fixes ported (upstream watch, issue #1)

The second round from ondata/ckan-mcp-server `c3d7dc0..619089c` (the first was #616 and #633, entry above). Eight
commits from 2026-11-21 to 2026-12-10, ported with their tests (deviation D19, `docs/test-parity.md`):

- `4ed87ef` (#608): a column-quoting hint for a 409 on SQL that names a missing column or a syntax error; the `sql`
  argument says so; a bare `*` in `ckan_package_search` is sent as `*:*`.
- `856e8ce` (#611): `ckan_find_portals` serves the last good registry list, with its date, when datashades.info fails.
  ondata kept one download at a time and its cache in the module. Here the cache belongs to the engine, so the shared
  download stays in the module and each caller writes the result to its own engine's cache. Ours: no caller waits
  more than 20 s on a download another caller started, and an older one is replaced, since on Workers a download
  whose request ended can stay unsettled for good (ondata's module promise has no deadline).
- `fead8c9` (#617): an API path copied into `server_url` is dropped.
- `0dc8ce9` (#622), `17196f1` (#623), `f6df426` (#624, #625), `dbe5bc2` (#629): clearer errors for the full-text row
  limit, a 404 on search, a 200 answer that is not CKAN, and refused SQL functions.
  `formatCkanError`, `describeNonCkanBody`, `CkanNotApiError` and the rewrite table are byte for byte ondata's at `619089c`.
  Ours: the body is trimmed before it is parsed, as ondata's decoder does, so whitespace reads as an empty answer.
- `294145e` (#630): `ckan_status_show` answers online when only `status_show` is refused and a search works.

28 ondata tests ported, and the expectations ondata changed in three tests (`0dc8ce9`, `f6df426`, `dbe5bc2`) changed here too. One test is sharpened: the
concurrent registry calls of #611, which passed here without the shared download.

From this range, `CKAN_AUDIT_LOG` (#606), the Worker's fair-use instructions (#607) and its per-IP rate limit (#609)
were each ported in their own round (entries below). From italianparliament-mcp, `destructiveHint=false`
(#130) and the `bill-progress` half of `rss_url` (#121) are ported (entries below); the `documents` half waits for that
tool's round.
The watch baseline stays at `c3d7dc0` until they are done or dismissed.

## 2026-12-12: ondata's `CKAN_AUDIT_LOG` ported

ondata `63deb9b` (#606): `CKAN_AUDIT_LOG=full|minimal|off` trims or turns off the two stderr lines the CKAN profile
writes on Node, the audit line per request and the `success=false` line with the portal's answer (deviation D20,
`docs/test-parity.md`). `full` stays the default, so nothing changes unless it is set. `minimal` leaves out what a user
typed (`q`, `fq`, `sql`, `id`) and cuts the portal URL to its origin and path; `off` writes neither line.

ondata reads `process.env` directly. Here the setting comes through the core config (build rule 7), as `AUDIT_LOG`
under the host's prefixes, so the CKAN host reads `CKAN_AUDIT_LOG`. On Node the config source is `process.env` itself,
so the value is read on every call as in ondata. The audit line is written only where the runtime reports Node
(`process.versions.node`), as in ondata, and both lines follow the setting wherever they are written; on the Worker
it comes from its bindings (none set, so `full`). Whether the Worker's runtime writes them is not checked here.
12 ondata tests ported.

## 2026-12-12: ondata's fair-use instructions on the hosted Worker ported

ondata `7884ccc` (#607): the public Worker sends a fair-use text as MCP server instructions at initialize; stdio and
Node HTTP send none (deviation D21, `docs/test-parity.md`). The text is ondata's, byte for byte, in `host-ckan`
(deployment text belongs to the host, not the profile). As with the Worker's service headers and demo notice, ondata's
text is the default and a deployment can set its own, here with `CKAN_HOSTED_INSTRUCTIONS`. Our test Worker sets its
own (`packages/host-ckan/wrangler.toml`), as it does for its headers and demo notice: ondata's text calls itself the
free public hosted instance of CKAN MCP Server, which a test instance of this project is not.

## 2026-12-12: ondata's per-IP rate limit on the hosted Worker ported

ondata `2dfa1c9` (#609): POST `/mcp` on the public Worker is limited to 200 requests a minute per client address,
through a Workers rate limiting binding; a refusal is a 429 with `Retry-After: 60` and a JSON-RPC error, and the limit
fails open (deviation D22, `docs/test-parity.md`). ondata measured assistants at up to 105 requests a minute per
address and bulk scrapers at 465 to 3,620.

The check is generic, so it lives in the core's Worker handlers as `requestLimit` (a limiter from the env, the refusal
text, `Retry-After`), next to the login's attempt limiter, which uses the same structural `AttemptLimiter` type. Unlike
the login's limiter, which keeps a login closed without it, this one fails open, as ondata's: it protects a shared
service, and a broken binding should not take the service down. The CKAN host passes its binding, `MCP_RATE_LIMITER`
(`namespace_id` 1003; host-services has 1001 and 1002), and ondata's text, or its own with `CKAN_RATE_LIMITED_MESSAGE`,
which our test Worker sets for the same reason as its instructions. Other hosts are not limited until they opt in.

## 2026-12-12: italianparliament-mcp's explicit `destructiveHint` ported

The original's `fd77cba` (#130, v0.39.1) declares `destructiveHint: false` on every tool, since the OpenAI directory
requires all three hints even where MCP would imply them. Ported ahead of the port's baseline `fd46810` as deviation
P14 (`docs/parliament-port.md`): the six ported tools carry it, and both parity checks of `tools/list` allow exactly
that field.

## 2026-12-12: italianparliament-mcp's Camera feed (`rss_url`) ported

The original's `a8384ff` (#121, #122, v0.39.0) gives a Camera act's `bill-progress` rows the Senato RSS feed of its
C.<n> phase, found with one short Senato query (10 s, one attempt), empty when the lookup fails. Ported ahead of the
port's baseline `fd46810` as deviation P15 (`docs/parliament-port.md`), with the original's lookup tests and one test
of our own that the rows carry the feed. The parity recordings were made at `fd46810`, before the lookup existed, so
a `bill-progress` call on our side may send at most that one unrecorded request, to dati.senato.it only; the lookup then fails and the observation must equal
the original's. Re-recording at a newer commit would replace this exception when the port's baseline moves. The
`documents` half of #121 waits for that tool's round.

## 2026-12-13: upstream watch baselines moved (issue #1)

Every change in the two watched repositories up to their heads on 2026-12-13 is now ported, noted or dismissed, so
the baselines in `scripts/upstream-watch.json` move.

- **ondata/ckan-mcp-server: `c3d7dc0` → `9f8c4d3`.** The code changes of `c3d7dc0..619089c` are ported as D18 to D22
  (entries 2026-12-11 and 2026-12-12). `619089c..9f8c4d3` holds only `chore(data):` commits, which the watch ignores.
- **ondata/italianparliament-mcp: `fd46810` → `a3e438b`** (v0.39.1). The hold of 2026-11-14 ("nothing more on the
  parliament for now") ended when Björn asked for #130 and #121 on 2026-12-12.
  - Ported: `fd77cba` (#130) as P14, and the `bill-progress` half of `a8384ff` (#121) as P15.
  - Noted, not ported: the `documents` half of `a8384ff` (`docRssUrl`, the `rss_url` column), with that tool's round.
  - Noted, not ported: `42b6019` (#128) serves `/.well-known/openai-apps-challenge` from a secret, for listing ondata's
    deployment in OpenAI's plugin directory. Without the secret it answers 404, as our Worker does for that path. It
    belongs to a deployment that is listed there; port it when one of ours is.
  - Dismissed: `5ebcc84` and `3699753` (#117, v0.38.1), the original's own record/replay of SPARQL fixtures and its
    CI; the port has its own recordings (`docs/parliament-port.md`).
  - Dismissed: `86c6256`, `dcc1c11`, `3d07ad4`, `9d4c4f7` (#123 to #127), a Claude plugin with a remote connector
    and a skill: packaging for ondata's distribution, not the server.
  - Dismissed: releases `d5bb96d` and `a3e438b` (version and notes) and docs-only commits.

## 2026-12-13: a text cut with a trailer closes the code block it cuts

`truncateTextKeeping` (the core's text answer with a trailer kept after the cut, used for the source line of the
`vocab_*` tools and the ecosystem tools) could cut inside a fenced code block, such as an untrusted note from `wrapUntrusted`. The block then stayed
open, and the truncation marker and the trailer were rendered as part of it, so a client could miss the source line
(found in review, 2026-12-11). The cut now closes an open block with its own fence before the marker, within the
limit. It follows CommonMark's fence rules: up to three spaces of indentation, a closing fence of the same character,
at least as long and alone on its line, and no backtick in the rest of a backtick opener's line. A tool's answer changes
only when it is cut (over the character limit, 50,000 by default) inside a block: the `vocab_*` tools' notes, which
`wrapUntrusted` fences (`vocab_get_concept`, `vocab_random_concept`), are the likeliest place; the Markdown then has a
closing fence before the marker, and nothing else changes. `truncateText`, the cut without a trailer, is ondata's and
unchanged, so CKAN answers stay as ondata's.

## 2026-12-13: The snapshot converter reads notes stated as resources

- **Why**: AGROVOC states its definitions as a resource with the text as `rdf:value` (`skos:definition <xDef_…>`,
  `<xDef_…> rdf:value "…"@en`), and the converter read only literal notes, so AGROVOC's snapshot had none of its
  26,810 definitions (entry "The snapshot converter reads SKOS-XL labels", "Not done").
- **Decision**: a SKOS note property (`definition`, `scopeNote`, `note`, `example`, `historyNote`, `editorialNote`,
  `changeNote`) whose object is a URI or a blank node gets that resource's `rdf:value` literals, matched when the data
  is built, as SKOS-XL labels are, since the resource may come before or after the concept. A resource named by two
  concepts gives its text to both. One without `rdf:value` text is left out and counted; nothing else of a note
  resource is kept (its source or date). The meta file counts `noteResources` and `noteResourcesDropped`.
- **Before/after** (rule 8): a file with literal notes only gives the same lines as before (the tests' samples,
  unchanged apart from the new counts); a file with note resources gains those notes and nothing else changes. Not
  checked on the real EuroVoc, YSO or UNESCO files (not kept). The converter's version string is unchanged: a run
  against an unchanged source (304) keeps the old snapshot until `--force`, as in the two entries above, so AGROVOC's
  definitions need a run with `--force`.
- **Not done**: the SPARQL adapter still reads literal notes only, so AGROVOC's concepts have no definitions over
  SPARQL; AGROVOC's full file was not converted again for this change.
- **Tests**: converter.test.ts (47): the AGROVOC-shaped sample's definition now read, and a Turtle sample with named and
  blank note resources, before and after the concept, one shared by two concepts, two without text, and `--lang`.

## 2026-12-13: Request bodies are read only up to a cap

An external review (Antigravity, 2026-12-13; checked against the code) found that the login's form reader read the
whole body before checking it against `MAX_FORM` (16,384 characters). Our own review of the fix found the same on
POST /mcp: the core reads the body whole for the log line (`request.clone().json()`, as ondata's Worker does) before
the MCP transport, which reads with its own cap of 4 MB, refuses it. Both are open to anyone (the login's register,
authorize and token routes; a public service's /mcp), so a client needing no secret could make a Worker hold a body up
to the platform's request limit (about 100 MB on Cloudflare) in an isolate of 128 MB.

- **Login**: `readCappedBody` (`core/src/request-body.ts`) refuses a declared `Content-Length` over `MAX_FORM` bytes of
  UTF-8 (four times the character cap) without reading, and otherwise stops and cancels the body once it passes that
  many bytes; the character check after decoding is unchanged, so no answer changes for a form within the cap.
- **POST /mcp** (every core Worker, the CKAN one included): the log line now reads a copy of the body with the
  transport's own reader and cap (`readRequestBody`, `DEFAULT_MAX_REQUEST_BODY_SIZE`, MCP SDK) and lets go of the copy;
  the transport reads the body itself as before, with its checks in their order, so every answer is unchanged (tested
  equal to the transport alone for a body too large, too large with a wrong `Accept`, a failing body and invalid
  UTF-8). A first version read the body once for both and rebuilt the request; review found that it changed answers
  (500 for a failing body, 413 before 406 or 415, invalid UTF-8 growing past the cap), so it was replaced. The cancel of
  the copy is not awaited: a copy's cancel settles only when the original is done too. The SDK's cap itself (since SDK
  1.32.2; ondata's 1.27.1 has none) is recorded as deviation D23. A tools/call over the cap, refused by the
  transport, no longer gets a log line or data point (before, it was logged as an error); every other line is as
  before.
- **Tests**: `request-body.test.ts` (8, new: a cap passed on a later chunk, a declared length over and at the cap,
  chunks joined with a character split between two, an empty body; /mcp refused after reading about the cap, the same
  answers as the transport alone, a chunked body under the cap served, the several-service Worker) and `login.test.ts` (one new: a streamed
  body of 100 MB with and without a declared length, a form within the cap read, a registration with its length
  stated). Each check fails a test when removed or weakened (declared-length check, running total, joining, the log
  line's capped read); the cancels are not observed by a test (memory is bounded by the caps without them).

## 2026-12-13: A snapshot load still running after the wait counts as a failure

An external review (Antigravity, 2026-12-13; checked against the code) found that a snapshot host that hangs never
engaged the backoff. A caller waits at most 15 s for a load (entry of 2026-11-18, "A load other calls wait for"),
the core's HTTP timeout is 30 s, and a call more than 15 s into a load starts a new one, so the first load's failure
was ignored as superseded. With one call every 15 s or more, every call waited 15 s and started another request.

Now, when a caller's wait ends with the load still running, that counts as a failure, as a failed load does: without
a copy the live service answers for a minute (`RETRY_AFTER_FAILURE_MS`), with one the copy is kept until the next
revalidation; the load goes on and still sets the copy if it ends well. A call that joins a running load waits only
for what is left of its 15 s. A load whose starter went away before its wait ended (on Workers its I/O may never
settle) is started afresh by the next call after 15 s, as before, unless a call joined it meanwhile: that call's wait
ends with the load still running and counts it as failed, since a joiner cannot tell a lost load from a hanging host,
so the snapshot is asked for again after the minute (with a copy, at the next revalidation). On Node, a load that ends
well after the wait still sets the copy; on Workers it may not get to. Tests: the hanging-host case (calls a wait
apart neither wait nor ask again until the minute is over), a lost starter restarted after the wait, a late success
setting the copy, a copy kept until the next revalidation, and the shorter wait; waits are read from the timers set,
not the clock, and each part fails its test when changed.

## 2026-12-13: Ecosystem answers keep snake_case names, rank an exact name first, and keep the README outcome

An external review (Antigravity, 2026-12-13; checked against the code and the real index) found three faults in the
ecosystem profile, all deployed:

- **README openings lost underscores**: the emphasis rule took `_` pairs anywhere, so "the dcat_rdf_harvester and the
  ckan_dcat_json plugins" became "dcatrdfharvester and the ckandcatjson". `_` emphasis is now removed only at a
  word's edge; `*` as before.
- **An exact plugin or package name was not always first**, as the search's own description promises: hits were
  ordered by matched words, then score, and the exact-name bonus (+20) could lose to more matched words or to another
  hit's bonus for portals using it. An exact match now sorts first. Before/after over every plugin
  and package name in the index (3,426): 4 answers change, each now led by the exact match (e.g. `ckanext-rdf` gives
  `okfn/ckanext-rdf`, not `ckan/ckanext-dcat`).
- **README lookups were not cached when README.md is missing**: the core client caches 2xx answers only, so a
  repository with README.rst or no README was asked again on every call (2 or 3 GitHub requests). The outcome (found,
  none, no prose) is now kept a day in the engine cache, as the README itself; GitHub not answering is not kept. A
  kept outcome counts as a cache hit in the log line. Its key carries a version of the opening's reader, raised when
  the reader changes, as an outcome no longer recomputes from the cached README on each call. An outcome computed from
  a README the HTTP cache already held may stand up to about two days after GitHub served it.
- **Not checked**: the README openings before and after over real READMEs (only the cases in the tests); the cleaner
  now also keeps the underscores of bare rst references (`CKAN_ and Solr_`), which it removed by accident.

Tests: data.test.ts (two new) and contract.test.ts (one new); each fix fails its test when removed.

## 2026-12-13: Core hardening from the external review: cache key, IPv6 literals, login sizes

Three findings of the external review (Antigravity, 2026-12-13; checked against the code) in the core. The cache key
and the login are our own code; the IPv6 lookup has the same flaw as ondata's (`src/utils/http.ts:826`), so the fix
is a deviation (D24):

- **Cache key** (`net/client.ts`): the key held the method, URL, body, the caller's key and a lower body cap, but not
  what else decides an answer or the checks it passed. A strict call to a listed private hostname could be served what
  a private-allowing call had fetched, without its DNS check; an HTTPS-only call what an earlier call fetched across an
  HTTP redirect; and a call with one `Accept` what was fetched with another. The key now also holds the request
  headers, whether credentials (`Authorization`, `Proxy-Authorization`, `Cookie`) were sent (not their value: a hash
  of a secret is still derived from it), the user agent asked for (`honest` or a fixed one), `allowPrivateHosts`,
  `httpsOnly` and `maxHops`. A secret in another header would go into the key; the contract says not to send one on a
  cached call, and that a call whose answer depends on which credential it sends needs its own `key` part. No caller
  mixed these today (the one credentialed caller, the TemaTres write client, does not cache). A plain call
  keeps its key; a call with headers (the SKOS adapters' `Accept`) gets a new one, so its cached answers are fetched
  once more after the deploy.
- **IPv6 literals** (`net/guards.ts`): `assertHostnameResolvesSafe` gave the resolver `URL.hostname`, which keeps an
  IPv6 literal's brackets, so on Node every IPv6 literal URL failed as "Server not found". The resolver now gets the
  bare address; the private-host check still compares without brackets, as before. On Node, `sparql_query` with a
  public IPv6 literal endpoint is now sent, where ondata refuses it for its DNS check (D24); private literals stay
  refused.
- **Login sizes** (`login.ts`): a redirect address was limited to 512 UTF-16 units, so ten non-ASCII addresses gave a
  client id over `MAX_TOKEN` that registration still returned (201) and nothing then accepted. It is now counted in
  UTF-8 bytes of its JSON form, as the client id stores it. Testing the largest registration through the whole flow
  found a second limit: a token request carries the code and the client id it holds (about 10,000 and 7,000
  characters at the largest registration), so the form went over `MAX_FORM` (16,384) and was refused. `MAX_FORM` is now
  `2 * MAX_TOKEN + 4096` (36,864 characters; read up to four times that in bytes, as before). A form of up to 16,384
  characters is answered as before. A loopback address at authorize, matched to a registered one by its parts, is
  also refused past the registered size with a port added (`MAX_URI` + 6 bytes): a long spelling of the same path
  (dot segments) went into the code and made it too long to be accepted.

Tests: `client.test.ts` (five new), `guards.test.ts` (two new, one using Node's resolver on IP literals, which
makes no network call) and `login.test.ts` (one new; one form made longer to stay over the new cap). Each part fails
a test when removed.

## 2026-12-13: HTML text from upstreams is read in linear time, without prototype entities

Finding 22 of the external review (Antigravity, 2026-12-13; checked against the code), in our own profiles:

- **Entities**: `decodeEntities` in `profile-skos/src/text.ts` and `profile-example/src/akn.ts` looked names up on a
  plain object, so `&constructor;` became the text of a function. The tables have no prototype now; such names stay
  as written.
- **Quadratic expressions**: `htmlToText` (SKOS notes, snapshot notes, the change tools' previews) used regular
  expressions that a backtracking engine runs in quadratic time on many openings with no end (`<a href` repeated:
  0.2 s at 56 kB, about a minute at 1 MB, against an upstream answer cap of several MB). The script and style removal
  and the link step are now scans whose searches are asked in rising order, so the text is searched about once and
  nothing is stored per ">" or quote; per href that completes a link one number is kept, and the link is found again
  when it is rendered (a first version kept every position and took about 1 GB for 16 MB of quotes). Measured on
  16 MB, before garbage collection: quotes 0.05 s and 16 MB of heap, `<a href='x'>` 0.3 s and 8 MB, complete hrefs
  0.2 s and 110 MB, a million rendered links 0.7 s and 110 MB (mostly the output). The tag steps run only up to the
  last ">" (a tag ends there). The output is the same: a test compares it with the old expressions on 20,000 random inputs
  (more than 2,000 of them with a link) and on hand-picked links (two targets in a tag, ">" in a target, quotes that
  differ), with the old expressions kept in the test as the reference.
- **Same bound elsewhere**: the change tools' `markupOf` and the example profile's tag strip; the TemaTres adapter's
  top-concept lookup (`/hasTopConcept\s+rdf:resource="([^"]*?)(\d+)"/` on the SKOS export, quadratic on a long run of
  digits with no closing quote) is now `topConceptBase`, compared with the expression in the same way.
- **Not changed**: the example profile's `attr` lookup (`<an:${element}\b[^>]*...`) reads metadata of files from one
  fixed repository; `core/src/sparql.ts` strips tags in the SPARQL query check, inherited from the original. The
  ecosystem profile's README reading (`profile-ckan-ecosystem/src/data.ts`, `readmeOpening`) has the same flaw and
  is not bounded by its caps (the engine's 32 MiB): `<!--` repeated with no end took 1 s at 80 kB. The README comes
  from any repository in its index; it is left to a change of its own.

Tests: `text.test.ts` (seven, new) and `akn.test.ts` (two new). The time tests use 200 kB, which the old expressions
took seconds on, so a regression fails soon. Each part fails a test when removed or changed, except changes that
cannot change a result or the time (a quote or a "<" is never a ">"; after a target with no closing quote there is
no later quote; the link searches shared between the two loops, asked out of order, search again) and the adapter's
call of `topConceptBase`, which is tested on its own.

## 2026-12-13: Small SKOS and converter fixes from the external review

Findings 23, 25.1-25.3 and 34 of the external review (Antigravity, 2026-12-13; checked against the code), all in our
own code:

- **Hash concept URI base** (`profile-skos/src/tools.ts`): URIs were compared without their fragment, so a base
  `http://ex.org/voc#` was a prefix of `http://ex.org/vocabulary/10`, which was then read as id `10` of that vocabulary
  instead of refused. The fragment, a lone "#" included, is now part of the comparison; a base URL is still compared
  without one.
- **SPARQL labels** (`adapters/sparql/adapter.ts`): linked concepts are labelled in one list of at most 300, which put
  narrower concepts before related ones and the path. A concept with 300 or more narrower concepts left its related
  concepts, and the steps of its path above its direct broader concepts, with ids as labels. The order is now broader, path, related, narrower.
- **Skosmos** (`adapters/skosmos/adapter.ts`): the concept itself, also as the end of its path, was tagged with the
  language asked for, even when its label was in another language or untagged; it now carries its label's own
  language, or none. A REST root followed by a lone "?" or a fragment is no longer recognized as one (the vocabulary
  would be read from another address), as the KB adapter already did.
- **Dry run** (`change-tools.ts`): the text of a change leaves out the bodies of script and style elements, so a
  change inside one showed as no change. When either side has such an element and the two differ, the change is now
  also shown as stored, and when only such code changes the dry run says so (not "only its markup changes").
- **Converter** (`snapshot-converter/src/collect.ts`): `build()` wrote the other side of each link into the gathered
  data, so a second build for another scheme counted links of the first one as dropped, and a link of a concept to
  itself was counted twice. The other side is now kept per build, and a link to itself gets none.

Tests: `skosmos.test.ts` (one new, one extended), `kb.test.ts` (three cases), `profile.test.ts` (the base URL's
fragment), `sparql.test.ts` (a path of two steps), `change-tools.test.ts` and `converter.test.ts` (one new each). Each
part fails a test when removed.

## 2026-12-14: Test hygiene and check scripts from the external review

Findings 31.6, 31.5, 31.1 and 29 of the external review (Antigravity, 2026-12-13; checked against the code):

- **A real DNS lookup in a test** (`host-example/tests/host.test.ts`): the logging test loads fresh modules and stubbed
  `fetch` only, so the core's DNS check looked up `api.github.com` (failing offline). The fresh core now gets a DNS
  stub, and the test checks that the lookup went to it.
- **Loops that could check nothing** (`profile-skos/tests/profile.test.ts`): two loops over limits (a cut list before
  tiny entries, a note of emoji) skipped a limit when a condition was not met and asserted nothing about how many
  limits they checked, so an answer that never met it passed. Each now counts what it checked and requires most of the
  limits it does today (76 and 337). A third loop of the same shape (a note cut inside a character) could not pass
  empty, since it asserts a cut note at most limits; it got the same count (308) for uniformity.
- **The `rateLimit: false` bypass** (`core/tests/client.test.ts`): ondata's test of it in `rate-limiter.test.ts` never
  calls the HTTP client. It stays as ported; a core test now sends such a request through an exhausted limiter. (The
  CKAN profile's `fetch.test.ts` already failed without the bypass.)
- **Check scripts** (`scripts/check-boundaries.mjs`, `scripts/check-worker-bundle.mjs`): the boundary check saw
  only `@ondata-extended/profile-*` names, not a relative path into another package; not a dynamic import of a template
  literal; Node imports only in the core, not in the profiles; and it let any line of core code with "ondata's" in a
  comment name a backend. It now resolves relative imports to their package, reads a template literal without a
  placeholder as a literal, checks the profiles' `src` for Node imports too, and exempts only comment lines that cite
  the origin (no code before or after the comment on the line); a package name counts anywhere in a specifier, also
  in a path through `node_modules`. None of these found a violation in today's code. The script takes `--root=<dir>`
  for its tests. The Worker bundle check left its temporary folder behind on failure (`process.exit` inside `try`); it
  now sets the exit code and stops, so `finally` runs.

Tests: `client.test.ts` (one new), `host.test.ts` and `profile.test.ts` (changed), and the boundary check's first test
file, `scripts/tests/check-boundaries.test.ts` (two; the test run now includes `scripts/tests`), which fails when any
of the new detections is undone. The Worker check's failure path was checked by forcing it (exit 1, no folder left);
it has no test.

## 2026-12-14: README openings are read in linear time and up to 1 MiB

Left from the external review (Antigravity, 2026-12-13) when HTML text was made linear on 2026-12-13: the ecosystem
profile's `readmeOpening` had the same flaw, and the README request had no cap of its own.

- **Linear reading** (`profile-ckan-ecosystem/src/data.ts`): removing comments (`<!--`), images, links and tags used
  regular expressions that a backtracking engine runs in quadratic time on many openings with no end (at 80 kB: 0.7 s
  for comments, 2.4 s for images or links, 1.1 s for tags; a README may weigh up to the engine's 32 MiB). They are now
  scans that find each delimiter once, in rising order; each is below 1 ms at 80 kB. The code-block, backquote and
  emphasis expressions stay: their openings pair up with each other, so they were already linear. The output is the
  same: a test compares it with the old expressions on 20,000 random READMEs, and the old function is kept in the test
  as the reference.
- **Size cap** (`tools.ts`): the README request asks for at most 1 MiB (`maxResponseBytes`), far above a usual README.
  Past it (or past a lower cap of the deployment's) the core stops reading, and the answer says the README is larger
  than the cap that stopped it, rather than that GitHub could not be reached. That outcome is kept a day, like the
  others.

Tests: `readme.test.ts` (three, new) and `contract.test.ts` (one new, one changed for the new option). Each part fails
a test when removed or changed, except two changes that cannot change a result (the ")" search starting at the "("
or after it; going on after no "]" is left, rather than stopping).

## 2026-12-15: ondata's accent fallback fix (#636) ported

The accent fallback in `ckan_package_search` retried with `stripAccents(params.q)`, the bare user query, so with
`content_recent` the retry dropped the date clause and its all-dates results replaced the empty recent answer
(found in the external review of 2026-12-13, finding 16; reported upstream as ondata #635, fixed by our PR #636,
merged as ondata's `1daefce`). Ported ahead of the baseline as deviation D25 (`docs/test-parity.md`): the retry strips
accents from the composed query, goes through `convertNowForExtraFields` like the first request, and when it is used,
its query is the one JSON `effective_query` and the markdown **Effective Query** report. The code is ondata's, line
for line, in `profile-ckan/src/tools/package.ts`.

ondata's six tests are ported (`package-search-accent-fallback.test.ts`), with the reach changed as for its other
`package_search` tests. Not ported: ondata's `8f2c6ba` (#638, telemetry for `content_recent` and the accent retry),
merged the same day; it is left for the next baseline review.

## 2026-12-16: ondata's SPARQL Update fix (#639, GHSA-2j83) ported

ondata published GHSA-2j83-v84p-hjfq (high) on 2026-12-16: `sparql_query` declares itself read-only, but its check
only asked for the word `SELECT` somewhere outside comments, so an update whose `WHERE` holds a `SELECT` subquery
(`DELETE { ?s ?p ?o } WHERE { { SELECT ?s ?p ?o WHERE { ?s ?p ?o } } }`), or one with `"SELECT"` in a literal
(`DROP ALL ; INSERT DATA { <urn:a> <urn:b> "SELECT" }`), went to the endpoint. Both passed our port's check too
(tried on 2026-12-16), so the CKAN Worker in production had the flaw. Fixed in ondata's `b112658` (#639, v0.4.152);
ported ahead of the baseline as deviation D26 (`docs/test-parity.md`). The code in
`profile-ckan/src/tools/sparql.ts` is ondata's, line for line: the query is parsed with Traqula and only a single
`SELECT` query is accepted; undeclared prefixes get a placeholder for the parse, up to 32; the parser is built once.
With Traqula 1.6.0 and `skipValidation: true`, as both call it, the parser does not report an undeclared prefix (tried
on 2026-12-16 in triple patterns, property paths, datatypes, `VALUES`, `SERVICE`, function calls and `FROM`), so the
placeholder loop is not reached: removing it fails no test. It is kept, as ondata's code, for a parser version that
reports them.

Ours, beyond ondata's commit, all before the parse; the query sent is the caller's:
- each run of blanks is shortened to one character for the parser (a newline if the run held a line break, so
  comments end where they did). Traqula reads `NOT EXISTS` only with exactly one space between the words, so a run
  of spaces or tabs there (no line break) is now read as one space and accepted (it is valid SPARQL 1.1), while a run
  with a line break is still refused, as before; and the offset in a lexer error (`at offset: N`) counts in the
  shortened text.
- a query with a codepoint escape (`\u` with four hex digits, `\U` with eight) is refused, with a message to write the
  characters themselves.
- a query longer than 10,000 characters, counting each run of blanks once, is refused as too long to check. The
  longest `sparql_query` in ondata's published Worker telemetry (717 calls, read on 2026-12-16) has 3,148 characters.

Effect for callers: a query the endpoint would run in its own dialect but that is not SPARQL 1.1 is now refused, for
example a Virtuoso `define input:inference …` pragma, a Blazegraph named subquery (`WITH { … } AS %x`) or SPARQL 1.2
syntax; the only way round is to write it in standard SPARQL 1.1.

Traqula is pinned to 1.6.0, the version ondata locks, a dependency of `profile-ckan` (ondata bundles it as a
devDependency); the packages it depends on, which hold the lexer and grammar, are held at 1.6.0 and 1.1.0 by
`overrides` in the root `package.json`. It was published on 2026-12-15; before installing, its four packages were checked for install scripts
(none) and the release tag (`v1.6.0` in comunica/traqula), and it was installed with `--ignore-scripts`. It bundles
for Workers without Node built-ins (`check:worker-bundle`; not run in the Workers runtime before deployment); the CKAN
Worker grows from 533 to 788 KiB minified. `@traqula/chevrotain` is Apache-2.0
and bundles lodash-es (MIT); both are named in `NOTICE.md`.

Not changed: the core's `validateSelectQuery` (used by the parliament profile) requires the query to start with
`SELECT` and refuses any update keyword outside literals and IRIs, so neither example passes it.

## 2026-12-16: ondata's telemetry for the accent retry (#638) ported; upstream watch moved

ondata's `8f2c6ba` (#638), left open on 2026-12-15, is ported ahead of the baseline as deviation D27
(`docs/test-parity.md`). The search telemetry of `ckan_package_search` gains `accent_retry` (`used` or `empty`, absent
when no retry ran), and the CKAN Worker's log entry gains `content_recent` and `content_recent_days` when the call
passes them. Telemetry fields are part of the CKAN compatibility (architecture rule 4), so they follow ondata.
`accent_retry` reaches the log line as the other search results do: the profile notes it through `ctx.telemetry`, and
the core's Worker handler adds the note to the entry. `content_recent` and `content_recent_days` are arguments: the
CKAN Worker's `ckanLogEntry` picks them from the call, and the profile's `TELEMETRY_FIELDS`, which other hosts use,
lists them too (a test keeps the two in step). ondata's three tests are ported. Its change to the Python telemetry
archiver and to `data/README.md` has no counterpart here.

The upstream watch (issue #61) is reviewed up to the heads of 2026-12-16:
- ondata/ckan-mcp-server, `9f8c4d3` to `ff8f201` (25 commits, 19 of them data and docs commits, which the watch
  ignores):
  - **Ported:** `1daefce` (#636, D25), `b112658` (#639, D26) and `8f2c6ba` (#638, D27).
  - **Dismissed:** the releases `0b76dae` (v0.4.151) and `205430d` (v0.4.152), which carry only version bumps and
    release notes, and `6a4ddf1`, which records GHSA-2j83 in ondata's `SECURITY.md`.
- ondata/italianparliament-mcp, `a3e438b` to `517dc27`: one commit, `LOG.md` only (an outage note), which the watch
  ignores.

Both baselines move in `scripts/upstream-watch.json`.

## 2026-12-17: ondata's bounded SELECT check (#641, GHSA-f8r8) ported; upstream watch moved

ondata published GHSA-f8r8-9xc2-vf2c (high) on 2026-12-17: the SELECT check that `sparql_query` gained in v0.4.152
(GHSA-2j83, D26) could take super-linear time on some short queries, and it runs before the endpoint URL is checked.
Fixed in ondata's `34a867e` (#641, v0.4.153); ported ahead of the baseline as deviation D28 (`docs/test-parity.md`).
Our D26 port already parsed a shortened copy and refused codepoint escapes and long queries; ondata's fix does the
same, so the port replaces ours with ondata's code, line for line: `sparqlParseInput()` builds the text the parser
gets, `SPARQL_MAX_PARSE_LENGTH` is 6,000 (was 10,000 here), and the two refusals and the `query` descriptions carry
ondata's wording. The query sent is still the caller's.

ondata's 15 tests in `sparql-parse-cost.test.ts` (162 with their loops) are ported unchanged but for the import
path and a header naming their origin. Our five D26 tests
stay, with the new name, limit and messages. The parity check of `listTools` gains a deviation for `sparql_query`,
whose description and `query` argument now state the limit and the escape refusal.

The upstream watch (issue #61) is reviewed up to `ac90222`, the head of 2026-12-17:
- **Ported:** `34a867e` (#641, D28).
- **Dismissed:** the release `60d88f5` (v0.4.153), which carries only version bumps and release notes, and `ac90222`,
  which records GHSA-f8r8 in ondata's `SECURITY.md`. The other eight commits are data and log commits, which the watch
  ignores.
- ondata/italianparliament-mcp has not moved from `517dc27`.

The ckan baseline moves in `scripts/upstream-watch.json`.

## 2026-12-22: Traqula 1.7.0

Traqula 1.7.0 (2026-12-22) fixes super-linear lexing, parsing and algebra translation of crafted SPARQL
(GHSA-8cxp-rjmh-f2jq, high, published 2026-12-22; affected `< 1.7.0`). `sparql_query` parses every query with
Traqula, so `@traqula/parser-sparql-1-1` (a dependency of `profile-ckan`) and the `@traqula/rules-sparql-1-1` override
in the root `package.json` move from 1.6.0 to 1.7.0. `@traqula/core` (1.6.0) and `@traqula/chevrotain` (1.1.0) have
no new release and stay. Before installing, the two packages were checked for install scripts (none) and their
`gitHead` against the release tag (`v1.7.0` in comunica/traqula, `a37505b`); installed with `--ignore-scripts`.

Nothing in `sparql_query` changes: the shortened copy, the escape refusal and the 6,000-character cap are ondata's
(D28) and stay as long as ondata has them. With `skipValidation`, as `sparql_query` calls it, 1.7.0 still does not
report undeclared prefixes (tried on 2026-12-22), so the placeholder loop stays unreached. ondata's `package.json`
asks for `^1.6.0` and its lock holds 1.6.0. Before and after (2026-12-22): 81 queries (every query-like string in
`sparql-integration.test.ts`, `sparql-parse-cost.test.ts`, `parity/cases.ts` and `sparql.ts`, plus 32 written for
the check: aggregates, blank nodes, BIND, paths, every query and update form, invalid texts) give the same verdict
(query type and subtype) and the same first three lines of the parser's message in 1.6.0 and 1.7.0 with
`skipValidation`. So the tool's output does not change, and it is no deviation.
The CKAN Worker's bundle grows from 788 to 790 KiB minified.


## 2026-12-26: ondata's response cap while reading (#647, GHSA-pc6h) reviewed; upstream watch moved

ondata's `b8d77ed` (#647, GHSA-pc6h-vm24-c8cf, medium, 0.4.155) makes its fetch path (the hosted Worker) hold the
32 MiB cap while a body is read and cancel a body refused on its declared length. The core client already did both
(`readBoundedBytes`, and the cancel before the declared-length refusal), and unpacked gzip within its cap while
unpacking (D10), so the advisory does not apply here. ondata's six tests are ported (`fetch-body-cap.test.ts`) and
pass on the code before this change except for the one on the message. What changes is that message: a read stopped
at the cap now reads `Response too large (over <cap> bytes)`, as ondata's, instead of the bytes read by then, which
depend on how the body arrived in chunks. `ResponseTooLargeError` carries the cap that stopped it (`cap`), and the
core's own message names it the same way, so every profile that shows the core's message gets it too: SKOS, parliament, the example profile, and the CKAN profile's MQA and portal registry calls. A refusal on the
declared length keeps `Response too large (<length> bytes)`. Deviation D29.

The upstream watch (issue #64) is reviewed up to `c1e1d13`, the head of 2026-12-23:
- **Ported:** `b8d77ed` (#647, D29).
- **Done here already:** `f1d66a5` (#645, Traqula 1.7.0), our #63.
- **Dismissed:** the releases `03b9448` (v0.4.154) and `4ad7151` (v0.4.155), which carry only version bumps and
  release notes, and `0e1f9a9`, which records GHSA-pc6h in ondata's `SECURITY.md`. The other 21 commits are data and
  log commits, which the watch ignores.
- ondata/italianparliament-mcp has not moved from `517dc27`.

The ckan baseline moves in `scripts/upstream-watch.json`. ondata's changes after `c1e1d13` (v0.4.156 and v0.4.157,
#649 to #662) are the next round.

## 2026-12-26: ondata v0.4.156 and v0.4.157, part 1 of 5 (#649, #650, #652)

ondata's changes after `c1e1d13` (#649 to #662) are reviewed in five branches, one per area, merged in order:
small fixes and hints; notes in tool outputs (#654, #655, #657); the DataStore (#651, #656, #659); the daily copy of
the portal list (#653); and last the tool descriptions (#660, #661) with the parity baseline moved to ondata
`c4103d3` (v0.4.157) by recording again. The move is needed because #649 changes the request of every search and
#660/#661 the description of every tool: a deviation per recorded case would be thrown away at the move. The
upstream watch's ckan baseline moves with the last branch.

This part:
- **Ported:** `bae0228` (#649) and `ae59839` (#652), deviation D30 (`docs/test-parity.md`). `include_private` only
  on request; hints for a 429, a 403 on a dataset that is not public and a SQL alias without `AS`; ondata's sentence
  on its own rate-limit refusal. The limiter is the core's, whose message names no backend's habits, so the CKAN
  profile adds the sentence where it maps the core's errors (rule 3). `cache_hit` describes the whole call: the rule
  is in the core's `noteTelemetry` (one miss makes the call a miss), so it holds for every host, and the core's
client notes a miss also for a request that fails without an answer or is refused by the rate limit, as ondata
notes it before sending (found in review); and the vocabulary,
  ecosystem and example services' log lines follow it too. Before, the last lookup won, which is what ondata had
  fixed. The registry cache of `ckan_find_portals` notes its hit and its miss, as ondata's does; the miss matters
  when a call waits on another call's download and sends nothing itself.
- **Dismissed:** `1d5fe48` (#650), a type-check for ondata's own build: type annotations and declarations, no output
  change. Its one runtime line stops `br` from reaching `DecompressionStream`, which does not take that format; the
  core never hands `br` to `DecompressionStream` (it unpacks only an undeclared gzip body; a declared coding is the
  runtime's, and the CKAN requests ask for `identity`), so it does not apply.
- `73343b5` changes only ondata's `CLAUDE.md` (release notes); the watch ignores it.

The parity replay drops the recorded `include_private=false` on our side until the baseline moves.

## 2026-12-27: ondata v0.4.156 and v0.4.157, part 2 of 5 (#654, #655, #657)

- **Ported:** `d7c90d6` (#654), `6856a74` (#655) and `d3c4a26` (#657), deviation D31 (`docs/test-parity.md`).
  The tools say in their output what is missing: `_note` in JSON when nothing is found (not for an empty page of a
  result that has data), and that resource URLs were not checked. They show the license of the dataset and of each
  resource (DCAT puts it on the distribution), with `license_declared` and a warning when neither level declares
  one, and "No rows returned by this call: N match" for an empty page of a table that has rows. Portals with one
  text per language (opendata.swiss) get one string per title, name and description, English when there is one,
  with a note naming the languages left out; `ckan_find_relevant_datasets` scores every language. The texts are the
  CKAN profile's (rule 3); nothing in the core changes.
- The parity cases whose recorded output lacks these additions (12, `package_show`, `list_resources` and one
  `datastore_search`) are checked by taking exactly the additions out of our output and comparing the rest to
  ondata's byte for byte, until the baseline moves.
- Found while testing: the timeout test of `ckan_status_show` could hang when the 50 ms ran out before the fake
  `fetch` was called (a cold start), since an aborted signal fires no more events. The fake now refuses an
  already aborted signal, as `fetch` does.
- From the review: the deviation entry now states what changes for existing readers (a per-language text was an
  object in the JSON and is now a string; three Markdown lines and the table's column order) and the way back to
  every language, as ondata documents it. ondata documents the new fields in its `docs/JSON-OUTPUT.md`; this
  repository keeps no copy of that file, so the deviation entry is where they are described. The language tags in
  the note are the portal's keys, limited by ondata's pattern to letters, digits, `-` and `_`; kept as ondata has it.

## 2026-12-27: ondata v0.4.156 and v0.4.157, part 3 of 5 (#651, #656, #659)

- **Ported:** `86f2c80` (#651), `be308a2` (#656) and `d2c6497` (#659), deviation D32 (`docs/test-parity.md`).
  `ckan_datastore_search` gives the whole-table CSV link when there are rows past the page, never with the call's
  filters (some portals ignore them on the dump); repeats a filtered search by POST when the portal's answer does not
  list the filters, and fails rather than return unfiltered rows; and on a CKAN 404 looks the resource up, to say
  that it has no table and give its file. All in the CKAN profile (rule 3).
- ondata's separate cache key for POST (`src/utils/http.ts`) goes into the profile's `makeCkanRequest`, where the
  key is built. The core's own HTTP cache already keys by method and body; the profile's cache sits above it and
  needed the same split, or the GET answer that lost the filters and the POST answer would share one entry.
- The parity cases with rows past the page (six `datastore_search` cases) take exactly the link out of our output
  before the comparison, until the baseline moves. The lookup on a 404 is not reached by the recorded
  `datastore-search-missing` case: Milan's 404 is an HTML page, with no CKAN reason.

- From the review: the source portal named in the missing-table error is written with `safeUrlText`, as other URLs
  from portal data are (rule 6); ondata puts the host in a code span of its own, which a backtick in the host closes
  (`new URL` keeps it). The text is the same for every other host. Not raised upstream from here: it is Björn's call.

## 2026-12-27: ondata v0.4.156 and v0.4.157, part 4 of 5 (#653)

- **Ported:** `6a195ea` (#653), deviation D33 (`docs/test-parity.md`). `ckan_find_portals` reads ondata's daily copy
  of the datashades.info list (about 240 KB, 30 KB compressed) instead of the 22 MB registry, falls back to the
  registry when the copy is missing, invalid or more than 7 days old, and then to the newest older list it has. The
  answer gives the list's date. Björn chose ondata's copy on raw.githubusercontent.com (2026-12-26) over building one
  of our own: ondata's script and GitHub Action are not ported.
- The shared download (one at a time per process, with a deadline, D19) now holds the copy and the registry; its
  deadline goes from 20 s to 25 s, above the two timeouts (5 s and 15 s), so a live download still settles first. The
  fallback reads the engine's own cache after the shared download, as before; the old copy travels with the
  registry's error so that a caller with nothing cached can serve it, as ondata does.

- From the review: two tests of ours pin what ondata's tests cannot see here, the copy's exemption from the domain
  allowlist (a refused copy would fall back to the registry unnoticed) and the order of the fallbacks (last good list
  before the old copy), which this port splits over two functions. The D19 entry now names the 25 s wait.

## 2026-12-28: ondata v0.4.156 and v0.4.157, part 5 of 5 (#660, #661, #663, #665): the parity baseline moves

- **Ported:** `769af5d` (#660) and `21ed554` (#661), the tool descriptions without their Args lists (the argument
  schemas carry the same text) and the shorter `ckan_package_search` description; `3c9b135` (#663), `openWorldHint:
  true` on every tool that takes `server_url`, with ondata's test (`tool-annotations.test.ts`). The descriptions are
  ondata's to the character: `tools/list` is compared with ondata's with no deviation.
- **Ported:** `2adfb40` (#665), the smoke case for a place name in the query, in `packages/host-ckan/tests/smoke/cases.json`
  (the file is ondata's again to the byte) and, through ondata's own file, a parity case.
- **The parity baseline moves** from `09e8cdc` to `2adfb40` (`ONDATA_COMMIT`), every case recorded again against the
  live portals at it: 122 cases, 177 requests to 10 hosts. The deviations D14 to D22 and D25 to D33, all ondata's
  changes ported ahead, left the list; their per-case checks, the `include_private` rewrite (D30) and the
  `LIST_DEVIATIONS` entries are gone, and the replay is equal for every case but D8's three. The test-count baseline
  (732 tests at `09e8cdc`) stays where it is: ondata's tests since then are listed as ported ahead.
- **Dismissed:** `7ee6311` (#658) and `61ad434` (#662), ondata's releases; `0bb7a66`, `7ed057d`, `03f5744` and
  `c4103d3`, its log and release notes.
- The upstream watch's ckan baseline moves to `596ace9` (after `2adfb40` only `chore(data):` commits, which it ignores).
- The reference clone at the default `ONDATA_REPO` path is Björn's and stays at `09e8cdc` until he moves it; until
  then the parity tests there fail on the commit check, as they are meant to, and run with `ONDATA_REPO` pointing at
  a clone at `2adfb40`.
