/**
 * The CKAN request layer: `makeCkanRequest` and its errors.
 *
 * Ported from ondata/ckan-mcp-server src/utils/http.ts at 09e8cdc (MIT, see NOTICE.md). The
 * error classes, `extractCkanErrorMessage`, `httpError` and `formatCkanError` are ondata's,
 * unchanged, plus the `datastore_search` 409 hint of ondata bbb4a26 (#603, D17), the `"col"::float`
 * wording of 3369eac (D14), the standard status phrase of 7c327d3 (#633, `httpStatusPhrase`, D18), and of D19:
 * the hints of 4ed87ef (#608), 0dc8ce9 (#622), 17196f1 (#623) and dbe5bc2 (#629, `SQL_FUNCTION_REWRITES`),
 * `CkanNotApiError` and `describeNonCkanBody` of f6df426 (#624, #625), and `stripApiPath` of fead8c9 (#617); and
 * `CKAN_AUDIT_LOG` of 63deb9b (#606, D20); and the 429, `package_show` 403 and SQL alias hints of bae0228 (#649,
 * D30), whose rate-limit sentence is added in `ckanRequestError`; and the separate cache key for POST of be308a2 (#656,
 * D32).
 * As ondata's decoder, the body is trimmed before it is parsed. `makeCkanRequest` keeps ondata's fetch path (the one its Worker runs: identity
 * encoding, browser User-Agent with one honest retry for an Anubis page, 30 s timeout covering
 * the body, five redirect hops, result cache with ondata's TTL table) but sends through the
 * core HTTP client, which owns the SSRF guards, size caps, rate limit and Anubis retry.
 * Differences from ondata, all in docs/test-parity.md: the axios path (Node) is gone, so Node
 * users get the fetch path's request headers; an unknown host reads "Server not found" as on
 * ondata's Node path.
 */

import type { EngineContext } from "@ondata-extended/profile-contract";
import { RateLimitError, ResponseTooLargeError, TransportError } from "@ondata-extended/core";
import { getPortalApiUrlForHostname, getPortalApiPath, getPortalMigration, stripApiPath } from "./portal-config.js";

export interface MakeCkanRequestOptions {
  cache?: boolean;
  rateLimit?: boolean;
  /** Send the params as a JSON body. For portals that lose a parameter on GET. */
  post?: boolean;
}

export class CkanApiError extends Error {
  readonly status: number | undefined;
  readonly action: string;
  /** The portal the request went to, as the caller wrote it: lets the hint know its origin. */
  readonly serverUrl: string | undefined;
  /** The reason CKAN itself gave, when the portal answered with a CKAN error body. */
  readonly ckanReason: string | undefined;
  constructor(message: string, status: number | undefined, action: string, serverUrl?: string, ckanReason?: string) {
    super(message);
    this.name = 'CkanApiError';
    this.status = status;
    this.action = action;
    this.serverUrl = serverUrl;
    this.ckanReason = ckanReason;
  }
}

/**
 * A 200 answer that is not a CKAN envelope (no `success` field): an HTML page, a WAF
 * challenge, a site's catch-all route. Usually a wrong `server_url`, not an unsupported
 * action (dati.comune.messina.it answers a SafeLine page on any wrong path).
 */
export class CkanNotApiError extends CkanApiError {
  constructor(message: string, action: string, serverUrl?: string) {
    super(message, undefined, action, serverUrl);
    this.name = 'CkanNotApiError';
  }
}

/**
 * What kind of answer a body is when it is not a CKAN envelope, or null when it is one.
 * Names only the kind, never the content (GHSA-6f9w).
 */
export function describeNonCkanBody(body: unknown): string | null {
  if (body !== null && typeof body === 'object' && 'success' in body) return null;
  if (body === null || body === undefined || body === '') return 'an empty answer';
  if (typeof body === 'string') return /^\s*</.test(body) ? 'an HTML page' : 'a non-JSON answer';
  return 'JSON that is not a CKAN response';
}

