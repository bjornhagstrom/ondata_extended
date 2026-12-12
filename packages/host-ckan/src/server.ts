/**
 * The CKAN deployment: the CKAN profile under ondata's name, with `CKAN_*` settings.
 * Shared by the stdio, Node HTTP and Workers entries.
 */

import { createEngine, createMcpServer, registerProfiles, type ConfigSource, type Engine, type McpServer } from "@ondata-extended/core";
import { createCkanProfile } from "@ondata-extended/profile-ckan";

import { PROFILE_VERSION } from "@ondata-extended/profile-ckan";

/**
 * ondata's server name; our own version (docs/DECISIONS.md: one semver for the platform). The
 * behaviour reproduced is ondata/ckan-mcp-server 0.4.138 (commit 09e8cdc), stated in README and DECISIONS.
 */
export const SERVER_NAME = "ckan-mcp-server";
export const SERVER_VERSION = PROFILE_VERSION;
/** ondata's names, `CKAN_*`, unchanged. */
export const CONFIG_PREFIXES = ["CKAN"];

export const profile = createCkanProfile();

export function createCkanEngine(source?: ConfigSource): Engine {
  return createEngine({ configPrefixes: CONFIG_PREFIXES, configSource: source, cacheOrigin: "https://ckan-mcp-cache.internal" });
}

/**
 * Sent once at initialize by the public Worker only: the hosted endpoint is a
 * shared free-plan instance (10 ms CPU per request), not meant for bulk work.
 * ondata 7884ccc (#607, D21), byte for byte; a deployment can set its own with `CKAN_HOSTED_INSTRUCTIONS`.
 */
export const HOSTED_ENDPOINT_INSTRUCTIONS =
  "This is the free public hosted instance of CKAN MCP Server, shared by all its users and meant for interactive use. " +
  "The limits below apply to this hosted instance only, not to the server itself: a local installation has none. " +
  "Do not use it for bulk work: do not download whole datasets page by page, crawl entire catalogs, or call tools in large automated batches or in parallel. " +
  "Each request on this instance has a small CPU budget, so heavy load makes calls fail for everyone. " +
  "Fetch only what the user's question needs. If the user needs bulk access, suggest installing the server locally " +
  "(https://github.com/ondata/ckan-mcp-server) or calling the portal's CKAN API directly.";

/** The server with the CKAN profile. Instructions only when given (the Worker); stdio and Node HTTP send none, as ondata's. */
export function buildServer(engine: Engine, options: { instructions?: string } = {}): McpServer {
  const server = createMcpServer({ name: SERVER_NAME, version: SERVER_VERSION, instructions: options.instructions });
  registerProfiles(server, [profile], engine);
  return server;
}
