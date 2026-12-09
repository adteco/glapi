import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertReadOnlySql,
  buildOAuth1Header,
  buildSuiteQlHeaders,
  buildSuiteQlUrl,
  executeSelectedQueries,
  executeSuiteQlQuery,
  isFeatureDisabledError,
  normalizeNetSuiteAccountId,
  parseCliArgs,
  parseFingerprintQueries,
  resolveCredentialsFromEnv,
  rfc3986Encode,
  runFingerprinterCli,
  selectSectionsForRun,
  SuiteQlRequestError,
} from '../netsuite-fingerprint.ts';
import type {
  FetchLike,
  FingerprintFixture,
  FingerprintReport,
  OAuth1Credentials,
} from '../netsuite-fingerprint.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const QUERIES_SQL_PATH = join(
  REPO_ROOT,
  'docs/migration/netsuite-fingerprint-queries.sql',
);
const TEMPLATE_JSON_PATH = join(
  REPO_ROOT,
  'docs/migration/netsuite-fingerprint-template.json',
);

const TEMPLATE_JSON = JSON.parse(readFileSync(TEMPLATE_JSON_PATH, 'utf8')) as Record<
  string,
  unknown
>;

function assertMatchesTemplateStructure(report: FingerprintReport): void {
  const requiredTopLevelKeys = Object.keys(TEMPLATE_JSON);
  for (const key of requiredTopLevelKeys) {
    assert.ok(
      key in report,
      `Report missing required template top-level key "${key}"`,
    );
  }

  const templateStructureKeys = Object.keys(
    TEMPLATE_JSON.structure as Record<string, unknown>,
  );
  for (const key of templateStructureKeys) {
    assert.ok(
      key in report.structure,
      `Report.structure missing required key "${key}"`,
    );
  }

  const templateCustomKeys = Object.keys(
    TEMPLATE_JSON.customizationsAndCloseDependencies as Record<string, unknown>,
  );
  for (const key of templateCustomKeys) {
    assert.ok(
      key in report.customizationsAndCloseDependencies,
      `Report.customizationsAndCloseDependencies missing required key "${key}"`,
    );
  }

  const templateVertical = TEMPLATE_JSON.verticalSpecificCapabilities as Record<
    string,
    Record<string, unknown>
  >;
  for (const [domain, fields] of Object.entries(templateVertical)) {
    const actualDomain = (
      report.verticalSpecificCapabilities as Record<string, Record<string, unknown>>
    )[domain];
    assert.ok(actualDomain, `Report missing vertical capability "${domain}"`);
    for (const field of Object.keys(fields)) {
      assert.ok(
        field in actualDomain,
        `Report.verticalSpecificCapabilities.${domain} missing required key "${field}"`,
      );
    }
  }
}

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('SQL Parsing & Read-Only Enforcement', () => {
  it('parses docs/migration/netsuite-fingerprint-queries.sql into Core 1-3 and Vertical 4-7 sections', () => {
    const sqlSource = readFileSync(QUERIES_SQL_PATH, 'utf8');
    const sections = parseFingerprintQueries(sqlSource);

    assert.equal(sections.length, 7);
    assert.deepEqual(
      sections.map((s) => ({
        sectionNumber: s.sectionNumber,
        kind: s.kind,
        archetype: s.archetype,
      })),
      [
        { sectionNumber: 1, kind: 'core', archetype: undefined },
        { sectionNumber: 2, kind: 'core', archetype: undefined },
        { sectionNumber: 3, kind: 'core', archetype: undefined },
        { sectionNumber: 4, kind: 'vertical', archetype: 'saas_asc606' },
        { sectionNumber: 5, kind: 'vertical', archetype: 'commercial_gc' },
        { sectionNumber: 6, kind: 'vertical', archetype: 'mfg_aec_construction' },
        { sectionNumber: 7, kind: 'vertical', archetype: 'food_import_distribution' },
      ],
    );

    const allQueries = sections.flatMap((s) => s.queries);
    assert.equal(allQueries.length, 30);

    // Multi-statement numbered queries 2.3 and 6.1 must be split cleanly into single SuiteQL statements
    const q23 = sections[1].queries.filter((q) => q.queryNumber === '2.3');
    assert.equal(q23.length, 2);
    assert.deepEqual(
      q23.map((q) => q.id),
      ['2.3.1', '2.3.2'],
    );
    assert.match(q23[0].sql, /FROM Customer/i);
    assert.match(q23[1].sql, /FROM Item/i);

    const q61 = sections[5].queries.filter((q) => q.queryNumber === '6.1');
    assert.equal(q61.length, 2);
    assert.deepEqual(
      q61.map((q) => q.id),
      ['6.1.1', '6.1.2'],
    );
    assert.match(q61[0].sql, /FROM Item/i);
    assert.match(q61[1].sql, /FROM Bom/i);

    // Every parsed statement must strip trailing semicolons and start with SELECT
    for (const q of allQueries) {
      assert.ok(!q.sql.endsWith(';'), `Query ${q.id} should not have a trailing semicolon`);
      assert.match(q.sql, /^SELECT\b/i);
    }

    // All vertical probe queries must be marked optional
    for (const section of sections.filter((s) => s.kind === 'vertical')) {
      for (const q of section.queries) {
        assert.equal(q.optional, true, `Vertical query ${q.id} must be optional`);
      }
    }
  });

  it('selects Core 1-3 + matching vertical probe per archetype unless allProbes is set', () => {
    const sections = parseFingerprintQueries(readFileSync(QUERIES_SQL_PATH, 'utf8'));

    assert.deepEqual(
      selectSectionsForRun(sections, 'saas_asc606').map((s) => s.sectionNumber),
      [1, 2, 3, 4],
    );
    assert.deepEqual(
      selectSectionsForRun(sections, 'commercial_gc').map((s) => s.sectionNumber),
      [1, 2, 3, 5],
    );
    assert.deepEqual(
      selectSectionsForRun(sections, 'mfg_aec_construction').map((s) => s.sectionNumber),
      [1, 2, 3, 6],
    );
    assert.deepEqual(
      selectSectionsForRun(sections, 'food_import_distribution').map(
        (s) => s.sectionNumber,
      ),
      [1, 2, 3, 7],
    );
    assert.deepEqual(
      selectSectionsForRun(sections, 'saas_asc606', true).map((s) => s.sectionNumber),
      [1, 2, 3, 4, 5, 6, 7],
    );
  });

  it('enforces strictly read-only SQL and ignores keywords inside string literals/comments', () => {
    assert.doesNotThrow(() =>
      assertReadOnlySql("SELECT 'DELETE UPDATE DROP' AS label FROM Account -- INSERT"),
    );
    assert.doesNotThrow(() =>
      assertReadOnlySql('WITH cte AS (SELECT id FROM Account) SELECT * FROM cte'),
    );

    for (const unsafe of [
      '',
      'DELETE FROM Transaction WHERE id = 1',
      'UPDATE Account SET isinactive = "T"',
      'INSERT INTO Account (name) VALUES (\'test\')',
      'DROP TABLE Account',
      'SELECT * FROM Account; DELETE FROM Account',
      'WITH x AS (SELECT 1) MERGE INTO Account USING x ON (1=1)',
    ]) {
      assert.throws(() => assertReadOnlySql(unsafe), /Refusing to execute/);
    }
  });
});