/**
 * Rewrites for SQL functions CKAN portals commonly refuse in `datastore_search_sql`
 * (403 "Not authorized to call function X"). Each rewrite was checked on
 * donnees.montreal.ca on 2026-12-10, where the function is refused and the rewrite runs.
 * The allowed list is per portal, so these are likely fixes, not guaranteed ones.
 * `FILTER` is a clause, but CKAN names it as a function.
 */
const SQL_FUNCTION_REWRITES: Record<string, string> = {
  filter: 'Instead of `COUNT(*) FILTER (WHERE cond)` write `COUNT(CASE WHEN cond THEN 1 END)`.',
  nullif: 'Instead of `NULLIF(a, b)` write `CASE WHEN a = b THEN NULL ELSE a END`.',
  coalesce: 'Instead of `COALESCE(a, b)` write `CASE WHEN a IS NULL THEN b ELSE a END`.',
  cast: 'Instead of `CAST(x AS float)` write `x::float`: the `::` operator is not a function call.',
  trim: 'Instead of `TRIM(x)` write `btrim(x)`.',
  extract: 'Instead of `EXTRACT(year FROM d)` write `date_part(\'year\', d)`.',
};

const MAX_CKAN_REASON_LENGTH = 300;

/**
 * The reason CKAN gives for a failed action: `error.message`, or for a validation error
 * (which has none) its fields, `query: column "x" does not exist`. One line, capped,
 * with a notice of how many characters were omitted.
 *
 * Only a CKAN error body counts — an object with `success: false` and an `error` — so a
 * firewall page or any other upstream content is never echoed (GHSA-6f9w).
 */
