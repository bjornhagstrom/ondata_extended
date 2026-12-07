# Test parity with ondata/ckan-mcp-server

Baseline: ondata/ckan-mcp-server at commit `09e8cdc`. `npx vitest run` there (2026-11-09): **732 tests, 726 passed,
6 skipped**, in 39 files. That is the number to compare with. (A grep for `it(`/`test(` blocks gives 697, because
`it.each` expands to several tests; the architecture proposal says 702. The per-file counts below are grep counts,
so like is compared with like.)

## The rule (owner's decision, 2026-11-09)

Tests must be at least as comprehensive as ondata's and cover new code and features. New code may need new or
changed tests. Three principles:

1. **How a test reaches the code may change**: imports, where the network is faked, helpers, environment variable
   prefixes.
2. **What a test expects is not weakened.** Expectations (`expect`), fixtures and `tests/smoke/cases.json` for
   existing behaviour stay. A changed expectation is allowed only for a deliberate behaviour change, and is logged
   below with the reason. A review checks this list against the diff.
3. **Black-box parity for the CKAN profile**: every CKAN tool called through MCP with fixture responses, output
   compared with ondata's server at `09e8cdc`. (Arrives with the CKAN profile.)

Coverage and test count may not fall below the ondata baseline for the code each test file covers.

## Principle 3: the black-box parity check (built 2026-11-09)

`packages/profile-ckan/tests/parity/`. ondata/ckan-mcp-server at `09e8cdc` is loaded in-process from a local clone
(`ONDATA_REPO`, default `../ondata-ckan-mcp-server/repo`; the tests skip when it is absent and **fail** when it is on
another commit) and made to take its fetch path (the one its hosted Worker runs) by hiding `process.versions.node`
during each call. Both servers then read upstream HTTP from the same recordings.

- **Cases** (`cases.ts`): every tool in Markdown and JSON (20 tools; the two without `response_format` once), every
  resource template, every prompt, and ondata's smoke cases including the second call of a comparing case: 80.
  IDs point at old, stable records where possible.
- **Recording** (`record.test.ts`, only with `CKAN_PARITY_RECORD=1`): ondata against the live portals, one case at a
  time with a pause, fresh modules per case; saves every exchange (request key and identity/encoding headers,
  response) and ondata's observation, gzipped. Recorded 2026-11-09: 133 requests to 9 hosts.
- **Replay** (`parity.test.ts`): (1) ondata replayed must reproduce its recorded observation exactly (harness
  determinism: 80/80, also in shuffled orders); (2) our profile replayed must give the same observation for every
  case it registers; the rest are `todo`. An observation is the text, the error flag and `structuredContent` (tools),
  MIME types (resources) or roles (prompts). Both sides must send exactly the recorded requests: same keys, same
  number of times, same User-Agent, Accept, Accept-Encoding and Content-Type; a recorded request not made is also a
  difference. `Date` is frozen at the recording time.
- **Why fresh modules per case:** ondata keeps per-portal state at module level (the Solr parser probe,
  `src/tools/package.ts:21`, not exported; the scheming negative cache); without a reset a case's requests depend on
  the cases before it (found: three cases failed in a shuffled order).
- **Not in git:** the `find-portals` recordings hold datashades.info's whole portal registry (23 MB raw, third-party
  data whose licence is not stated, with contact details of portal operators). They stay local
  (`.gitignore`); re-record with `CKAN_PARITY_RECORD=1 CKAN_PARITY_ONLY=find-portals`. The other recordings
  (about 1.3 MB) are public open-data API answers; they include institutional contact addresses of dataset
  maintainers, as the portals publish them.
- **ondata's Node path** (added in round 2): a third pass replays ondata on its Node path (axios, what the npm
  package runs) through an axios adapter answering from the same recordings, matched by meaning (method, path,
  decoded query pairs in order, body), because axios encodes a query differently (`*:*` against `*%3A*`); the portal
  reads both the same. Every recorded request must be consumed. Result: ondata's two paths give the same
  observation in all recorded cases, so the fetch path we port is what npm users see too. Their request headers
  differ (D9).
- **Deliberate differences** are listed per case in `parity.test.ts` (`DEVIATIONS`) with exactly how the
  observation may differ; the rest of it is still compared (D8).
- **Known limits.** Hiding `process.versions.node` also turns off ondata's stderr audit log during the call (no
  effect on tool output). The recorder buffers bodies and passes on only `content-type` and `location`, so
  ondata's declared-size cap and its compressed-body decoding do not run in the recordings; the ported unit tests
  cover them (`packages/profile-ckan/tests/http.test.ts`).
- **Round 2 cases** (2026-11-09): a missing organization (404 hint), `limit: 0` (count by facet), `all_fields`,
  `tag_query` (the second, wider facet request), and seven without network: an unknown argument, an invalid URL, a
  limit out of range, a private host (both formats), the metadata address and a `file:` URL. 95 cases in all.

## Ported so far (core)

| ondata file (09e8cdc) | Section | Tests | Here | How the reach changed |
|---|---|---|---|---|
| `tests/unit/http.test.ts` | 14-362, 1025-1053 (guards) | 48 | `packages/core/tests/guards.test.ts` | `CKAN_` → `APP_`; guards called through `tests/helpers.ts`, which builds the policy from `process.env` |
| `tests/unit/private-hosts.test.ts` | all | 16 | `packages/core/tests/private-hosts.test.ts` | as above |
| `tests/unit/cache.test.ts` | all but `getTtlForAction` | 21 of 25 | `packages/core/tests/cache.test.ts` | `buildCacheKey(a,b,c)` → `buildCacheKey([a,b,c])` via helper; config read via helper |
| `tests/unit/rate-limiter.test.ts` | all | 13 | `packages/core/tests/rate-limiter.test.ts` | config read via helper |
| `tests/unit/truncate-json.test.ts` | all | 20 | `packages/core/tests/truncate-json.test.ts` | ondata's shrinkable-key list passed via helper |
| `tests/unit/formatting.test.ts` | all | 19 | `packages/core/tests/formatting.test.ts` | import path |
| `tests/unit/error-telemetry.test.ts` | all | 1 | `packages/core/tests/error-telemetry.test.ts` | import path |
| `tests/unit/scheming.test.ts` | 19-197 (renderer, Markdown) | 21 | `packages/core/tests/fields.test.ts` | ondata's `renderSchemaFields`/`formatFieldsMarkdown` rebuilt on the generic renderer in the helper |
| `tests/unit/sanitize-inline.test.ts` | 6-26, first test of 137-141 | 5 | `packages/core/tests/sanitize-inline.test.ts` | import path |

164 ondata tests ported, all green, no expectation changed.

### Not ported, and why

| ondata tests | Count | Goes to |
|---|---|---|
| `tests/integration/datastore-table-ui.test.ts` | 6 | Not ported: it tests the DataStore table UI resource, which ondata at 09e8cdc does not register (`src/resources/index.ts:19,31`: "disabled - awaiting use-case design"). It comes with that resource if ondata turns it on |