describe('NetSuite Account Normalization, OAuth 1.0 TBA & OAuth 2.0 Headers', () => {
  it('normalizes production and sandbox account IDs for host slug vs OAuth realm', () => {
    assert.deepEqual(normalizeNetSuiteAccountId('1234567'), {
      hostSlug: '1234567',
      realm: '1234567',
    });
    assert.deepEqual(normalizeNetSuiteAccountId('1234567_SB1'), {
      hostSlug: '1234567-sb1',
      realm: '1234567_SB1',
    });
    assert.deepEqual(normalizeNetSuiteAccountId('1234567-sb2'), {
      hostSlug: '1234567-sb2',
      realm: '1234567_SB2',
    });
    assert.throws(() => normalizeNetSuiteAccountId('bad account!'), /Invalid NS_ACCOUNT_ID/);
  });

  it('generates RFC 5849 HMAC-SHA256 OAuth 1.0 TBA header with query params in signature base string', () => {
    const credentials: OAuth1Credentials = {
      kind: 'oauth1',
      accountId: '9876543_SB1',
      consumerKey: 'ck_test_123',
      consumerSecret: 'cs_secret!@#',
      tokenId: 'tk_test_456',
      tokenSecret: 'ts_secret*()',
    };
    const url = buildSuiteQlUrl(credentials.accountId, { limit: 1000, offset: 2000 });
    assert.equal(
      url,
      'https://9876543-sb1.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql?limit=1000&offset=2000',
    );

    const timestamp = '1733616000';
    const nonce = 'fixednonce1234567890abcdef';
    const header = buildOAuth1Header({
      method: 'POST',
      url,
      credentials,
      timestamp,
      nonce,
    });

    // Independently compute expected RFC 5849 signature
    const baseUrl =
      'https://9876543-sb1.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql';
    const normalizedParams = [
      ['limit', '1000'],
      ['oauth_consumer_key', credentials.consumerKey],
      ['oauth_nonce', nonce],
      ['oauth_signature_method', 'HMAC-SHA256'],
      ['oauth_timestamp', timestamp],
      ['oauth_token', credentials.tokenId],
      ['oauth_version', '1.0'],
      ['offset', '2000'],
    ]
      .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
      .join('&');
    const expectedBaseString = `POST&${rfc3986Encode(baseUrl)}&${rfc3986Encode(normalizedParams)}`;
    const expectedKey = `${rfc3986Encode(credentials.consumerSecret)}&${rfc3986Encode(credentials.tokenSecret)}`;
    const expectedSignature = createHmac('sha256', expectedKey)
      .update(expectedBaseString)
      .digest('base64');

    assert.ok(header.startsWith('OAuth '));
    assert.ok(header.includes('realm="9876543_SB1"'));
    assert.ok(header.includes('oauth_consumer_key="ck_test_123"'));
    assert.ok(header.includes('oauth_token="tk_test_456"'));
    assert.ok(header.includes('oauth_signature_method="HMAC-SHA256"'));
    assert.ok(header.includes(`oauth_timestamp="${timestamp}"`));
    assert.ok(header.includes(`oauth_nonce="${nonce}"`));
    assert.ok(header.includes('oauth_version="1.0"'));
    assert.ok(
      header.includes(`oauth_signature="${rfc3986Encode(expectedSignature)}"`),
      `Header signature mismatch.\nActual: ${header}\nExpected sig: ${rfc3986Encode(expectedSignature)}`,
    );
  });

  it('builds OAuth 2.0 Bearer headers with Prefer: transient and resolves env credentials safely', () => {
    const creds = resolveCredentialsFromEnv({
      NS_ACCOUNT_ID: '1234567',
      NS_ACCESS_TOKEN: 'eyJhbGciOiJSUzI1NiJ9.token',
    });
    assert.equal(creds.kind, 'oauth2');

    const url = buildSuiteQlUrl('1234567', { limit: 1000, offset: 0 });
    const headers = buildSuiteQlHeaders({ url, credentials: creds });
    assert.equal(headers.Authorization, 'Bearer eyJhbGciOiJSUzI1NiJ9.token');
    assert.equal(headers.Prefer, 'transient');
    assert.equal(headers['Content-Type'], 'application/json');

    const tbaCreds = resolveCredentialsFromEnv({
      NS_ACCOUNT_ID: '1234567',
      NS_CONSUMER_KEY: 'ck',
      NS_CONSUMER_SECRET: 'cs',
      NS_TOKEN_ID: 'tk',
      NS_TOKEN_SECRET: 'ts',
    });
    assert.equal(tbaCreds.kind, 'oauth1');

    assert.throws(() => resolveCredentialsFromEnv({}), /Missing NS_ACCOUNT_ID/);
    assert.throws(
      () =>
        resolveCredentialsFromEnv({
          NS_ACCOUNT_ID: '1234567',
          NS_CONSUMER_KEY: 'ck_only',
        }),
      /Incomplete NetSuite authentication env vars/,
    );
  });
});

