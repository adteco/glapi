/**
 * Read-only report of how a database differs from the Drizzle schema.
 *
 * Deployed databases were not all built the same way. Some tables come from
 * the SQL migrations in drizzle/, some from a schema push, and the two
 * disagree in places: production's gl_audit_trail has user_id where the schema
 * says entity_id, and production had no gl_account_mappings table at all. A
 * test database pushed from the schema cannot show any of that, so migrations
 * that pass locally can still fail on deploy. This lists the differences
 * before they are found that way.
 *
 * It only reads information_schema. Usage, from packages/database:
 *
 *   DATABASE_URL=... pnpm exec tsx src/scripts/report-schema-drift.ts [--strict]
 *
 * --strict exits 1 when a table or column the schema declares is missing.
 */
import { appendFileSync } from 'node:fs';
import { is } from 'drizzle-orm';
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core';
import { Client } from 'pg';
import { schema } from '../db/schema';

export interface SchemaDrift {
  /** Tables the schema declares that the database does not have. */
  missingTables: string[];
  /** Columns the schema declares that an existing table does not have. */
  missingColumns: Record<string, string[]>;
  /** Columns an existing table has that the schema does not declare. */
  undeclaredColumns: Record<string, string[]>;
  tablesCompared: number;
}

/** Table name to column names, as the Drizzle schema declares them. */
export function declaredTables(source: Record<string, unknown> = schema): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  for (const value of Object.values(source)) {
    if (!is(value, PgTable)) continue;
    const config = getTableConfig(value);
    if (config.schema && config.schema !== 'public') continue;
    tables.set(config.name, new Set(config.columns.map((column) => column.name)));
  }
  return tables;
}

export function compareSchemas(
  declared: Map<string, Set<string>>,
  actual: Map<string, Set<string>>
): SchemaDrift {
  const drift: SchemaDrift = {
    missingTables: [],
    missingColumns: {},
    undeclaredColumns: {},
    tablesCompared: 0,
  };

  for (const [table, columns] of [...declared].sort(([a], [b]) => a.localeCompare(b))) {
    const present = actual.get(table);
    if (!present) {
      drift.missingTables.push(table);
      continue;
    }
    drift.tablesCompared += 1;
    const missing = [...columns].filter((column) => !present.has(column)).sort();
    const undeclared = [...present].filter((column) => !columns.has(column)).sort();
    if (missing.length > 0) drift.missingColumns[table] = missing;
    if (undeclared.length > 0) drift.undeclaredColumns[table] = undeclared;
  }

  return drift;
}

export function formatDrift(drift: SchemaDrift, databaseName: string): string {
  const missingColumnCount = Object.values(drift.missingColumns).flat().length;
  const lines = [
    `### Schema drift: ${databaseName}`,
    '',
    `Compared ${drift.tablesCompared} tables that exist in both. ` +
      `${drift.missingTables.length} declared tables are missing, and ` +
      `${missingColumnCount} declared columns are missing from ` +
      `${Object.keys(drift.missingColumns).length} tables.`,
    '',
  ];

  if (drift.missingTables.length > 0) {
    lines.push('**Tables the schema declares that the database lacks**', '');
    lines.push(...drift.missingTables.map((table) => `- \`${table}\``), '');
  }
  if (missingColumnCount > 0) {
    lines.push('**Columns the schema declares that the database lacks**', '');
    for (const [table, columns] of Object.entries(drift.missingColumns)) {
      lines.push(`- \`${table}\`: ${columns.map((column) => `\`${column}\``).join(', ')}`);
    }
    lines.push('');
  }
  if (Object.keys(drift.undeclaredColumns).length > 0) {
    lines.push('**Columns the database has that the schema does not declare**', '');
    for (const [table, columns] of Object.entries(drift.undeclaredColumns)) {
      lines.push(`- \`${table}\`: ${columns.map((column) => `\`${column}\``).join(', ')}`);
    }
    lines.push('');
  }
  if (drift.missingTables.length === 0 && missingColumnCount === 0) {
    lines.push('Every table and column the schema declares is present.', '');
  }

  return lines.join('\n');
}

async function readActualTables(client: Client): Promise<Map<string, Set<string>>> {
  const result = await client.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = current_schema()`
  );
  const tables = new Map<string, Set<string>>();
  for (const row of result.rows) {
    const columns = tables.get(row.table_name) ?? new Set<string>();
    columns.add(row.column_name);
    tables.set(row.table_name, columns);
  }
  return tables;
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is required');
  }

  // Same connection handling as src/db.ts: sslmode in the URL conflicts with
  // the programmatic ssl option.
  const needsSsl = /rds\.amazonaws\.com|sslmode=(require|no-verify|verify-ca|verify-full)/.test(url);
  const connectionString = url
    .replace(/([?&])sslmode=[^&]+&?/g, '$1')
    .replace(/[?&]$/, '');
  const client = new Client({
    connectionString,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  });

  await client.connect();
  try {
    await client.query('SET default_transaction_read_only = on');
    const database = await client.query<{ name: string }>('SELECT current_database() AS name');
    const drift = compareSchemas(declaredTables(), await readActualTables(client));
    const report = formatDrift(drift, database.rows[0]?.name ?? 'unknown');

    process.stdout.write(`${report}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
    }

    const blocking =
      drift.missingTables.length > 0 || Object.keys(drift.missingColumns).length > 0;
    if (process.argv.includes('--strict') && blocking) {
      process.exitCode = 1;
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
