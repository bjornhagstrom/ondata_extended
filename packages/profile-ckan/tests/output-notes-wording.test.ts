// Ours (D31): the sentences of ondata d7c90d6, 6856a74 and d3c4a26 (#654, #655, #657) that its ported tests do not
// pin, written out as ondata has them, so that a change of wording here fails. The tools are called through the CKAN
// profile on the core and the portal answers through a fake `fetch`, as in the ported tests.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __setDnsResolverForTests } from "@ondata-extended/core";
import { ckanClient, jsonResponse, mockFetch, stubPublicDns } from "./helpers.js";

const SERVER = "https://www.dati.gov.it/opendata";
const RESOURCE = { id: "r1", name: "R1", format: "CSV", url: "https://example.org/r1.csv" };

async function call(name: string, args: Record<string, unknown>, result: unknown): Promise<string> {
  mockFetch(async () => jsonResponse({ success: true, result }));
  const client = await ckanClient();
  const res = await client.callTool(name, { server_url: SERVER, ...args });
  expect(res.isError).toBeFalsy();
  return res.content[0].text;
}

describe("wording of the D31 notes", () => {
  beforeEach(() => stubPublicDns());
  afterEach(() => {
    vi.unstubAllGlobals();
    __setDnsResolverForTests(null);
  });

  it("an empty search page that has matches", async () => {
    expect(await call("ckan_package_search", { rows: 0 }, { count: 12, results: [] }))
      .toContain("No datasets on this page: 12 match the query.\n");
  });

  it("an empty DataStore page of a table with rows", async () => {
    expect(await call("ckan_datastore_search", { resource_id: "r1", limit: 0 }, { fields: [], records: [], total: 12 }))
      .toContain("No rows returned by this call: 12 match.\n");
  });

  it("SQL that can hide rows", async () => {
    expect(await call("ckan_datastore_search_sql", { sql: 'SELECT * FROM "r1" LIMIT 0' }, { fields: [], records: [] }))
      .toContain("The query has `LIMIT 0` or an `OFFSET`: no rows here does not mean that the table is empty.\n");
  });

  it("a format filter that matches nothing", async () => {
    const dataset = { id: "d1", name: "d1", title: "D1", license_id: "cc-by", resources: [RESOURCE] };
    expect(await call("ckan_list_resources", { id: "d1", format_filter: "xlsx" }, dataset))
      .toContain("No resource has format XLSX: the dataset has 1 in other formats.\n");
  });

  it("no license on the dataset, and the warnings", async () => {
    const none = { id: "d1", name: "d1", title: "D1", resources: [RESOURCE] };
    const show = await call("ckan_package_show", { id: "d1" }, none);
    expect(show).toContain("- **License**: Not specified on the dataset\n");
    expect(show).toContain("> **Note**: The portal declares no license for this dataset or its resources. No license is assumed: check the publisher's terms before reuse.\n");
    const some = { ...none, resources: [{ ...RESOURCE, license_id: "cc-by" }, { ...RESOURCE, id: "r2" }] };
    const list = await call("ckan_list_resources", { id: "d1" }, some);
    expect(list).toContain("**Dataset License**: Not specified on the dataset\n");
    expect(list).toContain("> **Note**: 1 of 2 resources declare no license, and neither does the dataset. No license is assumed: check the publisher's terms before reuse.\n");
  });

  it("texts in several languages", async () => {
    const group = { id: "g1", name: "tran", title: { de: "Verkehr", en: "Transport" }, package_count: 1 };
    expect(await call("ckan_group_show", { id: "tran" }, group))
      .toContain("> **Note**: Texts exist in several languages (de, en) and one is shown, English when available. The portal's API has all of them.\n");
  });
});
