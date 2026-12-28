# Notices

## Origin

This project is derived from **ckan-mcp-server** by the onData association (Andrea Borruso and contributors),
https://github.com/ondata/ckan-mcp-server, released under the MIT License, Copyright (c) 2025 onData association.
The extraction was made from commit `09e8cdc` (release 0.4.138/0.4.139, November 2026).

Code taken from that project keeps the MIT license and its copyright notice (see `LICENSE`). Files derived from it
say so in their header comment, naming the original file. The security hardening in `packages/core` (SSRF guards,
DNS pinning, redirect re-validation, size caps, parseable JSON truncation, untrusted-content handling) is the work
of the ckan-mcp-server maintainers; the GHSA references in comments point to their advisories.

The Italian Parliament profile in `packages/profile-parliament` (its source files, tests and test recordings), its
deployment in `packages/host-parliament` (the stdio entry and the Worker's routes), the
shared SPARQL helpers in `packages/core/src/sparql.ts` (read-only SELECT validation, string-literal escaping,
binding flattening), the per-host throttle and the row output model are derived from **italianparliament-mcp** by
Andrea Borruso, https://github.com/ondata/italianparliament-mcp, MIT License, Copyright (c) 2026 Andrea Borruso,
commit `fd46810`; the files say which original they follow. Its model-facing texts (Italian) are the original's.

Some data files are ondata's, copied unchanged (JSON cannot carry a header): the test fixtures under
`packages/profile-ckan/tests/fixtures/` from `09e8cdc`; the portal registry `packages/profile-ckan/src/portals.json`
and the smoke cases `packages/host-ckan/tests/smoke/cases.json` equal to ondata's at `2adfb40` (2026-12-28). Fixtures
added later come from the ondata commit their port names: `tests/fixtures/errors/success-false-echo.json` from `63deb9b` (D20).

This project is not affiliated with or endorsed by the onData association.

## Data

The test recordings in `packages/profile-example/tests/fixtures/github` are files and folder listings from
**AkomaNtosoBulkData** by the Senato della Repubblica (Italian Senate, IT Office),
https://github.com/SenatoDellaRepubblica/AkomaNtosoBulkData, licensed CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/), recorded unchanged on 2026-11-10.

The CKAN ecosystem index `packages/profile-ckan-ecosystem/data/index.json` is derived from the CKAN ecosystem
crawl data of **pose-ckanext-metadata** by datHere, https://github.com/dathere/pose-ckanext-metadata, MIT License
(the commit is named in the file), with each extension repository's GitHub description and topics (short texts by
the repositories' authors, quoted for search and attributed by repository). The test recordings in
`packages/profile-ckan-ecosystem/tests/fixtures/github` are the README of `ckan/ckanext-qa` (its LICENSE: MIT,
Copyright (c) 2015 Open Knowledge & Crown Copyright; the README states no other licence) and that repository's
404 answer for README.md, recorded unchanged on 2026-11-14 as test input; they are not part of the built servers.

The test recordings in `packages/host-services/tests/fixtures` are search answers from TemaTres web services, recorded
unchanged as test input and not part of the built servers: `lunfardo-search-chorro.json` from the *Lexicón de 12.500
voces y locuciones lunfardas, populares, jergales y extranjeras* (Adolfo Enrique Rodríguez, 1989) at
https://terminologias.filo.uba.ar/apps/dicrodriguez/ (University of Buenos Aires; no licence stated), recorded on
2026-11-16; and `unesco-test-search-universal.json` from a copy of the **UNESCO Thesaurus**,
https://vocabularies.unesco.org/, licensed CC BY-SA 3.0 IGO (https://creativecommons.org/licenses/by-sa/3.0/igo/),
as served by the project's test instance at https://vocab.hagstrom.nu/unesco/, recorded on 2026-11-17. The same
licence covers `packages/profile-skos/tests/fixtures/snapshot/unesco-sample.ndjson`: 17 lines, unchanged, of the test
instance's snapshot of that copy (https://vocab.hagstrom.nu/dumps/unesco.ndjson), taken on 2026-11-18.

The test recordings in `packages/profile-skos/tests/fixtures/skosmos` are answers from the REST API of **Finto**
(https://finto.fi/, the National Library of Finland) for **YSO, the General Finnish Ontology**, recorded unchanged as
test input on 2026-12-07 and not part of the built servers; each `.meta.json` names its request. The YSO data in
them is licensed under the Creative Commons Attribution 4.0 International licence
(https://creativecommons.org/licenses/by/4.0/), as YSO's concept scheme states (`dct:license`). YSO was created by the
National Library of Finland, the Semantic Computing Research Group (SeCo) and the Finnish Terminology Centre TSK.
Source: YSO on Finto (https://finto.fi/yso/en/). The answers are unchanged; only the request details were added, in
the separate `.meta.json` files.

The test recordings in `packages/profile-skos/tests/fixtures/kb` are answers from **id.kb.se**, the linked-data
service of the National Library of Sweden (Kungliga biblioteket, https://id.kb.se/), for **Svenska ämnesord**
(https://id.kb.se/term/sao), recorded unchanged as test input on 2026-12-07 and not part of the built servers; each
`.meta.json` names its request. KB makes Swedish authority records, which include these subject headings, freely
available under Creative Commons Zero (CC0 1.0, https://creativecommons.org/publicdomain/zero/1.0/), as stated on
https://www.kb.se/for-bibliotekssektorn/tjanster-och-verktyg/arbeta-med-libris/att-anvanda-librisdata.html (read on
2026-12-07). The answers also hold labels from other vocabularies that the headings are mapped to (e.g. Library of
Congress Subject Headings).

The test recordings in `packages/profile-skos/tests/fixtures/sparql` are answers from the SPARQL endpoint of the
**Publications Office of the European Union** (https://publications.europa.eu/webapi/rdf/sparql) for **EuroVoc**, the
EU's multilingual thesaurus (http://eurovoc.europa.eu/100141), recorded unchanged as test input on 2026-12-07 and not
part of the built servers; each `.meta.json` names its request. EuroVoc is published under the Commission's reuse
policy (Commission Decision 2011/833/EU; "COM_REUSE" on https://data.europa.eu/data/datasets/eurovoc, read on
2026-12-07), which allows reuse with the source acknowledged. Source: EuroVoc, Publications Office of the European Union.

## Third-party dependencies

| Package | License | Copyright |
|---|---|---|
| @modelcontextprotocol/sdk | MIT | Copyright (c) 2024 Anthropic, PBC |
| zod | MIT | Copyright (c) 2020 Colin McDonnell |
| undici | MIT | Copyright (c) Matteo Collina and Undici contributors |
| express | MIT | Copyright (c) 2009-2014 TJ Holowaychuk, 2013-2014 Roman Shtylman, 2014-2015 Douglas Christopher Wilson |
| cheerio (parliament profile, `cheerio/slim`) | MIT | Copyright (c) 2022 The Cheerio contributors |
| htmlparser2 | MIT | Copyright 2010, 2011, Chris Winberry |
| dom-serializer | MIT | Copyright (c) 2014 The cheeriojs contributors |
| domhandler, domutils, domelementtype, css-select, css-what, cheerio-select, entities, nth-check | BSD-2-Clause | Copyright (c) Felix Böhm |
| boolbase | ISC | Felix Böhm |
| @traqula/parser-sparql-1-1, @traqula/rules-sparql-1-1, @traqula/core (CKAN profile, `sparql_query`) | MIT | Copyright © 2024–now Jitse De Smet, Comunica Association and Ghent University – imec, Belgium |
| @traqula/chevrotain (bundles Chevrotain and its `@chevrotain/*` packages) | Apache-2.0 | The Chevrotain authors (the package ships the licence text, without a copyright line) |
| lodash-es (bundled in @traqula/chevrotain) | MIT | Copyright OpenJS Foundation and other contributors; based on Underscore.js, Copyright Jeremy Ashkenas, DocumentCloud and Investigative Reporters & Editors |

Used only by the snapshot converter (`packages/snapshot-converter`, a Node tool run on our own server; not part of
the built servers):

| Package | License | Copyright |
|---|---|---|
| n3 | MIT | Copyright ©2012–present N3.js contributors |
| buffer, safe-buffer | MIT | Copyright (c) Feross Aboukhadijeh, and other contributors |
| readable-stream, string_decoder | MIT | Copyright Node.js contributors |
| events | MIT | Copyright Joyent, Inc. and other Node contributors |
| process | MIT | Copyright (c) 2013 Roman Shtylman |
| abort-controller, event-target-shim | MIT | Copyright (c) 2017, 2015 Toru Nagashima |
| base64-js | MIT | Copyright (c) 2014 Jameson Little |
| ieee754 | BSD-3-Clause | Copyright 2008 Fair Oaks Labs, Inc. |
| rdfxml-streaming-parser, relative-to-absolute-iri | MIT | Copyright © 2018 Ruben Taelman |
| rdf-data-factory | MIT | Copyright © 2020 - now Ruben Taelman |
| validate-iri | MIT | Copyright © 2021 - now Comunica Association |
| @rdfjs/types | MIT | Copyright (c) 2020 RDF JavaScript Libraries |
| @rubensworks/saxes | ISC | Louis-Dominique Dubeau and contributors; derived from sax, Copyright (c) Isaac Z. Schlueter and Contributors (the package ships no licence file; ISC per its package.json) |
| xmlchars | MIT | Copyright Louis-Dominique Dubeau and contributors to xmlchars |
| @types/readable-stream, @types/node (type declarations) | MIT | Copyright (c) Microsoft Corporation |
| undici-types (type declarations) | MIT | Copyright (c) Matteo Collina and Undici contributors |

Development dependencies (TypeScript, Vitest, esbuild, Wrangler) are not distributed.
