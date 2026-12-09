import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  registerSavedSearchRoutes,
  resetSavedSearchStoreForTests,
} from '../saved-search-routes';
import {
  InMemorySavedSearchStore,
  PostgresSavedSearchStore,
} from '../saved-search-store';
import {
  registerCustomRecordRoutes,
  resetCustomRecordStoreForTests,
} from '../custom-record-routes';
import { InMemoryCustomRecordStore } from '../custom-record-store';

const user = {
  entityId: '00000000-0000-0000-0000-000000000001',
  organizationId: 'org_123',
  role: 'user',
};

const customerSearch = {
  name: 'Active Customers',
  visibility: 'shared',
  definition: {
    recordKey: 'customer',
    columns: [
      { fieldKey: 'name' },
      { fieldKey: 'email' },
    ],
    filters: [
      { fieldKey: 'status', operator: 'eq', value: 'active' },
    ],
    sort: [
      { fieldKey: 'name', direction: 'asc' },
    ],
  },
};

async function buildSavedSearchTestServer() {
  const server = Fastify();
  await server.register(registerSavedSearchRoutes, {
    resolveUser: async () => user,
  });
  return server;
}

afterEach(() => {
  resetSavedSearchStoreForTests();
  resetCustomRecordStoreForTests();
});

describe('saved search routes', () => {
  it('validates an ontology-backed definition', async () => {
    const server = await buildSavedSearchTestServer();
    const response = await server.inject({
      method: 'POST',
      url: '/v1/saved-searches/validate',
      payload: customerSearch.definition,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      valid: true,
      issues: [],
    });
  });

  it('creates and lists saved searches', async () => {
    const server = await buildSavedSearchTestServer();
    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/saved-searches',
      payload: customerSearch,
    });

    expect(createResponse.statusCode).toBe(201);
    expect(createResponse.json().savedSearch).toMatchObject({
      name: 'Active Customers',
      organizationId: 'org_123',
      visibility: 'shared',
    });

    const listResponse = await server.inject({
      method: 'GET',
      url: '/v1/saved-searches?recordKey=customer',
    });

    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json().count).toBe(1);
    expect(listResponse.json().savedSearches[0].name).toBe('Active Customers');
  });

  it('rejects invalid saved search definitions', async () => {
    const server = await buildSavedSearchTestServer();
    const response = await server.inject({
      method: 'POST',
      url: '/v1/saved-searches',
      payload: {
        name: 'Bad Search',
        definition: {
          recordKey: 'customer',
          columns: [{ fieldKey: 'doesNotExist' }],
        },
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('runs saved searches as query plans before database execution is wired', async () => {
    const server = await buildSavedSearchTestServer();
    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/saved-searches',
      payload: customerSearch,
    });
    const id = createResponse.json().savedSearch.id;

    const runResponse = await server.inject({
      method: 'POST',
      url: `/v1/saved-searches/${id}/run`,
      payload: { page: 1, pageSize: 25 },
    });

    expect(runResponse.statusCode).toBe(200);
    expect(runResponse.json()).toMatchObject({
      executionMode: 'planned',
      page: 1,
      pageSize: 25,
      totalRows: 0,
      rows: [],
      plan: {
        recordKey: 'customer',
        recordLabel: 'Customer',
      },
    });
  });

  it('updates and deletes saved searches', async () => {
    const server = await buildSavedSearchTestServer();
    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/saved-searches',
      payload: customerSearch,
    });
    const id = createResponse.json().savedSearch.id;

    const updateResponse = await server.inject({
      method: 'PUT',
      url: `/v1/saved-searches/${id}`,
      payload: { name: 'Renamed Customers' },
    });
    expect(updateResponse.statusCode).toBe(200);
    expect(updateResponse.json().savedSearch.name).toBe('Renamed Customers');

    const deleteResponse = await server.inject({
      method: 'DELETE',
      url: `/v1/saved-searches/${id}`,
    });
    expect(deleteResponse.statusCode).toBe(204);
  });

  it('executes saved searches when executionMode="execute" or mode="execute" with filtering, sorting, and pagination', async () => {
    const store = new InMemorySavedSearchStore();
    store.seedRecords('org_123', 'customer', [
      { id: 'c1', name: 'Carrot Systems', email: 'billing@carrot.io', status: 'active' },
      { id: 'c2', name: 'Acme Corp', email: 'ap@acme.com', status: 'active' },
      { id: 'c3', name: 'Dormant LLC', email: 'old@dormant.com', status: 'inactive' },
      { id: 'c4', name: 'Beacon Health', email: 'fin@beacon.org', status: 'active' },
    ]);

    const server = Fastify();
    await server.register(registerSavedSearchRoutes, {
      resolveUser: async () => user,
      store,
    });

    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/saved-searches',
      payload: customerSearch,
    });
    const id = createResponse.json().savedSearch.id;

    // Saved search execution via executionMode: 'execute'
    const execResponse = await server.inject({
      method: 'POST',
      url: `/v1/saved-searches/${id}/run`,
      payload: { executionMode: 'execute', page: 1, pageSize: 2 },
    });

    expect(execResponse.statusCode).toBe(200);
    expect(execResponse.json()).toMatchObject({
      executionMode: 'executed',
      executed: true,
      totalCount: 3,
      totalRows: 3,
      page: 1,
      pageSize: 2,
      queryPlan: {
        recordKey: 'customer',
        recordLabel: 'Customer',
      },
      rows: [
        { name: 'Acme Corp', email: 'ap@acme.com' },
        { name: 'Beacon Health', email: 'fin@beacon.org' },
      ],
    });

    // Ad-hoc execution via mode: 'execute' on page 2
    const adHocResponse = await server.inject({
      method: 'POST',
      url: '/v1/saved-searches/run',
      payload: {
        mode: 'execute',
        definition: customerSearch.definition,
        page: 2,
        pageSize: 2,
      },
    });

    expect(adHocResponse.statusCode).toBe(200);
    expect(adHocResponse.json()).toMatchObject({
      executed: true,
      totalCount: 3,
      rows: [{ name: 'Carrot Systems', email: 'billing@carrot.io' }],
    });

    // Rejects invalid executionMode
    const badModeResponse = await server.inject({
      method: 'POST',
      url: `/v1/saved-searches/${id}/run`,
      payload: { executionMode: 'drop_table' },
    });
    expect(badModeResponse.statusCode).toBe(400);
  });

  it('executes saved searches against custom record instances', async () => {
    const customRecordStore = new InMemoryCustomRecordStore();
    const savedSearchStore = new InMemorySavedSearchStore(customRecordStore);
    const admin = { ...user, role: 'admin' };

    const server = Fastify();
    await server.register(registerCustomRecordRoutes, {
      resolveUser: async () => admin,
      store: customRecordStore,
    });
    await server.register(registerSavedSearchRoutes, {
      resolveUser: async () => admin,
      store: savedSearchStore,
      customRecordStore,
    });

    await server.inject({
      method: 'POST',
      url: '/v1/custom-record-types',
      payload: {
        recordKey: 'customer_contract',
        label: 'Customer Contract',
        pluralLabel: 'Customer Contracts',
        nameFieldKey: 'contractName',
        fields: [
          { key: 'contractName', label: 'Contract Name', type: 'string', required: true, searchable: true, sortable: true },
          { key: 'status', label: 'Status', type: 'enum', enumValues: ['draft', 'active'], required: true, filterable: true },
        ],
      },
    });

    await server.inject({
      method: 'POST',
      url: '/v1/custom-records',
      payload: { recordKey: 'customer_contract', values: { contractName: 'MSA Alpha', status: 'active' } },
    });
    await server.inject({
      method: 'POST',
      url: '/v1/custom-records',
      payload: { recordKey: 'customer_contract', values: { contractName: 'MSA Draft', status: 'draft' } },
    });

    const runResponse = await server.inject({
      method: 'POST',
      url: '/v1/saved-searches/run',
      payload: {
        executionMode: 'execute',
        definition: {
          recordKey: 'customer_contract',
          columns: [{ fieldKey: 'name' }, { fieldKey: 'status' }],
          filters: [{ fieldKey: 'status', operator: 'eq', value: 'active' }],
          sort: [{ fieldKey: 'name', direction: 'asc' }],
        },
      },
    });

    expect(runResponse.statusCode).toBe(200);
    expect(runResponse.json()).toMatchObject({
      executed: true,
      totalCount: 1,
      rows: [{ name: 'MSA Alpha', status: 'active' }],
    });
  });

  it('delegates execution to PostgresSavedSearchStore when injected', async () => {
    const mockRepo = {
      listSavedSearches: vi.fn(async () => []),
      getSavedSearchById: vi.fn(async () => null),
      createSavedSearch: vi.fn(async (orgId: string, input: any) => ({
        ...input,
        organizationId: orgId,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      })),
      updateSavedSearch: vi.fn(async () => null),
      deleteSavedSearch: vi.fn(async () => true),
      executeSavedSearchPlan: vi.fn(async (_orgId: string, plan: any) => ({
        queryPlan: plan,
        rows: [{ name: 'Persisted Customer', email: 'db@example.com' }],
        totalCount: 1,
        page: 1,
        pageSize: 25,
        executed: true as const,
      })),
    };

    const server = Fastify();
    await server.register(registerSavedSearchRoutes, {
      resolveUser: async () => user,
      store: new PostgresSavedSearchStore(mockRepo),
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/saved-searches/run',
      payload: {
        executionMode: 'execute',
        definition: customerSearch.definition,
        page: 1,
        pageSize: 25,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(mockRepo.executeSavedSearchPlan).toHaveBeenCalledWith(
      'org_123',
      expect.objectContaining({ recordKey: 'customer' }),
      expect.objectContaining({ page: 1, pageSize: 25 }),
    );
    expect(response.json()).toMatchObject({
      executed: true,
      totalCount: 1,
      rows: [{ name: 'Persisted Customer', email: 'db@example.com' }],
    });
  });
});
