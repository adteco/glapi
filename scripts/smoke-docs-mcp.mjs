import assert from 'node:assert/strict';

const endpoint = process.env.DOCS_MCP_URL;
if (!endpoint) {
  throw new Error('Set DOCS_MCP_URL to the docs Worker or portal MCP endpoint');
}

const headers = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};
if (process.env.DOCS_MCP_TOKEN) {
  headers.authorization = `Bearer ${process.env.DOCS_MCP_TOKEN}`;
}

let id = 0;
async function rpc(method, params = {}) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    redirect: 'error',
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, `${method}: HTTP ${response.status}`);
  const payload = await response.json();
  assert.ok(!payload.error, `${method}: protocol error`);
  assert.ok(!payload.result?.isError, `${method}: tool reported an error`);
  return payload.result;
}

await rpc('initialize', {
  protocolVersion: '2025-03-26',
  capabilities: {},
  clientInfo: { name: 'glapi-docs-smoke', version: '1.0.0' },
});

const tools = await rpc('tools/list');
assert.deepEqual(
  tools.tools.map((tool) => tool.name).sort(),
  ['get_page', 'list_pages']
);

const listing = await rpc('tools/call', { name: 'list_pages', arguments: {} });
const pages = JSON.parse(listing.content.find((block) => block.type === 'text').text);
assert.ok(pages.pages.length > 0, 'list_pages returned no documentation');

const selected =
  pages.pages.find((page) => page.url.includes('/docs/agents')) ?? pages.pages[0];
const result = await rpc('tools/call', {
  name: 'get_page',
  arguments: { url: selected.url },
});
const page = JSON.parse(result.content.find((block) => block.type === 'text').text);
assert.ok(page.content.length > 0, 'get_page returned no Markdown');
assert.equal(page.url, selected.url);
if (selected.url.includes('/docs/agents')) {
  assert.match(page.content, /Connect through MCP/);
}

console.log(
  `MCP verified: initialize, both read-only tools, ${pages.pages.length} listed pages, and Markdown retrieval.`
);
