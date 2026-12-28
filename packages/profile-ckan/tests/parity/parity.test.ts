/**
 * Black-box parity (docs/test-parity.md, principle 3). For every recorded case:
 *  1. ondata at 09e8cdc, replayed, must reproduce its recorded observation exactly: proves the
 *     harness is deterministic (a failure here is a harness problem, not a port problem);
 *  2. our CKAN profile, replayed from the same exchanges, must produce the same observation, for
 *     every tool, resource and prompt it already registers. Not yet registered: listed as todo.
 * An observation is the text, the error flag, and structuredContent / resource MIME types /
 * prompt roles. Both sides must send exactly the recorded requests (same keys, same count, same
 * identity and encoding headers). Time is frozen at the recording time (`Date` only).
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import type { ParityCase } from "./cases.js";
import { ONDATA_COMMIT, ondataAvailable, ondataClient, ondataNodeClient, type McpCaller, type Observed } from "./ondata.js";
import { replayingFetch, unusedExchanges, type RecordedExchange } from "./replay.js";
import { ourClient, implemented } from "./ours.js";
import { sanitizeInline } from "@ondata-extended/core";

const DIR = join(import.meta.dirname, "recorded");
interface Recording { case: ParityCase; ondata: string; recordedAt: string; output: Observed; exchanges: RecordedExchange[] }
const recordings: Recording[] = existsSync(DIR)
  ? readdirSync(DIR).filter((f) => f.endsWith(".json.gz")).sort().map((f) => JSON.parse(gunzipSync(readFileSync(join(DIR, f))).toString("utf8")))
  : [];

async function run(caller: McpCaller, c: ParityCase): Promise<Observed> {
  try {
    return c.kind === "tool" ? await caller.callTool(c.name, c.args)
      : c.kind === "resource" ? await caller.readResource(c.uri)
      : await caller.getPrompt(c.name, c.args);
  } catch (error) {
    return { text: `THROWN: ${error instanceof Error ? error.message : String(error)}`, isError: true, extra: null };
  }
}

async function replay(rec: Recording, caller: McpCaller, exchanges: RecordedExchange[] = rec.exchanges) {
  const misses: string[] = [];
  const keys: string[] = [];
  const realFetch = globalThis.fetch;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(rec.recordedAt) });
  globalThis.fetch = replayingFetch(exchanges, misses, keys);
  try {
    const output = await run(caller, rec.case);
    return { output, misses: [...misses, ...unusedExchanges(exchanges, keys)], sent: misses, keys };
  } finally {
    globalThis.fetch = realFetch;
    vi.useRealTimers();
  }
}

afterEach(() => vi.useRealTimers());

/**
 * D30: ondata bae0228 (#649) sends `include_private` on `package_search` only when `include_drafts` is true;
 * 09e8cdc sent `include_private=false` on every search. Our side replays the recordings with that one
 * parameter taken out of the recorded request, so every other part of the request, and the whole answer, is
 * still compared. Goes when the parity baseline moves past bae0228.
 */
function withoutIncludePrivateFalse(exchanges: RecordedExchange[]): RecordedExchange[] {
  return exchanges.map((e) => /\/package_search\?/.test(e.key)
    ? { ...e, key: e.key.replace(/&include_private=false(?=&| |$)/, "") }
    : e);
}

/**
 * Cases where our observation differs from ondata's on purpose (docs/test-parity.md, deviation
 * list). Each states exactly how it may differ, so the rest of the observation is still checked.
 */
const DEVIATIONS: Record<string, {
  id: string;
  sendsNothing?: true;
  /** The requests our side sends that ondata at the baseline did not (each must be exactly these). */
  misses?: string[];
  check(ours: Observed, theirs: Observed): void;
}> = {};
/**
 * D8: the SDK (1.32.2 here, 1.27.1 there) words argument validation errors: one line per issue,
 * "message at path", instead of the issues as a JSON array (sdk dist/esm/server/zod-compat.js).
 */
