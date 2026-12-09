import { describe, expect, it } from 'vitest';
import { ServiceError } from '../../../types/common.types';
import {
  WriteAuthorityError,
  assertWriteAllowed,
  buildNetSuiteIdempotencyKey,
  checkWriteAllowed,
  formatTieOutMarkdown,
  mapNetSuiteAccount,
  mapNetSuiteGlImpactBatch,
  mapNetSuitePeriod,
  mapNetSuiteSubsidiary,
  reconcileDeferredRevenueWaterfall,
  reconcileTrialBalance,
  type GlapiDeferredRevScheduleRecordInput,
  type GlapiGlLineInput,
  type NetSuiteArmDeferredRevRecordInput,
  type NetSuiteGlImpactLineInput,
} from '../index';

// ============================================================================
// Realistic Carrot Systems Multi-Subsidiary Golden Dataset (2026-01)
// ============================================================================

const CARROT_ORG_ID = 'org-carrot-systems';
const CARROT_NS_ACCOUNT_ID = 'NS_CARROT_847291';

function carrotMultiSubsidiaryNetSuiteLines(): NetSuiteGlImpactLineInput[] {
  return [
    // Carrot US — Annual Enterprise SaaS Invoice #INV-2026-001 ($120,000.00 -> AR / Deferred Rev)
    // Includes 33333.33 + 33333.33 + 33333.34 + 20000.00 = 120000.00 exact decimal stress test
    {
      netsuiteInternalId: '100401',
      lineId: '1',
      transactionNumber: 'INV-2026-001',
      transactionType: 'CustInvc',
      tranDate: '2026-01-01',
      subsidiaryId: 'SUB-CARROT-US',
      periodId: '2026-01',
      accountNumber: '1200',
      accountName: 'Accounts Receivable',
      debit: '120000.00',
      credit: '0.00',
      department: 'Enterprise-Sales',
      class: 'SaaS-Core',
      location: 'SF-HQ',
      version: 3,
    },
    {
      netsuiteInternalId: '100401',
      lineId: '2',
      transactionNumber: 'INV-2026-001',
      transactionType: 'CustInvc',
      tranDate: '2026-01-01',
      subsidiaryId: 'SUB-CARROT-US',
      periodId: '2026-01',
      accountNumber: '2400',
      accountName: 'Deferred Revenue - Current',
      debit: '0.00',
      credit: '33333.33',
      department: 'Enterprise-Sales',
      class: 'SaaS-Core',
      location: 'SF-HQ',
      version: 3,
    },
    {
      netsuiteInternalId: '100401',
      lineId: '3',
      transactionNumber: 'INV-2026-001',
      transactionType: 'CustInvc',
      tranDate: '2026-01-01',
      subsidiaryId: 'SUB-CARROT-US',
      periodId: '2026-01',
      accountNumber: '2400',
      accountName: 'Deferred Revenue - Current',
      debit: '0.00',
      credit: '33333.33',
      department: 'Enterprise-Sales',
      class: 'SaaS-Core',
      location: 'SF-HQ',
      version: 3,
    },
    {
      netsuiteInternalId: '100401',
      lineId: '4',
      transactionNumber: 'INV-2026-001',
      transactionType: 'CustInvc',
      tranDate: '2026-01-01',
      subsidiaryId: 'SUB-CARROT-US',
      periodId: '2026-01',
      accountNumber: '2400',
      accountName: 'Deferred Revenue - Current',
      debit: '0.00',
      credit: '53333.34',
      department: 'Enterprise-Sales',
      class: 'SaaS-Core',
      location: 'SF-HQ',
      version: 3,
    },
    // Carrot US — Monthly ASC 606 Revenue Recognition JE #REV-2026-01 ($10,000.00)
    {
      netsuiteInternalId: '100402',
      lineId: '1',
      transactionNumber: 'REV-2026-01',
      transactionType: 'Journal',
      tranDate: '2026-01-31',
      subsidiaryId: 'SUB-CARROT-US',
      periodId: '2026-01',
      accountNumber: '2400',
      accountName: 'Deferred Revenue - Current',
      debit: '10000.00',
      credit: '0.00',
      department: 'Enterprise-Sales',
      class: 'SaaS-Core',
      location: 'SF-HQ',
      version: 1,
    },
    {
      netsuiteInternalId: '100402',
      lineId: '2',
      transactionNumber: 'REV-2026-01',
      transactionType: 'Journal',
      tranDate: '2026-01-31',
      subsidiaryId: 'SUB-CARROT-US',
      periodId: '2026-01',
      accountNumber: '4000',
      accountName: 'Subscription SaaS Revenue',
      debit: '0.00',
      credit: '10000.00',
      department: 'Enterprise-Sales',
      class: 'SaaS-Core',
      location: 'SF-HQ',
      version: 1,
    },
    // Carrot UK — Annual Mid-Market Invoice #UK-INV-881 ($48,000.30 using 0.10 + 0.20 precision check)
    {
      netsuiteInternalId: '200901',
      lineId: '1',
      transactionNumber: 'UK-INV-881',
      transactionType: 'CustInvc',
      tranDate: '2026-01-05',
      subsidiaryId: 'SUB-CARROT-UK',
      periodId: '2026-01',
      accountNumber: '1200',
      accountName: 'Accounts Receivable',
      debit: '48000.30',
      credit: '0.00',
      department: 'EMEA-Sales',
      class: 'SaaS-Core',
      location: 'London',
      version: 2,
    },
    {
      netsuiteInternalId: '200901',
      lineId: '2',
      transactionNumber: 'UK-INV-881',
      transactionType: 'CustInvc',
      tranDate: '2026-01-05',
      subsidiaryId: 'SUB-CARROT-UK',
      periodId: '2026-01',
      accountNumber: '2400',
      accountName: 'Deferred Revenue - Current',
      debit: '0.00',
      credit: '24000.10',
      department: 'EMEA-Sales',
      class: 'SaaS-Core',
      location: 'London',
      version: 2,
    },
    {
      netsuiteInternalId: '200901',
      lineId: '3',
      transactionNumber: 'UK-INV-881',
      transactionType: 'CustInvc',
      tranDate: '2026-01-05',
      subsidiaryId: 'SUB-CARROT-UK',
      periodId: '2026-01',
      accountNumber: '2400',
      accountName: 'Deferred Revenue - Current',
      debit: '0.00',
      credit: '24000.20',
      department: 'EMEA-Sales',
      class: 'SaaS-Core',
      location: 'London',
      version: 2,
    },
    // Carrot UK — Monthly ASC 606 Revenue Recognition JE #UK-REV-2026-01 ($4,000.03)
    {
      netsuiteInternalId: '200902',
      lineId: '1',
      transactionNumber: 'UK-REV-2026-01',
      transactionType: 'Journal',
      tranDate: '2026-01-31',
      subsidiaryId: 'SUB-CARROT-UK',
      periodId: '2026-01',
      accountNumber: '2400',
      accountName: 'Deferred Revenue - Current',
      debit: '4000.03',
      credit: '0.00',
      department: 'EMEA-Sales',
      class: 'SaaS-Core',
      location: 'London',
      version: 1,
    },
    {
      netsuiteInternalId: '200902',
      lineId: '2',
      transactionNumber: 'UK-REV-2026-01',
      transactionType: 'Journal',
      tranDate: '2026-01-31',
      subsidiaryId: 'SUB-CARROT-UK',
      periodId: '2026-01',
      accountNumber: '4000',
      accountName: 'Subscription SaaS Revenue',
      debit: '0.00',
      credit: '4000.03',
      department: 'EMEA-Sales',
      class: 'SaaS-Core',
      location: 'London',
      version: 1,
    },
  ];
}

