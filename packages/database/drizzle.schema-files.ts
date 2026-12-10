import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Schema files drizzle-kit should read.
 *
 * Eight files in src/db/schema are superseded definitions of tables that a
 * newer file also defines. Given both, drizzle-kit keeps the older shape:
 * revenue_schedules without organization_id or status, for example. A database
 * pushed that way then disagrees with what the repositories query, and with
 * every database built by the SQL migrations. The superseded files stay in the
 * tree because schema/index.ts still re-exports enums from them.
 */
export const SUPERSEDED_SCHEMA_FILES = new Set([
  'activityCodes.ts', // activity-codes.ts
  'contract_ssp_allocations.ts', // contract-ssp-allocations.ts
  'performance_obligations.ts', // performance-obligations.ts
  'performanceObligations.ts', // performance-obligations.ts
  'revenue_journal_entries.ts', // revenue-journal-entries.ts
  'revenue_schedules.ts', // revenue-schedules.ts
  'ssp_evidence.ts', // ssp-evidence.ts
  'taxCodes.ts', // tax-codes.ts
]);

export function currentSchemaFiles(): string[] {
  return readdirSync(join(__dirname, 'src', 'db', 'schema'))
    .filter(
      (file) =>
        file.endsWith('.ts') && file !== 'index.ts' && !SUPERSEDED_SCHEMA_FILES.has(file)
    )
    .sort()
    .map((file) => `./src/db/schema/${file}`);
}