## Ported so far (CKAN profile)

| ondata file (09e8cdc) | Section | Tests | Here | How the reach changed |
|---|---|---|---|---|
| `tests/unit/http.test.ts` | 364-946 (`makeCkanRequest`, redirects, private hosts, Anubis) | 38 | `packages/profile-ckan/tests/http.test.ts` | axios mocks → a fake `fetch` (or a loopback server where a real connection is the point); ondata's axios `beforeRedirect` hook tested as a redirect chain; timeouts by the fetch abort with fake timers; ENOTFOUND by a DNS stub that throws; module cache and rate limiter → one engine per test. Two expectations follow D9 (below) |
| same | 947-1024 (cache), 1054-1111 (audit log), 1112-1473 (`formatCkanError`) | 6, 3, 29 | same file | as above |
| `tests/unit/cache.test.ts` | 64-84 (`getTtlForAction`) | 4 | same file | import path |
| `tests/unit/ckan-error-message.test.ts` | all | 4 | `packages/profile-ckan/tests/ckan-error-message.test.ts` | import path |
| `tests/unit/status-formatting.test.ts`, `tag.test.ts`, `organization-formatting.test.ts`, `portal-config.test.ts`, `url-generator.test.ts`, `search.test.ts` | all | 5, 2, 8, 4, 16, 61 | `packages/profile-ckan/tests/` (same names) | import paths |
| `tests/integration/status.test.ts`, `organization.test.ts` | all | 2, 6 | `status-integration.test.ts`, `organization-integration.test.ts` | axios mock → fake `fetch` |
| `tests/integration/status-hint.test.ts` | all | 2 (4 with `it.each`) | `status-hint.test.ts` | tool called through the profile on the core; axios ECONNABORTED → a fetch that never answers until a 50 ms `CKAN_TIMEOUT_MS` aborts it |

190 ondata tests ported in round 2 (grep count), all green. Changed expectations: two, both D9.

### Round 3 (groups, datasets, DataStore)

| ondata file (09e8cdc) | Tests | Here | How the reach changed |
|---|---|---|---|
| `tests/unit/group-formatting`, `package-show-formatting`, `datastore-formatting` | 7, 9, 19 | same names | import paths; one result typed `any` |
| `tests/unit/package-scoring.test.ts` | 82 | same name | import paths; the two functions taking a `CkanPackage` called through untyped aliases (the test data are partial objects) |
| `tests/unit/sanitize-inline.test.ts` | 9 of the 10 CKAN tests | `sanitize-inline-ckan.test.ts` | import paths (the analyze test waits for that tool) |
| `tests/unit/scheming.test.ts` 198-300 | 9 | `scheming.test.ts` | `makeCkanRequest` mocked as in ondata, now called with `ctx` first; the core's `jsonToolResult` given ondata's shrinkable keys |
| `tests/integration/group`, `package`, `datastore`, `datastore-sql-errors` | 5, 45, 19, 13 | `*-integration.test.ts`, `datastore-sql-errors.test.ts` | tools called through the profile on the core (`ckanClient`); axios mocks → fake `fetch` (a rejection with a response → that status and body; ECONNABORTED → a fetch aborted by a 50 ms `CKAN_TIMEOUT_MS`); request parameters read from the URL the portal receives, so expected numbers and booleans are compared as the strings sent; the SQL GET/POST fallback asserted on the `sql` query parameter and the JSON body; ondata's separate "Workers" block runs on the one path |
| `tests/integration/package-show-scheming`, `relevant-zero-hint`, `search-telemetry` | 7, 3, 6 | same names | as above; ondata's `takeSearchResults(server)` read through the core's `takeTelemetry` (which also clears the `cache_hit` noted with it) |

233 ondata tests ported in round 3 (grep count), all green, no expectation changed, nothing skipped. New parity
cases: an OR query (the Solr parser probe, 6 requests), paging, DataStore filters/fields/sort, columns only, an SQL
error, a missing resource, a missing group, resources of a second portal, each in both formats: 111 cases in all, each on three passes. A new check compares
`tools/list` (name, title, description, input schema, annotations) for every tool the profile registers with ondata's.

### Round 4 (quality, analysis, SPARQL, portal discovery)

