import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const docsRoot = resolve(__dirname, '..');
const sourcePath = resolve(docsRoot, 'public/api/openapi.json');
const targetPath = resolve(docsRoot, 'src/api/openapi.json');
const checkOnly = process.argv.includes('--check');

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);

function convertNullableTo31(node) {
  if (Array.isArray(node)) {
    return node.map(convertNullableTo31);
  }
  if (!node || typeof node !== 'object') {
    return node;
  }

  const copy = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'nullable') continue;
    copy[key] = convertNullableTo31(value);
  }

  if (node.nullable === true) {
    if (typeof copy.type === 'string') {
      copy.type = [copy.type, 'null'];
    } else if (Array.isArray(copy.type) && !copy.type.includes('null')) {
      copy.type = [...copy.type, 'null'];
    }
  }

  return copy;
}

function collectRefs(node, spec, missing = []) {
  if (!node || typeof node !== 'object') return missing;
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, spec, missing);
    return missing;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === '$ref' && typeof value === 'string' && value.startsWith('#/')) {
      const target = value
        .slice(2)
        .split('/')
        .reduce((acc, seg) => acc?.[seg.replace(/~1/g, '/').replace(/~0/g, '~')], spec);
      if (!target) missing.push(value);
    } else {
      collectRefs(value, spec, missing);
    }
  }
  return missing;
}

const rawSource = JSON.parse(await readFile(sourcePath, 'utf8'));
const spec = convertNullableTo31(rawSource);

spec.openapi = '3.1.0';
spec.info = {
  ...(spec.info ?? {}),
  title: spec.info?.title || 'GLAPI - General Ledger and Accounting API',
  version: spec.info?.version || '1.0.0',
  description: [
    'AI-friendly General Ledger and financial subledger API designed to run alongside operational ERPs.',
    '',
    '## Authentication',
    '',
    'Authenticate requests with Better Auth sessions (`BetterAuthSession` cookie/bearer) or an API key (`x-api-key`) scoped to an organization via `x-organization-id`.',
    '',
    '## Idempotency',
    '',
    'Include an `Idempotency-Key` header on financial mutations so external agents and upstream ERP webhooks can safely retry without duplicate postings.',
  ].join('\n'),
};

spec.components = spec.components ?? {};
spec.components.securitySchemes = {
  BetterAuthSession: {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'Session / JWT',
    description: 'Better Auth session cookie or Bearer token.',
  },
  ApiKeyAuth: {
    type: 'apiKey',
    in: 'header',
    name: 'x-api-key',
    description: 'Organization-scoped API key passed via x-api-key header.',
  },
  ...(spec.components.securitySchemes ?? {}),
};

const knownSchemes = new Set(Object.keys(spec.components.securitySchemes));

for (const [pathKey, pathItem] of Object.entries(spec.paths ?? {})) {
  if (!pathItem || typeof pathItem !== 'object') continue;
  for (const [method, operation] of Object.entries(pathItem)) {
    if (!HTTP_METHODS.has(method) || !operation || typeof operation !== 'object') continue;
    if (!operation.operationId) {
      const cleanPath = pathKey
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
      operation.operationId = `${method}_${cleanPath}`;
    }
    for (const requirement of operation.security ?? []) {
      for (const schemeName of Object.keys(requirement)) {
        assert.ok(
          knownSchemes.has(schemeName),
          `Unknown security scheme "${schemeName}" on ${method.toUpperCase()} ${pathKey}`
        );
      }
    }
  }
}

const unresolvedRefs = collectRefs(spec, spec);
assert.equal(
  unresolvedRefs.length,
  0,
  `Unresolved OpenAPI $refs: ${unresolvedRefs.join(', ')}`
);

const formatted = `${JSON.stringify(spec, null, 2)}\n`;

if (checkOnly) {
  let existing = '';
  try {
    existing = await readFile(targetPath, 'utf8');
  } catch {
    throw new Error('Missing apps/docs/src/api/openapi.json. Run bun run --cwd apps/docs generate:openapi');
  }
  assert.equal(
    existing,
    formatted,
    'apps/docs/src/api/openapi.json is out of sync with apps/docs/public/api/openapi.json. Run bun run --cwd apps/docs generate:openapi'
  );
  console.log('OpenAPI 3.1 contract check passed.');
} else {
  await writeFile(targetPath, formatted, 'utf8');
  console.log(`Synced OpenAPI 3.1 contract to ${targetPath}`);
}