for (const caseId of ["offline-unknown-arg", "offline-bad-url", "offline-limit-range"]) {
  DEVIATIONS[caseId] = {
    id: "D8",
    check(ours, theirs) {
      const prefix = /^MCP error -32602: Input validation error: Invalid arguments for tool \w+: /;
      const head = theirs.text.match(prefix)?.[0];
      expect(head).toBeDefined();
      expect(ours.isError).toBe(true);
      expect(ours.extra).toEqual(theirs.extra);
      expect(ours.text.startsWith(head!)).toBe(true);
      // Same issues, same messages: only the wrapping changed.
      const issues = JSON.parse(theirs.text.slice(head!.length)) as { message: string; path: (string | number)[] }[];
      expect(ours.text.slice(head!.length)).toBe(issues.map((i) => (i.path.length ? `${i.message} at ${i.path.join(".")}` : i.message)).join("\n"));
    }
  };
}

/**
 * D26 supersedes D14 here (D14 appended the endpoint's own reason to the 400): ondata's b112658 (#639, GHSA-2j83), ported ahead of the baseline, parses the query and
 * refuses this one (a triple pattern without its object) before any request, so the endpoint's error is replaced by
 * the parser's. Nothing is sent; the rest of the answer is ondata's.
 */
for (const caseId of ["sparql-bad-query-md", "sparql-bad-query-json"]) {
  DEVIATIONS[caseId] = {
    id: "D26",
    sendsNothing: true,
    check(ours, theirs) {
      const base = "SPARQL endpoint error (400): Bad Request";
      const head = "Only SELECT queries are supported, and this query is not valid SPARQL 1.1: ";
      expect(theirs.text).toContain(base);
      expect(ours.isError).toBe(theirs.isError);
      expect(ours.extra).toEqual(theirs.extra);
      const [before, after] = theirs.text.split(base);
      expect(ours.text.startsWith(before + head)).toBe(true);
      expect(ours.text.endsWith(after)).toBe(true);
      // The parser's message, kept to one line.
      const detail = ours.text.slice((before + head).length, ours.text.length - after.length);
      expect(detail.length).toBeGreaterThan(0);
      expect(detail).not.toMatch(/\n|\\n/);
    }
  };
}

/**
 * D18: ondata's 55e6f57 (#616, GHSA-r5rr), ported ahead of the baseline, keeps a dataset's notes in
 * `ckan_package_search` on their bullet line (`sanitizeInline`: line breaks become one space). The
 * description is the only part allowed to change; everything else is ondata's.
 */
DEVIATIONS["package-search-or-md"] = {
  id: "D18",
  check(ours, theirs) {
    const description = /(- \*\*Description\*\*: )([\s\S]*?)(?=\n- \*\*(?:Tags|Resources)\*\*: )/g;
    // The recorded answer has multi-line notes, or this case would not test the change.
    expect([...theirs.text.matchAll(description)].some((m) => /[\r\n]/.test(m[2]))).toBe(true);
    expect(ours.isError).toBe(theirs.isError);
    expect(ours.extra).toEqual(theirs.extra);
    expect(ours.text).toBe(theirs.text.replace(description, (_m, head: string, notes: string) => head + sanitizeInline(notes)));
  }
};

/**
 * One text swapped for another everywhere in an observation: in its text (escaped as a JSON string when the answer
 * is JSON) and in its structured part. The swap must happen in the text.
 */
function swapEverywhere(theirs: Observed, from: string, to: string): Observed {
  const escaped = (t: string) => JSON.stringify(t).slice(1, -1);
  const swapJson = (t: string) => t.split(escaped(from)).join(escaped(to));
  const isJson = theirs.text.trimStart().startsWith("{");
  const text = isJson ? swapJson(theirs.text) : theirs.text.split(from).join(to);
  expect(text).not.toBe(theirs.text);
  return { ...theirs, text, extra: JSON.parse(swapJson(JSON.stringify(theirs.extra))) };
}

/**
 * D19: ondata 4ed87ef (#608) answers a 409 on datastore_search_sql whose reason names a missing column with the
 * column-quoting hint instead of the generic SQL hint. Everything else is ondata's.
 */
