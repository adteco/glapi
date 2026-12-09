import {
  pgTable,
  pgEnum,
  uuid,
  text,
  boolean,
  integer,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { organizations } from './organizations';

// ============================================================================
// Enums
// ============================================================================

export const customFieldLifecycleEnum = pgEnum('custom_field_lifecycle', [
  'draft',
  'active',
  'inactive',
  'deprecated',
]);

export const customFieldPlacementEnum = pgEnum('custom_field_placement', [
  'body',
  'line',
  'sublist',
]);

export const customRecordLifecycleEnum = pgEnum('custom_record_lifecycle', [
  'draft',
  'active',
  'inactive',
  'deprecated',
]);

export const customRecordInstanceLifecycleEnum = pgEnum(
  'custom_record_instance_lifecycle',
  ['active', 'inactive', 'archived'],
);

export const savedSearchVisibilityEnum = pgEnum('saved_search_visibility', [
  'private',
  'shared',
  'system',
]);

// ============================================================================
// JSONB Payload Shapes (structurally aligned with @glapi/types)
// ============================================================================

export type CustomFieldValidationRuleJson = {
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  regex?: string;
  enumValues?: string[];
  precision?: number;
  scale?: number;
};

export type CustomFieldPermissionJson = {
  readRoles: string[];
  writeRoles: string[];
};

export type CustomFieldUiJson = {
  section?: string;
  helpText?: string;
  placeholder?: string;
  displayOrder: number;
};

export type CustomRecordFieldValidationRuleJson = {
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  regex?: string;
  enumValues?: string[];
};

export type CustomRecordFieldDefinitionJson = {
  key: string;
  label: string;
  description?: string;
  type: string;
  required: boolean;
  readOnly: boolean;
  defaultValue?: unknown;
  searchable: boolean;
  filterable: boolean;
  sortable: boolean;
  enumValues?: string[];
  referenceTo?: string;
  validation: CustomRecordFieldValidationRuleJson;
};

export type CustomRecordRelationshipJson = {
  key: string;
  label: string;
  type: 'belongs_to' | 'has_many' | 'has_one' | 'many_to_many';
  targetRecordKey: string;
  sourceFieldKey?: string;
  targetFieldKey?: string;
  description?: string;
};

export type CustomRecordPermissionJson = {
  readRoles: string[];
  writeRoles: string[];
  adminRoles: string[];
};

export type CustomRecordNumberingJson = {
  mode: 'manual' | 'auto';
  prefix?: string;
  nextNumber: number;
  minDigits: number;
};

export type SavedSearchDefinitionJson = {
  recordKey: string;
  columns: Array<{
    fieldKey?: string;
    relationshipKey?: string;
    label?: string;
    aggregate?: 'count' | 'sum' | 'avg' | 'min' | 'max';
    formula?: {
      key: string;
      label: string;
      type: 'text' | 'number' | 'date' | 'boolean';
      expression: string;
    };
  }>;
  filters: Array<{
    fieldKey: string;
    relationshipKey?: string;
    operator: string;
    value?: unknown;
    parameterKey?: string;
  }>;
  joins: Array<{
    relationshipKey: string;
    alias?: string;
    required: boolean;
  }>;
  sort: Array<{
    fieldKey: string;
    relationshipKey?: string;
    direction: 'asc' | 'desc';
  }>;
  groupBy: string[];
  pageSize: number;
};

// ============================================================================
// Tables
// ============================================================================

export const customFieldDefinitions = pgTable(
  'custom_field_definitions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    recordKey: text('record_key').notNull(),
    fieldKey: text('field_key').notNull(),
    label: text('label').notNull(),
    description: text('description'),
    type: text('type').notNull(),
    lifecycle: customFieldLifecycleEnum('lifecycle').default('active').notNull(),
    placement: customFieldPlacementEnum('placement').default('body').notNull(),
    required: boolean('required').default(false).notNull(),
    readOnly: boolean('read_only').default(false).notNull(),
    defaultValue: jsonb('default_value'),
    searchable: boolean('searchable').default(false).notNull(),
    filterable: boolean('filterable').default(false).notNull(),
    sortable: boolean('sortable').default(false).notNull(),
    visibleInApi: boolean('visible_in_api').default(true).notNull(),
    referenceTo: text('reference_to'),
    validation: jsonb('validation')
      .$type<CustomFieldValidationRuleJson>()
      .default({})
      .notNull(),
    permissions: jsonb('permissions')
      .$type<CustomFieldPermissionJson>()
      .default({ readRoles: [], writeRoles: [] })
      .notNull(),
    ui: jsonb('ui')
      .$type<CustomFieldUiJson>()
      .default({ displayOrder: 0 })
      .notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    orgRecordFieldUnique: uniqueIndex('ux_custom_field_definitions_org_record_field')
      .on(table.organizationId, table.recordKey, table.fieldKey)
      .where(sql`${table.lifecycle} <> 'deprecated'`),
    orgRecordLifecycleIdx: index('idx_custom_field_definitions_org_record_lifecycle').on(
      table.organizationId,
      table.recordKey,
      table.lifecycle,
    ),
  }),
);