function mirrorToGlapiLines(nsLines: NetSuiteGlImpactLineInput[]): GlapiGlLineInput[] {
  return nsLines.map((line, index) => ({
    transactionId: `gl-txn-${line.netsuiteInternalId}-${index + 1}`,
    netsuiteInternalId: line.netsuiteInternalId,
    transactionNumber: line.transactionNumber,
    subsidiaryId: line.subsidiaryId,
    periodId: line.periodId,
    accountNumber: line.accountNumber,
    accountName: line.accountName,
    currency: line.currency ?? 'USD',
    debit: line.debit ?? '0.00',
    credit: line.credit ?? '0.00',
    department: line.department,
    class: line.class,
    location: line.location,
    project: line.project,
  }));
}

function carrotArmWaterfallRecords(): NetSuiteArmDeferredRevRecordInput[] {
  return [
    {
      arrangementId: 'ARR-CARROT-001',
      customerName: 'Acme Biotech Inc.',
      subsidiaryId: 'SUB-CARROT-US',
      period: '2026-01',
      beginningDeferred: '60000.00',
      billed: '120000.00',
      recognized: '15000.00',
      endingDeferred: '165000.00',
    },
    {
      arrangementId: 'ARR-CARROT-002',
      customerName: 'Northstar Logistics Ltd.',
      subsidiaryId: 'SUB-CARROT-UK',
      period: '2026-01',
      beginningDeferred: '12000.10',
      billed: '48000.20',
      recognized: '5000.03',
      endingDeferred: '55000.27',
    },
    {
      arrangementId: 'ARR-CARROT-003',
      customerName: 'Helios Cloud Corp.',
      subsidiaryId: 'SUB-CARROT-US',
      period: '2026-01',
      beginningDeferred: '0.00',
      billed: '36000.00',
      recognized: '3000.00',
      endingDeferred: '33000.00',
    },
  ];
}

