/**
 * The profile contract: what the engine gives a profile, and what a profile must deliver.
 *
 * Types only. Profiles depend on this package (and may use helpers from the core), never on
 * each other. The contract is 0.x: it may change until two profiles run on it (see
 * docs/DECISIONS.md). The design follows section 4.2 of the architecture proposal for
 * ondata/ckan-mcp-server, adjusted where building it showed otherwise.
 */

import type { ZodRawShape, ZodTypeAny, objectOutputType } from "zod";

// ---------------------------------------------------------------------------------------
// Results

export interface TextContent {
  type: "text";
  text: string;
}

/** A tool result as the MCP SDK expects it. */
export interface ToolResult {
  [key: string]: unknown;
  content: TextContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface PromptResult {
  [key: string]: unknown;
  messages: Array<{ role: "user" | "assistant"; content: TextContent }>;
}

export interface ResourceContents {
  [key: string]: unknown;
  contents: Array<{ uri: string; mimeType?: string; text: string }>;
}

// ---------------------------------------------------------------------------------------
// What the engine gives a profile

export interface FetchOptions {
  /** Whole-request timeout including reading the body. Default 30 000 ms. */
  timeoutMs?: number;
  /** Redirects followed, each hop re-validated. Default 5. */
  maxHops?: number;
  /** Refuse redirects to non-HTTPS URLs. */
  httpsOnly?: boolean;
  /**
   * Identity sent upstream. "browser" passes Chrome-only firewalls; "honest" names the server;
   * `{ fixed }` sends exactly that string, with no honest retry (an upstream that expects one
   * particular client name). Default "browser".
   */
  userAgent?: "browser" | "honest" | { fixed: string };
  /**
   * Overrides the host policy's retry for this request (e.g. `{ attempts: 1 }` for a call that
   * must not be repeated).
   */
  retry?: RetryPolicy;
  /**
   * Retry once with the honest identity when the body shows a challenge page that turns
   * away browser identities (e.g. an Anubis proof-of-work page). The retry pays its own
   * rate token. Default: retry on the Anubis marker.
   */
  retryHonestIf?: ((bodyText: string) => boolean) | false;
  /** Take a rate token for the hostname before the request. Default true. */
  rateLimit?: boolean;
  /**
   * Cache successful (2xx) bodies for this many seconds, keyed by method, URL, body, `key`, the request headers, the
   * user agent and the guard options (`allowPrivateHosts`, `httpsOnly`, `maxHops`). Credential headers
   * (`Authorization`, `Proxy-Authorization`, `Cookie`) count only as present or absent, not by value: a call whose
   * answer depends on which credential it sends needs its own non-secret `key` part, and a secret in any other header
   * should not be sent on a cached call. `accept`, when given,
   * must also return true for the answer to be cached (an answer the caller cannot use, such as a 200 carrying an error
   * page, then does not stand for the whole TTL); if it throws, the answer is not cached. Default: every 2xx.
   */
  cache?: { ttlSeconds: number; key?: unknown[]; accept?: (answer: { status: number; headers: Record<string, string>; text: string }) => boolean };
  /**
   * Let a host the administrator listed as private resolve to a private address
   * (loopback, RFC 1918, unique-local). Default false: closed even for listed hosts.
   */
  allowPrivateHosts?: boolean;
  /**
   * A URL whose host is checked against the domain allowlist instead of the request's host, on
   * the first hop only (redirects are checked as usual). For a profile that rewrites the caller's
   * host to a known API host from its own registry; the caller's URL must already have passed
   * `validateUrl`. All other guards still see the real URL.
   */
  allowlistedAs?: string;
  /**
   * The URL is the profile's own constant upstream (a registry, a quality service), not a URL
   * from the caller or from upstream data: the domain allowlist, which restricts where callers
   * may send requests, does not apply to its first hop. Redirects and the literal guards apply.
   */
  fixedUpstream?: boolean;
  /**
   * For a non-2xx answer: keep only the first N bytes of the body (a whole number, at most the
   * engine's error cap, 64 KiB by default), read as they arrive, and stop there: the rest is never
   * downloaded. If the body stalls, the read ends at the request's deadline (`timeoutMs`) with what
   * had arrived. `text` is then never null: empty when nothing arrived. A multi-byte character cut
   * at the end is dropped. Default: the whole error body when it is small, none when it is larger
   * than the error cap. For a caller that reads a reason from the head of a long error page.
   */
  errorBodyPrefixBytes?: number;
  /**
   * The most a 2xx body may weigh for this request, in bytes, counted after decompression. It can
   * only lower the engine's caps, never raise them: the wire cap (`maxResponseBytes`, 32 MiB by
   * default) for the body as read, and the decompressed cap (64 MiB by default) for a gzip body the
   * server did not declare, which the core unpacks itself. A value below one byte, or not finite, is
   * ignored. Past it the request throws `ResponseTooLargeError` and the rest is never downloaded. For a caller
   * whose upstream may answer far more than it can use, such as a SPARQL endpoint that ignores
   * LIMIT, where parsed JSON takes several times its size in a 128 MB isolate.
   */
  maxResponseBytes?: number;
}

/**
 * Retries for one host: only on network failures, timeouts, 5xx and 429; never on another 4xx
 * (a refused request is not transient, and repeating it can get a client banned).
 */
export interface RetryPolicy {
  /** Total attempts including the first. 1 = no retry. */
  attempts: number;
  /** Exponential backoff: base * 2^(attempt-1), capped at maxDelayMs. */
  baseDelayMs?: number;
  maxDelayMs?: number;
}

/**
 * What a profile knows about one upstream host and the deployment cannot: how often it may be
 * called and whether it is worth retrying. Applied by the core to every request to that host.
 */
export interface HostPolicy {
  /** Minimum time between the *start* of two requests to this host, across all callers in the process. */
  minIntervalMs?: number;
  /**
   * The longest a request waits for its turn under `minIntervalMs`; a request that would wait longer fails at once with
   * a rate-limit error instead of joining the queue. Default: no limit (the queue is unbounded).
   */
  maxQueueMs?: number;
  retry?: RetryPolicy;
  /** Default timeout for this host (a request's own `timeoutMs` wins). */
  timeoutMs?: number;
}

/** A response read under the engine's size cap. Returned for any HTTP status. */
export interface HttpResponse {
  /** The final URL, after redirects. */
  url: string;
  status: number;
  statusText: string;
  /** Lower-case header names. */
  headers: Record<string, string>;
  /**
   * The body as UTF-8 text. For a non-2xx answer only small bodies are read (default
   * 64 KiB) and `text` is null when the body was larger or unreadable; with
   * `errorBodyPrefixBytes` it is the head of the body instead, never null.
   */
  text: string | null;
  fromCache: boolean;
}

export interface EngineHttp {
  /** Validate, rate-limit, fetch with SSRF guards and caps; never throws on an HTTP status. */
  request(url: string, init?: RequestInit, opts?: FetchOptions): Promise<HttpResponse>;
  /** `request` + 2xx check + JSON parse. Throws the engine's HttpStatusError / TransportError. */
  json<T = unknown>(url: string, init?: RequestInit, opts?: FetchOptions): Promise<T>;
  /**
   * The literal SSRF guards and the domain allowlist, without a request. Throws SsrfGuardError.
   * `allowPrivateHosts` as in `FetchOptions`: the configured private hosts pass.
   */
  validateUrl(url: string, opts?: { allowPrivateHosts?: boolean }): void;
}

export interface EngineCache {
  get(key: string): Promise<unknown | undefined>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  /** A collision-proof key from any JSON-serializable parts. */
  key(parts: unknown[]): Promise<string>;
  readonly enabled: boolean;
  /** The deployment's default TTL (`<PREFIX>_CACHE_TTL_DEFAULT`, 300 s unless set). */
  readonly defaultTtlSeconds: number;
}

/** A flat table: every value a string, as SPARQL bindings or CSV give them. */
export type Row = Record<string, string>;

export interface TableOptions {
  /** Which columns, in which order, in every format (JSONL, CSV, structured); default: the keys of the first row. */
  columns?: string[];
  /** Shown after the rows when the result is not empty (e.g. "cut at limit N, page with offset"); always kept. */
  notice?: string;
  /** Shown instead of rows when there are none: tells the model not to invent the missing value. */
  emptyText: string;
  /** "jsonl" (default) or "csv". */
  format?: "jsonl" | "csv";
}

export interface EngineOutput {
  /** Markdown or plain text, truncated to the character limit. A `trailer` is kept after truncation. */
  text(text: string, opts?: { trailer?: string }): ToolResult;
  /**
   * Rows as JSONL or CSV text, truncated on whole rows (never mid-row), with the notice kept after
   * the rows and a note added when rows were dropped for size. `structuredContent` carries
   * `{ columns, rows, total, truncated }` with exactly the rows the text shows.
   */
  table(rows: Row[], opts: TableOptions): ToolResult;
  /** Always-parseable JSON in both channels; shrinks the profile's shrinkable arrays first. */
  json(value: unknown): ToolResult;
  /** An error in the caller's format, marked `isError`. */
  error(message: string, asJson: boolean): ToolResult;
  truncateText(text: string, limit?: number): string;
  truncateJson(value: unknown, limit?: number): string;
  /** A short upstream string made safe inside one Markdown line. */
  sanitizeInline(value: unknown): string;
  /** Upstream free text fenced as data, not instructions. */
  wrapUntrusted(text: string): string;
  safeUrlText(url: unknown): string;
  formatDate(value: string): string;
  formatBytes(bytes: number | undefined): string;
}

export interface EngineConfig {
  /** A setting by its unprefixed name ("ALLOWED_DOMAINS"), from the first prefix that has it. */
  get(name: string): string | undefined;
  /** The primary variable name for a setting, for messages ("EXAMPLE_ALLOWED_DOMAINS"). */
  nameOf(name: string): string;
}

export interface EngineTelemetry {
  /**
   * Add fields to this call's log line (host decides whether and where it is written). A later value replaces an
   * earlier one, except `cache_hit`: once false, it stays false for the call (one miss makes the call a miss).
   */
  note(fields: Record<string, unknown>): void;
}

export interface EngineLimits {
  characterLimit: number;
  maxResponseBytes: number;
  timeoutMs: number;
}

/** Everything a tool, resource or prompt handler may use. One per profile per server instance. */
export interface EngineContext {
  http: EngineHttp;
  cache: EngineCache;
  output: EngineOutput;
  config: EngineConfig;
  telemetry: EngineTelemetry;
  limits: EngineLimits;
}

// ---------------------------------------------------------------------------------------
// What a profile delivers

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export type ToolArgs<Shape extends ZodRawShape> = objectOutputType<Shape, ZodTypeAny>;

export interface ToolSpec<Shape extends ZodRawShape = ZodRawShape> {
  /** Full tool name as clients see it. Must start with the profile's prefix, if it has one, unless `shared`. */
  name: string;
  title?: string;
  description: string;
  /** Example calls; the core appends them to the description ("Examples:"). */
  examples?: string[];
  inputSchema: Shape;
  /** Reject unknown arguments instead of dropping them (a Zod `.strict()` object). */
  strictInput?: boolean;
  outputSchema?: ZodRawShape;
  annotations?: ToolAnnotations;
  /** A small tool the core offers to several profiles (e.g. a SPARQL query); exempt from the prefix. */
  shared?: boolean;
  /**
   * Exactly one of `handler` and `rows`.
   * `handler` returns a finished MCP result (Markdown, JSON): for tools whose output is a document.
   * `rows` returns data; the host formats it (MCP: `ctx.output.table`; a CLI: CSV/JSONL of its
   * choice). Use it for list-shaped tools, so one tool definition serves MCP and a CLI alike.
   */
  handler?(args: ToolArgs<Shape>, ctx: EngineContext): Promise<ToolResult>;
  rows?(args: ToolArgs<Shape>, ctx: EngineContext): Promise<RowsResult>;
}

/** Data from a row-level tool. Formatting (and the empty-result text) is the host's business. */
export interface RowsResult {
  rows: Row[];
  /** Which columns, in which order; default: keys of the first row. */
  columns?: string[];
  /** Shown after non-empty rows (e.g. "cut at limit N, page with offset M"). */
  notice?: string;
  /** Shown instead of rows when there are none; overrides the profile's `emptyText`. */
  emptyText?: string;
}

export interface PromptSpec<Shape extends ZodRawShape = ZodRawShape> {
  name: string;
  title?: string;
  description: string;
  argsSchema?: Shape;
  /** Tool names the prompt text tells the model to call; checked against the registered tools. */
  referencedTools: string[];
  build(args: ToolArgs<Shape>): PromptResult;
}

export interface ResourceSpec {
  name: string;
  /** RFC 6570 template, e.g. "skos://{vocab}/concept/{id}". */
  uriTemplate: string;
  title?: string;
  description?: string;
  mimeType?: string;
  read(uri: URL, variables: Record<string, string | string[]>, ctx: EngineContext): Promise<ResourceContents>;
}

/** A known backend instance with the profile's own particulars under `ext`. */
export interface InstanceEntry<Ext = unknown> {
  id: string;
  baseUrl: string;
  aliases?: string[];
  apiPath?: string;
  /** The instance moved or closed; every answer about it says so. */
  migrated?: { notice: string; docsUrl: string };
  ext: Ext;
}

export interface InstanceRegistry<Ext = unknown> {
  all(): readonly InstanceEntry<Ext>[];
  /** By id, exact base URL or alias (trailing slash and case of the host ignored). */
  find(idOrUrl: string): InstanceEntry<Ext> | undefined;
  byHostname(hostname: string): InstanceEntry<Ext> | undefined;
}

export interface Profile {
  /** "skos", "ckan". */
  id: string;
  version: string;
  /**
   * "vocab_", "ckan_". Optional: a profile whose tool names are already a user contract without a
   * prefix (e.g. a server with 43 unprefixed tools) leaves it out; names must then still be unique
   * across the deployment's profiles.
   */
  toolPrefix?: string;
  /** Per-host request policy, keyed by hostname ("data.example.org"). */
  hostPolicies?: Record<string, HostPolicy>;
  tools: ToolSpec<any>[];
  resources?: ResourceSpec[];
  prompts?: PromptSpec<any>[];
  /** Array keys JSON truncation may shrink, in sacrifice order. */
  shrinkableKeys: string[];
  /** Tool arguments the host may log. */
  telemetryFields: string[];
  /** Names the source in the untrusted-content notice ("the vocabulary service"). */
  untrustedSourceLabel: string;
  /** Default text for a row-level tool with no rows: tells the model not to invent the missing value. */
  emptyText?: string;
  /** The honest user agent for this profile's requests ("Example-MCP-Server/0.1"). */
  honestUserAgent: string;
  /**
   * Server instructions for the model: when to use this profile's tools and how to cite their answers. They are sent in the
   * initialize result (`instructions`); a client may pass them to the model, and decides how much weight they get. Model-facing text, so the profile
   * owns it; build it from the deployment's own data (e.g. its list of instances), never name a deployment in code.
   * The host joins the instructions of its profiles with `serverInstructions`.
   */
  instructions?: string;
  /** A hint for the model about an error from this profile's tools, or null for the generic text. */
  describeError?(error: unknown, toolName: string): string | null;
}
