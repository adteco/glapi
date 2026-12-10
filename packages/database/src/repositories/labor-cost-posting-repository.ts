import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ContextualDatabase } from '../context';
import { currencies } from '../db/schema/currencies';
import { glTransactions } from '../db/schema/gl-transactions';
import { subsidiaries } from '../db/schema/subsidiaries';
import { timeEntryBatches, type TimeEntryBatch } from '../db/schema/time-entries';
import { BaseRepository } from './base-repository';
import {
  loadGlAccountMappingCandidates,
  resolveMappedAccount,
} from './gl-account-mapping-resolver';
import {
  GlLedgerRepository,
  type GlTransactionRow,
  type LedgerEntryTotals,
  type LedgerExecutor,
} from './gl-ledger-repository';

/**
 * Posts the cost of approved time entries to the general ledger.
 *
 * One run covers one subsidiary and one date range (normally a week) and
 * produces one ledger entry: labor cost is debited to cost of sales for
 * project time and to expense for everything else, and credited to accrued
 * labor. Accounts come from gl_account_mappings with transaction type
 * `labor_cost`:
 *
 *   direct_labor     debit for entries that carry a project
 *   indirect_labor   debit for entries without a project
 *   accrued_labor    credit for the labor portion
 *   burden_applied   credit for the burden portion (optional; falls back to
 *                    accrued_labor)
 *
 * Mappings may be narrowed by subsidiary, department, class and location.
 */

export const LABOR_COST_TRANSACTION_TYPE = 'labor_cost';
export const LABOR_COST_SOURCE_EVENT = 'labor_cost_posting';

export type LaborCostPostingErrorCode =
  | 'LABOR_COST_IDEMPOTENCY_CONFLICT'
  | 'LABOR_COST_ENTRIES_NOT_COSTED'
  | 'LABOR_COST_ACCOUNT_MAPPING_MISSING'
  | 'LABOR_COST_BASE_CURRENCY_MISSING'
  | 'LABOR_COST_BATCH_NOT_FOUND'
  | 'LABOR_COST_BATCH_NOT_POSTED'
  | 'LABOR_COST_ENTRIES_INVOICED';

export class LaborCostPostingError extends Error {
  constructor(
    public readonly code: LaborCostPostingErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'LaborCostPostingError';
  }
}

export interface PostLaborCostInput {
  organizationId: string;
  subsidiaryId: string;
  /** First and last entry date included, YYYY-MM-DD. */
  periodStart: string;
  periodEnd: string;
  /** Accounting date of the entry. Defaults to periodEnd. */
  postingDate?: string;
  idempotencyKey: string;
  /**
   * summary: one line per account, project, department, class and location.
   * detail:  one debit and one credit line per time entry.
   */
  granularity?: 'summary' | 'detail';
  /** Restrict the run to these entries (they must still be eligible). */
  timeEntryIds?: string[];
  description?: string;
  /** entities.id of the person posting, when known. */
  postedBy?: string | null;
}

export interface LaborCostPostingResult {
  batch: TimeEntryBatch | null;
  transaction: GlTransactionRow | null;
  totals: LedgerEntryTotals | null;
  entryCount: number;
  totalHours: string;
  totalCost: string;
  /** Approved, unposted entries in the date range that have no subsidiary and were left alone. */
  entriesWithoutSubsidiary: number;
  replayed: boolean;
}

export interface ReverseLaborCostInput {
  organizationId: string;
  batchId: string;
  reversalDate: string;
  reason: string;
  idempotencyKey: string;
  postedBy?: string | null;
}

interface DimensionCombination {
  direct: boolean;
  department_id: string | null;
  class_id: string | null;
  location_id: string | null;
}

export class LaborCostPostingRepository extends BaseRepository {
  private readonly ledger: GlLedgerRepository;

  constructor(db?: ContextualDatabase | NodePgDatabase<any>) {
    super(db);
    this.ledger = new GlLedgerRepository(db);
  }

