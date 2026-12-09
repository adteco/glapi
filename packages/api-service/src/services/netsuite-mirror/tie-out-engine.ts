import Decimal from 'decimal.js';
import { z } from 'zod';
import { ServiceError } from '../../types/common.types';
import {
  type AccountingSegments,
  type DeferredRevenueArrangementTieOut,
  type DeferredRevenueSideRollforward,
  type DeferredRevenueTieOutReport,
  type DeferredRevenueTieOutRequest,
  type DeferredRevenueTieOutRequestInput,
  type GlapiDeferredRevScheduleRecord,
  type GlapiDeferredRevScheduleRecordInput,
  type GlapiGlLine,
  type GlapiGlLineInput,
  type NetSuiteArmDeferredRevRecord,
  type NetSuiteArmDeferredRevRecordInput,
  type NetSuiteGlImpactLine,
  type NetSuiteGlImpactLineInput,
  type SegmentDimension,
  type TieOutReport,
  type TieOutVariance,
  type TieOutVarianceClassification,
  type TrialBalanceTieOutReport,
  type TrialBalanceTieOutRequest,
  type TrialBalanceTieOutRequestInput,
  type UnbalancedScope,
  deferredRevenueTieOutRequestSchema,
  formatMoney,
  glapiDeferredRevScheduleRecordSchema,
  glapiGlLineSchema,
  netSuiteArmDeferredRevRecordSchema,
  netSuiteGlImpactLineSchema,
  segmentDimensionSchema,
  trialBalanceTieOutRequestSchema,
} from './types';

// ============================================================================
// Options & Request Parsing
// ============================================================================

export interface TrialBalanceTieOutOptions {
  organizationId?: string;
  /** Maximum permitted absolute variance in integer cents (default: 0 = exact penny tie-out). */
  toleranceCents?: number;
  /** Optional segment dimensions included in aggregation grain. */
  includeSegments?: SegmentDimension[];
  /** Optional deterministic ISO timestamp override for audit reports / tests. */
  generatedAt?: string;
}

export interface DeferredRevenueTieOutOptions {
  organizationId?: string;
  /** Maximum permitted absolute variance in integer cents (default: 0 = exact penny tie-out). */
  toleranceCents?: number;
  /** Optional deterministic ISO timestamp override for audit reports / tests. */
  generatedAt?: string;
}

const toleranceCentsSchema = z.number().int().nonnegative().default(0);