export function extractCkanErrorMessage(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const { success, error } = body as { success?: unknown; error?: unknown };
  if (success !== false || error === undefined || error === null) return null;

  let text: string;
  if (typeof error === 'string') {
    text = error;
  } else if (typeof error === 'object') {
    const fields = error as Record<string, unknown>;
    if (typeof fields.message === 'string') {
      text = fields.message;
    } else {
      text = Object.entries(fields)
        .filter(([key]) => key !== '__type')
        .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join('; ') : typeof value === 'string' ? value : JSON.stringify(value)}`)
        .join('; ');
    }
  } else {
    return null;
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (text.length <= MAX_CKAN_REASON_LENGTH) return text;
  // Say what was cut: the full reason is only in the portal's own API answer.
  return `${text.slice(0, MAX_CKAN_REASON_LENGTH)}… [${text.length - MAX_CKAN_REASON_LENGTH} more characters from the portal omitted]`;
}

/**
 * Standard phrases for the statuses a portal or endpoint can answer with (RFC 9110, RFC 6585, RFC 7725),
 * ondata's list (7c327d3, #633). Kept apart from the core's `reasonPhrase`, which names a few more
 * statuses (423-425, 507, 508) where ondata says "Unknown error".
 */
const HTTP_STATUS_PHRASES: Record<number, string> = {
  300: "Multiple Choices",
  301: "Moved Permanently",
  302: "Found",
  303: "See Other",
  304: "Not Modified",
  307: "Temporary Redirect",
  308: "Permanent Redirect",
  400: "Bad Request",
  401: "Unauthorized",
  402: "Payment Required",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  406: "Not Acceptable",
  407: "Proxy Authentication Required",
  408: "Request Timeout",
  409: "Conflict",
  410: "Gone",
  411: "Length Required",
  412: "Precondition Failed",
  413: "Content Too Large",
  414: "URI Too Long",
  415: "Unsupported Media Type",
  416: "Range Not Satisfiable",
  417: "Expectation Failed",
  421: "Misdirected Request",
  422: "Unprocessable Content",
  426: "Upgrade Required",
  428: "Precondition Required",
  429: "Too Many Requests",
  431: "Request Header Fields Too Large",
  451: "Unavailable For Legal Reasons",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
  505: "HTTP Version Not Supported",
  511: "Network Authentication Required",
};

/**
 * The standard phrase for a status, for error messages. `statusText` is never quoted: over
 * HTTP/1.1 it is free text of any length, chosen by the server that answers.
 */
export function httpStatusPhrase(status: number): string {
  return HTTP_STATUS_PHRASES[status] ?? "Unknown error";
}

/** Build the error for a non-2xx answer, quoting CKAN's own reason when it gave one. */
function httpError(status: number, body: unknown, action: string, serverUrl: string): CkanApiError | CkanTransportError {
  // Cloudflare answers these itself when it cannot reach the origin, so `fetch` does not
  // throw and the status text is empty or "<none>" (#560). The portal was never reached.
  if ((status >= 520 && status <= 527) || status === 530) {
    return new CkanTransportError(`Network error: Cloudflare could not reach the portal (HTTP ${status})`, serverUrl);
  }
  // CKAN answers an unknown action with a bare JSON string, translated up to the colon. Only
  // the fact is kept and the name is ours: an arbitrary body is never reflected (GHSA-6f9w).
  const reason = extractCkanErrorMessage(body)
    ?? (typeof body === 'string' && body.endsWith(`Action name not known: ${action}`) ? `Action name not known: ${action}` : undefined);
  return new CkanApiError(`CKAN API error (${status}): ${reason ?? httpStatusPhrase(status)}`, status, action, serverUrl, reason);
}

/**
 * A request that never reached CKAN: DNS, socket, or our own 30s timeout.
 *
 * Deliberately not a `CkanApiError`: nothing answered, so there is no status and no
 * upstream message to quote. `formatCkanError` still turns it into a hint, because
 * "Request timeout connecting to X" alone does not tell an LLM whether to retry.
 */
export class CkanTransportError extends Error {
  /** The portal the request went to, as the caller wrote it. */
  readonly serverUrl: string | undefined;

  constructor(message: string, serverUrl?: string) {
    super(message);
    this.name = 'CkanTransportError';
    this.serverUrl = serverUrl;
  }
}

export function formatCkanError(error: unknown, _toolName: string): string {
  if (error instanceof CkanTransportError) {
    const migration = error.serverUrl ? getPortalMigration(error.serverUrl) : null;
    if (migration) {
      return `${error.message}\n→ ${migration.notice} See ${migration.docs_url}`;
    }
    // The request never arrived, so retrying is the first thing to try and the
    // status tool is how the caller finds out whether the portal is up at all. Its
    // own answer can be served from the cache for an hour (see `getTtlForAction`),
    // which is a deliberate TTL rather than an oversight, so the hint says so
    // instead of promising a live check.
    return `${error.message}\n→ Portal unreachable. Retry later, or call \`ckan_status_show\` to check portal health (its answer can come from the cache for up to an hour).`;
  }
  if (!(error instanceof CkanApiError)) {
    return error instanceof Error ? error.message : String(error);
  }
  const { status, action, message, serverUrl } = error;

  // A portal that left CKAN answers every CKAN request the same way — catalog.data.gov
  // returns a bare 404 — so no status-based hint can be right for it. Say what happened
  // and where the data went, whatever the status.
  const migration = serverUrl ? getPortalMigration(serverUrl) : null;
  if (migration) {
    return `${message}\n→ ${migration.notice} See ${migration.docs_url}`;
  }

  // SQL access is optional in CKAN and many portals disable it, answering 404 or 400 on
  // the endpoint itself. The resource_id is usually fine, so pointing at
  // `ckan_package_show` sends the caller round a loop that ends on the same answer.
  const noSqlEndpoint = '→ This portal does not expose the SQL endpoint (optional in CKAN, often disabled). Use `ckan_datastore_search` with `filters`/`sort` instead; the resource_id is probably fine.';
  const actionUnknown = error.ckanReason === `Action name not known: ${action}`;

  let hint = '';
  if (error instanceof CkanNotApiError) {
    hint = '→ Check `server_url` against the portal\'s API documentation. The CKAN API may be under a different path, or the portal may use another platform or block automated clients.';
  } else if (status === 404) {
    if (action === 'datastore_search_sql') {
      hint = noSqlEndpoint;
    } else if (action.startsWith('datastore_search')) {
      hint = '→ Get a valid resource_id first: call `ckan_package_show` on a dataset, then pick a resource where `datastore_active` is true.';
    } else if (action === 'package_search') {
      // A catalogue search, not a lookup by ID: a 404 means the endpoint wasn't found at
      // this address, not that a dataset is missing (and not proof the portal isn't CKAN).
      hint = '→ The CKAN search endpoint was not found at this address. Check `server_url` against the portal\'s API documentation. The CKAN API may be under a different path, or the portal may use another platform.';
    } else if (action === 'package_show') {
      hint = '→ Use `ckan_package_search` to find a valid dataset name or ID.';
    } else if (action === 'organization_show') {
      hint = '→ Use `ckan_organization_list` or `ckan_organization_search` to discover valid organization names.';
    } else if (action === 'group_show') {
      hint = '→ Use `ckan_group_list` or `ckan_group_search` to discover valid group names.';
    }
  } else if (status === 400 && actionUnknown && action === 'datastore_search_sql') {
    hint = noSqlEndpoint;
  } else if (status === 400 && actionUnknown && action === 'datastore_search') {
    hint = '→ This portal has no DataStore, so its tables cannot be queried here. Download the resource through its URL instead (`ckan_package_show` lists them).';
  } else if (status === 400) {
    if (action === 'datastore_search_sql') {
      hint = '→ Invalid SQL syntax or unknown column — check column names with `ckan_datastore_search` before writing SQL.';
    } else if (action.startsWith('datastore_search')) {
      hint = '→ Bad request — likely an invalid field name or filter syntax; check column names with a `SELECT *` query first.';
    }
  } else if (status === 403) {
    if (!error.ckanReason) {
      // No CKAN body: a firewall or bot-protection page (data.forest.go.th answers
      // "Just a moment...", gudang.lokadata.id "Permintaan Ditolak") refused the client.
      hint = '→ The portal\'s firewall or bot protection refused the request (no CKAN answer). It is not a parameter problem and retrying will not help; the portal may be usable only from a browser.';
    } else if (action === 'datastore_search_sql') {
      // CKAN allows a fixed list of SQL functions and no system tables.
      const refused = /call function (\w+)/i.exec(error.ckanReason)?.[1]?.toLowerCase();
      // Own keys only: a name such as `constructor` would read an inherited property.
      const rewrite = refused && Object.hasOwn(SQL_FUNCTION_REWRITES, refused) ? SQL_FUNCTION_REWRITES[refused] : undefined;
      hint = '→ This SQL uses something not permitted on this portal (CKAN accepts a limited list of functions and no system tables such as information_schema). ' +
        (rewrite
          ? `${rewrite} `
          : 'Rewrite the query without it, or use `ckan_datastore_search`. For a type conversion write `"col"::float` instead of `CAST(...)`. ') +
        'Test one query before sending several: they fail the same way.';
    } else if (action === 'package_show') {
      hint = '→ This dataset is not public on this portal: retrying will not help. If the id comes from another portal, read it there.';
    }
  } else if (status === 429) {
    hint = '→ The portal is limiting requests. Wait before retrying, then send calls one at a time, not in parallel.';
  } else if (status === 409 && action === 'datastore_search_sql' && /UndefinedColumn|column "[^"]*" does not exist|SyntaxError|syntax error/i.test(error.ckanReason ?? '')) {
    // Most of these are unquoted column names: PostgreSQL lowercases `Comune` to `comune`
    // and splits `Luogo di nascita` at the spaces (Worker telemetry, 2026-11-19).
    hint = '→ Column names with capital letters, spaces or accents must be in double quotes: `SELECT "Comune", "Luogo di nascita" FROM "<resource_id>"`. Without quotes PostgreSQL lowercases them (`Comune` becomes `comune`) or breaks at the spaces. Get the exact names with `ckan_datastore_search` and `limit: 0`.';
    // An alias without AS on a PostgreSQL keyword gives the same syntax error as an unquoted column.
    if (/SyntaxError|syntax error/i.test(error.ckanReason ?? '')) {
      hint += ' Write aliases with `AS` (`COUNT(*) AS n`): without it, words such as `rows` or `names` are a syntax error.';
    }
  } else if (status === 409 && action === 'datastore_search_sql') {
    hint = '→ The portal rejected the SQL (reason above). Check table and column names with `ckan_datastore_search` (limit 1), then fix the query.';
  } else if (status === 409 && action === 'datastore_search' && /full text search is not supported/i.test(error.ckanReason ?? '')) {
    // ckanext-canada (open.canada.ca) refuses a plain-string q on tables over its row limit;
    // a column-scoped q is not affected.
    // The SQL action is optional in CKAN and off by default; this answer doesn't say whether
    // the portal has it (open.canada.ca doesn't), so SQL is offered only as a maybe.
    hint = '→ This portal refuses full-text search over the whole table on large tables. Search one column with `q: {"column":"word"}`. Use `limit: 0` to find column names, or `filters` for exact matches. If the portal exposes `ckan_datastore_search_sql`, you can also use `WHERE "column" ILIKE \'%word%\'`.';
  } else if (status === 409 || status === 422) {
    hint = '→ Portal rejected the request — parameters may conflict; simplify filters and retry.';
  } else if (status === 503 || status === 502 || status === 504) {
    hint = '→ Portal temporarily unavailable — retry in a few seconds, or call `ckan_status_show` to check portal health (cached up to an hour).';
  } else if (status === 500) {
    hint = '→ Portal internal error — try a different portal or retry later, and call `ckan_status_show` to check portal health (cached up to an hour).';
  } else if (status === undefined) {
    hint = '→ The portal may not support this action, or the endpoint is unavailable.';
  }
  return hint ? `${message}\n${hint}` : message;
}


