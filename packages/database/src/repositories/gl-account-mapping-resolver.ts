import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { accounts } from '../db/schema/accounts';
import { glAccountMappings } from '../db/schema/gl-account-mappings';
import type { LedgerExecutor } from './gl-ledger-repository';

/**
 * Resolves posting accounts from gl_account_mappings.
 *
 * A mapping names a role ("direct_labor", "deferred_revenue") for a kind of
 * transaction and may be restricted to a subsidiary, department, class,
 * location or item. The most specific matching mapping wins, then the highest
 * priority; a mapping flagged as default is the last resort.
 */
export interface GlAccountMappingCandidate {
  accountRole: string;
  accountId: string;
  subsidiaryId: string | null;
  departmentId: string | null;
  classId: string | null;
  locationId: string | null;
  itemId: string | null;
  priority: number;
  isDefault: boolean;
}

export interface GlAccountMappingContext {
  subsidiaryId: string;
  departmentId?: string | null;
  classId?: string | null;
  locationId?: string | null;
  itemId?: string | null;
}

export async function loadGlAccountMappingCandidates(
  executor: Pick<LedgerExecutor, 'select'>,
  organizationId: string,
  transactionType: string,
  roles: string[],
): Promise<GlAccountMappingCandidate[]> {
  return executor
    .select({
      accountRole: glAccountMappings.accountType,
      accountId: accounts.id,
      subsidiaryId: glAccountMappings.subsidiaryId,
      departmentId: glAccountMappings.departmentId,
      classId: glAccountMappings.classId,
      locationId: glAccountMappings.locationId,
      itemId: glAccountMappings.itemId,
      priority: glAccountMappings.priority,
      isDefault: glAccountMappings.isDefault,
    })
    .from(glAccountMappings)
    .innerJoin(
      accounts,
      and(
        eq(accounts.organizationId, organizationId),
        eq(accounts.accountNumber, glAccountMappings.glAccountCode),
        eq(accounts.isActive, true),
      ),
    )
    .where(
      and(
        eq(glAccountMappings.organizationId, organizationId),
        eq(glAccountMappings.transactionType, transactionType),
        eq(glAccountMappings.isActive, true),
        inArray(glAccountMappings.accountType, roles),
      ),
    )
    .orderBy(desc(glAccountMappings.priority), asc(glAccountMappings.id));
}

const DIMENSIONS = ['subsidiaryId', 'departmentId', 'classId', 'locationId', 'itemId'] as const;

function specificity(candidate: GlAccountMappingCandidate): number {
  return DIMENSIONS.filter((dimension) => candidate[dimension] !== null).length;
}

/** Returns the account id for `role` in this context, or null when nothing maps. */
export function resolveMappedAccount(
  candidates: GlAccountMappingCandidate[],
  role: string,
  context: GlAccountMappingContext,
): string | null {
  let best: GlAccountMappingCandidate | null = null;
  for (const candidate of candidates) {
    if (candidate.accountRole !== role) continue;
    const matches = DIMENSIONS.every(
      (dimension) =>
        candidate[dimension] === null || candidate[dimension] === (context[dimension] ?? null),
    );
    if (!matches) continue;
    if (
      !best ||
      // An explicit default never beats a targeted mapping.
      Number(best.isDefault) > Number(candidate.isDefault) ||
      (best.isDefault === candidate.isDefault &&
        (specificity(candidate) > specificity(best) ||
          (specificity(candidate) === specificity(best) && candidate.priority > best.priority)))
    ) {
      best = candidate;
    }
  }
  return best?.accountId ?? null;
}
