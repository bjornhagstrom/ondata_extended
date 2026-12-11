// Ported from ondata/ckan-mcp-server tests/unit/server-url-api-path.test.ts at fead8c9 (#617; MIT), ahead of the
// baseline (docs/test-parity.md, D19). Reach (principle 1): `makeCkanRequest` takes the engine context first and the
// portal answers through a fake `fetch`, so the URL called is read from fetch instead of axios. Expectations unchanged.
// A `server_url` copied with the API path (`.../api/3/action`) must not get the path
// appended a second time: 5 of 6 such calls on the Worker answered 404 (Nov 2026).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __setDnsResolverForTests } from "@ondata-extended/core";
import { makeCkanRequest } from "../src/utils/http.js";
import { stripApiPath, getPortalActionBase } from "../src/utils/portal-config.js";
import { getDatasetViewUrl } from "../src/utils/url-generator.js";
import { ckanContext, fetchedUrl, jsonResponse, mockFetch, stubPublicDns } from "./helpers.js";

describe('stripApiPath', () => {
  it.each([
    ['https://ckan.example.org/data/api/3/action', 'https://ckan.example.org/data'],
    ['https://ckan.example.org/data/api/3/action/', 'https://ckan.example.org/data'],
    ['https://ckan.example.org/api/3', 'https://ckan.example.org'],
    ['https://ckan.example.org/katalog/api/', 'https://ckan.example.org/katalog'],
    ['https://ckan.example.org/API/3/Action', 'https://ckan.example.org'],
  ])('%s -> %s', (input, expected) => {
    expect(stripApiPath(input)).toBe(expected);
  });

  it('leaves a portal URL alone', () => {
    expect(stripApiPath('https://ckan.example.org/data/')).toBe('https://ckan.example.org/data/');
    expect(stripApiPath('https://ckan.example.org/apiportal')).toBe('https://ckan.example.org/apiportal');
  });
});

describe('server_url with the API path', () => {
  beforeEach(() => {
    stubPublicDns();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    __setDnsResolverForTests(null);
  });

  it('calls the action once, not under a doubled API path', async () => {
    const fetchMock = mockFetch(async () => jsonResponse({ success: true, result: { count: 0, results: [] } }));

    await makeCkanRequest(ckanContext(), 'https://ckan.example.org/data/api/3/action', 'package_search', { q: 'x' });

    expect(fetchedUrl(fetchMock).split('?')[0]).toBe('https://ckan.example.org/data/api/3/action/package_search');
  });

  it('builds links from the portal root', () => {
    expect(getPortalActionBase('https://ckan.example.org/data/api/3/action')).toBe('https://ckan.example.org/data/api/3/action');
    expect(getDatasetViewUrl('https://ckan.example.org/data/api/3', { id: '1', name: 'd' })).toBe('https://ckan.example.org/data/dataset/d');
  });

  it('keeps the configured link template of a known portal', () => {
    // dati.gov.it has its own dataset page; the default `{server_url}/dataset/{name}` is wrong there.
    expect(getDatasetViewUrl('https://www.dati.gov.it/opendata/api/3/action', { id: 'abc', name: 'd' }))
      .toBe(getDatasetViewUrl('https://www.dati.gov.it/opendata', { id: 'abc', name: 'd' }));
    expect(getDatasetViewUrl('https://www.dati.gov.it/opendata/api/3/action', { id: 'abc', name: 'd' }))
      .toContain('view-dataset');
  });
});
