/**
 * Generic SPARQL query tool for any public HTTPS SPARQL endpoint
 *
 * Ported from ondata/ckan-mcp-server src/tools/sparql.ts at 09e8cdc (MIT, see NOTICE.md), with ondata's
 * fix 3369eac (#593, 2026-11-12) ported ahead of the baseline: a `#` inside an IRI or string is not a
 * comment, a failed query carries the endpoint's own reason, a timeout says so (docs/test-parity.md, D14);
 * and with 55e6f57 (#616) and 7c327d3 (#633): an 8 MiB answer cap, cells kept on their line, the standard
 * status phrase (D18); and with b112658 (#639, GHSA-2j83): the query is parsed and only a single SELECT
 * is accepted (D26); and with 34a867e (#641, GHSA-f8r8): the parse reads a shortened copy, bounded in
 * length (D28).
 */

import { z } from "zod";
import { Parser as SparqlParser } from "@traqula/parser-sparql-1-1";
import type { EngineContext } from "@ondata-extended/profile-contract";
import { formatError, sanitizeInline, ResponseTooLargeError } from "@ondata-extended/core";
import { ResponseFormatSchema, ResponseFormat, defineTool } from "../types.js";
import { getSparqlConfig } from "../utils/portal-config.js";
import { fetchAsResponse } from "../utils/fetch.js";
import { httpStatusPhrase } from "../utils/http.js";

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 1000;
const TIMEOUT_MS = 15000;
const ERROR_HEAD_BYTES = 4 * 1024;
const MAX_REASON_LENGTH = 300;
/**
 * Most a SPARQL answer may weigh, decoded (ondata 55e6f57, #616, GHSA-3x8h). The endpoint is
 * caller-chosen and may ignore LIMIT; output is cut at the character limit anyway, so more than
 * this is never shown. Kept well under the core's cap: parsed JSON takes several times its size
 * in memory, and a Workers isolate has 128 MB.
 */
export const SPARQL_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

interface SparqlBinding {
  type: string;
  value: string;
  datatype?: string;
  "xml:lang"?: string;
}

interface SparqlResults {
  head: { vars: string[] };
  results: { bindings: Record<string, SparqlBinding>[] };
}

/** How many undeclared prefixes a query may use (see parseSparql). */
const MAX_UNDECLARED_PREFIXES = 32;

/**
 * Longest text the SELECT check parses, after blank runs are shortened. Parse time grows
 * faster than the length of the text; real queries seen by the hosted server are at most
 * about 3,200 characters.
 */
export const SPARQL_MAX_PARSE_LENGTH = 6000;

/** SPARQL codepoint escapes, which the parser expands before reading the query. */
const CODEPOINT_ESCAPE = /\\u[0-9a-fA-F]{4}|\\U[0-9a-fA-F]{8}/;

/**
 * The text the SELECT check hands to the parser, which keeps its cost bounded. Each run of
 * blanks becomes one character: a newline if the run holds a line break (a lone `\r` too,
 * since it ends a comment), a space otherwise. That changes no token and no query form,
 * only the content of literals. Codepoint escapes are refused, since they would become
 * blanks after this step; so is a result over SPARQL_MAX_PARSE_LENGTH. The caller's query,
 * not this text, is what gets sent.
 */
export function sparqlParseInput(query: string): string {
  if (CODEPOINT_ESCAPE.test(query)) {
    throw new Error(
      "Only SELECT queries are supported, and this query uses a codepoint escape (\\uXXXX or \\UXXXXXXXX): write the character itself instead."
    );
  }
  const shortened = query.replace(/[\t\n\r ]+/g, (run) => (/[\n\r]/.test(run) ? "\n" : " "));
  if (shortened.length > SPARQL_MAX_PARSE_LENGTH) {
    throw new Error(
      `Only SELECT queries of at most ${SPARQL_MAX_PARSE_LENGTH} characters are supported (counting each run of blanks as one); this one has ${shortened.length}.`
    );
  }
  return shortened;
}

type ParsedSparql = ReturnType<SparqlParser["parse"]>;

/** Building the parser takes tens of milliseconds, parsing a few: build it once, on first use. */
let sparqlParser: SparqlParser | undefined;

/**
 * Parses a query with Traqula. Public endpoints predefine prefixes (Wikidata's wd:,
 * Virtuoso's bif:) that queries use without declaring them; each one the parser reports
 * as unknown is declared with a placeholder IRI and the parse is retried. Only the shape
 * of the request matters here, never the IRIs.
 */
function parseSparql(query: string): ParsedSparql {
  sparqlParser ??= new SparqlParser();
  const prefixes: Record<string, string> = {};
  for (;;) {
    try {
      return sparqlParser.parse(query, { prefixes, skipValidation: true });
    } catch (error) {
      const unknown = error instanceof Error ? /^Unknown prefix: (\S*)/.exec(error.message) : null;
      if (!unknown || unknown[1] in prefixes || Object.keys(prefixes).length >= MAX_UNDECLARED_PREFIXES) {
        throw error;
      }
      prefixes[unknown[1]] = `urn:x-undeclared-prefix:${unknown[1]}:`;
    }
  }
}

