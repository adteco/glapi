import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@glapi/auth', () => ({
  auth: {
    api: {
      getSession: vi.fn().mockResolvedValue(null),
    },
    handler: vi.fn(),
  },
}));

vi.mock('@glapi/database', () => {
  const overrides: Record<string, unknown> = {
    db: {},
    AuthEntityRepository: vi.fn(),
    OrganizationRepository: vi.fn(),
    EntityRepository: vi.fn(),
    PermissionRepository: vi.fn().mockImplementation(() => ({
      findEntityRoles: vi.fn().mockResolvedValue([]),
    })),
    withOrganizationContext: vi.fn(async (_ctx, fn) => fn({})),
  };
  return new Proxy(overrides, {
    has(_target, prop) {
      return prop !== 'then';
    },
    get(target, prop) {
      if (prop in target) return target[prop as string];
      if (prop === '__esModule') return true;
      if (prop === 'then') return undefined;
      return vi.fn();
    },
  });
});

import { authPreHandler } from '../auth';
import { AuthenticationError } from '../errors';
import { registerNetSuiteMirrorRoutes } from '../netsuite-mirror-routes';

const CARROT_USER = {
  organizationId: 'ba3b8cdf-efc1-4a60-88be-ac203d263fe2',
  entityId: '00000000-0000-0000-0000-000000000001',
  role: 'admin',
};

const TEST_HEADER_KEY = 'mirror-route-test-token';
const ORIGINAL_API_KEYS_JSON = process.env.GLAPI_API_KEYS_JSON;

afterEach(() => {
  if (ORIGINAL_API_KEYS_JSON === undefined) {
    delete process.env.GLAPI_API_KEYS_JSON;
  } else {
    process.env.GLAPI_API_KEYS_JSON = ORIGINAL_API_KEYS_JSON;
  }
});

async function buildMirrorTestServer(options: { useRealAuth?: boolean } = {}) {
  const server = Fastify();
  server.setErrorHandler((error, _request, reply) => {
    if (error instanceof AuthenticationError) {
      return reply.status(401).send({
        error: { code: 'UNAUTHORIZED', message: error.message },
      });
    }
    return reply.status(500).send({
      error: { code: 'INTERNAL_SERVER_ERROR', message: error.message },
    });
  });

  if (options.useRealAuth) {
    await server.register(async (protectedApi) => {
      protectedApi.addHook('preHandler', authPreHandler);
      await protectedApi.register(registerNetSuiteMirrorRoutes);
    });
  } else {
    await server.register(registerNetSuiteMirrorRoutes, {
      resolveUser: async () => CARROT_USER,
    });
  }

  return server;
}

const sampleBalancedLines = [
  {
    netsuiteInternalId: '500101',
    transactionNumber: 'INV-2026-101',
    transactionType: 'CustInvc',
    tranDate: '2026-01-15',
    subsidiaryId: 'SUB-CARROT-US',
    periodId: '2026-01',
    accountNumber: '1200',
    accountName: 'Accounts Receivable',
    debit: '24000.00',
    credit: '0.00',
    department: 'Enterprise-Sales',
    version: 2,
  },
  {
    netsuiteInternalId: '500101',
    transactionNumber: 'INV-2026-101',
    transactionType: 'CustInvc',
    tranDate: '2026-01-15',
    subsidiaryId: 'SUB-CARROT-US',
    periodId: '2026-01',
    accountNumber: '2400',
    accountName: 'Deferred Revenue',
    debit: '0.00',
    credit: '24000.00',
    department: 'Enterprise-Sales',
    version: 2,
  },
];