  private async findBatchByKey(tx: LedgerExecutor, organizationId: string, idempotencyKey: string) {
    const [batch] = await tx
      .select()
      .from(timeEntryBatches)
      .where(
        and(
          eq(timeEntryBatches.organizationId, organizationId),
          eq(timeEntryBatches.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return batch ?? null;
  }

  private async findTransaction(tx: LedgerExecutor, id: string | null) {
    if (!id) return null;
    const [transaction] = await tx
      .select()
      .from(glTransactions)
      .where(eq(glTransactions.id, id))
      .limit(1);
    return transaction ?? null;
  }

  private async requireBaseCurrency(tx: LedgerExecutor, organizationId: string, subsidiaryId: string) {
    const [row] = await tx
      .select({ code: currencies.code })
      .from(subsidiaries)
      .innerJoin(currencies, eq(currencies.id, subsidiaries.baseCurrencyId))
      .where(and(eq(subsidiaries.id, subsidiaryId), eq(subsidiaries.organizationId, organizationId)))
      .limit(1);
    if (!row) {
      throw new LaborCostPostingError(
        'LABOR_COST_BASE_CURRENCY_MISSING',
        'The subsidiary does not exist in this organization or has no base currency',
        { subsidiaryId },
      );
    }
    return row.code;
  }

  async post(input: PostLaborCostInput): Promise<LaborCostPostingResult> {
    const granularity = input.granularity ?? 'summary';
    const postingDate = input.postingDate ?? input.periodEnd;
    const requestSignature = JSON.stringify({
      subsidiaryId: input.subsidiaryId,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      postingDate,
      granularity,
      timeEntryIds: input.timeEntryIds ? [...input.timeEntryIds].sort() : null,
    });

    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.organizationId}:${input.idempotencyKey}:labor-cost-posting`}, 0))`,
      );
      const existing = await this.findBatchByKey(tx, input.organizationId, input.idempotencyKey);
      if (existing) {
        const stored = (existing.metadata as { requestSignature?: string } | null)?.requestSignature;
        if (stored !== requestSignature) {
          throw new LaborCostPostingError(
            'LABOR_COST_IDEMPOTENCY_CONFLICT',
            'Idempotency key was already used with a different labor-cost posting request',
          );
        }
        return {
          batch: existing,
          transaction: await this.findTransaction(tx, existing.glTransactionId),
          totals: null,
          entryCount: existing.totalEntries,
          totalHours: existing.totalHours,
          totalCost: existing.totalCost,
          entriesWithoutSubsidiary: 0,
          replayed: true,
        };
      }

      // Fail on a closed period before touching any time entry.
      await this.ledger.requireOpenPeriod(tx, {
        organizationId: input.organizationId,
        subsidiaryId: input.subsidiaryId,
        postingDate,
      });
      const baseCurrencyCode = await this.requireBaseCurrency(
        tx,
        input.organizationId,
        input.subsidiaryId,
      );

      const batchId = randomUUID();
      const idFilter = input.timeEntryIds?.length
        ? sql`AND te.id IN (SELECT (jsonb_array_elements_text(${JSON.stringify(input.timeEntryIds)}::jsonb))::uuid)`
        : sql``;

      // Claim the entries for this batch. Row locks keep a concurrent run from
      // claiming the same entries; everything below selects by batch id.
      const claimed = await tx.execute(sql`
        WITH eligible AS (
          SELECT te.id
          FROM time_entries te
          WHERE te.organization_id = ${input.organizationId}
            AND te.subsidiary_id = ${input.subsidiaryId}
            AND te.status = 'APPROVED'
            AND te.gl_transaction_id IS NULL
            AND te.entry_date BETWEEN ${input.periodStart}::date AND ${input.periodEnd}::date
            ${idFilter}
          FOR UPDATE OF te
        ),
        marked AS (
          UPDATE time_entries te
          SET gl_posting_batch_id = ${batchId}::uuid, updated_at = now()
          FROM eligible
          WHERE te.id = eligible.id
          RETURNING te.hours, te.total_cost
        )
        SELECT
          COUNT(*)::int AS entry_count,
          COUNT(*) FILTER (WHERE total_cost IS NULL)::int AS uncosted_count,
          COALESCE(SUM(hours), 0)::text AS total_hours,
          COALESCE(SUM(total_cost), 0)::text AS total_cost,
          COALESCE(SUM(total_cost), 0) > 0 AS has_cost
        FROM marked
      `);
      const summary = claimed.rows[0] as {
        entry_count: number;
        uncosted_count: number;
        total_hours: string;
        total_cost: string;
        has_cost: boolean;
      };

      const orphaned = await tx.execute(sql`
        SELECT COUNT(*)::int AS count
        FROM time_entries te
        WHERE te.organization_id = ${input.organizationId}
          AND te.subsidiary_id IS NULL
          AND te.status = 'APPROVED'
          AND te.gl_transaction_id IS NULL
          AND te.entry_date BETWEEN ${input.periodStart}::date AND ${input.periodEnd}::date
      `);
      const entriesWithoutSubsidiary = (orphaned.rows[0] as { count: number }).count;

      if (summary.entry_count === 0) {
        return {
          batch: null,
          transaction: null,
          totals: null,
          entryCount: 0,
          totalHours: '0',
          totalCost: '0',
          entriesWithoutSubsidiary,
          replayed: false,
        };
      }
      if (summary.uncosted_count > 0) {
        throw new LaborCostPostingError(
          'LABOR_COST_ENTRIES_NOT_COSTED',
          `${summary.uncosted_count} approved time entries have no total cost; cost them before posting`,
          { uncostedCount: summary.uncosted_count },
        );
      }

      const description = input.description ?? `Timesheets WE ${input.periodEnd}`;
      await tx.insert(timeEntryBatches).values({
        id: batchId,
        organizationId: input.organizationId,
        subsidiaryId: input.subsidiaryId,
        idempotencyKey: input.idempotencyKey,
        batchNumber: `LBR-${input.periodEnd.replace(/-/g, '')}-${batchId.slice(0, 8)}`,
        description,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        totalEntries: summary.entry_count,
        totalHours: summary.total_hours,
        totalCost: summary.total_cost,
        status: 'POSTED',
        approvedBy: input.postedBy ?? null,
        approvedAt: new Date(),
        postedAt: new Date(),
        glPostingBatchId: batchId,
        metadata: { requestSignature, granularity, postingDate },
        createdBy: input.postedBy ?? null,
      });

      let transaction: GlTransactionRow | null = null;
      let totals: LedgerEntryTotals | null = null;

      if (summary.has_cost) {
        const accountMap = await this.buildAccountMap(tx, input.organizationId, input.subsidiaryId, batchId);
        const begun = await this.ledger.begin(tx, {
          organizationId: input.organizationId,
          subsidiaryId: input.subsidiaryId,
          postingDate,
          transactionDate: input.periodEnd,
          sourceEventType: LABOR_COST_SOURCE_EVENT,
          sourceEventId: batchId,
          idempotencyKey: input.idempotencyKey,
          transactionNumber: `LBR-${batchId}`,
          description,
          baseCurrencyCode,
          postedBy: input.postedBy,
        });
        await this.insertLines(tx, {
          organizationId: input.organizationId,
          subsidiaryId: input.subsidiaryId,
          batchId,
          transactionId: begun.transaction.id,
          baseCurrencyCode,
          description,
          granularity,
          accountMap,
        });
        totals = await this.ledger.finalize(tx, begun.transaction);
        transaction = {
          ...begun.transaction,
          totalDebitAmount: totals.totalDebit,
          totalCreditAmount: totals.totalCredit,
        };
      }

      await tx.execute(sql`
        UPDATE time_entries
        SET status = 'POSTED',
            posted_at = now(),
            gl_transaction_id = ${transaction?.id ?? null}::uuid,
            updated_at = now()
        WHERE gl_posting_batch_id = ${batchId}::uuid
          AND organization_id = ${input.organizationId}
      `);
      await this.adjustAssignmentHours(tx, input.organizationId, batchId, 1);

      const [batch] = await tx
        .update(timeEntryBatches)
        .set({ glTransactionId: transaction?.id ?? null, updatedAt: new Date() })
        .where(eq(timeEntryBatches.id, batchId))
        .returning();

      return {
        batch,
        transaction,
        totals,
        entryCount: summary.entry_count,
        totalHours: summary.total_hours,
        totalCost: summary.total_cost,
        entriesWithoutSubsidiary,
        replayed: false,
      };
    });
  }

  /** Resolve debit and credit accounts for every dimension combination in the batch. */
  private async buildAccountMap(
    tx: LedgerExecutor,
    organizationId: string,
    subsidiaryId: string,
    batchId: string,
  ) {
    const combinations = await tx.execute(sql`
      SELECT DISTINCT
        (te.project_id IS NOT NULL) AS direct,
        te.department_id, te.class_id, te.location_id
      FROM time_entries te
      WHERE te.gl_posting_batch_id = ${batchId}::uuid
        AND te.organization_id = ${organizationId}
        AND te.total_cost > 0
    `);
    const candidates = await loadGlAccountMappingCandidates(
      tx,
      organizationId,
      LABOR_COST_TRANSACTION_TYPE,
      ['direct_labor', 'indirect_labor', 'accrued_labor', 'burden_applied'],
    );
    return (combinations.rows as unknown as DimensionCombination[]).map((combination) => {
      const context = {
        subsidiaryId,
        departmentId: combination.department_id,
        classId: combination.class_id,
        locationId: combination.location_id,
      };
      const debitRole = combination.direct ? 'direct_labor' : 'indirect_labor';
      const debitAccountId = resolveMappedAccount(candidates, debitRole, context);
      const creditAccountId = resolveMappedAccount(candidates, 'accrued_labor', context);
      const missing = !debitAccountId ? debitRole : !creditAccountId ? 'accrued_labor' : null;
      if (missing) {
        throw new LaborCostPostingError(
          'LABOR_COST_ACCOUNT_MAPPING_MISSING',
          `An active ${missing} GL account mapping (transaction type ${LABOR_COST_TRANSACTION_TYPE}) is required to post labor cost`,
          { accountRole: missing, ...context },
        );
      }
      return {
        ...combination,
        debit_account_id: debitAccountId,
        credit_account_id: creditAccountId,
        burden_account_id:
          resolveMappedAccount(candidates, 'burden_applied', context) ?? creditAccountId,
      };
    });
  }

  private async insertLines(
    tx: LedgerExecutor,
    input: {
      organizationId: string;
      subsidiaryId: string;
      batchId: string;
      transactionId: string;
      baseCurrencyCode: string;
      description: string;
      granularity: 'summary' | 'detail';
      accountMap: unknown[];
    },
  ) {
    // Each costed entry yields a debit for its total cost and credits for its
    // labor and burden portions, so the pieces of one entry always balance.
    const pieces = sql`
      WITH costed AS (
        SELECT
          te.id, te.project_id, te.department_id, te.class_id, te.location_id,
          te.entry_date, te.total_cost,
          LEAST(GREATEST(COALESCE(te.burden_cost, 0), 0), te.total_cost) AS burden,
          m.debit_account_id, m.credit_account_id, m.burden_account_id
        FROM time_entries te
        JOIN jsonb_to_recordset(${JSON.stringify(input.accountMap)}::jsonb) AS m(
          direct boolean, department_id uuid, class_id uuid, location_id uuid,
          debit_account_id uuid, credit_account_id uuid, burden_account_id uuid
        )
          ON m.direct = (te.project_id IS NOT NULL)
         AND m.department_id IS NOT DISTINCT FROM te.department_id
         AND m.class_id IS NOT DISTINCT FROM te.class_id
         AND m.location_id IS NOT DISTINCT FROM te.location_id
        WHERE te.gl_posting_batch_id = ${input.batchId}::uuid
          AND te.organization_id = ${input.organizationId}
          AND te.total_cost > 0
      ),
      pieces AS (
        SELECT id, 1 AS side, debit_account_id AS account_id, project_id,
               department_id, class_id, location_id, total_cost AS amount
        FROM costed
        UNION ALL
        SELECT id, 2, credit_account_id, project_id,
               department_id, class_id, location_id, total_cost - burden
        FROM costed WHERE total_cost - burden > 0
        UNION ALL
        SELECT id, 3, burden_account_id, project_id,
               department_id, class_id, location_id, burden
        FROM costed WHERE burden > 0
      )
    `;
    const columns = sql`
      organization_id, transaction_id, line_number, account_id,
      class_id, department_id, location_id, subsidiary_id,
      debit_amount, credit_amount, currency_code, exchange_rate,
      base_debit_amount, base_credit_amount,
      description, reference_1, reference_2, project_id,
      source_event_type, source_event_id
    `;
    const fixed = sql`
      ${input.organizationId}::uuid, ${input.transactionId}::uuid
    `;

    if (input.granularity === 'detail') {
      await tx.execute(sql`
        ${pieces}
        INSERT INTO gl_transaction_lines (${columns})
        SELECT
          ${fixed}, ROW_NUMBER() OVER (ORDER BY id, side)::int, account_id,
          class_id, department_id, location_id, ${input.subsidiaryId}::uuid,
          CASE WHEN side = 1 THEN amount ELSE 0 END,
          CASE WHEN side = 1 THEN 0 ELSE amount END,
          ${input.baseCurrencyCode}::text, 1,
          CASE WHEN side = 1 THEN amount ELSE 0 END,
          CASE WHEN side = 1 THEN 0 ELSE amount END,
          ${input.description}::text, ${input.batchId}::text, id::text, project_id,
          ${LABOR_COST_SOURCE_EVENT}::text, ${input.batchId}::uuid
        FROM pieces
      `);
      return;
    }

    await tx.execute(sql`
      ${pieces},
      grouped AS (
        SELECT
          (side = 1) AS is_debit, account_id, project_id,
          department_id, class_id, location_id, SUM(amount) AS amount
        FROM pieces
        GROUP BY (side = 1), account_id, project_id, department_id, class_id, location_id
      )
      INSERT INTO gl_transaction_lines (${columns})
      SELECT
        ${fixed},
        ROW_NUMBER() OVER (
          ORDER BY is_debit DESC, account_id, project_id NULLS FIRST,
                   department_id NULLS FIRST, class_id NULLS FIRST, location_id NULLS FIRST
        )::int,
        account_id, class_id, department_id, location_id, ${input.subsidiaryId}::uuid,
        CASE WHEN is_debit THEN amount ELSE 0 END,
        CASE WHEN is_debit THEN 0 ELSE amount END,
        ${input.baseCurrencyCode}::text, 1,
        CASE WHEN is_debit THEN amount ELSE 0 END,
        CASE WHEN is_debit THEN 0 ELSE amount END,
        ${input.description}::text, ${input.batchId}::text, NULL, project_id,
        ${LABOR_COST_SOURCE_EVENT}::text, ${input.batchId}::uuid
      FROM grouped
    `);
  }

  /** Keep employee_project_assignments.actual_hours in step with posted time. */
  private async adjustAssignmentHours(
    tx: LedgerExecutor,
    organizationId: string,
    batchId: string,
    direction: 1 | -1,
  ) {
    await tx.execute(sql`
      UPDATE employee_project_assignments a
      SET actual_hours = a.actual_hours + (${direction}::int * posted.hours),
          updated_at = now()
      FROM (
        SELECT te.employee_id, te.project_id, SUM(te.hours) AS hours
        FROM time_entries te
        WHERE te.gl_posting_batch_id = ${batchId}::uuid
          AND te.organization_id = ${organizationId}
          AND te.project_id IS NOT NULL
        GROUP BY te.employee_id, te.project_id
      ) posted
      WHERE a.organization_id = ${organizationId}
        AND a.employee_id = posted.employee_id
        AND a.project_id = posted.project_id
    `);
  }

  /**
   * Reverse a posted batch: a reversing ledger entry is posted on
   * `reversalDate` and the time entries return to APPROVED so they can be
   * corrected and posted again. Refused once any entry has been invoiced.
   */
  async reverse(input: ReverseLaborCostInput) {
    return this.db.transaction(async (tx) => {
      const [batch] = await tx
        .select()
        .from(timeEntryBatches)
        .where(
          and(
            eq(timeEntryBatches.id, input.batchId),
            eq(timeEntryBatches.organizationId, input.organizationId),
          ),
        )
        .limit(1)
        .for('update');
      if (!batch || !batch.idempotencyKey) {
        throw new LaborCostPostingError(
          'LABOR_COST_BATCH_NOT_FOUND',
          'Labor-cost posting batch not found',
        );
      }
      if (batch.status === 'CANCELLED') {
        const reversal = batch.glTransactionId
          ? await tx
              .select()
              .from(glTransactions)
              .where(
                and(
                  eq(glTransactions.organizationId, input.organizationId),
                  eq(glTransactions.sourceEventType, 'gl_reversal'),
                  eq(glTransactions.sourceEventId, batch.glTransactionId),
                ),
              )
              .limit(1)
          : [];
        return { batch, reversal: reversal[0] ?? null, replayed: true };
      }
      if (batch.status !== 'POSTED') {
        throw new LaborCostPostingError(
          'LABOR_COST_BATCH_NOT_POSTED',
          `Only POSTED batches can be reversed; this one is ${batch.status}`,
        );
      }
      const invoiced = await tx.execute(sql`
        SELECT COUNT(*)::int AS count
        FROM time_entries
        WHERE gl_posting_batch_id = ${batch.id}::uuid AND invoiced_at IS NOT NULL
      `);
      const invoicedCount = (invoiced.rows[0] as { count: number }).count;
      if (invoicedCount > 0) {
        throw new LaborCostPostingError(
          'LABOR_COST_ENTRIES_INVOICED',
          `${invoicedCount} time entries in this batch have been invoiced; credit the invoice first`,
          { invoicedCount },
        );
      }

      const reversed = batch.glTransactionId
        ? await this.ledger.reverseInTransaction(tx, {
            organizationId: input.organizationId,
            transactionId: batch.glTransactionId,
            reversalDate: input.reversalDate,
            reason: input.reason,
            idempotencyKey: input.idempotencyKey,
            postedBy: input.postedBy,
          })
        : null;

      await this.adjustAssignmentHours(tx, input.organizationId, batch.id, -1);
      await tx.execute(sql`
        UPDATE time_entries
        SET status = 'APPROVED',
            posted_at = NULL,
            gl_transaction_id = NULL,
            gl_posting_batch_id = NULL,
            updated_at = now()
        WHERE gl_posting_batch_id = ${batch.id}::uuid
          AND organization_id = ${input.organizationId}
      `);
      const [cancelled] = await tx
        .update(timeEntryBatches)
        .set({
          status: 'CANCELLED',
          metadata: {
            ...((batch.metadata as Record<string, unknown> | null) ?? {}),
            reversalReason: input.reason,
            reversalDate: input.reversalDate,
            reversalTransactionId: reversed?.transaction.id ?? null,
          },
          updatedAt: new Date(),
        })
        .where(eq(timeEntryBatches.id, batch.id))
        .returning();
      return { batch: cancelled, reversal: reversed?.transaction ?? null, replayed: false };
    });
  }
}