for (const caseId of ["datastore-sql-bad-column-md", "datastore-sql-bad-column-json"]) {
  DEVIATIONS[caseId] = {
    id: "D19",
    check(ours, theirs) {
      const generic = "→ The portal rejected the SQL (reason above). Check table and column names with `ckan_datastore_search` (limit 1), then fix the query.";
      const quoting = "→ Column names with capital letters, spaces or accents must be in double quotes: `SELECT \"Comune\", \"Luogo di nascita\" FROM \"<resource_id>\"`. Without quotes PostgreSQL lowercases them (`Comune` becomes `comune`) or breaks at the spaces. Get the exact names with `ckan_datastore_search` and `limit: 0`.";
      expect(ours).toEqual(swapEverywhere(theirs, generic, quoting));
    }
  };
}

/**
 * D31: ondata d7c90d6 (#654) and 6856a74 (#655), ported ahead of the baseline, add to the output of
 * ckan_package_show, ckan_list_resources and ckan_datastore_search: the license of the dataset and of each
 * resource, a note that resource URLs were not checked, and "No rows returned by this call" for an empty page of a
 * table that has rows. Our observation, with exactly these additions taken out, must be ondata's to the byte;
 * the additions themselves are checked by the ported tests (resource-license, explicit-absence).
 * The notes are ondata's words, written out here so that a change to ours fails.
 */
const EMPTY_RESULT_NOTE = "No data was found on this portal. Do not use information from other sources to supplement this result.";
const UNCHECKED_URLS_NOTE = "Resource URLs were not checked by this call. A 403 or 404 may come from the portal's download policy: it does not prove that the data is gone.";
function withoutD31(ours: Observed): Observed {
  const strip = (value: any): any => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const { license_declared, license_title, _note, resources, ...rest } = value;
    const out: any = { ...rest };
    // ckan_package_show had license_title before; ckan_list_resources gets it new, next to license_declared.
    if (license_title !== undefined && !("dataset_id" in value)) out.license_title = license_title;
    if (_note !== undefined && _note !== UNCHECKED_URLS_NOTE) out._note = _note;
    if (resources !== undefined) out.resources = Array.isArray(resources)
      ? resources.map(({ license, license_url, ...r }: any) => r)
      : resources;
    // Keep ondata's key order: put the remaining keys back where they were.
    return Object.fromEntries(Object.keys(value).filter((k) => k in out).map((k) => [k, out[k]]));
  };
  if (ours.text.trimStart().startsWith("{")) {
    // Re-serialized below, so our own text must be in the form ondata's is (indented, not cut to compact).
    expect(ours.text).toBe(JSON.stringify(JSON.parse(ours.text), null, 2));
    return { ...ours, text: JSON.stringify(strip(JSON.parse(ours.text)), null, 2), extra: strip(ours.extra) };
  }
  const resources = ours.text.indexOf("## Resources");
  const head = resources < 0 ? ours.text : ours.text.slice(0, resources);
  let tail = resources < 0 ? "" : ours.text.slice(resources);
  tail = tail.replace(/^- \*\*License\*\*: .*\n/gm, "");
  let text = (head + tail)
    .split(`> **Note**: ${UNCHECKED_URLS_NOTE}\n\n`).join("")
    .replace(/^\*\*Dataset License\*\*: .*\n/m, "")
    .replace(/^No rows returned by this call: (\d+) match\.\n\n/m, (_m, n: string) => {
      // The count is the table's total, as the header gives it.
      expect(head).toContain(`**Total Records**: ${n}\n`);
      return `No records found.\n\n> **Note**: ${EMPTY_RESULT_NOTE}\n`;
    });
  // The License column of ckan_list_resources, the fifth of six; cells escape their own `|`.
  text = text.replace(/^\|.*\|$/gm, (row) => {
    const cells = row.slice(2, -2).split(/(?<!\\) \| /);
    if (cells.length !== 6) return row;
    if (cells[0] === "Name") expect(cells[4]).toBe("License");
    return `| ${[...cells.slice(0, 4), cells[5]].join(" | ")} |`;
  });
  return { ...ours, text };
}
/**
 * D32: ondata 86f2c80 (#651), ported ahead of the baseline, gives the whole-table CSV link when the
 * table has rows past the ones returned: `full_table_csv_url` in JSON, a `**Whole table as CSV**`
 * line under `**Returned**` in Markdown. Removed here, after a check that it is the dump URL of the
 * case's own resource; nothing else may differ.
 */
