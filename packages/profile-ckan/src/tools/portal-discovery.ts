/**
 * Portal Discovery tool — finds CKAN portals via datashades.info registry
 *
 * Ported from ondata/ckan-mcp-server src/tools/portal-discovery.ts at 09e8cdc (MIT, see NOTICE.md),
 * with ondata 9e52cfa (#598, null registry fields, D15), 81fad15 (#600, response_format, D16), 856e8ce (#611, the
 * last good list when datashades.info fails, D19), 55e6f57 (#616,
 * links and cells kept on their line) and 7c327d3 (#633, the standard status phrase) (D18), and the registry cache
 * noted in `cache_hit` of ae59839 (#652, D30).
 */

import { z } from "zod";
import type { EngineContext } from "@ondata-extended/profile-contract";
import { cappedStructured, formatError, sanitizeInline, markdownLink } from "@ondata-extended/core";
import { ResponseFormat, ResponseFormatSchema, defineTool } from "../types.js";
import { formatCkanError, httpStatusPhrase } from "../utils/http.js";
import { fetchAsResponse } from "../utils/fetch.js";
import { addDemoFooter, SHRINKABLE_KEYS } from "../utils/formatting.js";

const DATASHADES_URL = "https://datashades.info/api/portal/list";

interface DatashadesPortal {
  Href: string;
  SiteInfo: { site_title: string; locale_default: string | null };
  Coordinates: { country_name: string };
  Version: string;
  Plugins: string[];
  DatasetsNumber: number;
  OrgNumber: number;
  status: string;
}

// The registry is 22 MB and every call downloaded it: 5 s median on the Worker
// (telemetry 2026-10-04 to 2026-11-04). Filters change per call, the list rarely does,
// so the active portals are cached, reduced to the fields this tool reads: 945
// portals weigh ~129 KB, under the default per-entry cap.
const REGISTRY_CACHE_KEY = "datashades-portal-list-v1";
const REGISTRY_TTL_SECONDS = 6 * 3600;
const REGISTRY_LAST_GOOD_KEY = "datashades-portal-list-last-good-v1";
const REGISTRY_LAST_GOOD_TTL_SECONDS = 7 * 24 * 3600;

interface LastGoodPortals {
  fetchedAt: string;
  portals: DatashadesPortal[];
}

/**
 * One registry download at a time in the process, as in ondata (856e8ce, #611), with a deadline ondata does not have.
 * On Workers a download can be left unsettled for good when the request that started it ends (its context and timer
 * go with it), and every later caller would then wait on it for the isolate's lifetime. So no caller waits longer
 * than this on a shared download, and one older than this counts as lost and is started again. Above the download's
 * own 15 s timeout, so a live download always settles first.
 */
let sharedDownloadWaitMs = 20000;
let inflightFetch: { promise: Promise<DatashadesPortal[]>; startedAt: number } | null = null;

/** Test hook: a shorter wait on a shared download. */
export function __setSharedDownloadWaitForTests(ms: number | null): void {
  sharedDownloadWaitMs = ms ?? 20000;
  inflightFetch = null;
}

/** The promise, or a rejection once `ms` has passed without it settling. */
function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("datashades.info did not answer in time")), Math.max(0, ms));
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

function slimPortal(p: DatashadesPortal): DatashadesPortal {
  return {
    Href: p.Href,
    SiteInfo: { site_title: p.SiteInfo?.site_title, locale_default: p.SiteInfo?.locale_default },
    Coordinates: { country_name: p.Coordinates?.country_name },
    Version: p.Version,
    Plugins: (p.Plugins || []).includes("datastore") ? ["datastore"] : [],
    DatasetsNumber: p.DatasetsNumber,
    OrgNumber: p.OrgNumber,
    status: p.status
  };
}

// ondata: safeFetch with its honest identity, a 15 s timeout and https-only redirects
async function refreshPortals(ctx: EngineContext): Promise<DatashadesPortal[]> {
  const resp = await fetchAsResponse(ctx, DATASHADES_URL, {}, {
    timeoutMs: 15000,
    userAgent: "honest",
    httpsOnly: true,
    fixedUpstream: true,
    timeoutStyle: "signal"
  });
  if (!resp.ok) {
    throw new Error(`datashades.info returned ${resp.status} ${httpStatusPhrase(resp.status)}`);
  }
  const data = await resp.json() as { portals: DatashadesPortal[] };
  // A 200 without a usable list (maintenance page, partial body) must not overwrite
  // the last good copy: throw so the caller falls back to it.
  if (!Array.isArray(data?.portals)) {
    throw new Error("datashades.info returned no portal list");
  }
  const portals = data.portals.filter(p => p && p.status === "active" && p.Href).map(slimPortal);
  if (portals.length === 0) {
    throw new Error("datashades.info returned no active portals");
  }
  return portals;
}

