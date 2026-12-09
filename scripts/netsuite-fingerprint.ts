#!/usr/bin/env node
/**
 * Read-Only NetSuite Instance Fingerprinter CLI
 *
 * Executes strictly read-only SuiteQL queries from
 * `docs/migration/netsuite-fingerprint-queries.sql` against a NetSuite account
 * (via OAuth 1.0 TBA HMAC-SHA256 or OAuth 2.0 Bearer token) or offline against
 * a mocked JSON fixture, producing:
 *   - `<company>.fingerprint.json` (matching `docs/migration/netsuite-fingerprint-template.json`)
 *   - `<company>.fingerprint.md`   (executive summary of org, GL footprint, customizations & vertical readiness)
 *
 * Usage:
 *   node --experimental-strip-types scripts/netsuite-fingerprint.ts \
 *     --company carrot-systems \
 *     --name "Carrot Systems" \
 *     --archetype saas_asc606 \
 *     --out ./tmp/fingerprints
 *
 * Environment Variables (live mode):
 *   NS_ACCOUNT_ID        NetSuite account ID (e.g. 1234567 or 1234567_SB1)
 *   Option 1 — OAuth 2.0 M2M Bearer:
 *     NS_ACCESS_TOKEN    OAuth 2.0 Bearer access token
 *   Option 2 — OAuth 1.0 Token-Based Auth (HMAC-SHA256):
 *     NS_CONSUMER_KEY
 *     NS_CONSUMER_SECRET
 *     NS_TOKEN_ID
 *     NS_TOKEN_SECRET
 */

import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ARCHETYPES = [
  'saas_asc606',
  'commercial_gc',
  'mfg_aec_construction',
  'food_import_distribution',
] as const;

export type Archetype = (typeof ARCHETYPES)[number];

export const ARCHETYPE_VERTICAL_SECTION: Record<Archetype, number> = {
  saas_asc606: 4,
  commercial_gc: 5,
  mfg_aec_construction: 6,
  food_import_distribution: 7,
};

export interface ParsedQuery {
  /** Unique query identifier (e.g. "1.1", "2.3.1", "2.3.2", "4.1"). */
  id: string;
  /** Numbered query label from SQL file (e.g. "1.1", "2.3", "6.1"). */
  queryNumber: string;
  /** 1-based statement index within the numbered query block. */
  statementIndex: number;
  /** Total SQL statements inside the numbered query block. */
  statementCount: number;
  /** Human-readable title from the SQL comment header. */
  title: string;
  /** Section number (1-7). */
  sectionNumber: number;
  /** Section title. */
  sectionTitle: string;
  /** Whether the query is a core probe (1-3) or vertical probe (4-7). */
  kind: 'core' | 'vertical';
  /** Associated vertical archetype for sections 4-7. */
  archetype?: Archetype;
  /** Whether missing-record / feature-disabled errors should degrade gracefully. */
  optional: boolean;
  /** Single read-only SuiteQL statement (no trailing semicolon). */
  sql: string;
}

export interface ParsedSection {
  sectionNumber: number;
  title: string;
  kind: 'core' | 'vertical';
  archetype?: Archetype;
  queries: ParsedQuery[];
}

export type SuiteQlRow = Record<string, unknown>;

export interface SuiteQlPageResponse {
  items: SuiteQlRow[];
  hasMore?: boolean;
  offset?: number;
  count?: number;
  totalResults?: number;
}

export interface SuiteQlErrorPayload {
  status: number;
  errorCode?: string;
  detail: string;
}

export type FixtureQueryEntry =
  | SuiteQlRow[]
  | SuiteQlPageResponse
  | { pages: SuiteQlPageResponse[] }
  | { error: SuiteQlErrorPayload };

export interface FingerprintFixture {
  accountId?: string;
  responses: Record<string, FixtureQueryEntry>;
}

export interface OAuth1Credentials {
  kind: 'oauth1';
  accountId: string;
  consumerKey: string;
  consumerSecret: string;
  tokenId: string;
  tokenSecret: string;
}

export interface OAuth2Credentials {
  kind: 'oauth2';
  accountId: string;
  accessToken: string;
}

export type NetSuiteCredentials = OAuth1Credentials | OAuth2Credentials;

export interface QueryExecutionResult {
  queryId: string;
  queryNumber: string;
  sectionNumber: number;
  title: string;
  status: 'ok' | 'unavailable' | 'skipped';
  rows: SuiteQlRow[];
  pagesFetched: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface SubsidiaryFingerprint {
  netsuiteId: string;
  name: string;
  baseCurrency: string;
  isElimination: boolean;
  parentId: string | null;
}

export interface TransactionFootprintEntry {
  transactionType: string;
  monthlyHeadersAvg: number;
  monthlyLinesAvg: number;
  postsToGl: boolean;
}

export interface FingerprintReport {
  $schema: string;
  company: string;
  displayName: string;
  netsuiteAccountId: string;
  archetype: Archetype;
  capturedAt: string;
  structure: {
    oneWorldEnabled: boolean;
    subsidiaries: SubsidiaryFingerprint[];
    currencies: string[];
    multiBookEnabled: boolean;
    accountingBooks: string[];
    fiscalYearEndMonth: number;
    activeSegments: {
      departments: boolean;
      classes: boolean;
      locations: boolean;
      customSegments: string[];
    };
  };
  installedBundlesAndSuiteApps: Array<{
    name: string;
    bundleId: string;
    purpose: string;
  }>;
  externalSystemsAlongsideNetSuite: Array<{
    systemName: string;
    domain: string;
    integrationMethod: string;
  }>;
  monthlyTransactionFootprint: TransactionFootprintEntry[];
  customizationsAndCloseDependencies: {
    customRecordTypes: string[];
    criticalTransactionCustomFields: string[];
    glAffectingSuiteScripts: string[];
    criticalMonthEndSavedSearches: string[];
  };
  verticalSpecificCapabilities: {
    saasAsc606: {
      enabled: boolean;
      usesArm: boolean;
      usesSuiteBilling: boolean;
      contractModificationPatterns: string[];
      sspAllocationRules: string[];
      errorNote?: string;
    };
    constructionProjectAccounting: {
      enabled: boolean;
      arPayAppsAndRetainage: boolean;
      apSubcontractsAndRetainage: boolean;
      complianceHoldsCoiLienWaivers: boolean;
      wipCieBieMethod: string;
      errorNote?: string;
    };
    manufacturingAndIntercompany: {
      enabled: boolean;
      usesWorkOrdersAndBoms: boolean;
      costingMethod: string;
      intercompanyTransactionTypes: string[];
      eliminationRules: string[];
      errorNote?: string;
    };
    distributionAndSupplyChain: {
      enabled: boolean;
      inventoryCostingMethod: string;
      lotAndExpirationTracking: boolean;
      fefoOrCatchWeight: boolean;
      inboundShipmentsAndLandedCost: boolean;
      ediTransactionSets: string[];
      rebatesBillbacksBrokerCommissions: boolean;
      errorNote?: string;
    };
  };
  firstExternalAiAgentUseCases: string[];
  mirrorCutoverOrder: string[];
  probeDiagnostics: {
    mode: 'live' | 'fixture';
    sectionsExecuted: number[];
    queriesExecuted: number;
    queriesSucceeded: number;
    queriesUnavailable: number;
    coaActiveAccountCount: number;
    openAccountingPeriods: number;
    closedAccountingPeriods: number;
    entityCounts: Record<string, number>;
    itemCountsByType: Record<string, number>;
    glImpactLinesBySubsidiary: Array<{
      subsidiaryId: string;
      subsidiaryName: string;
      glImpactLines: number;
      postedTxCount: number;
    }>;
    queryResults: Array<{
      queryId: string;
      sectionNumber: number;
      title: string;
      status: 'ok' | 'unavailable' | 'skipped';
      rowCount: number;
      pagesFetched: number;
      errorCode?: string;
      errorMessage?: string;
    }>;
  };
}

export interface CliOptions {
  company?: string;
  name?: string;
  archetype?: Archetype;
  outDir: string;
  dryRun: boolean;
  fixturePath?: string;
  queriesPath: string;
  allProbes: boolean;
  pageLimit: number;
  help: boolean;
}

export class SuiteQlRequestError extends Error {
  readonly status: number;
  readonly errorCode?: string;
  readonly detail: string;
  readonly isFeatureDisabled: boolean;

  constructor(params: {
    status: number;
    errorCode?: string;
    detail: string;
    isFeatureDisabled: boolean;
  }) {
    super(
      `SuiteQL HTTP ${params.status}${params.errorCode ? ` (${params.errorCode})` : ''}: ${params.detail}`,
    );
    this.name = 'SuiteQlRequestError';
    this.status = params.status;
    this.errorCode = params.errorCode;
    this.detail = params.detail;
    this.isFeatureDisabled = params.isFeatureDisabled;
  }
}

const OPTIONAL_CORE_QUERY_NUMBERS = new Set(['1.1', '1.3', '1.6', '3.1', '3.2', '3.3', '3.4']);

const SECTION_ARCHETYPE_MAP: Record<number, Archetype | undefined> = {
  4: 'saas_asc606',
  5: 'commercial_gc',
  6: 'mfg_aec_construction',
  7: 'food_import_distribution',
};

const FORBIDDEN_WRITE_SQL_PATTERN =
  /\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|TRUNCATE|CREATE|REPLACE|GRANT|REVOKE|EXEC|EXECUTE|CALL|COMMIT|ROLLBACK)\b/i;

