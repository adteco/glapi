import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  createCustomFieldDefinitionSchema,
  customFieldValuesValidationInputSchema,
  updateCustomFieldDefinitionSchema,
  validateCustomFieldDefinition,
  validateCustomFieldValues,
  type CustomFieldDefinition,
} from '@glapi/types/custom-fields';
import { resolveRequestUser } from './auth';
import {
  getDefaultCustomFieldStore,
  resetCustomFieldStore,
  type CustomFieldStore,
} from './custom-field-store';
import {
  getDefaultCustomRecordStore,
  type CustomRecordStore,
} from './custom-record-store';

type CustomFieldRouteUser = {
  entityId?: string;
  organizationId: string;
  role?: 'user' | 'admin' | string;
};

export type CustomFieldRouteOptions = {
  resolveUser?: (request: FastifyRequest) => Promise<CustomFieldRouteUser>;
  store?: CustomFieldStore;
  customRecordStore?: CustomRecordStore;
};

type CustomFieldParams = {
  id: string;
};

type CustomFieldListQuery = {
  recordKey?: string;
  lifecycle?: string;
};

function actorId(user: CustomFieldRouteUser): string {
  return String(user.entityId ?? 'system');
}

function isAdmin(user: CustomFieldRouteUser): boolean {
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

export function resetCustomFieldStoreForTests(): void {
  resetCustomFieldStore();
}

export async function registerCustomFieldRoutes(
  server: FastifyInstance,
  options: CustomFieldRouteOptions = {},
): Promise<void> {
  const getUser = options.resolveUser ?? resolveRequestUser;
  const store = options.store ?? getDefaultCustomFieldStore();
  const customRecordStore = options.customRecordStore ?? getDefaultCustomRecordStore();

  const listDefinitions = (user: CustomFieldRouteUser): Promise<CustomFieldDefinition[]> =>
    store.list(user.organizationId);

  const customRecordKeys = async (user: CustomFieldRouteUser): Promise<string[]> => {
    const types = await customRecordStore.listTypes(user.organizationId);
    return types.map((recordType) => recordType.recordKey);
  };

  server.get<{ Querystring: CustomFieldListQuery }>(
    '/v1/custom-field-definitions',
    async (request) => {
      const user = await getUser(request);
      const definitions = await store.list(user.organizationId, {
        recordKey: request.query.recordKey,
        lifecycle: request.query.lifecycle,
      });

      return {
        count: definitions.length,
        customFieldDefinitions: definitions,
      };
    },
  );

  server.post('/v1/custom-field-definitions/validate', async (request) => {
    const user = await getUser(request);
    const [existingDefinitions, keys] = await Promise.all([
      listDefinitions(user),
      customRecordKeys(user),
    ]);
    return validateCustomFieldDefinition(
      request.body,
      existingDefinitions,
      { customRecordKeys: keys },
    );
  });

  server.post('/v1/custom-field-definitions/validate-values', async (request, reply) => {
    const user = await getUser(request);
    const parsed = customFieldValuesValidationInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 400, 'BAD_REQUEST', 'Invalid custom field values payload', parsed.error.flatten());
    }

    return validateCustomFieldValues(parsed.data, await listDefinitions(user));
  });

  server.post('/v1/custom-field-definitions', async (request, reply) => {
    const user = await getUser(request);
    if (!isAdmin(user)) {
      return sendError(reply, 403, 'FORBIDDEN', 'Only admins can create custom field definitions');
    }

    const parsed = createCustomFieldDefinitionSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 400, 'BAD_REQUEST', 'Invalid custom field definition payload', parsed.error.flatten());
    }

    const [existingDefinitions, keys] = await Promise.all([
      listDefinitions(user),
      customRecordKeys(user),
    ]);
    const validation = validateCustomFieldDefinition(
      parsed.data,
      existingDefinitions,
      { customRecordKeys: keys },
    );
    if (!validation.valid) {
      return sendError(reply, 422, 'VALIDATION_FAILED', 'Custom field definition is invalid', validation.issues);
    }

    const now = new Date().toISOString();
    const definition: CustomFieldDefinition = {
      id: randomUUID(),
      organizationId: user.organizationId,
      ...parsed.data,
      createdBy: actorId(user),
      createdAt: now,
      updatedAt: now,
    };

    const created = await store.create(user.organizationId, definition);
    return reply.status(201).send({ customFieldDefinition: created });
  });

  server.get<{ Params: CustomFieldParams }>(
    '/v1/custom-field-definitions/:id',
    async (request, reply) => {
      const user = await getUser(request);
      const definition = await store.getById(user.organizationId, request.params.id);
      if (!definition) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom field definition "${request.params.id}" was not found`);
      }

      return { customFieldDefinition: definition };
    },
  );

  server.put<{ Params: CustomFieldParams }>(
    '/v1/custom-field-definitions/:id',
    async (request, reply) => {
      const user = await getUser(request);
      if (!isAdmin(user)) {
        return sendError(reply, 403, 'FORBIDDEN', 'Only admins can update custom field definitions');
      }

      const existing = await store.getById(user.organizationId, request.params.id);
      if (!existing) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom field definition "${request.params.id}" was not found`);
      }

      const parsed = updateCustomFieldDefinitionSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendError(reply, 400, 'BAD_REQUEST', 'Invalid custom field definition payload', parsed.error.flatten());
      }

      const candidate = {
        ...existing,
        ...parsed.data,
      };
      const [allDefinitions, keys] = await Promise.all([
        listDefinitions(user),
        customRecordKeys(user),
      ]);
      const existingDefinitions = allDefinitions.filter((definition) => definition.id !== existing.id);
      const validation = validateCustomFieldDefinition(
        candidate,
        existingDefinitions,
        { customRecordKeys: keys },
      );
      if (!validation.valid) {
        return sendError(reply, 422, 'VALIDATION_FAILED', 'Custom field definition is invalid', validation.issues);
      }

      const updated = await store.update(user.organizationId, existing.id, {
        ...candidate,
        updatedAt: new Date().toISOString(),
      });
      if (!updated) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom field definition "${request.params.id}" was not found`);
      }

      return { customFieldDefinition: updated };
    },
  );

  server.delete<{ Params: CustomFieldParams }>(
    '/v1/custom-field-definitions/:id',
    async (request, reply) => {
      const user = await getUser(request);
      if (!isAdmin(user)) {
        return sendError(reply, 403, 'FORBIDDEN', 'Only admins can delete custom field definitions');
      }

      const deleted = await store.delete(user.organizationId, request.params.id);
      if (!deleted) {
        return sendError(reply, 404, 'NOT_FOUND', `Custom field definition "${request.params.id}" was not found`);
      }

      return reply.status(204).send();
    },
  );
}
