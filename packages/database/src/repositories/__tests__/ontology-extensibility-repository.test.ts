import { describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

vi.mock('../base-repository', () => ({
  BaseRepository: class {
    protected db: unknown;

    constructor(db: unknown) {
      this.db = db;
    }
  },
}));

import {
  OntologyExtensibilityRepository,
  SUPPORTED_STANDARD_SEARCH_RECORDS,
  SavedSearchExecutionError,
  buildCustomJsonFieldExpression,
  buildSavedSearchFilterCondition,
  compileSavedSearchExecutionParts,
  executeSavedSearchPlan,
  resolveStandardSearchTarget,
  type PersistedCustomRecordTypeDefinition,
  type SavedSearchExecutionPlan,
} from '../ontology-extensibility-repository';

const dialect = new PgDialect();
const ORG_ID = '11111111-1111-4111-8111-111111111111';

const sampleCustomRecordType: PersistedCustomRecordTypeDefinition = {
  id: '22222222-2222-4222-8222-222222222222',
  organizationId: ORG_ID,
  recordKey: 'customer_contract',
  label: 'Customer Contract',
  pluralLabel: 'Customer Contracts',
  lifecycle: 'active',
  fields: [
    {
      key: 'contractName',
      label: 'Contract Name',
      type: 'string',
      required: true,
      readOnly: false,
      searchable: true,
      filterable: true,
      sortable: true,
      validation: {},
    },
    {
      key: 'status',
      label: 'Status',
      type: 'enum',
      required: true,
      readOnly: false,
      searchable: false,
      filterable: true,
      sortable: true,
      enumValues: ['draft', 'active', 'expired'],
      validation: {},
    },
    {
      key: 'annualValue',
      label: 'Annual Value',
      type: 'currency',
      required: false,
      readOnly: false,
      searchable: false,
      filterable: true,
      sortable: true,
      validation: {},
    },
  ],
  relationships: [],
  permissions: { readRoles: [], writeRoles: [], adminRoles: [] },
  numbering: { mode: 'auto', prefix: 'CTR-', nextNumber: 1, minDigits: 4 },
  searchable: true,
  auditEnabled: true,
  evented: true,
  createdBy: 'system',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('OntologyExtensibilityRepository — Saved Search Compilation & SQL Safety', () => {
  it('supports all required standard ontology tables and custom_record', () => {
    const required = [
      'customer',
      'vendor',
      'account',
      'invoice',
      'project',
      'subscription',
      'gl_transaction',
      'business_transaction',
      'custom_record',
    ];

    for (const key of required) {
      expect(SUPPORTED_STANDARD_SEARCH_RECORDS).toContain(key);
      const target = resolveStandardSearchTarget(key);
      expect(target).toBeDefined();
      expect(target?.columns.has('id')).toBe(true);
    }

    expect(resolveStandardSearchTarget('business_transaction')?.joinSubsidiary).toBe(true);
  });

  it('compiles all filter operators as parameterized Drizzle SQL without raw interpolation', () => {
    const target = resolveStandardSearchTarget('invoice')!;
    const cases: Array<{
      operator: string;
      fieldKey: string;
      value?: unknown;
      expectSqlFragment: RegExp;
      expectParams: unknown[];
    }> = [
      { operator: 'eq', fieldKey: 'status', value: 'paid', expectSqlFragment: /"invoices"\."status" = \$1/, expectParams: ['paid'] },
      { operator: 'neq', fieldKey: 'status', value: 'void', expectSqlFragment: /"invoices"\."status" <> \$1/, expectParams: ['void'] },
      { operator: 'gt', fieldKey: 'totalAmount', value: '100.00', expectSqlFragment: /"invoices"\."total_amount" > \$1/, expectParams: ['100.00'] },
      { operator: 'gte', fieldKey: 'totalAmount', value: '100.00', expectSqlFragment: /"invoices"\."total_amount" >= \$1/, expectParams: ['100.00'] },
      { operator: 'lt', fieldKey: 'totalAmount', value: '500.00', expectSqlFragment: /"invoices"\."total_amount" < \$1/, expectParams: ['500.00'] },
      { operator: 'lte', fieldKey: 'totalAmount', value: '500.00', expectSqlFragment: /"invoices"\."total_amount" <= \$1/, expectParams: ['500.00'] },
      { operator: 'in', fieldKey: 'status', value: ['sent', 'paid'], expectSqlFragment: /"invoices"\."status" in \(\$1, \$2\)/, expectParams: ['sent', 'paid'] },
      { operator: 'contains', fieldKey: 'invoiceNumber', value: 'INV_100%', expectSqlFragment: /"invoices"\."invoice_number" ilike \$1/i, expectParams: ['%INV\\_100\\%%'] },
      { operator: 'is_null', fieldKey: 'dueDate', expectSqlFragment: /"invoices"\."due_date" is null/i, expectParams: [] },
      { operator: 'is_not_null', fieldKey: 'dueDate', expectSqlFragment: /"invoices"\."due_date" is not null/i, expectParams: [] },
    ];

    for (const testCase of cases) {
      const condition = buildSavedSearchFilterCondition(
        { fieldKey: testCase.fieldKey, operator: testCase.operator, value: testCase.value },
        target,
      );
      const compiled = dialect.sqlToQuery(condition);
      expect(compiled.sql).toMatch(testCase.expectSqlFragment);
      expect(compiled.params).toEqual(testCase.expectParams);
    }
  });

  it('handles empty in/not_in arrays safely without invalid SQL syntax', () => {
    const target = resolveStandardSearchTarget('customer')!;
    const emptyIn = dialect.sqlToQuery(
      buildSavedSearchFilterCondition({ fieldKey: 'status', operator: 'in', value: [] }, target),
    );
    const emptyNotIn = dialect.sqlToQuery(
      buildSavedSearchFilterCondition({ fieldKey: 'status', operator: 'not_in', value: [] }, target),
    );
    expect(emptyIn.sql).toBe('FALSE');
    expect(emptyNotIn.sql).toBe('TRUE');
  });

  it('rejects SQL injection payloads in recordKey, columns, filters, operators, and sort clauses', () => {
    // 1. Malicious recordKey & prototype keys
    for (const badRecord of ["customer; DROP TABLE entities;--", '__proto__', 'constructor', 'toString']) {
      expect(() =>
        compileSavedSearchExecutionParts(ORG_ID, {
          recordKey: badRecord,
          columns: [{ key: 'id' }],
          filters: [],
          sort: [],
          pageSize: 50,
        }),
      ).toThrowError(SavedSearchExecutionError);
    }

    // 2. Malicious column name
    expect(() =>
      compileSavedSearchExecutionParts(ORG_ID, {
        recordKey: 'customer',
        columns: [{ key: 'name; DROP TABLE entities;--' }],
        filters: [],
        sort: [],
        pageSize: 50,
      }),
    ).toThrowError(/not allowlisted/);

    // 3. Malicious filter fieldKey
    expect(() =>
      compileSavedSearchExecutionParts(ORG_ID, {
        recordKey: 'customer',
        columns: [{ key: 'name' }],
        filters: [{ fieldKey: "status' OR '1'='1", operator: 'eq', value: 'active' }],
        sort: [],
        pageSize: 50,
      }),
    ).toThrowError(/not allowlisted/);

    // 4. Malicious filter operator
    expect(() =>
      compileSavedSearchExecutionParts(ORG_ID, {
        recordKey: 'customer',
        columns: [{ key: 'name' }],
        filters: [{ fieldKey: 'status', operator: 'eq OR 1=1 --', value: 'active' }],
        sort: [],
        pageSize: 50,
      }),
    ).toThrowError(/Unsupported filter operator/);

    // 5. Malicious sort fieldKey and direction
    expect(() =>
      compileSavedSearchExecutionParts(ORG_ID, {
        recordKey: 'customer',
        columns: [{ key: 'name' }],
        filters: [],
        sort: [{ fieldKey: 'name; DELETE FROM entities', direction: 'asc' }],
        pageSize: 50,
      }),
    ).toThrowError(/not allowlisted/);

    expect(() =>
      compileSavedSearchExecutionParts(ORG_ID, {
        recordKey: 'customer',
        columns: [{ key: 'name' }],
        filters: [],
        sort: [{ fieldKey: 'name', direction: 'asc; DROP TABLE entities' as 'asc' }],
        pageSize: 50,
      }),
    ).toThrowError(/Invalid sort direction/);

    // 6. Malicious JSONB custom field key
    expect(() => buildCustomJsonFieldExpression("status'->>'x'; DROP TABLE custom_records;--")).toThrowError(
      SavedSearchExecutionError,
    );
  });

  it('binds SQL-injection strings in filter values strictly as query parameters', () => {
    const injectionPayload = "'; DROP TABLE entities; SELECT * FROM users WHERE '1'='1";
    const parts = compileSavedSearchExecutionParts(ORG_ID, {
      recordKey: 'customer',
      columns: [{ key: 'id' }, { key: 'name' }, { key: 'email' }],
      filters: [
        { fieldKey: 'name', operator: 'contains', value: injectionPayload },
        { fieldKey: 'email', operator: 'eq', parameterKey: 'targetEmail' },
      ],
      sort: [{ fieldKey: 'name', direction: 'desc' }],
      pageSize: 25,
    }, {
      page: 2,
      pageSize: 10,
      parameters: { targetEmail: injectionPayload },
    });

    const compiledWhere = dialect.sqlToQuery(parts.whereClause);
    expect(compiledWhere.sql).not.toContain('DROP TABLE');
    expect(compiledWhere.sql).not.toContain('SELECT * FROM users');
    expect(compiledWhere.params).toContain(ORG_ID);
    expect(compiledWhere.params).toContain(`%${injectionPayload}%`);
    expect(compiledWhere.params).toContain(injectionPayload);
    expect(parts.page).toBe(2);
    expect(parts.pageSize).toBe(10);
    expect(parts.offset).toBe(10);
  });

  it('compiles custom record type searches using parameterized JSONB ->> lookups', () => {
    const parts = compileSavedSearchExecutionParts(
      ORG_ID,
      {
        recordKey: 'customer_contract',
        columns: [{ key: 'id' }, { key: 'name' }, { key: 'status' }, { key: 'annualValue' }],
        filters: [
          { fieldKey: 'status', operator: 'eq', value: 'active' },
          { fieldKey: 'annualValue', operator: 'gte', value: 50000 },
        ],
        sort: [{ fieldKey: 'annualValue', direction: 'desc' }],
        pageSize: 20,
      },
      { page: 1, pageSize: 20 },
      sampleCustomRecordType,
    );

    const compiledWhere = dialect.sqlToQuery(parts.whereClause);
    expect(compiledWhere.sql).toContain('"custom_records"."organization_id" = $1');
    expect(compiledWhere.sql).toContain('"custom_records"."record_key" = $2');
    expect(compiledWhere.sql).toContain('->>');
    expect(compiledWhere.params).toEqual([
      ORG_ID,
      'customer_contract',
      'status',
      'active',
      'annualValue',
      '50000',
    ]);
  });
});

describe('OntologyExtensibilityRepository — Execution & Atomic Numbering', () => {
  function createMockDb(options: {
    selectResponses?: unknown[][];
    updateResponses?: unknown[][];
    insertResponses?: unknown[][];
    deleteResponses?: unknown[][];
  }) {
    const selectQueue = [...(options.selectResponses ?? [])];
    const updateQueue = [...(options.updateResponses ?? [])];
    const insertQueue = [...(options.insertResponses ?? [])];
    const deleteQueue = [...(options.deleteResponses ?? [])];

    const selectCalls: Array<{
      selection: unknown;
      table: unknown;
      joined: boolean;
      limit?: number;
      offset?: number;
    }> = [];
    const updateCalls: Array<{ setPayload: unknown }> = [];

    const db = {
      select: vi.fn((selection?: unknown) => {
        const callRecord = {
          selection,
          table: undefined as unknown,
          joined: false,
          limit: undefined as number | undefined,
          offset: undefined as number | undefined,
        };
        selectCalls.push(callRecord);

        const chain: any = {
          from: vi.fn((table: unknown) => {
            callRecord.table = table;
            return chain;
          }),
          innerJoin: vi.fn(() => {
            callRecord.joined = true;
            return chain;
          }),
          where: vi.fn(() => chain),
          orderBy: vi.fn(() => chain),
          limit: vi.fn((n: number) => {
            callRecord.limit = n;
            return chain;
          }),
          offset: vi.fn((n: number) => {
            callRecord.offset = n;
            return chain;
          }),
          then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) => {
            const next = selectQueue.shift() ?? [];
            return Promise.resolve(next).then(resolve, reject);
          },
        };
        return chain;
      }),
      update: vi.fn(() => {
        const chain: any = {
          set: vi.fn((payload: unknown) => {
            updateCalls.push({ setPayload: payload });
            return chain;
          }),
          where: vi.fn(() => chain),
          returning: vi.fn(async () => updateQueue.shift() ?? []),
        };
        return chain;
      }),
      insert: vi.fn(() => {
        const chain: any = {
          values: vi.fn(() => chain),
          returning: vi.fn(async () => insertQueue.shift() ?? []),
        };
        return chain;
      }),
      delete: vi.fn(() => {
        const chain: any = {
          where: vi.fn(() => chain),
          returning: vi.fn(async () => deleteQueue.shift() ?? []),
        };
        return chain;
      }),
    };

    return { db: db as any, selectCalls, updateCalls };
  }

  it('executes standard saved search plans with count + paginated rows and subsidiary join for business_transaction', async () => {
    const { db, selectCalls } = createMockDb({
      selectResponses: [
        [{ total: 2 }],
        [
          { transactionNumber: 'TX-1001', totalAmount: '1250.0000', status: 'POSTED' },
          { transactionNumber: 'TX-1002', totalAmount: '2500.0000', status: 'POSTED' },
        ],
      ],
    });

    const plan: SavedSearchExecutionPlan = {
      recordKey: 'business_transaction',
      recordLabel: 'Business Transaction',
      columns: [
        { key: 'transactionNumber' },
        { key: 'totalAmount' },
        { key: 'status' },
      ],
      filters: [{ fieldKey: 'status', operator: 'eq', value: 'POSTED' }],
      sort: [{ fieldKey: 'transactionNumber', direction: 'asc' }],
      pageSize: 10,
    };

    const result = await executeSavedSearchPlan(db, ORG_ID, plan, { page: 1, pageSize: 10 });

    expect(result.executed).toBe(true);
    expect(result.totalCount).toBe(2);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toEqual({
      transactionNumber: 'TX-1001',
      totalAmount: '1250.0000',
      status: 'POSTED',
    });
    // Both count and data queries must join subsidiaries to enforce org scoping
    expect(selectCalls[0]?.joined).toBe(true);
    expect(selectCalls[1]?.joined).toBe(true);
    expect(selectCalls[1]?.limit).toBe(10);
    expect(selectCalls[1]?.offset).toBe(0);
  });

  it('executes saved search plans against custom record instances via custom_record_types metadata', async () => {
    const dbRecordTypeRow = {
      ...sampleCustomRecordType,
      description: null,
      nameFieldKey: null,
      nextNumber: 1,
      createdAt: new Date(sampleCustomRecordType.createdAt),
      updatedAt: new Date(sampleCustomRecordType.updatedAt),
    };

    const { db } = createMockDb({
      selectResponses: [
        [dbRecordTypeRow], // getCustomRecordTypeByKey lookup
        [{ total: 1 }], // count query
        [{ name: 'CTR-0001', status: 'active', annualValue: '75000' }], // data query
      ],
    });

    const repo = new OntologyExtensibilityRepository(db);
    const result = await repo.executeSavedSearchPlan(ORG_ID, {
      recordKey: 'customer_contract',
      recordLabel: 'Customer Contract',
      columns: [{ key: 'name' }, { key: 'status' }, { key: 'annualValue' }],
      filters: [{ fieldKey: 'status', operator: 'eq', value: 'active' }],
      sort: [{ fieldKey: 'name', direction: 'asc' }],
      pageSize: 25,
    });

    expect(result.executed).toBe(true);
    expect(result.totalCount).toBe(1);
    expect(result.rows).toEqual([
      { name: 'CTR-0001', status: 'active', annualValue: '75000' },
    ]);
  });

  it('atomically increments next_number when allocating custom record numbers', async () => {
    const updatedRow = {
      ...sampleCustomRecordType,
      description: null,
      nameFieldKey: null,
      nextNumber: 2,
      numbering: { mode: 'auto', prefix: 'CTR-', nextNumber: 2, minDigits: 4 },
      createdAt: new Date(sampleCustomRecordType.createdAt),
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    };

    const { db, updateCalls } = createMockDb({
      updateResponses: [[updatedRow]],
    });

    const repo = new OntologyExtensibilityRepository(db);
    const allocated = await repo.allocateNextCustomRecordNumber(ORG_ID, sampleCustomRecordType.id);

    expect(allocated).not.toBeNull();
    expect(allocated?.allocatedNumber).toBe(1);
    expect(allocated?.formattedName).toBe('CTR-0001');
    expect(allocated?.recordType.numbering.nextNumber).toBe(2);
    expect(updateCalls).toHaveLength(1);
  });
});