const FEATURE_DISABLED_PATTERNS = [
  /invalid search type/i,
  /record\s+['"]?[\w.]+['"]?\s+(was\s+)?not\s+found/i,
  /record type\s+['"]?[\w.]+['"]?\s+(is\s+)?not\s+(found|available|enabled)/i,
  /table\s+['"]?[\w.]+['"]?\s+(was\s+)?not\s+found/i,
  /unknown\s+(identifier|field|column|record)/i,
  /field\s+['"]?[\w.]+['"]?\s+(for\s+record\s+['"]?[\w.]+['"]?\s+)?(was\s+)?not\s+found/i,
  /feature\s+.*not\s+enabled/i,
  /not\s+enabled\s+in\s+this\s+account/i,
  /invalid_search_type/i,
  /nonexistent_record/i,
  /invalid_record_type/i,
  /insufficient\s+permission/i,
  /permission\s+violation/i,
  /you\s+do\s+not\s+have\s+permission/i,
];

const DEFAULT_QUERIES_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../docs/migration/netsuite-fingerprint-queries.sql',
);

/**
 * Strips SQL comments and single-quoted string literals so read-only keyword checks
 * inspect only executable SQL tokens.
 */
function stripSqlCommentsAndLiterals(sql: string): string {
  let result = '';
  let i = 0;
  let inSingleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        result += '\n';
      }
      i += 1;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        result += ' ';
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }

    if (inSingleQuote) {
      if (ch === "'" && next === "'") {
        i += 2;
      } else if (ch === "'") {
        inSingleQuote = false;
        result += " '' ";
        i += 1;
      } else {
        i += 1;
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      i += 1;
      continue;
    }

    result += ch;
    i += 1;
  }

  return result;
}

/**
 * Enforces strictly read-only SQL execution. Rejects any statement that does not
 * begin with SELECT/WITH or contains write/DDL keywords outside string literals.
 */
export function assertReadOnlySql(sql: string): void {
  const sanitized = stripSqlCommentsAndLiterals(sql).trim();
  if (!sanitized) {
    throw new Error('Refusing to execute empty SQL statement.');
  }
  if (!/^(SELECT|WITH)\b/i.test(sanitized)) {
    throw new Error(
      `Refusing to execute non-read-only SQL statement (must start with SELECT or WITH): ${sanitized.slice(0, 80)}`,
    );
  }
  const forbidden = sanitized.match(FORBIDDEN_WRITE_SQL_PATTERN);
  if (forbidden) {
    throw new Error(
      `Refusing to execute SQL statement containing write/DDL keyword "${forbidden[0]}".`,
    );
  }
}

/**
 * Splits a block of SQL into individual semicolon-delimited statements while
 * ignoring semicolons inside single-quoted string literals or comments.
 */
function splitSqlStatements(sqlBlock: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sqlBlock.length; i += 1) {
    const ch = sqlBlock[i];
    const next = sqlBlock[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        current += '\n';
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i += 1;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }

    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed) {
        statements.push(trimmed);
      }
      current = '';
      continue;
    }

    current += ch;
  }

  const trailing = current.trim();
  if (trailing) {
    statements.push(trailing);
  }

  return statements;
}

/**
 * Parses `docs/migration/netsuite-fingerprint-queries.sql` into structured
 * sections (Core 1-3 + Vertical probes 4-7) and validated read-only SuiteQL queries.
 */
export function parseFingerprintQueries(sqlSource: string): ParsedSection[] {
  const lines = sqlSource.split(/\r?\n/);
  const sections: ParsedSection[] = [];

  let currentSection: ParsedSection | null = null;
  let currentQueryNumber: string | null = null;
  let currentQueryTitle = '';
  let currentSqlLines: string[] = [];

  const flushCurrentQuery = (): void => {
    if (!currentSection || !currentQueryNumber) {
      currentSqlLines = [];
      return;
    }

    const rawBlock = currentSqlLines.join('\n').trim();
    const statements = splitSqlStatements(rawBlock);

    statements.forEach((stmt, idx) => {
      assertReadOnlySql(stmt);
      const statementIndex = idx + 1;
      const statementCount = statements.length;
      const id =
        statementCount === 1
          ? currentQueryNumber!
          : `${currentQueryNumber}.${statementIndex}`;
      const title =
        statementCount === 1
          ? currentQueryTitle
          : `${currentQueryTitle} (Part ${statementIndex}/${statementCount})`;

      currentSection!.queries.push({
        id,
        queryNumber: currentQueryNumber!,
        statementIndex,
        statementCount,
        title,
        sectionNumber: currentSection!.sectionNumber,
        sectionTitle: currentSection!.title,
        kind: currentSection!.kind,
        archetype: currentSection!.archetype,
        optional:
          currentSection!.kind === 'vertical' ||
          OPTIONAL_CORE_QUERY_NUMBERS.has(currentQueryNumber!),
        sql: stmt,
      });
    });

    currentQueryNumber = null;
    currentQueryTitle = '';
    currentSqlLines = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();

    const sectionMatch = trimmed.match(/^--\s*SECTION\s+(\d+):\s*(.+)$/i);
    if (sectionMatch) {
      flushCurrentQuery();
      const sectionNumber = Number.parseInt(sectionMatch[1], 10);
      const title = sectionMatch[2].trim();
      const kind: 'core' | 'vertical' = sectionNumber <= 3 ? 'core' : 'vertical';
      const archetype = SECTION_ARCHETYPE_MAP[sectionNumber];
      currentSection = {
        sectionNumber,
        title,
        kind,
        archetype,
        queries: [],
      };
      sections.push(currentSection);
      continue;
    }

    const queryMatch = trimmed.match(/^--\s*(\d+\.\d+)\s+(.+)$/);
    if (queryMatch && currentSection) {
      flushCurrentQuery();
      currentQueryNumber = queryMatch[1];
      currentQueryTitle = queryMatch[2].trim();
      continue;
    }

    if (currentSection && currentQueryNumber) {
      // Skip decorative divider comments so they don't pollute statement text
      if (/^--\s*=+$/.test(trimmed)) {
        continue;
      }
      currentSqlLines.push(line);
    }
  }

  flushCurrentQuery();
  return sections;
}

/**
 * Selects which sections to run for a given archetype (Core 1-3 + matching vertical probe,
 * or all 7 sections if `allProbes` is enabled or no archetype is specified in dry-run).
 */
export function selectSectionsForRun(
  sections: ParsedSection[],
  archetype?: Archetype,
  allProbes = false,
): ParsedSection[] {
  if (allProbes || !archetype) {
    return sections;
  }
  const verticalSection = ARCHETYPE_VERTICAL_SECTION[archetype];
  return sections.filter(
    (section) => section.kind === 'core' || section.sectionNumber === verticalSection,
  );
}

/**
 * Normalizes a NetSuite account ID into both REST hostname slug (`1234567-sb1`)
 * and OAuth 1.0 realm (`1234567_SB1`).
 */
export function normalizeNetSuiteAccountId(accountId: string): {
  hostSlug: string;
  realm: string;
} {
  const cleaned = accountId.trim();
  if (!cleaned || !/^[a-zA-Z0-9_-]+$/.test(cleaned)) {
    throw new Error(
      `Invalid NS_ACCOUNT_ID "${accountId}". Expected alphanumeric characters with optional "_" or "-" (e.g. "1234567" or "1234567_SB1").`,
    );
  }
  return {
    hostSlug: cleaned.toLowerCase().replace(/_/g, '-'),
    realm: cleaned.toUpperCase().replace(/-/g, '_'),
  };
}

/**
 * Builds the NetSuite SuiteQL REST endpoint URL for a given account ID and page.
 */
export function buildSuiteQlUrl(
  accountId: string,
  options: { limit: number; offset: number },
): string {
  const { hostSlug } = normalizeNetSuiteAccountId(accountId);
  const url = new URL(
    `https://${hostSlug}.suitetalk.api.netsuite.com/services/rest/query/v1/suiteql`,
  );
  url.searchParams.set('limit', String(options.limit));
  url.searchParams.set('offset', String(options.offset));
  return url.toString();
}

/**
 * RFC 3986 / RFC 5849 percent encoding required for OAuth 1.0 signatures.
 */
export function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Builds a NetSuite OAuth 1.0 Token-Based Auth (TBA) Authorization header using
 * HMAC-SHA256 from `node:crypto` (zero external dependencies).
 */
export function buildOAuth1Header(params: {
  method: string;
  url: string;
  credentials: OAuth1Credentials;
  timestamp?: string;
  nonce?: string;
}): string {
  const parsedUrl = new URL(params.url);
  const { realm } = normalizeNetSuiteAccountId(params.credentials.accountId);
  const timestamp = params.timestamp ?? Math.floor(Date.now() / 1000).toString();
  const nonce = params.nonce ?? randomBytes(16).toString('hex');

  const oauthParams: Array<[string, string]> = [
    ['oauth_consumer_key', params.credentials.consumerKey],
    ['oauth_nonce', nonce],
    ['oauth_signature_method', 'HMAC-SHA256'],
    ['oauth_timestamp', timestamp],
    ['oauth_token', params.credentials.tokenId],
    ['oauth_version', '1.0'],
  ];

  // RFC 5849: Include URL query parameters in signature base string, exclude realm.
  const allParams: Array<[string, string]> = [...oauthParams];
  parsedUrl.searchParams.forEach((value, key) => {
    allParams.push([key, value]);
  });

  const encodedPairs = allParams
    .map(([k, v]) => [rfc3986Encode(k), rfc3986Encode(v)] as const)
    .sort(([k1, v1], [k2, v2]) => (k1 === k2 ? v1.localeCompare(v2) : k1.localeCompare(k2)));

  const normalizedParams = encodedPairs.map(([k, v]) => `${k}=${v}`).join('&');
  const baseUrl = `${parsedUrl.protocol}//${parsedUrl.host}${parsedUrl.pathname}`;
  const signatureBaseString = [
    params.method.toUpperCase(),
    rfc3986Encode(baseUrl),
    rfc3986Encode(normalizedParams),
  ].join('&');

  const signingKey = `${rfc3986Encode(params.credentials.consumerSecret)}&${rfc3986Encode(params.credentials.tokenSecret)}`;
  const signature = createHmac('sha256', signingKey)
    .update(signatureBaseString)
    .digest('base64');

  const headerParts = [
    `realm="${rfc3986Encode(realm)}"`,
    `oauth_consumer_key="${rfc3986Encode(params.credentials.consumerKey)}"`,
    `oauth_token="${rfc3986Encode(params.credentials.tokenId)}"`,
    `oauth_signature_method="HMAC-SHA256"`,
    `oauth_timestamp="${rfc3986Encode(timestamp)}"`,
    `oauth_nonce="${rfc3986Encode(nonce)}"`,
    `oauth_version="1.0"`,
    `oauth_signature="${rfc3986Encode(signature)}"`,
  ];

  return `OAuth ${headerParts.join(', ')}`;
}

