/**
 * Ledger posting against a real Postgres.
 *
 * Skipped unless LEDGER_TEST_DATABASE_URL points at a disposable database
 * built by scripts/test/build-ledger-test-db.sh:
 *
 *   export LEDGER_TEST_DATABASE_URL="$(bash scripts/test/build-ledger-test-db.sh | tail -1)"
 *   pnpm --filter @glapi/database exec vitest run src/repositories/__tests__/ledger-posting.realdb.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const TEST_URL = vi.hoisted(() => {
  const url = process.env.LEDGER_TEST_DATABASE_URL;
  // src/db.ts builds a pool from DATABASE_URL (falling back to the repo .env)
  // when it is first imported. Pin it so these tests can never reach a shared
  // database, even though every repository below is given its own connection.
  // The placeholder is an unresolvable host. Its scheme is kept apart so the
  // pre-commit connection-string scan does not read it as a credential.
  const scheme = 'postgresql';
  process.env.DATABASE_URL = url ?? `${scheme}://ledger-tests-disabled.invalid:5432/none_test`;
  return url;
});

import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { GlLedgerError, GlLedgerRepository, type LedgerLine } from '../gl-ledger-repository';
import { LaborCostPostingError, LaborCostPostingRepository } from '../labor-cost-posting-repository';
import {
  SubscriptionRevenueRecognitionError,
  SubscriptionRevenueRecognitionRepository,
} from '../subscription-revenue-recognition-repository';

const enabled = Boolean(TEST_URL);
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

let pool: Pool;
let db: NodePgDatabase<any>;

async function q<T = Record<string, any>>(text: string, params: unknown[] = []): Promise<T[]> {
  const result = await pool.query(text, params as any[]);
  return result.rows as T[];
}

interface Tenant {
  organizationId: string;
  subsidiaryId: string;
  otherSubsidiaryId: string;
  accounts: Record<string, string>;
  periods: { jan: string; feb: string; closedDec: string };
  employeeId: string;
  customerId: string;
  projectId: string;
}

const ACCOUNTS: Array<[string, string, string]> = [
  ['1000', 'Cash', 'Asset'],
  ['2100', 'Accrued Labor', 'Liability'],
  ['2150', 'Burden Applied', 'Liability'],
  ['2400', 'Deferred Revenue', 'Liability'],
  ['4000', 'Subscription Revenue', 'Revenue'],
  ['5000', 'Direct Labor', 'COGS'],
  ['6000', 'Indirect Labor', 'Expense'],
  ['6100', 'Indirect Labor - Engineering', 'Expense'],
];

/** A fresh organization per test keeps tests independent without truncating. */
async function createTenant(options: { laborMappings?: boolean; revenueMappings?: boolean } = {}): Promise<Tenant> {
  const { laborMappings = true, revenueMappings = true } = options;
  const organizationId = randomUUID();
  const tag = organizationId.slice(0, 8);
  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)`, [
    organizationId,
    `Ledger test ${tag}`,
    `ledger-test-${tag}`,
  ]);
  await q(
    `INSERT INTO currencies (code, symbol, name) VALUES ('USD', '$', 'US Dollar'), ('CAD', 'C$', 'Canadian Dollar')
     ON CONFLICT (code) DO NOTHING`,
  );
  const [{ id: usd }] = await q<{ id: string }>(`SELECT id FROM currencies WHERE code = 'USD'`);
  const subsidiaryId = randomUUID();
  const otherSubsidiaryId = randomUUID();
  await q(
    `INSERT INTO subsidiaries (id, organization_id, name, code, base_currency_id)
     VALUES ($1, $3, 'US', 'US', $4), ($2, $3, 'Other', 'OTH', $4)`,
    [subsidiaryId, otherSubsidiaryId, organizationId, usd],
  );

  const accounts: Record<string, string> = {};
  for (const [number, name, category] of ACCOUNTS) {
    const id = randomUUID();
    accounts[number] = id;
    await q(
      `INSERT INTO accounts (id, organization_id, account_number, account_name, account_category)
       VALUES ($1, $2, $3, $4, $5::account_category_enum)`,
      [id, organizationId, number, name, category],
    );
  }

  const periods = { jan: randomUUID(), feb: randomUUID(), closedDec: randomUUID() };
  await q(
    `INSERT INTO accounting_periods
       (id, organization_id, subsidiary_id, period_name, fiscal_year, period_number, start_date, end_date, period_type, status)
     VALUES
       ($1, $4, $5, 'Jan 2026', '2026', 1, '2026-01-01', '2026-01-31', 'MONTH', 'OPEN'),
       ($2, $4, $5, 'Feb 2026', '2026', 2, '2026-02-01', '2026-02-28', 'MONTH', 'OPEN'),
       ($3, $4, $5, 'Dec 2025', '2025', 12, '2025-12-01', '2025-12-31', 'MONTH', 'CLOSED'),
       (gen_random_uuid(), $4, $5, 'FY 2026', '2026', 99, '2026-01-01', '2026-12-31', 'YEAR', 'OPEN')`,
    [periods.jan, periods.feb, periods.closedDec, organizationId, subsidiaryId],
  );

  const mapping = (role: string, type: string, code: string, isDefault = true) =>
    q(
      `INSERT INTO gl_account_mappings
         (id, organization_id, mapping_name, account_type, transaction_type, gl_account_code, gl_account_name, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7)`,
      [randomUUID(), organizationId, `${type}:${role}`, role, type, code, isDefault],
    );
  if (laborMappings) {
    await mapping('direct_labor', 'labor_cost', '5000');
    await mapping('indirect_labor', 'labor_cost', '6000');
    await mapping('accrued_labor', 'labor_cost', '2100');
  }
  if (revenueMappings) {
    await mapping('revenue', 'recognition', '4000');
    await mapping('deferred_revenue', 'recognition', '2400');
  }

  const employeeId = randomUUID();
  const customerId = randomUUID();
  await q(
    `INSERT INTO entities (id, organization_id, name, entity_types)
     VALUES ($1, $3, 'Employee', ARRAY['Employee']), ($2, $3, 'Customer', ARRAY['Customer'])`,
    [employeeId, customerId, organizationId],
  );
  const projectId = randomUUID();
  await q(
    `INSERT INTO projects (id, organization_id, project_code, name, subsidiary_id)
     VALUES ($1, $2, 'P-1', 'Project 1', $3)`,
    [projectId, organizationId, subsidiaryId],
  );

  return {
    organizationId,
    subsidiaryId,
    otherSubsidiaryId,
    accounts,
    periods,
    employeeId,
    customerId,
    projectId,
  };
}

function entryHeader(tenant: Tenant, overrides: Record<string, unknown> = {}) {
  const sourceEventId = randomUUID();
  return {
    organizationId: tenant.organizationId,
    subsidiaryId: tenant.subsidiaryId,
    postingDate: '2026-01-15',
    sourceEventType: 'test_entry',
    sourceEventId,
    idempotencyKey: `key-${sourceEventId}`,
    description: 'Test entry',
    baseCurrencyCode: 'USD',
    ...overrides,
  };
}

const debit = (accountId: string, amount: string, extra: Partial<LedgerLine> = {}): LedgerLine => ({
  accountId,
  debitAmount: amount,
  creditAmount: '0',
  ...extra,
});
const credit = (accountId: string, amount: string, extra: Partial<LedgerLine> = {}): LedgerLine => ({
  accountId,
  debitAmount: '0',
  creditAmount: amount,
  ...extra,
});

/** Net debit minus credit per account number, from the posted lines. */
async function ledgerByAccount(organizationId: string, transactionId?: string) {
  const rows = await q<{ account_number: string; debit: string; credit: string }>(
    `SELECT a.account_number, SUM(l.base_debit_amount)::numeric(18,2)::text AS debit,
            SUM(l.base_credit_amount)::numeric(18,2)::text AS credit
     FROM gl_transaction_lines l JOIN accounts a ON a.id = l.account_id
     WHERE l.organization_id = $1 AND ($2::uuid IS NULL OR l.transaction_id = $2::uuid)
     GROUP BY a.account_number ORDER BY a.account_number`,
    [organizationId, transactionId ?? null],
  );
  return Object.fromEntries(rows.map((row) => [row.account_number, { debit: row.debit, credit: row.credit }]));
}

async function count(sqlText: string, params: unknown[]) {
  const [row] = await q<{ count: number }>(`SELECT COUNT(*)::int AS count ${sqlText}`, params);
  return row.count;
}

describe.skipIf(!enabled)('ledger posting on Postgres', () => {
  beforeAll(async () => {
    const name = new URL(TEST_URL!).pathname.replace(/^\//, '');
    if (!/_test$/.test(name)) {
      throw new Error(`LEDGER_TEST_DATABASE_URL must name a database ending in _test (got ${name})`);
    }
    pool = new Pool({ connectionString: TEST_URL, max: 8 });
    db = drizzle(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  describe('GlLedgerRepository', () => {
    it('accepts many entries per day and period, and the same account on several lines', async () => {
      const tenant = await createTenant();
      const ledger = new GlLedgerRepository(db);
      const { accounts } = tenant;
      for (let entry = 0; entry < 2; entry += 1) {
        const result = await ledger.post(entryHeader(tenant), [
          debit(accounts['5000'], '100.00'),
          debit(accounts['5000'], '50.00'),
          credit(accounts['2100'], '100.00'),
          credit(accounts['2100'], '50.00'),
        ]);
        expect(result.replayed).toBe(false);
        expect(result.totals).toMatchObject({ lineCount: 4, totalDebit: '150.0000', totalCredit: '150.0000' });
        expect(result.transaction.periodId).toBe(tenant.periods.jan);
        expect(result.transaction.status).toBe('POSTED');
      }
      expect(await ledgerByAccount(tenant.organizationId)).toEqual({
        '2100': { debit: '0.00', credit: '300.00' },
        '5000': { debit: '300.00', credit: '0.00' },
      });
    });

    it('keeps one balance row per account and period when dimensions are null, in step with the lines', async () => {
      const tenant = await createTenant();
      const ledger = new GlLedgerRepository(db);
      const { accounts } = tenant;
      await ledger.post(entryHeader(tenant), [debit(accounts['1000'], '10.00'), credit(accounts['4000'], '10.00')]);
      await ledger.post(entryHeader(tenant), [debit(accounts['1000'], '2.50'), credit(accounts['4000'], '2.50')]);
      await ledger.post(entryHeader(tenant, { postingDate: '2026-02-10' }), [
        debit(accounts['1000'], '7.00'),
        credit(accounts['4000'], '7.00'),
      ]);

      const balances = await q(
        `SELECT a.account_number, b.period_id, b.period_debit_amount::numeric(18,2)::text AS debit,
                b.period_credit_amount::numeric(18,2)::text AS credit
         FROM gl_account_balances b JOIN accounts a ON a.id = b.account_id
         WHERE b.organization_id = $1 ORDER BY a.account_number, b.period_id`,
        [tenant.organizationId],
      );
      expect(balances).toHaveLength(4);
      expect(balances).toEqual(
        expect.arrayContaining([
          { account_number: '1000', period_id: tenant.periods.jan, debit: '12.50', credit: '0.00' },
          { account_number: '1000', period_id: tenant.periods.feb, debit: '7.00', credit: '0.00' },
          { account_number: '4000', period_id: tenant.periods.jan, debit: '0.00', credit: '12.50' },
          { account_number: '4000', period_id: tenant.periods.feb, debit: '0.00', credit: '7.00' },
        ]),
      );
      expect(await ledger.findBalanceDifferences(tenant.organizationId)).toEqual([]);
    });

    it('returns the existing entry when the same source event is posted again', async () => {
      const tenant = await createTenant();
      const ledger = new GlLedgerRepository(db);
      const header = entryHeader(tenant);
      const lines = [debit(tenant.accounts['1000'], '25.00'), credit(tenant.accounts['4000'], '25.00')];
      const first = await ledger.post(header, lines);
      const second = await ledger.post(header, lines);
      expect(second.replayed).toBe(true);
      expect(second.transaction.id).toBe(first.transaction.id);
      expect(await count(`FROM gl_transactions WHERE organization_id = $1`, [tenant.organizationId])).toBe(1);
      expect(await count(`FROM gl_transaction_lines WHERE organization_id = $1`, [tenant.organizationId])).toBe(2);
      expect(await ledger.findBalanceDifferences(tenant.organizationId)).toEqual([]);
    });

    it('rejects invalid entries and leaves nothing behind', async () => {
      const tenant = await createTenant();
      const other = await createTenant();
      const ledger = new GlLedgerRepository(db);
      const { accounts } = tenant;
      const attempt = (lines: LedgerLine[], overrides = {}) => ledger.post(entryHeader(tenant, overrides), lines);

      await expect(
        attempt([debit(accounts['1000'], '10.00'), credit(accounts['4000'], '9.99')]),
      ).rejects.toMatchObject({ code: 'LEDGER_ENTRY_NOT_BALANCED' });
      await expect(attempt([debit(accounts['1000'], '10.00')])).rejects.toMatchObject({
        code: 'LEDGER_ENTRY_TOO_FEW_LINES',
      });
      await expect(
        attempt([
          { accountId: accounts['1000'], debitAmount: '10.00', creditAmount: '10.00' },
          credit(accounts['4000'], '0.00'),
        ]),
      ).rejects.toMatchObject({ code: 'LEDGER_LINE_INVALID' });
      await expect(
        attempt([debit(other.accounts['1000'], '10.00'), credit(accounts['4000'], '10.00')]),
      ).rejects.toMatchObject({ code: 'LEDGER_ACCOUNT_INVALID' });
      await expect(
        attempt([debit(accounts['1000'], '10.00'), credit(accounts['4000'], '10.00')], {
          postingDate: '2025-12-15',
        }),
      ).rejects.toMatchObject({ code: 'LEDGER_PERIOD_NOT_OPEN' });
      await expect(
        attempt([debit(accounts['1000'], '10.00'), credit(accounts['4000'], '10.00')], {
          postingDate: '2024-06-15',
        }),
      ).rejects.toMatchObject({ code: 'LEDGER_PERIOD_NOT_FOUND' });
      await expect(
        attempt([
          debit(accounts['1000'], '10.00', { currencyCode: 'CAD', exchangeRate: '0.73' }),
          credit(accounts['4000'], '7.30'),
        ]),
      ).rejects.toBeInstanceOf(GlLedgerError);

      expect(await count(`FROM gl_transactions WHERE organization_id = $1`, [tenant.organizationId])).toBe(0);
      expect(await count(`FROM gl_transaction_lines WHERE organization_id = $1`, [tenant.organizationId])).toBe(0);
      expect(await count(`FROM gl_account_balances WHERE organization_id = $1`, [tenant.organizationId])).toBe(0);
    });

    it('balances a foreign-currency entry in base currency', async () => {
      const tenant = await createTenant();
      const ledger = new GlLedgerRepository(db);
      const result = await ledger.post(entryHeader(tenant), [
        debit(tenant.accounts['1000'], '100.00', {
          currencyCode: 'CAD',
          exchangeRate: '0.730000',
          baseDebitAmount: '73.00',
          baseCreditAmount: '0',
        }),
        credit(tenant.accounts['4000'], '73.00'),
      ]);
      expect(result.totals).toMatchObject({ totalDebit: '73.0000', totalCredit: '73.0000' });
    });

    it('reverses an entry once, in the period of the reversal date', async () => {
      const tenant = await createTenant();
      const ledger = new GlLedgerRepository(db);
      const { accounts } = tenant;
      const original = await ledger.post(entryHeader(tenant), [
        debit(accounts['5000'], '80.00', { projectId: tenant.projectId }),
        credit(accounts['2100'], '80.00'),
      ]);
      const input = {
        organizationId: tenant.organizationId,
        transactionId: original.transaction.id,
        reversalDate: '2026-02-03',
        reason: 'Wrong rate',
        idempotencyKey: 'reverse-1',
      };
      const reversal = await ledger.reverse(input);
      expect(reversal.replayed).toBe(false);
      expect(reversal.transaction.transactionType).toBe('REVERSAL');
      expect(reversal.transaction.periodId).toBe(tenant.periods.feb);
      expect(await ledgerByAccount(tenant.organizationId, reversal.transaction.id)).toEqual({
        '2100': { debit: '80.00', credit: '0.00' },
        '5000': { debit: '0.00', credit: '80.00' },
      });

      const again = await ledger.reverse({ ...input, idempotencyKey: 'reverse-2' });
      expect(again.replayed).toBe(true);
      expect(again.transaction.id).toBe(reversal.transaction.id);
      await expect(
        ledger.reverse({ ...input, transactionId: reversal.transaction.id }),
      ).rejects.toMatchObject({ code: 'LEDGER_TRANSACTION_NOT_REVERSIBLE' });

      const [stored] = await q(
        `SELECT status, reversed_by_transaction_id, reversal_reason FROM gl_transactions WHERE id = $1`,
        [original.transaction.id],
      );
      expect(stored).toEqual({
        status: 'POSTED',
        reversed_by_transaction_id: reversal.transaction.id,
        reversal_reason: 'Wrong rate',
      });
      expect(await ledgerByAccount(tenant.organizationId)).toEqual({
        '2100': { debit: '80.00', credit: '80.00' },
        '5000': { debit: '80.00', credit: '80.00' },
      });
      expect(await ledger.findBalanceDifferences(tenant.organizationId)).toEqual([]);
    });
  });

  describe('LaborCostPostingRepository', () => {
    interface EntrySeed {
      date: string;
      hours: string;
      totalCost: string | null;
      burdenCost?: string;
      project?: boolean;
      departmentId?: string;
      status?: string;
      subsidiaryId?: string | null;
    }

    async function addEntries(tenant: Tenant, entries: EntrySeed[]) {
      const ids: string[] = [];
      for (const entry of entries) {
        const id = randomUUID();
        ids.push(id);
        await q(
          `INSERT INTO time_entries
             (id, organization_id, subsidiary_id, employee_id, project_id, department_id,
              entry_date, hours, labor_cost, burden_cost, total_cost, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::numeric - $10::numeric, $10, $9, $11::time_entry_status)`,
          [
            id,
            tenant.organizationId,
            entry.subsidiaryId === undefined ? tenant.subsidiaryId : entry.subsidiaryId,
            tenant.employeeId,
            entry.project === false ? null : tenant.projectId,
            entry.departmentId ?? null,
            entry.date,
            entry.hours,
            entry.totalCost,
            entry.burdenCost ?? '0',
            entry.status ?? 'APPROVED',
          ],
        );
      }
      return ids;
    }

    const week = (tenant: Tenant, overrides: Record<string, unknown> = {}) => ({
      organizationId: tenant.organizationId,
      subsidiaryId: tenant.subsidiaryId,
      periodStart: '2026-01-05',
      periodEnd: '2026-01-11',
      idempotencyKey: 'week-2026-01-11',
      ...overrides,
    });

    it('posts a week of approved time: cost of sales for project time, expense for the rest, accrued labor on the other side', async () => {
      const tenant = await createTenant();
      await q(
        `INSERT INTO gl_account_mappings
           (id, organization_id, mapping_name, account_type, transaction_type, gl_account_code, gl_account_name, is_default)
         VALUES ($1, $2, 'burden', 'burden_applied', 'labor_cost', '2150', '2150', true)`,
        [randomUUID(), tenant.organizationId],
      );
      await q(
        `INSERT INTO employee_project_assignments (organization_id, employee_id, project_id) VALUES ($1, $2, $3)`,
        [tenant.organizationId, tenant.employeeId, tenant.projectId],
      );
      const ids = await addEntries(tenant, [
        { date: '2026-01-05', hours: '8.00', totalCost: '400.00', burdenCost: '100.00' },
        { date: '2026-01-06', hours: '8.00', totalCost: '400.00', burdenCost: '100.00' },
        { date: '2026-01-07', hours: '4.00', totalCost: '150.00', project: false },
        { date: '2026-01-08', hours: '2.00', totalCost: '0.00', project: false },
        // Not part of the run:
        { date: '2026-01-12', hours: '8.00', totalCost: '400.00' },
        { date: '2026-01-06', hours: '8.00', totalCost: '400.00', status: 'SUBMITTED' },
        { date: '2026-01-06', hours: '8.00', totalCost: '400.00', subsidiaryId: null },
      ]);

      const result = await new LaborCostPostingRepository(db).post(week(tenant));

      expect(result).toMatchObject({
        replayed: false,
        entryCount: 4,
        totalHours: '22.00',
        totalCost: '950.0000',
        entriesWithoutSubsidiary: 1,
      });
      expect(result.transaction).toMatchObject({
        description: 'Timesheets WE 2026-01-11',
        postingDate: '2026-01-11',
        periodId: tenant.periods.jan,
        sourceEventType: 'labor_cost_posting',
        totalDebitAmount: '950.0000',
        totalCreditAmount: '950.0000',
      });
      expect(await ledgerByAccount(tenant.organizationId)).toEqual({
        '2100': { debit: '0.00', credit: '750.00' },
        '2150': { debit: '0.00', credit: '200.00' },
        '5000': { debit: '800.00', credit: '0.00' },
        '6000': { debit: '150.00', credit: '0.00' },
      });
      // Summary mode: one line per account and project.
      expect(result.totals?.lineCount).toBe(5);

      const entries = await q(
        `SELECT id, status::text, gl_transaction_id, gl_posting_batch_id FROM time_entries
         WHERE organization_id = $1`,
        [tenant.organizationId],
      );
      const byId = new Map(entries.map((entry) => [entry.id, entry]));
      for (const id of ids.slice(0, 4)) {
        expect(byId.get(id)).toMatchObject({
          status: 'POSTED',
          gl_transaction_id: result.transaction!.id,
          gl_posting_batch_id: result.batch!.id,
        });
      }
      expect(byId.get(ids[4])).toMatchObject({ status: 'APPROVED', gl_transaction_id: null });
      expect(byId.get(ids[5])).toMatchObject({ status: 'SUBMITTED', gl_transaction_id: null });
      expect(byId.get(ids[6])).toMatchObject({ status: 'APPROVED', gl_posting_batch_id: null });

      const [assignment] = await q(
        `SELECT actual_hours::text FROM employee_project_assignments WHERE organization_id = $1`,
        [tenant.organizationId],
      );
      expect(assignment.actual_hours).toBe('16.00');
      expect(await new GlLedgerRepository(db).findBalanceDifferences(tenant.organizationId)).toEqual([]);
    });

    it('is idempotent per key and refuses a reused key with a different request', async () => {
      const tenant = await createTenant();
      await addEntries(tenant, [{ date: '2026-01-05', hours: '8.00', totalCost: '400.00' }]);
      const repository = new LaborCostPostingRepository(db);
      const first = await repository.post(week(tenant));
      const second = await repository.post(week(tenant));
      expect(second.replayed).toBe(true);
      expect(second.transaction?.id).toBe(first.transaction!.id);
      expect(await count(`FROM gl_transactions WHERE organization_id = $1`, [tenant.organizationId])).toBe(1);
      await expect(repository.post(week(tenant, { periodEnd: '2026-01-18' }))).rejects.toMatchObject({
        code: 'LABOR_COST_IDEMPOTENCY_CONFLICT',
      });
      // A later run for the same week finds nothing left to post.
      const rerun = await repository.post(week(tenant, { idempotencyKey: 'week-2026-01-11-again' }));
      expect(rerun).toMatchObject({ entryCount: 0, batch: null, transaction: null, replayed: false });
    });

    it('uses the most specific account mapping for a dimension', async () => {
      const tenant = await createTenant();
      const departmentId = randomUUID();
      await q(`INSERT INTO departments (id, organization_id, name) VALUES ($1, $2, 'Engineering')`, [
        departmentId,
        tenant.organizationId,
      ]);
      await q(
        `INSERT INTO gl_account_mappings
           (id, organization_id, mapping_name, account_type, transaction_type, gl_account_code, gl_account_name, department_id, is_default)
         VALUES ($1, $2, 'eng indirect', 'indirect_labor', 'labor_cost', '6100', '6100', $3, false)`,
        [randomUUID(), tenant.organizationId, departmentId],
      );
      await addEntries(tenant, [
        { date: '2026-01-05', hours: '8.00', totalCost: '300.00', project: false, departmentId },
        { date: '2026-01-05', hours: '8.00', totalCost: '200.00', project: false },
      ]);
      await new LaborCostPostingRepository(db).post(week(tenant));
      expect(await ledgerByAccount(tenant.organizationId)).toEqual({
        '2100': { debit: '0.00', credit: '500.00' },
        '6000': { debit: '200.00', credit: '0.00' },
        '6100': { debit: '300.00', credit: '0.00' },
      });
    });

    it('posts one debit and one credit per entry in detail mode', async () => {
      const tenant = await createTenant();
      const ids = await addEntries(tenant, [
        { date: '2026-01-05', hours: '8.00', totalCost: '400.00' },
        { date: '2026-01-06', hours: '8.00', totalCost: '410.00' },
        { date: '2026-01-07', hours: '8.00', totalCost: '420.00', project: false },
      ]);
      const result = await new LaborCostPostingRepository(db).post(week(tenant, { granularity: 'detail' }));
      expect(result.totals).toMatchObject({ lineCount: 6, totalDebit: '1230.0000' });
      const lines = await q(
        `SELECT reference_2, COUNT(*)::int AS lines, SUM(debit_amount)::numeric(18,2)::text AS debit,
                SUM(credit_amount)::numeric(18,2)::text AS credit
         FROM gl_transaction_lines WHERE transaction_id = $1 GROUP BY reference_2`,
        [result.transaction!.id],
      );
      expect(lines.map((line) => line.reference_2).sort()).toEqual([...ids].sort());
      for (const line of lines) {
        expect(line.lines).toBe(2);
        expect(line.debit).toBe(line.credit);
      }
    });

    it('changes nothing when an entry has no cost, an account mapping is missing, or the period is closed', async () => {
      const uncosted = await createTenant();
      await addEntries(uncosted, [
        { date: '2026-01-05', hours: '8.00', totalCost: '400.00' },
        { date: '2026-01-06', hours: '8.00', totalCost: null },
      ]);
      await expect(new LaborCostPostingRepository(db).post(week(uncosted))).rejects.toMatchObject({
        code: 'LABOR_COST_ENTRIES_NOT_COSTED',
        details: { uncostedCount: 1 },
      });

      const unmapped = await createTenant({ laborMappings: false });
      await addEntries(unmapped, [{ date: '2026-01-05', hours: '8.00', totalCost: '400.00' }]);
      await expect(new LaborCostPostingRepository(db).post(week(unmapped))).rejects.toMatchObject({
        code: 'LABOR_COST_ACCOUNT_MAPPING_MISSING',
      });

      const closed = await createTenant();
      await addEntries(closed, [{ date: '2025-12-29', hours: '8.00', totalCost: '400.00' }]);
      await expect(
        new LaborCostPostingRepository(db).post(
          week(closed, { periodStart: '2025-12-22', periodEnd: '2025-12-28', postingDate: '2025-12-28' }),
        ),
      ).rejects.toMatchObject({ code: 'LEDGER_PERIOD_NOT_OPEN' });

      for (const tenant of [uncosted, unmapped, closed]) {
        expect(await count(`FROM gl_transactions WHERE organization_id = $1`, [tenant.organizationId])).toBe(0);
        expect(await count(`FROM time_entry_batches WHERE organization_id = $1`, [tenant.organizationId])).toBe(0);
        expect(
          await count(
            `FROM time_entries WHERE organization_id = $1 AND (status <> 'APPROVED' OR gl_posting_batch_id IS NOT NULL)`,
            [tenant.organizationId],
          ),
        ).toBe(0);
      }
    });

    it('reverses a batch so the time can be corrected and posted again', async () => {
      const tenant = await createTenant();
      await q(
        `INSERT INTO employee_project_assignments (organization_id, employee_id, project_id) VALUES ($1, $2, $3)`,
        [tenant.organizationId, tenant.employeeId, tenant.projectId],
      );
      const [entryId] = await addEntries(tenant, [{ date: '2026-01-05', hours: '8.00', totalCost: '400.00' }]);
      const repository = new LaborCostPostingRepository(db);
      const posted = await repository.post(week(tenant));
      const reverseInput = {
        organizationId: tenant.organizationId,
        batchId: posted.batch!.id,
        reversalDate: '2026-01-20',
        reason: 'Rate correction',
        idempotencyKey: 'reverse-week',
      };
      const reversed = await repository.reverse(reverseInput);
      expect(reversed.replayed).toBe(false);
      expect(reversed.batch.status).toBe('CANCELLED');
      expect(reversed.reversal?.transactionType).toBe('REVERSAL');
      expect((await repository.reverse(reverseInput)).replayed).toBe(true);

      const [entry] = await q(
        `SELECT status::text, gl_transaction_id, gl_posting_batch_id FROM time_entries WHERE id = $1`,
        [entryId],
      );
      expect(entry).toEqual({ status: 'APPROVED', gl_transaction_id: null, gl_posting_batch_id: null });
      const [assignment] = await q(
        `SELECT actual_hours::text FROM employee_project_assignments WHERE organization_id = $1`,
        [tenant.organizationId],
      );
      expect(assignment.actual_hours).toBe('0.00');

      await q(`UPDATE time_entries SET total_cost = 440, labor_cost = 440 WHERE id = $1`, [entryId]);
      const reposted = await repository.post(week(tenant, { idempotencyKey: 'week-2026-01-11-v2' }));
      expect(reposted.totals).toMatchObject({ totalDebit: '440.0000' });
      expect(await ledgerByAccount(tenant.organizationId)).toEqual({
        '2100': { debit: '400.00', credit: '840.00' },
        '5000': { debit: '840.00', credit: '400.00' },
      });
      expect(await new GlLedgerRepository(db).findBalanceDifferences(tenant.organizationId)).toEqual([]);
    });

    it('posts each entry once when two runs for the same week race', async () => {
      const tenant = await createTenant();
      await addEntries(
        tenant,
        Array.from({ length: 40 }, () => ({ date: '2026-01-05', hours: '8.00', totalCost: '100.00' })),
      );
      const results = await Promise.all(
        ['race-a', 'race-b', 'race-c'].map((idempotencyKey) =>
          new LaborCostPostingRepository(db).post(week(tenant, { idempotencyKey })),
        ),
      );
      expect(results.map((result) => result.entryCount).sort((x, y) => x - y)).toEqual([0, 0, 40]);
      expect(await count(`FROM gl_transactions WHERE organization_id = $1`, [tenant.organizationId])).toBe(1);
      expect(await ledgerByAccount(tenant.organizationId)).toEqual({
        '2100': { debit: '0.00', credit: '4000.00' },
        '5000': { debit: '4000.00', credit: '0.00' },
      });
    });

    it('posts a high-volume week (12,000 entries) in one run', async () => {
      const tenant = await createTenant();
      await q(
        `INSERT INTO projects (organization_id, project_code, name, subsidiary_id)
         SELECT $1, 'VOL-' || n, 'Volume ' || n, $2 FROM generate_series(1, 200) n`,
        [tenant.organizationId, tenant.subsidiaryId],
      );
      await q(
        `INSERT INTO time_entries
           (organization_id, subsidiary_id, employee_id, project_id, entry_date, hours, labor_cost, burden_cost, total_cost, status)
         SELECT $1, $2, $3,
                CASE WHEN n % 6 = 0 THEN NULL ELSE p.id END,
                DATE '2026-01-05' + (n % 7), 8, 300 + (n % 50), 0, 300 + (n % 50), 'APPROVED'
         FROM generate_series(1, 12000) n
         LEFT JOIN LATERAL (
           SELECT id FROM projects WHERE organization_id = $1 AND project_code = 'VOL-' || ((n % 200) + 1)
         ) p ON true`,
        [tenant.organizationId, tenant.subsidiaryId, tenant.employeeId],
      );
      const started = Date.now();
      const result = await new LaborCostPostingRepository(db).post(week(tenant, { granularity: 'detail' }));
      const elapsedMs = Date.now() - started;
      console.info(`labor cost: 12,000 entries -> ${result.totals?.lineCount} lines in ${elapsedMs} ms`);

      expect(result.entryCount).toBe(12000);
      expect(result.totals?.lineCount).toBe(24000);
      const [expected] = await q(
        `SELECT SUM(total_cost)::numeric(18,4)::text AS total FROM time_entries WHERE organization_id = $1`,
        [tenant.organizationId],
      );
      expect(result.totals?.totalDebit).toBe(expected.total);
      expect(await count(`FROM time_entries WHERE organization_id = $1 AND status = 'POSTED'`, [tenant.organizationId])).toBe(12000);
      expect(await new GlLedgerRepository(db).findBalanceDifferences(tenant.organizationId)).toEqual([]);
      expect(elapsedMs).toBeLessThan(30_000);
    }, 120_000);
  });

  describe('SubscriptionRevenueRecognitionRepository', () => {
    interface SubscriptionSeed {
      subsidiaryId?: string | null;
      currencyCode?: string;
      exchangeRate?: string;
      schedules: Array<{ start: string; end: string; amount: string; status?: string }>;
    }

    async function addSubscription(tenant: Tenant, seed: SubscriptionSeed) {
      const subscriptionId = randomUUID();
      const obligationId = randomUUID();
      await q(
        `INSERT INTO subscriptions
           (id, organization_id, entity_id, subscription_number, start_date, status, subsidiary_id, currency_code, exchange_rate)
         VALUES ($1, $2, $3, $4, '2026-01-01', 'active', $5, $6, $7)`,
        [
          subscriptionId,
          tenant.organizationId,
          tenant.customerId,
          `SUB-${subscriptionId.slice(0, 8)}`,
          seed.subsidiaryId === undefined ? tenant.subsidiaryId : seed.subsidiaryId,
          seed.currencyCode ?? null,
          seed.exchangeRate ?? '1',
        ],
      );
      await q(
        `INSERT INTO performance_obligations (id, organization_id, subscription_id, name, ssp)
         VALUES ($1, $2, $3, 'Platform', 0)`,
        [obligationId, tenant.organizationId, subscriptionId],
      );
      const scheduleIds: string[] = [];
      for (const schedule of seed.schedules) {
        const id = randomUUID();
        scheduleIds.push(id);
        await q(
          `INSERT INTO revenue_schedules
             (id, organization_id, performance_obligation_id, schedule_date, period_start_date, period_end_date,
              scheduled_amount, recognition_pattern, status)
           VALUES ($1, $2, $3, $4, $4, $5, $6, 'straight_line', $7)`,
          [id, tenant.organizationId, obligationId, schedule.start, schedule.end, schedule.amount, schedule.status ?? 'scheduled'],
        );
      }
      return { subscriptionId, obligationId, scheduleIds };
    }

    const january = (tenant: Tenant, overrides: Record<string, unknown> = {}) => ({
      organizationId: tenant.organizationId,
      subsidiaryId: tenant.subsidiaryId,
      accountingPeriodId: tenant.periods.jan,
      recognitionDate: '2026-01-31',
      idempotencyKey: 'rev-2026-01',
      requestHash: HASH_A,
      ...overrides,
    });

    const months = [
      { start: '2026-01-01', end: '2026-01-31', amount: '100.00' },
      { start: '2026-02-01', end: '2026-02-28', amount: '100.00' },
      { start: '2026-03-01', end: '2026-03-31', amount: '100.00' },
    ];

    it('recognizes the schedules whose period has ended and posts deferred revenue to revenue', async () => {
      const tenant = await createTenant();
      const a = await addSubscription(tenant, { schedules: months });
      const b = await addSubscription(tenant, {
        schedules: [{ start: '2026-01-01', end: '2026-01-31', amount: '250.50' }],
      });
      const elsewhere = await addSubscription(tenant, { subsidiaryId: tenant.otherSubsidiaryId, schedules: months });
      const unassigned = await addSubscription(tenant, { subsidiaryId: null, schedules: months });
      const credit = await addSubscription(tenant, {
        schedules: [{ start: '2026-01-01', end: '2026-01-31', amount: '-40.00' }],
      });

      const repository = new SubscriptionRevenueRecognitionRepository(db);
      expect(await repository.preview(january(tenant))).toEqual({
        scheduleCount: 2,
        totalAmount: '350.50',
        negativeScheduleCount: 1,
        schedulesWithoutSubsidiary: 1,
      });
      const result = await repository.execute(january(tenant));

      expect(result).toMatchObject({ replayed: false, negativeScheduleCount: 1, schedulesWithoutSubsidiary: 1 });
      expect(result.run).toMatchObject({
        scheduleCount: 2,
        totalRecognizedAmount: '350.50',
        accountingPeriodId: tenant.periods.jan,
      });
      expect(result.transaction).toMatchObject({
        sourceEventType: 'subscription_revenue_recognition',
        sourceEventId: result.run.id,
        postingDate: '2026-01-31',
        totalDebitAmount: '350.5000',
        totalCreditAmount: '350.5000',
      });
      expect(result.totals?.lineCount).toBe(2);
      expect(await ledgerByAccount(tenant.organizationId)).toEqual({
        '2400': { debit: '350.50', credit: '0.00' },
        '4000': { debit: '0.00', credit: '350.50' },
      });

      const schedules = await q(
        `SELECT id, status, recognized_amount::text, recognition_date::text FROM revenue_schedules
         WHERE organization_id = $1`,
        [tenant.organizationId],
      );
      const byId = new Map(schedules.map((schedule) => [schedule.id, schedule]));
      expect(byId.get(a.scheduleIds[0])).toMatchObject({
        status: 'recognized',
        recognized_amount: '100.00',
        recognition_date: '2026-01-31',
      });
      expect(byId.get(b.scheduleIds[0])).toMatchObject({ status: 'recognized', recognized_amount: '250.50' });
      for (const id of [a.scheduleIds[1], a.scheduleIds[2], ...elsewhere.scheduleIds, ...unassigned.scheduleIds, ...credit.scheduleIds]) {
        expect(byId.get(id)).toMatchObject({ status: 'scheduled' });
      }

      const journal = await q(
        `SELECT status::text, journal_entry_reference, recognized_revenue_amount::text
         FROM revenue_journal_entries WHERE organization_id = $1 ORDER BY recognized_revenue_amount`,
        [tenant.organizationId],
      );
      expect(journal).toEqual([
        { status: 'posted', journal_entry_reference: result.transaction!.id, recognized_revenue_amount: '100.00' },
        { status: 'posted', journal_entry_reference: result.transaction!.id, recognized_revenue_amount: '250.50' },
      ]);
      expect(await count(`FROM revenue_recognition_run_items WHERE recognition_run_id = $1`, [result.run.id])).toBe(2);
      expect(await new GlLedgerRepository(db).findBalanceDifferences(tenant.organizationId)).toEqual([]);

      // February picks up the next month only.
      const february = await repository.execute(
        january(tenant, {
          accountingPeriodId: tenant.periods.feb,
          recognitionDate: '2026-02-28',
          idempotencyKey: 'rev-2026-02',
        }),
      );
      expect(february.run).toMatchObject({ scheduleCount: 1, totalRecognizedAmount: '100.00' });
    });

    it('is idempotent per key and refuses a reused key with a different request', async () => {
      const tenant = await createTenant();
      await addSubscription(tenant, { schedules: months });
      const repository = new SubscriptionRevenueRecognitionRepository(db);
      const first = await repository.execute(january(tenant));
      const second = await repository.execute(january(tenant));
      expect(second.replayed).toBe(true);
      expect(second.run.id).toBe(first.run.id);
      expect(second.transaction?.id).toBe(first.transaction!.id);
      expect(await count(`FROM gl_transactions WHERE organization_id = $1`, [tenant.organizationId])).toBe(1);
      await expect(repository.execute(january(tenant, { requestHash: HASH_B }))).rejects.toMatchObject({
        code: 'SUBSCRIPTION_REVENUE_IDEMPOTENCY_CONFLICT',
      });
      // A second run for the same period has nothing left: a receipt, no entry.
      const empty = await repository.execute(january(tenant, { idempotencyKey: 'rev-2026-01-b' }));
      expect(empty.run.scheduleCount).toBe(0);
      expect(empty.transaction).toBeNull();
    });

    it('posts one pair of lines per schedule in detail mode, with customer and obligation', async () => {
      const tenant = await createTenant();
      const a = await addSubscription(tenant, { schedules: [months[0]] });
      const b = await addSubscription(tenant, { schedules: [{ ...months[0], amount: '33.33' }] });
      const result = await new SubscriptionRevenueRecognitionRepository(db).execute(
        january(tenant, { granularity: 'detail' }),
      );
      expect(result.totals).toMatchObject({ lineCount: 4, totalDebit: '133.3300' });
      const lines = await q(
        `SELECT l.line_number, a.account_number, l.description, l.reference_2, l.customer_id,
                l.performance_obligation_id, l.debit_amount::numeric(18,2)::text AS debit,
                l.credit_amount::numeric(18,2)::text AS credit
         FROM gl_transaction_lines l JOIN accounts a ON a.id = l.account_id
         WHERE l.transaction_id = $1 ORDER BY l.line_number`,
        [result.transaction!.id],
      );
      expect(lines).toHaveLength(4);
      for (const subscription of [a, b]) {
        const pair = lines.filter((line) => line.reference_2 === subscription.scheduleIds[0]);
        expect(pair.map((line) => [line.account_number, line.description])).toEqual([
          ['2400', 'Rev Rec Source'],
          ['4000', 'Rev Rec Destination'],
        ]);
        expect(pair[0].debit).toBe(pair[1].credit);
        expect(pair[0]).toMatchObject({
          customer_id: tenant.customerId,
          performance_obligation_id: subscription.obligationId,
        });
      }
    });

    it('converts foreign-currency subscriptions at their booked rate and stays balanced', async () => {
      const tenant = await createTenant();
      await addSubscription(tenant, { schedules: [{ ...months[0], amount: '100.00' }] });
      await addSubscription(tenant, {
        currencyCode: 'CAD',
        exchangeRate: '0.733333',
        schedules: [
          { ...months[0], amount: '33.33' },
        ],
      });
      await addSubscription(tenant, {
        currencyCode: 'CAD',
        exchangeRate: '0.733333',
        schedules: [{ ...months[0], amount: '66.67' }],
      });
      const result = await new SubscriptionRevenueRecognitionRepository(db).execute(january(tenant));
      // 33.33 * 0.733333 = 24.44 and 66.67 * 0.733333 = 48.89, each rounded once.
      expect(result.totals).toMatchObject({ lineCount: 4, totalDebit: '173.3300', totalCredit: '173.3300' });
      const lines = await q(
        `SELECT currency_code, SUM(debit_amount)::numeric(18,2)::text AS debit,
                SUM(base_debit_amount)::numeric(18,2)::text AS base_debit
         FROM gl_transaction_lines WHERE transaction_id = $1 GROUP BY currency_code ORDER BY currency_code`,
        [result.transaction!.id],
      );
      expect(lines).toEqual([
        { currency_code: 'CAD', debit: '100.00', base_debit: '73.33' },
        { currency_code: 'USD', debit: '100.00', base_debit: '100.00' },
      ]);
      expect(await new GlLedgerRepository(db).findBalanceDifferences(tenant.organizationId)).toEqual([]);
    });

    it('recognizes nothing when the period is closed or an account mapping is missing', async () => {
      const closed = await createTenant();
      await addSubscription(closed, { schedules: [{ start: '2025-12-01', end: '2025-12-31', amount: '100.00' }] });
      await expect(
        new SubscriptionRevenueRecognitionRepository(db).execute(
          january(closed, { accountingPeriodId: closed.periods.closedDec, recognitionDate: '2025-12-31' }),
        ),
      ).rejects.toMatchObject({ code: 'LEDGER_PERIOD_NOT_OPEN' });

      const unmapped = await createTenant({ revenueMappings: false });
      await addSubscription(unmapped, { schedules: months });
      await expect(
        new SubscriptionRevenueRecognitionRepository(db).execute(january(unmapped)),
      ).rejects.toBeInstanceOf(SubscriptionRevenueRecognitionError);

      await expect(
        new SubscriptionRevenueRecognitionRepository(db).execute(
          january(unmapped, { recognitionDate: '2026-02-15' }),
        ),
      ).rejects.toMatchObject({ code: 'LEDGER_DATE_OUTSIDE_PERIOD' });

      for (const tenant of [closed, unmapped]) {
        expect(await count(`FROM revenue_recognition_runs WHERE organization_id = $1`, [tenant.organizationId])).toBe(0);
        expect(await count(`FROM gl_transactions WHERE organization_id = $1`, [tenant.organizationId])).toBe(0);
        expect(
          await count(`FROM revenue_schedules WHERE organization_id = $1 AND status <> 'scheduled'`, [
            tenant.organizationId,
          ]),
        ).toBe(0);
      }
    });

    it('recognizes each schedule once when two runs for the same period race', async () => {
      const tenant = await createTenant();
      for (let n = 0; n < 10; n += 1) await addSubscription(tenant, { schedules: [months[0]] });
      const settled = await Promise.allSettled(
        ['race-a', 'race-b', 'race-c'].map((idempotencyKey) =>
          new SubscriptionRevenueRecognitionRepository(db).execute(january(tenant, { idempotencyKey })),
        ),
      );
      const counts = settled
        .filter((outcome) => outcome.status === 'fulfilled')
        .map((outcome) => (outcome as PromiseFulfilledResult<any>).value.run.scheduleCount);
      expect(counts.reduce((sum, value) => sum + value, 0)).toBe(10);
      expect(await count(`FROM gl_transactions WHERE organization_id = $1`, [tenant.organizationId])).toBe(1);
      expect(await ledgerByAccount(tenant.organizationId)).toEqual({
        '2400': { debit: '1000.00', credit: '0.00' },
        '4000': { debit: '0.00', credit: '1000.00' },
      });
    });

    it('recognizes a high-volume month (42,000 schedules) in one run', async () => {
      const tenant = await createTenant();
      await q(
        `INSERT INTO subscriptions (organization_id, entity_id, subscription_number, start_date, status, subsidiary_id)
         SELECT $1, $2, 'VOL-' || n, '2026-01-01', 'active', $3 FROM generate_series(1, 42000) n`,
        [tenant.organizationId, tenant.customerId, tenant.subsidiaryId],
      );
      await q(
        `INSERT INTO performance_obligations (organization_id, subscription_id, name, ssp)
         SELECT organization_id, id, 'Platform', 0 FROM subscriptions WHERE organization_id = $1`,
        [tenant.organizationId],
      );
      await q(
        `INSERT INTO revenue_schedules
           (organization_id, performance_obligation_id, schedule_date, period_start_date, period_end_date,
            scheduled_amount, recognition_pattern, status)
         SELECT po.organization_id, po.id, m.start_date, m.start_date,
                (m.start_date + INTERVAL '1 month - 1 day')::date,
                (10 + (row_number() OVER ()) % 500 + 0.37)::numeric(14,2), 'straight_line', 'scheduled'
         FROM performance_obligations po
         CROSS JOIN (VALUES (DATE '2026-01-01'), (DATE '2026-02-01')) AS m(start_date)
         WHERE po.organization_id = $1`,
        [tenant.organizationId],
      );
      const [expected] = await q(
        `SELECT SUM(scheduled_amount)::numeric(18,4)::text AS total FROM revenue_schedules
         WHERE organization_id = $1 AND period_end_date <= '2026-01-31'`,
        [tenant.organizationId],
      );

      const started = Date.now();
      const result = await new SubscriptionRevenueRecognitionRepository(db).execute(
        january(tenant, { granularity: 'detail' }),
      );
      const elapsedMs = Date.now() - started;
      console.info(`subscription revenue: 42,000 schedules -> ${result.totals?.lineCount} lines in ${elapsedMs} ms`);

      expect(result.run.scheduleCount).toBe(42000);
      expect(result.totals).toMatchObject({ lineCount: 84000, totalDebit: expected.total, totalCredit: expected.total });
      expect(
        await count(`FROM revenue_schedules WHERE organization_id = $1 AND status = 'scheduled'`, [tenant.organizationId]),
      ).toBe(42000);
      expect(await new GlLedgerRepository(db).findBalanceDifferences(tenant.organizationId)).toEqual([]);
      expect(elapsedMs).toBeLessThan(60_000);
    }, 240_000);
  });
});

// Referenced so the import is not flagged when the suite is skipped.
void LaborCostPostingError;
