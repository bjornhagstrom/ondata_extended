// Ported from ondata/ckan-mcp-server tests/integration/sparql.test.ts at 09e8cdc (MIT).
// Reach (docs/test-parity.md, principle 1): `querySparqlEndpoint` takes the engine context first;
// the fake `fetch` answers with real `Response` objects instead of hand-built `{ ok, status,
// headers: { get }, json }` objects, because the core client reads status, headers and the body
// stream of what fetch returns; the request is asserted on the headers the core hands to fetch
// (a `Headers` object, read through `fetchedHeaders`) instead of a plain header object. The
// expected values are ondata's.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { formatSparqlMarkdown, formatSparqlJson, querySparqlEndpoint as querySparqlEndpointWithCtx, validateSelectQuery, injectLimit, SPARQL_MAX_RESPONSE_BYTES, SPARQL_MAX_PARSE_LENGTH } from '../src/tools/sparql.js';
import { Parser as SparqlParser } from '@traqula/parser-sparql-1-1';
import { __setDnsResolverForTests, summarizeToolError } from '@ondata-extended/core';
import { ckanContext, ckanEngine, fetchedHeaders } from './helpers.js';

const querySparqlEndpoint = (endpointUrl: string, query: string) => querySparqlEndpointWithCtx(ckanContext(), endpointUrl, query);

/** A redirect as fetch returns it with `redirect: "manual"`. */
const redirect = (status: number, location: string) => new Response(null, { status, statusText: status === 302 ? 'Found' : 'Moved', headers: { location } });