/**
 * Resolves NetSuite credentials from environment variables.
 * Supports OAuth 2.0 Bearer (`NS_ACCESS_TOKEN`) or OAuth 1.0 TBA.
 */
export function resolveCredentialsFromEnv(
  env: Record<string, string | undefined> = process.env,
): NetSuiteCredentials {
  const accountId = env.NS_ACCOUNT_ID?.trim();
  if (!accountId) {
    throw new Error(
      'Missing NS_ACCOUNT_ID environment variable. Provide NS_ACCOUNT_ID with either NS_ACCESS_TOKEN (OAuth 2.0) or NS_CONSUMER_KEY/NS_CONSUMER_SECRET/NS_TOKEN_ID/NS_TOKEN_SECRET (OAuth 1.0 TBA), or pass --fixture / --dry-run.',
    );
  }
  normalizeNetSuiteAccountId(accountId);

  const accessToken = env.NS_ACCESS_TOKEN?.trim();
  if (accessToken) {
    return {
      kind: 'oauth2',
      accountId,
      accessToken,
    };
  }

  const consumerKey = env.NS_CONSUMER_KEY?.trim();
  const consumerSecret = env.NS_CONSUMER_SECRET?.trim();
  const tokenId = env.NS_TOKEN_ID?.trim();
  const tokenSecret = env.NS_TOKEN_SECRET?.trim();

  if (consumerKey && consumerSecret && tokenId && tokenSecret) {
    return {
      kind: 'oauth1',
      accountId,
      consumerKey,
      consumerSecret,
      tokenId,
      tokenSecret,
    };
  }

  throw new Error(
    'Incomplete NetSuite authentication env vars. Set NS_ACCESS_TOKEN for OAuth 2.0 Bearer auth, or set all four OAuth 1.0 TBA vars: NS_CONSUMER_KEY, NS_CONSUMER_SECRET, NS_TOKEN_ID, NS_TOKEN_SECRET.',
  );
}

/**
 * Builds request headers for NetSuite SuiteQL REST calls (`Prefer: transient`).
 */
export function buildSuiteQlHeaders(params: {
  url: string;
  credentials: NetSuiteCredentials;
  timestamp?: string;
  nonce?: string;
}): Record<string, string> {
  const authorization =
    params.credentials.kind === 'oauth2'
      ? `Bearer ${params.credentials.accessToken}`
      : buildOAuth1Header({
          method: 'POST',
          url: params.url,
          credentials: params.credentials,
          timestamp: params.timestamp,
          nonce: params.nonce,
        });

  return {
    Authorization: authorization,
    Prefer: 'transient',
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

/**
 * Extracts structured error code & detail from a NetSuite REST error response body.
 */
export function parseNetSuiteErrorBody(bodyText: string): {
  errorCode?: string;
  detail: string;
} {
  try {
    const parsed = JSON.parse(bodyText) as {
      title?: string;
      detail?: string;
      'o:errorDetails'?: Array<{
        detail?: string;
        'o:errorCode'?: string;
      }>;
    };
    const firstDetail = parsed['o:errorDetails']?.[0];
    if (firstDetail) {
      return {
        errorCode: firstDetail['o:errorCode'],
        detail: firstDetail.detail || parsed.detail || parsed.title || bodyText,
      };
    }
    return {
      detail: parsed.detail || parsed.title || bodyText,
    };
  } catch {
    return {
      detail: bodyText.trim() || 'Unknown SuiteQL error',
    };
  }
}

/**
 * Determines whether a SuiteQL HTTP error represents an unavailable NetSuite feature,
 * missing record/table, or insufficient role permission on an optional probe.
 */
export function isFeatureDisabledError(
  status: number,
  detail: string,
  errorCode?: string,
): boolean {
  if (status === 401 || status >= 500) {
    return false;
  }
  if (status === 404) {
    return true;
  }
  if (status !== 400 && status !== 403) {
    return false;
  }
  const combined = `${errorCode ?? ''} ${detail}`;
  return FEATURE_DISABLED_PATTERNS.some((pattern) => pattern.test(combined));
}

export interface FetchRequestInitLike {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export type FetchLike = (
  input: string | URL,
  init?: FetchRequestInitLike,
) => Promise<{
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}>;

/**
 * Executes a single read-only SuiteQL statement against NetSuite with full
 * `hasMore` / `offset` / `limit` pagination.
 */
export async function executeSuiteQlQuery(params: {
  sql: string;
  credentials: NetSuiteCredentials;
  fetchImpl?: FetchLike;
  pageLimit?: number;
  maxPages?: number;
}): Promise<{ rows: SuiteQlRow[]; pagesFetched: number }> {
  assertReadOnlySql(params.sql);

  const fetchImpl: FetchLike = params.fetchImpl ?? (globalThis.fetch as FetchLike);
  const pageLimit = Math.min(Math.max(params.pageLimit ?? 1000, 1), 1000);
  const maxPages = params.maxPages ?? 100;

  const allRows: SuiteQlRow[] = [];
  let offset = 0;
  let pagesFetched = 0;

  while (pagesFetched < maxPages) {
    const url = buildSuiteQlUrl(params.credentials.accountId, {
      limit: pageLimit,
      offset,
    });
    const headers = buildSuiteQlHeaders({
      url,
      credentials: params.credentials,
    });

    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ q: params.sql }),
    });

    const bodyText = await response.text();
    if (!response.ok) {
      const { errorCode, detail } = parseNetSuiteErrorBody(bodyText);
      throw new SuiteQlRequestError({
        status: response.status,
        errorCode,
        detail,
        isFeatureDisabled: isFeatureDisabledError(response.status, detail, errorCode),
      });
    }

    const page = JSON.parse(bodyText) as SuiteQlPageResponse;
    const items = Array.isArray(page.items) ? page.items : [];
    pagesFetched += 1;

    for (const item of items) {
      allRows.push(normalizeRowKeys(item));
    }

    if (!page.hasMore || items.length === 0) {
      break;
    }

    offset += items.length;
  }

  return { rows: allRows, pagesFetched };
}

/**
 * Normalizes row object keys to lowercase so queries work consistently regardless
 * of whether SuiteQL or a fixture returns lowercase/uppercase column names.
 */
function normalizeRowKeys(row: SuiteQlRow): SuiteQlRow {
  const normalized: SuiteQlRow = {};
  for (const [key, value] of Object.entries(row)) {
    normalized[key.toLowerCase()] = value;
  }
  return normalized;
}

/**
 * Executes a single query against an offline fixture map, supporting plain arrays,
 * single-page SuiteQL responses, multi-page responses, and simulated NetSuite errors.
 */
export function executeFixtureQuery(
  query: ParsedQuery,
  fixture: FingerprintFixture,
): QueryExecutionResult {
  assertReadOnlySql(query.sql);

  const entry = fixture.responses[query.id];
  if (entry === undefined) {
    return {
      queryId: query.id,
      queryNumber: query.queryNumber,
      sectionNumber: query.sectionNumber,
      title: query.title,
      status: 'skipped',
      rows: [],
      pagesFetched: 0,
      errorMessage: `No fixture entry provided for query ${query.id}`,
    };
  }

  if (!Array.isArray(entry) && 'error' in entry && entry.error) {
    const { status, errorCode, detail } = entry.error;
    const featureDisabled = isFeatureDisabledError(status, detail, errorCode);
    if (query.optional && featureDisabled) {
      return {
        queryId: query.id,
        queryNumber: query.queryNumber,
        sectionNumber: query.sectionNumber,
        title: query.title,
        status: 'unavailable',
        rows: [],
        pagesFetched: 0,
        errorCode,
        errorMessage: detail,
      };
    }
    throw new SuiteQlRequestError({
      status,
      errorCode,
      detail,
      isFeatureDisabled: featureDisabled,
    });
  }

  if (Array.isArray(entry)) {
    return {
      queryId: query.id,
      queryNumber: query.queryNumber,
      sectionNumber: query.sectionNumber,
      title: query.title,
      status: 'ok',
      rows: entry.map(normalizeRowKeys),
      pagesFetched: 1,
    };
  }

  if ('pages' in entry && Array.isArray(entry.pages)) {
    const rows: SuiteQlRow[] = [];
    let pagesFetched = 0;
    for (const page of entry.pages) {
      pagesFetched += 1;
      for (const item of page.items ?? []) {
        rows.push(normalizeRowKeys(item));
      }
      if (!page.hasMore) {
        break;
      }
    }
    return {
      queryId: query.id,
      queryNumber: query.queryNumber,
      sectionNumber: query.sectionNumber,
      title: query.title,
      status: 'ok',
      rows,
      pagesFetched,
    };
  }

  const singlePage = entry as SuiteQlPageResponse;
  return {
    queryId: query.id,
    queryNumber: query.queryNumber,
    sectionNumber: query.sectionNumber,
    title: query.title,
    status: 'ok',
    rows: (singlePage.items ?? []).map(normalizeRowKeys),
    pagesFetched: 1,
  };
}

