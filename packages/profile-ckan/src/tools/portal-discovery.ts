/**
 * Portal Discovery tool — finds CKAN portals via datashades.info registry
 *
 * Ported from ondata/ckan-mcp-server src/tools/portal-discovery.ts at 09e8cdc (MIT, see NOTICE.md),
 * with ondata 9e52cfa (#598, null registry fields, D15), 81fad15 (#600, response_format, D16), 856e8ce (#611, the
 * last good list when datashades.info fails, D19), 55e6f57 (#616,
 * links and cells kept on their line) and 7c327d3 (#633, the standard status phrase) (D18), and the registry cache
 * noted in `cache_hit` of ae59839 (#652, D30), and the daily copy of the portal list of 6a195ea (#653, D33).
 */

import { z } from "zod";
import type { EngineContext } from "@ondata-extended/profile-contract";
import { cappedStructured, formatError, sanitizeInline, markdownLink } from "@ondata-extended/core";
import { ResponseFormat, ResponseFormatSchema, defineTool } from "../types.js";
import { formatCkanError, httpStatusPhrase } from "../utils/http.js";
import { fetchAsResponse } from "../utils/fetch.js";
import { addDemoFooter, SHRINKABLE_KEYS } from "../utils/formatting.js";

const DATASHADES_URL = "https://datashades.info/api/portal/list";

// The registry is 22 MB, uncompressed: about 5 s. A GitHub Action of ondata's reduces it every day to
// this file, about 30 KB compressed (ondata's scripts/portal_list_snapshot.mjs, 6a195ea, #653).
const SNAPSHOT_URL = "https://raw.githubusercontent.com/ondata/ckan-mcp-server/main/data/ckan_portals.json";
const SNAPSHOT_TIMEOUT_MS = 5000;
/** Past this age the daily job is not running: ask datashades.info. */
const SNAPSHOT_MAX_AGE_DAYS = 7;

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

// Filters change per call, the list rarely does, so it is cached, reduced to the fields
// this tool reads: 945 portals weigh ~240 KB, under the default per-entry cap.
const REGISTRY_CACHE_KEY = "datashades-portal-list-v2";
const REGISTRY_TTL_SECONDS = 6 * 3600;
const REGISTRY_LAST_GOOD_KEY = "datashades-portal-list-last-good-v1";
const REGISTRY_LAST_GOOD_TTL_SECONDS = 7 * 24 * 3600;

interface PortalList {
  /** Day the list was read from datashades.info, YYYY-MM-DD. */
  fetchedAt: string;
  portals: DatashadesPortal[];
  /** An older list, used because datashades.info did not answer. */
  stale?: boolean;
}