/**
 * The slim list, cached under a fixed key (here the profile's namespace in the engine cache), and a last good copy
 * kept a week, served with its date when datashades.info fails (ondata 856e8ce, #611). ondata wrote both entries in
 * the download itself; here each caller writes them to its own engine's cache after the shared download, since the
 * cache belongs to the engine. The engine cache skips entries over the configured maximum, as ondata did.
 */
async function fetchPortals(ctx: EngineContext): Promise<{ portals: DatashadesPortal[]; staleFrom?: string }> {
  const cacheKey = ctx.cache.enabled ? await ctx.cache.key([REGISTRY_CACHE_KEY]) : "";
  const lastGoodKey = ctx.cache.enabled ? await ctx.cache.key([REGISTRY_LAST_GOOD_KEY]) : "";
  if (ctx.cache.enabled) {
    const cached = await ctx.cache.get(cacheKey);
    if (Array.isArray(cached)) {
      ctx.telemetry.note({ cache_hit: true });
      return { portals: cached as DatashadesPortal[] };
    }
  }
  // Also when this call waits on a download another call started (ondata ae59839, #652).
  ctx.telemetry.note({ cache_hit: false });

  // A download with no wait left is as good as gone: start a new one.
  if (!inflightFetch || Date.now() - inflightFetch.startedAt >= sharedDownloadWaitMs) {
    const entry = {
      startedAt: Date.now(),
      promise: refreshPortals(ctx).finally(() => {
        if (inflightFetch === entry) inflightFetch = null;
      })
    };
    // A download that is no longer awaited must not report an unhandled rejection.
    entry.promise.catch(() => undefined);
    inflightFetch = entry;
  }
  const shared = inflightFetch;

  try {
    const portals = await withDeadline(shared.promise, sharedDownloadWaitMs - (Date.now() - shared.startedAt));
    if (ctx.cache.enabled) {
      const lastGood: LastGoodPortals = { fetchedAt: new Date(Date.now()).toISOString().slice(0, 10), portals };
      await Promise.all([
        ctx.cache.set(cacheKey, portals, REGISTRY_TTL_SECONDS),
        ctx.cache.set(lastGoodKey, lastGood, REGISTRY_LAST_GOOD_TTL_SECONDS)
      ]);
    }
    return { portals };
  } catch (error) {
    if (ctx.cache.enabled) {
      const lastGood = await ctx.cache.get(lastGoodKey) as LastGoodPortals | undefined;
      if (lastGood && Array.isArray(lastGood.portals) && typeof lastGood.fetchedAt === "string") {
        return { portals: lastGood.portals, staleFrom: lastGood.fetchedAt };
      }
    }
    throw error;
  }
}

function deduplicateByHostname(portals: DatashadesPortal[]): DatashadesPortal[] {
  const seen = new Map<string, DatashadesPortal>();
  for (const p of portals) {
    try {
      const hostname = new URL(p.Href).hostname;
      const existing = seen.get(hostname);
      if (!existing || p.Href.startsWith("https://")) {
        seen.set(hostname, p);
      }
    } catch { /* skip malformed URLs */ }
  }
  return Array.from(seen.values());
}

function filterPortals(
  portals: DatashadesPortal[],
  params: {
    country?: string;
    query?: string;
    min_datasets?: number;
    language?: string;
    has_datastore?: boolean;
    limit: number;
  }
): DatashadesPortal[] {
  const filtered = portals
    .filter(p => p.status === "active" && p.Href)
    // The registry has active portals with null fields (locale_default on 3 of 945, 2026-11-15)
    .filter(p => !params.country || (p.Coordinates?.country_name ?? "").toLowerCase().includes(params.country.toLowerCase()))
    .filter(p => !params.query || (p.SiteInfo?.site_title ?? "").toLowerCase().includes(params.query.toLowerCase()))
    .filter(p => params.min_datasets === undefined || p.DatasetsNumber >= params.min_datasets)
    .filter(p => !params.language || (p.SiteInfo?.locale_default ?? "").toLowerCase().startsWith(params.language.toLowerCase()))
    .filter(p => !params.has_datastore || (p.Plugins || []).includes("datastore"));

  return deduplicateByHostname(filtered)
    .sort((a, b) => b.DatasetsNumber - a.DatasetsNumber)
    .slice(0, params.limit);
}