/**
 * Executes all selected queries in either live or fixture mode, degrading gracefully
 * when optional NetSuite features/records are disabled.
 */
export async function executeSelectedQueries(params: {
  sections: ParsedSection[];
  mode: 'live' | 'fixture';
  credentials?: NetSuiteCredentials;
  fixture?: FingerprintFixture;
  fetchImpl?: FetchLike;
  pageLimit?: number;
}): Promise<Map<string, QueryExecutionResult>> {
  const results = new Map<string, QueryExecutionResult>();

  for (const section of params.sections) {
    for (const query of section.queries) {
      if (params.mode === 'fixture') {
        if (!params.fixture) {
          throw new Error('Fixture object is required when running in fixture mode.');
        }
        results.set(query.id, executeFixtureQuery(query, params.fixture));
        continue;
      }

      if (!params.credentials) {
        throw new Error('NetSuite credentials are required when running in live mode.');
      }

      try {
        const { rows, pagesFetched } = await executeSuiteQlQuery({
          sql: query.sql,
          credentials: params.credentials,
          fetchImpl: params.fetchImpl,
          pageLimit: params.pageLimit,
        });
        results.set(query.id, {
          queryId: query.id,
          queryNumber: query.queryNumber,
          sectionNumber: query.sectionNumber,
          title: query.title,
          status: 'ok',
          rows,
          pagesFetched,
        });
      } catch (error) {
        if (
          error instanceof SuiteQlRequestError &&
          query.optional &&
          error.isFeatureDisabled
        ) {
          results.set(query.id, {
            queryId: query.id,
            queryNumber: query.queryNumber,
            sectionNumber: query.sectionNumber,
            title: query.title,
            status: 'unavailable',
            rows: [],
            pagesFetched: 0,
            errorCode: error.errorCode,
            errorMessage: error.detail,
          });
          continue;
        }
        throw error;
      }
    }
  }

  return results;
}

function toNsBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toUpperCase();
    return normalized === 'T' || normalized === 'TRUE' || normalized === 'Y' || normalized === '1';
  }
  return false;
}

