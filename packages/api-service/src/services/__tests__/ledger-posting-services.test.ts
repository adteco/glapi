import { describe, expect, it, vi } from 'vitest';

// The real package opens a database pool on import; these tests only need the
// error classes and inject their own repositories.
vi.mock('@glapi/database', () => {
  class CodedError extends Error {
    constructor(
      public code: string,
      message: string,
      public details?: Record<string, unknown>,
    ) {
      super(message);
    }
  }
  return {
    GlLedgerError: class GlLedgerError extends CodedError {},
    LaborCostPostingError: class LaborCostPostingError extends CodedError {},
    SubscriptionRevenueRecognitionError: class SubscriptionRevenueRecognitionError extends CodedError {},
    LaborCostPostingRepository: vi.fn(),
    SubscriptionRevenueRecognitionRepository: vi.fn(),
  };
});

import { GlLedgerError, LaborCostPostingError, SubscriptionRevenueRecognitionError } from '@glapi/database';
import { LaborCostPostingService } from '../labor-cost-posting-service';
import { SubscriptionRevenueRecognitionService } from '../subscription-revenue-recognition-service';

const context = { organizationId: 'org-1', userId: 'user-1' };
const week = { subsidiaryId: 'sub-1', periodStart: '2026-01-05', periodEnd: '2026-01-11' };

describe('LaborCostPostingService', () => {
  const posted = {
    batch: { id: 'batch-1', batchNumber: 'LBR-20260111-abc' },
    transaction: { id: 'gl-1', transactionNumber: 'LBR-batch-1' },
    totals: { lineCount: 4, totalDebit: '950.0000', totalCredit: '950.0000' },
    entryCount: 3,
    totalHours: '20.00',
    totalCost: '950.0000',
    entriesWithoutSubsidiary: 0,
    replayed: false,
  };

  it('scopes the run to the caller organization and reports what was posted', async () => {
    const repository = { post: vi.fn().mockResolvedValue(posted), reverse: vi.fn() };
    const service = new LaborCostPostingService(context, { repository: repository as never });

    const result = await service.postLaborCost(week, 'week-1');

    expect(repository.post).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-1', ...week, idempotencyKey: 'week-1', postedBy: null }),
    );
    expect(result).toEqual({
      replayed: false,
      batchId: 'batch-1',
      batchNumber: 'LBR-20260111-abc',
      glTransactionId: 'gl-1',
      glTransactionNumber: 'LBR-batch-1',
      entryCount: 3,
      totalHours: '20.00',
      totalCost: '950.0000',
      lineCount: 4,
      entriesWithoutSubsidiary: 0,
    });
  });

  it('requires an idempotency key and an ordered date range before touching the repository', async () => {
    const repository = { post: vi.fn(), reverse: vi.fn() };
    const service = new LaborCostPostingService(context, { repository: repository as never });

    await expect(service.postLaborCost(week, '  ')).rejects.toMatchObject({
      code: 'LABOR_COST_IDEMPOTENCY_REQUIRED',
      statusCode: 400,
    });
    await expect(
      service.postLaborCost({ ...week, periodEnd: '2026-01-01' }, 'week-1'),
    ).rejects.toMatchObject({ code: 'LABOR_COST_INVALID_DATE_RANGE', statusCode: 400 });
    expect(repository.post).not.toHaveBeenCalled();
  });

  it.each([
    [new LaborCostPostingError('LABOR_COST_ENTRIES_NOT_COSTED', 'no cost', { uncostedCount: 2 }), 422],
    [new LaborCostPostingError('LABOR_COST_IDEMPOTENCY_CONFLICT', 'conflict'), 409],
    [new GlLedgerError('LEDGER_PERIOD_NOT_OPEN', 'closed'), 409],
    [new GlLedgerError('LEDGER_PERIOD_NOT_FOUND', 'no period'), 404],
  ])('translates %s to a service error', async (error, statusCode) => {
    const repository = { post: vi.fn().mockRejectedValue(error), reverse: vi.fn() };
    const service = new LaborCostPostingService(context, { repository: repository as never });
    await expect(service.postLaborCost(week, 'week-1')).rejects.toMatchObject({
      name: 'ServiceError',
      code: error.code,
      statusCode,
      details: error.details,
    });
  });

  it('reverses a batch', async () => {
    const repository = {
      post: vi.fn(),
      reverse: vi.fn().mockResolvedValue({
        batch: { id: 'batch-1', status: 'CANCELLED' },
        reversal: { id: 'gl-2' },
        replayed: false,
      }),
    };
    const service = new LaborCostPostingService(context, { repository: repository as never });
    const result = await service.reverseLaborCost(
      { batchId: 'batch-1', reversalDate: '2026-01-20', reason: 'Rate correction' },
      'reverse-1',
    );
    expect(repository.reverse).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-1', batchId: 'batch-1', idempotencyKey: 'reverse-1' }),
    );
    expect(result).toEqual({
      replayed: false,
      batchId: 'batch-1',
      batchStatus: 'CANCELLED',
      reversalGlTransactionId: 'gl-2',
    });
  });
});