/** The registry failed after the daily copy was found too old: the copy is the fallback if the cache has none. */
class RegistryFailed extends Error {
  constructor(readonly cause: unknown, readonly snapshot: PortalList | null) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

/**
 * One registry download at a time in the process, as in ondata (856e8ce, #611), with a deadline ondata does not have.
 * On Workers a download can be left unsettled for good when the request that started it ends (its context and timer
 * go with it), and every later caller would then wait on it for the isolate's lifetime. So no caller waits longer
 * than this on a shared download, and one older than this counts as lost and is started again. Above the download's
 * own timeouts (5 s for the daily copy, then 15 s for the registry), so a live download always settles first.
 */
const SHARED_DOWNLOAD_WAIT_MS = 25000;
let sharedDownloadWaitMs = SHARED_DOWNLOAD_WAIT_MS;
let inflightFetch: { promise: Promise<PortalList>; startedAt: number } | null = null;

/** Test hook: a shorter wait on a shared download. */
export function __setSharedDownloadWaitForTests(ms: number | null): void {
  sharedDownloadWaitMs = ms ?? SHARED_DOWNLOAD_WAIT_MS;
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

/** The active portals of a registry answer; throws when there is no usable list. */
function activePortals(data: { portals?: DatashadesPortal[] } | null, source: string): DatashadesPortal[] {
  // A 200 without a usable list (maintenance page, partial body) must not overwrite
  // the last good copy: throw so the caller falls back to it.
  if (!Array.isArray(data?.portals)) {
    throw new Error(`${source} returned no portal list`);
  }
  const portals = data.portals.filter(p => p && p.status === "active" && p.Href).map(slimPortal);
  if (portals.length === 0) {
    throw new Error(`${source} returned no active portals`);
  }
  return portals;
}

// ondata: safeFetch with its honest identity, a 5 s timeout and https-only redirects
async function fetchSnapshot(ctx: EngineContext): Promise<PortalList> {
  const resp = await fetchAsResponse(ctx, SNAPSHOT_URL, {}, {
    timeoutMs: SNAPSHOT_TIMEOUT_MS,
    userAgent: "honest",
    httpsOnly: true,
    fixedUpstream: true,
    timeoutStyle: "signal"
  });
  if (!resp.ok) throw new Error(`portal list copy: ${resp.status}`);
  const data = await resp.json() as { fetched_at?: unknown; portals?: DatashadesPortal[] };
  const fetchedAt = data?.fetched_at;
  if (typeof fetchedAt !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(fetchedAt)) {
    throw new Error("portal list copy without a date");
  }
  return { fetchedAt, portals: activePortals(data, "portal list copy") };
}

function isRecent(list: PortalList): boolean {
  return Date.now() - Date.parse(list.fetchedAt) < SNAPSHOT_MAX_AGE_DAYS * 24 * 3600 * 1000;
}

// ondata: safeFetch with its honest identity, a 15 s timeout and https-only redirects
async function fetchRegistry(ctx: EngineContext): Promise<PortalList> {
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
  return {
    portals: activePortals(await resp.json() as { portals?: DatashadesPortal[] }, "datashades.info"),
    fetchedAt: new Date(Date.now()).toISOString().slice(0, 10)
  };
}

/** Recent daily copy, else the registry; a failed registry carries the older copy for the caller's fallback. */
async function refreshPortals(ctx: EngineContext): Promise<PortalList> {
  const snapshot = await fetchSnapshot(ctx).catch(() => null);
  if (snapshot && isRecent(snapshot)) return snapshot;
  try {
    return await fetchRegistry(ctx);
  } catch (error) {
    throw new RegistryFailed(error, snapshot);
  }
}

/**
 * The list, cached under a fixed key (here the profile's namespace in the engine cache), and a last good copy
 * kept a week. When the registry fails, the newest older list at hand is served with its date: the last good copy,
 * else the daily copy that was too old (ondata 856e8ce, #611, and 6a195ea, #653). ondata wrote both entries in
 * the download itself; here each caller writes them to its own engine's cache after the shared download, since the
 * cache belongs to the engine. The engine cache skips entries over the configured maximum, as ondata did.
 */
async function fetchPortals(ctx: EngineContext): Promise<PortalList> {
  const cacheKey = ctx.cache.enabled ? await ctx.cache.key([REGISTRY_CACHE_KEY]) : "";
  const lastGoodKey = ctx.cache.enabled ? await ctx.cache.key([REGISTRY_LAST_GOOD_KEY]) : "";
  if (ctx.cache.enabled) {
    const cached = await ctx.cache.get(cacheKey) as PortalList | undefined;
    if (cached && Array.isArray(cached.portals)) {
      ctx.telemetry.note({ cache_hit: true });
      return cached;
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
    const list = await withDeadline(shared.promise, sharedDownloadWaitMs - (Date.now() - shared.startedAt));
    if (ctx.cache.enabled) {
      await Promise.all([
        ctx.cache.set(cacheKey, list, REGISTRY_TTL_SECONDS),
        ctx.cache.set(lastGoodKey, list, REGISTRY_LAST_GOOD_TTL_SECONDS)
      ]);
    }
    return list;
  } catch (error) {
    const lastGood = ctx.cache.enabled ? await ctx.cache.get(lastGoodKey) as PortalList | undefined : undefined;
    const usable = lastGood && Array.isArray(lastGood.portals) && typeof lastGood.fetchedAt === "string" ? lastGood : null;
    const older = usable ?? (error instanceof RegistryFailed ? error.snapshot : null);
    if (older) return { ...older, stale: true };
    throw error instanceof RegistryFailed ? error.cause : error;
  }
}

/**
 * Whether `a` is the better entry for a host listed twice: one with datasets first (the
 * others are pages or wrong paths), then https, then more datasets (ondata 6a195ea, #653).
 */
function isBetterEntry(a: DatashadesPortal, b: DatashadesPortal): boolean {
  const rank = (p: DatashadesPortal) => [p.DatasetsNumber > 0 ? 1 : 0, p.Href.startsWith("https://") ? 1 : 0, p.DatasetsNumber || 0];
  const [ra, rb] = [rank(a), rank(b)];
  const i = ra.findIndex((value, k) => value !== rb[k]);
  return i >= 0 && ra[i] > rb[i];
}

function deduplicateByHostname(portals: DatashadesPortal[]): DatashadesPortal[] {
  const seen = new Map<string, DatashadesPortal>();
  for (const p of portals) {
    try {
      const hostname = new URL(p.Href).hostname;
      const existing = seen.get(hostname);
      if (!existing || isBetterEntry(p, existing)) {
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

function describeList({ fetchedAt, stale }: PortalList): string {
  return `portal list from ${fetchedAt}${stale ? ", datashades.info did not answer" : ""}`;
}

// `limit` unused, as in ondata until 6a195ea (#653) dropped it (its code was never typechecked: see docs/DECISIONS.md, backlog)
function formatMarkdown(portals: DatashadesPortal[], total: number, _limit: number, list: PortalList): string {
  if (portals.length === 0) return `No CKAN portals found matching the given filters.\n\n(${describeList(list)})`;

  const rows = portals.map(p =>
    `| ${markdownLink(p.SiteInfo.site_title || p.Href, p.Href)} | ${sanitizeInline(p.Coordinates.country_name)} | ${sanitizeInline(p.Version)} | ${(p.DatasetsNumber ?? 0).toLocaleString()} | ${sanitizeInline(p.SiteInfo.locale_default ?? "")} | ${(p.Plugins || []).includes("datastore") ? "✅" : "❌"} |`
  ).join("\n");

  const sourceLine = `**Source**: [datashades.info](https://datashades.info/portals) — ${describeList(list)} (${total} active portals)`;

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
  description: `Search the datashades.info registry of ~950 CKAN portals worldwide. The list is refreshed daily; the answer gives its date.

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
      const list = await fetchPortals(ctx);
      const all = list.portals;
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

      const payload: { portals: typeof portals; list_date: string; note?: string } = { portals, list_date: list.fetchedAt };
      if (list.stale) payload.note = describeList(list);

      if (params.response_format === ResponseFormat.JSON) {
        return ctx.output.json(payload);
      }

      const markdown = formatMarkdown(results, active.length, params.limit, list);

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