function toNum(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function toStr(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function parseMonthFromDate(value: unknown): number | null {
  const raw = toStr(value);
  if (!raw) return null;
  // ISO YYYY-MM-DD
  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const month = Number.parseInt(isoMatch[2], 10);
    return month >= 1 && month <= 12 ? month : null;
  }
  // US MM/DD/YYYY (common NetSuite date output)
  const usMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (usMatch) {
    const month = Number.parseInt(usMatch[1], 10);
    return month >= 1 && month <= 12 ? month : null;
  }
  const date = new Date(raw);
  if (!Number.isNaN(date.getTime())) {
    return date.getUTCMonth() + 1;
  }
  return null;
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const val of values) {
    const trimmed = val.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function collectSectionErrors(
  results: Map<string, QueryExecutionResult>,
  sectionNumber: number,
): string | undefined {
  const notes: string[] = [];
  for (const res of results.values()) {
    if (res.sectionNumber === sectionNumber && res.status === 'unavailable') {
      notes.push(
        `Query ${res.queryId} (${res.title}): ${res.errorCode ? `[${res.errorCode}] ` : ''}${res.errorMessage ?? 'Feature not enabled'}`,
      );
    }
  }
  return notes.length > 0 ? notes.join('; ') : undefined;
}

function getArchetypeRecommendations(archetype: Archetype): {
  useCases: string[];
  cutoverOrder: string[];
} {
  switch (archetype) {
    case 'saas_asc606':
      return {
        useCases: [
          'Month-end close tie-out and ASC 606 deferred revenue waterfall variance explanation',
          'SaaS contract review and SSP / modification allocation proposal',
          'Unbilled AR and billing schedule reconciliation against NetSuite ARM',
        ],
        cutoverOrder: [
          '1. MIRROR_READ_ONLY (GL + Trial Balance + ARM Deferred Revenue Mirror)',
          '2. PARALLEL_VERIFY (Subscriptions, Billing Schedules & ASC 606 Revenue Schedules)',
          '3. SYSTEM_OF_RECORD (Revenue Recognition & Billing Cutover)',
        ],
      };
    case 'commercial_gc':
      return {
        useCases: [
          'Month-end WIP (CIE/BIE) over/under-billing rollforward and job cost variance explanation',
          'Subcontractor AP vendor bill coding, retainage validation, and compliance hold checks',
          'AIA G702/G703 progress billing review against committed subcontracts',
        ],
        cutoverOrder: [
          '1. MIRROR_READ_ONLY (GL + Trial Balance + Job Cost Ledger)',
          '2. PARALLEL_VERIFY (AP Subcontracts, Retainage & Monthly WIP / AIA Billing)',
          '3. SYSTEM_OF_RECORD (Job Cost & Construction Accounting Cutover, keeping Procore alongside)',
        ],
      };
    case 'mfg_aec_construction':
      return {
        useCases: [
          'Multi-subsidiary intercompany reconciliation and elimination variance explanation',
          'Work order / BOM manufacturing WIP absorption and variance analysis',
          'Cross-entity project + factory margin tie-out across A&E, offsite mfg, and field construction',
        ],
        cutoverOrder: [
          '1. MIRROR_READ_ONLY (Multi-Subsidiary Consolidated GL + Intercompany Mirror)',
          '2. PARALLEL_VERIFY (Intercompany Eliminations, Job Costing & Manufacturing Costing Subledger)',
          '3. SYSTEM_OF_RECORD (Staged Subsidiary Cutover by Legal Entity)',
        ],
      };
    case 'food_import_distribution':
      return {
        useCases: [
          'Inventory subledger-to-GL valuation tie-out across lot-tracked warehouses',
          'Inbound shipment landed cost allocation (freight, duty, brokerage) and AP variance check',
          'Trade spend, customer deduction/billback, and broker commission accrual review',
        ],
        cutoverOrder: [
          '1. MIRROR_READ_ONLY (GL + Trial Balance + Perpetual Inventory & FX Mirror)',
          '2. PARALLEL_VERIFY (Lot/FEFO Inventory Valuation, Landed Cost & Multi-Currency Revaluation)',
          '3. SYSTEM_OF_RECORD (Financial & Inventory Subledger Cutover, keeping 3PL WMS / EDI alongside)',
        ],
      };
  }
}

/**
 * Transforms executed SuiteQL query results into the canonical FingerprintReport
 * matching `docs/migration/netsuite-fingerprint-template.json`.
 */
export function buildFingerprintReport(params: {
  company: string;
  displayName: string;
  netsuiteAccountId: string;
  archetype: Archetype;
  mode: 'live' | 'fixture';
  sectionsExecuted: number[];
  results: Map<string, QueryExecutionResult>;
  capturedAt?: string;
}): FingerprintReport {
  const { results } = params;
  const rowsOf = (id: string): SuiteQlRow[] => results.get(id)?.rows ?? [];
  const statusOf = (id: string): QueryExecutionResult['status'] =>
    results.get(id)?.status ?? 'skipped';

  // --- 1.2 Currencies ---
  const currencyRows = rowsOf('1.2');
  const currencyIdToSymbol = new Map<string, string>();
  const baseCurrencies: string[] = [];
  const otherCurrencies: string[] = [];

  for (const row of currencyRows) {
    const id = toStr(row.id);
    const symbol = toStr(row.symbol) || toStr(row.name);
    if (id && symbol) {
      currencyIdToSymbol.set(id, symbol);
    }
    if (!toNsBool(row.isinactive) && symbol) {
      if (toNsBool(row.isbasecurrency)) {
        baseCurrencies.push(symbol);
      } else {
        otherCurrencies.push(symbol);
      }
    }
  }
  const currencies = uniqueStrings([...baseCurrencies, ...otherCurrencies]);
  if (currencies.length === 0) {
    currencies.push('USD');
  }

  // --- 1.1 Subsidiaries ---
  const subStatus = statusOf('1.1');
  const subRows = rowsOf('1.1');
  const activeSubRows = subRows.filter((row) => !toNsBool(row.isinactive));
  const subsidiaries: SubsidiaryFingerprint[] = activeSubRows.map((row) => {
    const currencyRaw = toStr(row.currency);
    const baseCurrency =
      currencyIdToSymbol.get(currencyRaw) || currencyRaw || currencies[0] || 'USD';
    const parentRaw = toStr(row.parent);
    return {
      netsuiteId: toStr(row.id),
      name: toStr(row.name) || toStr(row.fullname),
      baseCurrency,
      isElimination: toNsBool(row.iselimination),
      parentId: parentRaw ? parentRaw : null,
    };
  });
  const oneWorldEnabled = subStatus === 'ok' && subsidiaries.length > 0;

  // --- 1.3 Accounting Books ---
  const bookStatus = statusOf('1.3');
  const bookRows = rowsOf('1.3');
  const accountingBooks = uniqueStrings(
    bookRows.map((row) => toStr(row.name)).filter(Boolean),
  );
  const multiBookEnabled =
    bookStatus === 'ok' &&
    (accountingBooks.length > 1 || bookRows.some((row) => !toNsBool(row.isprimary)));
  if (accountingBooks.length === 0) {
    accountingBooks.push('Primary Accounting Book');
  }

  // --- 1.4 Accounting Periods ---
  const periodRows = rowsOf('1.4');
  let fiscalYearEndMonth = 12;
  const yearRows = periodRows.filter((row) => toNsBool(row.isyear));
  if (yearRows.length > 0) {
    const parsed = parseMonthFromDate(yearRows[yearRows.length - 1].enddate);
    if (parsed !== null) {
      fiscalYearEndMonth = parsed;
    }
  }
  const postingPeriods = periodRows.filter(
    (row) => !toNsBool(row.isyear) && !toNsBool(row.isquarter),
  );
  const closedAccountingPeriods = postingPeriods.filter((row) => toNsBool(row.closed)).length;
  const openAccountingPeriods = postingPeriods.length - closedAccountingPeriods;

  // --- 1.5 Chart of Accounts Summary ---
  const coaRows = rowsOf('1.5');
  const coaActiveAccountCount = coaRows
    .filter((row) => !toNsBool(row.isinactive))
    .reduce((sum, row) => sum + toNum(row.account_count), 0);

  // --- 1.6 Active Segments ---
  const segmentRows = rowsOf('1.6');
  const segmentActiveCount = (segmentType: string): number =>
    segmentRows
      .filter(
        (row) =>
          toStr(row.segment_type).toLowerCase() === segmentType.toLowerCase() &&
          !toNsBool(row.isinactive),
      )
      .reduce((sum, row) => sum + toNum(row.record_count), 0);

  // --- 3.1 Custom Record Types (also extracts Custom Segments `customrecord_cseg*`) ---
  const customRecRows = rowsOf('3.1').filter((row) => !toNsBool(row.isinactive));
  const customSegments = uniqueStrings(
    customRecRows
      .filter((row) => toStr(row.scriptid).toLowerCase().startsWith('customrecord_cseg'))
      .map((row) => toStr(row.name) || toStr(row.scriptid)),
  );
  const customRecordTypes = uniqueStrings(
    customRecRows.map((row) => {
      const name = toStr(row.name);
      const scriptId = toStr(row.scriptid);
      return scriptId ? `${name} (${scriptId})` : name;
    }),
  );

  // --- 3.2 Deployed SuiteScripts ---
  const scriptRows = rowsOf('3.2');
  const glAffectingSuiteScripts = uniqueStrings(
    scriptRows.map((row) => {
      const scriptName = toStr(row.script_name) || toStr(row.name) || toStr(row.scriptid);
      const scriptType = toStr(row.scripttype);
      const recordType = toStr(row.recordtype);
      const scriptId = toStr(row.scriptid);
      const meta = [scriptType, recordType ? `on ${recordType}` : '']
        .filter(Boolean)
        .join(' ');
      return `${scriptName}${meta ? ` [${meta}]` : ''}${scriptId ? ` (${scriptId})` : ''}`;
    }),
  );

  // --- 3.3 Custom Fields Inventory ---
  const customFieldRows = rowsOf('3.3');
  const criticalTransactionCustomFields = customFieldRows.map((row) => {
    const recordType = toStr(row.recordtype) || 'Unspecified';
    const fieldType = toStr(row.fieldtype) || 'CustomField';
    const count = toNum(row.custom_field_count);
    return `${recordType} (${fieldType}): ${count} fields`;
  });

  // --- 3.4 Public Saved Searches ---
  const savedSearchRows = rowsOf('3.4');
  const criticalMonthEndSavedSearches = uniqueStrings(
    savedSearchRows.map((row) => {
      const title = toStr(row.title);
      const recordType = toStr(row.recordtype);
      const id = toStr(row.id);
      return `${title}${recordType ? ` [${recordType}]` : ''}${id ? ` (id:${id})` : ''}`;
    }),
  );

  // Combined customization text corpus for heuristic capability detection
  const customizationCorpus = [
    ...customRecordTypes,
    ...glAffectingSuiteScripts,
    ...criticalTransactionCustomFields,
    ...criticalMonthEndSavedSearches,
  ]
    .join(' ')
    .toLowerCase();

  // --- 2.1 & 2.2 Transaction & GL Impact Footprint ---
  const glPostingRows = rowsOf('2.2');
  const postingTxTypes = new Set<string>();
  const glBySub = new Map<
    string,
    { subsidiaryId: string; subsidiaryName: string; glImpactLines: number; postedTxCount: number }
  >();

  for (const row of glPostingRows) {
    const txType = toStr(row.transaction_type);
    const glLines = toNum(row.gl_impact_lines);
    const postedTx = toNum(row.posted_tx_count);
    if (txType && (glLines > 0 || postedTx > 0)) {
      postingTxTypes.add(txType);
    }
    const subId = toStr(row.subsidiary) || 'default';
    const subName = toStr(row.subsidiary_name) || `Subsidiary ${subId}`;
    const existing = glBySub.get(subId) ?? {
      subsidiaryId: subId,
      subsidiaryName: subName,
      glImpactLines: 0,
      postedTxCount: 0,
    };
    existing.glImpactLines += glLines;
    existing.postedTxCount += postedTx;
    glBySub.set(subId, existing);
  }

  const txVolumeRows = rowsOf('2.1');
  const txAgg = new Map<
    string,
    { headers: number; lines: number; months: Set<string> }
  >();
  for (const row of txVolumeRows) {
    const txType = toStr(row.transaction_type);
    if (!txType) continue;
    const entry = txAgg.get(txType) ?? {
      headers: 0,
      lines: 0,
      months: new Set<string>(),
    };
    entry.headers += toNum(row.header_count);
    entry.lines += toNum(row.line_count);
    const month = toStr(row.tx_month);
    if (month) {
      entry.months.add(month);
    }
    txAgg.set(txType, entry);
  }

  const monthlyTransactionFootprint: TransactionFootprintEntry[] = Array.from(
    txAgg.entries(),
  )
    .map(([transactionType, agg]) => {
      const monthDivisor = Math.max(agg.months.size, 1);
      return {
        transactionType,
        monthlyHeadersAvg: Math.round(agg.headers / monthDivisor),
        monthlyLinesAvg: Math.round(agg.lines / monthDivisor),
        postsToGl: postingTxTypes.has(transactionType),
      };
    })
    .sort((a, b) =>
      b.monthlyHeadersAvg !== a.monthlyHeadersAvg
        ? b.monthlyHeadersAvg - a.monthlyHeadersAvg
        : a.transactionType.localeCompare(b.transactionType),
    );

  // --- 2.3 Entity & Item Footprint ---
  const entityCounts: Record<string, number> = {};
  for (const row of rowsOf('2.3.1')) {
    if (toNsBool(row.isinactive)) continue;
    const entityType = toStr(row.entity_type);
    if (entityType) {
      entityCounts[entityType] = (entityCounts[entityType] ?? 0) + toNum(row.total);
    }
  }
  const itemCountsByType: Record<string, number> = {};
  for (const row of rowsOf('2.3.2')) {
    if (toNsBool(row.isinactive)) continue;
    const itemType = toStr(row.itemtype);
    if (itemType) {
      itemCountsByType[itemType] =
        (itemCountsByType[itemType] ?? 0) + toNum(row.item_count);
    }
  }

  // --- Section 4: SaaS / ASC 606 (Carrot Systems) ---
  const revArrRows = rowsOf('4.1');
  const revPlanRows = rowsOf('4.2');
  const billingSchedRows = rowsOf('4.3');
  const deferRevRows = rowsOf('4.4');

  const totalArrangements = revArrRows.reduce(
    (sum, r) => sum + toNum(r.arrangement_count),
    0,
  );
  const totalPlans = revPlanRows.reduce((sum, r) => sum + toNum(r.plan_count), 0);
  const totalBillingSchedules = billingSchedRows.reduce(
    (sum, r) => sum + toNum(r.schedule_count),
    0,
  );
  const totalDeferPostingLines = deferRevRows.reduce(
    (sum, r) => sum + toNum(r.posting_lines),
    0,
  );

  const usesArm = totalArrangements > 0 || totalPlans > 0;
  const usesSuiteBilling = totalBillingSchedules > 0;
  const sspAllocationRules = uniqueStrings(
    revPlanRows.map((r) => toStr(r.rev_rec_rule)).filter(Boolean),
  );
  const contractModificationPatterns = uniqueStrings([
    ...revPlanRows
      .map((r) => toStr(r.revenueplantype))
      .filter(Boolean)
      .map((pt) => `Revenue plan type: ${pt}`),
    ...(revArrRows.some((r) => toNum(r.revenue_element_count) > toNum(r.arrangement_count))
      ? ['Multi-element revenue arrangements']
      : []),
  ]);
  const saasErrorNote = collectSectionErrors(results, 4);
  const saasEnabled = usesArm || usesSuiteBilling || totalDeferPostingLines > 0;

  // --- Section 5: Construction Project Accounting (Noble Construction) ---
  const jobRows = rowsOf('5.1');
  const jobTxRows = rowsOf('5.2');
  const timeBillRows = rowsOf('5.3');

  const totalJobs = jobRows.reduce((sum, r) => sum + toNum(r.job_count), 0);
  const jobTxTypes = new Set(
    jobTxRows
      .filter((r) => toNum(r.tx_count) > 0)
      .map((r) => toStr(r.transaction_type)),
  );
  const totalTimeEntries = timeBillRows.reduce(
    (sum, r) => sum + toNum(r.time_entry_count),
    0,
  );
  const constructionErrorNote = collectSectionErrors(results, 5);
  const constructionEnabled =
    totalJobs > 0 || jobTxTypes.size > 0 || totalTimeEntries > 0;

  const arPayAppsAndRetainage =
    constructionEnabled &&
    (jobTxTypes.has('CustInvc') ||
      /\b(retainage|payapp|pay_app|aia|g702|g703|progress_bill)\b/.test(
        customizationCorpus,
      ));
  const apSubcontractsAndRetainage =
    constructionEnabled &&
    ((jobTxTypes.has('PurchOrd') && jobTxTypes.has('VendBill')) ||
      /\b(subcontract|retainage|commitment)\b/.test(customizationCorpus));
  const complianceHoldsCoiLienWaivers =
    constructionEnabled &&
    /\b(lien|coi|waiver|compliance|procore|insurance)\b/.test(customizationCorpus);
  const wipCieBieMethod = constructionEnabled
    ? jobTxTypes.has('Journal') || /\b(wip|cie|bie|overbilling|underbilling)\b/.test(customizationCorpus)
      ? 'Cost-to-cost / Monthly WIP (CIE/BIE) Journal'
      : 'Job-tracked revenue/cost (verify WIP method in close checklist)'
    : '';

  // --- Section 6: Manufacturing & Intercompany (BeLit Inc.) ---
  const assemblyItemRows = rowsOf('6.1.1');
  const bomRows = rowsOf('6.1.2');
  const workOrderRows = rowsOf('6.2');
  const intercoRows = rowsOf('6.3');

  const totalAssemblyItems = assemblyItemRows.reduce(
    (sum, r) => sum + toNum(r.item_count),
    0,
  );
  const totalBoms = bomRows.reduce((sum, r) => sum + toNum(r.bom_count), 0);
  const totalWorkOrders = workOrderRows.reduce(
    (sum, r) => sum + toNum(r.tx_count),
    0,
  );
  const intercompanyTransactionTypes = uniqueStrings(
    intercoRows
      .filter((r) => toNum(r.tx_count) > 0)
      .map((r) => toStr(r.transaction_type)),
  );
  const eliminationSubsidiaries = subsidiaries.filter((s) => s.isElimination);
  const hasIntercoAdj = intercoRows.some(
    (r) => toNsBool(r.intercoadj) && toNum(r.tx_count) > 0,
  );
  const eliminationRules = uniqueStrings([
    ...(hasIntercoAdj ? ['Intercompany elimination journal (intercoadj=T)'] : []),
    ...eliminationSubsidiaries.map((s) => `Elimination subsidiary: ${s.name}`),
  ]);
  const usesWorkOrdersAndBoms = totalBoms > 0 || totalWorkOrders > 0;
  const mfgErrorNote = collectSectionErrors(results, 6);
  const mfgEnabled =
    usesWorkOrdersAndBoms ||
    totalAssemblyItems > 0 ||
    intercompanyTransactionTypes.length > 0;

  // --- Section 7: Distribution & Supply Chain (Purcell International) ---
  const invItemRows = rowsOf('7.1');
  const lotRows = rowsOf('7.2');
  const supplyChainTxRows = rowsOf('7.3');
  const landedCostRows = rowsOf('7.4').filter((r) => !toNsBool(r.isinactive));
  const fxTxRows = rowsOf('7.5');

  const costingMethods = uniqueStrings(
    invItemRows.map((r) => toStr(r.costingmethod)).filter(Boolean),
  );
  const inventoryCostingMethod = costingMethods.join(', ');
  const totalInventoryNumbers = lotRows.reduce(
    (sum, r) => sum + toNum(r.total_inventory_numbers),
    0,
  );
  const withExpirationDate = lotRows.reduce(
    (sum, r) => sum + toNum(r.with_expiration_date),
    0,
  );
  const lotAndExpirationTracking =
    invItemRows.some((r) => toNsBool(r.islotitem) && toNum(r.item_count) > 0) ||
    totalInventoryNumbers > 0 ||
    withExpirationDate > 0;
  const fefoOrCatchWeight =
    withExpirationDate > 0 ||
    /\b(fefo|catch[\s_-]?weight|catchweight|shelf[\s_-]?life)\b/.test(
      customizationCorpus,
    );
  const hasInboundShipments = supplyChainTxRows.some(
    (r) => toStr(r.transaction_type) === 'InbShip' && toNum(r.tx_count) > 0,
  );
  const inboundShipmentsAndLandedCost =
    hasInboundShipments || landedCostRows.length > 0;

  const ediMatches = customizationCorpus.match(/\b(850|855|856|810|940|945|943|944)\b/g);
  const ediTransactionSets = uniqueStrings(
    ediMatches ? ediMatches.map((code) => `EDI ${code}`) : [],
  );
  const rebatesBillbacksBrokerCommissions =
    /\b(rebate|billback|deduction|trade[\s_-]?spend|broker|commission)\b/.test(
      customizationCorpus,
    );
  const distErrorNote = collectSectionErrors(results, 7);
  const distEnabled =
    invItemRows.length > 0 ||
    lotAndExpirationTracking ||
    supplyChainTxRows.length > 0 ||
    inboundShipmentsAndLandedCost ||
    fxTxRows.length > 0;

  const mfgCostingMethod = usesWorkOrdersAndBoms
    ? inventoryCostingMethod || 'Standard / Average (verify BOM costing method)'
    : '';

  const recommendations = getArchetypeRecommendations(params.archetype);

  const queryResultsList = Array.from(results.values()).map((res) => ({
    queryId: res.queryId,
    sectionNumber: res.sectionNumber,
    title: res.title,
    status: res.status,
    rowCount: res.rows.length,
    pagesFetched: res.pagesFetched,
    ...(res.errorCode ? { errorCode: res.errorCode } : {}),
    ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
  }));

  return {
    $schema: 'https://json-schema.org/draft/2020-01/schema',
    company: params.company,
    displayName: params.displayName,
    netsuiteAccountId: params.netsuiteAccountId,
    archetype: params.archetype,
    capturedAt: params.capturedAt ?? new Date().toISOString().slice(0, 10),
    structure: {
      oneWorldEnabled,
      subsidiaries,
      currencies,
      multiBookEnabled,
      accountingBooks,
      fiscalYearEndMonth,
      activeSegments: {
        departments: segmentActiveCount('Department') > 0,
        classes: segmentActiveCount('Classification') > 0,
        locations: segmentActiveCount('Location') > 0,
        customSegments,
      },
    },
    installedBundlesAndSuiteApps: [],
    externalSystemsAlongsideNetSuite: [],
    monthlyTransactionFootprint,
    customizationsAndCloseDependencies: {
      customRecordTypes,
      criticalTransactionCustomFields,
      glAffectingSuiteScripts,
      criticalMonthEndSavedSearches,
    },
    verticalSpecificCapabilities: {
      saasAsc606: {
        enabled: saasEnabled,
        usesArm,
        usesSuiteBilling,
        contractModificationPatterns,
        sspAllocationRules,
        ...(saasErrorNote ? { errorNote: saasErrorNote } : {}),
      },
      constructionProjectAccounting: {
        enabled: constructionEnabled,
        arPayAppsAndRetainage,
        apSubcontractsAndRetainage,
        complianceHoldsCoiLienWaivers,
        wipCieBieMethod,
        ...(constructionErrorNote ? { errorNote: constructionErrorNote } : {}),
      },
      manufacturingAndIntercompany: {
        enabled: mfgEnabled,
        usesWorkOrdersAndBoms,
        costingMethod: mfgCostingMethod,
        intercompanyTransactionTypes,
        eliminationRules,
        ...(mfgErrorNote ? { errorNote: mfgErrorNote } : {}),
      },
      distributionAndSupplyChain: {
        enabled: distEnabled,
        inventoryCostingMethod,
        lotAndExpirationTracking,
        fefoOrCatchWeight,
        inboundShipmentsAndLandedCost,
        ediTransactionSets,
        rebatesBillbacksBrokerCommissions,
        ...(distErrorNote ? { errorNote: distErrorNote } : {}),
      },
    },
    firstExternalAiAgentUseCases: recommendations.useCases,
    mirrorCutoverOrder: recommendations.cutoverOrder,
    probeDiagnostics: {
      mode: params.mode,
      sectionsExecuted: params.sectionsExecuted,
      queriesExecuted: queryResultsList.filter((q) => q.status !== 'skipped').length,
      queriesSucceeded: queryResultsList.filter((q) => q.status === 'ok').length,
      queriesUnavailable: queryResultsList.filter((q) => q.status === 'unavailable').length,
      coaActiveAccountCount,
      openAccountingPeriods,
      closedAccountingPeriods,
      entityCounts,
      itemCountsByType,
      glImpactLinesBySubsidiary: Array.from(glBySub.values()).sort(
        (a, b) => b.glImpactLines - a.glImpactLines,
      ),
      queryResults: queryResultsList,
    },
  };
}

/**
 * Generates an executive Markdown report (`<company>.fingerprint.md`) summarizing
 * subsidiaries, transaction volumes, customizations, and vertical readiness.
 */
export function formatFingerprintMarkdown(report: FingerprintReport): string {
  const lines: string[] = [];
  const { structure, customizationsAndCloseDependencies: custom, verticalSpecificCapabilities: vert, probeDiagnostics: diag } = report;

  lines.push(`# NetSuite Instance Fingerprint — ${report.displayName}`);
  lines.push('');
  lines.push('| Field | Value |');
  lines.push('| --- | --- |');
  lines.push(`| **Company Slug** | \`${report.company}\` |`);
  lines.push(`| **NetSuite Account ID** | \`${report.netsuiteAccountId}\` |`);
  lines.push(`| **Archetype** | \`${report.archetype}\` |`);
  lines.push(`| **Captured At** | ${report.capturedAt} |`);
  lines.push(`| **Capture Mode** | ${diag.mode} (Sections: ${diag.sectionsExecuted.join(', ')}) |`);
  lines.push(`| **Queries Executed** | ${diag.queriesSucceeded}/${diag.queriesExecuted} succeeded (${diag.queriesUnavailable} unavailable/feature-disabled) |`);
  lines.push('');

  // 1. Structure & Subsidiaries
  lines.push('## 1. Organization & Ledger Structure');
  lines.push('');
  lines.push(`- **OneWorld Enabled**: ${structure.oneWorldEnabled ? 'Yes' : 'No'} (${structure.subsidiaries.length} active subsidiaries)`);
  lines.push(`- **Currencies**: ${structure.currencies.join(', ')}`);
  lines.push(`- **Multi-Book Accounting**: ${structure.multiBookEnabled ? 'Yes' : 'No'} (${structure.accountingBooks.join(', ')})`);
  lines.push(`- **Fiscal Year-End Month**: ${structure.fiscalYearEndMonth}`);
  lines.push(`- **Active GL Accounts**: ${diag.coaActiveAccountCount}`);
  lines.push(`- **Accounting Periods (24m)**: ${diag.openAccountingPeriods} open, ${diag.closedAccountingPeriods} closed`);
  lines.push(
    `- **Active Segments**: Departments=${structure.activeSegments.departments ? 'Yes' : 'No'}, Classes=${structure.activeSegments.classes ? 'Yes' : 'No'}, Locations=${structure.activeSegments.locations ? 'Yes' : 'No'}${structure.activeSegments.customSegments.length > 0 ? `, Custom Segments=[${structure.activeSegments.customSegments.join(', ')}]` : ''}`,
  );
  lines.push('');

  if (structure.subsidiaries.length > 0) {
    lines.push('### Subsidiaries');
    lines.push('');
    lines.push('| NetSuite ID | Name | Base Currency | Elimination | Parent ID |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const sub of structure.subsidiaries) {
      lines.push(
        `| ${sub.netsuiteId} | ${sub.name} | ${sub.baseCurrency} | ${sub.isElimination ? 'Yes' : 'No'} | ${sub.parentId ?? '—'} |`,
      );
    }
    lines.push('');
  }

  // 2. Transaction & GL Impact Volumes
  lines.push('## 2. Transaction & GL Impact Footprint (12-Month Monthly Avg)');
  lines.push('');
  if (report.monthlyTransactionFootprint.length > 0) {
    lines.push('| Transaction Type | Monthly Headers Avg | Monthly Lines Avg | Posts to GL |');
    lines.push('| --- | ---: | ---: | --- |');
    for (const tx of report.monthlyTransactionFootprint) {
      lines.push(
        `| \`${tx.transactionType}\` | ${tx.monthlyHeadersAvg.toLocaleString('en-US')} | ${tx.monthlyLinesAvg.toLocaleString('en-US')} | ${tx.postsToGl ? 'Yes' : 'No'} |`,
      );
    }
    lines.push('');
  } else {
    lines.push('_No transaction volume rows returned._');
    lines.push('');
  }

  if (diag.glImpactLinesBySubsidiary.length > 0) {
    lines.push('### GL Posting Volume by Subsidiary (12 Months)');
    lines.push('');
    lines.push('| Subsidiary | Posted Transactions | GL Impact Lines |');
    lines.push('| --- | ---: | ---: |');
    for (const sub of diag.glImpactLinesBySubsidiary) {
      lines.push(
        `| ${sub.subsidiaryName} (${sub.subsidiaryId}) | ${sub.postedTxCount.toLocaleString('en-US')} | ${sub.glImpactLines.toLocaleString('en-US')} |`,
      );
    }
    lines.push('');
  }

  const entityEntries = Object.entries(diag.entityCounts);
  const itemEntries = Object.entries(diag.itemCountsByType);
  if (entityEntries.length > 0 || itemEntries.length > 0) {
    lines.push('### Master Data Footprint');
    lines.push('');
    if (entityEntries.length > 0) {
      lines.push(
        `- **Active Entities**: ${entityEntries.map(([k, v]) => `${k}: ${v.toLocaleString('en-US')}`).join(', ')}`,
      );
    }
    if (itemEntries.length > 0) {
      lines.push(
        `- **Active Items**: ${itemEntries.map(([k, v]) => `${k}: ${v.toLocaleString('en-US')}`).join(', ')}`,
      );
    }
    lines.push('');
  }

  // 3. Customizations & Close Dependencies
  lines.push('## 3. Customizations & Close Dependencies');
  lines.push('');
  lines.push(`- **Custom Record Types**: ${custom.customRecordTypes.length}`);
  lines.push(`- **Deployed SuiteScripts**: ${custom.glAffectingSuiteScripts.length}`);
  lines.push(`- **Custom Field Groups**: ${custom.criticalTransactionCustomFields.length}`);
  lines.push(`- **Public / Close Saved Searches**: ${custom.criticalMonthEndSavedSearches.length}`);
  lines.push('');

  const renderPreviewList = (heading: string, items: string[], limit = 10): void => {
    if (items.length === 0) return;
    lines.push(`### ${heading}`);
    lines.push('');
    for (const item of items.slice(0, limit)) {
      lines.push(`- ${item}`);
    }
    if (items.length > limit) {
      lines.push(`- _...and ${items.length - limit} more (see JSON fingerprint)_`);
    }
    lines.push('');
  };

  renderPreviewList('Custom Record Types', custom.customRecordTypes);
  renderPreviewList('Deployed SuiteScripts', custom.glAffectingSuiteScripts);
  renderPreviewList('Custom Fields by Record Type', custom.criticalTransactionCustomFields);
  renderPreviewList('Public / Close Saved Searches', custom.criticalMonthEndSavedSearches);

  // 4. Vertical Readiness Assessment
  lines.push('## 4. Vertical Readiness Assessment');
  lines.push('');
  lines.push('| Vertical Domain | Enabled | Key Signals / Notes |');
  lines.push('| --- | --- | --- |');

  const saasSignals = [
    `ARM=${vert.saasAsc606.usesArm}`,
    `SuiteBilling=${vert.saasAsc606.usesSuiteBilling}`,
    ...(vert.saasAsc606.sspAllocationRules.length > 0
      ? [`Rules: ${vert.saasAsc606.sspAllocationRules.join(', ')}`]
      : []),
    ...(vert.saasAsc606.errorNote ? [`Note: ${vert.saasAsc606.errorNote}`] : []),
  ].join('; ');
  lines.push(`| **SaaS & ASC 606** | ${vert.saasAsc606.enabled ? 'Yes' : 'No'} | ${saasSignals} |`);

  const gcSignals = [
    `AR PayApps/Retainage=${vert.constructionProjectAccounting.arPayAppsAndRetainage}`,
    `AP Subcontracts=${vert.constructionProjectAccounting.apSubcontractsAndRetainage}`,
    `Compliance Holds=${vert.constructionProjectAccounting.complianceHoldsCoiLienWaivers}`,
    ...(vert.constructionProjectAccounting.wipCieBieMethod
      ? [`WIP: ${vert.constructionProjectAccounting.wipCieBieMethod}`]
      : []),
    ...(vert.constructionProjectAccounting.errorNote
      ? [`Note: ${vert.constructionProjectAccounting.errorNote}`]
      : []),
  ].join('; ');
  lines.push(
    `| **Construction Project Accounting** | ${vert.constructionProjectAccounting.enabled ? 'Yes' : 'No'} | ${gcSignals} |`,
  );

  const mfgSignals = [
    `WorkOrders/BOMs=${vert.manufacturingAndIntercompany.usesWorkOrdersAndBoms}`,
    ...(vert.manufacturingAndIntercompany.costingMethod
      ? [`Costing: ${vert.manufacturingAndIntercompany.costingMethod}`]
      : []),
    ...(vert.manufacturingAndIntercompany.intercompanyTransactionTypes.length > 0
      ? [`Interco: ${vert.manufacturingAndIntercompany.intercompanyTransactionTypes.join(', ')}`]
      : []),
    ...(vert.manufacturingAndIntercompany.eliminationRules.length > 0
      ? [`Eliminations: ${vert.manufacturingAndIntercompany.eliminationRules.join(', ')}`]
      : []),
    ...(vert.manufacturingAndIntercompany.errorNote
      ? [`Note: ${vert.manufacturingAndIntercompany.errorNote}`]
      : []),
  ].join('; ');
  lines.push(
    `| **Manufacturing & Intercompany** | ${vert.manufacturingAndIntercompany.enabled ? 'Yes' : 'No'} | ${mfgSignals} |`,
  );

  const distSignals = [
    ...(vert.distributionAndSupplyChain.inventoryCostingMethod
      ? [`Costing: ${vert.distributionAndSupplyChain.inventoryCostingMethod}`]
      : []),
    `Lot/Exp=${vert.distributionAndSupplyChain.lotAndExpirationTracking}`,
    `FEFO/CatchWeight=${vert.distributionAndSupplyChain.fefoOrCatchWeight}`,
    `Inbound/LandedCost=${vert.distributionAndSupplyChain.inboundShipmentsAndLandedCost}`,
    `Rebates/Commissions=${vert.distributionAndSupplyChain.rebatesBillbacksBrokerCommissions}`,
    ...(vert.distributionAndSupplyChain.errorNote
      ? [`Note: ${vert.distributionAndSupplyChain.errorNote}`]
      : []),
  ].join('; ');
  lines.push(
    `| **Distribution & Supply Chain** | ${vert.distributionAndSupplyChain.enabled ? 'Yes' : 'No'} | ${distSignals} |`,
  );
  lines.push('');

  // 5. Cutover & AI Use Cases
  lines.push('## 5. Recommended Mirror Cutover & First External AI Workflows');
  lines.push('');
  lines.push('### Mirror Cutover Order');
  lines.push('');
  for (const step of report.mirrorCutoverOrder) {
    lines.push(`- ${step}`);
  }
  lines.push('');
  lines.push('### First External AI Agent Use Cases');
  lines.push('');
  for (const useCase of report.firstExternalAiAgentUseCases) {
    lines.push(`- ${useCase}`);
  }
  lines.push('');
  lines.push('### Manual Step 2 Follow-Up');
  lines.push('');
  lines.push(
    '- Capture `installedBundlesAndSuiteApps` from NetSuite UI (`Customization > SuiteBundler > Search & Install Bundles > List`) and `externalSystemsAlongsideNetSuite` into the companion JSON file.',
  );
  lines.push('');

  // 6. Query Execution Diagnostics
  lines.push('## 6. Probe Execution Summary');
  lines.push('');
  lines.push('| Query ID | Title | Status | Rows | Notes |');
  lines.push('| --- | --- | --- | ---: | --- |');
  for (const q of diag.queryResults) {
    const note = q.errorMessage
      ? `${q.errorCode ? `[${q.errorCode}] ` : ''}${q.errorMessage}`
      : '—';
    lines.push(`| \`${q.queryId}\` | ${q.title} | ${q.status} | ${q.rowCount} | ${note} |`);
  }
  lines.push('');

  return lines.join('\n');
}

function titleCaseSlug(slug: string): string {
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

export function isArchetype(value: string): value is Archetype {
  return (ARCHETYPES as readonly string[]).includes(value);
}

/**
 * Parses CLI flags into a structured options object.
 */
export function parseCliArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    outDir: '.',
    dryRun: false,
    queriesPath: DEFAULT_QUERIES_PATH,
    allProbes: false,
    pageLimit: 1000,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextValue = (): string => {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`Missing value for flag ${arg}`);
      }
      i += 1;
      return value;
    };

    switch (arg) {
      case '--help':
      case '-h':
        options.help = true;
        break;
      case '--company':
        options.company = nextValue();
        break;
      case '--name':
        options.name = nextValue();
        break;
      case '--archetype': {
        const val = nextValue();
        if (!isArchetype(val)) {
          throw new Error(
            `Invalid --archetype "${val}". Must be one of: ${ARCHETYPES.join(', ')}`,
          );
        }
        options.archetype = val;
        break;
      }
      case '--out':
        options.outDir = nextValue();
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--fixture':
        options.fixturePath = nextValue();
        break;
      case '--queries':
        options.queriesPath = nextValue();
        break;
      case '--all-probes':
        options.allProbes = true;
        break;
      case '--limit': {
        const parsed = Number.parseInt(nextValue(), 10);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
          throw new Error('--limit must be an integer between 1 and 1000');
        }
        options.pageLimit = parsed;
        break;
      }
      default:
        throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return options;
}

