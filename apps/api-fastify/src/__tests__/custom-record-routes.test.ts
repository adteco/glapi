import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  registerCustomRecordRoutes,
  resetCustomRecordStoreForTests,
} from '../custom-record-routes';
import {
  registerCustomFieldRoutes,
  resetCustomFieldStoreForTests,
} from '../custom-field-routes';
import { PostgresCustomRecordStore } from '../custom-record-store';

const adminUser = {
  entityId: '00000000-0000-0000-0000-000000000001',
  organizationId: 'org_123',
  role: 'admin',
};

const regularUser = {
  ...adminUser,
  role: 'user',
};

const contractType = {
  recordKey: 'customer_contract',
  label: 'Customer Contract',
  pluralLabel: 'Customer Contracts',
  fields: [
    {
      key: 'contractName',
      label: 'Contract Name',
      type: 'string',
      required: true,
      searchable: true,
      sortable: true,
    },
    {
      key: 'customerId',
      label: 'Customer',
      type: 'reference',
      referenceTo: 'customer',
      required: true,
      filterable: true,
    },
    {
      key: 'status',
      label: 'Status',
      type: 'enum',
      enumValues: ['draft', 'active', 'expired'],
      required: true,
      filterable: true,
    },
  ],
  relationships: [
    {
      key: 'customer',
      label: 'Customer',
      type: 'belongs_to',
      targetRecordKey: 'customer',
      sourceFieldKey: 'customerId',
    },
  ],
  nameFieldKey: 'contractName',
};

async function buildCustomRecordTestServer(user = adminUser) {
  const server = Fastify();
  await server.register(registerCustomFieldRoutes, {
    resolveUser: async () => user,
  });
  await server.register(registerCustomRecordRoutes, {
    resolveUser: async () => user,
  });
  return server;
}

async function createRecordType(server: Awaited<ReturnType<typeof buildCustomRecordTestServer>>) {
  return server.inject({
    method: 'POST',
    url: '/v1/custom-record-types',
    payload: contractType,
  });
}

afterEach(() => {
  resetCustomFieldStoreForTests();
  resetCustomRecordStoreForTests();
});