// ============================================================================
// 1. Deterministic Idempotency Keys, Master Data Mappers & Write-Authority Guard
// ============================================================================

describe('NetSuite Mirror Mapper & Write-Authority Guard', () => {
  it('builds deterministic Idempotency-Keys in ns:<accountId>:<recordType>:<internalId>:<version> format', () => {
    expect(
      buildNetSuiteIdempotencyKey({
        accountId: CARROT_NS_ACCOUNT_ID,
        recordType: 'CustInvc',
        internalId: '100401',
        version: 3,
      }),
    ).toBe('ns:NS_CARROT_847291:CustInvc:100401:3');

    const sub = mapNetSuiteSubsidiary(CARROT_NS_ACCOUNT_ID, {
      netsuiteInternalId: '1',
      name: 'Carrot Systems US Inc.',
      currency: 'USD',
      country: 'US',
    });
    expect(sub.idempotencyKey).toBe('ns:NS_CARROT_847291:Subsidiary:1:1');

    const acct = mapNetSuiteAccount(CARROT_NS_ACCOUNT_ID, {
      netsuiteInternalId: '240',
      accountNumber: '2400',
      accountName: 'Deferred Revenue - Current',
      accountType: 'DeferRevenue',
      normalBalance: 'CREDIT',
      subsidiaryIds: ['1', '2'],
    }, 4);
    expect(acct.idempotencyKey).toBe('ns:NS_CARROT_847291:Account:240:4');

    const period = mapNetSuitePeriod(CARROT_NS_ACCOUNT_ID, {
      netsuiteInternalId: '101',
      periodName: 'Jan 2026',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
      isClosed: true,
    }, '20260201');
    expect(period.idempotencyKey).toBe('ns:NS_CARROT_847291:AccountingPeriod:101:20260201');
  });

  it('maps multi-subsidiary SuiteQL rows deterministically regardless of input order', () => {
    const orderedLines = carrotMultiSubsidiaryNetSuiteLines();
    const reversedLines = [...orderedLines].reverse();

    const batchA = mapNetSuiteGlImpactBatch({
      organizationId: CARROT_ORG_ID,
      netsuiteAccountId: CARROT_NS_ACCOUNT_ID,
      writeAuthorityMode: 'MIRROR_READ_ONLY',
      domain: 'general_ledger',
      writeSource: 'netsuite_mirror',
      lines: orderedLines,
    });

    const batchB = mapNetSuiteGlImpactBatch({
      organizationId: CARROT_ORG_ID,
      netsuiteAccountId: CARROT_NS_ACCOUNT_ID,
      writeAuthorityMode: 'MIRROR_READ_ONLY',
      domain: 'general_ledger',
      writeSource: 'netsuite_mirror',
      lines: reversedLines,
    });

    expect(batchA).toEqual(batchB);
    expect(batchA.valid).toBe(true);
    expect(batchA.isBalanced).toBe(true);
    expect(batchA.summary).toEqual({
      transactionCount: 4,
      lineCount: 11,
      balancedTransactionCount: 4,
      unbalancedTransactionCount: 0,
      totalDebit: '182000.33',
      totalCredit: '182000.33',
      outOfBalance: '0.00',
    });
    expect(batchA.idempotencyKeys).toEqual([
      'ns:NS_CARROT_847291:CustInvc:200901:2',
      'ns:NS_CARROT_847291:Journal:200902:1',
      'ns:NS_CARROT_847291:CustInvc:100401:3',
      'ns:NS_CARROT_847291:Journal:100402:1',
    ]);
  });

  it('rejects unbalanced mirror batches in strict mode and surfaces exact penny imbalance in non-strict preview mode', () => {
    const unbalancedLines: NetSuiteGlImpactLineInput[] = [
      {
        netsuiteInternalId: '999001',
        transactionType: 'Journal',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '1200',
        debit: '1000.00',
        credit: '0.00',
      },
      {
        netsuiteInternalId: '999001',
        transactionType: 'Journal',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '2400',
        debit: '0.00',
        credit: '999.99',
      },
    ];

    expect(() =>
      mapNetSuiteGlImpactBatch({
        organizationId: CARROT_ORG_ID,
        netsuiteAccountId: CARROT_NS_ACCOUNT_ID,
        lines: unbalancedLines,
        strictBalance: true,
      }),
    ).toThrowError(ServiceError);

    try {
      mapNetSuiteGlImpactBatch({
        organizationId: CARROT_ORG_ID,
        netsuiteAccountId: CARROT_NS_ACCOUNT_ID,
        lines: unbalancedLines,
        strictBalance: true,
      });
    } catch (err) {
      expect(err).toBeInstanceOf(ServiceError);
      const serviceErr = err as ServiceError;
      expect(serviceErr.code).toBe('UNBALANCED_MIRROR_BATCH');
      expect(serviceErr.statusCode).toBe(422);
      expect(serviceErr.details?.outOfBalance).toBe('0.01');
      expect(serviceErr.details?.unbalancedTransactionIds).toEqual(['999001']);
    }

    const preview = mapNetSuiteGlImpactBatch({
      organizationId: CARROT_ORG_ID,
      netsuiteAccountId: CARROT_NS_ACCOUNT_ID,
      lines: unbalancedLines,
      strictBalance: false,
    });
    expect(preview.valid).toBe(false);
    expect(preview.isBalanced).toBe(false);
    expect(preview.summary.outOfBalance).toBe('0.01');
    expect(preview.unbalancedTransactionIds).toEqual(['999001']);
    expect(preview.validationErrors[0].code).toBe('UNBALANCED_TRANSACTION');
  });

  it('enforces write-authority guard across MIRROR_READ_ONLY, PARALLEL_VERIFY, and SYSTEM_OF_RECORD', () => {
    // MIRROR_READ_ONLY: allows netsuite_mirror, blocks glapi_native / operational_erp / external_ai_proposal
    expect(assertWriteAllowed('MIRROR_READ_ONLY', 'general_ledger', 'netsuite_mirror').allowed).toBe(true);
    expect(() =>
      assertWriteAllowed('MIRROR_READ_ONLY', 'general_ledger', 'glapi_native'),
    ).toThrowError(WriteAuthorityError);
    expect(() =>
      assertWriteAllowed('MIRROR_READ_ONLY', 'revenue_recognition', 'parallel_recompute'),
    ).toThrowError(WriteAuthorityError);
    expect(() =>
      assertWriteAllowed('MIRROR_READ_ONLY', 'general_ledger', 'external_ai_proposal'),
    ).toThrowError(WriteAuthorityError);

    // PARALLEL_VERIFY: allows netsuite_mirror and parallel_recompute, blocks glapi_native / manual_controller
    expect(assertWriteAllowed('PARALLEL_VERIFY', 'revenue_recognition', 'netsuite_mirror').allowed).toBe(true);
    expect(assertWriteAllowed('PARALLEL_VERIFY', 'revenue_recognition', 'parallel_recompute').allowed).toBe(true);
    expect(() =>
      assertWriteAllowed('PARALLEL_VERIFY', 'revenue_recognition', 'glapi_native'),
    ).toThrowError(WriteAuthorityError);

    // SYSTEM_OF_RECORD: allows glapi_native / operational_erp / manual_controller, blocks netsuite_mirror & external_ai_proposal
    expect(assertWriteAllowed('SYSTEM_OF_RECORD', 'subscriptions', 'glapi_native').allowed).toBe(true);
    expect(assertWriteAllowed('SYSTEM_OF_RECORD', 'subscriptions', 'operational_erp').allowed).toBe(true);
    expect(assertWriteAllowed('SYSTEM_OF_RECORD', 'subscriptions', 'manual_controller').allowed).toBe(true);
    expect(checkWriteAllowed('SYSTEM_OF_RECORD', 'subscriptions', 'netsuite_mirror').allowed).toBe(false);
    expect(checkWriteAllowed('SYSTEM_OF_RECORD', 'general_ledger', 'external_ai_proposal').allowed).toBe(false);

    // Mapper enforces guard before mapping
    expect(() =>
      mapNetSuiteGlImpactBatch({
        organizationId: CARROT_ORG_ID,
        netsuiteAccountId: CARROT_NS_ACCOUNT_ID,
        writeAuthorityMode: 'SYSTEM_OF_RECORD',
        domain: 'general_ledger',
        writeSource: 'netsuite_mirror',
        lines: carrotMultiSubsidiaryNetSuiteLines(),
      }),
    ).toThrowError(WriteAuthorityError);
  });
});

