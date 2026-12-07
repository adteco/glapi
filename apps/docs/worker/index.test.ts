import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './index.ts';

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
  for (const name of ['llms.txt', 'llms-full.txt', 'openapi.json']) {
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
