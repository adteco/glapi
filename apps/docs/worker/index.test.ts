import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { legacyRedirect, prefersMarkdown } from './index.ts';

test('serves docs, search indexes, JS and Markdown through the /docs base path', async () => {
  for (const suffix of [
    '',
    '/pagefind/pagefind.js',
    '/_astro/main.js',
    '/getting-started/index.md',
    '/llms.txt',
    '/llms-full.txt',
    '/openapi.json',
    '/reference/api/openapi.json',
  ]) {
    const paths: string[] = [];
    const response = await worker.fetch(
      new Request(`https://docs.example/docs${suffix}`),
      {
        ASSETS: {
          async fetch(request) {
            paths.push(new URL(request.url).pathname);
            return new Response('glapi-docs');
          },
        },
      }
    );
    assert.equal(response.status, 200);
    assert.deepEqual(paths, [`/docs${suffix}`]);
  }
});

test('redirects the origin homepage to /docs', async () => {
  const response = await worker.fetch(new Request('https://docs.example/'), {
    ASSETS: {
      async fetch() {
        throw new Error('must not access assets');
      },
    },
  });
  assert.equal(response.headers.get('location'), 'https://docs.example/docs');
});

test('serves public discovery files at the standalone origin root', async () => {
  for (const name of ['llms.txt', 'llms-full.txt', 'openapi.json', 'robots.txt']) {
    const paths: string[] = [];
    const response = await worker.fetch(
      new Request(`https://docs.example/${name}`),
      {
        ASSETS: {
          async fetch(request) {
            paths.push(new URL(request.url).pathname);
            return new Response('artifact');
          },
        },
      }
    );
    assert.equal(response.status, 200);
    assert.deepEqual(paths, [`/docs/${name}`]);
  }
});

test('serves agent discovery files at the origin root, outside the /docs base', async () => {
  for (const [name, type] of [
    ['ard.json', 'application/json'],
    ['ai-catalog.json', 'application/json'],
    ['api-catalog', 'application/linkset+json'],
  ]) {
    const paths: string[] = [];
    const response = await worker.fetch(
      new Request(`https://docs.example/.well-known/${name}`),
      {
        ASSETS: {
          async fetch(request) {
            paths.push(new URL(request.url).pathname);
            return new Response('{}', {
              headers: { 'content-type': 'application/octet-stream' },
            });
          },
        },
      }
    );
    assert.equal(response.status, 200);
    assert.deepEqual(paths, [`/.well-known/${name}`]);
    assert.equal(response.headers.get('content-type'), type);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
  }
});

test('still redirects unknown origin-root paths to /docs', async () => {
  for (const path of ['/.well-known/security.txt', '/sitemap.xml', '/pricing']) {
    const response = await worker.fetch(new Request(`https://docs.example${path}`), {
      ASSETS: {
        async fetch() {
          throw new Error('must not access assets');
        },
      },
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), 'https://docs.example/docs');
  }
});

test('serves public MCP through Nimbus rather than the asset fallback', async () => {
  for (const path of ['/docs/mcp', '/docs/mcp/server-card']) {
    const response = await worker.fetch(
      new Request(`https://docs.example${path}`),
      {
        ASSETS: {
          async fetch() {
            throw new Error('must reach Nimbus');
          },
        },
      },
      async () => new Response('Nimbus result')
    );
    assert.equal(await response.text(), 'Nimbus result');
  }
});

test('prefers Markdown only when it outranks HTML and wildcards', () => {
  assert.equal(prefersMarkdown('text/markdown'), true);
  assert.equal(prefersMarkdown('text/markdown, text/html;q=0.9'), true);
  assert.equal(prefersMarkdown('text/markdown;q=0.8, */*;q=0.1'), true);
  assert.equal(prefersMarkdown(null), false);
  assert.equal(prefersMarkdown('text/html,application/xhtml+xml,*/*;q=0.8'), false);
  assert.equal(prefersMarkdown('text/html, text/markdown;q=0.5'), false);
  assert.equal(prefersMarkdown('text/markdown, text/html'), false);
  assert.equal(prefersMarkdown('text/markdown;q=bogus'), false);
});