| ondata file (09e8cdc) | Tests | Here | How the reach changed |
|---|---|---|---|
| `tests/integration/quality.test.ts` | 29 | `quality-integration.test.ts` | `package_show` (axios there) and the MQA calls (fetch) both reach the fake `fetch` through the core: CKAN API calls answered from a queue the former axios mocks fill, the rest by the MQA mock the tests configure and assert as before; mock answers are real `Response` objects; `getMqaQuality` takes the context first |
| `tests/integration/analyze.test.ts` | 15 | `analyze-integration.test.ts` | axios mocks → fake `fetch`; the formatter called through an untyped alias (partial datasets) |
| `tests/integration/sparql.test.ts` | 27 (+15 from `3369eac`, D14) | `sparql-integration.test.ts` | real `Response` objects; ondata's AbortError case runs on the core's own deadline here, and its stalled-body case on a 400 whose body stalls; three more cases pin the 4 KB boundary, a body above 64 KiB and a stall after 4 KB, and the cap and string-literal cases are sharpened (ondata's pass without the change); request headers read with `fetchedHeaders` (the core passes a `Headers` object); method and body still asserted with `toHaveBeenCalledWith` |
| `tests/integration/portal-discovery.test.ts` | 4 (more since 09e8cdc: see "Ported ahead of the baseline") | `portal-discovery.test.ts` | ondata's module cache is the engine's: calls that must share it use one client; DNS stubbed |
| `tests/unit/sanitize-inline.test.ts` 45-71 | 1 | `sanitize-inline-ckan.test.ts` | import path |

76 ondata tests ported in round 4, all green, no expectation changed, nothing skipped. New tests:
`packages/profile-ckan/tests/fetch.test.ts` (10: identity, Accept, no rate token, no honest retry, three redirects,
https-only, allowlist exemption for constant upstreams only, fetch-style errors, and `sparql_query`'s own failure
texts: its DNS check and its `AbortController` timer) and 2 core client tests (`userAgent: { fixed }`,
`fixedUpstream`). New parity cases: SPARQL over POST (Wikidata) and a rejected query, analysis on a
second portal, three offline (not SELECT, http endpoint, MQA on another portal): 121 cases.

### Round 5 (resources and prompts)

| ondata file (09e8cdc) | Tests | Here | How the reach changed |
|---|---|---|---|
| `tests/unit/prompts.test.ts`, `uri.test.ts` | 5, 11 | same names | import paths |
| `tests/integration/resources.test.ts` | 11 | `resources-integration.test.ts` | axios mock → fake `fetch`; the URL and parameters read from the request the portal receives |
| `tests/unit/resources-dataset-filters.test.ts` | 3 | same name | the resources are specs found by name, not register functions; `makeCkanRequest` mocked as in ondata, now with the context first; the mock keeps the module's other exports |

30 ondata tests ported in round 5, all green, no expectation changed, nothing skipped. Every ondata test file at
09e8cdc is now ported or listed above with its reason. The parity check now also compares `prompts/list` and
`resources/templates/list` with ondata's, and all three lists must have the same entries (the port is complete): all
121 cases pass on all three passes, none is `todo`.

### Ported ahead of the baseline (ondata after `09e8cdc`)

ondata's tests for the changes ported ahead of the baseline move (D14 above in round 4; D15 to D17 here, 2026-11-19),
added to the files that hold the same ondata file's earlier tests:

| ondata commit and test file | Tests | Here | How the reach changed |
|---|---|---|---|
| `9e52cfa` (#598) `tests/unit/portal-config.test.ts` | 3 | `portal-config.test.ts` | import path |
| `9e52cfa` (#598) `tests/integration/portal-discovery.test.ts` | 1 | `portal-discovery.test.ts` | as the file's earlier tests |
| `81fad15` (#600) `tests/unit/portal-config.test.ts` | 1 (3 with `it.each`) | `portal-config.test.ts` | import path |
| `81fad15` (#600) `tests/integration/portal-discovery.test.ts` | 3 | `portal-discovery.test.ts` | as the file's earlier tests |
| `81fad15` (#600) `tests/integration/status-hint.test.ts` | 1 | `status-hint.test.ts` | ondata's 404 rejection (axios) → a 404 response |
| `81fad15` (#600) `tests/unit/http.test.ts` (`formatCkanError`) | 2 | `http.test.ts` | import path |
| `bbb4a26` (#603) `tests/integration/datastore-q-column.test.ts` | 3 | `datastore-q-column.test.ts` | the tool called through the whole profile on the core; axios mock → fake `fetch`; the `q` sent read from the URL the portal receives; the 409 rejection → a 409 response with the same body |

14 ondata tests (grep count) ported, all green, no expectation changed. Each fails with its change reverted (checked
2026-11-19), except two that pin behaviour that was already there: `keeps a string q as is` and `a plain error
mentioning data.europa.eu (MQA path) keeps its own message`. The rows above for these files count only the tests at
`09e8cdc`. ondata has no test for the `getPortalActionBase` links in `ckan_package_show`, for the null country and
title filters, for a null locale in the output or for an empty `q` object; five new tests cover them (below), each
failing with its line reverted. The parity check's `tools/list` comparison expects ondata's `09e8cdc` entries with exactly the D16 and D17
changes applied (`LIST_DEVIATIONS` in `parity.test.ts`); no recorded case's observation changes (no case reaches
data.gov.au, Data.NSW, data.europa.eu as a CKAN server, `response_format` on `ckan_find_portals` or an object `q`).

### The CKAN deployment

| ondata (09e8cdc) | Here | How |
|---|---|---|
| `src/worker.ts` behaviour | `packages/host-ckan/tests/worker-parity.test.ts` (11) | ondata's Worker loaded from the clone and ours given the same requests (the version field checked as D13) (`/`, `/health`, `/mcp` GET/OPTIONS/initialize/broken JSON, a 404, four tool calls refused before the network): status, headers and body equal; for tool calls also the log line and the Analytics data point, duration aside |
| `tests/smoke/cases.json`, `scripts/smoke.mjs` | `packages/host-ckan/tests/smoke/cases.json`, `scripts/smoke-ckan.mjs` | cases copied unchanged; the script runs our binary. 18/18 live on 2026-11-09 ; against the deployed Worker (`SMOKE_URL=.../mcp`) 18/18 on 2026-11-10 |
| ondata's public Worker (0.4.139) | `scripts/compare-live-ckan.mjs` | the same 21 requests (three lists, 16 tool calls over 12 tools, a resource, a prompt) to ondata's Worker and our deployed one at the same moment: 20 identical after masking the service notice; the one difference is D5 (an unresolvable host: ours `Server not found`, ondata's Worker Cloudflare's HTTP 530). 2026-11-10 |

`packages/host-ckan/tests/host.test.ts` (5, new) covers routes, health counts and ondata's log fields without the
clone; `binary.test.ts` (3, new) builds the binary as the package script does and runs it: ondata's status lines
over stdio and HTTP, 20 tools, `CKAN_ALLOWED_DOMAINS` applied, and the refusal to start HTTP without an allowlist.
`packages/core/tests/engine.test.ts` +1: Worker headers from the deployment's env. Service notices: `host.test.ts`
+3 (headers from `CKAN_SERVICE_*`, ondata's by default, the test deployment's `wrangler.toml`) and
`packages/profile-ckan/tests/demo-footer.test.ts` (3: the Workers footer, ondata's text by default).

## Ported from ondata's italianparliament-mcp (commit `fd46810`)

| Original | Tests | Here | Change |
|---|---|---|---|
| `src/tools/sparql.test.ts`, `validateSelectQuery` block | 5 | `packages/core/tests/sparql.test.ts` | Inputs and verdicts unchanged; the two expected message substrings translated with the messages ("Solo query SELECT supportate" → "Only SELECT queries are supported", "keyword di scrittura DROP" → "update keyword DROP"): deliberate, the core's text is English |
| `src/core/sparql-literal.test.ts` | 5 | same file | unchanged |
| `src/core/flatten`, `format`, `html-url`, `normalize`, `person-name`, `province-region`, `zod-error`, `truncation` tests | 3, 7, 13, 8, 13, 6, 3, 21 | `packages/profile-parliament/tests/core/` same names | import paths; in `truncation`, the tools not yet ported (`rank`, `votes`) reached through their `limit` fields copied verbatim; since round 3 `camera-amendments` is the real tool |
| `src/tools/deputies.birthplace.test.ts`, `deputies.birthplace-filter.test.ts` | 4, 4 | `packages/profile-parliament/tests/tools/` | import paths |
| `src/tools/sparql.test.ts` | 10 | `packages/profile-parliament/tests/tools/sparql.test.ts` | ctx; the three live tests read recordings (Camera recorded, Senato synthetic) |
| `src/tools/tools.test.ts` lines 41-88, 746-769 | 6 | `packages/profile-parliament/tests/tools/tools.test.ts` | ctx; live endpoints → the parity recording with the same arguments |

| `src/core/decode-html`, `chamber-uri`, `law-ref`, `senato-query-size`, `chunk` tests (round 2) | 7, 3, 7, 5, 5 | `packages/profile-parliament/tests/core/` same names | import paths |
| `src/core/sparql-literal.test.ts` (round 2, again) | 5 | `packages/profile-parliament/tests/core/sparql-literal.test.ts` | a duplicate of the core copy above, kept for a one-to-one file map; counted once |
| `src/tools/bill-progress.law.test.ts`, `bill-signatories.test.ts` (round 2) | 3, 6 | `packages/profile-parliament/tests/tools/` | import paths; `withSenatoLaw` gets its lookup explicitly (P6) |
| `src/tools/tools.test.ts`, bill-progress (lines 1013-1089, 1107-1248, round 2) | 14 | `packages/profile-parliament/tests/tools/tools.test.ts` | ctx; each call reads the parity recording with the same arguments. Where both sides of an assertion come from synthetic Senato answers (countOnly equals the list; the law assertions), the test checks the code path, not the source |
| `src/tools/tools.test.ts`, camera-amendments (lines 1769-1824, round 3) | 4 | `packages/profile-parliament/tests/tools/tools.test.ts` | ctx; the live pages → the parity recording with the same arguments (scheda, index and lists recorded live from www.camera.it and documenti.camera.it) |

Parliament round 1 (2026-11-10): 98 original tests ported with unchanged expectations; details, file map and what
was not ported in `docs/parliament-port.md`. The two `validateSelectQuery` substrings translated above stay English
in the core; the profile rethrows the core's refusal in the original's Italian, so its own ported `sparql.test.ts`
asserts the original texts unchanged.

## New tests (code that ondata did not have)

| File | Tests | Covers |
|---|---|---|
| `packages/core/tests/client.test.ts` | 49 | the HTTP client against a live local server: streaming size cap, declared-size cap, gzip bomb, timeout while the body stalls, cache hit/miss, rate tokens, Anubis retry, error bodies, edge 52x, redirect hop guards (metadata, private exemption, DNS, max hops, https-only), per-request private exemption, the caller's cache accept check (refused, accepted, throwing, not strictly true) |
| `packages/core/tests/engine.test.ts` | 24 | profile validation and registration through a real MCP client, error hints, telemetry per server instance, config prefixes, instance registry, Workers host |
| `packages/profile-skos/tests/tematres-client.test.ts` | 15 | TemaTres envelope against recorded answers (fixtures from begrepp.hagstrom.nu, 2026-11-09) |
| `packages/profile-skos/tests/profile.test.ts` | 118 | the nine vocab_ tools end to end through MCP with recorded and synthetic TemaTres answers: order, labels, notes, mappings, private notes, hostile text, URI ownership and patterns, error hints, the source of every answer (every tool, once an hour, shared reads, stand-in, retry, a read that never settles, latest read only, memory per service, eviction, error first, truncation, hostile text; a burst during a hang waits once, the final slash, the stand-in cap, an empty scheme answer, clean JSON fields, the production timings, an answer whose request's timer was dropped, a late read writing, the last good URI); the HTTP cache keeps only usable answers (an unparseable or blank scheme answer not cached, one naming only its author or publisher cached; term tasks and empty search results cached; a SKOS export answer that is not RDF/XML, by each half of the check, not cached and asked again after five minutes); one concept in JSON at the character limit (thousands of narrower concepts, a very long note taking the room left, both, lists given up in order, a small limit, a huge optional field and ext left out, many notes, equal notes of emoji, notes before lists at every limit, an exact-fit limit, a split character at 200, bounded work (calls, characters, time), the list order at every limit, the optional fields and ext placed, a note too large for the room, more room never fewer notes, the core's notice below the frame, Markdown unchanged); TemaTres's `cant_terms` as a term count, never as concepts; the random concept (asked past the HTTP cache on every call, answered and fitted as vocab_get_concept, a TemaTres without the task, a non-TemaTres XML answer, an empty vocabulary; annotations not idempotent); an instance's own note types as the deployment declares them (Svada's CH as changeNote, also from its recorded answer for concept 55, a private note still hidden, an inherited key not a declaration nor a built-in code); a second adapter's own sentences, concept lines, error hints and suggestion cap used in place of TemaTres's (`texts`, `maxSuggestions`), TemaTres's own descriptions and grouping-term line asserted; narrower terms that some TemaTres builds list as BT in fetchDirectTerms not taken for broader ones (recorded answers, and a mid-level term with both), a failing fetchDown failing vocab_broader only when a BT row needs it |
| `packages/host-vocab/tests/host.test.ts` | 9 | language files, generated landing page (en/sv) and /health, Worker routes; the status line from `VOCAB_SERVICE_STATUS` (test unless `service`), also through the Worker's `/`; Svada's note types (CH as changeNote) |
| `packages/host-services/tests/host.test.ts` | 30 | the several-service Worker: the write demo behind its own login (401 without a token; clients only for claude.ai and this computer; its instructions naming the vocabulary and `proposeConcept`; off without any one of its own secrets while the write test stays on; its own login page, English by default; a client or password of the write test refused; its own attempt limiter; the change tools for the demo vocabulary only, read live, key under `DEMO`); the write test's password attempts limited by the deployment's binding, with the page in the person's language; routes and secret path, services kept apart (allowed hosts, sources), Svada and the UNESCO test copy from their snapshots, the TemaTres demo's vocabularies and host throttle; Svada's note types (CH as changeNote); the write test: no MCP request without a token (401 pointing to the login), off without any of its three login secrets, clients registered only for claude.ai and this computer, its login page in en, sv by `?lang` and by Accept-Language, with the write demo the only services with the change tools |
| `packages/profile-skos/tests/snapshot.test.ts` | 32 | answers from a vocabulary snapshot (a sample of the UNESCO test copy's NDJSON dump): complete answers only, live fallback for the rest, label language, ranking, suggestion cap, hostile text, revalidation with 304, failures, a load that never settles, guards per service; the concept count of a loaded snapshot in scheme information (none while not loaded, none from a cut file, never a load for it); a random concept picked locally with equal chance, live by its id when the snapshot cannot answer it whole, live when there is no snapshot |
| `packages/profile-skos/tests/skosmos.test.ts` | 30 | the Skosmos adapter through MCP with answers recorded from Finto's REST API (YSO, 2026-12-07): the vocabulary from its REST root and statistics in the instance's language; one concept by local id or URI (labels, relations with labels, mappings, path from broaderTransitive, dates, concept groups), labels in the instance's language or the vocabulary's default, a relation label tagged with its own language; an unknown concept from Skosmos's 404; search in every language with the parameters sent (one row per concept asked for), Finto's answers with one row per concept (not cut below the limit, concept groups left out, suggestions cut at 50), once per concept also where the service sends a row per label, matched labels (never a hidden one), collections left out, a list cut at the limit called capped; suggestions capped on rows; a phrase that found nothing asked once more by its longest word wherever it stands (words split at anything but a letter or digit), every matching label listed, and kept where any label field holds the phrase (search) or starts with it (suggest), the user's wildcards ignored; suggestions from it cut at 50 and called capped; nothing found and not called capped when it kept nothing from a full answer; one request only when one word found nothing or a phrase found something; broader, narrower, related and top concepts; no random concept; without a concept URI base, concepts named by their whole URI (a short id refused before any request; another vocabulary's URI not found, by Skosmos's 404; an untyped node or a concept group not a concept; any URI only for a named vocabulary, by prefix otherwise (refused, not asked); a short id refused before the root is read, also when it does not answer; with a base, a URI outside it still refused before any request); ids for a URI with a slash or a hash and for a concept outside the base; a path stopping at a cycle; the vocabulary's data not cached unless it names one; a 404 outside the concept endpoints, an unreachable service, another status, a JSON list and missing statistics; notes in every SKOS note property (synthetic); an unlisted REST root recognized by its address and read fully, every concept named by its whole URI, a short id refused in the four concept tools before any request about it, never asked as TemaTres |
| `packages/profile-skos/tests/kb.test.ts` | 26 | the KB adapter through MCP with answers recorded from id.kb.se (Svenska ämnesord, 2026-12-07): the vocabulary from its description and a count of its concepts; one concept by term or URI (labels, notes, linked concepts with labels from the same answer, mappings with their scheme, dates, collections); the path read upward one concept at a time, stopping at a cycle; a term with spaces and parentheses encoded as KB does, an unknown one not found, a percent-encoded URI to its term; search by word prefix keeping only label matches, a matched non-preferred label, a list the service had more of called capped; suggestions by label start; the user's wildcards not passed on; broader, narrower and related from one description; no top concepts, with the reason in the description; a random concept by offset past the cache; our line for a compound heading; a non-JSON answer or a 404 for the vocabulary or a search a wrong address, an unreachable service, another status, the vocabulary's description not cached unless it is JSON-LD; no URI outside the vocabulary ever read, however encoded (a URL inside a term, a whole URI as id, `..`), a linked concept outside the base kept as its URI and not read for the path; labels matched against the words as sent (a wildcard, a double space); the random pick past the cache with a fixed offset; a count that is not a page of results not cached; an empty vocabulary; the URI base override; the path's limit of ten and an unreadable broader concept; labels and notes by language; no line for a type named like an object property; the search description's sentence; an unlisted vocabulary on id.kb.se read by its address; which adapter an unlisted address goes to by its shape (KB, Skosmos, TemaTres for the rest and for near misses, a query or fragment); the sentences of an adapter reached by address in its empty answers (`note`), never in a deployment's descriptions; a recognized address still stopped by the allowlist, with no request |
| `packages/profile-skos/tests/sparql.test.ts` | 20 | the SPARQL adapter through MCP with answers recorded from the EU Publications Office's endpoint (EuroVoc, 2026-12-07): the scheme from its own labels and a count, only the endpoint asked and never the scheme URI, no `format` parameter, SPARQL JSON accepted, an honest user agent; search in every language anywhere in a label, one hit per concept, exact matches first, the user's wildcards dropped, the scheme required, a list cut at 500 rows or 100 concepts called capped; suggestions by label start, never on a hidden label, in the instance's language; one concept (labels, notes, relations both ways with labels, mappings, dates, its path from a property path), by id or URI, a longer path, an unknown one not found, a path that cannot be read leaving the concept alone; broader, narrower (read from the others' broader too), related, top concepts; a relation of an unknown concept not found, none as empty; a random concept by offset past the cache, the count cached; an id that is no IRI or a text with quotes never out of its place in a query; only a well-formed language tag in a filter; without a base, whole URIs as ids and a short id refused before any request; no endpoint, the allowlist; a 404, a non-JSON page or JSON that is not results a wrong endpoint and not cached; an unreachable endpoint and another status; its sentence in the search description |
| `packages/profile-skos/tests/live-adapters.test.ts` | 1 (skipped unless `SKOS_LIVE=1`) | known answers from the live services through the Skosmos and KB adapters (`tests/smoke/adapters.json`, `npm run smoke:skos-adapters`): 55 cases (5 through a second server with an empty list, a vocabulary read by its address alone) over every reading tool for three Skosmos installations (Finto's YSO, UNESCO's UNESCO Thesaurus, FAO's AGROVOC) id.kb.se's Svenska ämnesord and EuroVoc over SPARQL (in Swedish), the JSON answer checked against the known answer and the Markdown answer required not to be an error, paced (1.5 s between cases, 0.5 s between requests to one service); terms with a space, parentheses and a slash, ids and URIs, the path, search on a non-preferred label, a phrase on an installation that finds only single words with a wildcard, a search in a vocabulary of 42 languages, no top concepts and the random concept for KB, no random concept for Skosmos, unknown concepts; a case without a check fails |
| `packages/core/tests/login.test.ts` | 26 | the login in front of a service: password attempts limited per service and client address (a shared count without the address header), right and wrong ones counted before the check, the form shown again, a login naming a limiter the deployment lacks is off with one warning, showing the page and a broken request not counted, 429 with Retry-After and no code even for the right password, a failing limiter letting nobody past; 401 with where to log in, discovery documents (RFC 9728, RFC 8414), the whole flow (register, password, code, tokens, refresh), logged in for good while used, 90 days unused ends it, wrong password, page escaped and unframeable, the host the code goes to named on the page, never a redirect for a broken request or an unregistered address, the deployment's redirect hosts, loopback on any port, code and refresh bound to their client, token kinds and services kept apart, a new password or signing secret ends every login, a private service at its secret path, registration rules and size limits, off (and unlisted) when not set up |
| `packages/profile-skos/tests/change-tools.test.ts` | 41 | the change tools against a fake write endpoint in the write API's format: the note type codes listed per writable vocabulary in the dry run's description (the defaults with TemaTres's names where two share a property, the instance's own, private ones left out, the service's change note apart, through a snapshot too), `noteType` pointing to that list, `reason` and `source` saying to ask the user, an unknown note type named as a cause of `invalidOperation`; the request (`vocabulary`, flat batch, every kind of operation in the plan's fields, compared as sent; exactly one of each pair: concept, target, place, note form; label characters), the dry run read fail-closed (`ok`, `applicable` exactly when no conflict, an id only then), new concepts by `conceptRef`, the service's warnings with our text, `paragraphContaining`; apply's codes (before the transaction nothing written and not marked, a 503 with the three codes included, any other 5xx not; `batchUsed` read fresh and never applied again; a next step for each kind of refusal; the service's `conceptRef`, `expiresAt` and `appliedAt` read strictly; a 500 `serverError` nothing written by that request, `outcomeUnknown` and any other 5xx may have written; a backup name or log id only in a safe form); the status tool (the service's recorded answers for `proposed`, `applied` and an unknown id; `applied` with its result and read fresh; every other state; read fail-closed: another batch, an unknown status, a server error, a limit or no answer is "did not say", never "nothing was written"; through a snapshot vocabulary too; after a failed dry run the model is not sent to it, `Retry-After` passed on, the conflict's place, new concepts' ids in the result; a key of 64 hex characters only; offered only when the deployment turns them on and only for a writable vocabulary, annotations (apply destructive), the dry run posted with the key in the header only and shown fenced (before, after, change note; markup shown as stored whenever it changes), hostile text kept in its fence, conflicts first and shown with our text, never the service's; a dry run that does not account for every operation or cannot be read whole refused; one too large to show whole answered without its id; apply by id only with the backup and changed concepts, a confirmed write reported as written; an unknown outcome (5xx, unreadable 2xx, no answer) not called a refusal; live reads past cache, snapshot and the source memory after a write, and no older answer after the window; not marked when nothing was written or sent; writes only to a writable vocabulary named by id, only with a well-formed key (a key with a line break never in a message) and only over HTTPS; sent once even where the host is retried; unknown operations and fields refused before any request; no redirect followed; `proposeConcept` sent as a new concept, its note and the status candidate, in that order, with `reason`/`source` on all three and `field` on the first, refused before any request when another operation names the proposed concept or a conceptRef is used twice, counted as three toward the limit (exactly 100 allowed); a conflict named by the change it is about, as sent; the apply description saying a candidate is not found until accepted; the service's recorded dry run of one `proposeConcept` (three changes, no conflict, the note and the status candidate); refusal and warning texts from the adapter, through a snapshot too, and plain ones from an adapter without them; the dry run's telemetry counting the operations sent, a proposal as three |
| `packages/profile-skos/tests/frozen-tools.test.ts` | 1 | the frozen `vocab_` surface (names, arguments, types, ranges, defaults, required, annotation hints) against `frozen-tools.json`; fails on any change, also when the file is missing |
| `packages/core/tests/host-policy.test.ts` | 23 | per-host retry (what is retried and what never is: refused redirect, oversized body, redirect loop, Anubis single honest request, bounded attempts), shared throttle, row output and its two channels |
| `packages/core/tests/sparql.test.ts` | 4 of 14 | `injectLimit`, `flattenBindings`, and (parliament round 1) the update keyword on `SparqlValidationError` (the other 10 are ported, see above) |
| `packages/core/tests/client.test.ts` (round 2) | +6 | `allowlistedAs` (first hop only, literal guards kept); a gzip body without Content-Encoding or with `identity` is unpacked, within the decompressed cap, and kept as it came when it only starts like gzip; `TransportError.kind` asserted in the existing transport tests |
| `packages/core/tests/engine.test.ts` (round 2) | +5 | `strictInput` (MCP and `runRowsTool`), `validateUrl` with the private-host exemption, `cache.defaultTtlSeconds` |
| `packages/profile-ckan/tests/http.test.ts` (round 2, end of file) | 4 | the allowlist on the caller's host across the portals.json rewrite, a caller host outside it, a redirect loop without retry hint, an oversized body as `CkanApiError` |
| `packages/profile-ckan/tests/parity/` (round 2) | 95 + 95 | our profile against ondata for the 13 cases of the ported tools plus 7 offline cases; ondata's Node path against its fetch path for all 95 |
| `packages/core/tests/engine.test.ts` (parliament round 1) | +1 | the SDK gets the raw input shape unless the tool is strict (an empty shape lists as `{ type: "object", properties: {} }`) |
| `packages/profile-parliament/tests/profile.test.ts` | 27 | the 14 tests of the deleted contract spike (`packages/spike-parliament`), moved onto the real port with seven expectations moved toward the original (listed in `docs/parliament-port.md`), plus 5: the request sent, an unparsable 2xx retried 5 times, a size-cap refusal and a redirect loop not repeated, the current legislature asked once; round 3, +8: camera-amendments' headers on both hosts, no retry, `fetch failed` on a socket failure, a redirect followed and a loop stopped, the size cap, the allowlist; the SPARQL endpoints as fixed upstreams under an allowlist, and an off-host redirect still checked |
| `packages/profile-parliament/tests/parity/` | 268 | the original at fd46810 and the profile over 133 recorded cases (round 1: 37, Camera recorded live 2026-11-10, 18 requests; round 2: 64 for `bill-progress`, 22 Camera requests; round 3: 32 for `camera-amendments`, 10 requests to documenti.camera.it and 4 to www.camera.it; Senato always synthetic, no request to any senato.it host): 133/133 equal, 11 within P1, 1 within P7; `tools/list` entries and order equal |
| `packages/host-parliament/tests/worker-parity.test.ts` (round 4) | 21 | the original's `src/worker.ts` loaded in-process and ours given the same requests (`/`, `/health`, the bare 404s, `OPTIONS /mcp`, `POST /mcp` initialize / broken JSON / no SSE Accept / notification / unknown method, six tool calls refused before the network, `legislatures` from a parity recording): status, headers (except `Date`) and body equal, except P9-P11 checked exactly |
| `packages/host-parliament/tests/host.test.ts` (round 4) | 10 | routes and health without the reference copy, P12, the Senato throttle shared across two `/mcp` requests of one isolate, after a warm-up call to Camera (fails with an engine per request) |
| `packages/host-parliament/tests/binary.test.ts` (round 4) | 1 | the stdio binary built as the package script does: no status line, six tools |
| `packages/core/tests/engine.test.ts` (parliament round 4) | +2 | `jsonResponse: false` answers as an SSE stream; a failed call logged as an error from an SSE answer |
| `packages/core/tests/client.test.ts` (example profile) | +1 | `Authorization`, `Proxy-Authorization` and `Cookie` dropped on a redirect to another origin, kept on the same origin (fails without the rule) |
| `packages/core/tests/client.test.ts` (HTTP error message) | +1 | the message names the status and its standard phrase, or the number alone, not the phrase the server sent; `statusText` kept as sent (fails without the change) |
| `packages/core/tests/client.test.ts` (ondata `3369eac`, D14) | +6 | `errorBodyPrefixBytes`: the head of an error body above the error cap (dropped without the option), an answer at once when the body stalls after the prefix, what had arrived when it stalls before, never more than the error cap and only whole bytes (10.5, NaN), a cut multi-byte character dropped, and an empty body at the deadline without the option |
| `packages/profile-ckan/tests/package-show-formatting.test.ts` (ondata `9e52cfa`, D15) | +2 | the "Full JSON metadata" links and `api_json_url` on the routed API base: data.gov.au given as `https://data.gov.au` links `/data/api/3/action` in Markdown and JSON (dataset and resource), an unknown portal keeps its spelling |
| `packages/profile-ckan/tests/portal-discovery.test.ts` (ondata `9e52cfa`, D15) | +2 | null `country_name` and `site_title` with the `country` and `query` filters; a portal with no locale listed with an empty Markdown cell and `locale: null` in JSON |
| `packages/profile-ckan/tests/datastore-q-column.test.ts` (ondata `bbb4a26`, D17) | +1 | an empty `q` object sends no `q` |
| `packages/profile-example/tests/akn.test.ts` | 7 | paths, the file-name pattern, entity decoding, reading two files recorded from GitHub (2026-11-10) |
| `packages/profile-example/tests/contract.test.ts` | 8 | both tools against a fake `ctx.http`: URL, headers and options asked for, the token on the API only, the 1000-entry notice, 404 and non-listing answers, other statuses, the cut at `max_chars` on a code point, error hints by host |
| `packages/profile-example/tests/profile.test.ts` | 8 | both tools end to end through MCP with recorded GitHub answers: registration, rows, Markdown and JSON, an unknown bill's hint, no request for a bad file name, the token only to api.github.com and never in output |
| `packages/host-example/tests/host.test.ts` | 4 | Worker routes, the tool list, a completed call's log line: its fields and no token, though the token reached the request |
| `packages/profile-ckan-ecosystem/tests/data.test.ts` | 17 | lookup by repository, URL, package and plugin; path-like references find nothing; portals per plugin; co-installation; search ranking, stop words and filters; README openings from a recorded reStructuredText README and from constructed Markdown; cuts at whole characters |
| `packages/profile-ckan-ecosystem/tests/contract.test.ts` | 16 | the four tools against a fake `ctx.http` and a small hand-made index: only `ecosystem_get_extension` makes requests; README URL and options; the README.md, README.rst, README order; a distinct note for no README, no prose and an unavailable README (with its status), and no upstream text; no request for an unknown, path-like or offline repository; untrusted wrapping; JSON; notices and empty texts; an HTML page in the README's place neither shown nor cached (in Markdown and JSON, each signal alone), while a README with no prose or opening with its own HTML still is; a long description cut at a whole character |
| `packages/profile-ckan-ecosystem/tests/profile.test.ts` | 7 | the four tools end to end through MCP with the bundled index and recorded README answers: registration and annotations (open world only for `ecosystem_get_extension`), stable facts (ckanext-dcat for 'harvest dcat'), the README.rst fallback wrapped as untrusted, the error hint |
| `packages/profile-ckan-ecosystem/tests/index.test.ts` | 6 | the committed index: source at a pinned commit, sizes a rebuild must keep, unique repositories, bare plugin names, a crawl count that matches the portal lists, no token or e-mail address, exactly the extension record's fields (no README text) |
| `packages/host-ckan-ecosystem/tests/host.test.ts` | 4 | Worker routes, the tool list, a completed search's log line with its fields and no request |

## Deviation list (changed expectations and changed behaviour)

Corrected 2026-11-09 after the first review (`review/REVIEWS.md`): an earlier D1 claimed ondata's strict path could
reach a listed private IP literal. That was wrong: ondata's `sparql_query` checks DNS on the first hop
(`src/tools/sparql.ts:55` at 09e8cdc), and a literal resolves to itself. The gap existed only in an early version of
this core, which had dropped that first-hop check.

| # | What | Why | Effect for CKAN users | Migration |
|---|---|---|---|---|
| D1 | The private-host exemption applies only when a request asks for it (`allowPrivateHosts`); `validateUrl` refuses a listed private host otherwise. ondata's `validateServerUrl` always exempted listed hosts and relied on the DNS checks of the strict path. | One rule in one place, independent of whether the dispatcher loads. | None expected: the CKAN profile will ask for the exemption on the CKAN request path, as ondata's axios agents did. | None. |
| D2 | One fetch-based path on Node and Workers. The body is read as a stream and stopped at the smaller of the wire cap and the decompressed cap (defaults 32 MiB and 64 MiB, so 32 MiB, as in ondata). | ondata read the whole body, then compared its size. | Same limit. | None. |
| D3 | Startup message for a missing allowlist says "which hosts" instead of "which CKAN hosts". | The core names no backend. | Wording only. | The CKAN host may wrap the message. |
| D4 | Redirect hops check the private-host exemption on every path (ondata did it only on the axios path). | Consistency with D1. | None. | None. |
| D5 | Every request gets the DNS check on the first hop, also on the CKAN path (ondata did it only on the strict paths; the CKAN path relied on the agents' pinned lookup). An unresolvable first host is reported as `Server not found: <url>` (a `TransportError`) without a request, as ondata's axios path reported ENOTFOUND. | Defence in depth: holds even if the pinning dispatcher cannot load. | One extra DNS lookup per uncached request. On Workers an unresolvable host reads `Server not found: <url>` where ondata's Worker reports Cloudflare's `Network error: Cloudflare could not reach the portal (HTTP 530)` (seen live, 2026-11-10). | None. |
| D6 | Default redirect limit 5 for every request; ondata's `safeFetch` defaulted to 3 (sparql, quality, portal discovery) and its CKAN path used 5. | One default. | The CKAN profile passes `maxHops: 3` where ondata used `safeFetch`'s default. | None, if the profile does so. |
| D7 | `jsonToolResult` wraps a top-level array or null as `{ items: ... }` in `structuredContent`, which MCP requires to be an object. ondata passed it through (no ondata caller passes an array at 09e8cdc). | Protocol conformance. | None today. | None. |
| D8 | Argument validation errors (unknown key, invalid URL, out of range) read `Invalid arguments for tool X: <message> at <path>`, one line per issue, instead of the Zod issues as a JSON array. | SDK 1.32.2 here, 1.27.1 in ondata: the SDK writes this text. | Shorter, same facts. | None. ondata gets the same text when it upgrades the SDK. |
| D9 | The CKAN request headers on Node are those of ondata's fetch path (its Worker): `Accept`, `Accept-Encoding: identity`, the browser `User-Agent`. ondata's Node path (axios) also sent `Accept-Language`, `Accept-Encoding: gzip, deflate, br`, `Connection: keep-alive` and the `Sec-CH-UA*` hints, and set `proxy: false` (here the pinning dispatcher bypasses environment proxies). | One request path for Node and Workers. | None seen: the parity check replays ondata's Node path and it gives the same observation in every recorded case. A firewall that demands the client hints would refuse the Worker today too. | None. If a portal needs the hints, add them to the profile's request headers. |
| D10 | A gzip body without `Content-Encoding` (or with one that names no coding the runtime undoes, e.g. `identity`) is unpacked on every runtime, by the core client (ondata did it on Node, not on Workers). Past the decompressed cap it is refused as too large; ondata kept the packed bytes, which then failed as `success=false`. | One behaviour everywhere; a clearer error. | Workers users get these portals' answers; a decompression bomb reads `Response too large`. | None. |
| D11 | ondata's direct calls (MQA, SPARQL, the portal registry) now have the core's size cap (32 MiB) and its first-hop DNS check, and SPARQL's 15 s timeout applies to each request instead of to the POST and its GET fallback together. | One client with the same guards for every request. | A larger answer is refused as too large (the registry is about 23 MB today). A slow POST and a slow GET can take up to 30 s together. Failure texts are ondata's per call (an unknown host: `fetch failed` for MQA and the registry, `Cannot resolve ...` for SPARQL; a timeout: `AbortSignal.timeout`'s text for MQA and the registry; for SPARQL see D14). | None. |
| D12 | The Worker log line's `cache_hit` comes from this call's requests. ondata read a module-level "last request" value, so a tool call that made no CKAN request could log the previous call's value. | Telemetry per server instance (no state shared between concurrent requests in an isolate). | `cache_hit` is absent when the call made no request, and never another call's. | None. |
| D13 | `initialize` (serverInfo) and `/health` report our version (`0.1.0`) instead of ondata's `0.4.138`; the Workers service notices (two headers, the Markdown footer) are the deployment's settings, ondata's texts by default. | A release of ours is not ondata's release; a test deployment must not claim to be ondata's demo instance. | A client that reads the version sees ours. ondata deploying this code keeps its notices without changes. | None. |
| D14 | ondata's SPARQL fix `3369eac` (#593, 2026-11-12, after the baseline) is ported ahead of the baseline move: a `#` inside an IRI or string literal is no longer read as a comment (a `PREFIX rdfs: <...#> SELECT` on one line was refused), a failed query carries the endpoint's own reason from the first 4 KB of the body (HTML pages left out, at most 300 characters), a timeout reads "The endpoint did not answer within 15 seconds (timeout)..." instead of `This operation was aborted`, and the telemetry files "endpoint error (NNN)" as `upstream_http`. The `datastore_search_sql` 403 hint names `"col"::float` for `CAST` (same commit). As in ondata, only the first 4 KB of the error body are read (the core's `errorBodyPrefixBytes`, added for this): the rest is never downloaded, a body above the core's 64 KiB error cap keeps its reason, a body that stalls after 4 KB gives the reason at once, and one that stalls earlier gives what had arrived by the deadline (tested in the core and the profile). | Follow ondata (upstream watch, issue #1). | Clearer SPARQL errors; Wikidata queries with a namespace `#` on the SELECT line now run. The parity cases `sparql-bad-query-*` differ from `09e8cdc` by the appended reason only (checked in `parity.test.ts`). | None. Leaves the list when the baseline moves past `3369eac`. |
| D15 | ondata's `9e52cfa` (#598, 2026-11-15) ported ahead of the baseline: `ckan_find_portals` reads a null `locale_default`, `country_name` or `site_title` in the registry as empty (the `language` filter failed for every language with `Cannot read properties of null`, reported as "Could not fetch portal list"; a null locale shows as an empty table cell); `portals.json` routes data.gov.au to `https://data.gov.au/data` (its `/api/3` answers 404) and adds Data.NSW (`https://data.nsw.gov.au/data`); the "Full JSON metadata" links and `api_json_url` of `ckan_package_show` are built on the routed API base (`getPortalActionBase`), not on the caller's spelling. | Follow ondata (upstream watch, issue #1). | data.gov.au and Data.NSW answer under any of their spellings; their links work; the language filter works. No recorded parity case changes. | None. Leaves the list when the baseline moves past `9e52cfa`. |
| D16 | ondata's `81fad15` (#600, 2026-11-17) ported ahead of the baseline: `portals.json` marks data.europa.eu as not CKAN (a `migrated` notice pointing to `sparql_query` with `endpoint_url https://data.europa.eu/sparql`), so CKAN tools on any of its URLs say so instead of a bare 404 or `success=false`; `ckan_find_portals` takes `response_format` (`json` returns `{portals}` with `structuredContent` equal to it; errors as `{"error", "_error": true}`), its description gains the argument line. | Follow ondata. | A JSON caller of `ckan_find_portals` is no longer refused by the strict schema. The `tools/list` entry differs from `09e8cdc` by the description line and the `response_format` property, the same schema as the other tools' (checked in `parity.test.ts`). No recorded case changes (the recorded call has no `response_format`). | None. Leaves the list when the baseline moves past `81fad15`. |
| D17 | ondata's `bbb4a26` (#603, 2026-11-18) ported ahead of the baseline: `ckan_datastore_search` takes `q` as a string or an object `{ "column": "word" }`, sent to CKAN JSON-encoded (an empty object sends no `q`); a 409 on `datastore_search` whose reason says "full text search is not supported" gets a hint for the column form, then `filters` or SQL `ILIKE`, instead of "parameters may conflict". | Follow ondata. | Large tables on portals such as open.canada.ca can be searched by column. The `tools/list` entry differs from `09e8cdc` by the `q` line of the description and the `q` property (string or string map, new description), checked in `parity.test.ts`. No recorded case changes. | None. Leaves the list when the baseline moves past `bbb4a26`. |

Parliament profile (italianparliament-mcp at `fd46810`), round 1:

| # | What | Why | Effect for users | Migration |
|---|---|---|---|---|
| P1 | Argument validation errors: one line per issue (`message at path`) after the same prefix, instead of the issues as a JSON array. | SDK 1.32.2 here, 1.27.1 in the original (as D8). | Shorter, same facts. | None. |
| P2 | The Senato throttle (≥ 2 s between request starts) also spaces retries; the original throttled once per query. | The core applies a host policy to every request, which is what the host counts. | Timing only. | None. |
| P3 | The core's guards apply (32 MiB cap, at most 5 re-validated redirects instead of fetch's 20, DNS/SSRF checks, a timeout covering the body, the rate limit (on by default, P13)). A guard refusal is not retried and reads the core's text; unresolvable hosts and timeouts are retried as in the original. | All outbound traffic through the core's client (rule 6). | Only for answers no parliament endpoint gives today. | None. |
| P4 | The current-legislature warning uses `console.error` instead of `process.stderr.write`. | No `process` on Workers. | Same bytes on Node. | None. |
| P5 | `requestCounts` (a per-process request counter) is not kept. | It served the original's live test suite only. | None. | None. |
| P6 | `withSenatoLaw(rows, lookup)` (exported for tests) requires `lookup`; the original defaulted it to `senatoLawByUri`. | That default needs the engine context. | Not model-facing. | None. |
| P7 | Line breaks in endpoint values quoted in `bill-progress`'s plain-text notices are folded into a space. | Upstream content is untrusted; the notice is outside JSON escaping. | Only for a value with a line break; rows unchanged. | None. |
| P8 | `camera-amendments`' HTML requests go through the core's client: DNS/SSRF checks, the 32 MiB cap, the rate limit (on by default, P13), at most 5 re-validated redirects (the original's `fetch` followed up to 20), a 60 s timeout (the original had none), undeclared gzip unpacked. Refusals read the core's text; a socket or DNS failure keeps the original's `fetch failed`. With an allowlist, the first hop to www.camera.it / documenti.camera.it is exempt (`fixedUpstream`), redirect hops and off-host list links are not. | All outbound traffic through the core's client (rule 6). | Only for answers the Camera site does not give today. | List the hosts a redirect reaches when configuring an allowlist. |
| P9 | The version is ours (`0.1.0`, the original `0.38.0`) in the Worker's `/` document and in `serverInfo`; the upstream `User-Agent` stays the original's. | One semver for the platform (as D13). | A client reading the version sees ours. | None. |
| P10 | The deployment serves the six ported tools, not 43; `/` says `"tools":6`. | The port is in rounds. | A call to another tool gets the SDK's `Tool X not found`. | Use the original for the other tools. |
| P11 | SSE answers carry `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` (the original `no-cache`). | SDK 1.32.2 here, 1.27.1 there. | None. | None. |
| P12 | An exception while serving `/mcp` answers 500 with the generic `Internal error`; the detail goes to the Worker log. | No internal detail to callers. | Less detail in that error. | Read the Worker log. |
| P13 | The core's settings apply under `PARLIAMENT_*`, among them the core's upstream rate limit, on by default outside tests (5 requests/s per host, burst 10, at most 5 s wait, then a refusal); the original has only the Senato throttle. | The same protection on every deployment of the core. | Timing only at normal use; a burst over the limit is refused, not retried (P3). | `PARLIAMENT_RATE_LIMIT_ENABLED=false`. |