describe('custom record routes', () => {
  it('validates custom record type definitions', async () => {
    const server = await buildCustomRecordTestServer();
    const response = await server.inject({
      method: 'POST',
      url: '/v1/custom-record-types/validate',
      payload: contractType,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      valid: true,
      issues: [],
    });
  });

  it('creates, lists, and exposes custom record type ontology', async () => {
    const server = await buildCustomRecordTestServer();
    const createResponse = await createRecordType(server);

    expect(createResponse.statusCode).toBe(201);
    expect(createResponse.json().customRecordType).toMatchObject({
      organizationId: 'org_123',
      recordKey: 'customer_contract',
      lifecycle: 'active',
    });

    const id = createResponse.json().customRecordType.id;
    const listResponse = await server.inject({
      method: 'GET',
      url: '/v1/custom-record-types?recordKey=customer_contract',
    });

    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json().count).toBe(1);

    const ontologyResponse = await server.inject({
      method: 'GET',
      url: `/v1/custom-record-types/${id}/ontology`,
    });

    expect(ontologyResponse.statusCode).toBe(200);
    expect(ontologyResponse.json().ontologyRecord).toMatchObject({
      key: 'customer_contract',
      storage: 'custom_record',
      extensionOf: 'custom_record',
    });
  });

  it('rejects non-admin custom record type writes', async () => {
    const server = await buildCustomRecordTestServer(regularUser);
    const response = await server.inject({
      method: 'POST',
      url: '/v1/custom-record-types',
      payload: contractType,
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('FORBIDDEN');
  });

  it('validates custom record values against the selected type', async () => {
    const server = await buildCustomRecordTestServer();
    await createRecordType(server);

    const response = await server.inject({
      method: 'POST',
      url: '/v1/custom-records/validate',
      payload: {
        recordKey: 'customer_contract',
        values: {
          contractName: 'MSA 2026',
          customerId: 'customer_123',
          status: 'active',
        },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      valid: true,
      issues: [],
      normalizedValues: {
        contractName: 'MSA 2026',
        customerId: 'customer_123',
        status: 'active',
      },
    });
  });

  it('creates, updates, lists, and deletes custom records', async () => {
    const server = await buildCustomRecordTestServer();
    await createRecordType(server);

    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/custom-records',
      payload: {
        recordKey: 'customer_contract',
        values: {
          contractName: 'MSA 2026',
          customerId: 'customer_123',
          status: 'draft',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);
    expect(createResponse.json().customRecord).toMatchObject({
      recordKey: 'customer_contract',
      name: 'MSA 2026',
      values: {
        status: 'draft',
      },
    });

    const id = createResponse.json().customRecord.id;
    const updateResponse = await server.inject({
      method: 'PUT',
      url: `/v1/custom-records/${id}`,
      payload: {
        values: {
          status: 'active',
        },
      },
    });

    expect(updateResponse.statusCode).toBe(200);
    expect(updateResponse.json().customRecord.values.status).toBe('active');

    const listResponse = await server.inject({
      method: 'GET',
      url: '/v1/custom-records?recordKey=customer_contract',
    });

    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json().count).toBe(1);

    const deleteResponse = await server.inject({
      method: 'DELETE',
      url: `/v1/custom-records/${id}`,
    });

    expect(deleteResponse.statusCode).toBe(204);
  });

  it('enforces custom field definitions on custom record writes', async () => {
    const server = await buildCustomRecordTestServer();
    await createRecordType(server);
    const fieldResponse = await server.inject({
      method: 'POST',
      url: '/v1/custom-field-definitions',
      payload: {
        recordKey: 'customer_contract',
        fieldKey: 'approvalStatus',
        label: 'Approval Status',
        type: 'enum',
        required: true,
        validation: {
          enumValues: ['pending', 'approved'],
        },
      },
    });

    expect(fieldResponse.statusCode).toBe(201);

    const invalidResponse = await server.inject({
      method: 'POST',
      url: '/v1/custom-records',
      payload: {
        recordKey: 'customer_contract',
        values: {
          contractName: 'MSA 2026',
          customerId: 'customer_123',
          status: 'draft',
        },
        customFields: {
          approvalStatus: 'rejected',
        },
      },
    });

    expect(invalidResponse.statusCode).toBe(422);
    expect(invalidResponse.json().error.details[0].code).toBe('enum_value_not_allowed');

    const createResponse = await server.inject({
      method: 'POST',
      url: '/v1/custom-records',
      payload: {
        recordKey: 'customer_contract',
        values: {
          contractName: 'MSA 2026',
          customerId: 'customer_123',
          status: 'draft',
        },
        customFields: {
          approvalStatus: 'pending',
        },
      },
    });

    expect(createResponse.statusCode).toBe(201);
    expect(createResponse.json().customRecord.customFields).toEqual({
      approvalStatus: 'pending',
    });
  });

  it('auto-numbers custom records sequentially and blocks deleting in-use custom record types', async () => {
    const server = await buildCustomRecordTestServer();
    const autoTypeRes = await server.inject({
      method: 'POST',
      url: '/v1/custom-record-types',
      payload: {
        recordKey: 'support_ticket',
        label: 'Support Ticket',
        pluralLabel: 'Support Tickets',
        numbering: {
          mode: 'auto',
          prefix: 'TKT-',
          nextNumber: 1,
          minDigits: 4,
        },
        fields: [
          {
            key: 'summary',
            label: 'Summary',
            type: 'string',
            required: true,
            searchable: true,
          },
        ],
      },
    });
    expect(autoTypeRes.statusCode).toBe(201);
    const typeId = autoTypeRes.json().customRecordType.id;

    const first = await server.inject({
      method: 'POST',
      url: '/v1/custom-records',
      payload: { recordKey: 'support_ticket', values: { summary: 'First issue' } },
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().customRecord.name).toBe('TKT-0001');

    const second = await server.inject({
      method: 'POST',
      url: '/v1/custom-records',
      payload: { recordKey: 'support_ticket', values: { summary: 'Second issue' } },
    });
    expect(second.statusCode).toBe(201);
    expect(second.json().customRecord.name).toBe('TKT-0002');

    const deleteTypeRes = await server.inject({
      method: 'DELETE',
      url: `/v1/custom-record-types/${typeId}`,
    });
    expect(deleteTypeRes.statusCode).toBe(409);
    expect(deleteTypeRes.json().error.code).toBe('CUSTOM_RECORD_TYPE_IN_USE');
  });

  it('delegates atomic auto-numbering to injected PostgresCustomRecordStore', async () => {
    const typeRow = {
      id: '33333333-3333-4333-8333-333333333333',
      organizationId: 'org_123',
      recordKey: 'work_order',
      label: 'Work Order',
      pluralLabel: 'Work Orders',
      lifecycle: 'active' as const,
      fields: [
        {
          key: 'title',
          label: 'Title',
          type: 'string',
          required: true,
          readOnly: false,
          searchable: true,
          filterable: true,
          sortable: true,
          validation: {},
        },
      ],
      relationships: [],
      permissions: { readRoles: [], writeRoles: [], adminRoles: [] },
      numbering: { mode: 'auto' as const, prefix: 'WO-', nextNumber: 7, minDigits: 4 },
      searchable: true,
      auditEnabled: true,
      evented: true,
      createdBy: adminUser.entityId,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const mockRepo = {
      listCustomRecordTypes: vi.fn(async () => [typeRow]),
      getCustomRecordTypeById: vi.fn(async () => typeRow),
      getCustomRecordTypeByKey: vi.fn(async () => typeRow),
      createCustomRecordType: vi.fn(async () => typeRow),
      updateCustomRecordType: vi.fn(async () => typeRow),
      allocateNextCustomRecordNumber: vi.fn(async () => ({
        allocatedNumber: 7,
        formattedName: 'WO-0007',
        recordType: { ...typeRow, numbering: { ...typeRow.numbering, nextNumber: 8 } },
      })),
      deleteCustomRecordType: vi.fn(async () => true),
      listCustomRecords: vi.fn(async () => []),
      hasCustomRecordsForType: vi.fn(async () => false),
      getCustomRecordById: vi.fn(async () => null),
      createCustomRecord: vi.fn(async (orgId: string, input: any) => ({
        ...input,
        organizationId: orgId,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      })),
      updateCustomRecord: vi.fn(async () => null),
      deleteCustomRecord: vi.fn(async () => true),
    };

    const server = Fastify();
    await server.register(registerCustomRecordRoutes, {
      resolveUser: async () => adminUser,
      store: new PostgresCustomRecordStore(mockRepo),
    });

    const createRes = await server.inject({
      method: 'POST',
      url: '/v1/custom-records',
      payload: {
        recordKey: 'work_order',
        values: { title: 'Replace HVAC unit' },
      },
    });

    expect(createRes.statusCode).toBe(201);
    expect(mockRepo.allocateNextCustomRecordNumber).toHaveBeenCalledWith('org_123', typeRow.id);
    expect(createRes.json().customRecord.name).toBe('WO-0007');
  });
});