const MILAN_DUMP = "https://dati.comune.milano.it/datastore/dump/7301d0f4-0394-41f6-ad91-5191dc4933a8";
function withoutD32(ours: Observed): Observed {
  if (ours.text.trimStart().startsWith("{")) {
    expect(ours.text).toBe(JSON.stringify(JSON.parse(ours.text), null, 2));
    const { full_table_csv_url, ...rest } = JSON.parse(ours.text);
    expect(full_table_csv_url).toBe(MILAN_DUMP);
    return { ...ours, text: JSON.stringify(rest, null, 2) };
  }
  const line = `**Whole table as CSV**: \`${MILAN_DUMP}\` (all rows, without the filters of this call; not checked: if it does not return CSV, page with \`offset\`)\n`;
  expect(ours.text.split(line)).toHaveLength(2);
  expect(ours.text).toContain(`records\n${line}\n`);
  return { ...ours, text: ours.text.replace(line, "") };
}
for (const caseId of ["datastore-search-json", "datastore-search-md", "datastore-search-filters-json", "datastore-search-filters-md", "datastore-search-columns-json"]) {
  DEVIATIONS[caseId] = {
    id: "D32",
    check(ours, theirs) {
      expect(withoutD32(ours)).toEqual(theirs);
    }
  };
}

for (const caseId of [
  "canada-show-json", "canada-show-md", "datastore-search-columns-md", "list-resources-italy-json", "list-resources-italy-md",
  "list-resources-json", "list-resources-md", "package-show-italy-json", "package-show-italy-md", "package-show-json",
  "package-show-md", "smoke-01"
]) {
  DEVIATIONS[caseId] = {
    id: "D31",
    check(ours, theirs) {
      // The recorded answer must miss what the port adds, or this case would not test the change.
      expect(ours.text).not.toBe(theirs.text);
      expect(withoutD31(ours)).toEqual(theirs);
    }
  };
}
/**
 * D33: ondata 6a195ea (#653), ported ahead of the baseline, reads its daily copy of the portal list first. The
 * recording has no such request: our side asks for it (the replay answers 599), falls back to the recorded
 * registry, and dates the list where ondata said "live registry".
 */
