import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  registerCustomFieldRoutes,
  resetCustomFieldStoreForTests,
} from '../custom-field-routes';
import { PostgresCustomFieldStore } from '../custom-field-store';

const adminUser = {
  entityId: '00000000-0000-0000-0000-000000000001',
  organizationId: 'org_123',
  role: 'admin',
};

const regularUser = {
  ...adminUser,
  role: 'user',
};

const regionField = {
  recordKey: 'customer',
  fieldKey: 'customerRegion',
  label: 'Customer Region',
  type: 'enum',
  searchable: true,
  filterable: true,
  validation: {
    enumValues: ['west', 'central', 'east'],
  },
};

async function buildCustomFieldTestServer(user = adminUser) {
  const server = Fastify();
  await server.register(registerCustomFieldRoutes, {
    resolveUser: async () => user,
  });
  return server;
}

afterEach(() => {
  resetCustomFieldStoreForTests();
});

describe('custom field routes', () => {
  it('validates custom field definitions', async () => {
    const server = await buildCustomFieldTestServer();
    const response = await server.inject({
      method: 'POST',
      url: '/v1/custom-field-definitions/validate',
      payload: regionField,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      valid: true,
      issues: [],
    });
  });

  it('creates and lists custom field definitions', async () => {
    const server = await buildCustomFieldTestServer();
    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/custom-field-definitions',
      payload: regionField,
    });

    expect(createResponse.statusCode).toBe(201);
    expect(createResponse.json().customFieldDefinition).toMatchObject({
      organizationId: 'org_123',
      recordKey: 'customer',
      fieldKey: 'customerRegion',
    });

    const listResponse = await server.inject({
      method: 'GET',
      url: '/v1/custom-field-definitions?recordKey=customer',
    });

    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json().count).toBe(1);
    expect(listResponse.json().customFieldDefinitions[0].fieldKey).toBe('customerRegion');
  });

  it('rejects non-admin writes', async () => {
    const server = await buildCustomFieldTestServer(regularUser);
    const response = await server.inject({
      method: 'POST',
      url: '/v1/custom-field-definitions',
      payload: regionField,
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('FORBIDDEN');
  });

  it('validates custom field values against definitions', async () => {
    const server = await buildCustomFieldTestServer();
    await server.inject({
      method: 'POST',
      url: '/v1/custom-field-definitions',
      payload: regionField,
    });

    const response = await server.inject({
      method: 'POST',
      url: '/v1/custom-field-definitions/validate-values',
      payload: {
        recordKey: 'customer',
        values: {
          customerRegion: 'west',
        },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      valid: true,
      issues: [],
      normalizedValues: {
        customerRegion: 'west',
      },
    });
  });

  it('updates and deletes custom field definitions', async () => {
    const server = await buildCustomFieldTestServer();
    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/custom-field-definitions',
      payload: regionField,
    });
    const id = createResponse.json().customFieldDefinition.id;

    const updateResponse = await server.inject({
      method: 'PUT',
      url: `/v1/custom-field-definitions/${id}`,
      payload: {
        label: 'Customer Territory',
      },
    });

    expect(updateResponse.statusCode).toBe(200);
    expect(updateResponse.json().customFieldDefinition.label).toBe('Customer Territory');

    const deleteResponse = await server.inject({
      method: 'DELETE',
      url: `/v1/custom-field-definitions/${id}`,
    });

    expect(deleteResponse.statusCode).toBe(204);
  });

  it('delegates CRUD to injected PostgresCustomFieldStore backed by the database repository', async () => {
    const persisted: any[] = [];
    const mockRepo = {
      listCustomFieldDefinitions: vi.fn(async (orgId: string, filters?: any) =>
        persisted.filter(
          (row) =>
            row.organizationId === orgId &&
            (!filters?.recordKey || row.recordKey === filters.recordKey),
        ),
      ),
      getCustomFieldDefinitionById: vi.fn(async (orgId: string, id: string) =>
        persisted.find((row) => row.organizationId === orgId && row.id === id) ?? null,
      ),
      createCustomFieldDefinition: vi.fn(async (orgId: string, input: any) => {
        const now = new Date().toISOString();
        const row = {
          id: input.id,
          organizationId: orgId,
          ...input,
          createdAt: now,
          updatedAt: now,
        };
        persisted.push(row);
        return row;
      }),
      updateCustomFieldDefinition: vi.fn(async (orgId: string, id: string, patch: any) => {
        const idx = persisted.findIndex((row) => row.organizationId === orgId && row.id === id);
        if (idx === -1) return null;
        persisted[idx] = { ...persisted[idx], ...patch, updatedAt: new Date().toISOString() };
        return persisted[idx];
      }),
      deleteCustomFieldDefinition: vi.fn(async (orgId: string, id: string) => {
        const idx = persisted.findIndex((row) => row.organizationId === orgId && row.id === id);
        if (idx === -1) return false;
        persisted.splice(idx, 1);
        return true;
      }),
    };

    const server = Fastify();
    await server.register(registerCustomFieldRoutes, {
      resolveUser: async () => adminUser,
      store: new PostgresCustomFieldStore(mockRepo),
    });

    const createRes = await server.inject({
      method: 'POST',
      url: '/v1/custom-field-definitions',
      payload: regionField,
    });
    expect(createRes.statusCode).toBe(201);
    expect(mockRepo.createCustomFieldDefinition).toHaveBeenCalledWith(
      'org_123',
      expect.objectContaining({ recordKey: 'customer', fieldKey: 'customerRegion' }),
    );

    const id = createRes.json().customFieldDefinition.id;
    const getRes = await server.inject({
      method: 'GET',
      url: `/v1/custom-field-definitions/${id}`,
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().customFieldDefinition.id).toBe(id);

    const delRes = await server.inject({
      method: 'DELETE',
      url: `/v1/custom-field-definitions/${id}`,
    });
    expect(delRes.statusCode).toBe(204);
    expect(mockRepo.deleteCustomFieldDefinition).toHaveBeenCalledWith('org_123', id);
  });
});
