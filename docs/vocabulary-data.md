# What the vocabulary tools return, and how it can differ from the source

The `vocab_*` tools read a vocabulary through an adapter (TemaTres, Skosmos, id.kb.se, SPARQL) or from a snapshot file
made from the vocabulary's own data. The answer has the same shape for every source (a SKOS concept: labels, notes,
broader, narrower and related concepts, mappings, a path), but it is not a copy of the source. This page lists what is
changed, left out or cut on the way, so an answer can be read for what it is. The reasons are in `docs/DECISIONS.md`.

## For every source

- **One preferred label.** Each concept is named by one preferred label, in the vocabulary's configured language if it
  has one; failing that, each source picks differently (below). Preferred labels in other languages are not returned
  at all, so a multilingual vocabulary's translations of the name are not in the answer. Alternative and hidden labels
  are returned in every language in the JSON answer; the Markdown answer leaves out hidden labels and the language of
  alternative labels.
- **Lists are cut.** A search gives at most 200 concepts (50 by default), a suggestion list at most 50; some sources
  give fewer (below). `capped` in the JSON answer says that more matched than were read.
- **Long answers are shortened.** An answer over 50,000 characters (the deployment can change this) is shortened. A
  Markdown answer is cut at that length, possibly in the middle of a line or a note, and says so; the source is still
  named after the cut. A JSON answer is never cut mid-value: a list of concepts is shortened, and for a concept the
  lists go first (narrower, related, mappings, hidden and alternative labels, the path, broader last), then long notes
  are cut to at least 200 characters ending in "… [cut]"; `_cut` says how many of each list are shown.
- **One path.** A concept with several broader concepts (polyhierarchy) gets one path to the top, not all of them.
- **Text from the source is treated as untrusted.** In Markdown, labels are put on one line with table and code
  characters neutralised, notes and descriptions are fenced with a warning, and only http(s) links are shown. The JSON
  answer gives the values as the source has them.
- **Answers are cached**: a concept up to 5 minutes, the vocabulary's own data up to an hour (not the random concept).
  A change at the source can take that long to show.

## TemaTres (live)

- Private notes are never shown. Note HTML becomes plain text (links as "text (href)"). Note types TemaTres does not
  name in SKOS become `note`, unless the deployment maps them.
- A hidden non-preferred term (a misspelling kept for search) is a hidden label. TemaTres 4.0 does not tell them apart
  through its web service, so there they show as alternative labels. TemaTres's own search may also match one.
- The preferred label is the term TemaTres gives, in the vocabulary's one language.
- Relations other than broader, narrower and related, and TemaTres's own codes, are kept under `ext.tematres`, not in
  the SKOS fields. A mapping to a term in another vocabulary is an exact match unless the target vocabulary's tag in
  TemaTres names another type (close, related, broad, narrow), as TemaTres's own SKOS export does; one tagged partial
  has the type `unknown`.
- `vocab_scheme_info` gives TemaTres's `termCount`, which counts terms (preferred and alternative), not concepts; it
  gives no concept count unless the vocabulary has a snapshot. The administrator's e-mail address is not given.

## From a snapshot file

A vocabulary with a snapshot is answered from that file, kept in memory, and what the file cannot answer goes to the
source: the vocabulary's own description, an unknown concept, a search that finds nothing, a list of top concepts the
file lacks. The file is checked for changes at most once a minute.

- The preferred label is the one in the configured language, else the concept's first language in the file (from
  the converter, the alphabetically first language tag, not English).
- A snapshot answer has no backend-specific details (`ext`), mappings have only a type and a URI, and notes have no
  source type. Notes are read as HTML and turned into plain text, whatever the source: a note with a literal `<` or
  `&` can lose text. Relations are sorted by label.
- Search ranks matches on preferred labels first; a hidden label can match but is never shown as the matched label.
  Suggestions match the start of a label or of a word.
- At most 200,000 concepts are read from one file.

### How a snapshot is made from another party's dump

The converter (`npm run snapshot:convert`) reads a published SKOS file and writes the snapshot. What it changes:

- **Left out**: deprecated concepts, concepts outside the chosen scheme, concepts without a preferred label (also after
  the steps below) or without an http(s) URI; links to concepts not in the file. A relation stated in one direction is
  given in both. The meta file next to the snapshot counts each.
- **Languages**: with `--lang`, only those languages (with their regional variants) and text without a language are
  kept; a concept with no preferred label in them keeps all its preferred labels. Language tags are lower-cased. A
  second preferred label in one language becomes an alternative label.
- **SKOS-XL**: a label stated as a label resource (`skosxl:prefLabel` and the others) becomes a plain label. A
  deprecated label resource is left out, and so is a plain label repeating it, unless a current label resource states
  the same text. Nothing else of a label resource is kept (its dates, types or status).
- **Notes stated as resources**: a note naming a resource (AGROVOC's definitions, for example) gets that resource's
  `rdf:value` texts; a note resource without one is left out, and nothing else of it is kept (its source or date).
- **Not read**: collections, notations and every property not named above. Of several creation or modification dates, one is kept.

## Skosmos

- The preferred label is the one in the configured language, else one without a language, else the first Skosmos
  gives.
- Search sends the text with wildcards around it and matches labels in every language; at most 200 rows are read and
  one hit per concept is kept. A phrase that finds nothing is searched again by its longest word.
- Notes are given as Skosmos gives them (not converted from HTML). Mappings have a type and a URI only (no label). No
  random concept, and the vocabulary's description has no creator, publisher or dates.

## id.kb.se (KB)

- The preferred label is KB's plain one, else the one in the configured language, else Swedish, else the first.
- Alternative labels are KB's variants; there are no hidden labels and no top concepts.
- A search finds a word from its start only and reads at most 100 hits, and KB's hits are kept only when a label
  contains the text, so `capped` refers to KB's own count before that filter.
- The path is read one step at a time, at most 10 steps. A random concept is picked from the first 100,000.

## SPARQL

- **Labels**: a concept's own labels are read both as plain SKOS and as SKOS-XL. A deprecated SKOS-XL label is left out,
  with a plain label repeating it, unless a current label resource states it; a concept whose preferred labels are
  all deprecated (a renamed or ended concept) is shown with its labels as stated. Deprecated concepts are shown like
  any other.
- **The preferred label** is the one in the configured language (or its base language), else English, else one
  without a language, else the first.
- **Search and suggestions** read plain labels only, in every language, so they can match a label the source has
  ended; the concept they lead to shows only its current labels. A search matches anywhere in a label (no wildcards),
  reads at most 500 rows and gives at most 100 concepts; suggestions match the start of a label, never a hidden one,
  and read at most 250 rows. Exact matches come first. Search can take several seconds on a large
  vocabulary (about 10 s for AGROVOC), as there is no text index.
- **Linked concepts** (broader, narrower, related, the path) are named in the configured language or English; without
  one of those, or past the first 300, they are shown by id.
- Notes are given in every language as stated; notes stated as resources are not read. Mappings have a type and a URI
  only (no label). A concept is read in at most 10,000 rows, the path at most 20 steps.
- `vocab_scheme_info` lists the languages of the scheme's own title, not of every label.
