import Decimal from 'decimal.js';
import { z } from 'zod';
import { ServiceError } from '../../types/common.types';
import {
  type AccountingSegments,
  type FinancialDomain,
  type NetSuiteAccount,
  type NetSuiteAccountInput,
  type NetSuiteGlImpactLine,
  type NetSuiteGlImpactLineInput,
  type NetSuiteMirrorPreviewRequest,
  type NetSuiteMirrorPreviewRequestInput,
  type NetSuitePeriod,
  type NetSuitePeriodInput,
  type NetSuiteSubsidiary,
  type NetSuiteSubsidiaryInput,
  type WriteAuthorityMode,
  type WriteSource,
  financialDomainSchema,
  formatMoney,
  netSuiteAccountSchema,
  netSuiteGlImpactLineSchema,
  netSuiteMirrorPreviewRequestSchema,
  netSuitePeriodSchema,
  netSuiteSubsidiarySchema,
  writeAuthorityModeSchema,
  writeSourceSchema,
} from './types';

// ============================================================================
// Write-Authority Guard
// ============================================================================

export class WriteAuthorityError extends ServiceError {
  constructor(
    message: string,
    details: {
      mode: WriteAuthorityMode;
      domain: FinancialDomain;
      source: WriteSource;
      reason: string;
    },
  ) {
    super(message, 'WRITE_AUTHORITY_VIOLATION', 403, details);
    this.name = 'WriteAuthorityError';
  }
}

export interface WriteAuthorityDecision {
  allowed: boolean;
  mode: WriteAuthorityMode;
  domain: FinancialDomain;
  source: WriteSource;
  reason: string;
}

/**
 * Evaluates whether a write from `source` into `domain` is permitted under the
 * tenant's current NetSuite cutover `mode`.
 */
export function checkWriteAllowed(
  mode: WriteAuthorityMode,
  domain: FinancialDomain,
  source: WriteSource,
): WriteAuthorityDecision {
  const parsedMode = writeAuthorityModeSchema.safeParse(mode);
  const parsedDomain = financialDomainSchema.safeParse(domain);
  const parsedSource = writeSourceSchema.safeParse(source);

  if (!parsedMode.success || !parsedDomain.success || !parsedSource.success) {
    throw new ServiceError(
      'Invalid write-authority guard arguments',
      'VALIDATION_ERROR',
      400,
      {
        modeValid: parsedMode.success,
        domainValid: parsedDomain.success,
        sourceValid: parsedSource.success,
      },
    );
  }

  const validMode = parsedMode.data;
  const validDomain = parsedDomain.data;
  const validSource = parsedSource.data;

  // Architectural Thesis #1: External AI never mutates posted ledger balances directly.
  if (validSource === 'external_ai_proposal') {
    return {
      allowed: false,
      mode: validMode,
      domain: validDomain,
      source: validSource,
      reason:
        'External AI agents operate outside the GL and cannot write directly; submit a dry-run simulation or staged proposal instead.',
    };
  }

  switch (validMode) {
    case 'MIRROR_READ_ONLY': {
      if (validSource === 'netsuite_mirror') {
        return {
          allowed: true,
          mode: validMode,
          domain: validDomain,
          source: validSource,
          reason: `NetSuite mirror ingestion permitted for domain "${validDomain}" in MIRROR_READ_ONLY mode.`,
        };
      }
      return {
        allowed: false,
        mode: validMode,
        domain: validDomain,
        source: validSource,
        reason: `Domain "${validDomain}" is in MIRROR_READ_ONLY mode; only "netsuite_mirror" ingestion is permitted (rejected "${validSource}").`,
      };
    }

    case 'PARALLEL_VERIFY': {
      if (validSource === 'netsuite_mirror' || validSource === 'parallel_recompute') {
        return {
          allowed: true,
          mode: validMode,
          domain: validDomain,
          source: validSource,
          reason: `Source "${validSource}" permitted for domain "${validDomain}" in PARALLEL_VERIFY mode.`,
        };
      }
      return {
        allowed: false,
        mode: validMode,
        domain: validDomain,
        source: validSource,
        reason: `Domain "${validDomain}" is in PARALLEL_VERIFY mode; direct "${validSource}" writes are blocked until cutover to SYSTEM_OF_RECORD.`,
      };
    }

    case 'SYSTEM_OF_RECORD': {
      if (
        validSource === 'glapi_native' ||
        validSource === 'operational_erp' ||
        validSource === 'manual_controller'
      ) {
        return {
          allowed: true,
          mode: validMode,
          domain: validDomain,
          source: validSource,
          reason: `Source "${validSource}" permitted for domain "${validDomain}" in SYSTEM_OF_RECORD mode.`,
        };
      }
      return {
        allowed: false,
        mode: validMode,
        domain: validDomain,
        source: validSource,
        reason: `Domain "${validDomain}" has cut over to SYSTEM_OF_RECORD; "${validSource}" overwrites are blocked to protect GLAPI truth.`,
      };
    }
  }
}

