import {
  GlLedgerError,
  LaborCostPostingError,
  LaborCostPostingRepository,
  type ContextualDatabase,
  type LaborCostPostingResult,
  type PostLaborCostInput,
  type ReverseLaborCostInput,
} from '@glapi/database';
import { ServiceError } from '../types';
import { BaseService } from './base-service';

export interface LaborCostPostingRepositoryLike {
  post(input: PostLaborCostInput): Promise<LaborCostPostingResult>;
  reverse(input: ReverseLaborCostInput): Promise<{
    batch: { id: string; status: string };
    reversal: { id: string } | null;
    replayed: boolean;
  }>;
}

export interface LaborCostPostingServiceOptions {
  db?: ContextualDatabase;
  repository?: LaborCostPostingRepositoryLike;
}

export interface PostLaborCostRequest {
  subsidiaryId: string;
  /** First and last time-entry date included, YYYY-MM-DD. */
  periodStart: string;
  periodEnd: string;
  /** Accounting date; defaults to periodEnd. */
  postingDate?: string;
  granularity?: 'summary' | 'detail';
  timeEntryIds?: string[];
  description?: string;
  /** entities.id of the person posting, when the caller knows it. */
  postedByEntityId?: string;
}

export interface ReverseLaborCostRequest {
  batchId: string;
  reversalDate: string;
  reason: string;
  postedByEntityId?: string;
}

const STATUS_BY_CODE: Record<string, number> = {
  LABOR_COST_BATCH_NOT_FOUND: 404,
  LEDGER_PERIOD_NOT_FOUND: 404,
  LEDGER_TRANSACTION_NOT_FOUND: 404,
  LABOR_COST_ENTRIES_NOT_COSTED: 422,
  LABOR_COST_ACCOUNT_MAPPING_MISSING: 422,
  LABOR_COST_BASE_CURRENCY_MISSING: 422,
  LEDGER_DATE_OUTSIDE_PERIOD: 422,
};

/**
 * Posts the cost of approved time to the general ledger, one entry per
 * subsidiary and date range, and reverses such a posting.
 */
export class LaborCostPostingService extends BaseService {
  private readonly repository: LaborCostPostingRepositoryLike;

  constructor(context = {}, options: LaborCostPostingServiceOptions = {}) {
    super(context);
    this.repository = options.repository ?? new LaborCostPostingRepository(options.db);
  }

  private translate(error: unknown): never {
    if (error instanceof LaborCostPostingError || error instanceof GlLedgerError) {
      throw new ServiceError(
        error.message,
        error.code,
        STATUS_BY_CODE[error.code] ?? 409,
        error.details,
      );
    }
    throw error;
  }

  private requireKey(idempotencyKey: string) {
    if (!idempotencyKey.trim()) {
      throw new ServiceError(
        'An idempotency key is required to post labor cost',
        'LABOR_COST_IDEMPOTENCY_REQUIRED',
        400,
      );
    }
  }

  async postLaborCost(request: PostLaborCostRequest, idempotencyKey: string) {
    const organizationId = this.requireOrganizationContext();
    this.requireKey(idempotencyKey);
    if (request.periodEnd < request.periodStart) {
      throw new ServiceError(
        'periodEnd must not be before periodStart',
        'LABOR_COST_INVALID_DATE_RANGE',
        400,
      );
    }
    try {
      const result = await this.repository.post({
        organizationId,
        subsidiaryId: request.subsidiaryId,
        periodStart: request.periodStart,
        periodEnd: request.periodEnd,
        postingDate: request.postingDate,
        granularity: request.granularity,
        timeEntryIds: request.timeEntryIds?.length ? request.timeEntryIds : undefined,
        description: request.description,
        idempotencyKey,
        postedBy: request.postedByEntityId ?? null,
      });
      return {
        replayed: result.replayed,
        batchId: result.batch?.id ?? null,
        batchNumber: result.batch?.batchNumber ?? null,
        glTransactionId: result.transaction?.id ?? null,
        glTransactionNumber: result.transaction?.transactionNumber ?? null,
        entryCount: result.entryCount,
        totalHours: result.totalHours,
        totalCost: result.totalCost,
        lineCount: result.totals?.lineCount ?? null,
        entriesWithoutSubsidiary: result.entriesWithoutSubsidiary,
      };
    } catch (error) {
      return this.translate(error);
    }
  }

  async reverseLaborCost(request: ReverseLaborCostRequest, idempotencyKey: string) {
    const organizationId = this.requireOrganizationContext();
    this.requireKey(idempotencyKey);
    try {
      const result = await this.repository.reverse({
        organizationId,
        batchId: request.batchId,
        reversalDate: request.reversalDate,
        reason: request.reason,
        idempotencyKey,
        postedBy: request.postedByEntityId ?? null,
      });
      return {
        replayed: result.replayed,
        batchId: result.batch.id,
        batchStatus: result.batch.status,
        reversalGlTransactionId: result.reversal?.id ?? null,
      };
    } catch (error) {
      return this.translate(error);
    }
  }
}
