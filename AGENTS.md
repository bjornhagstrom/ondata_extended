# ondata_extended: instructions for agents

A modular MCP server platform in TypeScript: a backend-agnostic core engine (`packages/core`) extracted from
ondata's MIT-licensed ckan-mcp-server (commit `09e8cdc`), a profile contract (`packages/profile-contract`) and
pluggable profiles: SKOS vocabularies (`packages/profile-skos`, tools `vocab_*`, TemaTres as first adapter, its
specifics in an `ext` object) and later CKAN (`packages/profile-ckan`), which must behave exactly like ondata's server.
Published for review (public repository); everything in English (GUI text via `en`/`sv` language files).

## Read first

- `docs/DECISIONS.md`: decisions. `docs/test-parity.md`: the test rule, the ondata baseline and the deviation list.
  `docs/testing-application.md`: how the project tests.

## Rules

- **Commits**: `type: description` (`feat`, `fix`, `docs`, `chore`, `refactor`, `test`), English, subject under 72
  characters, no final period, ending with a `Co-Authored-By:` trailer for the AI model. AI assistance is also
  disclosed in every PR text and upstream text.
- **Build rules** (architecture proposal, section 9), in brief: core names no backend (`npm run check:boundaries`);
  profiles import core and the contract, never each other; profiles own all model-facing text; CKAN backward
  compatibility is hard (tool names, arguments, JSON shape, `CKAN_*` env aliases, bin, `/`, `/health`, `/mcp`,
  telemetry fields; deviations in the deviation list with migration help); profile API is `0.x` until two profiles
  run in production; all outbound traffic via the core HTTP client, upstream content untrusted, no echoed error
  bodies; secrets only via core config; fixtures, contract tests and smoke cases per profile; Workers compatibility
  (`npm run check:worker-bundle`); ondata's norms for anything upstream; decisions in `docs/DECISIONS.md`.