function parseSchema<TOutput>(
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

export function parseTrialBalanceTieOutRequest(
  input: TrialBalanceTieOutRequestInput | unknown,
): TrialBalanceTieOutRequest {
  return parseSchema<TrialBalanceTieOutRequest>(
    trialBalanceTieOutRequestSchema,
    input,
    'Invalid trial balance tie-out request',
  );
}

export function parseDeferredRevenueTieOutRequest(
  input: DeferredRevenueTieOutRequestInput | unknown,
): DeferredRevenueTieOutRequest {
  return parseSchema<DeferredRevenueTieOutRequest>(
    deferredRevenueTieOutRequestSchema,
    input,
    'Invalid deferred revenue tie-out request',
  );
}

// ============================================================================
// Decimal & Classification Helpers (Zero Floating-Point Math)
// ============================================================================

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function centsFromDecimal(diff: Decimal): { signedCents: number; absCents: number } {
  if (diff.isZero()) {
    return { signedCents: 0, absCents: 0 };
  }
  // Ceiling on absolute cents ensures sub-cent drift (e.g. $0.004) never rounds down to 0 cents.
  const absCents = diff.abs().mul(100).ceil().toNumber();
  const signedCents = diff.gt(0) ? absCents : -absCents;
  return { signedCents, absCents };
}

function isOppositeSign(a: Decimal, b: Decimal): boolean {
  return (a.gt(0) && b.lt(0)) || (a.lt(0) && b.gt(0));
}

function uniqueSorted(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort(compareStrings);
}

// ============================================================================
// Trial Balance Reconciliation Engine
// ============================================================================

interface BucketAccumulator {
  key: string;
  subsidiaryId: string;
  periodId: string;
  accountNumber: string;
  accountName?: string;
  segments?: AccountingSegments;
  nsHasLines: boolean;
  glHasLines: boolean;
  nsDebit: Decimal;
  nsCredit: Decimal;
  glDebit: Decimal;
  glCredit: Decimal;
  nsLines: NetSuiteGlImpactLine[];
  glLines: GlapiGlLine[];
}

function buildBucketKey(
  subsidiaryId: string,
  periodId: string,
  accountNumber: string,
  segments: AccountingSegments | undefined,
  includeSegments: SegmentDimension[],
): string {
  const parts = [subsidiaryId, periodId, accountNumber];
  for (const dim of includeSegments) {
    parts.push(`${dim}=${segments?.[dim] ?? ''}`);
  }
  return parts.join('|');
}

function pickSegments(
  line: { department?: string; class?: string; location?: string; project?: string },
  includeSegments: SegmentDimension[],
): AccountingSegments | undefined {
  if (includeSegments.length === 0) return undefined;
  const seg: AccountingSegments = {};
  for (const dim of includeSegments) {
    if (line[dim]) {
      seg[dim] = line[dim];
    }
  }
  return seg;
}

function identifyOffendingTransactions(bucket: BucketAccumulator): {
  netsuiteInternalIds: string[];
  glapiTransactionIds: string[];
} {
  // Check whether GLAPI lines carry NetSuite internalId provenance for surgical drill-down.
  const glHasProvenance = bucket.glLines.some((l) => Boolean(l.netsuiteInternalId));

  if (!glHasProvenance) {
    return {
      netsuiteInternalIds: uniqueSorted(bucket.nsLines.map((l) => l.netsuiteInternalId)),
      glapiTransactionIds: uniqueSorted(bucket.glLines.map((l) => l.transactionId)),
    };
  }

  const nsNetByInternalId = new Map<string, Decimal>();
  for (const line of bucket.nsLines) {
    const net = new Decimal(line.debit).minus(new Decimal(line.credit));
    nsNetByInternalId.set(
      line.netsuiteInternalId,
      (nsNetByInternalId.get(line.netsuiteInternalId) ?? new Decimal(0)).plus(net),
    );
  }

  const glNetByInternalId = new Map<string, { net: Decimal; txnIds: string[] }>();
  const glUnlinkedTxnIds: string[] = [];

  for (const line of bucket.glLines) {
    const net = new Decimal(line.debit).minus(new Decimal(line.credit));
    if (line.netsuiteInternalId) {
      const entry = glNetByInternalId.get(line.netsuiteInternalId);
      if (entry) {
        entry.net = entry.net.plus(net);
        entry.txnIds.push(line.transactionId);
      } else {
        glNetByInternalId.set(line.netsuiteInternalId, {
          net,
          txnIds: [line.transactionId],
        });
      }
    } else {
      glUnlinkedTxnIds.push(line.transactionId);
    }
  }

  const offendingNsIds = new Set<string>();
  const offendingGlIds = new Set<string>(glUnlinkedTxnIds);

  const allInternalIds = new Set<string>([
    ...nsNetByInternalId.keys(),
    ...glNetByInternalId.keys(),
  ]);

  for (const nsId of allInternalIds) {
    const nsNet = nsNetByInternalId.get(nsId);
    const glEntry = glNetByInternalId.get(nsId);

    if (nsNet === undefined && glEntry) {
      offendingNsIds.add(nsId);
      for (const id of glEntry.txnIds) offendingGlIds.add(id);
    } else if (glEntry === undefined && nsNet !== undefined) {
      offendingNsIds.add(nsId);
    } else if (nsNet !== undefined && glEntry && !nsNet.equals(glEntry.net)) {
      offendingNsIds.add(nsId);
      for (const id of glEntry.txnIds) offendingGlIds.add(id);
    }
  }

  return {
    netsuiteInternalIds: uniqueSorted(offendingNsIds),
    glapiTransactionIds: uniqueSorted(offendingGlIds),
  };
}

function checkScopeBalances(
  side: 'NETSUITE' | 'GLAPI',
  lines: Array<{ subsidiaryId: string; periodId: string; debit: string; credit: string }>,
): UnbalancedScope[] {
  const scopes = new Map<
    string,
    { subsidiaryId: string; periodId: string; totalDebit: Decimal; totalCredit: Decimal }
  >();

  for (const line of lines) {
    const key = `${line.subsidiaryId}\u0000${line.periodId}`;
    const existing = scopes.get(key);
    const debit = new Decimal(line.debit);
    const credit = new Decimal(line.credit);
    if (existing) {
      existing.totalDebit = existing.totalDebit.plus(debit);
      existing.totalCredit = existing.totalCredit.plus(credit);
    } else {
      scopes.set(key, {
        subsidiaryId: line.subsidiaryId,
        periodId: line.periodId,
        totalDebit: debit,
        totalCredit: credit,
      });
    }
  }

  const unbalanced: UnbalancedScope[] = [];
  for (const key of Array.from(scopes.keys()).sort(compareStrings)) {
    const scope = scopes.get(key)!;
    const diff = scope.totalDebit.minus(scope.totalCredit);
    if (!diff.isZero()) {
      unbalanced.push({
        side,
        subsidiaryId: scope.subsidiaryId,
        periodId: scope.periodId,
        totalDebit: formatMoney(scope.totalDebit),
        totalCredit: formatMoney(scope.totalCredit),
        outOfBalance: formatMoney(diff),
      });
    }
  }
  return unbalanced;
}

/**
 * Reconciles NetSuite GL impact lines against GLAPI GL lines at exact penny precision.
 * Aggregates by `(subsidiaryId, periodId, accountNumber, ...optionalSegments)`,
 * detects unbalanced sides per `(subsidiaryId, periodId)` scope and overall,
 * classifies variances, and drills down to offending transaction IDs.
 */
export function reconcileTrialBalance(
  netsuiteLinesInput: NetSuiteGlImpactLineInput[],
  glapiLinesInput: GlapiGlLineInput[],
  options: TrialBalanceTieOutOptions = {},
): TrialBalanceTieOutReport {
  const netsuiteLines = parseSchema<NetSuiteGlImpactLine[]>(
    z.array(netSuiteGlImpactLineSchema),
    netsuiteLinesInput,
    'Invalid NetSuite GL impact lines',
  );
  const glapiLines = parseSchema<GlapiGlLine[]>(
    z.array(glapiGlLineSchema),
    glapiLinesInput,
    'Invalid GLAPI GL lines',
  );
  const toleranceCents = parseSchema<number>(
    toleranceCentsSchema,
    options.toleranceCents ?? 0,
    'Invalid toleranceCents option',
  );
  const includeSegments = parseSchema<SegmentDimension[]>(
    z.array(segmentDimensionSchema),
    options.includeSegments ?? [],
    'Invalid includeSegments option',
  );
  const normalizedSegments = Array.from(new Set(includeSegments));
  const toleranceAmount = new Decimal(toleranceCents).div(100);

  // Validate per-(subsidiary, period) double-entry balance on both sides.
  const nsUnbalancedScopes = checkScopeBalances('NETSUITE', netsuiteLines);
  const glUnbalancedScopes = checkScopeBalances('GLAPI', glapiLines);

  let nsTotalDebit = new Decimal(0);
  let nsTotalCredit = new Decimal(0);
  let glTotalDebit = new Decimal(0);
  let glTotalCredit = new Decimal(0);

  const buckets = new Map<string, BucketAccumulator>();

  const getOrCreateBucket = (
    subsidiaryId: string,
    periodId: string,
    accountNumber: string,
    accountName: string | undefined,
    segments: AccountingSegments | undefined,
  ): BucketAccumulator => {
    const key = buildBucketKey(subsidiaryId, periodId, accountNumber, segments, normalizedSegments);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        subsidiaryId,
        periodId,
        accountNumber,
        accountName,
        segments,
        nsHasLines: false,
        glHasLines: false,
        nsDebit: new Decimal(0),
        nsCredit: new Decimal(0),
        glDebit: new Decimal(0),
        glCredit: new Decimal(0),
        nsLines: [],
        glLines: [],
      };
      buckets.set(key, bucket);
    } else if (!bucket.accountName && accountName) {
      bucket.accountName = accountName;
    }
    return bucket;
  };

  for (const line of netsuiteLines) {
    const debit = new Decimal(line.debit);
    const credit = new Decimal(line.credit);
    nsTotalDebit = nsTotalDebit.plus(debit);
    nsTotalCredit = nsTotalCredit.plus(credit);

    const segments = pickSegments(line, normalizedSegments);
    const bucket = getOrCreateBucket(
      line.subsidiaryId,
      line.periodId,
      line.accountNumber,
      line.accountName,
      segments,
    );
    bucket.nsHasLines = true;
    bucket.nsDebit = bucket.nsDebit.plus(debit);
    bucket.nsCredit = bucket.nsCredit.plus(credit);
    bucket.nsLines.push(line);
  }

  for (const line of glapiLines) {
    const debit = new Decimal(line.debit);
    const credit = new Decimal(line.credit);
    glTotalDebit = glTotalDebit.plus(debit);
    glTotalCredit = glTotalCredit.plus(credit);

    const segments = pickSegments(line, normalizedSegments);
    const bucket = getOrCreateBucket(
      line.subsidiaryId,
      line.periodId,
      line.accountNumber,
      line.accountName,
      segments,
    );
    bucket.glHasLines = true;
    bucket.glDebit = bucket.glDebit.plus(debit);
    bucket.glCredit = bucket.glCredit.plus(credit);
    bucket.glLines.push(line);
  }

  const nsOutOfBalance = nsTotalDebit.minus(nsTotalCredit);
  const glOutOfBalance = glTotalDebit.minus(glTotalCredit);
  const netsuiteBalanced = nsOutOfBalance.isZero() && nsUnbalancedScopes.length === 0;
  const glapiBalanced = glOutOfBalance.isZero() && glUnbalancedScopes.length === 0;

  const unbalancedSides: Array<'NETSUITE' | 'GLAPI'> = [];
  if (!netsuiteBalanced) unbalancedSides.push('NETSUITE');
  if (!glapiBalanced) unbalancedSides.push('GLAPI');

  const lines: TieOutVariance[] = [];
  let exactMatchCount = 0;
  let pennyVarianceCount = 0;
  let missingInGlapiCount = 0;
  let missingInNetsuiteCount = 0;
  let signMismatchCount = 0;
  let failingVarianceCount = 0;

  const sortedKeys = Array.from(buckets.keys()).sort(compareStrings);

  for (const key of sortedKeys) {
    const bucket = buckets.get(key)!;
    const nsNet = bucket.nsDebit.minus(bucket.nsCredit);
    const glNet = bucket.glDebit.minus(bucket.glCredit);
    const variance = glNet.minus(nsNet);
    const { signedCents, absCents } = centsFromDecimal(variance);

    let classification: TieOutVarianceClassification;
    let withinTolerance: boolean;
    let notes: string | undefined;

    if (bucket.nsHasLines && !bucket.glHasLines) {
      if (bucket.nsDebit.isZero() && bucket.nsCredit.isZero()) {
        classification = 'EXACT_MATCH';
        withinTolerance = true;
      } else {
        classification = 'MISSING_IN_GLAPI';
        // If NetSuite had offsetting gross activity summing to net 0, check gross magnitude too.
        const effectiveDiff = nsNet.isZero()
          ? Decimal.max(bucket.nsDebit.abs(), bucket.nsCredit.abs())
          : variance.abs();
        withinTolerance = effectiveDiff.lte(toleranceAmount);
        notes = `Account ${bucket.accountNumber} has NetSuite postings missing in GLAPI (NS net ${formatMoney(nsNet)})`;
      }
    } else if (!bucket.nsHasLines && bucket.glHasLines) {
      if (bucket.glDebit.isZero() && bucket.glCredit.isZero()) {
        classification = 'EXACT_MATCH';
        withinTolerance = true;
      } else {
        classification = 'MISSING_IN_NETSUITE';
        const effectiveDiff = glNet.isZero()
          ? Decimal.max(bucket.glDebit.abs(), bucket.glCredit.abs())
          : variance.abs();
        withinTolerance = effectiveDiff.lte(toleranceAmount);
        notes = `Account ${bucket.accountNumber} has GLAPI postings missing in NetSuite (GLAPI net ${formatMoney(glNet)})`;
      }
    } else if (nsNet.equals(glNet)) {
      classification = 'EXACT_MATCH';
      withinTolerance = true;
    } else if (isOppositeSign(nsNet, glNet)) {
      classification = 'SIGN_MISMATCH';
      withinTolerance = variance.abs().lte(toleranceAmount);
      notes = `Opposite net balance sign: NetSuite ${formatMoney(nsNet)} vs GLAPI ${formatMoney(glNet)}`;
    } else {
      classification = 'PENNY_VARIANCE';
      withinTolerance = variance.abs().lte(toleranceAmount);
      notes = `Net balance variance of ${formatMoney(variance)} (${signedCents}c)`;
    }

    switch (classification) {
      case 'EXACT_MATCH':
        exactMatchCount += 1;
        break;
      case 'PENNY_VARIANCE':
        pennyVarianceCount += 1;
        break;
      case 'MISSING_IN_GLAPI':
        missingInGlapiCount += 1;
        break;
      case 'MISSING_IN_NETSUITE':
        missingInNetsuiteCount += 1;
        break;
      case 'SIGN_MISMATCH':
        signMismatchCount += 1;
        break;
    }

    if (!withinTolerance) {
      failingVarianceCount += 1;
    }

    const offendingTransactionIds =
      classification === 'EXACT_MATCH'
        ? { netsuiteInternalIds: [], glapiTransactionIds: [] }
        : identifyOffendingTransactions(bucket);

    lines.push({
      key: bucket.key,
      subsidiaryId: bucket.subsidiaryId,
      periodId: bucket.periodId,
      accountNumber: bucket.accountNumber,
      ...(bucket.accountName ? { accountName: bucket.accountName } : {}),
      ...(bucket.segments ? { segments: bucket.segments } : {}),
      classification,
      netsuiteDebit: formatMoney(bucket.nsDebit),
      netsuiteCredit: formatMoney(bucket.nsCredit),
      netsuiteNet: formatMoney(nsNet),
      glapiDebit: formatMoney(bucket.glDebit),
      glapiCredit: formatMoney(bucket.glCredit),
      glapiNet: formatMoney(glNet),
      varianceAmount: formatMoney(variance),
      varianceCents: signedCents,
      absVarianceCents: absCents,
      withinTolerance,
      offendingTransactionIds,
      ...(notes ? { notes } : {}),
    });
  }

  const variances = lines.filter((line) => line.classification !== 'EXACT_MATCH');
  const totalNetVariance = glTotalDebit
    .minus(glTotalCredit)
    .minus(nsTotalDebit.minus(nsTotalCredit));
  const { absCents: totalAbsVarianceCents } = centsFromDecimal(totalNetVariance);

  const passed = netsuiteBalanced && glapiBalanced && failingVarianceCount === 0;

  return {
    reportType: 'TRIAL_BALANCE',
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    ...(options.organizationId ? { organizationId: options.organizationId } : {}),
    toleranceCents,
    segmentDimensions: normalizedSegments,
    passed,
    netsuiteBalanced,
    glapiBalanced,
    unbalancedSides,
    unbalancedScopes: [...nsUnbalancedScopes, ...glUnbalancedScopes],
    totals: {
      netsuiteTotalDebit: formatMoney(nsTotalDebit),
      netsuiteTotalCredit: formatMoney(nsTotalCredit),
      netsuiteOutOfBalance: formatMoney(nsOutOfBalance),
      glapiTotalDebit: formatMoney(glTotalDebit),
      glapiTotalCredit: formatMoney(glTotalCredit),
      glapiOutOfBalance: formatMoney(glOutOfBalance),
      netVariance: formatMoney(totalNetVariance),
      absVarianceCents: totalAbsVarianceCents,
    },
    summary: {
      totalBuckets: lines.length,
      exactMatchCount,
      pennyVarianceCount,
      missingInGlapiCount,
      missingInNetsuiteCount,
      signMismatchCount,
      failingVarianceCount,
    },
    lines,
    variances,
  };
}

