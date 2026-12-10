import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ContextualDatabase } from '../context';
import { currencies } from '../db/schema/currencies';
import { glTransactions } from '../db/schema/gl-transactions';
import {
  revenueRecognitionRuns,
  type RevenueRecognitionRun,
} from '../db/schema/revenue-recognition-runs';
import { subsidiaries } from '../db/schema/subsidiaries';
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
 * Recognizes subscription revenue for one subsidiary and period, and posts it.
 *
 * A run takes every scheduled revenue row of the subsidiary's subscriptions
 * whose service period has ended on or before the recognition date, marks it
 * recognized, and posts one ledger entry that debits deferred revenue and
 * credits revenue. Recognition and posting commit together or not at all.
 *
 * The work is set-based (no per-schedule round trips), so a run of tens of
 * thousands of schedules is a handful of statements.
 *
 * Accounts come from gl_account_mappings with transaction type `recognition`:
 *
 *   revenue            credit; falls back to the item's income account
 *   deferred_revenue   debit; falls back to a contract_liability mapping
 *
 * Mappings may be narrowed by subsidiary, item, department, class and location.
 */

export const SUBSCRIPTION_REVENUE_SOURCE_EVENT = 'subscription_revenue_recognition';

export type SubscriptionRevenueRecognitionErrorCode =
  | 'SUBSCRIPTION_REVENUE_IDEMPOTENCY_CONFLICT'
  | 'SUBSCRIPTION_REVENUE_ACCOUNT_MAPPING_MISSING'
  | 'SUBSCRIPTION_REVENUE_BASE_CURRENCY_MISSING'
  | 'SUBSCRIPTION_REVENUE_CONCURRENT_CONFLICT';

export class SubscriptionRevenueRecognitionError extends Error {
  constructor(
    public readonly code: SubscriptionRevenueRecognitionErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'SubscriptionRevenueRecognitionError';
  }
}

export interface SubscriptionRevenueRecognitionInput {
  organizationId: string;
  subsidiaryId: string;
  accountingPeriodId: string;
  /** Accounting date of the entry, YYYY-MM-DD; must fall inside the period. */
  recognitionDate: string;
  idempotencyKey: string;
  /** SHA-256 hex of the request, used to detect a reused key with different input. */
  requestHash: string;
  /**
   * summary: one line per account, department, class, location and currency.
   * detail:  one debit and one credit line per schedule, carrying the customer
   *          and performance obligation (the shape NetSuite ARM posts).
   */
  granularity?: 'summary' | 'detail';
  initiatedBy?: string;
  /** entities.id of the person posting, when known. */
  postedBy?: string | null;
}

export interface SubscriptionRevenueRecognitionPreview {
  scheduleCount: number;
  totalAmount: string;
  /** Scheduled rows with a negative amount; a run leaves these untouched. */
  negativeScheduleCount: number;
  /** Scheduled rows due by the date whose subscription has no subsidiary. */
  schedulesWithoutSubsidiary: number;
}

export interface SubscriptionRevenueRecognitionResult {
  run: RevenueRecognitionRun;
  transaction: GlTransactionRow | null;
  totals: LedgerEntryTotals | null;
  negativeScheduleCount: number;
  schedulesWithoutSubsidiary: number;
  replayed: boolean;
}

interface AccountCombination {
  item_id: string | null;
  department_id: string | null;
  class_id: string | null;
  location_id: string | null;
  item_income_account_id: string | null;
}

export class SubscriptionRevenueRecognitionRepository extends BaseRepository {
  private readonly ledger: GlLedgerRepository;

  constructor(db?: ContextualDatabase | NodePgDatabase<any>) {
    super(db);
    this.ledger = new GlLedgerRepository(db);
  }

  /** Rows a run on this date would consider, by eligibility. */
  private dueSchedules(input: Pick<SubscriptionRevenueRecognitionInput, 'organizationId' | 'recognitionDate'>) {
    return sql`
      FROM revenue_schedules rs
      JOIN performance_obligations po ON po.id = rs.performance_obligation_id
      JOIN subscriptions s ON s.id = po.subscription_id
      WHERE rs.organization_id = ${input.organizationId}
        AND s.organization_id = ${input.organizationId}
        AND rs.status = 'scheduled'
        AND rs.project_contract_version_id IS NULL
        AND rs.superseded_at IS NULL
        AND COALESCE(rs.period_end_date, rs.schedule_date) <= ${input.recognitionDate}::date
    `;
  }