// ============================================================================
// 2. Trial Balance Tie-Out Engine (Carrot Systems Multi-Subsidiary Scenarios)
// ============================================================================

describe('Trial Balance Tie-Out Engine', () => {
  it('passes exact penny tie-out on multi-subsidiary Carrot Systems dataset', () => {
    const nsLines = carrotMultiSubsidiaryNetSuiteLines();
    const glLines = mirrorToGlapiLines(nsLines);

    const report = reconcileTrialBalance(nsLines, glLines, {
      organizationId: CARROT_ORG_ID,
      includeSegments: ['department', 'class', 'location'],
      generatedAt: '2026-02-01T00:00:00.000Z',
    });

    expect(report.passed).toBe(true);
    expect(report.netsuiteBalanced).toBe(true);
    expect(report.glapiBalanced).toBe(true);
    expect(report.unbalancedSides).toEqual([]);
    expect(report.variances).toEqual([]);
    expect(report.summary.exactMatchCount).toBe(6); // 3 accounts x 2 subsidiaries
    expect(report.summary.failingVarianceCount).toBe(0);
    expect(report.totals.netsuiteTotalDebit).toBe('182000.33');
    expect(report.totals.glapiTotalCredit).toBe('182000.33');

    const md = formatTieOutMarkdown(report);
    expect(md).toContain('# NetSuite vs. GLAPI Trial Balance Tie-Out Report — PASS');
    expect(md).toContain('All trial balance buckets matched to the penny');
  });

  it('detects 1-cent penny drift, isolates offending transaction IDs, and respects toleranceCents', () => {
    const nsLines = carrotMultiSubsidiaryNetSuiteLines();
    const glLines = mirrorToGlapiLines(nsLines);

    // Introduce a balanced 1-cent drift on Carrot UK revenue recognition (tx 200902: $4000.03 -> $4000.04)
    for (const line of glLines) {
      if (line.netsuiteInternalId === '200902' && line.accountNumber === '2400') {
        line.debit = '4000.04';
      }
      if (line.netsuiteInternalId === '200902' && line.accountNumber === '4000') {
        line.credit = '4000.04';
      }
    }

    const strictReport = reconcileTrialBalance(nsLines, glLines, {
      organizationId: CARROT_ORG_ID,
      toleranceCents: 0,
    });

    expect(strictReport.passed).toBe(false);
    expect(strictReport.netsuiteBalanced).toBe(true);
    expect(strictReport.glapiBalanced).toBe(true);
    expect(strictReport.summary.pennyVarianceCount).toBe(2);
    expect(strictReport.summary.failingVarianceCount).toBe(2);

    const revVariance = strictReport.variances.find(
      (v) => v.subsidiaryId === 'SUB-CARROT-UK' && v.accountNumber === '4000',
    );
    expect(revVariance).toBeDefined();
    expect(revVariance?.classification).toBe('PENNY_VARIANCE');
    expect(revVariance?.varianceAmount).toBe('-0.01');
    expect(revVariance?.varianceCents).toBe(-1);
    expect(revVariance?.absVarianceCents).toBe(1);
    expect(revVariance?.withinTolerance).toBe(false);
    expect(revVariance?.offendingTransactionIds.netsuiteInternalIds).toEqual(['200902']);

    // Same dataset passes when toleranceCents is relaxed to 1 cent
    const tolerantReport = reconcileTrialBalance(nsLines, glLines, {
      organizationId: CARROT_ORG_ID,
      toleranceCents: 1,
    });
    expect(tolerantReport.passed).toBe(true);
    expect(tolerantReport.summary.pennyVarianceCount).toBe(2);
    expect(tolerantReport.summary.failingVarianceCount).toBe(0);
  });

  it('detects MISSING_IN_GLAPI, MISSING_IN_NETSUITE, and SIGN_MISMATCH with drill-down', () => {
    const nsLines: NetSuiteGlImpactLineInput[] = [
      {
        netsuiteInternalId: '300001',
        transactionType: 'Journal',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '1000',
        accountName: 'Cash - Operating',
        debit: '5000.00',
        credit: '0.00',
      },
      {
        netsuiteInternalId: '300001',
        transactionType: 'Journal',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '4000',
        accountName: 'SaaS Revenue',
        debit: '0.00',
        credit: '5000.00',
      },
      // Posting present in NetSuite but completely missed in GLAPI
      {
        netsuiteInternalId: '300002',
        transactionType: 'VendBill',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '6100',
        accountName: 'Cloud Hosting Expense',
        debit: '1250.00',
        credit: '0.00',
      },
      {
        netsuiteInternalId: '300002',
        transactionType: 'VendBill',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '2000',
        accountName: 'Accounts Payable',
        debit: '0.00',
        credit: '1250.00',
      },
    ];

    const glLines: GlapiGlLineInput[] = [
      // Sign-inverted Cash & Revenue entry in GLAPI (Credit Cash / Debit Revenue!)
      {
        transactionId: 'gl-inv-1',
        netsuiteInternalId: '300001',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '1000',
        debit: '0.00',
        credit: '5000.00',
      },
      {
        transactionId: 'gl-inv-1',
        netsuiteInternalId: '300001',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '4000',
        debit: '5000.00',
        credit: '0.00',
      },
      // Extra posting in GLAPI not present in NetSuite
      {
        transactionId: 'gl-extra-99',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '6200',
        debit: '300.00',
        credit: '0.00',
      },
      {
        transactionId: 'gl-extra-99',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '2100',
        debit: '0.00',
        credit: '300.00',
      },
    ];

    const report = reconcileTrialBalance(nsLines, glLines, { organizationId: CARROT_ORG_ID });

    expect(report.passed).toBe(false);
    expect(report.summary.signMismatchCount).toBe(2);
    expect(report.summary.missingInGlapiCount).toBe(2);
    expect(report.summary.missingInNetsuiteCount).toBe(2);

    const cashLine = report.lines.find((l) => l.accountNumber === '1000');
    expect(cashLine?.classification).toBe('SIGN_MISMATCH');
    expect(cashLine?.varianceAmount).toBe('-10000.00');
    expect(cashLine?.offendingTransactionIds.netsuiteInternalIds).toEqual(['300001']);
    expect(cashLine?.offendingTransactionIds.glapiTransactionIds).toEqual(['gl-inv-1']);

    const hostingLine = report.lines.find((l) => l.accountNumber === '6100');
    expect(hostingLine?.classification).toBe('MISSING_IN_GLAPI');
    expect(hostingLine?.offendingTransactionIds.netsuiteInternalIds).toEqual(['300002']);

    const extraLine = report.lines.find((l) => l.accountNumber === '6200');
    expect(extraLine?.classification).toBe('MISSING_IN_NETSUITE');
    expect(extraLine?.offendingTransactionIds.glapiTransactionIds).toEqual(['gl-extra-99']);

    const md = formatTieOutMarkdown(report);
    expect(md).toContain('# NetSuite vs. GLAPI Trial Balance Tie-Out Report — FAIL');
    expect(md).toContain('SIGN_MISMATCH');
    expect(md).toContain('MISSING_IN_GLAPI');
    expect(md).toContain('MISSING_IN_NETSUITE');
    expect(md).toContain('NS:300002');
  });

  it('fails tie-out when individual subsidiary-period scopes are unbalanced even if aggregate totals cancel out', () => {
    const nsLines: NetSuiteGlImpactLineInput[] = [
      // US unbalanced by +$100
      {
        netsuiteInternalId: '400001',
        transactionType: 'Journal',
        subsidiaryId: 'SUB-CARROT-US',
        periodId: '2026-01',
        accountNumber: '1200',
        debit: '100.00',
        credit: '0.00',
      },
      // UK unbalanced by -$100 (aggregate debit == aggregate credit == 100.00!)
      {
        netsuiteInternalId: '400002',
        transactionType: 'Journal',
        subsidiaryId: 'SUB-CARROT-UK',
        periodId: '2026-01',
        accountNumber: '2400',
        debit: '0.00',
        credit: '100.00',
      },
    ];
    const glLines = mirrorToGlapiLines(nsLines);

    const report = reconcileTrialBalance(nsLines, glLines);
    expect(report.passed).toBe(false);
    expect(report.netsuiteBalanced).toBe(false);
    expect(report.glapiBalanced).toBe(false);
    expect(report.unbalancedSides).toEqual(['NETSUITE', 'GLAPI']);
    expect(report.unbalancedScopes).toHaveLength(4);
  });
});