/**
 * Validates that the query is a single SELECT query, by parsing it (GHSA-2j83).
 * Throws on anything else: CONSTRUCT, ASK, DESCRIBE, any SPARQL Update (also one whose
 * WHERE holds a SELECT subquery), and text that does not parse as SPARQL 1.1.
 */
export function validateSelectQuery(query: string): void {
  const input = sparqlParseInput(query);
  let parsed: ParsedSparql;
  try {
    parsed = parseSparql(input);
  } catch (error) {
    const detail = error instanceof Error ? error.message.split("\n").slice(0, 3).join(" ") : String(error);
    throw new Error(
      `Only SELECT queries are supported, and this query is not valid SPARQL 1.1: ${detail}`,
      { cause: error }
    );
  }
  if (parsed.type !== "query" || parsed.subType !== "select") {
    throw new Error(
      "Only SELECT queries are supported (not CONSTRUCT, ASK, DESCRIBE, or write operations)."
    );
  }
}

/**
 * Appends LIMIT to query if not already present (case-insensitive check).
 */
export function injectLimit(query: string, limit: number): string {
  if (/\bLIMIT\b/i.test(query)) return query;
  return `${query.trimEnd()}\nLIMIT ${limit}`;
}

export async function querySparqlEndpoint(ctx: EngineContext, endpointUrl: string, query: string): Promise<SparqlResults> {
  // ondata: validateServerUrl, then https only, then the DNS check (the core's request makes
  // that check on the first hop, D5)
  ctx.http.validateUrl(endpointUrl, { allowPrivateHosts: true });
  const url = new URL(endpointUrl);
  if (url.protocol !== "https:") {
    throw new Error("Only HTTPS endpoints are allowed");
  }

  const sparqlConfig = getSparqlConfig(endpointUrl);
  const method = sparqlConfig?.method ?? "POST";

  const commonHeaders = {
    "Accept": "application/sparql-results+json"
  };
  // ondata ran one 15 s timer across the POST and its GET fallback; here each request has 15 s (D11)
  const opts = { timeoutMs: TIMEOUT_MS, userAgent: { fixed: "Mozilla/5.0 (compatible; CKAN-MCP-Server/1.0)" }, httpsOnly: true, timeoutStyle: "controller" as const, checksDnsFirst: true, errorBodyPrefixBytes: ERROR_HEAD_BYTES, maxResponseBytes: SPARQL_MAX_RESPONSE_BYTES };

  try {
    let response: Response;
    if (method === "GET") {
      const getUrl = new URL(endpointUrl);
      getUrl.searchParams.set("query", query);
      response = await fetchAsResponse(ctx, getUrl.toString(), {
        method: "GET",
        headers: commonHeaders
      }, opts);
    } else {
      response = await fetchAsResponse(ctx, endpointUrl, {
        method: "POST",
        headers: { ...commonHeaders, "Content-Type": "application/sparql-query; charset=utf-8" },
        body: query
      }, opts);
      // Fallback to GET if POST is rejected
      if (response.status === 403 || response.status === 405) {
        const getUrl = new URL(endpointUrl);
        getUrl.searchParams.set("query", query);
        response = await fetchAsResponse(ctx, getUrl.toString(), {
          method: "GET",
          headers: commonHeaders
        }, opts);
      }
    }

    if (!response.ok) {
      const reason = await readErrorReason(response);
      throw new Error(
        `SPARQL endpoint error (${response.status}): ${httpStatusPhrase(response.status)}${reason ? `: ${reason}` : ""}`
      );
    }

    return (await response.json()) as SparqlResults;
  } catch (error) {
    // ondata's text when the answer was found to be over 8 MiB, as ondata would refuse it; a body stopped by a lower
    // cap of the deployment's before reaching 8 MiB keeps the core's message, which does not name 8 MiB.
    if (error instanceof ResponseTooLargeError && error.bytes > SPARQL_MAX_RESPONSE_BYTES) {
      throw new Error(`SPARQL response too large (over ${SPARQL_MAX_RESPONSE_BYTES} bytes). Add a LIMIT or select fewer variables.`, { cause: error });
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(
        `The endpoint did not answer within ${TIMEOUT_MS / 1000} seconds (timeout). Simplify the query (fewer VALUES, a LIMIT, no OPTIONAL over large sets) or retry later.`,
        { cause: error }
      );
    }
    throw error;
  }
}

/**
 * The endpoint's own explanation of a failed query, as one short line (ondata 3369eac). Wikidata
 * answers a parse error with an echo of the (possibly multiline) query and a Java stack trace;
 * Virtuoso puts the message first. HTML pages (gateways, proxies) carry nothing useful and are left
 * out. The core reads only the first 4 KB of an error body (`errorBodyPrefixBytes`), as ondata's
 * readHead does: the rest is never downloaded, and a body that stalls gives what had arrived by the
 * deadline, so no timer is needed here (D14).
 */
