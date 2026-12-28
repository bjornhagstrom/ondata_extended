/**
 * ondata/ckan-mcp-server at the baseline (`ONDATA_COMMIT`), loaded in-process from a local clone, as the reference for
 * the black-box parity check (docs/test-parity.md, principle 3).
 *
 * Its HTTP layer takes the axios path on Node and the fetch path elsewhere, deciding per call
 * from `process.versions.node` (src/utils/http.ts:545-547 at 2adfb40). `withOndataFetchPath` hides that
 * value for the duration of a call, so ondata uses its fetch path, the one its hosted Worker
 * runs, and both servers can be fed from the same recorded `fetch` answers. Side effect: ondata's
 * stderr audit log (http.ts:501) is off during the call; it writes nothing to tool output.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export const ONDATA_REPO = process.env.ONDATA_REPO ?? resolve(import.meta.dirname, "../../../../../ondata-ckan-mcp-server/repo");
export const ONDATA_COMMIT = "2adfb4072a6e3ee628166e9d7137f8468ccec9b9";

/** True when the clone is present. Throws when it is present but on another commit: never a silent wrong reference. */
export function ondataAvailable(): boolean {
  if (!existsSync(`${ONDATA_REPO}/src/server.ts`) || !existsSync(`${ONDATA_REPO}/node_modules/@modelcontextprotocol/sdk`)) return false;
  const head = execFileSync("git", ["-C", ONDATA_REPO, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (head !== ONDATA_COMMIT) {
    throw new Error(`parity reference clone ${ONDATA_REPO} is at ${head}, expected ${ONDATA_COMMIT}`);
  }
  return true;
}

/** Everything a client can observe of one call, compared as a whole. */
export interface Observed {
  text: string;
  isError: boolean;
  /** Tools: `structuredContent`; resources: `mimeType` per content; prompts: `role` per message. */
  extra: unknown;
}

export interface McpCaller {
  callTool(name: string, args: Record<string, unknown>): Promise<Observed>;
  readResource(uri: string): Promise<Observed>;
  getPrompt(name: string, args: Record<string, string>): Promise<Observed>;
  /** tools/list as a client sees it, by name. */
  listTools(): Promise<Record<string, unknown>>;
  /** prompts/list and resources/templates/list, by name. */
  listPrompts(): Promise<Record<string, unknown>>;
  listResourceTemplates(): Promise<Record<string, unknown>>;
}

type AnyClient = {
  callTool(req: unknown): Promise<{ content: { text?: string }[]; isError?: boolean; structuredContent?: unknown }>;
  readResource(req: unknown): Promise<{ contents: { text?: string; mimeType?: string; uri?: string }[] }>;
  getPrompt(req: unknown): Promise<{ messages: { role: string; content: { text?: string } }[] }>;
  listTools(): Promise<{ tools: { name: string }[] }>;
  listPrompts(): Promise<{ prompts: { name: string }[] }>;
  listResourceTemplates(): Promise<{ resourceTemplates: { name: string }[] }>;
};

/** One observation shape for both servers' clients. */
export function observe(client: AnyClient): McpCaller {
  return {
    async callTool(name, args) {
      const r = await client.callTool({ name, arguments: args });
      return { text: r.content.map((c) => c.text ?? "").join("\n"), isError: r.isError === true, extra: r.structuredContent ?? null };
    },
    async readResource(uri) {
      const r = await client.readResource({ uri });
      return { text: r.contents.map((c) => c.text ?? "").join("\n"), isError: false, extra: r.contents.map((c) => ({ uri: c.uri, mimeType: c.mimeType ?? null })) };
    },
    async getPrompt(name, args) {
      const r = await client.getPrompt({ name, arguments: args });
      return { text: r.messages.map((m) => m.content.text ?? "").join("\n"), isError: false, extra: r.messages.map((m) => m.role) };
    },
    async listTools() {
      const r = await client.listTools();
      return Object.fromEntries(r.tools.map((t) => [t.name, t]));
    },
    async listPrompts() {
      const r = await client.listPrompts();
      return Object.fromEntries(r.prompts.map((t) => [t.name, t]));
    },
    async listResourceTemplates() {
      const r = await client.listResourceTemplates();
      return Object.fromEntries(r.resourceTemplates.map((t) => [t.name, t]));
    }
  };
}

/** Run `fn` with ondata on its fetch path. Never run two of these concurrently. */
export async function withOndataFetchPath<T>(fn: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process.versions, "node")!;
  Object.defineProperty(process.versions, "node", { value: undefined, configurable: true });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process.versions, "node", original);
  }
}