describe('SuiteQL Pagination & Graceful Error Degradation', () => {
  it('paginates across multiple hasMore pages using offset and limit', async () => {
    const requests: Array<{ url: string; headers: Record<string, string>; body: string }> =
      [];

    const pages = [
      {
        hasMore: true,
        offset: 0,
        items: [
          { id: '1', name: 'Sub A' },
          { id: '2', name: 'Sub B' },
        ],
      },
      {
        hasMore: true,
        offset: 2,
        items: [
          { id: '3', name: 'Sub C' },
          { id: '4', name: 'Sub D' },
        ],
      },
      {
        hasMore: false,
        offset: 4,
        items: [{ id: '5', name: 'Sub E' }],
      },
    ];

    const fetchMock: FetchLike = async (input, init) => {
      const url = String(input);
      requests.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ''),
      });
      const page = pages[requests.length - 1];
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(page),
      };
    };

    const result = await executeSuiteQlQuery({
      sql: 'SELECT id, name FROM Subsidiary ORDER BY id',
      credentials: {
        kind: 'oauth2',
        accountId: '5551234',
        accessToken: 'test-token',
      },
      fetchImpl: fetchMock,
      pageLimit: 2,
    });

    assert.equal(result.pagesFetched, 3);
    assert.equal(result.rows.length, 5);
    assert.deepEqual(
      result.rows.map((r) => r.id),
      ['1', '2', '3', '4', '5'],
    );
    assert.equal(
      requests[0].url,
      'https://5551234.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql?limit=2&offset=0',
    );
    assert.equal(
      requests[1].url,
      'https://5551234.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql?limit=2&offset=2',
    );
    assert.equal(
      requests[2].url,
      'https://5551234.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql?limit=2&offset=4',
    );
    assert.equal(requests[0].headers.Prefer, 'transient');
    assert.equal(
      requests[0].body,
      JSON.stringify({ q: 'SELECT id, name FROM Subsidiary ORDER BY id' }),
    );
  });

  it('gracefully degrades feature-disabled errors on optional probes while failing on HTTP 401 auth errors', async () => {
    assert.equal(
      isFeatureDisabledError(
        400,
        "Invalid search query. Record 'RevenuePlan' was not found.",
        'INVALID_SEARCH_TYPE',
      ),
      true,
    );
    assert.equal(
      isFeatureDisabledError(401, 'Invalid login attempt.', 'INVALID_LOGIN'),
      false,
    );
    assert.equal(isFeatureDisabledError(500, 'Internal Server Error'), false);

    const sections = selectSectionsForRun(
      parseFingerprintQueries(readFileSync(QUERIES_SQL_PATH, 'utf8')),
      'saas_asc606',
    );

    const fetchFeatureDisabled: FetchLike = async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { q: string };
      if (/FROM\s+(Subsidiary|RevenuePlan|BillingSchedule|AccountingBook)/i.test(payload.q)) {
        return {
          ok: false,
          status: 400,
          text: async () =>
            JSON.stringify({
              status: 400,
              title: 'Bad Request',
              'o:errorDetails': [
                {
                  detail: 'Invalid search query. Record was not found in this account.',
                  'o:errorCode': 'INVALID_SEARCH_TYPE',
                },
              ],
            }),
        };
      }
      if (/FROM\s+Currency/i.test(payload.q)) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              hasMore: false,
              items: [{ id: '1', name: 'USD', symbol: 'USD', isbasecurrency: 'T', isinactive: 'F' }],
            }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ hasMore: false, items: [] }),
      };
    };

    const results = await executeSelectedQueries({
      sections,
      mode: 'live',
      credentials: { kind: 'oauth2', accountId: '111222', accessToken: 'tok' },
      fetchImpl: fetchFeatureDisabled,
    });

    assert.equal(results.get('1.1')?.status, 'unavailable');
    assert.equal(results.get('1.3')?.status, 'unavailable');
    assert.equal(results.get('4.2')?.status, 'unavailable');
    assert.equal(results.get('4.3')?.status, 'unavailable');
    assert.equal(results.get('1.2')?.status, 'ok');

    // Verify HTTP 401 fails loudly
    const fetchUnauthorized: FetchLike = async () => ({
      ok: false,
      status: 401,
      text: async () =>
        JSON.stringify({
          status: 401,
          title: 'Unauthorized',
          'o:errorDetails': [{ detail: 'Invalid login attempt.', 'o:errorCode': 'INVALID_LOGIN' }],
        }),
    });

    await assert.rejects(
      () =>
        executeSelectedQueries({
          sections,
          mode: 'live',
          credentials: { kind: 'oauth2', accountId: '111222', accessToken: 'bad' },
          fetchImpl: fetchUnauthorized,
        }),
      (err: unknown) =>
        err instanceof SuiteQlRequestError &&
        err.status === 401 &&
        err.isFeatureDisabled === false,
    );
  });
});