DEVIATIONS["find-portals"] = {
  id: "D33",
  misses: ["NOT RECORDED: GET https://raw.githubusercontent.com/ondata/ckan-mcp-server/main/data/ckan_portals.json"],
  check(ours, theirs) {
    const dated = /^(\*\*Source\*\*: \[datashades\.info\]\(https:\/\/datashades\.info\/portals\) — )portal list from \d{4}-\d{2}-\d{2} \((\d+) active portals\)$/m;
    expect(ours.text).toMatch(dated);
    const text = ours.text.replace(dated, (_m, head: string, n: string) => `${head}live registry of ${n} active portals`);
    const extra = ours.extra as { list_date?: unknown } | null;
    expect(extra?.list_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const { list_date: _date, ...rest } = extra as Record<string, unknown>;
    expect({ ...ours, text, extra: rest }).toEqual(theirs);
  }
};

// Both: the empty page of column discovery (D31) on a table with rows past it (D32).
DEVIATIONS["datastore-search-columns-md"] = {
  id: "D31, D32",
  check(ours, theirs) {
    expect(ours.text).not.toBe(theirs.text);
    expect(withoutD31(withoutD32(ours))).toEqual(theirs);
  }
};

/**
 * Tool list entries that differ from ondata's at 09e8cdc on purpose: each gives ondata's entry
 * with exactly the change of the ported upstream commit applied; the rest must still be equal.
 */
type ToolEntry = { description: string; inputSchema: { properties: Record<string, unknown> } };
function replaceOnce(text: string, from: string, to: string): string {
  expect(text.split(from)).toHaveLength(2);
  return text.replace(from, to);
}
const LIST_DEVIATIONS: Record<string, { id: string; expected(theirs: ToolEntry, all: Record<string, ToolEntry>): ToolEntry }> = {
  /**
   * D16: ondata 81fad15 (#600) gives ckan_find_portals `response_format`, the schema every other tool uses.
   * D33: ondata 6a195ea (#653) drops "live" and says that the list is refreshed daily.
   */
  ckan_find_portals: {
    id: "D16, D33",
    expected(theirs, all) {
      const responseFormat = all.ckan_tag_list.inputSchema.properties.response_format;
      expect(responseFormat).toBeDefined();
      const daily = replaceOnce(theirs.description,
        "Search the live datashades.info registry of ~950 CKAN portals worldwide.\n",
        "Search the datashades.info registry of ~950 CKAN portals worldwide. The list is refreshed daily; the answer gives its date.\n");
      return {
        ...theirs,
        description: replaceOnce(daily,
          "  - limit (number): Max results to return (default 10, max 50)\n",
          "  - limit (number): Max results to return (default 10, max 50)\n  - response_format ('markdown' | 'json'): Output format (default: 'markdown')\n"),
        inputSchema: { ...theirs.inputSchema, properties: { ...theirs.inputSchema.properties, response_format: responseFormat } }
      };
    }
  },
  /** D19: ondata 4ed87ef (#608) tells, in the `sql` argument, to double-quote column names with capitals, spaces or accents. */
  ckan_datastore_search_sql: {
    id: "D19",
    expected(theirs) {
      const sql = theirs.inputSchema.properties.sql as { description: string };
      const before = "must be double-quoted (e.g., SELECT * FROM \"abc-123\" LIMIT 10)";
      expect(sql.description.endsWith(before)).toBe(true);
      return {
        ...theirs,
        inputSchema: { ...theirs.inputSchema, properties: { ...theirs.inputSchema.properties, sql: {
          ...sql,
          description: sql.description + ". Column names with capitals, spaces or accents must be double-quoted too (SELECT \"Comune\" ...)"
        } } }
      };
    }
  },
  /** D28: ondata 34a867e (#641, GHSA-f8r8) states the length cap and the escape refusal for `query`. */
  sparql_query: {
    id: "D28",
    expected(theirs) {
      const query = theirs.inputSchema.properties.query as { description: string };
      expect(query.description).toBe("SPARQL SELECT query to execute");
      return {
        ...theirs,
        description: replaceOnce(theirs.description,
          "  - query (string): SPARQL SELECT query to execute\n",
          "  - query (string): SPARQL SELECT query to execute, at most 6000 characters (each run of blanks counts as one), without \\uXXXX escapes\n"),
        inputSchema: { ...theirs.inputSchema, properties: { ...theirs.inputSchema.properties, query: {
          ...query,
          description: "SPARQL SELECT query to execute (at most 6000 characters, counting each run of blanks as one; no \\uXXXX escapes)"
        } } }
      };
    }
  },
  /**
   * D17: ondata bbb4a26 (#603) lets ckan_datastore_search take `q` as a string or { column: word }.
   * D32: ondata 86f2c80 (#651) tells of the whole-table CSV link.
   */
  ckan_datastore_search: {
    id: "D17, D32",
    expected(theirs) {
      const csv = replaceOnce(theirs.description,
        "to avoid guessing column names and getting HTTP 400 errors.\n\n",
        "to avoid guessing column names and getting HTTP 400 errors.\n\nWhen more rows exist than returned, the response gives the URL of the whole table as CSV\n(full_table_csv_url in JSON). If you need all rows, download that file instead of paging:\nit ignores the filters of the call.\n\n");
      return {
        ...theirs,
        description: replaceOnce(csv,
          "  - q (string): Full-text search query (optional)\n",
          "  - q (string | object): Full-text search (optional). A string searches all fields; an object such as { \"column\": \"word\" } searches only that column. Some portals refuse whole-table full-text search on large tables but accept the column form\n"),
        inputSchema: { ...theirs.inputSchema, properties: { ...theirs.inputSchema.properties, q: {
          anyOf: [{ type: "string" }, { type: "object", additionalProperties: { type: "string" } }],
          description: "Full-text search: a string searches all fields; an object { \"column\": \"word\" } searches only that column (accepted by some portals that refuse full-text search on large tables)"
        } } }
      };
    }
  }
};

describe.runIf(ondataAvailable() && recordings.length > 0)("parity with ondata/ckan-mcp-server 09e8cdc", () => {
  describe("ondata replays its own recording exactly (harness determinism)", () => {
    for (const rec of recordings) {
      it(rec.case.id, async () => {
        expect(rec.ondata).toBe(ONDATA_COMMIT);
        vi.resetModules(); // fresh module state per case, as when recording
        const ondata = await ondataClient();
        ondata.setDnsResolver(async () => [{ address: "93.184.216.34", family: 4 }]);
        ondata.resetState();
        try {
          const { output, misses } = await replay(rec, ondata);
          expect(misses).toEqual([]);
          expect(output).toEqual(rec.output);
        } finally {
          ondata.setDnsResolver(null);
        }
      });
    }
  });

  // What a client is told before it calls anything: names, titles, descriptions, argument
  // schemas (as JSON Schema), annotations, MIME types. Every entry we register must equal
  // ondata's, and since the port is complete, nothing of ondata's may be missing.
  for (const list of ["listTools", "listPrompts", "listResourceTemplates"] as const) {
    it(`${list}: the same entries as ondata, each described identically`, async () => {
      vi.resetModules();
      const theirs = await (await ondataClient())[list]();
      vi.resetModules();
      const ours = await (await ourClient())[list]();
      expect(Object.keys(ours).sort()).toEqual(Object.keys(theirs).sort());
      for (const [name, entry] of Object.entries(ours)) {
        const deviation = list === "listTools" ? LIST_DEVIATIONS[name] : undefined;
        const expected = deviation ? deviation.expected(theirs[name] as ToolEntry, theirs as Record<string, ToolEntry>) : theirs[name];
        expect({ name, entry }).toEqual({ name, entry: expected });
      }
    });
  }

  describe("our CKAN profile gives the same observation", () => {
    for (const rec of recordings) {
      (implemented(rec.case) ? it : it.todo)(rec.case.id, async () => {
        expect(rec.ondata).toBe(ONDATA_COMMIT);
        vi.resetModules();
        const ours = await ourClient();
        const { output, misses, keys } = await replay(rec, ours, withoutIncludePrivateFalse(rec.exchanges));
        const deviation = DEVIATIONS[rec.case.id];
        if (deviation?.sendsNothing) expect(keys).toEqual([]);
        else expect(misses).toEqual(deviation?.misses ?? []);
        if (deviation) deviation.check(output, rec.output);
        else expect(output).toEqual(rec.output);
      });
    }
  });

  describe("ondata's Node path (axios, the npm package) gives the observation its fetch path recorded", () => {
    for (const rec of recordings) {
      it(rec.case.id, async () => {
        vi.resetModules();
        const nodeMisses: string[] = [];
        const ondata = await ondataNodeClient({ current: rec.exchanges }, nodeMisses);
        ondata.setDnsResolver(async () => [{ address: "93.184.216.34", family: 4 }]);
        ondata.resetState();
        try {
          // Calls that bypass axios (safeFetch: SPARQL, quality, discovery) still read `fetch`;
          // what neither the adapter nor fetch consumed is a request the Node path did not make.
          const { output, sent, keys } = await replay(rec, ondata);
          const unused = unusedExchanges(rec.exchanges.filter((e) => !ondata.used.has(e)), keys);
          expect([...nodeMisses, ...sent, ...unused]).toEqual([]);
          expect(output).toEqual(rec.output);
        } finally {
          ondata.setDnsResolver(null);
        }
      });
    }
  });
});