const TTL_METADATA = new Set([
  "package_search",
  "package_show",
  "current_package_list_with_resources",
  "resource_show",
  "organization_show",
  "organization_list",
  "organization_search",
  "group_show",
  "group_list",
  "group_search",
  "tag_list",
  "tag_show",
  "tag_search"
]);
const TTL_STATUS = new Set(["status_show", "site_read"]);
const TTL_DATASTORE = new Set(["datastore_search", "datastore_search_sql"]);

/** ondata src/utils/cache.ts: metadata 5 min, status 1 h, DataStore 1 min, else the default. */
export function getTtlForAction(action: string, fallback: number): number {
  if (TTL_METADATA.has(action)) return 300;
  if (TTL_STATUS.has(action)) return 3600;
  if (TTL_DATASTORE.has(action)) return 60;
  return fallback;
}

function stderr(line: string): void {
  try {
    (globalThis as { process?: { stderr?: { write(s: string): void } } }).process?.stderr?.write(line);
  } catch { /* ignore */ }
}

type AuditLogLevel = 'full' | 'minimal' | 'off';

/**
 * `CKAN_AUDIT_LOG` (ondata 63deb9b, #606, D20), read on every call: `full` (default), `minimal` (no `q`, `fq`,
 * `sql` or `id`, which can carry what the user typed) or `off`. Any other value is `full`. Read through the
 * core config, so the name follows the host's prefixes as every other CKAN setting does.
 */