export const customRecordTypes = pgTable(
  'custom_record_types',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    recordKey: text('record_key').notNull(),
    label: text('label').notNull(),
    pluralLabel: text('plural_label').notNull(),
    description: text('description'),
    lifecycle: customRecordLifecycleEnum('lifecycle').default('active').notNull(),
    fields: jsonb('fields').$type<CustomRecordFieldDefinitionJson[]>().notNull(),
    relationships: jsonb('relationships')
      .$type<CustomRecordRelationshipJson[]>()
      .default([])
      .notNull(),
    permissions: jsonb('permissions')
      .$type<CustomRecordPermissionJson>()
      .default({ readRoles: [], writeRoles: [], adminRoles: [] })
      .notNull(),
    numbering: jsonb('numbering')
      .$type<CustomRecordNumberingJson>()
      .default({ mode: 'manual', nextNumber: 1, minDigits: 5 })
      .notNull(),
    // Dedicated typed sequence counter for atomic UPDATE ... SET next_number = next_number + 1
    nextNumber: integer('next_number').default(1).notNull(),
    nameFieldKey: text('name_field_key'),
    searchable: boolean('searchable').default(true).notNull(),
    auditEnabled: boolean('audit_enabled').default(true).notNull(),
    evented: boolean('evented').default(true).notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    orgRecordKeyUnique: uniqueIndex('ux_custom_record_types_org_record_key')
      .on(table.organizationId, table.recordKey)
      .where(sql`${table.lifecycle} <> 'deprecated'`),
    orgLifecycleIdx: index('idx_custom_record_types_org_lifecycle').on(
      table.organizationId,
      table.lifecycle,
    ),
  }),
);

export const customRecords = pgTable(
  'custom_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    recordTypeId: uuid('record_type_id')
      .notNull()
      .references(() => customRecordTypes.id, { onDelete: 'restrict' }),
    recordKey: text('record_key').notNull(),
    externalId: text('external_id'),
    name: text('name').notNull(),
    lifecycle: customRecordInstanceLifecycleEnum('lifecycle').default('active').notNull(),
    values: jsonb('values').$type<Record<string, unknown>>().default({}).notNull(),
    customFields: jsonb('custom_fields')
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    orgRecordTypeIdx: index('idx_custom_records_org_record_type').on(
      table.organizationId,
      table.recordTypeId,
    ),
    orgRecordKeyLifecycleIdx: index('idx_custom_records_org_key_lifecycle').on(
      table.organizationId,
      table.recordKey,
      table.lifecycle,
    ),
    orgKeyExternalIdUnique: uniqueIndex('ux_custom_records_org_key_external_id')
      .on(table.organizationId, table.recordKey, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL`),
  }),
);

export const savedSearches = pgTable(
  'saved_searches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    recordKey: text('record_key').notNull(),
    visibility: savedSearchVisibilityEnum('visibility').default('private').notNull(),
    definition: jsonb('definition').$type<SavedSearchDefinitionJson>().notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    orgRecordKeyIdx: index('idx_saved_searches_org_record_key').on(
      table.organizationId,
      table.recordKey,
    ),
    orgVisibilityCreatorIdx: index('idx_saved_searches_org_visibility_creator').on(
      table.organizationId,
      table.visibility,
      table.createdBy,
    ),
    orgNameIdx: index('idx_saved_searches_org_name').on(
      table.organizationId,
      table.name,
    ),
  }),
);

// ============================================================================
// Relations
// ============================================================================

export const customFieldDefinitionsRelations = relations(
  customFieldDefinitions,
  ({ one }) => ({
    organization: one(organizations, {
      fields: [customFieldDefinitions.organizationId],
      references: [organizations.id],
    }),
  }),
);

export const customRecordTypesRelations = relations(
  customRecordTypes,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [customRecordTypes.organizationId],
      references: [organizations.id],
    }),
    records: many(customRecords),
  }),
);

export const customRecordsRelations = relations(customRecords, ({ one }) => ({
  organization: one(organizations, {
    fields: [customRecords.organizationId],
    references: [organizations.id],
  }),
  recordType: one(customRecordTypes, {
    fields: [customRecords.recordTypeId],
    references: [customRecordTypes.id],
  }),
}));

export const savedSearchesRelations = relations(savedSearches, ({ one }) => ({
  organization: one(organizations, {
    fields: [savedSearches.organizationId],
    references: [organizations.id],
  }),
}));

// ============================================================================
// Type Exports
// ============================================================================

export type CustomFieldDefinitionRow = typeof customFieldDefinitions.$inferSelect;
export type NewCustomFieldDefinitionRow = typeof customFieldDefinitions.$inferInsert;
export type CustomRecordTypeRow = typeof customRecordTypes.$inferSelect;
export type NewCustomRecordTypeRow = typeof customRecordTypes.$inferInsert;
export type CustomRecordRow = typeof customRecords.$inferSelect;
export type NewCustomRecordRow = typeof customRecords.$inferInsert;
export type SavedSearchRow = typeof savedSearches.$inferSelect;
export type NewSavedSearchRow = typeof savedSearches.$inferInsert;