  async preview(
    input: Pick<
      SubscriptionRevenueRecognitionInput,
      'organizationId' | 'subsidiaryId' | 'recognitionDate'
    >,
    executor: LedgerExecutor = this.db,
  ): Promise<SubscriptionRevenueRecognitionPreview> {
    const result = await executor.execute(sql`
      SELECT
        COUNT(*) FILTER (
          WHERE s.subsidiary_id = ${input.subsidiaryId} AND rs.scheduled_amount >= 0
        )::int AS schedule_count,
        COALESCE(SUM(rs.scheduled_amount) FILTER (
          WHERE s.subsidiary_id = ${input.subsidiaryId} AND rs.scheduled_amount >= 0
        ), 0)::numeric(14, 2)::text AS total_amount,
        COUNT(*) FILTER (
          WHERE s.subsidiary_id = ${input.subsidiaryId} AND rs.scheduled_amount < 0
        )::int AS negative_count,
        COUNT(*) FILTER (WHERE s.subsidiary_id IS NULL)::int AS no_subsidiary_count
      ${this.dueSchedules(input)}
    `);
    const row = result.rows[0] as {
      schedule_count: number;
      total_amount: string;
      negative_count: number;
      no_subsidiary_count: number;
    };
    return {
      scheduleCount: row.schedule_count,
      totalAmount: row.total_amount,
      negativeScheduleCount: row.negative_count,
      schedulesWithoutSubsidiary: row.no_subsidiary_count,
    };
  }