// ============================================================================
// 3. Carrot Systems ASC 606 Deferred Revenue Waterfall Tie-Out Engine
// ============================================================================

describe('Carrot Systems ASC 606 Deferred Revenue Waterfall Tie-Out', () => {
  it('passes exact ASC 606 rollforward tie-out including multi-schedule GLAPI aggregation per arrangement', () => {
    const nsArm = carrotArmWaterfallRecords();

    // Split ARR-CARROT-001 into 2 GLAPI performance obligation schedules (Platform + Support)
    // that aggregate to the exact NetSuite ARM arrangement rollforward.
    const glSchedules: GlapiDeferredRevScheduleRecordInput[] = [
      {
        arrangementId: 'ARR-CARROT-001',
        customerName: 'Acme Biotech Inc.',
        subsidiaryId: 'SUB-CARROT-US',
        period: '2026-01',
        beginningDeferred: '50000.00',
        billed: '100000.00',
        recognized: '12500.00',
        endingDeferred: '137500.00',
        revenueScheduleId: 'sched-po-platform',
      },
      {
        arrangementId: 'ARR-CARROT-001',
        customerName: 'Acme Biotech Inc.',
        subsidiaryId: 'SUB-CARROT-US',
        period: '2026-01',
        beginningDeferred: '10000.00',
        billed: '20000.00',
        recognized: '2500.00',
        endingDeferred: '27500.00',
        revenueScheduleId: 'sched-po-support',
      },
      {
        arrangementId: 'ARR-CARROT-002',
        customerName: 'Northstar Logistics Ltd.',
        subsidiaryId: 'SUB-CARROT-UK',
        period: '2026-01',
        beginningDeferred: '12000.10',
        billed: '48000.20',
        recognized: '5000.03',
        endingDeferred: '55000.27',
        revenueScheduleId: 'sched-uk-1',
      },
      {
        arrangementId: 'ARR-CARROT-003',
        customerName: 'Helios Cloud Corp.',
        subsidiaryId: 'SUB-CARROT-US',
        period: '2026-01',
        beginningDeferred: '0.00',
        billed: '36000.00',
        recognized: '3000.00',
        endingDeferred: '33000.00',
        revenueScheduleId: 'sched-us-3',
      },
    ];

    const report = reconcileDeferredRevenueWaterfall(nsArm, glSchedules, {
      organizationId: CARROT_ORG_ID,
      generatedAt: '2026-02-01T00:00:00.000Z',
    });

    expect(report.passed).toBe(true);
    expect(report.summary).toEqual({
      totalArrangements: 3,
      exactMatchCount: 3,
      pennyVarianceCount: 0,
      missingInGlapiCount: 0,
      missingInNetsuiteCount: 0,
      signMismatchCount: 0,
      identityFailureCount: 0,
      failingCount: 0,
    });
    expect(report.totals.netsuite).toEqual({
      beginningDeferred: '72000.10',
      billed: '204000.20',
      recognized: '23000.03',
      endingDeferred: '253000.27',
    });
    expect(report.totals.variance).toEqual({
      beginningDeferred: '0.00',
      billed: '0.00',
      recognized: '0.00',
      endingDeferred: '0.00',
    });

    const md = formatTieOutMarkdown(report);
    expect(md).toContain('# NetSuite ARM vs. GLAPI ASC 606 Deferred Revenue Tie-Out Report — PASS');
    expect(md).toContain('ARR-CARROT-001');
    expect(md).toContain('253000.27');
  });

  it('catches broken Beginning + Billed - Recognized = Ending rollforward identity and cross-system variances', () => {
    const nsArm: NetSuiteArmDeferredRevRecordInput[] = [
      // Broken NetSuite ARM rollforward identity: 10000 + 5000 - 2000 = 13000, but reported 13005.00
      {
        arrangementId: 'ARR-BROKEN-NS',
        customerName: 'Broken ARM Co.',
        subsidiaryId: 'SUB-CARROT-US',
        period: '2026-01',
        beginningDeferred: '10000.00',
        billed: '5000.00',
        recognized: '2000.00',
        endingDeferred: '13005.00',
      },
      // Penny variance between ARM and GLAPI ($0.02 diff on recognized & ending)
      {
        arrangementId: 'ARR-PENNY-DRIFT',
        customerName: 'Drift SaaS LLC',
        subsidiaryId: 'SUB-CARROT-US',
        period: '2026-01',
        beginningDeferred: '1000.00',
        billed: '0.00',
        recognized: '83.33',
        endingDeferred: '916.67',
      },
      // Missing in GLAPI
      {
        arrangementId: 'ARR-MISSING-GL',
        customerName: 'Unmigrated Customer',
        subsidiaryId: 'SUB-CARROT-US',
        period: '2026-01',
        beginningDeferred: '2400.00',
        billed: '0.00',
        recognized: '200.00',
        endingDeferred: '2200.00',
      },
    ];

    const glSchedules: GlapiDeferredRevScheduleRecordInput[] = [
      // Even if GLAPI matches the broken numbers identically, identity failure MUST fail tie-out!
      {
        arrangementId: 'ARR-BROKEN-NS',
        customerName: 'Broken ARM Co.',
        subsidiaryId: 'SUB-CARROT-US',
        period: '2026-01',
        beginningDeferred: '10000.00',
        billed: '5000.00',
        recognized: '2000.00',
        endingDeferred: '13005.00',
      },
      {
        arrangementId: 'ARR-PENNY-DRIFT',
        customerName: 'Drift SaaS LLC',
        subsidiaryId: 'SUB-CARROT-US',
        period: '2026-01',
        beginningDeferred: '1000.00',
        billed: '0.00',
        recognized: '83.35',
        endingDeferred: '916.65',
      },
    ];

    const report = reconcileDeferredRevenueWaterfall(nsArm, glSchedules, {
      organizationId: CARROT_ORG_ID,
      toleranceCents: 0,
    });

    expect(report.passed).toBe(false);
    expect(report.summary.identityFailureCount).toBe(1);
    expect(report.summary.missingInGlapiCount).toBe(1);
    expect(report.summary.failingCount).toBe(3);

    const brokenArr = report.arrangements.find((a) => a.arrangementId === 'ARR-BROKEN-NS');
    expect(brokenArr?.identityValid).toBe(false);
    expect(brokenArr?.withinTolerance).toBe(false);
    expect(brokenArr?.netsuite?.expectedEndingDeferred).toBe('13000.00');
    expect(brokenArr?.netsuite?.identityDiscrepancy).toBe('5.00');

    const driftArr = report.arrangements.find((a) => a.arrangementId === 'ARR-PENNY-DRIFT');
    expect(driftArr?.classification).toBe('PENNY_VARIANCE');
    expect(driftArr?.identityValid).toBe(true);
    expect(driftArr?.variances.recognized).toBe('0.02');
    expect(driftArr?.variances.endingDeferred).toBe('-0.02');
    expect(driftArr?.variances.maxAbsVarianceCents).toBe(2);

    const missingArr = report.arrangements.find((a) => a.arrangementId === 'ARR-MISSING-GL');
    expect(missingArr?.classification).toBe('MISSING_IN_GLAPI');

    const md = formatTieOutMarkdown(report);
    expect(md).toContain('# NetSuite ARM vs. GLAPI ASC 606 Deferred Revenue Tie-Out Report — FAIL');
    expect(md).toContain('ARR-BROKEN-NS');
    expect(md).toContain('MISSING_IN_GLAPI');
  });
});