// ============================================================================
// Carrot Systems ASC 606 Deferred Revenue Waterfall Reconciliation Engine
// ============================================================================

interface DeferredRevAccumulator {
  arrangementId: string;
  customerName: string;
  subsidiaryId?: string;
  period: string;
  beginningDeferred: Decimal;
  billed: Decimal;
  recognized: Decimal;
  endingDeferred: Decimal;
}

function aggregateDeferredRevRecords<
  T extends Pick<
    NetSuiteArmDeferredRevRecord | GlapiDeferredRevScheduleRecord,
    'arrangementId' | 'customerName' | 'subsidiaryId' | 'period' | 'beginningDeferred' | 'billed' | 'recognized' | 'endingDeferred'
  >,
>(records: T[]): Map<string, DeferredRevAccumulator> {
  const map = new Map<string, DeferredRevAccumulator>();
  for (const rec of records) {
    const key = [rec.period, rec.subsidiaryId ?? '', rec.arrangementId].join('|');
    const existing = map.get(key);
    const beginning = new Decimal(rec.beginningDeferred);
    const billed = new Decimal(rec.billed);
    const recognized = new Decimal(rec.recognized);
    const ending = new Decimal(rec.endingDeferred);

    if (existing) {
      existing.beginningDeferred = existing.beginningDeferred.plus(beginning);
      existing.billed = existing.billed.plus(billed);
      existing.recognized = existing.recognized.plus(recognized);
      existing.endingDeferred = existing.endingDeferred.plus(ending);
    } else {
      map.set(key, {
        arrangementId: rec.arrangementId,
        customerName: rec.customerName,
        ...(rec.subsidiaryId ? { subsidiaryId: rec.subsidiaryId } : {}),
        period: rec.period,
        beginningDeferred: beginning,
        billed,
        recognized,
        endingDeferred: ending,
      });
    }
  }
  return map;
}

