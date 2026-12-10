import type { Config } from 'drizzle-kit';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Schema source for building a disposable database from nothing.
 *
 * The default config globs every file in src/db/schema. Eight of those files
 * are superseded definitions of tables that a newer file also defines, and
 * drizzle-kit keeps the older shape (revenue_schedules without organization_id
 * or status, for example). This config leaves the superseded files out, so the
 * result matches what the repositories query.
 *
 * Used by scripts/test/build-ledger-test-db.sh. Never point it at a shared or
 * production database.
 */
const SUPERSEDED = new Set([
  'activityCodes.ts', // activity-codes.ts
  'contract_ssp_allocations.ts', // contract-ssp-allocations.ts
  'performance_obligations.ts', // performance-obligations.ts
  'performanceObligations.ts', // performance-obligations.ts
  'revenue_journal_entries.ts', // revenue-journal-entries.ts
  'revenue_schedules.ts', // revenue-schedules.ts
  'ssp_evidence.ts', // ssp-evidence.ts
  'taxCodes.ts', // tax-codes.ts
]);

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL environment variable is not set.');
}

const schemaDir = join(__dirname, 'src', 'db', 'schema');

export default {
  schema: readdirSync(schemaDir)
    .filter((file) => file.endsWith('.ts') && file !== 'index.ts' && !SUPERSEDED.has(file))
    .map((file) => `./src/db/schema/${file}`),
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL },
} satisfies Config;
