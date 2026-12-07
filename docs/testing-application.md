# Testing: how this project tests

What is checked on every change, what is checked before a release, how a tested state is identified, and what is
still open. The test rule, the ondata baseline, the ported tests and the deviation list are in
`docs/test-parity.md`; decisions in `docs/DECISIONS.md`.

## Kinds of code

- *This repository*: a derivative of ondata/ckan-mcp-server (MIT) with a backend-agnostic core and profiles.
- *Upstream contributions*: anything sent to ondata (issues, PRs, security reports, for example the private-host
  finding D1 in `docs/test-parity.md`). Those follow ondata's `CONTRIBUTING.md`: small, single-purpose, wanted,
  English, `type: description`, AI assistance disclosed, claims reproducible. ondata accepts small, single-purpose,
  disclosed, wanted PRs (issue or OpenSpec first for architecture), no unrelated diffs, no `portals.json` changes
  outside portal issues, no large generated refactors. Before each one: the same check before and after on the base,
  a minimal diff in ondata's style, only effects on their main branch, security issues privately first.

## Done for a change

- `npm run check` green: typecheck, boundaries, Workers bundle check, tests. Seconds to minutes; run on every change.
- The test rule in `docs/test-parity.md` met: no weakened expectation without a deviation entry, baseline not
  undercut.
- For a CKAN-profile change, also the black-box parity check against ondata at `09e8cdc` (`docs/test-parity.md`).
- A change is reviewed before it is merged, and its review notes which commit was reviewed.

## Hard rules the tests guard

English everywhere; GUI text via `en`/`sv` language files; AI assistance disclosed (commit trailer, PR text); the
build rules in `CLAUDE.md` (core names no backend, profiles never import each other, profiles own model-facing text,
CKAN backward compatibility is hard, all outbound traffic via core, secrets only via core config, Workers
compatibility); the test rule in `docs/test-parity.md`; MIT and attribution to the onData association kept.
`scripts/check-boundaries.mjs` and `npm run check:worker-bundle` enforce what can be enforced mechanically.

## Identifying what was tested

Branch + commit + base (`git rev-parse`) in every review and test report; for the CKAN parity check, also ondata
commit `09e8cdc`. **Open:** a version number visible in `/health` and the landing page.

## Environment and live checks

Development is local; the test Workers run on Cloudflare. Ports used by `wrangler dev` and the local Node HTTP host
are not fixed (**open**). The live smoke target for SKOS, begrepp.hagstrom.nu, is the maintainer's own instance and
read-only; live CKAN portals are third parties, so live smoke runs nightly and before release only, never in a loop
(`docs/DECISIONS.md`). No browser testing now: there is no web UI beyond a landing page.

## Status

- [x] Definition of done (above).
- [x] Fast run: `npm run check`.
- [x] Black-box parity check (`docs/test-parity.md`), 2026-11-10.
- [x] Identification of what was tested: branch + commit + base.
- [ ] Full run with a summary of what is red: **open** (live smoke, parity check, coverage).
- [ ] Shared test helper and output format: **open**; Vitest output is the format for now.
- [ ] Pinned dependencies and a test that fails on `latest`: **open** (`package-lock.json` exists; no test yet).
- [ ] Reset script for test data: not applicable now (no stateful test data); decide when a hosted variant exists.
- [ ] Mutation trial on the security rules (each SSRF guard, cap and sanitizer can be made to fail a test): **open**.
- [ ] Leak check of the hosted surface (landing page, `/health`, errors, telemetry): **open**.
- [ ] Load and endurance on the public read paths, locally: **open**.

## Test inventory and baseline

The test rule, the ondata baseline (697 `it`/`test` blocks at `09e8cdc`, counted with `grep -cE`; coverage thresholds
in ondata's `vitest.config.ts`: lines 80, functions 80, branches 75, statements 80), the ported and new tests and
the deviation list are kept in `docs/test-parity.md`. **Open:** a coverage threshold in this repository's
`vitest.config.ts` at least equal to ondata's; a measured coverage figure for ondata at `09e8cdc` to compare with
(the thresholds are the floor ondata enforces, not its measured coverage).

Classification of the tests by kind: **open**.

## Project-specific cases and flaky patterns

Add each with cause and fix.

- **A wall-clock throttle measured from a cold first request** (host-parliament, "spaces Senato requests >= 2 s
  apart", failed now and then under load). Cause: the throttle spaces its releases, and the first request of a Node
  process loads the network layer between its release and its send, so that send is late and the gap to the next one
  short. Fix: a warm-up call to an unthrottled host on the same network layer before the measured pair, so the first
  reservation is still tested.

## Open questions

- Version number in `/health` and the landing page.
- Fixed local ports for `wrangler dev` and the Node HTTP host.