describe('sparql_query', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    vi.clearAllMocks();
    // Default: resolve every hostname to a public IP so tests stay offline.
    __setDnsResolverForTests(async () => [{ address: '93.184.216.34', family: 4 }]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(() => {
    __setDnsResolverForTests(null);
  });

  const mockFetch = (payload: unknown, ok = true, status = 200) => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => new Response(JSON.stringify(payload), {
      status,
      statusText: ok ? 'OK' : 'Bad Request'
    }));
  };

  const sampleSparqlResponse = {
    head: { vars: ['publisherName', 'count'] },
    results: {
      bindings: [
        { publisherName: { type: 'literal', value: 'ISTAT' }, count: { type: 'literal', value: '42' } },
        { publisherName: { type: 'literal', value: 'ISPRA' }, count: { type: 'literal', value: '10' } }
      ]
    }
  };

  describe('querySparqlEndpoint', () => {
    it('sends POST with sparql-query content-type and accepts json', async () => {
      mockFetch(sampleSparqlResponse);

      await querySparqlEndpoint('https://data.europa.eu/sparql', 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 1');

      const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
      expect(fetchMock).toHaveBeenCalledWith(
        'https://data.europa.eu/sparql',
        expect.objectContaining({
          method: 'POST',
          body: 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 1'
        })
      );
      expect(fetchedHeaders(fetchMock as never)).toEqual(expect.objectContaining({
        'content-type': 'application/sparql-query; charset=utf-8',
        'accept': 'application/sparql-results+json'
      }));
    });

    it('returns parsed SPARQL results', async () => {
      mockFetch(sampleSparqlResponse);

      const result = await querySparqlEndpoint('https://data.europa.eu/sparql', 'SELECT * WHERE { }');

      expect(result.head.vars).toEqual(['publisherName', 'count']);
      expect(result.results.bindings).toHaveLength(2);
      expect(result.results.bindings[0].publisherName.value).toBe('ISTAT');
    });

    it('rejects non-HTTPS endpoints', async () => {
      await expect(
        querySparqlEndpoint('http://insecure.example.com/sparql', 'SELECT * WHERE { }')
      ).rejects.toThrow('Only HTTPS endpoints are allowed');
    });

    it('rejects private IP endpoints (SSRF prevention)', async () => {
      await expect(
        querySparqlEndpoint('https://169.254.169.254/sparql', 'SELECT * WHERE { }')
      ).rejects.toThrow('private/internal');
    });

    it('rejects hostnames that RESOLVE to an internal IP (DNS-name bypass)', async () => {
      __setDnsResolverForTests(async () => [{ address: '127.0.0.1', family: 4 }]);
      await expect(
        querySparqlEndpoint('https://internal.lvh.me/sparql', 'SELECT * WHERE { }')
      ).rejects.toThrow('private/internal');
    });

    it('does NOT follow a redirect to an internal host (redirect SSRF)', async () => {
      // Public endpoint resolves fine, but 302-redirects to cloud metadata.
      __setDnsResolverForTests(async (hostname: string) =>
        hostname === '169.254.169.254'
          ? [{ address: '169.254.169.254', family: 4 }]
          : [{ address: '93.184.216.34', family: 4 }]
      );
      (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => redirect(302, 'https://169.254.169.254/latest/meta-data/'));

      await expect(
        querySparqlEndpoint('https://attacker.example/sparql', 'SELECT * WHERE { }')
      ).rejects.toThrow('private/internal');
    });

    it('rejects a redirect to a non-HTTPS URL', async () => {
      (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => redirect(301, 'http://data.europa.eu/sparql'));

      await expect(
        querySparqlEndpoint('https://data.europa.eu/sparql', 'SELECT * WHERE { }')
      ).rejects.toThrow('non-HTTPS');
    });

    it('throws on HTTP error response', async () => {
      mockFetch({ error: 'bad query' }, false, 400);

      await expect(
        querySparqlEndpoint('https://data.europa.eu/sparql', 'INVALID QUERY')
      ).rejects.toThrow('SPARQL endpoint error (400)');
    });

    // From ondata 3369eac (#593), ported ahead of the baseline (docs/test-parity.md, D14).
    const answer = (body: BodyInit, status = 400, statusText = 'Bad Request', headers: Record<string, string> = {}) =>
      (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => new Response(body, { status, statusText, headers }));

    it('includes the endpoint\'s own reason for a 400', async () => {
      answer('SPARQL-QUERY: queryStr=SELECT ?a WHERE {VALUES ?a {(<x>)}}\n'
        + 'java.util.concurrent.ExecutionException: org.openrdf.query.MalformedQueryException: Encountered " "(" "( "" at line 1, column 65.\n'
        + 'Was expecting one of:\n    "}" ...');
      const err = await querySparqlEndpoint('https://query.wikidata.org/sparql', 'SELECT ?a WHERE {VALUES ?a {(<x>)}}').catch(e => e);
      expect(err.message).toBe('SPARQL endpoint error (400): Bad Request: Encountered " "(" "( "" at line 1, column 65.');
    });

    it('reads the reason from the head of a large error body', async () => {
      // Wikidata's parse errors run to ~9 KB of stack trace after the message.
      answer('SPARQL-QUERY: queryStr=SELECT\njava.util.concurrent.ExecutionException: MalformedQueryException: Encountered "(" at line 1, column 65.\n'
        + '    at x.y.z\n'.repeat(2000));
      const err = await querySparqlEndpoint('https://query.wikidata.org/sparql', 'SELECT * WHERE { }').catch(e => e);
      expect(err.message).toBe('SPARQL endpoint error (400): Bad Request: Encountered "(" at line 1, column 65.');
    });

    it('skips a multiline query echo to reach the exception', async () => {
      answer('SPARQL-QUERY: queryStr=PREFIX schema: <http://schema.org/>\nSELECT ?a WHERE {\n  VALUES ?a {(<x>)}\n}\nLIMIT 25\n'
        + 'java.util.concurrent.ExecutionException: org.openrdf.query.MalformedQueryException: Encountered " "(" "( "" at line 3, column 14.\n'
        + 'Was expecting one of:');
      const err = await querySparqlEndpoint('https://query.wikidata.org/sparql', 'SELECT * WHERE { }').catch(e => e);
      expect(err.message).toBe('SPARQL endpoint error (400): Bad Request: Encountered " "(" "( "" at line 3, column 14.');
    });

    it('takes the first line of a Virtuoso error body', async () => {
      answer("Virtuoso 37000 Error SP030: SPARQL compiler, line 2: syntax error at '(' before '<x>'\n\nSPARQL query:\nSELECT ...");
      const err = await querySparqlEndpoint('https://lod.dati.gov.it/sparql', 'SELECT ?a WHERE {}').catch(e => e);
      expect(err.message).toBe("SPARQL endpoint error (400): Bad Request: Virtuoso 37000 Error SP030: SPARQL compiler, line 2: syntax error at '(' before '<x>'");
    });

    it('leaves out an HTML error page', async () => {
      answer('<html><body>502 Bad Gateway</body></html>', 502, 'Bad Gateway', { 'content-type': 'text/html' });
      const err = await querySparqlEndpoint('https://query.wikidata.org/sparql', 'SELECT * WHERE { }').catch(e => e);
      expect(err.message).toBe('SPARQL endpoint error (502): Bad Gateway');
    });

    it('caps a long reason', async () => {
      answer('x'.repeat(5000));
      const err = await querySparqlEndpoint('https://query.wikidata.org/sparql', 'SELECT * WHERE { }').catch(e => e);
      expect(err.message.length).toBeLessThan(400);
      // sharper than ondata's check, which an implementation without a reason also passes
      expect(err.message).toBe(`SPARQL endpoint error (400): Bad Request: ${'x'.repeat(300)}…`);
    });

    it('reads only the first 4 KB: an exception after them is not seen', async () => {
      answer('SPARQL-QUERY: queryStr=SELECT\n' + 'WHERE { ?s ?p ?o }\n'.repeat(250)
        + 'java.util.concurrent.ExecutionException: MalformedQueryException: too late\n');
      const err = await querySparqlEndpoint('https://query.wikidata.org/sparql', 'SELECT * WHERE { }').catch(e => e);
      expect(err.message).toBe('SPARQL endpoint error (400): Bad Request');
    });

    it('keeps the reason of an error body larger than the 64 KiB error cap', async () => {
      answer("Virtuoso 37000 Error SP030: syntax error\n" + 'x'.repeat(100 * 1024));
      const err = await querySparqlEndpoint('https://lod.dati.gov.it/sparql', 'SELECT * WHERE { }').catch(e => e);
      expect(err.message).toBe('SPARQL endpoint error (400): Bad Request: Virtuoso 37000 Error SP030: syntax error');
    });

    it('answers with the reason at once when the body stalls after the first 4 KB', async () => {
      (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new TextEncoder().encode("Virtuoso 37000 Error SP030: syntax error\n" + 'x'.repeat(5000))); /* then nothing */ }
      }), { status: 400, statusText: 'Bad Request' }));
      const err = await querySparqlEndpoint('https://lod.dati.gov.it/sparql', 'SELECT * WHERE { }').catch(e => e);
      expect(err.message).toBe('SPARQL endpoint error (400): Bad Request: Virtuoso 37000 Error SP030: syntax error');
    });

    // ondata mocks fetch rejecting with an AbortError; here the core's own 15 s deadline fires on a
    // fetch that never answers. That the deadline also covers a body stalling after the headers
    // (ondata's separate case) is shown in packages/core/tests/client.test.ts ("stall-body").
    it('reports a timeout as such', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation((_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')))));
        const pending = querySparqlEndpoint('https://query.wikidata.org/sparql', 'SELECT * WHERE { }').catch(e => e);
        await vi.advanceTimersByTimeAsync(15000);
        const err = await pending;
        expect(err.message).toBe('The endpoint did not answer within 15 seconds (timeout). Simplify the query (fewer VALUES, a LIMIT, no OPTIONAL over large sets) or retry later.');
        expect(err.cause).toBeInstanceOf(DOMException);
        expect(summarizeToolError(`SPARQL query failed:\n${err.message}`).error_kind).toBe('timeout');
      } finally {
        vi.useRealTimers();
      }
    });

    // ondata's stalled-body case: the headers of a 400 arrive, the body never does. The core ends the
    // read at its deadline and the error has the status without a reason, as in ondata.
    it('stops waiting for an error body that stalls past the timeout', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (_url: string, init?: RequestInit) => {
          const stalled = new ReadableStream<Uint8Array>({
            start(controller) { init?.signal?.addEventListener('abort', () => controller.error(new DOMException('This operation was aborted', 'AbortError'))); }
          });
          return new Response(stalled, { status: 400, statusText: 'Bad Request' });
        });
        const pending = querySparqlEndpoint('https://query.wikidata.org/sparql', 'SELECT * WHERE { }').catch(e => e);
        await vi.advanceTimersByTimeAsync(15000);
        const err = await pending;
        expect(err.message).toBe('SPARQL endpoint error (400): Bad Request');
      } finally {
        vi.useRealTimers();
      }
    });

    it('classifies an endpoint HTTP error as upstream_http', () => {
      expect(summarizeToolError('SPARQL query failed:\nSPARQL endpoint error (400): Bad Request').error_kind).toBe('upstream_http');
    });

    it('throws on network error', async () => {
      (fetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network failure'));

      await expect(
        querySparqlEndpoint('https://data.europa.eu/sparql', 'SELECT * WHERE { }')
      ).rejects.toThrow('Network failure');
    });

    // GHSA-3x8h (ondata 55e6f57, #616, D18): a hostile endpoint must not be able to buffer an
    // unbounded body. Reach: a real `Response` with a declared length and a body whose `cancel` is
    // watched, instead of ondata's hand-built object (the core reads the body stream).
    it('rejects a response whose Content-Length exceeds the cap', async () => {
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ pull() { /* never sends: the cap must decide first */ }, cancel });
      (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(new Response(body, {
        status: 200,
        statusText: 'OK',
        headers: { 'content-length': String(SPARQL_MAX_RESPONSE_BYTES + 1) }
      }));

      await expect(
        querySparqlEndpoint('https://data.europa.eu/sparql', 'SELECT * WHERE { }')
      ).rejects.toThrow('SPARQL response too large');
      // The refused body is released, not left open on the endpoint's connection.
      expect(cancel).toHaveBeenCalled();
    });

    it('stops reading a body without Content-Length once it passes the cap', async () => {
      const chunk = new Uint8Array(1024 * 1024).fill(0x20);
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          // Endless: the reader has to stop on its own.
          sent += chunk.byteLength;
          controller.enqueue(chunk);
        }
      });
      (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(new Response(body, { status: 200 }));

      await expect(
        querySparqlEndpoint('https://data.europa.eu/sparql', 'SELECT * WHERE { }')
      ).rejects.toThrow('SPARQL response too large');
      expect(sent).toBeLessThanOrEqual(SPARQL_MAX_RESPONSE_BYTES + 2 * chunk.byteLength);
    });

    // Real fetch, real gzip: the cap counts decoded bytes, so a small compressed body
    // that inflates past it is refused too.
    it('stops a gzip bomb by its decoded size', async () => {
      const { createServer } = await import('node:http');
      const { gzipSync } = await import('node:zlib');
      const bomb = gzipSync(Buffer.alloc(SPARQL_MAX_RESPONSE_BYTES * 2, 0x20));
      const server = createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/sparql-results+json', 'content-encoding': 'gzip' });
        res.end(bomb);
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      const realFetch = (await import('undici')).fetch;
      // Send the request to the local server; drop the pinned dispatcher, which would
      // connect to the fake public address the DNS stub returns.
      (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (_url: string, init: Record<string, unknown>) => {
          const { dispatcher: _d, ...rest } = init ?? {};
          return realFetch(`http://127.0.0.1:${port}/`, rest as never);
        }
      );
      try {
        expect(bomb.byteLength).toBeLessThan(SPARQL_MAX_RESPONSE_BYTES);
        await expect(
          querySparqlEndpoint('https://data.europa.eu/sparql', 'SELECT * WHERE { }')
        ).rejects.toThrow('SPARQL response too large');
      } finally {
        server.close();
      }
    });

    it('parses a streamed body under the cap', async () => {
      (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(
        new Response(JSON.stringify(sampleSparqlResponse), { status: 200 })
      );

      const result = await querySparqlEndpoint('https://data.europa.eu/sparql', 'SELECT * WHERE { }');
      expect(result.results.bindings).toHaveLength(2);
    });

    // Not in ondata: a deployment cap below 8 MiB keeps the core's message, which does not name 8 MiB.
    it('keeps the core message when a lower deployment cap fires', async () => {
      (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(new Response(' '.repeat(2 * 1024 * 1024), { status: 200 }));
      const ctx = ckanContext(ckanEngine({ CKAN_MAX_RESPONSE_BYTES: String(1024 * 1024) }));
      const err = await querySparqlEndpointWithCtx(ctx, 'https://data.europa.eu/sparql', 'SELECT * WHERE { }').then(() => new Error('resolved'), (e: Error) => e);
      expect(err.message).toMatch(/^Response too large/);
    });

    // Not in ondata: the cap is this call's only. The same body under the core's own cap is read.
    it('reads a body just under the cap', async () => {
      const pad = ' '.repeat(SPARQL_MAX_RESPONSE_BYTES - 200);
      (fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(new Response(`${pad}{"head":{"vars":[]},"results":{"bindings":[]}}`, { status: 200 }));

      const result = await querySparqlEndpoint('https://data.europa.eu/sparql', 'SELECT * WHERE { }');
      expect(result.results.bindings).toEqual([]);
    });
  });

  describe('formatSparqlMarkdown', () => {
    it('renders a markdown table with header and rows', () => {
      const md = formatSparqlMarkdown(sampleSparqlResponse, 'https://example.com/sparql');

      expect(md).toContain('# SPARQL Query Results');
      expect(md).toContain('**Endpoint**: https://example.com/sparql');
      expect(md).toContain('**Rows**: 2');
      expect(md).toContain('| publisherName | count |');
      expect(md).toContain('| ISTAT | 42 |');
      expect(md).toContain('| ISPRA | 10 |');
    });

    it('shows no results message when bindings is empty', () => {
      const empty = { head: { vars: ['s'] }, results: { bindings: [] } };
      const md = formatSparqlMarkdown(empty, 'https://example.com/sparql');

      expect(md).toContain('**Rows**: 0');
      expect(md).toContain('_No results_');
    });

    it('escapes pipe characters in values', () => {
      const data = {
        head: { vars: ['label'] },
        results: { bindings: [{ label: { type: 'literal', value: 'foo|bar' } }] }
      };
      const md = formatSparqlMarkdown(data, 'https://example.com/sparql');

      expect(md).toContain('foo\\|bar');
    });

    it('handles missing binding values with empty string', () => {
      const data = {
        head: { vars: ['a', 'b'] },
        results: { bindings: [{ a: { type: 'literal', value: 'only-a' } }] }
      };
      const md = formatSparqlMarkdown(data, 'https://example.com/sparql');

      expect(md).toContain('| only-a |  |');
    });
  });

  describe('validateSelectQuery', () => {
    it('accepts a plain SELECT query', () => {
      expect(() => validateSelectQuery('SELECT ?s WHERE { ?s ?p ?o }')).not.toThrow();
    });

    it('accepts SELECT with PREFIX declarations before it', () => {
      expect(() => validateSelectQuery('PREFIX ex: <http://example.org/>\nSELECT ?s WHERE { }')).not.toThrow();
    });

    it('accepts SELECT case-insensitively', () => {
      expect(() => validateSelectQuery('select ?s where { }')).not.toThrow();
    });

    it('rejects a CONSTRUCT query', () => {
      expect(() => validateSelectQuery('CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }')).toThrow('Only SELECT queries are supported');
    });

    it('rejects an ASK query', () => {
      expect(() => validateSelectQuery('ASK { ?s ?p ?o }')).toThrow('Only SELECT queries are supported');
    });

    it('rejects a query with no keyword', () => {
      expect(() => validateSelectQuery('{ ?s ?p ?o }')).toThrow('Only SELECT queries are supported');
    });

    it('ignores SELECT in a comment', () => {
      expect(() => validateSelectQuery('# SELECT ?s WHERE { }\nCONSTRUCT { } WHERE { }')).toThrow('Only SELECT queries are supported');
    });

    // From ondata 3369eac: ten Wikidata SELECTs were rejected because the `#` closing the rdfs:
    // namespace IRI was read as a comment, taking the SELECT on the same line with it.
    it('accepts SELECT after a namespace IRI ending in # on the same line', () => {
      expect(() => validateSelectQuery(
        'PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> PREFIX skos: <http://www.w3.org/2004/02/skos/core#> SELECT ?s WHERE { ?s ?p ?o }'
      )).not.toThrow();
    });

    it('does not read a # inside a string literal as a comment', () => {
      expect(() => validateSelectQuery('PREFIX x: <http://x/> SELECT ?s WHERE { ?s ?p "a#b" }')).not.toThrow();
      expect(() => validateSelectQuery("PREFIX x: <http://x/> SELECT ?s WHERE { ?s ?p 'a#b' }")).not.toThrow();
      // Under the keyword test (D14) these two passed, a "#" in a string before the SELECT; parsed (D26), an ASK
      // followed by a SELECT is two queries and not SPARQL.
      expect(() => validateSelectQuery('PREFIX x: <http://x/> BASE <http://y/> ASK { ?s ?p "a#" } SELECT ?s WHERE { }')).toThrow('not valid SPARQL 1.1');
      expect(() => validateSelectQuery("PREFIX x: <http://x/> ASK { ?s ?p 'a#' } SELECT ?s WHERE { }")).toThrow('not valid SPARQL 1.1');
    });

    it('still ignores SELECT in a comment that follows an IRI', () => {
      expect(() => validateSelectQuery('PREFIX x: <http://x/#> # SELECT\nCONSTRUCT { } WHERE { }')).toThrow('Only SELECT queries are supported');
    });

    // GHSA-2j83: an Update whose WHERE holds a SELECT subquery passed the old keyword test.
    it('rejects DELETE with a SELECT subquery', () => {
      expect(() => validateSelectQuery(
        'DELETE { ?s ?p ?o } WHERE { ?s ?p ?o . { SELECT ?s ?p ?o WHERE { ?s ?p ?o } LIMIT 1 } }'
      )).toThrow('Only SELECT queries are supported');
    });

    it('rejects INSERT with a SELECT subquery', () => {
      expect(() => validateSelectQuery(
        'INSERT { <http://x/a> <http://x/b> ?o } WHERE { { SELECT ?o WHERE { ?s ?p ?o } LIMIT 1 } }'
      )).toThrow('Only SELECT queries are supported');
    });

    it('rejects DROP ALL followed by a SELECT-bearing operation', () => {
      expect(() => validateSelectQuery(
        'DROP ALL ; DELETE { ?s ?p ?o } WHERE { { SELECT ?s ?p ?o WHERE { ?s ?p ?o } } }'
      )).toThrow('Only SELECT queries are supported');
    });

    it('rejects a SELECT followed by an update operation', () => {
      expect(() => validateSelectQuery('SELECT ?s WHERE { ?s ?p ?o } ; DROP ALL')).toThrow('Only SELECT queries are supported');
    });

    it('rejects CLEAR and DELETE WHERE', () => {
      expect(() => validateSelectQuery('CLEAR DEFAULT')).toThrow('Only SELECT queries are supported');
      expect(() => validateSelectQuery('DELETE WHERE { ?s ?p ?o }')).toThrow('Only SELECT queries are supported');
    });

    it('rejects DESCRIBE', () => {
      expect(() => validateSelectQuery('DESCRIBE <http://x/a>')).toThrow('Only SELECT queries are supported');
    });

    // Wikidata and Virtuoso predefine prefixes that real queries use without declaring them.
    it('accepts SELECT using undeclared endpoint prefixes', () => {
      expect(() => validateSelectQuery(
        'SELECT ?item ?label WHERE { ?item wdt:P31 wd:Q5 ; rdfs:label ?label . ?label bif:contains "roma" . SERVICE wikibase:label { bd:serviceParam wikibase:language "it" } } LIMIT 5'
      )).not.toThrow();
    });

    it('accepts SELECT with a subquery, aggregates and variables named like update keywords', () => {
      expect(() => validateSelectQuery(
        'SELECT ?add (COUNT(?move) AS ?n) WHERE { { SELECT ?add ?move WHERE { ?add ?p ?move } LIMIT 10 } } GROUP BY ?add'
      )).not.toThrow();
    });

    it('rejects text that is not SPARQL', () => {
      expect(() => validateSelectQuery('SELECT everything please')).toThrow('not valid SPARQL 1.1');
    });

    // D26 (ours, now ondata's 34a867e, D28): the parse reads the query with runs of blanks shortened, and only up to a length.
    it('gives the parser the query with each run of blanks shortened', () => {
      const parse = vi.spyOn(SparqlParser.prototype, 'parse');
      try {
        validateSelectQuery('SELECT ?s\t\t WHERE  {\r\n  ?s ?p ?o # note\n\n }   ');
        expect(parse.mock.calls.at(-1)?.[0]).toBe('SELECT ?s WHERE {\n?s ?p ?o # note\n} ');
      } finally {
        parse.mockRestore();
      }
    });

    it('refuses a query longer than the checked length, counting each run of blanks once', () => {
      // A valid SELECT of exactly `length` characters, padded with a comment.
      const ofLength = (length: number) => {
        const head = 'SELECT ?s WHERE { ?s ?p ?o ';
        const tail = '\n}';
        return head + '#'.padEnd(length - head.length - tail.length, 'c') + tail;
      };
      expect(ofLength(SPARQL_MAX_PARSE_LENGTH)).toHaveLength(SPARQL_MAX_PARSE_LENGTH);
      expect(() => validateSelectQuery(ofLength(SPARQL_MAX_PARSE_LENGTH))).not.toThrow();
      expect(() => validateSelectQuery(ofLength(SPARQL_MAX_PARSE_LENGTH + 1))).toThrow('Only SELECT queries of at most 6000 characters are supported');
      // Blanks beyond the first of each run do not count.
      expect(() => validateSelectQuery('SELECT ?s WHERE {' + ' '.repeat(50_000) + '?s ?p ?o }')).not.toThrow();
    });

    it('gives the same verdict whatever the length of each run of blanks', () => {
      // ok: accepted; type: a query or update that is not SELECT; parse: not SPARQL 1.1.
      const queries: [string, 'ok' | 'type' | 'parse'][] = [
        ['SELECT ?s WHERE { ?s ?p ?o }', 'ok'],
        ['PREFIX x: <http://x/#> # SELECT\nCONSTRUCT { } WHERE { }', 'type'],
        ['# SELECT ?s WHERE { }\nCONSTRUCT { } WHERE { }', 'type'],
        ["PREFIX x: <http://x/> SELECT ?s WHERE { ?s ?p 'a  #b' } # tail\nLIMIT 3", 'ok'],
        ['SELECT ?s WHERE { ?s ?p """a\n\n  b""" }', 'ok'],
        ['DELETE { ?s ?p ?o } WHERE { ?s ?p ?o . { SELECT ?s ?p ?o WHERE { ?s ?p ?o } LIMIT 1 } }', 'type'],
        ['DELETE\nWHERE { ?s ?p ?o }', 'type'],
        ['INSERT DATA { <http://x/a> <http://x/b> 1 }', 'type'],
        ['SELECT ?s WHERE { ?s ?p ?o } ; DROP ALL', 'parse'],
        ['SELECT ?s WHERE { ?s ?p }', 'parse'],
        ['select ?s where { ?s a skos:Concept } # DELETE WHERE { ?s ?p ?o }', 'ok'],
        ['SELECT ?s WHERE { ?s ?p ?o } # tail\n; DROP ALL', 'parse'],
        ['# only a comment\nSELECT ?s WHERE { ?s ?p ?o }', 'ok'],
        // Traqula reads NOT EXISTS only with one space between the words; shortened, longer runs pass too.
        ['SELECT ?s WHERE { ?s ?p ?o FILTER NOT EXISTS { ?s ?q ?r } }', 'ok'],
      ];
      const verdict = (q: string) => {
        try { validateSelectQuery(q); return 'ok'; } catch (e) { return (e as Error).message.includes('not valid SPARQL 1.1') ? 'parse' : 'type'; }
      };
      let seed = 7;
      const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
      const pick = (chars: string[]) => Array.from({ length: 1 + (next() % 5) }, () => chars[next() % chars.length]).join('');
      for (const [query, expected] of queries) {
        expect(verdict(query), query).toBe(expected);
        for (let round = 0; round < 5; round++) {
          // Each run grows, keeping whether it holds a line break, as the endpoint would read it.
          const grown = query.replace(/[\t\n\r ]+/g, (run) => (/[\n\r]/.test(run) ? pick([' ', '\t']) + '\r\n' + pick([' ', '\n', '\r']) : pick([' ', '\t'])));
          expect(verdict(grown), JSON.stringify(grown)).toBe(expected);
        }
      }
    });

    it('refuses a query with a codepoint escape, wherever it is', () => {
      for (const query of [
        'SELECT ?s WHERE { ?s ?p "caf\\u00e9" }',
        'SELECT ?s WHERE { ?s ?p "\\U0001F600" }',
        '# caf\\u00e9\nSELECT ?s WHERE { ?s ?p ?o }',
      ]) {
        expect(() => validateSelectQuery(query)).toThrow('uses a codepoint escape');
      }
      // A backslash followed by u but not four hex digits is no escape.
      expect(() => validateSelectQuery('SELECT ?s WHERE { ?s ?p "a\\\\user" }')).not.toThrow();
    });

    it('keeps the first three lines of the parser message, on one line', () => {
      let error: Error | undefined;
      try { validateSelectQuery('SELECT ?s WHERE { ?s ?p }'); } catch (e) { error = e as Error; }
      const lines = (error!.cause as Error).message.split('\n');
      expect(lines.length).toBeGreaterThan(3);
      expect(error!.message).toBe(`Only SELECT queries are supported, and this query is not valid SPARQL 1.1: ${lines.slice(0, 3).join(' ')}`);
    });
  });

  describe('injectLimit', () => {
    it('appends LIMIT when not present', () => {
      const result = injectLimit('SELECT ?s WHERE { ?s ?p ?o }', 50);
      expect(result).toContain('LIMIT 50');
    });

    it('does not inject LIMIT when already present', () => {
      const query = 'SELECT ?s WHERE { ?s ?p ?o } LIMIT 10';
      expect(injectLimit(query, 50)).toBe(query);
    });

    it('detects LIMIT case-insensitively', () => {
      const query = 'SELECT ?s WHERE { ?s ?p ?o } limit 5';
      expect(injectLimit(query, 50)).toBe(query);
    });

    it('trims trailing whitespace before appending LIMIT', () => {
      const result = injectLimit('SELECT ?s WHERE { ?s ?p ?o }   ', 100);
      expect(result).toMatch(/\}\nLIMIT 100$/);
    });
  });

  describe('formatSparqlJson', () => {
    it('returns count, columns, and rows', () => {
      const result = formatSparqlJson(sampleSparqlResponse);

      expect(result.count).toBe(2);
      expect(result.columns).toEqual(['publisherName', 'count']);
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0]).toEqual({ publisherName: 'ISTAT', count: '42' });
    });

    it('returns empty rows array when no bindings', () => {
      const empty = { head: { vars: ['s'] }, results: { bindings: [] } };
      const result = formatSparqlJson(empty);

      expect(result.count).toBe(0);
      expect(result.rows).toEqual([]);
    });

    it('fills missing bindings with empty string', () => {
      const data = {
        head: { vars: ['a', 'b'] },
        results: { bindings: [{ a: { type: 'literal', value: 'val-a' } }] }
      };
      const result = formatSparqlJson(data);

      expect(result.rows[0]).toEqual({ a: 'val-a', b: '' });
    });
  });
});
