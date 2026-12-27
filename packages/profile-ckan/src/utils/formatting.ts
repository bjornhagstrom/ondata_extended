/**
 * The CKAN profile's output helpers. The generic ones (truncation, sanitizing, untrusted
 * blocks) are the core's, reached through `ctx.output`; only what is ondata's own lives here.
 *
 * Ported from ondata/ckan-mcp-server src/utils/formatting.ts at 09e8cdc (MIT, see NOTICE.md).
 */

import type { EngineContext } from "@ondata-extended/profile-contract";
import { isWorkers } from "@ondata-extended/core";

/** ondata's shrink order for JSON truncation: bulk result rows go first, structural metadata (fields) last. */
export const SHRINKABLE_KEYS = [
  'results', 'records', 'rows', 'datasets', 'resources', 'packages',
  'organizations', 'groups', 'portals', 'tags', 'facets', 'fields'
];

/**
 * Notes written by this server about its own output: a `> **Note**` line in Markdown,
 * `_note` in JSON. The payload says what is missing, because the client owns the prompt.
 * ondata d7c90d6 (#654).
 */
export const EMPTY_RESULT_NOTE =
  "No data was found on this portal. Do not use information from other sources to supplement this result.";
export const UNCHECKED_URLS_NOTE =
  "Resource URLs were not checked by this call. A 403 or 404 may come from the portal's download policy: it does not prove that the data is gone.";

/** ondata's notice for its shared demo instance (src/utils/formatting.ts:221 at 09e8cdc). */
export const ONDATA_DEMO_NOTICE = "Demo instance (100k requests/day shared quota). For unlimited access: https://github.com/ondata/ckan-mcp-server#installation";

/**
 * Add the deployment's notice to markdown responses when running on Workers. The text is the
 * deployment's (`CKAN_DEMO_NOTICE`), ondata's by default, so an ondata deployment keeps its own.
 */
export function addDemoFooter(ctx: EngineContext, text: string): string {
  if (!isWorkers()) {
    return text;
  }

  const footer = `\n\n---\nℹ️ ${ctx.config.get("DEMO_NOTICE") || ONDATA_DEMO_NOTICE}`;
  return text + footer;
}

import { wrapUntrusted as coreWrapUntrusted } from "@ondata-extended/core";

/** Who untrusted text comes from, in the fence the core draws around it. */
export const UNTRUSTED_SOURCE = "the data portal";

/** ondata's `wrapUntrusted`: the core's fence, naming the data portal. */
export function wrapUntrusted(text: string): string {
  return coreWrapUntrusted(text, UNTRUSTED_SOURCE);
}