function ckanAuditLog(ctx: EngineContext): AuditLogLevel {
  const level = (ctx.config.get('AUDIT_LOG') ?? '').trim().toLowerCase();
  return level === 'minimal' || level === 'off' ? level : 'full';
}

/**
 * The server URL as `minimal` logs it: origin plus path, without the userinfo, query or
 * fragment a caller can put in `server_url`. `validateServerUrl` has parsed it already.
 */
function auditServerUrl(serverUrl: string): string {
  try {
    const url = new URL(serverUrl);
    return `${url.origin}${url.pathname}`;
  } catch {
    return '';
  }
}

/** One JSON line per request on stderr, on Node only (ondata's audit log). */
function auditLog(ctx: EngineContext, serverUrl: string, action: string, params: Record<string, any>, cacheHit: boolean): void {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (!proc?.versions?.node) return;
  const level = ckanAuditLog(ctx);
  if (level === 'off') return;
  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    server: level === 'full' ? serverUrl : auditServerUrl(serverUrl),
    action,
    cache_hit: cacheHit
  };
  if (level === 'full') {
    if (params.q !== undefined)    entry.q    = params.q;
    if (params.fq !== undefined)   entry.fq   = params.fq;
    if (params.sql !== undefined)  entry.sql  = String(params.sql).slice(0, 200);
    if (params.id !== undefined)   entry.id   = params.id;
  }
  if (params.rows !== undefined) entry.rows = params.rows;
  if (params.limit !== undefined) entry.limit = params.limit;
  stderr(JSON.stringify(entry) + '\n');
}