/**
 * Enforces write-authority policy for a tenant domain. Throws `WriteAuthorityError`
 * (HTTP 403) when the write source is not authorized in the given mode.
 */
export function assertWriteAllowed(
  mode: WriteAuthorityMode,
  domain: FinancialDomain,
  source: WriteSource,
): WriteAuthorityDecision {
  const decision = checkWriteAllowed(mode, domain, source);
  if (!decision.allowed) {
    throw new WriteAuthorityError(decision.reason, {
      mode: decision.mode,
      domain: decision.domain,
      source: decision.source,
      reason: decision.reason,
    });
  }
  return decision;
}

// ============================================================================
// Deterministic Idempotency Keys
// ============================================================================

export interface NetSuiteIdempotencyKeyParts {
  accountId: string;
  recordType: string;
  internalId: string;
  version?: string | number;
}

/**
 * Builds a deterministic idempotency key for NetSuite mirrored records:
 * `ns:<accountId>:<recordType>:<internalId>:<version>`
 */
export function buildNetSuiteIdempotencyKey(parts: NetSuiteIdempotencyKeyParts): string {
  const accountId = parts.accountId.trim();
  const recordType = parts.recordType.trim();
  const internalId = parts.internalId.trim();
  const version = String(parts.version ?? '1').trim();

  if (!accountId || !recordType || !internalId || !version) {
    throw new ServiceError(
      'All idempotency key components (accountId, recordType, internalId, version) must be non-empty',
      'INVALID_IDEMPOTENCY_KEY',
      400,
      { accountId, recordType, internalId, version },
    );
  }

  return `ns:${accountId}:${recordType}:${internalId}:${version}`;
}

// ============================================================================
// Master Data Mappers (Subsidiary, Account, Period)
// ============================================================================

export interface CanonicalMirrorMasterRecord<T> {
  externalSource: 'netsuite';
  recordType: 'Subsidiary' | 'Account' | 'AccountingPeriod';
  externalId: string;
  idempotencyKey: string;
  payload: T;
}

export function mapNetSuiteSubsidiary(
  netsuiteAccountId: string,
  input: NetSuiteSubsidiaryInput,
  version: string | number = '1',
): CanonicalMirrorMasterRecord<NetSuiteSubsidiary> {
  const parsed = parseWithServiceError<NetSuiteSubsidiary>(
    netSuiteSubsidiarySchema,
    input,
    'Invalid NetSuite subsidiary',
  );
  return {
    externalSource: 'netsuite',
    recordType: 'Subsidiary',
    externalId: parsed.netsuiteInternalId,
    idempotencyKey: buildNetSuiteIdempotencyKey({
      accountId: netsuiteAccountId,
      recordType: 'Subsidiary',
      internalId: parsed.netsuiteInternalId,
      version,
    }),
    payload: parsed,
  };
}

export function mapNetSuiteAccount(
  netsuiteAccountId: string,
  input: NetSuiteAccountInput,
  version: string | number = '1',
): CanonicalMirrorMasterRecord<NetSuiteAccount> {
  const parsed = parseWithServiceError<NetSuiteAccount>(
    netSuiteAccountSchema,
    input,
    'Invalid NetSuite account',
  );
  return {
    externalSource: 'netsuite',
    recordType: 'Account',
    externalId: parsed.netsuiteInternalId,
    idempotencyKey: buildNetSuiteIdempotencyKey({
      accountId: netsuiteAccountId,
      recordType: 'Account',
      internalId: parsed.netsuiteInternalId,
      version,
    }),
    payload: parsed,
  };
}