function evaluateRollforwardIdentity(
  acc: DeferredRevAccumulator,
  toleranceAmount: Decimal,
): { rollforward: DeferredRevenueSideRollforward; discrepancy: Decimal } {
  // ASC 606 Deferred Revenue Rollforward Identity: Beginning + Billed - Recognized = Ending
  const expectedEnding = acc.beginningDeferred.plus(acc.billed).minus(acc.recognized);
  const discrepancy = acc.endingDeferred.minus(expectedEnding);
  const identityBalanced = discrepancy.abs().lte(toleranceAmount);

  return {
    discrepancy,
    rollforward: {
      beginningDeferred: formatMoney(acc.beginningDeferred),
      billed: formatMoney(acc.billed),
      recognized: formatMoney(acc.recognized),
      endingDeferred: formatMoney(acc.endingDeferred),
      expectedEndingDeferred: formatMoney(expectedEnding),
      identityBalanced,
      identityDiscrepancy: formatMoney(discrepancy),
    },
  };
}

/**
 * Reconciles NetSuite ARM Deferred Revenue waterfall records against GLAPI ASC 606
 * revenue schedules per arrangement/period, validating the rollforward identity
 * (`Beginning + Billed - Recognized = Ending`) on both sides.
 */
export function reconcileDeferredRevenueWaterfall(
  netsuiteArmInput: NetSuiteArmDeferredRevRecordInput[],
  glapiSchedulesInput: GlapiDeferredRevScheduleRecordInput[],
  options: DeferredRevenueTieOutOptions = {},
): DeferredRevenueTieOutReport {
  const netsuiteArm = parseSchema<NetSuiteArmDeferredRevRecord[]>(
    z.array(netSuiteArmDeferredRevRecordSchema),
    netsuiteArmInput,
    'Invalid NetSuite ARM deferred revenue records',
  );
  const glapiSchedules = parseSchema<GlapiDeferredRevScheduleRecord[]>(
    z.array(glapiDeferredRevScheduleRecordSchema),
    glapiSchedulesInput,
    'Invalid GLAPI deferred revenue schedule records',
  );
  const toleranceCents = parseSchema<number>(
    toleranceCentsSchema,
    options.toleranceCents ?? 0,
    'Invalid toleranceCents option',
  );
  const toleranceAmount = new Decimal(toleranceCents).div(100);

  const nsMap = aggregateDeferredRevRecords(netsuiteArm);
  const glMap = aggregateDeferredRevRecords(glapiSchedules);
  const allKeys = uniqueSorted([...nsMap.keys(), ...glMap.keys()]);

  let nsTotBeg = new Decimal(0);
  let nsTotBilled = new Decimal(0);
  let nsTotRec = new Decimal(0);
  let nsTotEnd = new Decimal(0);

  let glTotBeg = new Decimal(0);
  let glTotBilled = new Decimal(0);
  let glTotRec = new Decimal(0);
  let glTotEnd = new Decimal(0);

  let exactMatchCount = 0;
  let pennyVarianceCount = 0;
  let missingInGlapiCount = 0;
  let missingInNetsuiteCount = 0;
  let signMismatchCount = 0;
  let identityFailureCount = 0;
  let failingCount = 0;

  const arrangements: DeferredRevenueArrangementTieOut[] = [];

  for (const key of allKeys) {
    const ns = nsMap.get(key);
    const gl = glMap.get(key);
    const meta = ns ?? gl!;

    if (ns) {
      nsTotBeg = nsTotBeg.plus(ns.beginningDeferred);
      nsTotBilled = nsTotBilled.plus(ns.billed);
      nsTotRec = nsTotRec.plus(ns.recognized);
      nsTotEnd = nsTotEnd.plus(ns.endingDeferred);
    }
    if (gl) {
      glTotBeg = glTotBeg.plus(gl.beginningDeferred);
      glTotBilled = glTotBilled.plus(gl.billed);
      glTotRec = glTotRec.plus(gl.recognized);
      glTotEnd = glTotEnd.plus(gl.endingDeferred);
    }

    const nsEval = ns ? evaluateRollforwardIdentity(ns, toleranceAmount) : undefined;
    const glEval = gl ? evaluateRollforwardIdentity(gl, toleranceAmount) : undefined;

    const nsIdentityBalanced = nsEval ? nsEval.rollforward.identityBalanced : true;
    const glIdentityBalanced = glEval ? glEval.rollforward.identityBalanced : true;
    const identityValid = nsIdentityBalanced && glIdentityBalanced;

    const zero = new Decimal(0);
    const diffBeg = (gl?.beginningDeferred ?? zero).minus(ns?.beginningDeferred ?? zero);
    const diffBilled = (gl?.billed ?? zero).minus(ns?.billed ?? zero);
    const diffRec = (gl?.recognized ?? zero).minus(ns?.recognized ?? zero);
    const diffEnd = (gl?.endingDeferred ?? zero).minus(ns?.endingDeferred ?? zero);

    const maxDiff = Decimal.max(
      diffBeg.abs(),
      diffBilled.abs(),
      diffRec.abs(),
      diffEnd.abs(),
    );
    const { absCents: maxAbsVarianceCents } = centsFromDecimal(maxDiff);

    const notesParts: string[] = [];
    if (nsEval && !nsIdentityBalanced) {
      notesParts.push(
        `NetSuite ARM rollforward identity broken by ${nsEval.rollforward.identityDiscrepancy} (expected ending ${nsEval.rollforward.expectedEndingDeferred} vs reported ${nsEval.rollforward.endingDeferred})`,
      );
    }
    if (glEval && !glIdentityBalanced) {
      notesParts.push(
        `GLAPI schedule rollforward identity broken by ${glEval.rollforward.identityDiscrepancy} (expected ending ${glEval.rollforward.expectedEndingDeferred} vs reported ${glEval.rollforward.endingDeferred})`,
      );
    }

    let classification: TieOutVarianceClassification;
    if (ns && !gl) {
      classification = 'MISSING_IN_GLAPI';
      notesParts.push(`Arrangement ${meta.arrangementId} exists in NetSuite ARM but is missing in GLAPI`);
    } else if (!ns && gl) {
      classification = 'MISSING_IN_NETSUITE';
      notesParts.push(`Arrangement ${meta.arrangementId} exists in GLAPI but is missing in NetSuite ARM`);
    } else {
      const hasOppositeSign =
        isOppositeSign(ns!.beginningDeferred, gl!.beginningDeferred) ||
        isOppositeSign(ns!.billed, gl!.billed) ||
        isOppositeSign(ns!.recognized, gl!.recognized) ||
        isOppositeSign(ns!.endingDeferred, gl!.endingDeferred);

      const exactNumbers =
        diffBeg.isZero() &&
        diffBilled.isZero() &&
        diffRec.isZero() &&
        diffEnd.isZero() &&
        (nsEval?.discrepancy.isZero() ?? true) &&
        (glEval?.discrepancy.isZero() ?? true);

      if (hasOppositeSign) {
        classification = 'SIGN_MISMATCH';
        notesParts.push('One or more deferred revenue waterfall figures have inverted signs');
      } else if (exactNumbers) {
        classification = 'EXACT_MATCH';
      } else {
        classification = 'PENNY_VARIANCE';
        if (!maxDiff.isZero()) {
          notesParts.push(
            `Waterfall column variance detected (max abs diff ${formatMoney(maxDiff)})`,
          );
        }
      }
    }

    const amountsWithinTolerance = maxDiff.lte(toleranceAmount);
    const withinTolerance = amountsWithinTolerance && identityValid;

    switch (classification) {
      case 'EXACT_MATCH':
        exactMatchCount += 1;
        break;
      case 'PENNY_VARIANCE':
        pennyVarianceCount += 1;
        break;
      case 'MISSING_IN_GLAPI':
        missingInGlapiCount += 1;
        break;
      case 'MISSING_IN_NETSUITE':
        missingInNetsuiteCount += 1;
        break;
      case 'SIGN_MISMATCH':
        signMismatchCount += 1;
        break;
    }

    if (!identityValid) {
      identityFailureCount += 1;
    }
    if (!withinTolerance) {
      failingCount += 1;
    }

    arrangements.push({
      key,
      arrangementId: meta.arrangementId,
      customerName: meta.customerName,
      ...(meta.subsidiaryId ? { subsidiaryId: meta.subsidiaryId } : {}),
      period: meta.period,
      classification,
      ...(nsEval ? { netsuite: nsEval.rollforward } : {}),
      ...(glEval ? { glapi: glEval.rollforward } : {}),
      variances: {
        beginningDeferred: formatMoney(diffBeg),
        billed: formatMoney(diffBilled),
        recognized: formatMoney(diffRec),
        endingDeferred: formatMoney(diffEnd),
        maxAbsVarianceCents,
      },
      identityValid,
      withinTolerance,
      ...(notesParts.length > 0 ? { notes: notesParts.join('; ') } : {}),
    });
  }

  const variances = arrangements.filter(
    (a) => a.classification !== 'EXACT_MATCH' || !a.identityValid,
  );

  return {
    reportType: 'DEFERRED_REVENUE_WATERFALL',
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    ...(options.organizationId ? { organizationId: options.organizationId } : {}),
    toleranceCents,
    passed: failingCount === 0,
    totals: {
      netsuite: {
        beginningDeferred: formatMoney(nsTotBeg),
        billed: formatMoney(nsTotBilled),
        recognized: formatMoney(nsTotRec),
        endingDeferred: formatMoney(nsTotEnd),
      },
      glapi: {
        beginningDeferred: formatMoney(glTotBeg),
        billed: formatMoney(glTotBilled),
        recognized: formatMoney(glTotRec),
        endingDeferred: formatMoney(glTotEnd),
      },
      variance: {
        beginningDeferred: formatMoney(glTotBeg.minus(nsTotBeg)),
        billed: formatMoney(glTotBilled.minus(nsTotBilled)),
        recognized: formatMoney(glTotRec.minus(nsTotRec)),
        endingDeferred: formatMoney(glTotEnd.minus(nsTotEnd)),
      },
    },
    summary: {
      totalArrangements: arrangements.length,
      exactMatchCount,
      pennyVarianceCount,
      missingInGlapiCount,
      missingInNetsuiteCount,
      signMismatchCount,
      identityFailureCount,
      failingCount,
    },
    arrangements,
    variances,
  };
}

