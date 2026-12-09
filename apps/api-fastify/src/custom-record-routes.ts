import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { validateCustomFieldValues } from '@glapi/types/custom-fields';
import {
  compileCustomRecordOntologyRecord,
  createCustomRecordSchema,
  createCustomRecordTypeDefinitionSchema,
  customRecordValuesValidationInputSchema,
  updateCustomRecordSchema,
  updateCustomRecordTypeDefinitionSchema,
  validateCustomRecordTypeDefinition,
  validateCustomRecordValues,
  type CustomRecord,
  type CustomRecordTypeDefinition,
} from '@glapi/types/custom-records';
import { resolveRequestUser } from './auth';
import {
  getDefaultCustomFieldStore,
  type CustomFieldStore,
} from './custom-field-store';
import {
  getDefaultCustomRecordStore,
  resetCustomRecordStore,
  type CustomRecordStore,
} from './custom-record-store';

type CustomRecordRouteUser = {
  entityId?: string;
  organizationId: string;
  role?: 'user' | 'admin' | string;
};

export type CustomRecordRouteOptions = {
  resolveUser?: (request: FastifyRequest) => Promise<CustomRecordRouteUser>;
  store?: CustomRecordStore;
  customFieldStore?: CustomFieldStore;
};

type IdParams = {
  id: string;
};

type CustomRecordTypeListQuery = {
  recordKey?: string;
  lifecycle?: string;
};

type CustomRecordListQuery = {
  recordTypeId?: string;
  recordKey?: string;
  lifecycle?: string;
};

function actorId(user: CustomRecordRouteUser): string {
  return String(user.entityId ?? 'system');
}

function isAdmin(user: CustomRecordRouteUser): boolean {
  return user.role === 'admin';
}

function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
) {
  return reply.status(statusCode).send({
    error: {
      code,
      message,
      details,
    },
  });
}

function nameFromRecordValues(
  recordType: CustomRecordTypeDefinition,
  values: Record<string, unknown>,
): string | undefined {
  if (recordType.nameFieldKey) {
    const value = values[recordType.nameFieldKey];
    if (typeof value === 'string' || typeof value === 'number') {
      return String(value);
    }
  }
  return undefined;
}

export function resetCustomRecordStoreForTests(): void {
  resetCustomRecordStore();
}