describe('CLI Dry Run & Argument Validation', () => {
  it('runs --dry-run offline without credentials and prints parsed queries', async () => {
    const result = await runFingerprinterCli(['--dry-run', '--archetype', 'commercial_gc'], {
      env: {},
    });
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /4 sections, 17 read-only SuiteQL statements/);
    assert.match(result.stdout, /SECTION 5|Section 5/);
    assert.match(result.stdout, /5\.1: Active Projects \/ Jobs/);
    assert.doesNotMatch(result.stdout, /Section 4/);
  });

  it('rejects invalid flags and archetypes cleanly', () => {
    assert.throws(
      () => parseCliArgs(['--archetype', 'unknown_vertical']),
      /Invalid --archetype/,
    );
    assert.throws(() => parseCliArgs(['--limit', '5000']), /--limit must be an integer/);
    assert.throws(() => parseCliArgs(['--unknown-flag']), /Unknown CLI argument/);
  });
});

function baseCoreResponses(): FingerprintFixture['responses'] {
  return {
    '1.2': [
      {
        id: '1',
        name: 'US Dollar',
        symbol: 'USD',
        isbasecurrency: 'T',
        exchangerate: 1,
        isinactive: 'F',
      },
    ],
    '1.3': [
      {
        id: '1',
        name: 'Primary Accounting Book',
        isprimary: 'T',
        basebook: null,
        status: 'ACTIVE',
      },
    ],
    '1.4': [
      {
        id: '100',
        periodname: 'FY 2026',
        startdate: '2026-01-01',
        enddate: '2026-12-31',
        isquarter: 'F',
        isyear: 'T',
        isadjust: 'F',
        closed: 'F',
      },
      {
        id: '101',
        periodname: 'Jan 2026',
        startdate: '2026-01-01',
        enddate: '2026-01-31',
        isquarter: 'F',
        isyear: 'F',
        isadjust: 'F',
        closed: 'T',
      },
      {
        id: '102',
        periodname: 'Feb 2026',
        startdate: '2026-02-01',
        enddate: '2026-02-28',
        isquarter: 'F',
        isyear: 'F',
        isadjust: 'F',
        closed: 'F',
      },
    ],
    '1.5': [
      { accttype: 'Income', isinactive: 'F', account_count: 18 },
      { accttype: 'Expense', isinactive: 'F', account_count: 42 },
      { accttype: 'DeferRevenue', isinactive: 'F', account_count: 4 },
    ],
    '1.6': [
      { segment_type: 'Department', isinactive: 'F', record_count: 8 },
      { segment_type: 'Classification', isinactive: 'F', record_count: 5 },
      { segment_type: 'Location', isinactive: 'F', record_count: 3 },
    ],
    '2.3.1': [
      { entity_type: 'Customer', isinactive: 'F', total: 420 },
      { entity_type: 'Vendor', isinactive: 'F', total: 185 },
      { entity_type: 'Employee', isinactive: 'F', total: 64 },
    ],
    '2.3.2': [
      { itemtype: 'Service', isinactive: 'F', item_count: 35 },
    ],
  };
}