describe('SubscriptionRevenueRecognitionService', () => {
  const request = {
    subsidiaryId: 'sub-1',
    accountingPeriodId: 'period-1',
    recognitionDate: '2026-01-31',
  };
  const executed = {
    run: { id: 'run-1', scheduleCount: 2, totalRecognizedAmount: '350.50' },
    transaction: { id: 'gl-1', transactionNumber: 'SRR-run-1' },
    totals: { lineCount: 2, totalDebit: '350.5000', totalCredit: '350.5000' },
    negativeScheduleCount: 1,
    schedulesWithoutSubsidiary: 0,
    replayed: false,
  };

  it('hashes the canonical request so a reused key with different input is detectable', async () => {
    const repository = { preview: vi.fn(), execute: vi.fn().mockResolvedValue(executed) };
    const service = new SubscriptionRevenueRecognitionService(context, { repository: repository as never });

    await service.executeRun(request, 'rev-1');
    await service.executeRun({ ...request, granularity: 'summary' }, 'rev-1');
    await service.executeRun({ ...request, granularity: 'detail' }, 'rev-1');

    const [first, second, third] = repository.execute.mock.calls.map(([input]) => input);
    expect(first).toMatchObject({
      organizationId: 'org-1',
      ...request,
      granularity: 'summary',
      idempotencyKey: 'rev-1',
      initiatedBy: 'user-1',
    });
    expect(first.requestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(second.requestHash).toBe(first.requestHash);
    expect(third.requestHash).not.toBe(first.requestHash);
  });

  it('reports the run and its ledger entry', async () => {
    const repository = { preview: vi.fn(), execute: vi.fn().mockResolvedValue(executed) };
    const service = new SubscriptionRevenueRecognitionService(context, { repository: repository as never });
    expect(await service.executeRun(request, 'rev-1')).toEqual({
      replayed: false,
      runId: 'run-1',
      scheduleCount: 2,
      totalRecognizedAmount: '350.50',
      glTransactionId: 'gl-1',
      glTransactionNumber: 'SRR-run-1',
      lineCount: 2,
      negativeScheduleCount: 1,
      schedulesWithoutSubsidiary: 0,
    });
  });

  it('requires an idempotency key and translates repository errors', async () => {
    const repository = {
      preview: vi.fn(),
      execute: vi
        .fn()
        .mockRejectedValueOnce(
          new SubscriptionRevenueRecognitionError('SUBSCRIPTION_REVENUE_ACCOUNT_MAPPING_MISSING', 'no mapping', {
            accountRole: 'revenue',
          }),
        )
        .mockRejectedValueOnce(new GlLedgerError('LEDGER_DATE_OUTSIDE_PERIOD', 'outside')),
    };
    const service = new SubscriptionRevenueRecognitionService(context, { repository: repository as never });

    await expect(service.executeRun(request, '')).rejects.toMatchObject({
      code: 'REVENUE_RECOGNITION_IDEMPOTENCY_REQUIRED',
      statusCode: 400,
    });
    await expect(service.executeRun(request, 'rev-1')).rejects.toMatchObject({
      code: 'SUBSCRIPTION_REVENUE_ACCOUNT_MAPPING_MISSING',
      statusCode: 422,
      details: { accountRole: 'revenue' },
    });
    await expect(service.executeRun(request, 'rev-1')).rejects.toMatchObject({
      code: 'LEDGER_DATE_OUTSIDE_PERIOD',
      statusCode: 422,
    });
  });

  it('previews without writing', async () => {
    const repository = {
      preview: vi.fn().mockResolvedValue({
        scheduleCount: 2,
        totalAmount: '350.50',
        negativeScheduleCount: 0,
        schedulesWithoutSubsidiary: 3,
      }),
      execute: vi.fn(),
    };
    const service = new SubscriptionRevenueRecognitionService(context, { repository: repository as never });
    expect(await service.previewRun({ subsidiaryId: 'sub-1', recognitionDate: '2026-01-31' })).toEqual({
      dryRun: true,
      scheduleCount: 2,
      totalAmount: '350.50',
      negativeScheduleCount: 0,
      schedulesWithoutSubsidiary: 3,
    });
    expect(repository.execute).not.toHaveBeenCalled();
  });
});