/** ondata's server behind an in-memory MCP client from its own SDK copy. */
export async function ondataClient(): Promise<McpCaller & { setDnsResolver(fn: unknown): void; resetState(): void }> {
  const { createServer, registerAll } = await import(`${ONDATA_REPO}/src/server.ts`);
  const http = await import(`${ONDATA_REPO}/src/utils/http.ts`);
  const scheming = await import(`${ONDATA_REPO}/src/utils/scheming.ts`);
  const { Client } = await import(`${ONDATA_REPO}/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { InMemoryTransport } = await import(`${ONDATA_REPO}/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js`);
  const server = createServer();
  registerAll(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "parity", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const caller = observe(client);
  return {
    setDnsResolver: (fn) => http.__setDnsResolverForTests(fn),
    // Module state that would make a case depend on the cases before it: the remembered
    // "this portal has no scheming schema" (src/utils/scheming.ts:147).
    resetState: () => scheming.__resetSchemaCacheForTests(),
    callTool: (name, args) => withOndataFetchPath(() => caller.callTool(name, args)),
    readResource: (uri) => withOndataFetchPath(() => caller.readResource(uri)),
    getPrompt: (name, args) => withOndataFetchPath(() => caller.getPrompt(name, args)),
    listTools: () => caller.listTools(),
    listPrompts: () => caller.listPrompts(),
    listResourceTemplates: () => caller.listResourceTemplates()
  };
}

/**
 * ondata on its Node path (axios, what the npm package runs), answered from the same recordings
 * through an axios adapter. Requests are matched by meaning (method, URL path, decoded query
 * pairs in order, body), because axios encodes a query differently from `URLSearchParams`
 * (`*:*` against `*%3A*`): the portal reads both the same. Redirects in a recording are followed
 * here as axios' follow-redirects would. `misses` collects requests with no recording.
 */
export async function ondataNodeClient(exchanges: { current: import("./replay.js").RecordedExchange[] }, misses: string[]): Promise<McpCaller & { setDnsResolver(fn: unknown): void; resetState(): void; used: Set<import("./replay.js").RecordedExchange> }> {
  const axiosModule = await import(`${ONDATA_REPO}/node_modules/axios/index.js`);
  const axios = axiosModule.default;
  const { AxiosError } = axiosModule;
  const used = new Set<import("./replay.js").RecordedExchange>();
  axios.defaults.adapter = async (config: { method?: string; data?: unknown; url?: string; params?: unknown; maxRedirects?: number; headers?: Record<string, unknown> }) => {
    let uri = axios.getUri(config) as string;
    const method = (config.method ?? "get").toUpperCase();
    const body = typeof config.data === "string" ? config.data : "";
    for (let hop = 0; ; hop++) {
      const want = semanticKey(method, uri, hop === 0 ? body : "");
      const e = exchanges.current.find((x) => !used.has(x) && semanticKey(...splitKey(x.key)) === want);
      if (!e) {
        misses.push(`NOT RECORDED (node path): ${want}`);
        throw new AxiosError("no recording", "ECONNREFUSED", config);
      }
      used.add(e);
      if ([301, 302, 303, 307, 308].includes(e.status) && e.headers.location && hop < (config.maxRedirects ?? 5)) {
        uri = new URL(e.headers.location, uri).toString();
        continue;
      }
      const bytes = e.bodyText !== undefined ? Buffer.from(e.bodyText, "utf8") : Buffer.from(e.bodyBase64 ?? "", "base64");
      const response = { data: bytes, status: e.status, statusText: e.statusText, headers: e.headers, config, request: {} };
      if (e.status >= 200 && e.status < 300) return response;
      throw new AxiosError(`Request failed with status code ${e.status}`, e.status >= 500 ? "ERR_BAD_RESPONSE" : "ERR_BAD_REQUEST", config, {}, response);
    }
  };
  const { createServer, registerAll } = await import(`${ONDATA_REPO}/src/server.ts`);
  const http = await import(`${ONDATA_REPO}/src/utils/http.ts`);
  const scheming = await import(`${ONDATA_REPO}/src/utils/scheming.ts`);
  const { Client } = await import(`${ONDATA_REPO}/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
  const { InMemoryTransport } = await import(`${ONDATA_REPO}/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js`);
  const server = createServer();
  registerAll(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "parity", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    ...observe(client),
    setDnsResolver: (fn) => http.__setDnsResolverForTests(fn),
    resetState: () => scheming.__resetSchemaCacheForTests(),
    /** Exchanges the adapter answered. */
    used
  };
}

function splitKey(key: string): [string, string, string] {
  const [method, url, ...rest] = key.split(" ");
  return [method, url, rest.join(" ")];
}

/** Method, origin and path, decoded query pairs in order, body. */
function semanticKey(method: string, uri: string, body: string): string {
  const u = new URL(uri);
  const pairs = [...u.searchParams.entries()].map(([k, v]) => `${k}=${v}`).join("&");
  return `${method} ${u.origin}${u.pathname} ?${pairs} ${body}`;
}