/** ondata's fallback identity; the core retries with it once when a 2xx answer is an Anubis page. */
export const HONEST_USER_AGENT = 'CKAN-MCP-Server/1.0';

/**
 * Make HTTP request to CKAN API
 */
export async function makeCkanRequest<T>(
  ctx: EngineContext,
  serverUrl: string,
  action: string,
  params: Record<string, any> = {},
  opts: MakeCkanRequestOptions = {}
): Promise<T> {
  // CKAN portals on a configured private host are allowed (ondata's validateServerUrl).
  ctx.http.validateUrl(serverUrl, { allowPrivateHosts: true });
  serverUrl = stripApiPath(serverUrl);

  let resolvedServerUrl = serverUrl;
  try {
    const hostname = new URL(serverUrl).hostname;
    const portalApiUrl = getPortalApiUrlForHostname(hostname);
    if (portalApiUrl) {
      resolvedServerUrl = portalApiUrl;
    }
  } catch {
    // Keep provided URL if parsing fails
  }

  // Normalize server URL
  const baseUrl = resolvedServerUrl.replace(/\/$/, '');
  const apiPath = getPortalApiPath(resolvedServerUrl);
  const url = `${baseUrl}${apiPath}/${action}`;

  const ttl = getTtlForAction(action, ctx.cache.defaultTtlSeconds);
  const useCache = ctx.cache.enabled && opts.cache !== false && ttl > 0;
  // Kept apart: a caller repeats by POST what the portal answered wrongly to GET (ondata be308a2, #656).
  const cacheKey = useCache ? await ctx.cache.key([baseUrl, opts.post ? `POST ${action}` : action, params]) : "";

  if (useCache) {
    const cached = await ctx.cache.get(cacheKey);
    if (cached !== undefined) {
      ctx.telemetry.note({ cache_hit: true });
      auditLog(ctx, serverUrl, action, params, true);
      return cached as T;
    }
  }

  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) {
      continue;
    }
    searchParams.set(key, String(value));
  }
  const fetchUrl = !opts.post && searchParams.toString()
    ? `${url}?${searchParams.toString()}`
    : url;

  let response;
  try {
    response = await ctx.http.request(fetchUrl, {
      method: opts.post ? "POST" : "GET",
      ...(opts.post ? { body: JSON.stringify(params) } : {}),
      headers: {
        Accept: "application/json, text/plain, */*",
        "Accept-Encoding": "identity",
        ...(opts.post ? { "Content-Type": "application/json" } : {})
      }
    }, {
      allowPrivateHosts: true,
      // ondata checked the allowlist on the caller's host, not on the API host portals.json
      // rewrites it to (open.toronto.ca → ckan0.cf.opendata.inter.prod-toronto.ca).
      allowlistedAs: serverUrl,
      maxHops: 5,
      ...(opts.rateLimit === false ? { rateLimit: false } : {})
    });
  } catch (error) {
    throw ckanRequestError(error, action, serverUrl);
  }

  if (response.status < 200 || response.status >= 300) {
    // The body carries CKAN's reason (`Not authorized to call function NULLIF`);
    // the status text alone never said what to fix. The core reads it only when small.
    let body: unknown = null;
    try {
      if (response.text !== null) body = JSON.parse(response.text);
    } catch { /* not JSON: fall back to the status phrase */ }
    throw httpError(response.status, body, action, serverUrl);
  }

  // ondata's decoder trims the text before parsing it (safe-http.ts), so a body of only whitespace is empty.
  const bodyText = (response.text ?? "").trim();
  let decodedData: unknown = bodyText;
  try {
    decodedData = JSON.parse(bodyText);
  } catch { /* not JSON: kept as text, so the success check below fails */ }

  if (decodedData && (decodedData as { success?: boolean }).success === true) {
    const result = (decodedData as { result: T }).result;
    if (useCache) {
      // The core skips entries over the configured maximum, as ondata did.
      await ctx.cache.set(cacheKey, result, ttl);
    }
    auditLog(ctx, serverUrl, action, params, false);
    return result;
  }
  // Do NOT reflect the full upstream body to the caller: if the server was
  // pointed/redirected at a non-CKAN host it could carry internal detail,
  // turning blind SSRF into a return-value channel (GHSA-6f9w). Log it
  // server-side only (truncated) and return a generic, action-scoped error.
  // The body can echo the request parameters, so `CKAN_AUDIT_LOG=minimal` keeps
  // only the action and `off` writes nothing.
  try {
    const level = ckanAuditLog(ctx);
    if (level !== "off") {
      const detail = level === "full" ? `: ${JSON.stringify(decodedData).slice(0, 500)}` : "";
      stderr(`[ckan] success=false action=${action}${detail}\n`);
    }
  } catch { /* ignore logging failures */ }
  const notCkan = describeNonCkanBody(decodedData);
  if (notCkan) {
    throw new CkanNotApiError(
      `The address answered with ${notCkan}, not a CKAN API response, for action "${action}".`,
      action,
      serverUrl
    );
  }
  throw new CkanApiError(
    `CKAN API returned success=false for action "${action}".`,
    undefined,
    action,
    serverUrl
  );
}