test('serves the Markdown version of a page to agents that ask for it', async () => {
  for (const [path, asset] of [
    ['/docs', '/docs/index.md'],
    ['/docs/getting-started', '/docs/getting-started/index.md'],
    ['/docs/getting-started/', '/docs/getting-started/index.md'],
  ]) {
    const paths: string[] = [];
    const response = await worker.fetch(
      new Request(`https://docs.example${path}`, {
        headers: { accept: 'text/markdown, text/html;q=0.5' },
      }),
      {
        ASSETS: {
          async fetch(request) {
            paths.push(new URL(request.url).pathname);
            return new Response('# Page');
          },
        },
      }
    );
    assert.deepEqual(paths, [asset]);
    assert.equal(response.headers.get('content-type'), 'text/markdown; charset=utf-8');
    assert.equal(response.headers.get('vary'), 'Accept');
    assert.equal(await response.text(), '# Page');
  }
});

test('keeps HTML for browsers and for pages without a Markdown version', async () => {
  const browser = await worker.fetch(
    new Request('https://docs.example/docs/getting-started', {
      headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    }),
    {
      ASSETS: {
        async fetch(request) {
          assert.equal(new URL(request.url).pathname, '/docs/getting-started');
          return new Response('<html>', { headers: { 'content-type': 'text/html' } });
        },
      },
    }
  );
  assert.equal(browser.headers.get('content-type'), 'text/html');
  assert.equal(browser.headers.get('vary'), 'Accept');

  const paths: string[] = [];
  const missing = await worker.fetch(
    new Request('https://docs.example/docs/no-markdown', {
      headers: { accept: 'text/markdown' },
    }),
    {
      ASSETS: {
        async fetch(request) {
          const { pathname } = new URL(request.url);
          paths.push(pathname);
          return pathname.endsWith('/index.md')
            ? new Response('missing', { status: 404 })
            : new Response('<html>', { headers: { 'content-type': 'text/html' } });
        },
      },
    }
  );
  assert.deepEqual(paths, ['/docs/no-markdown/index.md', '/docs/no-markdown']);
  assert.equal(await missing.text(), '<html>');
});

test('does not negotiate Markdown for files or non-read requests', async () => {
  for (const init of [
    { path: '/docs/_astro/main.js', method: 'GET' },
    { path: '/docs/getting-started', method: 'POST' },
  ]) {
    const paths: string[] = [];
    await worker.fetch(
      new Request(`https://docs.example${init.path}`, {
        method: init.method,
        headers: { accept: 'text/markdown' },
      }),
      {
        ASSETS: {
          async fetch(request) {
            paths.push(new URL(request.url).pathname);
            return new Response('asset');
          },
        },
      }
    );
    assert.deepEqual(paths, [init.path]);
  }
});

test('redirects page URLs of the previous docs site to their new home', async () => {
  for (const [from, to] of [
    ['/docs/quickstart', '/docs/getting-started'],
    ['/docs/api', '/docs/api-reference'],
    ['/docs/api/', '/docs/api-reference'],
    ['/docs/api/authentication', '/docs/authentication'],
    ['/docs/api/errors', '/docs/api-reference'],
    ['/docs/api/endpoints', '/docs/reference/api'],
    ['/docs/api/endpoints/customers', '/docs/reference/api/tags/Customers'],
    ['/docs/api/endpoints/units-of-measure', '/docs/reference/api/tags/Units-of-Measure'],
    ['/docs/api/endpoints/vendor-bills', '/docs/reference/api'],
    ['/docs/api/objects', '/docs/reference/api'],
    ['/docs/api/objects/revenue-schedules', '/docs/reference/api'],
  ]) {
    const response = await worker.fetch(new Request(`https://docs.example${from}`), {
      ASSETS: {
        async fetch() {
          throw new Error('must not access assets');
        },
      },
    });
    assert.equal(response.status, 301, from);
    assert.equal(response.headers.get('location'), `https://docs.example${to}`, from);
  }
});

test('leaves current pages and real files under /docs/api alone', () => {
  for (const path of [
    '/docs',
    '/docs/api-reference',
    '/docs/api/openapi.json',
    '/docs/reference/api',
    '/docs/getting-started',
  ]) {
    assert.equal(legacyRedirect(path), undefined, path);
  }
});
