import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ONTOLOGY_REGISTRY, type OntologyRegistry } from '@glapi/types/ontology';
import { compileCustomRecordOntologyRecord } from '@glapi/types/custom-records';
import {
  compileSavedSearchQueryPlan,
  createSavedSearchSchema,
  runSavedSearchSchema,
  savedSearchDefinitionSchema,
  updateSavedSearchSchema,
  validateSavedSearchDefinition,
  type SavedSearch,
  type SavedSearchQueryPlan,
} from '@glapi/types/saved-searches';
import { SavedSearchExecutionError } from '@glapi/database';
import { resolveRequestUser } from './auth';
import {
  getDefaultCustomRecordStore,
  type CustomRecordStore,
} from './custom-record-store';
import {
  getDefaultSavedSearchStore,
  resetSavedSearchStore,
  type SavedSearchStore,
} from './saved-search-store';

type SavedSearchRouteUser = {
  entityId?: string;
  organizationId: string;
  role?: 'user' | 'admin' | string;
};

export type SavedSearchRouteOptions = {
  resolveUser?: (request: FastifyRequest) => Promise<SavedSearchRouteUser>;
  store?: SavedSearchStore;
  customRecordStore?: CustomRecordStore;
};

type SavedSearchParams = {
  id: string;
};

type SavedSearchListQuery = {
  recordKey?: string;
  visibility?: string;
};

const VALID_EXECUTION_MODES = new Set(['plan', 'planned', 'execute', 'executed']);

