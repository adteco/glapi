import { createHash } from 'node:crypto';
import {
  GlLedgerError,
  SubscriptionRevenueRecognitionError,
  SubscriptionRevenueRecognitionRepository,
  type ContextualDatabase,
  type SubscriptionRevenueRecognitionInput,
  type SubscriptionRevenueRecognitionPreview,
  type SubscriptionRevenueRecognitionResult,
} from '@glapi/database';
import { ServiceError } from '../types';
import { BaseService } from './base-service';

export interface SubscriptionRevenueRecognitionRepositoryLike {
  preview(
    input: Pick<
      SubscriptionRevenueRecognitionInput,
      'organizationId' | 'subsidiaryId' | 'recognitionDate'
    >,
  ): Promise<SubscriptionRevenueRecognitionPreview>;
  execute(input: SubscriptionRevenueRecognitionInput): Promise<SubscriptionRevenueRecognitionResult>;
}

export interface SubscriptionRevenueRecognitionServiceOptions {
  db?: ContextualDatabase;
  repository?: SubscriptionRevenueRecognitionRepositoryLike;
}

export interface SubscriptionRevenueRecognitionRequest {
  subsidiaryId: string;
  accountingPeriodId: string;
  /** Accounting date of the entry, YYYY-MM-DD; must fall inside the period. */
  recognitionDate: string;
  granularity?: 'summary' | 'detail';
  /** entities.id of the person posting, when the caller knows it. */
  postedByEntityId?: string;
}

function canonicalRequest(request: SubscriptionRevenueRecognitionRequest) {
  return {
    subsidiaryId: request.subsidiaryId,
    accountingPeriodId: request.accountingPeriodId,
    recognitionDate: request.recognitionDate,
    granularity: request.granularity ?? 'summary',
  };
}

const STATUS_BY_CODE: Record<string, number> = {
  LEDGER_PERIOD_NOT_FOUND: 404,
  LEDGER_DATE_OUTSIDE_PERIOD: 422,
  SUBSCRIPTION_REVENUE_ACCOUNT_MAPPING_MISSING: 422,
  SUBSCRIPTION_REVENUE_BASE_CURRENCY_MISSING: 422,
};

/**
 * Recognizes subscription revenue for a subsidiary and period and posts it to
 * the general ledger in the same transaction.
 */
export class SubscriptionRevenueRecognitionService extends BaseService {
  private readonly repository: SubscriptionRevenueRecognitionRepositoryLike;

  constructor(context = {}, options: SubscriptionRevenueRecognitionServiceOptions = {}) {
    super(context);
    this.repository =
      options.repository ?? new SubscriptionRevenueRecognitionRepository(options.db);
  }

  private translate(error: unknown): never {
    if (error instanceof SubscriptionRevenueRecognitionError || error instanceof GlLedgerError) {
      throw new ServiceError(
        error.message,
        error.code,
        STATUS_BY_CODE[error.code] ?? 409,
        error.details,
      );
    }
    throw error;
  }

  async previewRun(request: Pick<SubscriptionRevenueRecognitionRequest, 'subsidiaryId' | 'recognitionDate'>) {
    const organizationId = this.requireOrganizationContext();
    const preview = await this.repository.preview({
      organizationId,
      subsidiaryId: request.subsidiaryId,
      recognitionDate: request.recognitionDate,
    });
    return { dryRun: true, ...preview };
  }

  async executeRun(request: SubscriptionRevenueRecognitionRequest, idempotencyKey: string) {
    const organizationId = this.requireOrganizationContext();
    if (!idempotencyKey.trim()) {
      throw new ServiceError(
        'An idempotency key is required for revenue recognition',
        'REVENUE_RECOGNITION_IDEMPOTENCY_REQUIRED',
        400,
      );
    }
    const canonical = canonicalRequest(request);
    try {
      const result = await this.repository.execute({
        organizationId,
        ...canonical,
        idempotencyKey,
        requestHash: createHash('sha256').update(JSON.stringify(canonical)).digest('hex'),
        initiatedBy: this.context.userId,
        postedBy: request.postedByEntityId ?? null,
      });
      return {
        replayed: result.replayed,
        runId: result.run.id,
        scheduleCount: result.run.scheduleCount,
        totalRecognizedAmount: result.run.totalRecognizedAmount,
        glTransactionId: result.transaction?.id ?? null,
        glTransactionNumber: result.transaction?.transactionNumber ?? null,
        lineCount: result.totals?.lineCount ?? null,
        negativeScheduleCount: result.negativeScheduleCount,
        schedulesWithoutSubsidiary: result.schedulesWithoutSubsidiary,
      };
    } catch (error) {
      return this.translate(error);
    }
  }
}