// ============================================================================
// Controller-Ready Markdown Audit Report Formatter
// ============================================================================

function formatToleranceLabel(toleranceCents: number): string {
  return `$${formatMoney(new Decimal(toleranceCents).div(100))} (${toleranceCents}c)`;
}

function escapeMd(value: string): string {
  return value.replace(/\|/g, '\\|');
}

function formatTrialBalanceMarkdown(report: TrialBalanceTieOutReport): string {
  const status = report.passed ? 'PASS' : 'FAIL';
  const lines: string[] = [
    `# NetSuite vs. GLAPI Trial Balance Tie-Out Report — ${status}`,
    '',
    `- **Status:** ${status}`,
    `- **Generated At:** ${report.generatedAt}`,
    ...(report.organizationId ? [`- **Organization ID:** ${report.organizationId}`] : []),
    `- **Tolerance:** ${formatToleranceLabel(report.toleranceCents)}`,
    `- **Segment Grain:** ${report.segmentDimensions.length > 0 ? report.segmentDimensions.join(', ') : 'None (Subsidiary / Period / Account)'}`,
    '',
    '## Control Totals & Balance Check',
    '',
    '| Side | Total Debit | Total Credit | Out of Balance | Balanced |',
    '| :--- | ---: | ---: | ---: | :---: |',
    `| NetSuite | ${report.totals.netsuiteTotalDebit} | ${report.totals.netsuiteTotalCredit} | ${report.totals.netsuiteOutOfBalance} | ${report.netsuiteBalanced ? 'YES' : 'NO'} |`,
    `| GLAPI | ${report.totals.glapiTotalDebit} | ${report.totals.glapiTotalCredit} | ${report.totals.glapiOutOfBalance} | ${report.glapiBalanced ? 'YES' : 'NO'} |`,
    '',
    '## Classification Summary',
    '',
    '| Metric | Count |',
    '| :--- | ---: |',
    `| Total Buckets | ${report.summary.totalBuckets} |`,
    `| Exact Matches | ${report.summary.exactMatchCount} |`,
    `| Penny Variances | ${report.summary.pennyVarianceCount} |`,
    `| Missing in GLAPI | ${report.summary.missingInGlapiCount} |`,
    `| Missing in NetSuite | ${report.summary.missingInNetsuiteCount} |`,
    `| Sign Mismatches | ${report.summary.signMismatchCount} |`,
    `| Failing Variances | ${report.summary.failingVarianceCount} |`,
  ];

  if (report.unbalancedScopes.length > 0) {
    lines.push(
      '',
      '## Unbalanced Scopes',
      '',
      '| Side | Subsidiary | Period | Total Debit | Total Credit | Out of Balance |',
      '| :--- | :--- | :--- | ---: | ---: | ---: |',
    );
    for (const scope of report.unbalancedScopes) {
      lines.push(
        `| ${scope.side} | ${escapeMd(scope.subsidiaryId)} | ${escapeMd(scope.periodId)} | ${scope.totalDebit} | ${scope.totalCredit} | ${scope.outOfBalance} |`,
      );
    }
  }

  lines.push('', '## Variance Drill-Down', '');

  if (report.variances.length === 0) {
    lines.push('All trial balance buckets matched to the penny with zero variances.');
  } else {
    lines.push(
      '| Subsidiary | Period | Account | Classification | NetSuite Net | GLAPI Net | Variance | Offending Txns |',
      '| :--- | :--- | :--- | :--- | ---: | ---: | ---: | :--- |',
    );
    for (const v of report.variances) {
      const accountLabel = v.accountName ? `${v.accountNumber} ${v.accountName}` : v.accountNumber;
      const offendingParts: string[] = [];
      if (v.offendingTransactionIds.netsuiteInternalIds.length > 0) {
        offendingParts.push(`NS:${v.offendingTransactionIds.netsuiteInternalIds.join(',')}`);
      }
      if (v.offendingTransactionIds.glapiTransactionIds.length > 0) {
        offendingParts.push(`GL:${v.offendingTransactionIds.glapiTransactionIds.join(',')}`);
      }
      const offending = offendingParts.length > 0 ? offendingParts.join(' ; ') : '—';
      lines.push(
        `| ${escapeMd(v.subsidiaryId)} | ${escapeMd(v.periodId)} | ${escapeMd(accountLabel)} | ${v.classification} | ${v.netsuiteNet} | ${v.glapiNet} | ${v.varianceAmount} | ${escapeMd(offending)} |`,
      );
    }
  }

  return lines.join('\n');
}