  private async findRunByKey(tx: LedgerExecutor, organizationId: string, idempotencyKey: string) {
    const [run] = await tx
      .select()
      .from(revenueRecognitionRuns)
      .where(
        and(
          eq(revenueRecognitionRuns.organizationId, organizationId),
          eq(revenueRecognitionRuns.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return run ?? null;
  }

  private async findRunTransaction(tx: LedgerExecutor, organizationId: string, runId: string) {
    const [transaction] = await tx
      .select()
      .from(glTransactions)
      .where(
        and(
          eq(glTransactions.organizationId, organizationId),
          eq(glTransactions.sourceEventType, SUBSCRIPTION_REVENUE_SOURCE_EVENT),
          eq(glTransactions.sourceEventId, runId),
        ),
      )
      .limit(1);
    return transaction ?? null;
  }

  async execute(
    input: SubscriptionRevenueRecognitionInput,
  ): Promise<SubscriptionRevenueRecognitionResult> {
    const granularity = input.granularity ?? 'summary';

    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.organizationId}:${input.idempotencyKey}:subscription-revenue-recognition`}, 0))`,
      );
      const existing = await this.findRunByKey(tx, input.organizationId, input.idempotencyKey);
      if (existing) {
        if (existing.requestHash !== input.requestHash) {
          throw new SubscriptionRevenueRecognitionError(
            'SUBSCRIPTION_REVENUE_IDEMPOTENCY_CONFLICT',
            'Idempotency key was already used with a different recognition request',
          );
        }
        return {
          run: existing,
          transaction: await this.findRunTransaction(tx, input.organizationId, existing.id),
          totals: null,
          negativeScheduleCount: 0,
          schedulesWithoutSubsidiary: 0,
          replayed: true,
        };
      }

      const period = await this.ledger.requireOpenPeriod(tx, {
        organizationId: input.organizationId,
        subsidiaryId: input.subsidiaryId,
        postingDate: input.recognitionDate,
        accountingPeriodId: input.accountingPeriodId,
      });
      const [baseCurrency] = await tx
        .select({ code: currencies.code })
        .from(subsidiaries)
        .innerJoin(currencies, eq(currencies.id, subsidiaries.baseCurrencyId))
        .where(
          and(
            eq(subsidiaries.id, input.subsidiaryId),
            eq(subsidiaries.organizationId, input.organizationId),
          ),
        )
        .limit(1);
      if (!baseCurrency) {
        throw new SubscriptionRevenueRecognitionError(
          'SUBSCRIPTION_REVENUE_BASE_CURRENCY_MISSING',
          'The subsidiary does not exist in this organization or has no base currency',
          { subsidiaryId: input.subsidiaryId },
        );
      }

      // Lock the eligible schedules and size the run before writing anything.
      const locked = await tx.execute(sql`
        SELECT
          COUNT(*)::int AS schedule_count,
          COALESCE(SUM(scheduled_amount), 0)::numeric(14, 2)::text AS total_amount
        FROM (
          SELECT rs.scheduled_amount
          ${this.dueSchedules(input)}
            AND s.subsidiary_id = ${input.subsidiaryId}
            AND rs.scheduled_amount >= 0
          FOR UPDATE OF rs
        ) due
      `);
      const sized = locked.rows[0] as { schedule_count: number; total_amount: string };
      const preview = await this.preview(input, tx);

      const runId = randomUUID();
      const [run] = await tx
        .insert(revenueRecognitionRuns)
        .values({
          id: runId,
          organizationId: input.organizationId,
          subsidiaryId: input.subsidiaryId,
          accountingPeriodId: period.id,
          idempotencyKey: input.idempotencyKey,
          requestHash: input.requestHash,
          recognitionDate: input.recognitionDate,
          scheduleCount: sized.schedule_count,
          totalRecognizedAmount: sized.total_amount,
          status: 'completed',
          selection: { scheduleIds: null },
          initiatedBy: input.initiatedBy,
        })
        .returning();

      if (sized.schedule_count === 0) {
        return {
          run,
          transaction: null,
          totals: null,
          negativeScheduleCount: preview.negativeScheduleCount,
          schedulesWithoutSubsidiary: preview.schedulesWithoutSubsidiary,
          replayed: false,
        };
      }

      const recognized = await tx.execute(sql`
        WITH due AS (
          SELECT rs.id
          ${this.dueSchedules(input)}
            AND s.subsidiary_id = ${input.subsidiaryId}
            AND rs.scheduled_amount >= 0
        ),
        updated AS (
          UPDATE revenue_schedules rs
          SET status = 'recognized',
              recognized_amount = rs.scheduled_amount,
              recognition_date = ${input.recognitionDate}::date,
              recognition_source = 'automatic',
              updated_at = now()
          FROM due
          WHERE rs.id = due.id
          RETURNING rs.id, rs.scheduled_amount
        ),
        items AS (
          INSERT INTO revenue_recognition_run_items (
            organization_id, recognition_run_id, revenue_schedule_id, recognized_amount
          )
          SELECT ${input.organizationId}::uuid, ${runId}::uuid, id, scheduled_amount
          FROM updated
          RETURNING 1
        )
        SELECT COUNT(*)::int AS item_count FROM items
      `);
      const itemCount = (recognized.rows[0] as { item_count: number }).item_count;
      if (itemCount !== sized.schedule_count) {
        throw new SubscriptionRevenueRecognitionError(
          'SUBSCRIPTION_REVENUE_CONCURRENT_CONFLICT',
          'The set of eligible schedules changed while the recognition run was executing',
        );
      }

      let transaction: GlTransactionRow | null = null;
      let totals: LedgerEntryTotals | null = null;

      if (Number(sized.total_amount) > 0) {
        const accountMap = await this.buildAccountMap(tx, input.organizationId, input.subsidiaryId, runId);
        const begun = await this.ledger.begin(tx, {
          organizationId: input.organizationId,
          subsidiaryId: input.subsidiaryId,
          postingDate: input.recognitionDate,
          accountingPeriodId: period.id,
          sourceEventType: SUBSCRIPTION_REVENUE_SOURCE_EVENT,
          sourceEventId: runId,
          idempotencyKey: input.idempotencyKey,
          transactionNumber: `SRR-${runId}`,
          description: `Subscription revenue recognition ${input.recognitionDate}`,
          baseCurrencyCode: baseCurrency.code,
          postedBy: input.postedBy,
        });
        await this.insertLines(tx, {
          organizationId: input.organizationId,
          subsidiaryId: input.subsidiaryId,
          runId,
          transactionId: begun.transaction.id,
          baseCurrencyCode: baseCurrency.code,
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

      // The revenue subledger rows that reports read, already tied to the entry.
      await tx.execute(sql`
        INSERT INTO revenue_journal_entries (
          organization_id, revenue_schedule_id, recognition_run_id, accounting_period_id,
          entry_date, deferred_revenue_amount, recognized_revenue_amount,
          journal_entry_reference, status
        )
        SELECT
          i.organization_id, i.revenue_schedule_id, i.recognition_run_id, ${period.id}::uuid,
          ${input.recognitionDate}::date, i.recognized_amount, i.recognized_amount,
          ${transaction?.id ?? null}::text, 'posted'
        FROM revenue_recognition_run_items i
        WHERE i.recognition_run_id = ${runId}::uuid
          AND i.organization_id = ${input.organizationId}
      `);

      return {
        run,
        transaction,
        totals,
        negativeScheduleCount: preview.negativeScheduleCount,
        schedulesWithoutSubsidiary: preview.schedulesWithoutSubsidiary,
        replayed: false,
      };
    });
  }

  /** Resolve deferred-revenue and revenue accounts for every item and dimension combination in the run. */
  private async buildAccountMap(
    tx: LedgerExecutor,
    organizationId: string,
    subsidiaryId: string,
    runId: string,
  ) {
    const combinations = await tx.execute(sql`
      SELECT DISTINCT
        po.item_id, s.department_id, s.class_id, s.location_id,
        it.income_account_id AS item_income_account_id
      FROM revenue_recognition_run_items i
      JOIN revenue_schedules rs ON rs.id = i.revenue_schedule_id
      JOIN performance_obligations po ON po.id = rs.performance_obligation_id
      JOIN subscriptions s ON s.id = po.subscription_id
      LEFT JOIN items it ON it.id = po.item_id AND it.organization_id = ${organizationId}
      WHERE i.recognition_run_id = ${runId}::uuid
        AND i.organization_id = ${organizationId}
        AND i.recognized_amount > 0
    `);
    const candidates = await loadGlAccountMappingCandidates(tx, organizationId, 'recognition', [
      'revenue',
      'deferred_revenue',
      'contract_liability',
    ]);
    return (combinations.rows as unknown as AccountCombination[]).map((combination) => {
      const context = {
        subsidiaryId,
        itemId: combination.item_id,
        departmentId: combination.department_id,
        classId: combination.class_id,
        locationId: combination.location_id,
      };
      const revenueAccountId =
        resolveMappedAccount(candidates, 'revenue', context) ?? combination.item_income_account_id;
      const deferredAccountId =
        resolveMappedAccount(candidates, 'deferred_revenue', context) ??
        resolveMappedAccount(candidates, 'contract_liability', context);
      const missing = !revenueAccountId ? 'revenue' : !deferredAccountId ? 'deferred_revenue' : null;
      if (missing) {
        throw new SubscriptionRevenueRecognitionError(
          'SUBSCRIPTION_REVENUE_ACCOUNT_MAPPING_MISSING',
          `An active ${missing} GL account mapping (transaction type recognition) is required to post subscription revenue`,
          { accountRole: missing, ...context },
        );
      }
      return {
        item_id: combination.item_id,
        department_id: combination.department_id,
        class_id: combination.class_id,
        location_id: combination.location_id,
        deferred_account_id: deferredAccountId,
        revenue_account_id: revenueAccountId,
      };
    });
  }

  private async insertLines(
    tx: LedgerExecutor,
    input: {
      organizationId: string;
      subsidiaryId: string;
      runId: string;
      transactionId: string;
      baseCurrencyCode: string;
      granularity: 'summary' | 'detail';
      accountMap: unknown[];
    },
  ) {
    // The base amount is rounded once per schedule and used on both sides, so
    // every schedule balances on its own and so does any grouping of them.
    const recognized = sql`
      WITH recognized AS (
        SELECT
          rs.id AS schedule_id, po.id AS obligation_id, s.entity_id AS customer_id,
          s.department_id, s.class_id, s.location_id,
          COALESCE(s.currency_code, ${input.baseCurrencyCode}::text) AS currency_code,
          CASE
            WHEN COALESCE(s.currency_code, ${input.baseCurrencyCode}::text) = ${input.baseCurrencyCode}::text THEN 1
            ELSE s.exchange_rate
          END AS exchange_rate,
          i.recognized_amount AS amount,
          m.deferred_account_id, m.revenue_account_id
        FROM revenue_recognition_run_items i
        JOIN revenue_schedules rs ON rs.id = i.revenue_schedule_id
        JOIN performance_obligations po ON po.id = rs.performance_obligation_id
        JOIN subscriptions s ON s.id = po.subscription_id
        JOIN jsonb_to_recordset(${JSON.stringify(input.accountMap)}::jsonb) AS m(
          item_id uuid, department_id uuid, class_id uuid, location_id uuid,
          deferred_account_id uuid, revenue_account_id uuid
        )
          ON m.item_id IS NOT DISTINCT FROM po.item_id
         AND m.department_id IS NOT DISTINCT FROM s.department_id
         AND m.class_id IS NOT DISTINCT FROM s.class_id
         AND m.location_id IS NOT DISTINCT FROM s.location_id
        WHERE i.recognition_run_id = ${input.runId}::uuid
          AND i.organization_id = ${input.organizationId}
          AND i.recognized_amount > 0
      ),
      pieces AS (
        SELECT r.*, ROUND(r.amount * r.exchange_rate, 2) AS base_amount, side.is_debit,
               CASE WHEN side.is_debit THEN r.deferred_account_id ELSE r.revenue_account_id END AS account_id
        FROM recognized r
        CROSS JOIN (VALUES (true), (false)) AS side(is_debit)
      )
    `;
    const columns = sql`
      organization_id, transaction_id, line_number, account_id,
      class_id, department_id, location_id, subsidiary_id,
      debit_amount, credit_amount, currency_code, exchange_rate,
      base_debit_amount, base_credit_amount,
      description, reference_1, reference_2,
      customer_id, performance_obligation_id,
      source_event_type, source_event_id
    `;
    const fixed = sql`${input.organizationId}::uuid, ${input.transactionId}::uuid`;

    if (input.granularity === 'detail') {
      await tx.execute(sql`
        ${recognized}
        INSERT INTO gl_transaction_lines (${columns})
        SELECT
          ${fixed}, ROW_NUMBER() OVER (ORDER BY schedule_id, is_debit DESC)::int, account_id,
          class_id, department_id, location_id, ${input.subsidiaryId}::uuid,
          CASE WHEN is_debit THEN amount ELSE 0 END,
          CASE WHEN is_debit THEN 0 ELSE amount END,
          currency_code, exchange_rate,
          CASE WHEN is_debit THEN base_amount ELSE 0 END,
          CASE WHEN is_debit THEN 0 ELSE base_amount END,
          CASE WHEN is_debit THEN 'Rev Rec Source' ELSE 'Rev Rec Destination' END,
          ${input.runId}::text, schedule_id::text,
          customer_id, obligation_id,
          ${SUBSCRIPTION_REVENUE_SOURCE_EVENT}::text, ${input.runId}::uuid
        FROM pieces
      `);
      return;
    }

    await tx.execute(sql`
      ${recognized},
      grouped AS (
        SELECT
          is_debit, account_id, department_id, class_id, location_id,
          currency_code, exchange_rate,
          SUM(amount) AS amount, SUM(base_amount) AS base_amount
        FROM pieces
        GROUP BY is_debit, account_id, department_id, class_id, location_id, currency_code, exchange_rate
      )
      INSERT INTO gl_transaction_lines (${columns})
      SELECT
        ${fixed},
        ROW_NUMBER() OVER (
          ORDER BY is_debit DESC, account_id, currency_code, exchange_rate,
                   department_id NULLS FIRST, class_id NULLS FIRST, location_id NULLS FIRST
        )::int,
        account_id, class_id, department_id, location_id, ${input.subsidiaryId}::uuid,
        CASE WHEN is_debit THEN amount ELSE 0 END,
        CASE WHEN is_debit THEN 0 ELSE amount END,
        currency_code, exchange_rate,
        CASE WHEN is_debit THEN base_amount ELSE 0 END,
        CASE WHEN is_debit THEN 0 ELSE base_amount END,
        CASE WHEN is_debit THEN 'Rev Rec Source' ELSE 'Rev Rec Destination' END,
        ${input.runId}::text, NULL,
        NULL, NULL,
        ${SUBSCRIPTION_REVENUE_SOURCE_EVENT}::text, ${input.runId}::uuid
      FROM grouped
    `);
  }
}