export function formatUsageHelp(): string {
  return [
    'Read-Only NetSuite Instance Fingerprinter CLI',
    '',
    'Usage:',
    '  node --experimental-strip-types scripts/netsuite-fingerprint.ts [options]',
    '',
    'Options:',
    '  --company <slug>          Company slug used for output filenames (e.g. carrot-systems)',
    '  --name <displayName>      Human-readable company name (defaults to title-cased slug)',
    `  --archetype <type>        Target vertical archetype: ${ARCHETYPES.join(' | ')}`,
    '  --out <dir>               Output directory for <company>.fingerprint.{json,md} (default: .)',
    '  --dry-run                 Print parsed read-only SuiteQL queries without network calls',
    '  --fixture <path>          Run offline against a mocked SuiteQL JSON fixture file',
    '  --all-probes              Execute all vertical probes (Sections 4-7) in addition to Core 1-3',
    '  --queries <path>          Override path to netsuite-fingerprint-queries.sql',
    '  --limit <1..1000>         SuiteQL REST pagination page size (default: 1000)',
    '  -h, --help                Show this help text',
    '',
    'Environment Variables (live mode only):',
    '  NS_ACCOUNT_ID             NetSuite Account ID (e.g. 1234567 or 1234567_SB1)',
    '  NS_ACCESS_TOKEN           OAuth 2.0 Bearer token (preferred when set)',
    '  NS_CONSUMER_KEY           OAuth 1.0 TBA Consumer Key',
    '  NS_CONSUMER_SECRET        OAuth 1.0 TBA Consumer Secret',
    '  NS_TOKEN_ID               OAuth 1.0 TBA Token ID',
    '  NS_TOKEN_SECRET           OAuth 1.0 TBA Token Secret',
  ].join('\n');
}

