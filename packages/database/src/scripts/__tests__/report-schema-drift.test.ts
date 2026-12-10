import { describe, expect, it } from 'vitest';
import { pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { compareSchemas, declaredTables, formatDrift } from '../report-schema-drift';

const columns = (...names: string[]) => new Set(names);

describe('report-schema-drift', () => {
  it('reads table and column names from Drizzle tables and ignores other exports', () => {
    const declared = declaredTables({
      auditTrail: pgTable('gl_audit_trail', { id: uuid('id'), entityId: uuid('entity_id') }),
      someEnumValues: ['a', 'b'],
      helper: () => undefined,
    });

    expect([...declared.keys()]).toEqual(['gl_audit_trail']);
    expect([...declared.get('gl_audit_trail')!]).toEqual(['id', 'entity_id']);
  });

  it('separates missing tables, missing columns and undeclared columns', () => {
    const drift = compareSchemas(
      new Map([
        ['gl_account_mappings', columns('id', 'organization_id')],
        ['gl_audit_trail', columns('id', 'entity_id', 'timestamp')],
        ['subsidiaries', columns('id', 'name')],
      ]),
      new Map([
        ['gl_audit_trail', columns('id', 'user_id', 'timestamp')],
        ['subsidiaries', columns('id', 'name')],
        ['not_in_schema', columns('id')],
      ])
    );

    expect(drift).toEqual({
      missingTables: ['gl_account_mappings'],
      missingColumns: { gl_audit_trail: ['entity_id'] },
      undeclaredColumns: { gl_audit_trail: ['user_id'] },
      tablesCompared: 2,
    });
  });

  it('says so plainly when nothing the schema declares is missing', () => {
    const declared = declaredTables({ t: pgTable('t', { id: text('id') }) });
    const report = formatDrift(compareSchemas(declared, new Map([['t', columns('id')]])), 'db');

    expect(report).toContain('Every table and column the schema declares is present.');
    expect(report).not.toContain('database lacks');
  });

  it('lists each missing table and column in the report', () => {
    const report = formatDrift(
      {
        missingTables: ['gl_account_mappings'],
        missingColumns: { gl_audit_trail: ['entity_id'] },
        undeclaredColumns: { gl_audit_trail: ['user_id'] },
        tablesCompared: 1,
      },
      'glapi'
    );

    expect(report).toContain('### Schema drift: glapi');
    expect(report).toContain('- `gl_account_mappings`');
    expect(report).toContain('- `gl_audit_trail`: `entity_id`');
    expect(report).toContain('- `gl_audit_trail`: `user_id`');
  });
});