export function mapNetSuitePeriod(
  netsuiteAccountId: string,
  input: NetSuitePeriodInput,
  version: string | number = '1',
): CanonicalMirrorMasterRecord<NetSuitePeriod> {
  const parsed = parseWithServiceError<NetSuitePeriod>(
    netSuitePeriodSchema,
    input,
    'Invalid NetSuite period',
  );
  return {
    externalSource: 'netsuite',
    recordType: 'AccountingPeriod',
    externalId: parsed.netsuiteInternalId,
    idempotencyKey: buildNetSuiteIdempotencyKey({
      accountId: netsuiteAccountId,
      recordType: 'AccountingPeriod',
      internalId: parsed.netsuiteInternalId,
      version,
    }),
    payload: parsed,
  };
}

// ============================================================================
// GL Impact Batch Mapper
// ============================================================================

export interface MirrorValidationError {
  code:
    | 'UNBALANCED_TRANSACTION'
    | 'NEGATIVE_AMOUNT'
    | 'CONFLICTING_LINE_VERSIONS'
    | 'DUPLICATE_IDEMPOTENCY_KEY';
  netsuiteInternalId: string;
  idempotencyKey?: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface CanonicalMirrorGlLine {
  lineNumber: number;
  lineId?: string;
  accountNumber: string;
  accountName?: string;
  debit: string;
  credit: string;
  memo?: string;
  segments: AccountingSegments;
}

export interface CanonicalMirrorJournalEntry {
  externalSource: 'netsuite';
  externalId: string;
  idempotencyKey: string;
  transactionType: string;
  transactionNumber?: string;
  tranDate?: string;
  subsidiaryId: string;
  periodId: string;
  currency: string;
  totalDebit: string;
  totalCredit: string;
  outOfBalance: string;
  isBalanced: boolean;
  lines: CanonicalMirrorGlLine[];
}

export interface MappedNetSuiteMirrorBatch {
  dryRun: true;
  organizationId: string;
  netsuiteAccountId: string;
  writeAuthority: WriteAuthorityDecision;
  valid: boolean;
  isBalanced: boolean;
  summary: {
    transactionCount: number;
    lineCount: number;
    balancedTransactionCount: number;
    unbalancedTransactionCount: number;
    totalDebit: string;
    totalCredit: string;
    outOfBalance: string;
  };
  idempotencyKeys: string[];
  unbalancedTransactionIds: string[];
  transactions: CanonicalMirrorJournalEntry[];
  validationErrors: MirrorValidationError[];
}

export interface MapNetSuiteGlImpactBatchInput {
  organizationId: string;
  netsuiteAccountId: string;
  lines: NetSuiteGlImpactLineInput[];
  writeAuthorityMode?: WriteAuthorityMode;
  domain?: FinancialDomain;
  writeSource?: WriteSource;
  batchVersion?: string | number;
  /**
   * When true (default), throws `ServiceError('UNBALANCED_MIRROR_BATCH', 422)` if any
   * transaction or the batch fails double-entry balance validation.
   */
  strictBalance?: boolean;
}

const mapBatchInputSchema = z.object({
  organizationId: z.string().trim().min(1),
  netsuiteAccountId: z.string().trim().min(1),
  lines: z.array(netSuiteGlImpactLineSchema).min(1, 'At least one GL impact line is required'),
  writeAuthorityMode: writeAuthorityModeSchema.default('MIRROR_READ_ONLY'),
  domain: financialDomainSchema.default('general_ledger'),
  writeSource: writeSourceSchema.default('netsuite_mirror'),
  batchVersion: z.union([z.string().trim().min(1), z.number().int().nonnegative()]).default('1'),
  strictBalance: z.boolean().default(true),
});

interface ParsedMapBatchInput {
  organizationId: string;
  netsuiteAccountId: string;
  lines: NetSuiteGlImpactLine[];
  writeAuthorityMode: WriteAuthorityMode;
  domain: FinancialDomain;
  writeSource: WriteSource;
  batchVersion: string | number;
  strictBalance: boolean;
}

function parseWithServiceError<TOutput>(
  schema: z.ZodTypeAny,
  input: unknown,
  message: string,
): TOutput {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ServiceError(message, 'VALIDATION_ERROR', 400, {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
        code: issue.code,
      })),
    });
  }
  return result.data as TOutput;
}

