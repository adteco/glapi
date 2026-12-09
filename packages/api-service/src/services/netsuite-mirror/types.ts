import Decimal from 'decimal.js';
import { z } from 'zod';

// ============================================================================
// Monetary & Decimal Helpers (Exact Decimal Arithmetic Only)
// ============================================================================

const DECIMAL_STRING_REGEX = /^-?\d+(?:\.\d+)?$/;

/**
 * Exact monetary decimal input schema.
 * Accepts decimal strings (preferred) or finite numbers coerced via string
 * representation and normalizes to an exact decimal string without float math.
 */
export const monetaryAmountSchema = z
  .union([z.string(), z.number().finite()])
  .transform((val, ctx): string => {
    const raw = typeof val === 'number' ? String(val) : val.trim();
    if (!DECIMAL_STRING_REGEX.test(raw)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Invalid monetary decimal amount: "${raw}"`,
      });
      return z.NEVER;
    }
    try {
      const dec = new Decimal(raw);
      if (!dec.isFinite()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Monetary amount must be finite: "${raw}"`,
        });
        return z.NEVER;
      }
      return dec.isZero() ? '0.00' : dec.toFixed();
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unable to parse monetary amount: "${raw}"`,
      });
      return z.NEVER;
    }
  });

export const nonNegativeMonetaryAmountSchema = monetaryAmountSchema.refine(
  (val) => new Decimal(val).gte(0),
  { message: 'Monetary amount must be non-negative' },
);

/**
 * Format a Decimal to a canonical 2-decimal string without negative zero ("-0.00").
 */
export function formatDecimal2(value: Decimal.Value): string {
  const dec = new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return dec.isZero() ? '0.00' : dec.toFixed(2);
}

/**
 * Format an exact Decimal (preserving full scale when >2 decimal places, else 2dp)
 * without negative zero.
 */
export function formatMoney(value: Decimal.Value): string {
  const dec = new Decimal(value);
  if (dec.isZero()) return '0.00';
  return dec.decimalPlaces() > 2 ? dec.toFixed() : dec.toFixed(2);
}

export type MonetaryAmountInput = string | number;

// ============================================================================
// Write-Authority Modes & Domains
// ============================================================================

export const writeAuthorityModeSchema = z.enum([
  'MIRROR_READ_ONLY',
  'PARALLEL_VERIFY',
  'SYSTEM_OF_RECORD',
]);
export type WriteAuthorityMode = 'MIRROR_READ_ONLY' | 'PARALLEL_VERIFY' | 'SYSTEM_OF_RECORD';

export const financialDomainSchema = z.enum([
  'general_ledger',
  'accounts_receivable',
  'accounts_payable',
  'revenue_recognition',
  'subscriptions',
  'projects',
  'inventory',
  'manufacturing',
  'consolidation',
  'cash',
  'tax',
]);
export type FinancialDomain =
  | 'general_ledger'
  | 'accounts_receivable'
  | 'accounts_payable'
  | 'revenue_recognition'
  | 'subscriptions'
  | 'projects'
  | 'inventory'
  | 'manufacturing'
  | 'consolidation'
  | 'cash'
  | 'tax';

export const writeSourceSchema = z.enum([
  'netsuite_mirror',
  'parallel_recompute',
  'glapi_native',
  'operational_erp',
  'manual_controller',
  'external_ai_proposal',
]);
export type WriteSource =
  | 'netsuite_mirror'
  | 'parallel_recompute'
  | 'glapi_native'
  | 'operational_erp'
  | 'manual_controller'
  | 'external_ai_proposal';

export const tenantDomainAuthoritySchema = z.object({
  organizationId: z.string().min(1),
  domain: financialDomainSchema,
  mode: writeAuthorityModeSchema,
  approvedBy: z.string().min(1).optional(),
  updatedAt: z.string().datetime().optional(),
});
export interface TenantDomainAuthority {
  organizationId: string;
  domain: FinancialDomain;
  mode: WriteAuthorityMode;
  approvedBy?: string;
  updatedAt?: string;
}

// ============================================================================
// Shared Segment Dimensions
// ============================================================================

export const segmentDimensionSchema = z.enum([
  'department',
  'class',
  'location',
  'project',
]);
export type SegmentDimension = 'department' | 'class' | 'location' | 'project';

export const accountingSegmentsSchema = z.object({
  department: z.string().trim().min(1).optional(),
  class: z.string().trim().min(1).optional(),
  location: z.string().trim().min(1).optional(),
  project: z.string().trim().min(1).optional(),
});
export interface AccountingSegments {
  department?: string;
  class?: string;
  location?: string;
  project?: string;
}

// ============================================================================
// NetSuite Mirrored Inputs
// ============================================================================

export const netSuiteSubsidiarySchema = z.object({
  netsuiteInternalId: z.string().trim().min(1),
  name: z.string().trim().min(1),
  currency: z.string().trim().min(3).max(3).default('USD'),
  parentInternalId: z.string().trim().min(1).nullable().optional(),
  isElimination: z.boolean().default(false),
  isInactive: z.boolean().default(false),
  country: z.string().trim().min(2).max(3).optional(),
  fiscalCalendarId: z.string().trim().min(1).optional(),
});
export interface NetSuiteSubsidiary {
  netsuiteInternalId: string;
  name: string;
  currency: string;
  parentInternalId?: string | null;
  isElimination: boolean;
  isInactive: boolean;
  country?: string;
  fiscalCalendarId?: string;
}
export interface NetSuiteSubsidiaryInput {
  netsuiteInternalId: string;
  name: string;
  currency?: string;
  parentInternalId?: string | null;
  isElimination?: boolean;
  isInactive?: boolean;
  country?: string;
  fiscalCalendarId?: string;
}

export const netSuiteAccountSchema = z.object({
  netsuiteInternalId: z.string().trim().min(1),
  accountNumber: z.string().trim().min(1),
  accountName: z.string().trim().min(1),
  accountType: z.string().trim().min(1),
  normalBalance: z.enum(['DEBIT', 'CREDIT']).optional(),
  subsidiaryIds: z.array(z.string().trim().min(1)).default([]),
  isInactive: z.boolean().default(false),
  isSummary: z.boolean().default(false),
});
export interface NetSuiteAccount {
  netsuiteInternalId: string;
  accountNumber: string;
  accountName: string;
  accountType: string;
  normalBalance?: 'DEBIT' | 'CREDIT';
  subsidiaryIds: string[];
  isInactive: boolean;
  isSummary: boolean;
}
export interface NetSuiteAccountInput {
  netsuiteInternalId: string;
  accountNumber: string;
  accountName: string;
  accountType: string;
  normalBalance?: 'DEBIT' | 'CREDIT';
  subsidiaryIds?: string[];
  isInactive?: boolean;
  isSummary?: boolean;
}

export const netSuitePeriodSchema = z.object({
  netsuiteInternalId: z.string().trim().min(1),
  periodName: z.string().trim().min(1),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO date YYYY-MM-DD'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO date YYYY-MM-DD'),
  isClosed: z.boolean().default(false),
  isQuarter: z.boolean().default(false),
  isYear: z.boolean().default(false),
  isAdjust: z.boolean().default(false),
});
export interface NetSuitePeriod {
  netsuiteInternalId: string;
  periodName: string;
  startDate: string;
  endDate: string;
  isClosed: boolean;
  isQuarter: boolean;
  isYear: boolean;
  isAdjust: boolean;
}
export interface NetSuitePeriodInput {
  netsuiteInternalId: string;
  periodName: string;
  startDate: string;
  endDate: string;
  isClosed?: boolean;
  isQuarter?: boolean;
  isYear?: boolean;
  isAdjust?: boolean;
}

export const netSuiteGlImpactLineSchema = z.object({
  netsuiteInternalId: z.string().trim().min(1),
  lineId: z.string().trim().min(1).optional(),
  transactionNumber: z.string().trim().min(1).optional(),
  transactionType: z.string().trim().min(1),
  tranDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO date YYYY-MM-DD').optional(),
  subsidiaryId: z.string().trim().min(1),
  periodId: z.string().trim().min(1),
  accountNumber: z.string().trim().min(1),
  accountName: z.string().trim().min(1).optional(),
  currency: z.string().trim().min(3).max(3).default('USD'),
  debit: monetaryAmountSchema.default('0.00'),
  credit: monetaryAmountSchema.default('0.00'),
  memo: z.string().optional(),
  version: z.union([z.string().trim().min(1), z.number().int().nonnegative()]).optional(),
  department: z.string().trim().min(1).optional(),
  class: z.string().trim().min(1).optional(),
  location: z.string().trim().min(1).optional(),
  project: z.string().trim().min(1).optional(),
});
export interface NetSuiteGlImpactLine {
  netsuiteInternalId: string;
  lineId?: string;
  transactionNumber?: string;
  transactionType: string;
  tranDate?: string;
  subsidiaryId: string;
  periodId: string;
  accountNumber: string;
  accountName?: string;
  currency: string;
  debit: string;
  credit: string;
  memo?: string;
  version?: string | number;
  department?: string;
  class?: string;
  location?: string;
  project?: string;
}
export interface NetSuiteGlImpactLineInput {
  netsuiteInternalId: string;
  lineId?: string;
  transactionNumber?: string;
  transactionType: string;
  tranDate?: string;
  subsidiaryId: string;
  periodId: string;
  accountNumber: string;
  accountName?: string;
  currency?: string;
  debit?: MonetaryAmountInput;
  credit?: MonetaryAmountInput;
  memo?: string;
  version?: string | number;
  department?: string;
  class?: string;
  location?: string;
  project?: string;
}

export const glapiGlLineSchema = z.object({
  transactionId: z.string().trim().min(1),
  netsuiteInternalId: z.string().trim().min(1).optional(),
  transactionNumber: z.string().trim().min(1).optional(),
  subsidiaryId: z.string().trim().min(1),
  periodId: z.string().trim().min(1),
  accountNumber: z.string().trim().min(1),
  accountName: z.string().trim().min(1).optional(),
  currency: z.string().trim().min(3).max(3).default('USD'),
  debit: monetaryAmountSchema.default('0.00'),
  credit: monetaryAmountSchema.default('0.00'),
  department: z.string().trim().min(1).optional(),
  class: z.string().trim().min(1).optional(),
  location: z.string().trim().min(1).optional(),
  project: z.string().trim().min(1).optional(),
});
export interface GlapiGlLine {
  transactionId: string;
  netsuiteInternalId?: string;
  transactionNumber?: string;
  subsidiaryId: string;
  periodId: string;
  accountNumber: string;
  accountName?: string;
  currency: string;
  debit: string;
  credit: string;
  department?: string;
  class?: string;
  location?: string;
  project?: string;
}
export interface GlapiGlLineInput {
  transactionId: string;
  netsuiteInternalId?: string;
  transactionNumber?: string;
  subsidiaryId: string;
  periodId: string;
  accountNumber: string;
  accountName?: string;
  currency?: string;
  debit?: MonetaryAmountInput;
  credit?: MonetaryAmountInput;
  department?: string;
  class?: string;
  location?: string;
  project?: string;
}

/**
 * NetSuite ARM Deferred Revenue Waterfall record (Carrot Systems ASC 606 parity).
 */
export const netSuiteArmDeferredRevRecordSchema = z.object({
  arrangementId: z.string().trim().min(1),
  customerName: z.string().trim().min(1),
  customerId: z.string().trim().min(1).optional(),
  subsidiaryId: z.string().trim().min(1).optional(),
  period: z.string().trim().min(1),
  currency: z.string().trim().min(3).max(3).default('USD'),
  beginningDeferred: monetaryAmountSchema,
  billed: monetaryAmountSchema,
  recognized: monetaryAmountSchema,
  endingDeferred: monetaryAmountSchema,
  unbilledReceivable: monetaryAmountSchema.optional(),
  netsuiteInternalId: z.string().trim().min(1).optional(),
});
export interface NetSuiteArmDeferredRevRecord {
  arrangementId: string;
  customerName: string;
  customerId?: string;
  subsidiaryId?: string;
  period: string;
  currency: string;
  beginningDeferred: string;
  billed: string;
  recognized: string;
  endingDeferred: string;
  unbilledReceivable?: string;
  netsuiteInternalId?: string;
}
export interface NetSuiteArmDeferredRevRecordInput {
  arrangementId: string;
  customerName: string;
  customerId?: string;
  subsidiaryId?: string;
  period: string;
  currency?: string;
  beginningDeferred: MonetaryAmountInput;
  billed: MonetaryAmountInput;
  recognized: MonetaryAmountInput;
  endingDeferred: MonetaryAmountInput;
  unbilledReceivable?: MonetaryAmountInput;
  netsuiteInternalId?: string;
}

/**
 * GLAPI Deferred Revenue schedule record for ASC 606 parity reconciliation.
 */
export const glapiDeferredRevScheduleRecordSchema = z.object({
  arrangementId: z.string().trim().min(1),
  customerName: z.string().trim().min(1),
  customerId: z.string().trim().min(1).optional(),
  subsidiaryId: z.string().trim().min(1).optional(),
  period: z.string().trim().min(1),
  currency: z.string().trim().min(3).max(3).default('USD'),
  beginningDeferred: monetaryAmountSchema,
  billed: monetaryAmountSchema,
  recognized: monetaryAmountSchema,
  endingDeferred: monetaryAmountSchema,
  unbilledReceivable: monetaryAmountSchema.optional(),
  subscriptionId: z.string().trim().min(1).optional(),
  revenueScheduleId: z.string().trim().min(1).optional(),
});
export interface GlapiDeferredRevScheduleRecord {
  arrangementId: string;
  customerName: string;
  customerId?: string;
  subsidiaryId?: string;
  period: string;
  currency: string;
  beginningDeferred: string;
  billed: string;
  recognized: string;
  endingDeferred: string;
  unbilledReceivable?: string;
  subscriptionId?: string;
  revenueScheduleId?: string;
}
export interface GlapiDeferredRevScheduleRecordInput {
  arrangementId: string;
  customerName: string;
  customerId?: string;
  subsidiaryId?: string;
  period: string;
  currency?: string;
  beginningDeferred: MonetaryAmountInput;
  billed: MonetaryAmountInput;
  recognized: MonetaryAmountInput;
  endingDeferred: MonetaryAmountInput;
  unbilledReceivable?: MonetaryAmountInput;
  subscriptionId?: string;
  revenueScheduleId?: string;
}

// ============================================================================
// Tie-Out Variance & Report Types
// ============================================================================

export const tieOutVarianceClassificationSchema = z.enum([
  'EXACT_MATCH',
  'PENNY_VARIANCE',
  'MISSING_IN_GLAPI',
  'MISSING_IN_NETSUITE',
  'SIGN_MISMATCH',
]);
export type TieOutVarianceClassification =
  | 'EXACT_MATCH'
  | 'PENNY_VARIANCE'
  | 'MISSING_IN_GLAPI'
  | 'MISSING_IN_NETSUITE'
  | 'SIGN_MISMATCH';

export const tieOutVarianceSchema = z.object({
  key: z.string(),
  subsidiaryId: z.string(),
  periodId: z.string(),
  accountNumber: z.string(),
  accountName: z.string().optional(),
  segments: accountingSegmentsSchema.optional(),
  classification: tieOutVarianceClassificationSchema,
  netsuiteDebit: z.string(),
  netsuiteCredit: z.string(),
  netsuiteNet: z.string(),
  glapiDebit: z.string(),
  glapiCredit: z.string(),
  glapiNet: z.string(),
  varianceAmount: z.string(),
  varianceCents: z.number().int(),
  absVarianceCents: z.number().int().nonnegative(),
  withinTolerance: z.boolean(),
  offendingTransactionIds: z.object({
    netsuiteInternalIds: z.array(z.string()),
    glapiTransactionIds: z.array(z.string()),
  }),
  notes: z.string().optional(),
});
export interface TieOutVariance {
  key: string;
  subsidiaryId: string;
  periodId: string;
  accountNumber: string;
  accountName?: string;
  segments?: AccountingSegments;
  classification: TieOutVarianceClassification;
  netsuiteDebit: string;
  netsuiteCredit: string;
  netsuiteNet: string;
  glapiDebit: string;
  glapiCredit: string;
  glapiNet: string;
  varianceAmount: string;
  varianceCents: number;
  absVarianceCents: number;
  withinTolerance: boolean;
  offendingTransactionIds: {
    netsuiteInternalIds: string[];
    glapiTransactionIds: string[];
  };
  notes?: string;
}

export const unbalancedScopeSchema = z.object({
  side: z.enum(['NETSUITE', 'GLAPI']),
  subsidiaryId: z.string(),
  periodId: z.string(),
  totalDebit: z.string(),
  totalCredit: z.string(),
  outOfBalance: z.string(),
});
export interface UnbalancedScope {
  side: 'NETSUITE' | 'GLAPI';
  subsidiaryId: string;
  periodId: string;
  totalDebit: string;
  totalCredit: string;
  outOfBalance: string;
}

export const trialBalanceTieOutReportSchema = z.object({
  reportType: z.literal('TRIAL_BALANCE'),
  generatedAt: z.string(),
  organizationId: z.string().optional(),
  toleranceCents: z.number().int().nonnegative(),
  segmentDimensions: z.array(segmentDimensionSchema),
  passed: z.boolean(),
  netsuiteBalanced: z.boolean(),
  glapiBalanced: z.boolean(),
  unbalancedSides: z.array(z.enum(['NETSUITE', 'GLAPI'])),
  unbalancedScopes: z.array(unbalancedScopeSchema),
  totals: z.object({
    netsuiteTotalDebit: z.string(),
    netsuiteTotalCredit: z.string(),
    netsuiteOutOfBalance: z.string(),
    glapiTotalDebit: z.string(),
    glapiTotalCredit: z.string(),
    glapiOutOfBalance: z.string(),
    netVariance: z.string(),
    absVarianceCents: z.number().int().nonnegative(),
  }),
  summary: z.object({
    totalBuckets: z.number().int().nonnegative(),
    exactMatchCount: z.number().int().nonnegative(),
    pennyVarianceCount: z.number().int().nonnegative(),
    missingInGlapiCount: z.number().int().nonnegative(),
    missingInNetsuiteCount: z.number().int().nonnegative(),
    signMismatchCount: z.number().int().nonnegative(),
    failingVarianceCount: z.number().int().nonnegative(),
  }),
  lines: z.array(tieOutVarianceSchema),
  variances: z.array(tieOutVarianceSchema),
});
export interface TrialBalanceTieOutReport {
  reportType: 'TRIAL_BALANCE';
  generatedAt: string;
  organizationId?: string;
  toleranceCents: number;
  segmentDimensions: SegmentDimension[];
  passed: boolean;
  netsuiteBalanced: boolean;
  glapiBalanced: boolean;
  unbalancedSides: Array<'NETSUITE' | 'GLAPI'>;
  unbalancedScopes: UnbalancedScope[];
  totals: {
    netsuiteTotalDebit: string;
    netsuiteTotalCredit: string;
    netsuiteOutOfBalance: string;
    glapiTotalDebit: string;
    glapiTotalCredit: string;
    glapiOutOfBalance: string;
    netVariance: string;
    absVarianceCents: number;
  };
  summary: {
    totalBuckets: number;
    exactMatchCount: number;
    pennyVarianceCount: number;
    missingInGlapiCount: number;
    missingInNetsuiteCount: number;
    signMismatchCount: number;
    failingVarianceCount: number;
  };
  lines: TieOutVariance[];
  variances: TieOutVariance[];
}

export const deferredRevenueSideRollforwardSchema = z.object({
  beginningDeferred: z.string(),
  billed: z.string(),
  recognized: z.string(),
  endingDeferred: z.string(),
  expectedEndingDeferred: z.string(),
  identityBalanced: z.boolean(),
  identityDiscrepancy: z.string(),
});
export interface DeferredRevenueSideRollforward {
  beginningDeferred: string;
  billed: string;
  recognized: string;
  endingDeferred: string;
  expectedEndingDeferred: string;
  identityBalanced: boolean;
  identityDiscrepancy: string;
}

export const deferredRevenueArrangementTieOutSchema = z.object({
  key: z.string(),
  arrangementId: z.string(),
  customerName: z.string(),
  subsidiaryId: z.string().optional(),
  period: z.string(),
  classification: tieOutVarianceClassificationSchema,
  netsuite: deferredRevenueSideRollforwardSchema.optional(),
  glapi: deferredRevenueSideRollforwardSchema.optional(),
  variances: z.object({
    beginningDeferred: z.string(),
    billed: z.string(),
    recognized: z.string(),
    endingDeferred: z.string(),
    maxAbsVarianceCents: z.number().int().nonnegative(),
  }),
  identityValid: z.boolean(),
  withinTolerance: z.boolean(),
  notes: z.string().optional(),
});
export interface DeferredRevenueArrangementTieOut {
  key: string;
  arrangementId: string;
  customerName: string;
  subsidiaryId?: string;
  period: string;
  classification: TieOutVarianceClassification;
  netsuite?: DeferredRevenueSideRollforward;
  glapi?: DeferredRevenueSideRollforward;
  variances: {
    beginningDeferred: string;
    billed: string;
    recognized: string;
    endingDeferred: string;
    maxAbsVarianceCents: number;
  };
  identityValid: boolean;
  withinTolerance: boolean;
  notes?: string;
}

export const deferredRevenueTieOutReportSchema = z.object({
  reportType: z.literal('DEFERRED_REVENUE_WATERFALL'),
  generatedAt: z.string(),
  organizationId: z.string().optional(),
  toleranceCents: z.number().int().nonnegative(),
  passed: z.boolean(),
  totals: z.object({
    netsuite: z.object({
      beginningDeferred: z.string(),
      billed: z.string(),
      recognized: z.string(),
      endingDeferred: z.string(),
    }),
    glapi: z.object({
      beginningDeferred: z.string(),
      billed: z.string(),
      recognized: z.string(),
      endingDeferred: z.string(),
    }),
    variance: z.object({
      beginningDeferred: z.string(),
      billed: z.string(),
      recognized: z.string(),
      endingDeferred: z.string(),
    }),
  }),
  summary: z.object({
    totalArrangements: z.number().int().nonnegative(),
    exactMatchCount: z.number().int().nonnegative(),
    pennyVarianceCount: z.number().int().nonnegative(),
    missingInGlapiCount: z.number().int().nonnegative(),
    missingInNetsuiteCount: z.number().int().nonnegative(),
    signMismatchCount: z.number().int().nonnegative(),
    identityFailureCount: z.number().int().nonnegative(),
    failingCount: z.number().int().nonnegative(),
  }),
  arrangements: z.array(deferredRevenueArrangementTieOutSchema),
  variances: z.array(deferredRevenueArrangementTieOutSchema),
});
export interface DeferredRevenueTieOutReport {
  reportType: 'DEFERRED_REVENUE_WATERFALL';
  generatedAt: string;
  organizationId?: string;
  toleranceCents: number;
  passed: boolean;
  totals: {
    netsuite: {
      beginningDeferred: string;
      billed: string;
      recognized: string;
      endingDeferred: string;
    };
    glapi: {
      beginningDeferred: string;
      billed: string;
      recognized: string;
      endingDeferred: string;
    };
    variance: {
      beginningDeferred: string;
      billed: string;
      recognized: string;
      endingDeferred: string;
    };
  };
  summary: {
    totalArrangements: number;
    exactMatchCount: number;
    pennyVarianceCount: number;
    missingInGlapiCount: number;
    missingInNetsuiteCount: number;
    signMismatchCount: number;
    identityFailureCount: number;
    failingCount: number;
  };
  arrangements: DeferredRevenueArrangementTieOut[];
  variances: DeferredRevenueArrangementTieOut[];
}

export type TieOutReport = TrialBalanceTieOutReport | DeferredRevenueTieOutReport;

// ============================================================================
// API Request Schemas (Shared by Service & Fastify Routes)
// ============================================================================

export const netSuiteMirrorPreviewRequestSchema = z.object({
  organizationId: z.string().trim().min(1).optional(),
  netsuiteAccountId: z.string().trim().min(1),
  writeAuthorityMode: writeAuthorityModeSchema.default('MIRROR_READ_ONLY'),
  domain: financialDomainSchema.default('general_ledger'),
  writeSource: writeSourceSchema.default('netsuite_mirror'),
  batchVersion: z.union([z.string().trim().min(1), z.number().int().nonnegative()]).default('1'),
  strictBalance: z.boolean().default(false),
  lines: z.array(netSuiteGlImpactLineSchema).min(1, 'At least one GL impact line is required'),
});
export interface NetSuiteMirrorPreviewRequest {
  organizationId?: string;
  netsuiteAccountId: string;
  writeAuthorityMode: WriteAuthorityMode;
  domain: FinancialDomain;
  writeSource: WriteSource;
  batchVersion: string | number;
  strictBalance: boolean;
  lines: NetSuiteGlImpactLine[];
}
export interface NetSuiteMirrorPreviewRequestInput {
  organizationId?: string;
  netsuiteAccountId: string;
  writeAuthorityMode?: WriteAuthorityMode;
  domain?: FinancialDomain;
  writeSource?: WriteSource;
  batchVersion?: string | number;
  strictBalance?: boolean;
  lines: NetSuiteGlImpactLineInput[];
}

export const trialBalanceTieOutRequestSchema = z.object({
  organizationId: z.string().trim().min(1).optional(),
  toleranceCents: z.number().int().nonnegative().default(0),
  includeSegments: z.array(segmentDimensionSchema).default([]),
  includeMarkdown: z.boolean().default(false),
  netsuiteLines: z.array(netSuiteGlImpactLineSchema),
  glapiLines: z.array(glapiGlLineSchema),
});
export interface TrialBalanceTieOutRequest {
  organizationId?: string;
  toleranceCents: number;
  includeSegments: SegmentDimension[];
  includeMarkdown: boolean;
  netsuiteLines: NetSuiteGlImpactLine[];
  glapiLines: GlapiGlLine[];
}
export interface TrialBalanceTieOutRequestInput {
  organizationId?: string;
  toleranceCents?: number;
  includeSegments?: SegmentDimension[];
  includeMarkdown?: boolean;
  netsuiteLines: NetSuiteGlImpactLineInput[];
  glapiLines: GlapiGlLineInput[];
}

export const deferredRevenueTieOutRequestSchema = z.object({
  organizationId: z.string().trim().min(1).optional(),
  toleranceCents: z.number().int().nonnegative().default(0),
  includeMarkdown: z.boolean().default(false),
  netsuiteArm: z.array(netSuiteArmDeferredRevRecordSchema),
  glapiSchedules: z.array(glapiDeferredRevScheduleRecordSchema),
});
export interface DeferredRevenueTieOutRequest {
  organizationId?: string;
  toleranceCents: number;
  includeMarkdown: boolean;
  netsuiteArm: NetSuiteArmDeferredRevRecord[];
  glapiSchedules: GlapiDeferredRevScheduleRecord[];
}
export interface DeferredRevenueTieOutRequestInput {
  organizationId?: string;
  toleranceCents?: number;
  includeMarkdown?: boolean;
  netsuiteArm: NetSuiteArmDeferredRevRecordInput[];
  glapiSchedules: GlapiDeferredRevScheduleRecordInput[];
}