describe('End-to-End Archetype Fingerprinting (JSON + Markdown)', () => {
  it('generates valid JSON and Markdown for Carrot Systems (saas_asc606)', async () => {
    const dir = makeTempDir('ns-fp-carrot-');
    try {
      const fixture: FingerprintFixture = {
        accountId: '7010001',
        responses: {
          ...baseCoreResponses(),
          '1.1': [
            {
              id: '1',
              name: 'Carrot Systems Holdings Inc.',
              parent: null,
              currency: '1',
              country: 'US',
              iselimination: 'F',
              isinactive: 'F',
            },
            {
              id: '2',
              name: 'Carrot Systems UK Ltd.',
              parent: '1',
              currency: '2',
              country: 'GB',
              iselimination: 'F',
              isinactive: 'F',
            },
          ],
          '1.2': [
            { id: '1', name: 'US Dollar', symbol: 'USD', isbasecurrency: 'T', isinactive: 'F' },
            { id: '2', name: 'British Pound', symbol: 'GBP', isbasecurrency: 'F', isinactive: 'F' },
          ],
          '2.1': {
            pages: [
              {
                hasMore: true,
                offset: 0,
                items: [
                  { transaction_type: 'CustInvc', tx_month: '2026-01', header_count: 600, line_count: 1800 },
                  { transaction_type: 'CustInvc', tx_month: '2026-02', header_count: 640, line_count: 1920 },
                ],
              },
              {
                hasMore: false,
                offset: 2,
                items: [
                  { transaction_type: 'RevArrng', tx_month: '2026-01', header_count: 120, line_count: 360 },
                  { transaction_type: 'Journal', tx_month: '2026-01', header_count: 85, line_count: 410 },
                ],
              },
            ],
          },
          '2.2': [
            { transaction_type: 'CustInvc', subsidiary: '1', subsidiary_name: 'Carrot Systems Holdings Inc.', posted_tx_count: 1240, gl_impact_lines: 6200 },
            { transaction_type: 'Journal', subsidiary: '1', subsidiary_name: 'Carrot Systems Holdings Inc.', posted_tx_count: 85, gl_impact_lines: 820 },
          ],
          '3.1': [
            { id: '10', scriptid: 'customrecord_cseg_product_line', name: 'Product Line', isinactive: 'F' },
            { id: '11', scriptid: 'customrecord_saas_contract_mod', name: 'SaaS Contract Modification Log', isinactive: 'F' },
          ],
          '3.2': [
            { id: '50', scriptid: 'customdeploy_arm_ssp_ue', recordtype: 'revenuearrangement', status: 'RELEASED', isdeployed: 'T', scripttype: 'USEREVENT', script_name: 'ARM SSP Override UE' },
          ],
          '3.3': [
            { fieldtype: 'BODY', recordtype: 'Transaction', custom_field_count: 24 },
          ],
          '3.4': [
            { id: '900', title: 'Month-End Deferred Revenue Waterfall', recordtype: 'Transaction', ispublic: 'T' },
          ],
          '4.1': [
            { status: 'RevArrng:B', arrangement_count: 310, revenue_element_count: 740 },
          ],
          '4.2': [
            { revenueplantype: 'ACTUAL', status: 'INPROGRESS', rev_rec_rule: 'Straight-Line Exact Days', plan_count: 520 },
            { revenueplantype: 'FORECAST', status: 'INPROGRESS', rev_rec_rule: 'Milestone Percentage', plan_count: 220 },
          ],
          '4.3': [
            { frequency: 'MONTHLY', scheduletype: 'STANDARD', schedule_count: 45 },
          ],
          '4.4': [
            { acctnumber: '2400', acctname: 'Deferred Revenue - SaaS', accttype: 'DeferRevenue', posting_lines: 18400, net_amount: -4250000 },
          ],
        },
      };

      const fixturePath = join(dir, 'carrot.fixture.json');
      const outDir = join(dir, 'out');
      writeFileSync(fixturePath, JSON.stringify(fixture), 'utf8');

      const cliRes = await runFingerprinterCli(
        [
          '--company',
          'carrot-systems',
          '--name',
          'Carrot Systems',
          '--archetype',
          'saas_asc606',
          '--fixture',
          fixturePath,
          '--out',
          outDir,
        ],
        { capturedAt: '2026-12-08' },
      );

      assert.equal(cliRes.exitCode, 0);
      assert.ok(cliRes.jsonPath && cliRes.markdownPath);

      const report = JSON.parse(readFileSync(cliRes.jsonPath, 'utf8')) as FingerprintReport;
      const md = readFileSync(cliRes.markdownPath, 'utf8');

      assertMatchesTemplateStructure(report);
      assert.equal(report.company, 'carrot-systems');
      assert.equal(report.displayName, 'Carrot Systems');
      assert.equal(report.netsuiteAccountId, '7010001');
      assert.equal(report.structure.oneWorldEnabled, true);
      assert.equal(report.structure.subsidiaries.length, 2);
      assert.equal(report.structure.subsidiaries[1].baseCurrency, 'GBP');
      assert.deepEqual(report.structure.activeSegments.customSegments, ['Product Line']);

      const custInvc = report.monthlyTransactionFootprint.find(
        (t) => t.transactionType === 'CustInvc',
      );
      assert.deepEqual(custInvc, {
        transactionType: 'CustInvc',
        monthlyHeadersAvg: 620,
        monthlyLinesAvg: 1860,
        postsToGl: true,
      });

      const revArrng = report.monthlyTransactionFootprint.find(
        (t) => t.transactionType === 'RevArrng',
      );
      assert.equal(revArrng?.postsToGl, false);

      assert.equal(report.verticalSpecificCapabilities.saasAsc606.enabled, true);
      assert.equal(report.verticalSpecificCapabilities.saasAsc606.usesArm, true);
      assert.equal(report.verticalSpecificCapabilities.saasAsc606.usesSuiteBilling, true);
      assert.deepEqual(report.verticalSpecificCapabilities.saasAsc606.sspAllocationRules, [
        'Straight-Line Exact Days',
        'Milestone Percentage',
      ]);
      assert.ok(
        report.verticalSpecificCapabilities.saasAsc606.contractModificationPatterns.includes(
          'Multi-element revenue arrangements',
        ),
      );

      assert.match(md, /# NetSuite Instance Fingerprint — Carrot Systems/);
      assert.match(md, /Carrot Systems UK Ltd\./);
      assert.match(md, /\*\*SaaS & ASC 606\*\* \| Yes/);
      assert.match(md, /Month-End Deferred Revenue Waterfall/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generates valid JSON and Markdown for Noble Construction (commercial_gc)', async () => {
    const dir = makeTempDir('ns-fp-noble-');
    try {
      const fixture: FingerprintFixture = {
        accountId: '7020002',
        responses: {
          ...baseCoreResponses(),
          '1.1': [
            {
              id: '1',
              name: 'Noble Construction LLC',
              parent: null,
              currency: '1',
              iselimination: 'F',
              isinactive: 'F',
            },
          ],
          '2.1': [
            { transaction_type: 'VendBill', tx_month: '2026-01', header_count: 340, line_count: 1020 },
            { transaction_type: 'CustInvc', tx_month: '2026-01', header_count: 45, line_count: 270 },
          ],
          '2.2': [
            { transaction_type: 'VendBill', subsidiary: '1', subsidiary_name: 'Noble Construction LLC', posted_tx_count: 340, gl_impact_lines: 2040 },
            { transaction_type: 'CustInvc', subsidiary: '1', subsidiary_name: 'Noble Construction LLC', posted_tx_count: 45, gl_impact_lines: 540 },
          ],
          '3.1': [
            { id: '21', scriptid: 'customrecord_subcontract_retainage', name: 'Subcontract Retainage Tracker', isinactive: 'F' },
            { id: '22', scriptid: 'customrecord_coi_lien_waiver', name: 'COI & Lien Waiver Compliance', isinactive: 'F' },
          ],
          '3.2': [
            { id: '61', scriptid: 'customdeploy_procore_sync_ue', recordtype: 'vendorbill', status: 'RELEASED', isdeployed: 'T', scripttype: 'USEREVENT', script_name: 'Procore AP Hold & Retainage' },
          ],
          '3.3': [{ fieldtype: 'BODY', recordtype: 'Transaction', custom_field_count: 19 }],
          '3.4': [{ id: '901', title: 'Monthly WIP Over/Under Billing Schedule', recordtype: 'Transaction', ispublic: 'T' }],
          '5.1': [
            { job_status: 'In Progress', job_count: 28 },
            { job_status: 'Closed', job_count: 112 },
          ],
          '5.2': [
            { transaction_type: 'PurchOrd', tx_count: 210, distinct_jobs_or_entities: 26 },
            { transaction_type: 'VendBill', tx_count: 1480, distinct_jobs_or_entities: 28 },
            { transaction_type: 'CustInvc', tx_count: 240, distinct_jobs_or_entities: 28 },
            { transaction_type: 'Journal', tx_count: 36, distinct_jobs_or_entities: 24 },
          ],
          '5.3': [
            { isbillable: 'T', time_entry_count: 3200, total_hours: 12800 },
            { isbillable: 'F', time_entry_count: 450, total_hours: 1800 },
          ],
        },
      };

      const fixturePath = join(dir, 'noble.fixture.json');
      const outDir = join(dir, 'out');
      writeFileSync(fixturePath, JSON.stringify(fixture), 'utf8');

      const cliRes = await runFingerprinterCli(
        [
          '--company',
          'noble-construction',
          '--name',
          'Noble Construction',
          '--archetype',
          'commercial_gc',
          '--fixture',
          fixturePath,
          '--out',
          outDir,
        ],
        { capturedAt: '2026-12-08' },
      );

      const report = JSON.parse(readFileSync(cliRes.jsonPath!, 'utf8')) as FingerprintReport;
      const md = readFileSync(cliRes.markdownPath!, 'utf8');

      assertMatchesTemplateStructure(report);
      const gc = report.verticalSpecificCapabilities.constructionProjectAccounting;
      assert.equal(gc.enabled, true);
      assert.equal(gc.arPayAppsAndRetainage, true);
      assert.equal(gc.apSubcontractsAndRetainage, true);
      assert.equal(gc.complianceHoldsCoiLienWaivers, true);
      assert.match(gc.wipCieBieMethod, /WIP \(CIE\/BIE\)/);

      assert.match(md, /# NetSuite Instance Fingerprint — Noble Construction/);
      assert.match(md, /\*\*Construction Project Accounting\*\* \| Yes/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generates valid JSON and Markdown for BeLit Inc. (mfg_aec_construction) including --all-probes graceful feature-disabled handling', async () => {
    const dir = makeTempDir('ns-fp-belit-');
    try {
      const fixture: FingerprintFixture = {
        accountId: '7030003',
        responses: {
          ...baseCoreResponses(),
          '1.1': [
            { id: '1', name: 'BeLit Holdings Inc.', parent: null, currency: '1', iselimination: 'F', isinactive: 'F' },
            { id: '2', name: 'BeLit A&E Design Studio', parent: '1', currency: '1', iselimination: 'F', isinactive: 'F' },
            { id: '3', name: 'BeLit Offsite Manufacturing LLC', parent: '1', currency: '1', iselimination: 'F', isinactive: 'F' },
            { id: '4', name: 'BeLit Field Construction LLC', parent: '1', currency: '1', iselimination: 'F', isinactive: 'F' },
            { id: '5', name: 'BeLit Eliminations', parent: '1', currency: '1', iselimination: 'T', isinactive: 'F' },
          ],
          '2.1': [
            { transaction_type: 'WorkOrd', tx_month: '2026-01', header_count: 95, line_count: 760 },
            { transaction_type: 'Build', tx_month: '2026-01', header_count: 88, line_count: 704 },
            { transaction_type: 'TrnfrOrd', tx_month: '2026-01', header_count: 40, line_count: 200 },
          ],
          '2.2': [
            { transaction_type: 'Build', subsidiary: '3', subsidiary_name: 'BeLit Offsite Manufacturing LLC', posted_tx_count: 88, gl_impact_lines: 1408 },
          ],
          '3.1': [],
          '3.2': [],
          '3.3': [{ fieldtype: 'COLUMN', recordtype: 'WorkOrder', custom_field_count: 11 }],
          '3.4': [{ id: '902', title: 'Intercompany Elimination Tie-Out', recordtype: 'Transaction', ispublic: 'T' }],
          // Section 4 (ARM) disabled in BeLit account -> must degrade gracefully with enabled=false & errorNote
          '4.1': {
            error: {
              status: 400,
              errorCode: 'INVALID_SEARCH_TYPE',
              detail: "Record 'RevenueElement' was not found.",
            },
          },
          '4.2': {
            error: {
              status: 400,
              errorCode: 'INVALID_SEARCH_TYPE',
              detail: "Record 'RevenuePlan' was not found.",
            },
          },
          '4.3': {
            error: {
              status: 400,
              errorCode: 'INVALID_SEARCH_TYPE',
              detail: "Record 'BillingSchedule' was not found.",
            },
          },
          '4.4': [],
          // Section 5 (Construction) active for BeLit onsite construction entity
          '5.1': [{ job_status: 'In Progress', job_count: 14 }],
          '5.2': [{ transaction_type: 'CustInvc', tx_count: 80, distinct_jobs_or_entities: 14 }],
          '5.3': [],
          // Section 6 (Manufacturing & Intercompany)
          '6.1.1': [{ itemtype: 'Assembly', item_count: 145 }],
          '6.1.2': [{ bom_count: 92 }],
          '6.2': [
            { transaction_type: 'WorkOrd', status: 'WorkOrd:D', tx_count: 420 },
            { transaction_type: 'Build', status: 'Build:B', tx_count: 395 },
          ],
          '6.3': [
            { transaction_type: 'IcPurchOrd', intercoadj: 'F', tx_count: 65 },
            { transaction_type: 'IcSalesOrd', intercoadj: 'F', tx_count: 65 },
            { transaction_type: 'Journal', intercoadj: 'T', tx_count: 24 },
          ],
          // Section 7 (Inventory costing)
          '7.1': [{ itemtype: 'Assembly', costingmethod: 'STANDARD', islotitem: 'F', isserialitem: 'F', item_count: 145 }],
          '7.2': {
            error: {
              status: 400,
              errorCode: 'INVALID_SEARCH_TYPE',
              detail: "Record 'InventoryNumber' was not found.",
            },
          },
          '7.3': [],
          '7.4': [],
          '7.5': [],
        },
      };

      const fixturePath = join(dir, 'belit.fixture.json');
      const outDir = join(dir, 'out');
      writeFileSync(fixturePath, JSON.stringify(fixture), 'utf8');

      const cliRes = await runFingerprinterCli(
        [
          '--company',
          'belit',
          '--name',
          'BeLit Inc.',
          '--archetype',
          'mfg_aec_construction',
          '--all-probes',
          '--fixture',
          fixturePath,
          '--out',
          outDir,
        ],
        { capturedAt: '2026-12-08' },
      );

      const report = JSON.parse(readFileSync(cliRes.jsonPath!, 'utf8')) as FingerprintReport;
      const md = readFileSync(cliRes.markdownPath!, 'utf8');

      assertMatchesTemplateStructure(report);
      assert.equal(report.structure.subsidiaries.length, 5);
      assert.equal(
        report.structure.subsidiaries.some((s) => s.isElimination),
        true,
      );

      // Section 4 cleanly degraded to enabled: false with errorNote
      assert.equal(report.verticalSpecificCapabilities.saasAsc606.enabled, false);
      assert.match(
        report.verticalSpecificCapabilities.saasAsc606.errorNote ?? '',
        /RevenueElement/,
      );

      // Section 6 manufacturing & intercompany enabled
      const mfg = report.verticalSpecificCapabilities.manufacturingAndIntercompany;
      assert.equal(mfg.enabled, true);
      assert.equal(mfg.usesWorkOrdersAndBoms, true);
      assert.equal(mfg.costingMethod, 'STANDARD');
      assert.deepEqual(mfg.intercompanyTransactionTypes, [
        'IcPurchOrd',
        'IcSalesOrd',
        'Journal',
      ]);
      assert.ok(
        mfg.eliminationRules.includes('Intercompany elimination journal (intercoadj=T)'),
      );
      assert.ok(
        mfg.eliminationRules.includes('Elimination subsidiary: BeLit Eliminations'),
      );

      // Hybrid construction capability also detected via --all-probes
      assert.equal(
        report.verticalSpecificCapabilities.constructionProjectAccounting.enabled,
        true,
      );

      assert.match(md, /# NetSuite Instance Fingerprint — BeLit Inc\./);
      assert.match(md, /\*\*Manufacturing & Intercompany\*\* \| Yes/);
      assert.match(md, /\*\*SaaS & ASC 606\*\* \| No/);
      assert.match(md, /INVALID_SEARCH_TYPE/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generates valid JSON and Markdown for Purcell International (food_import_distribution)', async () => {
    const dir = makeTempDir('ns-fp-purcell-');
    try {
      const fixture: FingerprintFixture = {
        accountId: '7040004',
        responses: {
          ...baseCoreResponses(),
          '1.1': [
            { id: '1', name: 'Purcell International Inc.', parent: null, currency: '1', iselimination: 'F', isinactive: 'F' },
          ],
          '1.2': [
            { id: '1', name: 'US Dollar', symbol: 'USD', isbasecurrency: 'T', isinactive: 'F' },
            { id: '2', name: 'Euro', symbol: 'EUR', isbasecurrency: 'F', isinactive: 'F' },
            { id: '3', name: 'Mexican Peso', symbol: 'MXN', isbasecurrency: 'F', isinactive: 'F' },
          ],
          '2.1': [
            { transaction_type: 'ItemRcpt', tx_month: '2026-01', header_count: 190, line_count: 1520 },
            { transaction_type: 'ItemShip', tx_month: '2026-01', header_count: 520, line_count: 3640 },
            { transaction_type: 'InbShip', tx_month: '2026-01', header_count: 38, line_count: 266 },
          ],
          '2.2': [
            { transaction_type: 'ItemRcpt', subsidiary: '1', subsidiary_name: 'Purcell International Inc.', posted_tx_count: 190, gl_impact_lines: 3040 },
            { transaction_type: 'ItemShip', subsidiary: '1', subsidiary_name: 'Purcell International Inc.', posted_tx_count: 520, gl_impact_lines: 7280 },
          ],
          '3.1': [
            { id: '31', scriptid: 'customrecord_sps_edi_850_856_810', name: 'SPS Commerce EDI 850 856 810', isinactive: 'F' },
            { id: '32', scriptid: 'customrecord_broker_commission_rebate', name: 'Broker Commission & Trade Spend Rebate', isinactive: 'F' },
          ],
          '3.2': [
            { id: '71', scriptid: 'customdeploy_catch_weight_ue', recordtype: 'itemfulfillment', status: 'RELEASED', isdeployed: 'T', scripttype: 'USEREVENT', script_name: 'FEFO Catch-Weight Allocator' },
          ],
          '3.3': [{ fieldtype: 'ITEM', recordtype: 'InventoryItem', custom_field_count: 14 }],
          '3.4': [{ id: '903', title: 'Lot Inventory Valuation & Expiration FEFO', recordtype: 'InventoryNumber', ispublic: 'T' }],
          '7.1': [
            { itemtype: 'InvtPart', costingmethod: 'LOTNUMBERED', islotitem: 'T', isserialitem: 'F', item_count: 640 },
            { itemtype: 'InvtPart', costingmethod: 'FIFO', islotitem: 'F', isserialitem: 'F', item_count: 120 },
          ],
          '7.2': [
            { total_inventory_numbers: 14850, with_expiration_date: 14620 },
          ],
          '7.3': [
            { transaction_type: 'ItemRcpt', tx_count: 1850, line_count: 14800 },
            { transaction_type: 'ItemShip', tx_count: 6100, line_count: 42700 },
            { transaction_type: 'InbShip', tx_count: 410, line_count: 2870 },
          ],
          '7.4': [
            { id: '1', name: 'Ocean Freight', allocationmethod: 'WEIGHT', isinactive: 'F' },
            { id: '2', name: 'Import Duty & Customs Brokerage', allocationmethod: 'VALUE', isinactive: 'F' },
          ],
          '7.5': [
            { currency: 'USD', transaction_type: 'CustInvc', tx_count: 5800 },
            { currency: 'EUR', transaction_type: 'VendBill', tx_count: 340 },
            { currency: 'MXN', transaction_type: 'VendBill', tx_count: 210 },
          ],
        },
      };

      const fixturePath = join(dir, 'purcell.fixture.json');
      const outDir = join(dir, 'out');
      writeFileSync(fixturePath, JSON.stringify(fixture), 'utf8');

      const cliRes = await runFingerprinterCli(
        [
          '--company',
          'purcell-international',
          '--name',
          'Purcell International',
          '--archetype',
          'food_import_distribution',
          '--fixture',
          fixturePath,
          '--out',
          outDir,
        ],
        { capturedAt: '2026-12-08' },
      );

      const report = JSON.parse(readFileSync(cliRes.jsonPath!, 'utf8')) as FingerprintReport;
      const md = readFileSync(cliRes.markdownPath!, 'utf8');

      assertMatchesTemplateStructure(report);
      assert.deepEqual(report.structure.currencies, ['USD', 'EUR', 'MXN']);

      const dist = report.verticalSpecificCapabilities.distributionAndSupplyChain;
      assert.equal(dist.enabled, true);
      assert.equal(dist.inventoryCostingMethod, 'LOTNUMBERED, FIFO');
      assert.equal(dist.lotAndExpirationTracking, true);
      assert.equal(dist.fefoOrCatchWeight, true);
      assert.equal(dist.inboundShipmentsAndLandedCost, true);
      assert.deepEqual(dist.ediTransactionSets, ['EDI 850', 'EDI 856', 'EDI 810']);
      assert.equal(dist.rebatesBillbacksBrokerCommissions, true);

      assert.match(md, /# NetSuite Instance Fingerprint — Purcell International/);
      assert.match(md, /\*\*Distribution & Supply Chain\*\* \| Yes/);
      assert.match(md, /USD, EUR, MXN/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('executes live mode end-to-end with OAuth 1.0 TBA env vars, pagination, and graceful non-OneWorld degradation', async () => {
    const dir = makeTempDir('ns-fp-live-');
    try {
      const seenHeaders: Array<Record<string, string>> = [];
      const seenUrls: string[] = [];

      const fetchMock: FetchLike = async (input, init) => {
        const url = String(input);
        seenUrls.push(url);
        seenHeaders.push(init?.headers ?? {});
        const { q } = JSON.parse(String(init?.body ?? '{}')) as { q: string };

        // Simulate non-OneWorld account (Subsidiary & AccountingBook unavailable)
        if (/FROM\s+(Subsidiary|AccountingBook)/i.test(q)) {
          return {
            ok: false,
            status: 400,
            text: async () =>
              JSON.stringify({
                status: 400,
                'o:errorDetails': [
                  {
                    detail: "Record 'Subsidiary' was not found.",
                    'o:errorCode': 'INVALID_SEARCH_TYPE',
                  },
                ],
              }),
          };
        }

        if (/FROM\s+Currency/i.test(q)) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                hasMore: false,
                items: [{ id: '1', name: 'US Dollar', symbol: 'USD', isbasecurrency: 'T', isinactive: 'F' }],
              }),
          };
        }

        // Simulate paginated transaction volume query (2.1)
        if (/TO_CHAR\(t\.trandate/i.test(q)) {
          const offset = new URL(url).searchParams.get('offset');
          if (offset === '0') {
            return {
              ok: true,
              status: 200,
              text: async () =>
                JSON.stringify({
                  hasMore: true,
                  offset: 0,
                  items: [{ transaction_type: 'CustInvc', tx_month: '2026-01', header_count: 100, line_count: 300 }],
                }),
            };
          }
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                hasMore: false,
                offset: 1,
                items: [{ transaction_type: 'CustInvc', tx_month: '2026-02', header_count: 140, line_count: 420 }],
              }),
          };
        }

        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ hasMore: false, items: [] }),
        };
      };

      const cliRes = await runFingerprinterCli(
        [
          '--company',
          'carrot-sandbox',
          '--name',
          'Carrot Sandbox',
          '--archetype',
          'saas_asc606',
          '--out',
          dir,
          '--limit',
          '1',
        ],
        {
          env: {
            NS_ACCOUNT_ID: '1234567_SB1',
            NS_CONSUMER_KEY: 'ck_live',
            NS_CONSUMER_SECRET: 'cs_live',
            NS_TOKEN_ID: 'tk_live',
            NS_TOKEN_SECRET: 'ts_live',
          },
          fetchImpl: fetchMock,
          capturedAt: '2026-12-08',
        },
      );

      assert.equal(cliRes.exitCode, 0);
      assert.ok(seenUrls.every((u) => u.startsWith('https://1234567-sb1.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql')));
      assert.ok(seenHeaders.every((h) => h.Prefer === 'transient'));
      assert.ok(
        seenHeaders.every(
          (h) =>
            h.Authorization.startsWith('OAuth realm="1234567_SB1"') &&
            h.Authorization.includes('oauth_signature_method="HMAC-SHA256"'),
        ),
      );

      const report = JSON.parse(readFileSync(cliRes.jsonPath!, 'utf8')) as FingerprintReport;
      assertMatchesTemplateStructure(report);
      assert.equal(report.structure.oneWorldEnabled, false);
      assert.equal(report.structure.multiBookEnabled, false);
      assert.equal(report.probeDiagnostics.mode, 'live');
      assert.equal(report.monthlyTransactionFootprint[0]?.monthlyHeadersAvg, 120);
      assert.equal(report.monthlyTransactionFootprint[0]?.monthlyLinesAvg, 360);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
