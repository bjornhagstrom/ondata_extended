// Ported from ondata/ckan-mcp-server tests/integration/datastore-missing-table.test.ts at d2c6497 (#659; MIT), ahead
// of the baseline (docs/test-parity.md, D32). Reach (principle 1): the tool is called through the CKAN profile on the
// core (`ckanClient`, a new engine per call) and the portal answers through a fake `fetch`; ondata's rejected axios
// errors become the same statuses and bodies as fetch responses. One test of ours: a backtick in the source host.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __setDnsResolverForTests } from "@ondata-extended/core";
import { ckanClient, jsonResponse, mockFetch, stubPublicDns } from "./helpers.js";

const FILE = "https://dati.comune.messina.it/download/dati.xlsx";
const failure = (status: number, body: unknown) => () => jsonResponse(body, { status });
const NOT_FOUND = failure(404, { success: false, error: { __type: "Not Found Error", message: 'Non trovato: Resource "r1" was not found.' } });

let fetch: ReturnType<typeof mockFetch>;

/** The table is missing; `resource_show` answers with `resource`, or fails when it is null. */
function portal(resource: Record<string, unknown> | null, tableError: () => Response = NOT_FOUND) {
  fetch = mockFetch(async (url) => {
    if (!String(url).includes("resource_show")) return tableError();
    if (!resource) return NOT_FOUND();
    return jsonResponse({ success: true, result: { id: "r1", ...resource } });
  });
}

const lookups = () => fetch.mock.calls.filter(([url]) => String(url).includes("resource_show")).length;

async function search(args: Record<string, unknown> = {}) {
  const client = await ckanClient();
  const res = await client.callTool("ckan_datastore_search", { server_url: "https://dati.comune.messina.it", resource_id: "r1", ...args });
  return { isError: Boolean(res.isError), text: res.content[0].text };
}

// 100 of 106 such 404s in the Worker telemetry (2026-10-28 to 2026-12-24) were about a
// resource that exists, most of them marked `datastore_active: true` by the portal.
describe("ckan_datastore_search on a resource without a table", () => {
  beforeEach(() => {
    stubPublicDns();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    __setDnsResolverForTests(null);
  });

  it("gives the file, and says that the portal's flag is wrong", async () => {
    portal({ datastore_active: true, format: "XLSX", url: FILE });
    const { isError, text } = await search();
    expect(isError).toBe(true);
    expect(text).toContain("(404)");
    expect(text).toContain("The resource exists");
    expect(text).toContain("`datastore_active: true`");
    expect(text).toContain(`File (XLSX): \`${FILE}\` (link not checked)`);
    expect(text).not.toContain("pick a resource where");
    expect(text).not.toContain("comes from");
  });

  it.each([[false], [undefined]])("gives the file without blaming the flag when it is %s", async (datastore_active) => {
    portal({ datastore_active, format: "CSV", url: FILE });
    const { text } = await search();
    expect(text).toContain("The resource exists");
    expect(text).toContain(FILE);
    expect(text).not.toContain("datastore_active");
  });

  // catalogodatos.gub.uy copies the flag from datos.ose.com.uy, which has the table.
  it("names the source portal when the file comes from one", async () => {
    const id = "681ed767-d442-4200-899a-67881941f06b";
    portal({ datastore_active: true, format: "CSV", url: `https://datos.ose.com.uy/dataset/d/resource/${id}/download/x.csv` });
    const { text } = await search();
    expect(text).toContain(`\`ckan_datastore_search\` with server_url \`https://datos.ose.com.uy\` and resource_id \`${id}\``);
    expect(fetch.mock.calls.every(([url]) => String(url).startsWith("https://dati.comune.messina.it"))).toBe(true);
  });

  // Ours, not ondata's: the source portal's host is the portal's data; a backtick in it must not close the code span.
  it("keeps a backtick in the source portal's host inside its code span", async () => {
    const id = "681ed767-d442-4200-899a-67881941f06b";
    portal({ datastore_active: true, format: "CSV", url: `https://a\`b.example/dataset/d/resource/${id}/download/x.csv` });
    const { text } = await search();
    expect(text).toContain("with server_url `https://aʼb.example` and resource_id");
    expect(text).not.toContain("a`b");
  });

  it.each([["javascript:alert(1)"], [""], [undefined]])("offers no link when the URL is %s", async (url) => {
    portal({ datastore_active: true, format: "CSV", url });
    const { text } = await search();
    expect(text).toContain("The resource exists");
    expect(text).toContain("no usable file link");
    expect(text).not.toContain("javascript");
  });

  it("keeps a portal's strings on their line", async () => {
    portal({ datastore_active: true, format: "CSV\n# FORGED", url: FILE });
    expect((await search()).text).not.toMatch(/^# FORGED/m);
  });

  it("stays JSON for a JSON caller", async () => {
    portal({ datastore_active: true, format: "XLSX", url: FILE });
    const parsed = JSON.parse((await search({ response_format: "json" })).text);
    expect(parsed._error).toBe(true);
    expect(parsed.error).toContain(FILE);
  });

  it("keeps the usual hint when the resource does not exist either", async () => {
    portal(null);
    const { text } = await search();
    expect(text).toContain("Get a valid resource_id first");
    expect(lookups()).toBe(1);
  });

  it.each([
    ["another error", failure(409, { success: false, error: { message: "bad filter" } })],
    ["a 404 that is not from CKAN", failure(404, JSON.stringify("not here"))]
  ])("does not look the resource up after %s", async (_label, error) => {
    portal({ url: FILE }, error);
    expect((await search()).isError).toBe(true);
    expect(lookups()).toBe(0);
  });

  it("does not look the resource up when the search works", async () => {
    fetch = mockFetch(async () => jsonResponse({ success: true, result: { fields: [], records: [], total: 0 } }));
    expect((await search()).isError).toBe(false);
    expect(lookups()).toBe(0);
  });
});