describe('NetSuite Mirror & Tie-Out Fastify routes', () => {
  describe('authentication & tenant isolation', () => {
    it('rejects unauthenticated requests to all 3 endpoints with 401 UNAUTHORIZED', async () => {
      const server = await buildMirrorTestServer({ useRealAuth: true });

      const endpoints = [
        '/v1/netsuite-mirror/preview',
        '/v1/netsuite-mirror/tie-out/trial-balance',
        '/v1/netsuite-mirror/tie-out/deferred-revenue',
      ];

      for (const url of endpoints) {
        const res = await server.inject({ method: 'POST', url, payload: {} });
        expect(res.statusCode).toBe(401);
        expect(res.json().error.code).toBe('UNAUTHORIZED');
      }
    });

    it('authenticates with configured key and blocks cross-tenant organizationId spoofing with 403', async () => {
      process.env.GLAPI_API_KEYS_JSON = JSON.stringify({
        [TEST_HEADER_KEY]: {
          organizationId: CARROT_USER.organizationId,
          actorEntityId: CARROT_USER.entityId,
          name: 'Mirror Test Key',
          scopes: ['read', 'write'],
        },
      });
      const server = await buildMirrorTestServer({ useRealAuth: true });

      const res = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/preview',
        headers: { 'x-api-key': TEST_HEADER_KEY },
        payload: {
          organizationId: 'other-tenant-org-id',
          netsuiteAccountId: 'CARROT_PROD',
          lines: sampleBalancedLines,
        },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('ORGANIZATION_MISMATCH');
    });
  });

  describe('POST /v1/netsuite-mirror/preview', () => {
    it('returns deterministic dry-run mirror preview with idempotency keys and balanced totals', async () => {
      const server = await buildMirrorTestServer();

      const res = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/preview',
        payload: {
          netsuiteAccountId: 'CARROT_PROD',
          lines: sampleBalancedLines,
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.dryRun).toBe(true);
      expect(body.organizationId).toBe(CARROT_USER.organizationId);
      expect(body.valid).toBe(true);
      expect(body.isBalanced).toBe(true);
      expect(body.idempotencyKeys).toEqual(['ns:CARROT_PROD:CustInvc:500101:2']);
      expect(body.summary).toEqual({
        transactionCount: 1,
        lineCount: 2,
        balancedTransactionCount: 1,
        unbalancedTransactionCount: 0,
        totalDebit: '24000.00',
        totalCredit: '24000.00',
        outOfBalance: '0.00',
      });
    });

    it('returns 400 VALIDATION_ERROR on empty lines or malformed decimal amounts', async () => {
      const server = await buildMirrorTestServer();

      const emptyRes = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/preview',
        payload: { netsuiteAccountId: 'CARROT_PROD', lines: [] },
      });
      expect(emptyRes.statusCode).toBe(400);
      expect(emptyRes.json().error.code).toBe('VALIDATION_ERROR');

      const badAmountRes = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/preview',
        payload: {
          netsuiteAccountId: 'CARROT_PROD',
          lines: [{ ...sampleBalancedLines[0], debit: 'not-a-number' }],
        },
      });
      expect(badAmountRes.statusCode).toBe(400);
      expect(badAmountRes.json().error.code).toBe('VALIDATION_ERROR');
    });

    it('enforces write-authority guard (403) and strict unbalanced rejection (422)', async () => {
      const server = await buildMirrorTestServer();

      const authorityRes = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/preview',
        payload: {
          netsuiteAccountId: 'CARROT_PROD',
          writeAuthorityMode: 'MIRROR_READ_ONLY',
          writeSource: 'glapi_native',
          lines: sampleBalancedLines,
        },
      });
      expect(authorityRes.statusCode).toBe(403);
      expect(authorityRes.json().error.code).toBe('WRITE_AUTHORITY_VIOLATION');

      const unbalancedRes = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/preview',
        payload: {
          netsuiteAccountId: 'CARROT_PROD',
          strictBalance: true,
          lines: [
            sampleBalancedLines[0],
            { ...sampleBalancedLines[1], credit: '23999.99' },
          ],
        },
      });
      expect(unbalancedRes.statusCode).toBe(422);
      expect(unbalancedRes.json().error.code).toBe('UNBALANCED_MIRROR_BATCH');
    });
  });

  describe('POST /v1/netsuite-mirror/tie-out/trial-balance', () => {
    it('returns passing Trial Balance tie-out with optional Markdown report', async () => {
      const server = await buildMirrorTestServer();

      const res = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/tie-out/trial-balance',
        payload: {
          includeMarkdown: true,
          netsuiteLines: sampleBalancedLines,
          glapiLines: [
            {
              transactionId: 'gl-500101-1',
              netsuiteInternalId: '500101',
              subsidiaryId: 'SUB-CARROT-US',
              periodId: '2026-01',
              accountNumber: '1200',
              debit: '24000.00',
              credit: '0.00',
            },
            {
              transactionId: 'gl-500101-2',
              netsuiteInternalId: '500101',
              subsidiaryId: 'SUB-CARROT-US',
              periodId: '2026-01',
              accountNumber: '2400',
              debit: '0.00',
              credit: '24000.00',
            },
          ],
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.report.passed).toBe(true);
      expect(body.report.organizationId).toBe(CARROT_USER.organizationId);
      expect(body.report.summary.exactMatchCount).toBe(2);
      expect(body.markdown).toContain('# NetSuite vs. GLAPI Trial Balance Tie-Out Report — PASS');
    });

    it('detects penny variance and missing GLAPI postings with offending transaction IDs', async () => {
      const server = await buildMirrorTestServer();

      const res = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/tie-out/trial-balance?format=markdown',
        payload: {
          toleranceCents: 0,
          netsuiteLines: sampleBalancedLines,
          glapiLines: [
            {
              transactionId: 'gl-500101-1',
              netsuiteInternalId: '500101',
              subsidiaryId: 'SUB-CARROT-US',
              periodId: '2026-01',
              accountNumber: '1200',
              debit: '24000.01',
              credit: '0.00',
            },
            {
              transactionId: 'gl-500101-2',
              netsuiteInternalId: '500101',
              subsidiaryId: 'SUB-CARROT-US',
              periodId: '2026-01',
              accountNumber: '2400',
              debit: '0.00',
              credit: '24000.01',
            },
          ],
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.report.passed).toBe(false);
      expect(body.report.summary.pennyVarianceCount).toBe(2);
      expect(body.report.variances[0].offendingTransactionIds.netsuiteInternalIds).toEqual(['500101']);
      expect(body.markdown).toContain('FAIL');
      expect(body.markdown).toContain('PENNY_VARIANCE');
    });
  });

  describe('POST /v1/netsuite-mirror/tie-out/deferred-revenue', () => {
    it('reconciles Carrot Systems ASC 606 Deferred Revenue waterfall (happy path + variance)', async () => {
      const server = await buildMirrorTestServer();

      const happyRes = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/tie-out/deferred-revenue',
        payload: {
          includeMarkdown: true,
          netsuiteArm: [
            {
              arrangementId: 'ARR-CARROT-100',
              customerName: 'Acme Biotech Inc.',
              subsidiaryId: 'SUB-CARROT-US',
              period: '2026-01',
              beginningDeferred: '12000.00',
              billed: '24000.00',
              recognized: '3000.00',
              endingDeferred: '33000.00',
            },
          ],
          glapiSchedules: [
            {
              arrangementId: 'ARR-CARROT-100',
              customerName: 'Acme Biotech Inc.',
              subsidiaryId: 'SUB-CARROT-US',
              period: '2026-01',
              beginningDeferred: '12000.00',
              billed: '24000.00',
              recognized: '3000.00',
              endingDeferred: '33000.00',
            },
          ],
        },
      });

      expect(happyRes.statusCode).toBe(200);
      expect(happyRes.json().report.passed).toBe(true);
      expect(happyRes.json().markdown).toContain('ASC 606 Deferred Revenue Tie-Out Report — PASS');

      // Variance & rollforward identity failure test
      const failRes = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/tie-out/deferred-revenue',
        payload: {
          netsuiteArm: [
            {
              arrangementId: 'ARR-CARROT-100',
              customerName: 'Acme Biotech Inc.',
              period: '2026-01',
              beginningDeferred: '12000.00',
              billed: '24000.00',
              recognized: '3000.00',
              endingDeferred: '33000.00',
            },
          ],
          glapiSchedules: [
            {
              arrangementId: 'ARR-CARROT-100',
              customerName: 'Acme Biotech Inc.',
              period: '2026-01',
              beginningDeferred: '12000.00',
              billed: '24000.00',
              recognized: '3000.05',
              endingDeferred: '33000.00', // Breaks identity by +0.05 AND differs on recognized!
            },
          ],
        },
      });

      expect(failRes.statusCode).toBe(200);
      const failBody = failRes.json();
      expect(failBody.report.passed).toBe(false);
      expect(failBody.report.summary.identityFailureCount).toBe(1);
      expect(failBody.report.arrangements[0].identityValid).toBe(false);
      expect(failBody.report.arrangements[0].variances.recognized).toBe('0.05');
    });

    it('returns 400 VALIDATION_ERROR on invalid deferred revenue payload', async () => {
      const server = await buildMirrorTestServer();

      const res = await server.inject({
        method: 'POST',
        url: '/v1/netsuite-mirror/tie-out/deferred-revenue',
        payload: {
          netsuiteArm: [{ arrangementId: 'ARR-1' }], // missing required rollforward fields
          glapiSchedules: [],
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
    });
  });
});