export async function registerCustomRecordRoutes(
  server: FastifyInstance,
  options: CustomRecordRouteOptions = {},
): Promise<void> {
  const getUser = options.resolveUser ?? resolveRequestUser;
  const store = options.store ?? getDefaultCustomRecordStore();
  const customFieldStore = options.customFieldStore ?? getDefaultCustomFieldStore();

  const findType = async (
    user: CustomRecordRouteUser,
    input: { recordTypeId?: string; recordKey?: string },
  ): Promise<CustomRecordTypeDefinition | undefined> => {
    if (input.recordTypeId) {
      return store.getTypeById(user.organizationId, input.recordTypeId);
    }
    if (input.recordKey) {
      return store.getTypeByKey(user.organizationId, input.recordKey);
    }
    return undefined;
  };

  server.get<{ Querystring: CustomRecordTypeListQuery }>(
    '/v1/custom-record-types',
    async (request) => {
      const user = await getUser(request);
      const customRecordTypes = await store.listTypes(user.organizationId, {
        recordKey: request.query.recordKey,
        lifecycle: request.query.lifecycle,
      });

      return {
        count: customRecordTypes.length,
        customRecordTypes,
      };
    },
  );

  server.post('/v1/custom-record-types/validate', async (request) => {
    const user = await getUser(request);
    const existingTypes = await store.listTypes(user.organizationId);
    return validateCustomRecordTypeDefinition(request.body, existingTypes);
  });

  server.post('/v1/custom-record-types', async (request, reply) => {
    const user = await getUser(request);
    if (!isAdmin(user)) {
      return sendError(reply, 403, 'FORBIDDEN', 'Only admins can create custom record types');
    }

    const parsed = createCustomRecordTypeDefinitionSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 400, 'BAD_REQUEST', 'Invalid custom record type payload', parsed.error.flatten());
    }

    const existingTypes = await store.listTypes(user.organizationId);
    const validation = validateCustomRecordTypeDefinition(parsed.data, existingTypes);
    if (!validation.valid) {
      return sendError(reply, 422, 'VALIDATION_FAILED', 'Custom record type is invalid', validation.issues);
    }

    const now = new Date().toISOString();
    const customRecordType: CustomRecordTypeDefinition = {
      id: randomUUID(),
      organizationId: user.organizationId,
      ...parsed.data,
      createdBy: actorId(user),
      createdAt: now,
      updatedAt: now,
    };

    const created = await store.createType(user.organizationId, customRecordType);
    return reply.status(201).send({ customRecordType: created });
  });

  server.get<{ Params: IdParams }>(
    '/v1/custom-record-types/:id',
    async (request, reply) => {
      const user = await getUser(request);
      const customRecordType = await store.getTypeById(user.organizationId, request.params.id);
      if (!customRecordType) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom record type "${request.params.id}" was not found`);
      }

      return { customRecordType };
    },
  );

  server.get<{ Params: IdParams }>(
    '/v1/custom-record-types/:id/ontology',
    async (request, reply) => {
      const user = await getUser(request);
      const customRecordType = await store.getTypeById(user.organizationId, request.params.id);
      if (!customRecordType) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom record type "${request.params.id}" was not found`);
      }

      return { ontologyRecord: compileCustomRecordOntologyRecord(customRecordType) };
    },
  );

  server.put<{ Params: IdParams }>(
    '/v1/custom-record-types/:id',
    async (request, reply) => {
      const user = await getUser(request);
      if (!isAdmin(user)) {
        return sendError(reply, 403, 'FORBIDDEN', 'Only admins can update custom record types');
      }

      const existing = await store.getTypeById(user.organizationId, request.params.id);
      if (!existing) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom record type "${request.params.id}" was not found`);
      }

      const parsed = updateCustomRecordTypeDefinitionSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendError(reply, 400, 'BAD_REQUEST', 'Invalid custom record type payload', parsed.error.flatten());
      }

      const candidate = {
        ...existing,
        ...parsed.data,
      };
      const existingTypes = await store.listTypes(user.organizationId);
      const validation = validateCustomRecordTypeDefinition(
        candidate,
        existingTypes.filter((recordType) => recordType.id !== existing.id),
      );
      if (!validation.valid) {
        return sendError(reply, 422, 'VALIDATION_FAILED', 'Custom record type is invalid', validation.issues);
      }

      const updated = await store.updateType(user.organizationId, existing.id, {
        ...candidate,
        updatedAt: new Date().toISOString(),
      });
      if (!updated) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom record type "${request.params.id}" was not found`);
      }

      return { customRecordType: updated };
    },
  );

  server.delete<{ Params: IdParams }>(
    '/v1/custom-record-types/:id',
    async (request, reply) => {
      const user = await getUser(request);
      if (!isAdmin(user)) {
        return sendError(reply, 403, 'FORBIDDEN', 'Only admins can delete custom record types');
      }

      const existing = await store.getTypeById(user.organizationId, request.params.id);
      if (!existing) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom record type "${request.params.id}" was not found`);
      }

      const hasRecords = await store.hasRecordsForType(user.organizationId, existing.id);
      if (hasRecords) {
        return sendError(
          reply,
          409,
          'CUSTOM_RECORD_TYPE_IN_USE',
          `Custom record type "${request.params.id}" has records and cannot be deleted`,
        );
      }

      await store.deleteType(user.organizationId, request.params.id);
      return reply.status(204).send();
    },
  );

  server.get<{ Querystring: CustomRecordListQuery }>(
    '/v1/custom-records',
    async (request) => {
      const user = await getUser(request);
      const customRecords = await store.listRecords(user.organizationId, {
        recordTypeId: request.query.recordTypeId,
        recordKey: request.query.recordKey,
        lifecycle: request.query.lifecycle,
      });

      return {
        count: customRecords.length,
        customRecords,
      };
    },
  );

  server.post('/v1/custom-records/validate', async (request, reply) => {
    const user = await getUser(request);
    const parsed = customRecordValuesValidationInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 400, 'BAD_REQUEST', 'Invalid custom record values payload', parsed.error.flatten());
    }

    const customRecordType = await findType(user, parsed.data);
    if (!customRecordType) {
      return sendError(reply, 404, 'NOT_FOUND', 'Custom record type was not found');
    }

    return validateCustomRecordValues(parsed.data, customRecordType);
  });

  server.post('/v1/custom-records', async (request, reply) => {
    const user = await getUser(request);
    const parsed = createCustomRecordSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 400, 'BAD_REQUEST', 'Invalid custom record payload', parsed.error.flatten());
    }

    const customRecordType = await findType(user, parsed.data);
    if (!customRecordType) {
      return sendError(reply, 404, 'NOT_FOUND', 'Custom record type was not found');
    }

    const validation = validateCustomRecordValues(parsed.data, customRecordType);
    if (!validation.valid) {
      return sendError(reply, 422, 'VALIDATION_FAILED', 'Custom record is invalid', validation.issues);
    }

    const customFieldDefinitions = await customFieldStore.list(user.organizationId);
    const customFieldValidation = validateCustomFieldValues(
      {
        recordKey: customRecordType.recordKey,
        values: parsed.data.customFields,
      },
      customFieldDefinitions,
    );
    if (!customFieldValidation.valid) {
      return sendError(reply, 422, 'VALIDATION_FAILED', 'Custom fields are invalid', customFieldValidation.issues);
    }

    let name = parsed.data.name ?? nameFromRecordValues(customRecordType, validation.normalizedValues);
    if (!name && customRecordType.numbering.mode === 'auto') {
      const allocated = await store.allocateNextNumber(user.organizationId, customRecordType.id);
      if (allocated) {
        name = allocated.formattedName;
      }
    }

    if (!name) {
      return sendError(reply, 422, 'VALIDATION_FAILED', 'Custom record name is required');
    }

    const now = new Date().toISOString();
    const customRecord: CustomRecord = {
      id: randomUUID(),
      organizationId: user.organizationId,
      recordTypeId: customRecordType.id,
      recordKey: customRecordType.recordKey,
      externalId: parsed.data.externalId,
      name,
      lifecycle: parsed.data.lifecycle,
      values: validation.normalizedValues,
      customFields: customFieldValidation.normalizedValues,
      createdBy: actorId(user),
      createdAt: now,
      updatedAt: now,
    };

    const created = await store.createRecord(user.organizationId, customRecord);
    return reply.status(201).send({ customRecord: created });
  });

  server.get<{ Params: IdParams }>(
    '/v1/custom-records/:id',
    async (request, reply) => {
      const user = await getUser(request);
      const customRecord = await store.getRecordById(user.organizationId, request.params.id);
      if (!customRecord) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom record "${request.params.id}" was not found`);
      }

      return { customRecord };
    },
  );

  server.put<{ Params: IdParams }>(
    '/v1/custom-records/:id',
    async (request, reply) => {
      const user = await getUser(request);
      const existing = await store.getRecordById(user.organizationId, request.params.id);
      if (!existing) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom record "${request.params.id}" was not found`);
      }

      const parsed = updateCustomRecordSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendError(reply, 400, 'BAD_REQUEST', 'Invalid custom record payload', parsed.error.flatten());
      }

      const customRecordType = await findType(user, { recordTypeId: existing.recordTypeId });
      if (!customRecordType) {
        return sendError(reply, 409, 'CUSTOM_RECORD_TYPE_MISSING', 'Custom record type was not found');
      }

      const values = parsed.data.values ? { ...existing.values, ...parsed.data.values } : existing.values;
      const customFields = parsed.data.customFields
        ? { ...existing.customFields, ...parsed.data.customFields }
        : existing.customFields;
      const name = parsed.data.name ?? nameFromRecordValues(customRecordType, values) ?? existing.name;
      const validation = validateCustomRecordValues({ name, values }, customRecordType);
      if (!validation.valid) {
        return sendError(reply, 422, 'VALIDATION_FAILED', 'Custom record is invalid', validation.issues);
      }

      const customFieldDefinitions = await customFieldStore.list(user.organizationId);
      const customFieldValidation = validateCustomFieldValues(
        {
          recordKey: customRecordType.recordKey,
          values: customFields,
        },
        customFieldDefinitions,
      );
      if (!customFieldValidation.valid) {
        return sendError(reply, 422, 'VALIDATION_FAILED', 'Custom fields are invalid', customFieldValidation.issues);
      }

      const updated = await store.updateRecord(user.organizationId, existing.id, {
        ...existing,
        ...parsed.data,
        name,
        values: validation.normalizedValues,
        customFields: customFieldValidation.normalizedValues,
        updatedAt: new Date().toISOString(),
      });
      if (!updated) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom record "${request.params.id}" was not found`);
      }

      return { customRecord: updated };
    },
  );

  server.delete<{ Params: IdParams }>(
    '/v1/custom-records/:id',
    async (request, reply) => {
      const user = await getUser(request);
      const deleted = await store.deleteRecord(user.organizationId, request.params.id);
      if (!deleted) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom record "${request.params.id}" was not found`);
      }

      return reply.status(204).send();
    },
  );
}