export function formatDryRunOutput(sections: ParsedSection[]): string {
  const lines: string[] = [];
  const totalQueries = sections.reduce((sum, s) => sum + s.queries.length, 0);
  lines.push(
    `=== NetSuite Fingerprinter Dry Run (${sections.length} sections, ${totalQueries} read-only SuiteQL statements) ===`,
  );
  lines.push('');

  for (const section of sections) {
    lines.push(
      `[Section ${section.sectionNumber} | ${section.kind.toUpperCase()}${section.archetype ? ` | ${section.archetype}` : ''}] ${section.title}`,
    );
    for (const q of section.queries) {
      lines.push(`  -- ${q.id}: ${q.title}${q.optional ? ' (optional)' : ''}`);
      for (const sqlLine of q.sql.split('\n')) {
        lines.push(`     ${sqlLine}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

export interface RunCliResult {
  exitCode: number;
  stdout: string;
  report?: FingerprintReport;
  jsonPath?: string;
  markdownPath?: string;
}

/**
 * Main programmatic entry point for the CLI (used by both bin invocation and unit tests).
 */
export async function runFingerprinterCli(
  argv: string[],
  deps: {
    env?: Record<string, string | undefined>;
    fetchImpl?: FetchLike;
    capturedAt?: string;
  } = {},
): Promise<RunCliResult> {
  const options = parseCliArgs(argv);

  if (options.help) {
    return {
      exitCode: 0,
      stdout: formatUsageHelp(),
    };
  }

  const sqlSource = readFileSync(resolve(options.queriesPath), 'utf8');
  const allSections = parseFingerprintQueries(sqlSource);
  const selectedSections = selectSectionsForRun(
    allSections,
    options.archetype,
    options.allProbes,
  );

  if (options.dryRun) {
    return {
      exitCode: 0,
      stdout: formatDryRunOutput(selectedSections),
    };
  }

  if (!options.company) {
    throw new Error('Missing required flag --company <slug>.');
  }
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(options.company)) {
    throw new Error(
      `Invalid --company slug "${options.company}". Use alphanumeric characters, hyphens, or underscores.`,
    );
  }
  if (!options.archetype) {
    throw new Error(
      `Missing required flag --archetype <${ARCHETYPES.join('|')}>.`,
    );
  }

  const displayName = options.name ?? titleCaseSlug(options.company);
  const mode: 'live' | 'fixture' = options.fixturePath ? 'fixture' : 'live';

  let fixture: FingerprintFixture | undefined;
  let credentials: NetSuiteCredentials | undefined;
  let accountId: string;

  if (mode === 'fixture') {
    const rawFixture = readFileSync(resolve(options.fixturePath!), 'utf8');
    fixture = JSON.parse(rawFixture) as FingerprintFixture;
    accountId = fixture.accountId ?? 'FIXTURE-OFFLINE';
  } else {
    credentials = resolveCredentialsFromEnv(deps.env ?? process.env);
    accountId = credentials.accountId;
  }

  const results = await executeSelectedQueries({
    sections: selectedSections,
    mode,
    credentials,
    fixture,
    fetchImpl: deps.fetchImpl,
    pageLimit: options.pageLimit,
  });

  const report = buildFingerprintReport({
    company: options.company,
    displayName,
    netsuiteAccountId: accountId,
    archetype: options.archetype,
    mode,
    sectionsExecuted: selectedSections.map((s) => s.sectionNumber),
    results,
    capturedAt: deps.capturedAt,
  });

  const markdown = formatFingerprintMarkdown(report);
  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });

  const jsonPath = join(outDir, `${options.company}.fingerprint.json`);
  const markdownPath = join(outDir, `${options.company}.fingerprint.md`);

  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(markdownPath, markdown, 'utf8');

  const stdout = [
    `Fingerprint captured for ${displayName} (${options.company})`,
    `  Mode:      ${mode}`,
    `  Archetype: ${options.archetype}`,
    `  Queries:   ${report.probeDiagnostics.queriesSucceeded}/${report.probeDiagnostics.queriesExecuted} ok (${report.probeDiagnostics.queriesUnavailable} unavailable)`,
    `  JSON:      ${jsonPath}`,
    `  Markdown:  ${markdownPath}`,
  ].join('\n');

  return {
    exitCode: 0,
    stdout,
    report,
    jsonPath,
    markdownPath,
  };
}

const isMainModule =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  runFingerprinterCli(process.argv.slice(2))
    .then((result) => {
      if (result.stdout) {
        console.log(result.stdout);
      }
      process.exit(result.exitCode);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Error: ${message}`);
      process.exit(1);
    });
}