export function parseNetSuiteMirrorPreviewRequest(
  input: NetSuiteMirrorPreviewRequestInput | unknown,
): NetSuiteMirrorPreviewRequest {
  return parseWithServiceError<NetSuiteMirrorPreviewRequest>(
    netSuiteMirrorPreviewRequestSchema,
    input,
    'Invalid NetSuite mirror preview request',
  );
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function extractSegments(line: NetSuiteGlImpactLine): AccountingSegments {
  const segments: AccountingSegments = {};
  if (line.department) segments.department = line.department;
  if (line.class) segments.class = line.class;
  if (line.location) segments.location = line.location;
  if (line.project) segments.project = line.project;
  return segments;
}

/**
 * Deterministically maps NetSuite SuiteQL GL impact rows into canonical GLAPI
 * mirror journal batches with deterministic Idempotency-Keys, exact Decimal
 * double-entry validation, and write-authority guard enforcement.
 */
export function mapNetSuiteGlImpactBatch(
  input: MapNetSuiteGlImpactBatchInput,
): MappedNetSuiteMirrorBatch {
  const parsed = parseWithServiceError<ParsedMapBatchInput>(
    mapBatchInputSchema,
    input,
    'Invalid NetSuite GL impact batch input',
  );

  // Enforce write-authority guard before transforming/mapping records.
  const writeAuthority = assertWriteAllowed(
    parsed.writeAuthorityMode,
    parsed.domain,
    parsed.writeSource,
  );

  // Group lines deterministically by (subsidiaryId, periodId, transactionType, netsuiteInternalId).
  const groups = new Map<string, NetSuiteGlImpactLine[]>();
  for (const line of parsed.lines) {
    const groupKey = [
      line.subsidiaryId,
      line.periodId,
      line.transactionType,
      line.netsuiteInternalId,
    ].join('\u0000');
    const existing = groups.get(groupKey);
    if (existing) {
      existing.push(line);
    } else {
      groups.set(groupKey, [line]);
    }
  }

  const sortedGroupKeys = Array.from(groups.keys()).sort(compareStrings);
  const validationErrors: MirrorValidationError[] = [];
  const transactions: CanonicalMirrorJournalEntry[] = [];
  const seenIdempotencyKeys = new Set<string>();
  const unbalancedTransactionIds: string[] = [];

  let batchTotalDebit = new Decimal(0);
  let batchTotalCredit = new Decimal(0);
  let balancedTransactionCount = 0;
  let unbalancedTransactionCount = 0;

  for (const groupKey of sortedGroupKeys) {
    const rawLines = groups.get(groupKey)!;
    // Sort lines deterministically within each transaction.
    const sortedLines = [...rawLines].sort((a, b) => {
      const lineIdCmp = compareStrings(a.lineId ?? '', b.lineId ?? '');
      if (lineIdCmp !== 0) return lineIdCmp;
      const acctCmp = compareStrings(a.accountNumber, b.accountNumber);
      if (acctCmp !== 0) return acctCmp;
      const debitCmp = new Decimal(a.debit).comparedTo(new Decimal(b.debit));
      if (debitCmp !== 0) return debitCmp;
      return new Decimal(a.credit).comparedTo(new Decimal(b.credit));
    });

    const first = sortedLines[0];
    const explicitVersions = new Set(
      sortedLines
        .map((l) => (l.version !== undefined ? String(l.version) : undefined))
        .filter((v): v is string => v !== undefined),
    );
    const resolvedVersion =
      explicitVersions.size > 0
        ? Array.from(explicitVersions).sort(compareStrings)[0]
        : String(parsed.batchVersion);

    const idempotencyKey = buildNetSuiteIdempotencyKey({
      accountId: parsed.netsuiteAccountId,
      recordType: first.transactionType,
      internalId: first.netsuiteInternalId,
      version: resolvedVersion,
    });

    if (explicitVersions.size > 1) {
      validationErrors.push({
        code: 'CONFLICTING_LINE_VERSIONS',
        netsuiteInternalId: first.netsuiteInternalId,
        idempotencyKey,
        message: `Transaction ${first.netsuiteInternalId} has conflicting line versions: ${Array.from(explicitVersions).sort(compareStrings).join(', ')}`,
        details: { versions: Array.from(explicitVersions).sort(compareStrings) },
      });
    }

    if (seenIdempotencyKeys.has(idempotencyKey)) {
      validationErrors.push({
        code: 'DUPLICATE_IDEMPOTENCY_KEY',
        netsuiteInternalId: first.netsuiteInternalId,
        idempotencyKey,
        message: `Duplicate idempotency key "${idempotencyKey}" across distinct subsidiary/period groups`,
      });
    } else {
      seenIdempotencyKeys.add(idempotencyKey);
    }

    let txnDebit = new Decimal(0);
    let txnCredit = new Decimal(0);
    const canonicalLines: CanonicalMirrorGlLine[] = [];

    sortedLines.forEach((line, index) => {
      const debitDec = new Decimal(line.debit);
      const creditDec = new Decimal(line.credit);

      if (debitDec.lt(0) || creditDec.lt(0)) {
        validationErrors.push({
          code: 'NEGATIVE_AMOUNT',
          netsuiteInternalId: line.netsuiteInternalId,
          idempotencyKey,
          message: `Line ${index + 1} on transaction ${line.netsuiteInternalId} has negative debit (${line.debit}) or credit (${line.credit})`,
          details: { lineNumber: index + 1, accountNumber: line.accountNumber, debit: line.debit, credit: line.credit },
        });
      }

      txnDebit = txnDebit.plus(debitDec);
      txnCredit = txnCredit.plus(creditDec);

      canonicalLines.push({
        lineNumber: index + 1,
        ...(line.lineId ? { lineId: line.lineId } : {}),
        accountNumber: line.accountNumber,
        ...(line.accountName ? { accountName: line.accountName } : {}),
        debit: formatMoney(debitDec),
        credit: formatMoney(creditDec),
        ...(line.memo ? { memo: line.memo } : {}),
        segments: extractSegments(line),
      });
    });

    const outOfBalance = txnDebit.minus(txnCredit);
    const isBalanced = outOfBalance.isZero();

    batchTotalDebit = batchTotalDebit.plus(txnDebit);
    batchTotalCredit = batchTotalCredit.plus(txnCredit);

    if (isBalanced) {
      balancedTransactionCount += 1;
    } else {
      unbalancedTransactionCount += 1;
      unbalancedTransactionIds.push(first.netsuiteInternalId);
      validationErrors.push({
        code: 'UNBALANCED_TRANSACTION',
        netsuiteInternalId: first.netsuiteInternalId,
        idempotencyKey,
        message: `NetSuite transaction ${first.netsuiteInternalId} (${first.transactionType}) is out of balance by ${formatMoney(outOfBalance)} (debits ${formatMoney(txnDebit)} vs credits ${formatMoney(txnCredit)})`,
        details: {
          subsidiaryId: first.subsidiaryId,
          periodId: first.periodId,
          totalDebit: formatMoney(txnDebit),
          totalCredit: formatMoney(txnCredit),
          outOfBalance: formatMoney(outOfBalance),
        },
      });
    }

    transactions.push({
      externalSource: 'netsuite',
      externalId: first.netsuiteInternalId,
      idempotencyKey,
      transactionType: first.transactionType,
      ...(first.transactionNumber ? { transactionNumber: first.transactionNumber } : {}),
      ...(first.tranDate ? { tranDate: first.tranDate } : {}),
      subsidiaryId: first.subsidiaryId,
      periodId: first.periodId,
      currency: first.currency,
      totalDebit: formatMoney(txnDebit),
      totalCredit: formatMoney(txnCredit),
      outOfBalance: formatMoney(outOfBalance),
      isBalanced,
      lines: canonicalLines,
    });
  }

  const batchOutOfBalance = batchTotalDebit.minus(batchTotalCredit);
  const batchBalanced = batchOutOfBalance.isZero() && unbalancedTransactionCount === 0;
  const idempotencyKeys = transactions.map((t) => t.idempotencyKey);

  if (parsed.strictBalance && !batchBalanced) {
    throw new ServiceError(
      `Mirror batch rejected: ${unbalancedTransactionCount} unbalanced transaction(s) (batch out-of-balance: ${formatMoney(batchOutOfBalance)})`,
      'UNBALANCED_MIRROR_BATCH',
      422,
      {
        unbalancedTransactionIds,
        totalDebit: formatMoney(batchTotalDebit),
        totalCredit: formatMoney(batchTotalCredit),
        outOfBalance: formatMoney(batchOutOfBalance),
        validationErrors,
      },
    );
  }

  return {
    dryRun: true,
    organizationId: parsed.organizationId,
    netsuiteAccountId: parsed.netsuiteAccountId,
    writeAuthority,
    valid: batchBalanced && validationErrors.length === 0,
    isBalanced: batchBalanced,
    summary: {
      transactionCount: transactions.length,
      lineCount: parsed.lines.length,
      balancedTransactionCount,
      unbalancedTransactionCount,
      totalDebit: formatMoney(batchTotalDebit),
      totalCredit: formatMoney(batchTotalCredit),
      outOfBalance: formatMoney(batchOutOfBalance),
    },
    idempotencyKeys,
    unbalancedTransactionIds,
    transactions,
    validationErrors,
  };
}