// `limit` unused, as in ondata (its code was never typechecked: see docs/DECISIONS.md, backlog)
function formatMarkdown(portals: DatashadesPortal[], total: number, _limit: number, staleFrom?: string): string {
  const staleSuffix = staleFrom ? `\n\n(portal list from ${staleFrom}, datashades.info did not answer)` : "";
  if (portals.length === 0) return `No CKAN portals found matching the given filters.${staleSuffix}`;

  const rows = portals.map(p =>
    `| ${markdownLink(p.SiteInfo.site_title || p.Href, p.Href)} | ${sanitizeInline(p.Coordinates.country_name)} | ${sanitizeInline(p.Version)} | ${(p.DatasetsNumber ?? 0).toLocaleString()} | ${sanitizeInline(p.SiteInfo.locale_default ?? "")} | ${(p.Plugins || []).includes("datastore") ? "✅" : "❌"} |`
  ).join("\n");

  const sourceLine = staleFrom
    ? `**Source**: [datashades.info](https://datashades.info/portals) — portal list from ${staleFrom}, datashades.info did not answer (${total} active portals)`
    : `**Source**: [datashades.info](https://datashades.info/portals) — live registry of ${total} active portals`;

  return `# CKAN Portals

${sourceLine}
**Showing**: ${portals.length} of ${total} (filtered, sorted by dataset count)

| Portal | Country | CKAN | Datasets | Locale | DataStore |
|--------|---------|------|----------|--------|-----------|
${rows}

---
💡 Use the portal URL as \`server_url\` in any CKAN tool.`;
}

export const findPortals = defineTool({
  name: "ckan_find_portals",
  title: "Find CKAN Portals",
  description: `Search the live datashades.info registry of ~950 CKAN portals worldwide.

Use this tool to discover which CKAN portals exist for a country, language, or topic
before querying them with other CKAN tools.

**IMPORTANT — country parameter**: always pass country name in English.
If the user writes in another language (e.g. "Italia", "España", "Brasil"),
translate to English ("Italy", "Spain", "Brazil") before calling this tool.

Args:
  - country (string): Country name in English (e.g. "Italy", "Brazil", "France")
  - query (string): Keyword to match against portal title (e.g. "transport", "health")
  - min_datasets (number): Minimum number of datasets (e.g. 100)
  - language (string): Portal default locale code (e.g. "it", "en", "pt_BR", "fr")
  - has_datastore (boolean): If true, return only portals with DataStore enabled (supports SQL queries)
  - limit (number): Max results to return (default 10, max 50)
  - response_format ('markdown' | 'json'): Output format (default: 'markdown')

Returns:
  Ranked list of matching portals with URL, country, CKAN version, dataset count, and DataStore status.

Typical workflow: ckan_find_portals (discover portal URL) → ckan_status_show (verify) → ckan_package_search (search datasets)`,
  inputSchema: {
    country: z.string().optional().describe("Country name in English (e.g. 'Italy', 'Brazil'). Translate from any language before passing."),
    query: z.string().optional().describe("Keyword matched against portal title (case-insensitive)"),
    min_datasets: z.coerce.number().int().min(0).optional().describe("Minimum number of datasets"),
    language: z.string().optional().describe("Portal default locale code (e.g. 'it', 'en', 'pt_BR')"),
    has_datastore: z.boolean().optional().describe("If true, return only portals with DataStore plugin (required for SQL queries)"),
    limit: z.coerce.number().int().min(1).max(50).optional().default(10).describe("Max results (default 10, max 50)"),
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
      const { portals: all, staleFrom } = await fetchPortals(ctx);
      const active = all.filter(p => p.status === "active");
      const results = filterPortals(all, {
        country: params.country,
        query: params.query,
        min_datasets: params.min_datasets,
        language: params.language,
        has_datastore: params.has_datastore,
        limit: params.limit
      });

      const portals = results.map(p => ({
        url: p.Href,
        title: p.SiteInfo.site_title,
        country: p.Coordinates.country_name,
        version: p.Version,
        datasets: p.DatasetsNumber,
        locale: p.SiteInfo.locale_default,
        has_datastore: (p.Plugins || []).includes("datastore")
      }));

      const payload: { portals: typeof portals; note?: string } = { portals };
      if (staleFrom) {
        payload.note = `portal list from ${staleFrom}, datashades.info did not answer`;
      }

      if (params.response_format === ResponseFormat.JSON) {
        return ctx.output.json(payload);
      }

      const markdown = formatMarkdown(results, active.length, params.limit, staleFrom);

      // Text channel is Markdown, so cap the structured payload on its own. The 50-result
      // limit bounds the number of entries, not their size: titles and URLs come from
      // datashades.info and have no length bound (#39).
      return {
        content: [{ type: "text", text: ctx.output.truncateText(addDemoFooter(ctx, markdown)) }],
        structuredContent: cappedStructured(payload, ctx.limits.characterLimit, SHRINKABLE_KEYS) as Record<string, unknown>
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: formatError(`Could not fetch portal list from datashades.info:\n${formatCkanError(error, "ckan_find_portals")}`, params.response_format === ResponseFormat.JSON) }],
        isError: true
      };
    }
  }
});

export const PORTAL_DISCOVERY_TOOLS = [findPortals];