function formatDeferredRevenueMarkdown(report: DeferredRevenueTieOutReport): string {
  const status = report.passed ? 'PASS' : 'FAIL';
  const lines: string[] = [
    `# NetSuite ARM vs. GLAPI ASC 606 Deferred Revenue Tie-Out Report — ${status}`,
    '',
    `- **Status:** ${status}`,
    `- **Generated At:** ${report.generatedAt}`,
    ...(report.organizationId ? [`- **Organization ID:** ${report.organizationId}`] : []),
    `- **Tolerance:** ${formatToleranceLabel(report.toleranceCents)}`,
    '- **Rollforward Identity:** `Beginning Deferred + Billed - Recognized = Ending Deferred`',
    '',
    '## Waterfall Control Totals',
    '',
    '| Side | Beginning Deferred | Billed | Recognized | Ending Deferred |',
    '| :--- | ---: | ---: | ---: | ---: |',
    `| NetSuite ARM | ${report.totals.netsuite.beginningDeferred} | ${report.totals.netsuite.billed} | ${report.totals.netsuite.recognized} | ${report.totals.netsuite.endingDeferred} |`,
    `| GLAPI ASC 606 | ${report.totals.glapi.beginningDeferred} | ${report.totals.glapi.billed} | ${report.totals.glapi.recognized} | ${report.totals.glapi.endingDeferred} |`,
    `| Variance (GLAPI - NS) | ${report.totals.variance.beginningDeferred} | ${report.totals.variance.billed} | ${report.totals.variance.recognized} | ${report.totals.variance.endingDeferred} |`,
    '',
    '## Arrangement Summary',
    '',
    '| Metric | Count |',
    '| :--- | ---: |',
    `| Total Arrangements | ${report.summary.totalArrangements} |`,
    `| Exact Matches | ${report.summary.exactMatchCount} |`,
    `| Penny Variances | ${report.summary.pennyVarianceCount} |`,
    `| Missing in GLAPI | ${report.summary.missingInGlapiCount} |`,
    `| Missing in NetSuite | ${report.summary.missingInNetsuiteCount} |`,
    `| Sign Mismatches | ${report.summary.signMismatchCount} |`,
    `| Rollforward Identity Failures | ${report.summary.identityFailureCount} |`,
    `| Failing Arrangements | ${report.summary.failingCount} |`,
    '',
    '## Per-Arrangement Reconciliation',
    '',
  ];

  if (report.arrangements.length === 0) {
    lines.push('No deferred revenue arrangements provided.');
  } else {
    lines.push(
      '| Period | Arrangement | Customer | Classification | Identity OK | NS Ending | GLAPI Ending | Ending Diff | Notes |',
      '| :--- | :--- | :--- | :--- | :---: | ---: | ---: | ---: | :--- |',
    );
    for (const arr of report.arrangements) {
      lines.push(
        `| ${escapeMd(arr.period)} | ${escapeMd(arr.arrangementId)} | ${escapeMd(arr.customerName)} | ${arr.classification} | ${arr.identityValid ? 'YES' : 'NO'} | ${arr.netsuite?.endingDeferred ?? '—'} | ${arr.glapi?.endingDeferred ?? '—'} | ${arr.variances.endingDeferred} | ${escapeMd(arr.notes ?? '—')} |`,
      );
    }
  }

  return lines.join('\n');
}

/**
 * Formats either a Trial Balance or ASC 606 Deferred Revenue Waterfall tie-out
 * report into a crisp, controller-ready Markdown audit document.
 */
export function formatTieOutMarkdown(report: TieOutReport): string {
  if (report.reportType === 'TRIAL_BALANCE') {
    return formatTrialBalanceMarkdown(report);
  }
  return formatDeferredRevenueMarkdown(report);
}