async function readErrorReason(response: Response): Promise<string> {
  try {
    if (/html/i.test(response.headers.get("content-type") ?? "")) return "";
    // Already cut to ERROR_HEAD_BYTES by the core; cutting the re-encoded text again could split a character.
    const text = await response.text();
    if (!text || /^\s*</.test(text)) return "";
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    // Wikidata echoes the query first, one line per query line, then the exception.
    const line = lines[0]?.startsWith("SPARQL-QUERY:")
      ? lines.find(l => /^[\w$.]+(?:Exception|Error): /.test(l))
      : lines[0];
    if (!line) return "";
    const reason = line
      .replace(/^(?:[\w$.]+(?:Exception|Error): )+/, "")
      .replace(/[\u0000-\u001f\u007f]/g, "");
    return reason.length > MAX_REASON_LENGTH ? `${reason.slice(0, MAX_REASON_LENGTH)}…` : reason;
  } catch {
    return "";
  }
}

export function formatSparqlMarkdown(data: SparqlResults, endpointUrl: string): string {
  const vars = data.head.vars;
  const bindings = data.results.bindings;

  let md = `# SPARQL Query Results\n\n`;
  md += `**Endpoint**: ${endpointUrl}\n`;
  md += `**Rows**: ${bindings.length}\n\n`;

  if (bindings.length === 0) {
    return md + "_No results_\n";
  }

  // Table header
  md += `| ${vars.map(sanitizeInline).join(" | ")} |\n`;
  md += `| ${vars.map(() => "---").join(" | ")} |\n`;

  // Table rows
  for (const row of bindings) {
    const cells = vars.map(v => {
      return sanitizeInline(row[v]?.value ?? "");
    });
    md += `| ${cells.join(" | ")} |\n`;
  }

  return md;
}

export function formatSparqlJson(data: SparqlResults): { count: number; columns: string[]; rows: Record<string, string>[] } {
  const vars = data.head.vars;
  const rows = data.results.bindings.map(row => {
    const obj: Record<string, string> = {};
    for (const v of vars) {
      obj[v] = row[v]?.value ?? "";
    }
    return obj;
  });
  return { count: rows.length, columns: vars, rows };
}

export const sparqlQuery = defineTool({
  name: "sparql_query",
  // ondata's name, without the profile prefix
  shared: true,
  title: "SPARQL Query",
  description: `Execute a SPARQL SELECT query against any public HTTPS SPARQL endpoint.

Useful for querying open data portals and knowledge graphs that expose SPARQL endpoints, including:
- data.europa.eu (European open data portal)
- publications.europa.eu (EU Publications Office)
- DBpedia, Wikidata
- Any DCAT-AP compliant data catalog

Only HTTPS endpoints are allowed. Queries timeout after 15 seconds.
Only SELECT queries are supported (read-only).

If the query does not contain a LIMIT clause, one is injected automatically (default: ${DEFAULT_LIMIT}, max: ${MAX_LIMIT}).

Args:
  - endpoint_url (string): HTTPS URL of the SPARQL endpoint
  - query (string): SPARQL SELECT query to execute, at most ${SPARQL_MAX_PARSE_LENGTH} characters (each run of blanks counts as one), without \\uXXXX escapes
  - limit (number): Max rows to return (default: ${DEFAULT_LIMIT}). Ignored if query already contains LIMIT.
  - response_format ('markdown' | 'json'): Output format

Examples:
  - Count Italian HVD datasets by publisher on data.europa.eu
  - Query Wikidata for entities related to a dataset topic
  - Explore EU controlled vocabularies on publications.europa.eu

Typical workflow: sparql_query (explore schema) → sparql_query (targeted query) → ckan_package_search (get dataset details)`,
  inputSchema: {
    endpoint_url: z.string().url().describe("HTTPS URL of the SPARQL endpoint"),
    query: z.string().min(1).describe(`SPARQL SELECT query to execute (at most ${SPARQL_MAX_PARSE_LENGTH} characters, counting each run of blanks as one; no \\uXXXX escapes)`),
    limit: z.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT)
      .describe(`Max rows to return (default: ${DEFAULT_LIMIT}, max: ${MAX_LIMIT}). Injected as SPARQL LIMIT if not already present in query.`),
    response_format: ResponseFormatSchema
  },
  strictInput: true,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true
  },
  async handler(params, ctx) {
    try {
      validateSelectQuery(params.query);
      const limitedQuery = injectLimit(params.query, params.limit);
      const data = await querySparqlEndpoint(ctx, params.endpoint_url, limitedQuery);

      if (params.response_format === ResponseFormat.JSON) {
        const result = formatSparqlJson(data);
        return ctx.output.json(result);
      }

      return {
        content: [{ type: "text", text: ctx.output.truncateText(formatSparqlMarkdown(data, params.endpoint_url)) }]
      };
    } catch (error) {
      const message = `SPARQL query failed:\n${error instanceof Error ? error.message : String(error)}`;
      return {
        content: [{
          type: "text",
          text: formatError(message, params.response_format === ResponseFormat.JSON)
        }],
        isError: true
      };
    }
  }
});

export const SPARQL_TOOLS = [sparqlQuery];