/**
 * The core's transport errors in ondata's words, naming the portal as the caller wrote it.
 * Guard refusals (SsrfGuardError) pass unchanged: their message is the verdict.
 */
function ckanRequestError(error: unknown, action: string, serverUrl: string): unknown {
  if (error instanceof ResponseTooLargeError) {
    // ondata's two texts (since #647): the declared length, or the cap that stopped the read.
    const size = error.cap === undefined ? `${error.bytes} bytes` : `over ${error.cap} bytes`;
    return new CkanApiError(`Response too large (${size})`, undefined, action, serverUrl);
  }
  if (error instanceof RateLimitError) {
    // ondata's own limiter message since #649; the core's message names no backend's habits.
    // Thrown per request, so the error can carry the sentence itself.
    error.message = `${error.message}. Send calls to this portal one at a time, not in parallel.`;
    return error;
  }
  if (!(error instanceof TransportError)) return error;
  switch (error.kind) {
    case "timeout":
      return new CkanTransportError(`Request timeout connecting to ${serverUrl}`, serverUrl);
    case "not-found":
      return new CkanTransportError(`Server not found: ${serverUrl}`, serverUrl);
    case "too-many-redirects":
      // ondata threw a plain Error here: no retry hint, the loop will not go away.
      return new Error(error.message);
    default:
      return new CkanTransportError(error.message, serverUrl);
  }
}
