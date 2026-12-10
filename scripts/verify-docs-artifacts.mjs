import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);

const dist = `${root}apps/docs/dist/client/docs/`;
const read = (relative) => readFile(dist + relative, 'utf8');

const home = await read('index.html');
assert.match(home, /aria-label="Documentation downloads"/, 'docs: visible machine downloads are missing');
for (const path of ['llms.txt', 'llms-full.txt', 'openapi.json']) {
  assert.ok(home.includes(`href="/docs/${path}"`), `docs: homepage does not link ${path}`);
}
assert.ok(home.includes('rel="service-desc"'), 'docs: OpenAPI head discovery is missing');

const index = await read('llms.txt');
const full = await read('llms-full.txt');
assert.ok(index.includes('/docs/mcp'), 'docs: LLM index omits MCP discovery');
assert.ok(index.includes('/docs/agents/index.md'), 'docs: LLM index omits the agent guide');
assert.ok(index.includes('/docs/reference/api'), 'docs: LLM index omits /docs/reference/api');

const agentGuide = await read('agents/index.html');
assert.ok(agentGuide.includes('data-nb-connect-mcp-copy'), 'docs: Copy MCP URL action is missing');
assert.ok(agentGuide.includes('/docs/mcp'), 'docs: MCP connection guide is missing');

// Origin-root agent discovery (`agents.discovery` in astro.config.ts).
const wellKnown = `${root}apps/docs/dist/client/.well-known/`;
for (const name of ['ard.json', 'ai-catalog.json']) {
  const catalog = JSON.parse(await readFile(wellKnown + name, 'utf8'));
  const urls = catalog.entries.map((entry) => entry.url);
  assert.ok(urls.some((url) => url.endsWith('/docs/llms.txt')), `docs: ${name} omits llms.txt`);
  assert.ok(urls.some((url) => url.endsWith('/docs/mcp/server-card')), `docs: ${name} omits the MCP server card`);
  assert.ok(urls.some((url) => url.endsWith('/openapi.json')), `docs: ${name} omits the OpenAPI spec`);
}
const apiCatalog = JSON.parse(await readFile(`${wellKnown}api-catalog`, 'utf8'));
assert.ok(apiCatalog.linkset.length > 0, 'docs: api-catalog lists no APIs');
assert.match(await read('robots.txt'), /Content-Signal:/, 'docs: robots.txt omits content signals');

const standalone = JSON.parse(await read('reference/api/openapi.json'));
assert.equal(standalone.openapi, '3.1.0', 'docs: standalone OpenAPI must be 3.1.0');
assert.ok(Object.keys(standalone.paths).length > 0, 'docs: standalone OpenAPI has no paths');
assert.ok(
  (await read('reference/api/index.html')).includes('aria-label="Documentation downloads"'),
  'docs: reference/api/index.html missing documentation downloads'
);

assert.ok(full.includes('/docs/openapi.json'), 'docs: full export does not discover /docs/openapi.json');
assert.ok(!/caretlegal/i.test(full), 'docs: llms-full.txt contains unexpected caretlegal reference');
assert.ok(!/caretlegal/i.test(home), 'docs: index.html contains unexpected caretlegal reference');

const spec = JSON.parse(await read('openapi.json'));
const source = JSON.parse(await readFile(`${root}apps/docs/src/api/openapi.json`, 'utf8'));
assert.deepEqual(spec, source, 'docs: served OpenAPI differs from apps/docs/src/api/openapi.json');

let operations = 0;
for (const pathItem of Object.values(spec.paths)) {
  for (const [method, operation] of Object.entries(pathItem)) {
    if (!methods.has(method)) continue;
    operations++;
    assert.ok(operation.operationId, `Missing operationId on ${method}`);
    for (const requirement of operation.security ?? []) {
      for (const name of Object.keys(requirement)) {
        assert.ok(spec.components.securitySchemes[name], `Unknown security scheme ${name}`);
      }
    }
  }
}

function checkReferences(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (key === '$ref' && typeof item === 'string' && item.startsWith('#/')) {
      const target = item
        .slice(2)
        .split('/')
        .reduce((node, segment) => node?.[segment.replace(/~1/g, '/').replace(/~0/g, '~')], spec);
      assert.ok(target, `docs: unresolved OpenAPI reference ${item}`);
    } else {
      checkReferences(item);
    }
  }
}

checkReferences(spec);
assert.ok(operations > 0, 'docs: OpenAPI spec contains zero operations');
console.log(`docs: LLM index/full export, agent discovery, visible downloads, API reference, and ${operations} OpenAPI 3.1 operations verified.`);