function actorId(user: SavedSearchRouteUser): string {
  return String(user.entityId ?? 'system');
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

function canRead(search: SavedSearch, user: SavedSearchRouteUser): boolean {
  if (search.visibility === 'system' || search.visibility === 'shared') return true;
  return search.createdBy === actorId(user);
}

function canWrite(search: SavedSearch, user: SavedSearchRouteUser): boolean {
  if (search.visibility === 'system') return user.role === 'admin';
  return search.createdBy === actorId(user) || user.role === 'admin';
}

function parseExecutionMode(rawBody: unknown): {
  valid: boolean;
  execute: boolean;
  raw?: unknown;
} {
  if (!rawBody || typeof rawBody !== 'object') {
    return { valid: true, execute: false };
  }

  const record = rawBody as Record<string, unknown>;
  const rawMode = record.executionMode ?? record.mode;
  if (rawMode === undefined) {
    return { valid: true, execute: false };
  }

  if (typeof rawMode !== 'string' || !VALID_EXECUTION_MODES.has(rawMode)) {
    return { valid: false, execute: false, raw: rawMode };
  }

  return {
    valid: true,
    execute: rawMode === 'execute' || rawMode === 'executed',
  };
}

export function resetSavedSearchStoreForTests(): void {
  resetSavedSearchStore();
}

export async function registerSavedSearchRoutes(
  server: FastifyInstance,
  options: SavedSearchRouteOptions = {},
): Promise<void> {
  const getUser = options.resolveUser ?? resolveRequestUser;
  const store = options.store ?? getDefaultSavedSearchStore();
  const customRecordStore = options.customRecordStore ?? getDefaultCustomRecordStore();

  const buildRegistryForOrg = async (organizationId: string): Promise<OntologyRegistry> => {
    const customTypes = await customRecordStore.listTypes(organizationId);
    const activeTypes = customTypes.filter((recordType) => recordType.lifecycle !== 'deprecated');
    if (activeTypes.length === 0) {
      return ONTOLOGY_REGISTRY;
    }

    return {
      version: ONTOLOGY_REGISTRY.version,
      records: [
        ...ONTOLOGY_REGISTRY.records,
        ...activeTypes.map(compileCustomRecordOntologyRecord),
      ],
    };
  };

  const executeOrPlan = async (
    reply: FastifyReply,
    organizationId: string,
    plan: SavedSearchQueryPlan,
    page: number,
    parameters: Record<string, unknown>,
    shouldExecute: boolean,
  ) => {
    if (!shouldExecute) {
      return {
        executionMode: 'planned' as const,
        executed: false,
        plan,
        queryPlan: plan,
        rows: [],
        page,
        pageSize: plan.pageSize,
        totalRows: 0,
        totalCount: 0,
      };
    }

    try {
      const result = await store.executePlan(organizationId, plan, {
        page,
        pageSize: plan.pageSize,
        parameters,
      });

      return {
        executionMode: 'executed' as const,
        executed: true,
        plan: result.queryPlan,
        queryPlan: result.queryPlan,
        rows: result.rows,
        page: result.page,
        pageSize: result.pageSize,
        totalRows: result.totalCount,
        totalCount: result.totalCount,
      };
    } catch (error) {
      if (error instanceof SavedSearchExecutionError) {
        return sendError(reply, 422, error.code, error.message);
      }
      throw error;
    }
  };

  server.get<{ Querystring: SavedSearchListQuery }>(
    '/v1/saved-searches',
    async (request) => {
      const user = await getUser(request);
      const searches = await store.list(user.organizationId, {
        recordKey: request.query.recordKey,
        visibility: request.query.visibility,
        actorId: actorId(user),
      });

      return {
        count: searches.length,
        savedSearches: searches,
      };
    },
  );

  server.post('/v1/saved-searches/validate', async (request) => {
    const user = await getUser(request);
    const registry = await buildRegistryForOrg(user.organizationId);
    const body = request.body as { definition?: unknown };
    return validateSavedSearchDefinition(body.definition ?? body, registry);
  });

  server.post('/v1/saved-searches/run', async (request, reply) => {
    const user = await getUser(request);
    const modeCheck = parseExecutionMode(request.body);
    if (!modeCheck.valid) {
      return sendError(
        reply,
        400,
        'BAD_REQUEST',
        `Invalid executionMode "${String(modeCheck.raw)}". Expected "plan", "planned", "execute", or "executed".`,
      );
    }

    const body = runSavedSearchSchema.safeParse(request.body ?? {});
    if (!body.success || !body.data.definition) {
      return sendError(
        reply,
        400,
        'BAD_REQUEST',
        'A saved search definition is required',
        body.success ? undefined : body.error.flatten(),
      );
    }

    const registry = await buildRegistryForOrg(user.organizationId);
    const validation = validateSavedSearchDefinition(body.data.definition, registry);
    if (!validation.valid) {
      return sendError(reply, 422, 'VALIDATION_FAILED', 'Saved search definition is invalid', validation.issues);
    }

    const definition = savedSearchDefinitionSchema.parse(body.data.definition);
    const plan = compileSavedSearchQueryPlan(
      {
        ...definition,
        pageSize: body.data.pageSize ?? definition.pageSize,
      },
      registry,
    );

    return executeOrPlan(
      reply,
      user.organizationId,
      plan,
      body.data.page,
      body.data.parameters,
      modeCheck.execute,
    );
  });

  server.post('/v1/saved-searches', async (request, reply) => {
    const user = await getUser(request);
    const parsed = createSavedSearchSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendError(reply, 400, 'BAD_REQUEST', 'Invalid saved search payload', parsed.error.flatten());
    }

    if (parsed.data.visibility === 'system' && user.role !== 'admin') {
      return sendError(reply, 403, 'FORBIDDEN', 'Only admins can create system saved searches');
    }

    const registry = await buildRegistryForOrg(user.organizationId);
    const validation = validateSavedSearchDefinition(parsed.data.definition, registry);
    if (!validation.valid) {
      return sendError(reply, 422, 'VALIDATION_FAILED', 'Saved search definition is invalid', validation.issues);
    }

    const now = new Date().toISOString();
    const savedSearch: SavedSearch = {
      id: randomUUID(),
      organizationId: user.organizationId,
      name: parsed.data.name,
      description: parsed.data.description,
      visibility: parsed.data.visibility,
      definition: parsed.data.definition,
      createdBy: actorId(user),
      createdAt: now,
      updatedAt: now,
    };

    const created = await store.create(user.organizationId, savedSearch);
    return reply.status(201).send({ savedSearch: created });
  });

  server.get<{ Params: SavedSearchParams }>(
    '/v1/saved-searches/:id',
    async (request, reply) => {
      const user = await getUser(request);
      const savedSearch = await store.getById(user.organizationId, request.params.id);
      if (!savedSearch || !canRead(savedSearch, user)) {
        return sendError(reply, 404, 'NOT_FOUND', `Saved search "${request.params.id}" was not found`);
      }

      return { savedSearch };
    },
  );

  server.put<{ Params: SavedSearchParams }>(
    '/v1/saved-searches/:id',
    async (request, reply) => {
      const user = await getUser(request);
      const existing = await store.getById(user.organizationId, request.params.id);
      if (!existing || !canRead(existing, user)) {
        return sendError(reply, 404, 'NOT_FOUND', `Saved search "${request.params.id}" was not found`);
      }

      if (!canWrite(existing, user)) {
        return sendError(reply, 403, 'FORBIDDEN', 'You cannot update this saved search');
      }

      const parsed = updateSavedSearchSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendError(reply, 400, 'BAD_REQUEST', 'Invalid saved search payload', parsed.error.flatten());
      }

      if (parsed.data.visibility === 'system' && user.role !== 'admin') {
        return sendError(reply, 403, 'FORBIDDEN', 'Only admins can promote saved searches to system visibility');
      }

      const nextDefinition = parsed.data.definition ?? existing.definition;
      const registry = await buildRegistryForOrg(user.organizationId);
      const validation = validateSavedSearchDefinition(nextDefinition, registry);
      if (!validation.valid) {
        return sendError(reply, 422, 'VALIDATION_FAILED', 'Saved search definition is invalid', validation.issues);
      }

      const updated = await store.update(user.organizationId, existing.id, {
        ...existing,
        ...parsed.data,
        definition: nextDefinition,
        updatedAt: new Date().toISOString(),
      });
      if (!updated) {
        return sendError(reply, 404, 'NOT_FOUND', `Saved search "${request.params.id}" was not found`);
      }

      return { savedSearch: updated };
    },
  );

  server.delete<{ Params: SavedSearchParams }>(
    '/v1/saved-searches/:id',
    async (request, reply) => {
      const user = await getUser(request);
      const existing = await store.getById(user.organizationId, request.params.id);
      if (!existing || !canRead(existing, user)) {
        return sendError(reply, 404, 'NOT_FOUND', `Saved search "${request.params.id}" was not found`);
      }

      if (!canWrite(existing, user)) {
        return sendError(reply, 403, 'FORBIDDEN', 'You cannot delete this saved search');
      }

      await store.delete(user.organizationId, request.params.id);
      return reply.status(204).send();
    },
  );

  server.post<{ Params: SavedSearchParams }>(
    '/v1/saved-searches/:id/run',
    async (request, reply) => {
      const user = await getUser(request);
      const savedSearch = await store.getById(user.organizationId, request.params.id);
      if (!savedSearch || !canRead(savedSearch, user)) {
        return sendError(reply, 404, 'NOT_FOUND', `Saved search "${request.params.id}" was not found`);
      }

      const modeCheck = parseExecutionMode(request.body);
      if (!modeCheck.valid) {
        return sendError(
          reply,
          400,
          'BAD_REQUEST',
          `Invalid executionMode "${String(modeCheck.raw)}". Expected "plan", "planned", "execute", or "executed".`,
        );
      }

      const body = runSavedSearchSchema.safeParse(request.body ?? {});
      if (!body.success) {
        return sendError(reply, 400, 'BAD_REQUEST', 'Invalid run payload', body.error.flatten());
      }

      const registry = await buildRegistryForOrg(user.organizationId);
      const definition = {
        ...savedSearch.definition,
        pageSize: body.data.pageSize ?? savedSearch.definition.pageSize,
      };
      const plan = compileSavedSearchQueryPlan(definition, registry);

      return executeOrPlan(
        reply,
        user.organizationId,
        plan,
        body.data.page,
        body.data.parameters,
        modeCheck.execute,
      );
    },
  );
}
