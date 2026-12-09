import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ServiceError,
  formatTieOutMarkdown,
  mapNetSuiteGlImpactBatch,
  parseDeferredRevenueTieOutRequest,
  parseNetSuiteMirrorPreviewRequest,
  parseTrialBalanceTieOutRequest,
  reconcileDeferredRevenueWaterfall,
  reconcileTrialBalance,
} from '@glapi/api-service';
import { getRequestUser } from './auth';

type RouteUser = {
  organizationId: string;
  entityId?: string | null;
  id?: string;
  role?: string;
};

export interface NetSuiteMirrorRouteOptions {
  resolveUser?: (request: FastifyRequest) => Promise<RouteUser>;
}

function resolveTenantOrganizationId(
  user: RouteUser,
  requestedOrganizationId?: string,
): string {
  const tenantOrgId = String(user.organizationId);
  if (requestedOrganizationId && requestedOrganizationId !== tenantOrgId) {
    throw new ServiceError(
      'Requested organizationId does not match authenticated organization context',
      'ORGANIZATION_MISMATCH',
      403,
      {
        authenticatedOrganizationId: tenantOrgId,
        requestedOrganizationId,
      },
    );
  }
  return tenantOrgId;
}

function wantsMarkdown(request: FastifyRequest, bodyFlag: boolean): boolean {
  if (bodyFlag) return true;
  const query = request.query as { format?: string; includeMarkdown?: string } | undefined;
  return (
    query?.format?.toLowerCase() === 'markdown' ||
    query?.includeMarkdown?.toLowerCase() === 'true'
  );
}

function sendError(reply: FastifyReply, error: unknown) {
  if (error instanceof ServiceError) {
    return reply.status(error.statusCode).send({ error: error.toApiError() });
  }
  throw error;
}

async function invoke(reply: FastifyReply, operation: () => Promise<unknown>) {
  try {
    return await operation();
  } catch (error) {
    return sendError(reply, error);
  }
}

export async function registerNetSuiteMirrorRoutes(
  server: FastifyInstance,
  options: NetSuiteMirrorRouteOptions = {},
): Promise<void> {
  const resolveUser = options.resolveUser ?? getRequestUser;

  /**
   * Dry-run preview: maps NetSuite SuiteQL GL impact rows into canonical GLAPI
   * mirror journal batches, verifies double-entry balance and deterministic
   * Idempotency-Keys, and enforces write-authority policy without mutating DB.
   */
  server.post('/v1/netsuite-mirror/preview', async (request, reply) =>
    invoke(reply, async () => {
      const user = await resolveUser(request);
      const payload = parseNetSuiteMirrorPreviewRequest(request.body ?? {});
      const organizationId = resolveTenantOrganizationId(user, payload.organizationId);

      return mapNetSuiteGlImpactBatch({
        organizationId,
        netsuiteAccountId: payload.netsuiteAccountId,
        writeAuthorityMode: payload.writeAuthorityMode,
        domain: payload.domain,
        writeSource: payload.writeSource,
        batchVersion: payload.batchVersion,
        strictBalance: payload.strictBalance,
        lines: payload.lines,
      });
    }),
  );

  /**
   * Trial Balance tie-out: reconciles NetSuite GL impact lines against GLAPI
   * ledger lines at penny precision, returning JSON + optional Markdown report.
   */
  server.post('/v1/netsuite-mirror/tie-out/trial-balance', async (request, reply) =>
    invoke(reply, async () => {
      const user = await resolveUser(request);
      const payload = parseTrialBalanceTieOutRequest(request.body ?? {});
      const organizationId = resolveTenantOrganizationId(user, payload.organizationId);

      const report = reconcileTrialBalance(payload.netsuiteLines, payload.glapiLines, {
        organizationId,
        toleranceCents: payload.toleranceCents,
        includeSegments: payload.includeSegments,
      });

      const includeMarkdown = wantsMarkdown(request, payload.includeMarkdown);
      return includeMarkdown
        ? { report, markdown: formatTieOutMarkdown(report) }
        : { report };
    }),
  );

  /**
   * Carrot Systems ASC 606 Deferred Revenue waterfall tie-out: validates
   * Beginning + Billed - Recognized = Ending on both NetSuite ARM and GLAPI
   * schedules and reconciles per arrangement.
   */
  server.post('/v1/netsuite-mirror/tie-out/deferred-revenue', async (request, reply) =>
    invoke(reply, async () => {
      const user = await resolveUser(request);
      const payload = parseDeferredRevenueTieOutRequest(request.body ?? {});
      const organizationId = resolveTenantOrganizationId(user, payload.organizationId);

      const report = reconcileDeferredRevenueWaterfall(
        payload.netsuiteArm,
        payload.glapiSchedules,
        {
          organizationId,
          toleranceCents: payload.toleranceCents,
        },
      );

      const includeMarkdown = wantsMarkdown(request, payload.includeMarkdown);
      return includeMarkdown
        ? { report, markdown: formatTieOutMarkdown(report) }
        : { report };
    }),
  );
}
