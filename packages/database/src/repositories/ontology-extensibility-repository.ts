import {
  and,
  arrayContains,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BaseRepository } from './base-repository';
import {
  customFieldDefinitions,
  customRecordTypes,
  customRecords,
  savedSearches,
  type CustomFieldDefinitionRow,
  type CustomFieldPermissionJson,
  type CustomFieldUiJson,
  type CustomFieldValidationRuleJson,
  type CustomRecordFieldDefinitionJson,
  type CustomRecordNumberingJson,
  type CustomRecordPermissionJson,
  type CustomRecordRelationshipJson,
  type CustomRecordRow,
  type CustomRecordTypeRow,
  type SavedSearchDefinitionJson,
  type SavedSearchRow,
} from '../db/schema/ontology-extensibility';
import { entities } from '../db/schema/entities';
import { accounts } from '../db/schema/accounts';
import { invoices } from '../db/schema/invoices';
import { projects } from '../db/schema/projects';
import { subscriptions } from '../db/schema/subscriptions';
import { glTransactions } from '../db/schema/gl-transactions';
import { businessTransactions } from '../db/schema/transaction-types';
import { subsidiaries } from '../db/schema/subsidiaries';

// ============================================================================
// Domain DTO Types (ISO string timestamps, structurally aligned with @glapi/types)
// ============================================================================

export type CustomFieldLifecycle = 'draft' | 'active' | 'inactive' | 'deprecated';
export type CustomFieldPlacement = 'body' | 'line' | 'sublist';
export type CustomRecordLifecycle = 'draft' | 'active' | 'inactive' | 'deprecated';
export type CustomRecordInstanceLifecycle = 'active' | 'inactive' | 'archived';
export type SavedSearchVisibility = 'private' | 'shared' | 'system';

export interface PersistedCustomFieldDefinition {
  id: string;
  organizationId: string;
  recordKey: string;
  fieldKey: string;
  label: string;
  description?: string;
  type: string;
  lifecycle: CustomFieldLifecycle;
  placement: CustomFieldPlacement;
  required: boolean;
  readOnly: boolean;
  defaultValue?: unknown;
  searchable: boolean;
  filterable: boolean;
  sortable: boolean;
  visibleInApi: boolean;
  referenceTo?: string;
  validation: CustomFieldValidationRuleJson;
  permissions: CustomFieldPermissionJson;
  ui: CustomFieldUiJson;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedCustomRecordTypeDefinition {
  id: string;
  organizationId: string;
  recordKey: string;
  label: string;
  pluralLabel: string;
  description?: string;
  lifecycle: CustomRecordLifecycle;
  fields: CustomRecordFieldDefinitionJson[];
  relationships: CustomRecordRelationshipJson[];
  permissions: CustomRecordPermissionJson;
  numbering: CustomRecordNumberingJson;
  nameFieldKey?: string;
  searchable: boolean;
  auditEnabled: boolean;
  evented: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedCustomRecord {
  id: string;
  organizationId: string;
  recordTypeId: string;
  recordKey: string;
  externalId?: string;
  name: string;
  lifecycle: CustomRecordInstanceLifecycle;
  values: Record<string, unknown>;
  customFields: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedSavedSearch {
  id: string;
  organizationId: string;
  name: string;
  description?: string;
  visibility: SavedSearchVisibility;
  definition: SavedSearchDefinitionJson;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCustomFieldDefinitionRecordInput {
  id?: string;
  recordKey: string;
  fieldKey: string;
  label: string;
  description?: string;
  type: string;
  lifecycle?: CustomFieldLifecycle;
  placement?: CustomFieldPlacement;
  required?: boolean;
  readOnly?: boolean;
  defaultValue?: unknown;
  searchable?: boolean;
  filterable?: boolean;
  sortable?: boolean;
  visibleInApi?: boolean;
  referenceTo?: string;
  validation?: CustomFieldValidationRuleJson;
  permissions?: CustomFieldPermissionJson;
  ui?: CustomFieldUiJson;
  createdBy: string;
}

export type UpdateCustomFieldDefinitionRecordInput = Partial<
  Omit<CreateCustomFieldDefinitionRecordInput, 'id' | 'createdBy'>
>;

export interface CreateCustomRecordTypeRecordInput {
  id?: string;
  recordKey: string;
  label: string;
  pluralLabel: string;
  description?: string;
  lifecycle?: CustomRecordLifecycle;
  fields: CustomRecordFieldDefinitionJson[];
  relationships?: CustomRecordRelationshipJson[];
  permissions?: CustomRecordPermissionJson;
  numbering?: CustomRecordNumberingJson;
  nameFieldKey?: string;
  searchable?: boolean;
  auditEnabled?: boolean;
  evented?: boolean;
  createdBy: string;
}

export type UpdateCustomRecordTypeRecordInput = Partial<
  Omit<CreateCustomRecordTypeRecordInput, 'id' | 'createdBy'>
>;

export interface CreateCustomRecordInstanceInput {
  id?: string;
  recordTypeId: string;
  recordKey: string;
  externalId?: string;
  name: string;
  lifecycle?: CustomRecordInstanceLifecycle;
  values?: Record<string, unknown>;
  customFields?: Record<string, unknown>;
  createdBy: string;
}

export interface UpdateCustomRecordInstanceInput {
  externalId?: string | null;
  name?: string;
  lifecycle?: CustomRecordInstanceLifecycle;
  values?: Record<string, unknown>;
  customFields?: Record<string, unknown>;
}

export interface CreateSavedSearchRecordInput {
  id?: string;
  name: string;
  description?: string;
  visibility?: SavedSearchVisibility;
  definition: SavedSearchDefinitionJson;
  createdBy: string;
}

export interface UpdateSavedSearchRecordInput {
  name?: string;
  description?: string | null;
  visibility?: SavedSearchVisibility;
  definition?: SavedSearchDefinitionJson;
}

// ============================================================================
// Saved Search Execution Contracts & Errors
// ============================================================================

export type SavedSearchExecutionOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'not_in'
  | 'contains'
  | 'starts_with'
  | 'ends_with'
  | 'is_null'
  | 'is_not_null'
  | 'is_empty'
  | 'is_not_empty'
  | 'between';

export interface SavedSearchPlanColumn {
  key: string;
  label?: string;
  aggregate?: string;
  relationshipKey?: string;
  formula?: {
    key: string;
    label: string;
    type: string;
    expression: string;
  };
}

export interface SavedSearchPlanFilter {
  fieldKey: string;
  relationshipKey?: string;
  operator: string;
  value?: unknown;
  parameterKey?: string;
}

export interface SavedSearchPlanSort {
  fieldKey: string;
  relationshipKey?: string;
  direction?: 'asc' | 'desc';
}

export interface SavedSearchExecutionPlan {
  recordKey: string;
  recordLabel?: string;
  columns: SavedSearchPlanColumn[];
  filters: SavedSearchPlanFilter[];
  joins?: Array<{ relationshipKey: string; alias?: string; required?: boolean }>;
  sort: SavedSearchPlanSort[];
  groupBy?: string[];
  pageSize: number;
}

export interface SavedSearchExecutionOptions {
  page?: number;
  pageSize?: number;
  parameters?: Record<string, unknown>;
}

export interface SavedSearchExecutionResult {
  queryPlan: SavedSearchExecutionPlan;
  rows: Record<string, unknown>[];
  totalCount: number;
  page: number;
  pageSize: number;
  executed: true;
}

export type SavedSearchExecutionErrorCode =
  | 'UNSUPPORTED_RECORD'
  | 'UNSUPPORTED_FIELD'
  | 'UNSUPPORTED_OPERATOR'
  | 'INVALID_FILTER_VALUE'
  | 'UNSUPPORTED_SORT_FIELD'
  | 'UNSUPPORTED_SORT_DIRECTION';

export class SavedSearchExecutionError extends Error {
  constructor(
    public readonly code: SavedSearchExecutionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SavedSearchExecutionError';
  }
}

// ============================================================================
// Safe Allowlisted Column & Table Definitions for Saved Search Execution
// ============================================================================

export type ColumnValueKind = 'text' | 'non_text';

export interface AllowlistedColumnSpec {
  column: AnyPgColumn;
  kind: ColumnValueKind;
}

export interface StandardSearchTarget {
  recordKey: string;
  table: PgTable;
  columns: Map<string, AllowlistedColumnSpec>;
  defaultOrderColumn: AnyPgColumn;
  buildTenantScope: (organizationId: string) => SQL;
  joinSubsidiary?: boolean;
}

const VALID_FIELD_KEY_REGEX = /^[a-z][A-Za-z0-9]*$/;

function col(column: AnyPgColumn, kind: ColumnValueKind = 'text'): AllowlistedColumnSpec {
  return { column, kind };
}

function buildEntityColumns(): Map<string, AllowlistedColumnSpec> {
  return new Map<string, AllowlistedColumnSpec>([
    ['id', col(entities.id, 'non_text')],
    ['organizationId', col(entities.organizationId, 'non_text')],
    ['externalId', col(entities.code, 'text')],
    ['code', col(entities.code, 'text')],
    ['name', col(entities.name, 'text')],
    ['displayName', col(entities.displayName, 'text')],
    ['email', col(entities.email, 'text')],
    ['phone', col(entities.phone, 'text')],
    ['website', col(entities.website, 'text')],
    ['status', col(entities.status, 'text')],
    ['isActive', col(entities.isActive, 'non_text')],
    ['customFields', col(entities.customFields, 'non_text')],
    ['createdAt', col(entities.createdAt, 'non_text')],
    ['updatedAt', col(entities.updatedAt, 'non_text')],
  ]);
}

function buildEntityTypeScope(
  organizationId: string,
  canonicalType: string,
  lowerType: string,
): SQL {
  return and(
    eq(entities.organizationId, organizationId),
    or(
      arrayContains(entities.entityTypes, [canonicalType]),
      arrayContains(entities.entityTypes, [lowerType]),
    ),
  )!;
}

const STANDARD_SEARCH_TARGETS = new Map<string, StandardSearchTarget>([
  [
    'customer',
    {
      recordKey: 'customer',
      table: entities,
      columns: buildEntityColumns(),
      defaultOrderColumn: entities.name,
      buildTenantScope: (organizationId) =>
        buildEntityTypeScope(organizationId, 'Customer', 'customer'),
    },
  ],
  [
    'vendor',
    {
      recordKey: 'vendor',
      table: entities,
      columns: buildEntityColumns(),
      defaultOrderColumn: entities.name,
      buildTenantScope: (organizationId) =>
        buildEntityTypeScope(organizationId, 'Vendor', 'vendor'),
    },
  ],
  [
    'employee',
    {
      recordKey: 'employee',
      table: entities,
      columns: buildEntityColumns(),
      defaultOrderColumn: entities.name,
      buildTenantScope: (organizationId) =>
        buildEntityTypeScope(organizationId, 'Employee', 'employee'),
    },
  ],
  [
    'contact',
    {
      recordKey: 'contact',
      table: entities,
      columns: buildEntityColumns(),
      defaultOrderColumn: entities.name,
      buildTenantScope: (organizationId) =>
        buildEntityTypeScope(organizationId, 'Contact', 'contact'),
    },
  ],
  [
    'account',
    {
      recordKey: 'account',
      table: accounts,
      columns: new Map<string, AllowlistedColumnSpec>([
        ['id', col(accounts.id, 'non_text')],
        ['organizationId', col(accounts.organizationId, 'non_text')],
        ['name', col(accounts.accountName, 'text')],
        ['displayName', col(accounts.accountName, 'text')],
        ['accountName', col(accounts.accountName, 'text')],
        ['accountNumber', col(accounts.accountNumber, 'text')],
        ['accountType', col(accounts.accountCategory, 'non_text')],
        ['accountCategory', col(accounts.accountCategory, 'non_text')],
        ['accountSubcategory', col(accounts.accountSubcategory, 'text')],
        ['normalBalance', col(accounts.normalBalance, 'text')],
        ['parentAccountId', col(accounts.rollupAccountId, 'non_text')],
        ['description', col(accounts.description, 'text')],
        ['isActive', col(accounts.isActive, 'non_text')],
        ['createdAt', col(accounts.createdAt, 'non_text')],
        ['updatedAt', col(accounts.updatedAt, 'non_text')],
      ]),
      defaultOrderColumn: accounts.accountNumber,
      buildTenantScope: (organizationId) => eq(accounts.organizationId, organizationId),
    },
  ],
  [
    'invoice',
    {
      recordKey: 'invoice',
      table: invoices,
      columns: new Map<string, AllowlistedColumnSpec>([
        ['id', col(invoices.id, 'non_text')],
        ['organizationId', col(invoices.organizationId, 'non_text')],
        ['transactionNumber', col(invoices.invoiceNumber, 'text')],
        ['invoiceNumber', col(invoices.invoiceNumber, 'text')],
        ['customerId', col(invoices.entityId, 'non_text')],
        ['entityId', col(invoices.entityId, 'non_text')],
        ['subscriptionId', col(invoices.subscriptionId, 'non_text')],
        ['invoiceDate', col(invoices.invoiceDate, 'non_text')],
        ['dueDate', col(invoices.dueDate, 'non_text')],
        ['subtotal', col(invoices.subtotal, 'non_text')],
        ['taxAmount', col(invoices.taxAmount, 'non_text')],
        ['totalAmount', col(invoices.totalAmount, 'non_text')],
        ['status', col(invoices.status, 'non_text')],
        ['sentAt', col(invoices.sentAt, 'non_text')],
        ['createdAt', col(invoices.createdAt, 'non_text')],
        ['updatedAt', col(invoices.updatedAt, 'non_text')],
      ]),
      defaultOrderColumn: invoices.invoiceDate,
      buildTenantScope: (organizationId) => eq(invoices.organizationId, organizationId),
    },
  ],
  [
    'project',
    {
      recordKey: 'project',
      table: projects,
      columns: new Map<string, AllowlistedColumnSpec>([
        ['id', col(projects.id, 'non_text')],
        ['organizationId', col(projects.organizationId, 'non_text')],
        ['subsidiaryId', col(projects.subsidiaryId, 'non_text')],
        ['customerId', col(projects.customerId, 'non_text')],
        ['externalId', col(projects.projectCode, 'text')],
        ['projectCode', col(projects.projectCode, 'text')],
        ['name', col(projects.name, 'text')],
        ['displayName', col(projects.name, 'text')],
        ['status', col(projects.status, 'text')],
        ['startDate', col(projects.startDate, 'non_text')],
        ['endDate', col(projects.endDate, 'non_text')],
        ['jobNumber', col(projects.jobNumber, 'text')],
        ['projectType', col(projects.projectType, 'text')],
        ['billingModel', col(projects.billingModel, 'non_text')],
        ['budgetRevenue', col(projects.budgetRevenue, 'non_text')],
        ['budgetCost', col(projects.budgetCost, 'non_text')],
        ['percentComplete', col(projects.percentComplete, 'non_text')],
        ['currencyCode', col(projects.currencyCode, 'text')],
        ['createdAt', col(projects.createdAt, 'non_text')],
        ['updatedAt', col(projects.updatedAt, 'non_text')],
      ]),
      defaultOrderColumn: projects.name,
      buildTenantScope: (organizationId) => eq(projects.organizationId, organizationId),
    },
  ],
  [
    'subscription',
    {
      recordKey: 'subscription',
      table: subscriptions,
      columns: new Map<string, AllowlistedColumnSpec>([
        ['id', col(subscriptions.id, 'non_text')],
        ['organizationId', col(subscriptions.organizationId, 'non_text')],
        ['customerId', col(subscriptions.entityId, 'non_text')],
        ['entityId', col(subscriptions.entityId, 'non_text')],
        ['subscriptionNumber', col(subscriptions.subscriptionNumber, 'text')],
        ['status', col(subscriptions.status, 'non_text')],
        ['startDate', col(subscriptions.startDate, 'non_text')],
        ['endDate', col(subscriptions.endDate, 'non_text')],
        ['contractValue', col(subscriptions.contractValue, 'non_text')],
        ['billingFrequency', col(subscriptions.billingFrequency, 'non_text')],
        ['autoRenew', col(subscriptions.autoRenew, 'non_text')],
        ['renewalTermMonths', col(subscriptions.renewalTermMonths, 'non_text')],
        ['createdAt', col(subscriptions.createdAt, 'non_text')],
        ['updatedAt', col(subscriptions.updatedAt, 'non_text')],
      ]),
      defaultOrderColumn: subscriptions.startDate,
      buildTenantScope: (organizationId) => eq(subscriptions.organizationId, organizationId),
    },
  ],
  [
    'gl_transaction',
    {
      recordKey: 'gl_transaction',
      table: glTransactions,
      columns: new Map<string, AllowlistedColumnSpec>([
        ['id', col(glTransactions.id, 'non_text')],
        ['organizationId', col(glTransactions.organizationId, 'non_text')],
        ['transactionNumber', col(glTransactions.transactionNumber, 'text')],
        ['subsidiaryId', col(glTransactions.subsidiaryId, 'non_text')],
        ['transactionDate', col(glTransactions.transactionDate, 'non_text')],
        ['postingDate', col(glTransactions.postingDate, 'non_text')],
        ['periodId', col(glTransactions.periodId, 'non_text')],
        ['transactionType', col(glTransactions.transactionType, 'text')],
        ['sourceTransactionId', col(glTransactions.sourceTransactionId, 'non_text')],
        ['sourceSystem', col(glTransactions.sourceSystem, 'text')],
        ['description', col(glTransactions.description, 'text')],
        ['referenceNumber', col(glTransactions.referenceNumber, 'text')],
        ['baseCurrencyCode', col(glTransactions.baseCurrencyCode, 'text')],
        ['totalDebitAmount', col(glTransactions.totalDebitAmount, 'non_text')],
        ['totalCreditAmount', col(glTransactions.totalCreditAmount, 'non_text')],
        ['status', col(glTransactions.status, 'text')],
        ['postedAt', col(glTransactions.postedDate, 'non_text')],
        ['createdAt', col(glTransactions.createdDate, 'non_text')],
        ['updatedAt', col(glTransactions.modifiedDate, 'non_text')],
      ]),
      defaultOrderColumn: glTransactions.transactionDate,
      buildTenantScope: (organizationId) => eq(glTransactions.organizationId, organizationId),
    },
  ],
  [
    'business_transaction',
    {
      recordKey: 'business_transaction',
      table: businessTransactions,
      columns: new Map<string, AllowlistedColumnSpec>([
        ['id', col(businessTransactions.id, 'non_text')],
        ['organizationId', col(subsidiaries.organizationId, 'non_text')],
        ['transactionNumber', col(businessTransactions.transactionNumber, 'text')],
        ['transactionTypeId', col(businessTransactions.transactionTypeId, 'non_text')],
        ['subsidiaryId', col(businessTransactions.subsidiaryId, 'non_text')],
        ['entityId', col(businessTransactions.entityId, 'non_text')],
        ['entityType', col(businessTransactions.entityType, 'text')],
        ['transactionDate', col(businessTransactions.transactionDate, 'non_text')],
        ['dueDate', col(businessTransactions.dueDate, 'non_text')],
        ['currencyCode', col(businessTransactions.currencyCode, 'text')],
        ['subtotalAmount', col(businessTransactions.subtotalAmount, 'non_text')],
        ['taxAmount', col(businessTransactions.taxAmount, 'non_text')],
        ['discountAmount', col(businessTransactions.discountAmount, 'non_text')],
        ['totalAmount', col(businessTransactions.totalAmount, 'non_text')],
        ['baseTotalAmount', col(businessTransactions.baseTotalAmount, 'non_text')],
        ['memo', col(businessTransactions.memo, 'text')],
        ['externalId', col(businessTransactions.externalReference, 'text')],
        ['status', col(businessTransactions.status, 'text')],
        ['projectId', col(businessTransactions.projectId, 'non_text')],
        ['createdAt', col(businessTransactions.createdDate, 'non_text')],
        ['updatedAt', col(businessTransactions.modifiedDate, 'non_text')],
      ]),
      defaultOrderColumn: businessTransactions.transactionDate,
      buildTenantScope: (organizationId) => eq(subsidiaries.organizationId, organizationId),
      joinSubsidiary: true,
    },
  ],
  [
    'custom_record',
    {
      recordKey: 'custom_record',
      table: customRecords,
      columns: new Map<string, AllowlistedColumnSpec>([
        ['id', col(customRecords.id, 'non_text')],
        ['organizationId', col(customRecords.organizationId, 'non_text')],
        ['recordTypeId', col(customRecords.recordTypeId, 'non_text')],
        ['recordKey', col(customRecords.recordKey, 'text')],
        ['externalId', col(customRecords.externalId, 'text')],
        ['name', col(customRecords.name, 'text')],
        ['lifecycle', col(customRecords.lifecycle, 'non_text')],
        ['values', col(customRecords.values, 'non_text')],
        ['customFields', col(customRecords.customFields, 'non_text')],
        ['createdBy', col(customRecords.createdBy, 'text')],
        ['createdAt', col(customRecords.createdAt, 'non_text')],
        ['updatedAt', col(customRecords.updatedAt, 'non_text')],
      ]),
      defaultOrderColumn: customRecords.name,
      buildTenantScope: (organizationId) => eq(customRecords.organizationId, organizationId),
    },
  ],
]);

export const SUPPORTED_STANDARD_SEARCH_RECORDS: readonly string[] = Array.from(
  STANDARD_SEARCH_TARGETS.keys(),
);

export function resolveStandardSearchTarget(recordKey: string): StandardSearchTarget | undefined {
  return STANDARD_SEARCH_TARGETS.get(recordKey);
}

// ============================================================================
// Pure Parameterized Filter / Sort / Projection Helpers
// ============================================================================

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export type ResolvedSelectable =
  | { kind: 'column'; spec: AllowlistedColumnSpec }
  | { kind: 'custom_json_field'; fieldKey: string; fieldType: string; expr: SQL<unknown> };

function isNumericFieldType(fieldType: string): boolean {
  return fieldType === 'number' || fieldType === 'decimal' || fieldType === 'currency';
}

export function buildCustomJsonFieldExpression(fieldKey: string): SQL<string | null> {
  if (!VALID_FIELD_KEY_REGEX.test(fieldKey)) {
    throw new SavedSearchExecutionError(
      'UNSUPPORTED_FIELD',
      `Invalid custom record field key "${fieldKey}"`,
    );
  }
  // Parameterized JSONB key lookup (->> $1): zero raw SQL interpolation.
  return sql<string | null>`(${customRecords.values} ->> ${fieldKey})`;
}

export function resolveSelectableField(
  fieldKey: string,
  target: StandardSearchTarget,
  customFieldTypes?: Map<string, string>,
): ResolvedSelectable {
  const columnSpec = target.columns.get(fieldKey);
  if (columnSpec) {
    return { kind: 'column', spec: columnSpec };
  }

  if (customFieldTypes && customFieldTypes.has(fieldKey)) {
    const fieldType = customFieldTypes.get(fieldKey)!;
    return {
      kind: 'custom_json_field',
      fieldKey,
      fieldType,
      expr: buildCustomJsonFieldExpression(fieldKey),
    };
  }

  throw new SavedSearchExecutionError(
    'UNSUPPORTED_FIELD',
    `Field "${fieldKey}" is not allowlisted for record "${target.recordKey}"`,
  );
}

function resolveFilterValue(
  filter: SavedSearchPlanFilter,
  parameters: Record<string, unknown>,
): unknown {
  if (filter.value !== undefined) {
    return filter.value;
  }
  if (filter.parameterKey !== undefined) {
    return parameters[filter.parameterKey];
  }
  return undefined;
}

export function buildSavedSearchFilterCondition(
  filter: SavedSearchPlanFilter,
  target: StandardSearchTarget,
  parameters: Record<string, unknown> = {},
  customFieldTypes?: Map<string, string>,
): SQL {
  if (filter.relationshipKey) {
    throw new SavedSearchExecutionError(
      'UNSUPPORTED_FIELD',
      `Relationship filter "${filter.relationshipKey}.${filter.fieldKey}" is not supported for execution`,
    );
  }

  const resolved = resolveSelectableField(filter.fieldKey, target, customFieldTypes);
  const rawValue = resolveFilterValue(filter, parameters);

  if (resolved.kind === 'column') {
    return buildColumnFilterCondition(filter.fieldKey, filter.operator, resolved.spec, rawValue);
  }

  return buildJsonFieldFilterCondition(
    filter.fieldKey,
    filter.operator,
    resolved.expr,
    resolved.fieldType,
    rawValue,
  );
}

function buildColumnFilterCondition(
  fieldKey: string,
  operator: string,
  spec: AllowlistedColumnSpec,
  value: unknown,
): SQL {
  const { column, kind } = spec;

  switch (operator) {
    case 'is_null':
      return isNull(column);
    case 'is_not_null':
      return isNotNull(column);
    case 'is_empty':
      return kind === 'text' ? or(isNull(column), eq(column, ''))! : isNull(column);
    case 'is_not_empty':
      return kind === 'text' ? and(isNotNull(column), ne(column, ''))! : isNotNull(column);
    case 'eq':
      if (value === undefined) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "eq" requires a value`,
        );
      }
      return value === null ? isNull(column) : eq(column, value as never);
    case 'neq':
      if (value === undefined) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "neq" requires a value`,
        );
      }
      return value === null ? isNotNull(column) : ne(column, value as never);
    case 'gt':
      if (value === undefined || value === null) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "gt" requires a non-null value`,
        );
      }
      return gt(column, value as never);
    case 'gte':
      if (value === undefined || value === null) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "gte" requires a non-null value`,
        );
      }
      return gte(column, value as never);
    case 'lt':
      if (value === undefined || value === null) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "lt" requires a non-null value`,
        );
      }
      return lt(column, value as never);
    case 'lte':
      if (value === undefined || value === null) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "lte" requires a non-null value`,
        );
      }
      return lte(column, value as never);
    case 'in':
      if (!Array.isArray(value)) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "in" requires an array value`,
        );
      }
      if (value.length === 0) {
        return sql`FALSE`;
      }
      return inArray(column, value as never[]);
    case 'not_in':
      if (!Array.isArray(value)) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "not_in" requires an array value`,
        );
      }
      if (value.length === 0) {
        return sql`TRUE`;
      }
      return notInArray(column, value as never[]);
    case 'contains': {
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "contains" requires a string value`,
        );
      }
      const pattern = `%${escapeLikePattern(String(value))}%`;
      return kind === 'text'
        ? ilike(column, pattern)
        : sql`CAST(${column} AS text) ILIKE ${pattern}`;
    }
    case 'starts_with': {
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "starts_with" requires a string value`,
        );
      }
      const pattern = `${escapeLikePattern(String(value))}%`;
      return kind === 'text'
        ? ilike(column, pattern)
        : sql`CAST(${column} AS text) ILIKE ${pattern}`;
    }
    case 'ends_with': {
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "ends_with" requires a string value`,
        );
      }
      const pattern = `%${escapeLikePattern(String(value))}`;
      return kind === 'text'
        ? ilike(column, pattern)
        : sql`CAST(${column} AS text) ILIKE ${pattern}`;
    }
    case 'between': {
      const bounds = Array.isArray(value)
        ? value
        : value && typeof value === 'object' && 'from' in value && 'to' in value
          ? [(value as { from: unknown }).from, (value as { to: unknown }).to]
          : null;
      if (!bounds || bounds.length !== 2 || bounds[0] === undefined || bounds[1] === undefined) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "between" requires a two-element range`,
        );
      }
      return and(gte(column, bounds[0] as never), lte(column, bounds[1] as never))!;
    }
    default:
      throw new SavedSearchExecutionError(
        'UNSUPPORTED_OPERATOR',
        `Unsupported filter operator "${operator}"`,
      );
  }
}

function buildJsonFieldFilterCondition(
  fieldKey: string,
  operator: string,
  expr: SQL<unknown>,
  fieldType: string,
  value: unknown,
): SQL {
  const numeric = isNumericFieldType(fieldType);
  const lhs = numeric ? sql`CAST(${expr} AS numeric)` : expr;

  switch (operator) {
    case 'is_null':
      return sql`${expr} IS NULL`;
    case 'is_not_null':
      return sql`${expr} IS NOT NULL`;
    case 'is_empty':
      return sql`(${expr} IS NULL OR ${expr} = '')`;
    case 'is_not_empty':
      return sql`(${expr} IS NOT NULL AND ${expr} <> '')`;
    case 'eq':
      if (value === undefined) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "eq" requires a value`,
        );
      }
      return value === null
        ? sql`${expr} IS NULL`
        : numeric
          ? sql`${lhs} = CAST(${String(value)} AS numeric)`
          : sql`${expr} = ${String(value)}`;
    case 'neq':
      if (value === undefined) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "neq" requires a value`,
        );
      }
      return value === null
        ? sql`${expr} IS NOT NULL`
        : numeric
          ? sql`${lhs} <> CAST(${String(value)} AS numeric)`
          : sql`${expr} <> ${String(value)}`;
    case 'gt':
      if (value === undefined || value === null) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "gt" requires a non-null value`,
        );
      }
      return numeric
        ? sql`${lhs} > CAST(${String(value)} AS numeric)`
        : sql`${expr} > ${String(value)}`;
    case 'gte':
      if (value === undefined || value === null) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "gte" requires a non-null value`,
        );
      }
      return numeric
        ? sql`${lhs} >= CAST(${String(value)} AS numeric)`
        : sql`${expr} >= ${String(value)}`;
    case 'lt':
      if (value === undefined || value === null) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "lt" requires a non-null value`,
        );
      }
      return numeric
        ? sql`${lhs} < CAST(${String(value)} AS numeric)`
        : sql`${expr} < ${String(value)}`;
    case 'lte':
      if (value === undefined || value === null) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "lte" requires a non-null value`,
        );
      }
      return numeric
        ? sql`${lhs} <= CAST(${String(value)} AS numeric)`
        : sql`${expr} <= ${String(value)}`;
    case 'in': {
      if (!Array.isArray(value)) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "in" requires an array value`,
        );
      }
      if (value.length === 0) return sql`FALSE`;
      const items = value.map((item) => sql`${String(item)}`);
      return sql`${expr} IN (${sql.join(items, sql`, `)})`;
    }
    case 'not_in': {
      if (!Array.isArray(value)) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "not_in" requires an array value`,
        );
      }
      if (value.length === 0) return sql`TRUE`;
      const items = value.map((item) => sql`${String(item)}`);
      return sql`${expr} NOT IN (${sql.join(items, sql`, `)})`;
    }
    case 'contains': {
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "contains" requires a string value`,
        );
      }
      const pattern = `%${escapeLikePattern(String(value))}%`;
      return sql`${expr} ILIKE ${pattern}`;
    }
    case 'starts_with': {
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "starts_with" requires a string value`,
        );
      }
      const pattern = `${escapeLikePattern(String(value))}%`;
      return sql`${expr} ILIKE ${pattern}`;
    }
    case 'ends_with': {
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "ends_with" requires a string value`,
        );
      }
      const pattern = `%${escapeLikePattern(String(value))}`;
      return sql`${expr} ILIKE ${pattern}`;
    }
    case 'between': {
      const bounds = Array.isArray(value)
        ? value
        : value && typeof value === 'object' && 'from' in value && 'to' in value
          ? [(value as { from: unknown }).from, (value as { to: unknown }).to]
          : null;
      if (!bounds || bounds.length !== 2 || bounds[0] === undefined || bounds[1] === undefined) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "between" requires a two-element range`,
        );
      }
      return numeric
        ? sql`(${lhs} >= CAST(${String(bounds[0])} AS numeric) AND ${lhs} <= CAST(${String(bounds[1])} AS numeric))`
        : sql`(${expr} >= ${String(bounds[0])} AND ${expr} <= ${String(bounds[1])})`;
    }
    default:
      throw new SavedSearchExecutionError(
        'UNSUPPORTED_OPERATOR',
        `Unsupported filter operator "${operator}"`,
      );
  }
}

export function buildSavedSearchOrderBy(
  sorts: SavedSearchPlanSort[],
  target: StandardSearchTarget,
  customFieldTypes?: Map<string, string>,
): SQL[] {
  if (sorts.length === 0) {
    return [asc(target.defaultOrderColumn)];
  }

  return sorts.map((sortItem) => {
    if (sortItem.relationshipKey) {
      throw new SavedSearchExecutionError(
        'UNSUPPORTED_SORT_FIELD',
        `Relationship sort "${sortItem.relationshipKey}.${sortItem.fieldKey}" is not supported`,
      );
    }

    const direction = sortItem.direction ?? 'asc';
    if (direction !== 'asc' && direction !== 'desc') {
      throw new SavedSearchExecutionError(
        'UNSUPPORTED_SORT_DIRECTION',
        `Invalid sort direction "${String(direction)}"`,
      );
    }

    let resolved: ResolvedSelectable;
    try {
      resolved = resolveSelectableField(sortItem.fieldKey, target, customFieldTypes);
    } catch (error) {
      if (error instanceof SavedSearchExecutionError) {
        throw new SavedSearchExecutionError('UNSUPPORTED_SORT_FIELD', error.message);
      }
      throw error;
    }

    if (resolved.kind === 'column') {
      return direction === 'desc' ? desc(resolved.spec.column) : asc(resolved.spec.column);
    }

    const sortExpr = isNumericFieldType(resolved.fieldType)
      ? sql`CAST(${resolved.expr} AS numeric)`
      : resolved.expr;
    return direction === 'desc' ? desc(sortExpr) : asc(sortExpr);
  });
}

export function buildSavedSearchSelection(
  columns: SavedSearchPlanColumn[],
  target: StandardSearchTarget,
  customFieldTypes?: Map<string, string>,
): Record<string, AnyPgColumn | SQL<unknown>> {
  const selection: Record<string, AnyPgColumn | SQL<unknown>> = {};

  for (const column of columns) {
    if (column.formula) {
      throw new SavedSearchExecutionError(
        'UNSUPPORTED_FIELD',
        `Formula column "${column.key}" is not supported for direct SQL execution`,
      );
    }

    if (column.relationshipKey) {
      throw new SavedSearchExecutionError(
        'UNSUPPORTED_FIELD',
        `Relationship column "${column.key}" is not supported for direct SQL execution`,
      );
    }

    const resolved = resolveSelectableField(column.key, target, customFieldTypes);
    selection[column.key] = resolved.kind === 'column' ? resolved.spec.column : resolved.expr;
  }

  if (Object.keys(selection).length === 0) {
    const idSpec = target.columns.get('id');
    if (idSpec) {
      selection.id = idSpec.column;
    }
  }

  return selection;
}

export interface CompiledSavedSearchParts {
  target: StandardSearchTarget;
  selection: Record<string, AnyPgColumn | SQL<unknown>>;
  whereClause: SQL;
  orderBy: SQL[];
  page: number;
  pageSize: number;
  offset: number;
}

export function compileSavedSearchExecutionParts(
  organizationId: string,
  plan: SavedSearchExecutionPlan,
  options: SavedSearchExecutionOptions = {},
  customRecordType?: PersistedCustomRecordTypeDefinition,
): CompiledSavedSearchParts {
  const standardTarget = resolveStandardSearchTarget(plan.recordKey);
  let target: StandardSearchTarget;
  let customFieldTypes: Map<string, string> | undefined;
  const baseConditions: SQL[] = [];

  if (standardTarget) {
    target = standardTarget;
    baseConditions.push(target.buildTenantScope(organizationId));
  } else if (customRecordType && customRecordType.recordKey === plan.recordKey) {
    target = resolveStandardSearchTarget('custom_record')!;
    customFieldTypes = new Map(
      customRecordType.fields.map((field) => [field.key, field.type]),
    );
    baseConditions.push(
      eq(customRecords.organizationId, organizationId),
      eq(customRecords.recordKey, customRecordType.recordKey),
    );
  } else {
    throw new SavedSearchExecutionError(
      'UNSUPPORTED_RECORD',
      `Record "${plan.recordKey}" is not supported for saved search execution`,
    );
  }

  const selection = buildSavedSearchSelection(plan.columns, target, customFieldTypes);
  const parameters = options.parameters ?? {};

  for (const filter of plan.filters) {
    baseConditions.push(
      buildSavedSearchFilterCondition(filter, target, parameters, customFieldTypes),
    );
  }

  const whereClause = baseConditions.length === 1 ? baseConditions[0]! : and(...baseConditions)!;
  const orderBy = buildSavedSearchOrderBy(plan.sort ?? [], target, customFieldTypes);

  const page = Math.max(1, Math.floor(options.page ?? 1));
  const rawPageSize = options.pageSize ?? plan.pageSize ?? 100;
  const pageSize = Math.min(1000, Math.max(1, Math.floor(rawPageSize)));
  const offset = (page - 1) * pageSize;

  return {
    target,
    selection,
    whereClause,
    orderBy,
    page,
    pageSize,
    offset,
  };
}

// ============================================================================
// Row Mappers
// ============================================================================

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapCustomFieldRow(row: CustomFieldDefinitionRow): PersistedCustomFieldDefinition {
  return {
    id: row.id,
    organizationId: row.organizationId,
    recordKey: row.recordKey,
    fieldKey: row.fieldKey,
    label: row.label,
    ...(row.description !== null ? { description: row.description } : {}),
    type: row.type,
    lifecycle: row.lifecycle,
    placement: row.placement,
    required: row.required,
    readOnly: row.readOnly,
    ...(row.defaultValue !== null ? { defaultValue: row.defaultValue } : {}),
    searchable: row.searchable,
    filterable: row.filterable,
    sortable: row.sortable,
    visibleInApi: row.visibleInApi,
    ...(row.referenceTo !== null ? { referenceTo: row.referenceTo } : {}),
    validation: row.validation ?? {},
    permissions: row.permissions ?? { readRoles: [], writeRoles: [] },
    ui: row.ui ?? { displayOrder: 0 },
    createdBy: row.createdBy,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

function mapCustomRecordTypeRow(row: CustomRecordTypeRow): PersistedCustomRecordTypeDefinition {
  const numbering: CustomRecordNumberingJson = {
    mode: row.numbering?.mode ?? 'manual',
    ...(row.numbering?.prefix ? { prefix: row.numbering.prefix } : {}),
    nextNumber: row.nextNumber,
    minDigits: row.numbering?.minDigits ?? 5,
  };

  return {
    id: row.id,
    organizationId: row.organizationId,
    recordKey: row.recordKey,
    label: row.label,
    pluralLabel: row.pluralLabel,
    ...(row.description !== null ? { description: row.description } : {}),
    lifecycle: row.lifecycle,
    fields: row.fields ?? [],
    relationships: row.relationships ?? [],
    permissions: row.permissions ?? { readRoles: [], writeRoles: [], adminRoles: [] },
    numbering,
    ...(row.nameFieldKey !== null ? { nameFieldKey: row.nameFieldKey } : {}),
    searchable: row.searchable,
    auditEnabled: row.auditEnabled,
    evented: row.evented,
    createdBy: row.createdBy,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

function mapCustomRecordRow(row: CustomRecordRow): PersistedCustomRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    recordTypeId: row.recordTypeId,
    recordKey: row.recordKey,
    ...(row.externalId !== null ? { externalId: row.externalId } : {}),
    name: row.name,
    lifecycle: row.lifecycle,
    values: row.values ?? {},
    customFields: row.customFields ?? {},
    createdBy: row.createdBy,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

function mapSavedSearchRow(row: SavedSearchRow): PersistedSavedSearch {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    ...(row.description !== null ? { description: row.description } : {}),
    visibility: row.visibility,
    definition: row.definition,
    createdBy: row.createdBy,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

// ============================================================================
// Repository
// ============================================================================

export class OntologyExtensibilityRepository extends BaseRepository {
  // --------------------------------------------------------------------------
  // Custom Field Definitions
  // --------------------------------------------------------------------------

  async listCustomFieldDefinitions(
    organizationId: string,
    filters: { recordKey?: string; lifecycle?: string } = {},
  ): Promise<PersistedCustomFieldDefinition[]> {
    const conditions: SQL[] = [eq(customFieldDefinitions.organizationId, organizationId)];
    if (filters.recordKey) {
      conditions.push(eq(customFieldDefinitions.recordKey, filters.recordKey));
    }
    if (filters.lifecycle) {
      conditions.push(
        eq(customFieldDefinitions.lifecycle, filters.lifecycle as CustomFieldLifecycle),
      );
    }

    const rows = await this.db
      .select()
      .from(customFieldDefinitions)
      .where(and(...conditions))
      .orderBy(asc(customFieldDefinitions.recordKey), asc(customFieldDefinitions.fieldKey));

    return rows
      .map(mapCustomFieldRow)
      .sort(
        (a, b) =>
          a.recordKey.localeCompare(b.recordKey) || a.ui.displayOrder - b.ui.displayOrder,
      );
  }

  async getCustomFieldDefinitionById(
    organizationId: string,
    id: string,
  ): Promise<PersistedCustomFieldDefinition | null> {
    const rows = await this.db
      .select()
      .from(customFieldDefinitions)
      .where(
        and(
          eq(customFieldDefinitions.organizationId, organizationId),
          eq(customFieldDefinitions.id, id),
        ),
      )
      .limit(1);

    return rows[0] ? mapCustomFieldRow(rows[0]) : null;
  }

  async createCustomFieldDefinition(
    organizationId: string,
    input: CreateCustomFieldDefinitionRecordInput,
  ): Promise<PersistedCustomFieldDefinition> {
    const now = new Date();
    const [row] = await this.db
      .insert(customFieldDefinitions)
      .values({
        ...(input.id ? { id: input.id } : {}),
        organizationId,
        recordKey: input.recordKey,
        fieldKey: input.fieldKey,
        label: input.label,
        description: input.description ?? null,
        type: input.type,
        lifecycle: input.lifecycle ?? 'active',
        placement: input.placement ?? 'body',
        required: input.required ?? false,
        readOnly: input.readOnly ?? false,
        defaultValue: input.defaultValue === undefined ? null : input.defaultValue,
        searchable: input.searchable ?? false,
        filterable: input.filterable ?? false,
        sortable: input.sortable ?? false,
        visibleInApi: input.visibleInApi ?? true,
        referenceTo: input.referenceTo ?? null,
        validation: input.validation ?? {},
        permissions: input.permissions ?? { readRoles: [], writeRoles: [] },
        ui: input.ui ?? { displayOrder: 0 },
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return mapCustomFieldRow(row);
  }

  async updateCustomFieldDefinition(
    organizationId: string,
    id: string,
    patch: UpdateCustomFieldDefinitionRecordInput,
  ): Promise<PersistedCustomFieldDefinition | null> {
    const updates: Partial<typeof customFieldDefinitions.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (patch.recordKey !== undefined) updates.recordKey = patch.recordKey;
    if (patch.fieldKey !== undefined) updates.fieldKey = patch.fieldKey;
    if (patch.label !== undefined) updates.label = patch.label;
    if (patch.description !== undefined) updates.description = patch.description ?? null;
    if (patch.type !== undefined) updates.type = patch.type;
    if (patch.lifecycle !== undefined) updates.lifecycle = patch.lifecycle;
    if (patch.placement !== undefined) updates.placement = patch.placement;
    if (patch.required !== undefined) updates.required = patch.required;
    if (patch.readOnly !== undefined) updates.readOnly = patch.readOnly;
    if (patch.defaultValue !== undefined) updates.defaultValue = patch.defaultValue;
    if (patch.searchable !== undefined) updates.searchable = patch.searchable;
    if (patch.filterable !== undefined) updates.filterable = patch.filterable;
    if (patch.sortable !== undefined) updates.sortable = patch.sortable;
    if (patch.visibleInApi !== undefined) updates.visibleInApi = patch.visibleInApi;
    if (patch.referenceTo !== undefined) updates.referenceTo = patch.referenceTo ?? null;
    if (patch.validation !== undefined) updates.validation = patch.validation;
    if (patch.permissions !== undefined) updates.permissions = patch.permissions;
    if (patch.ui !== undefined) updates.ui = patch.ui;

    const [row] = await this.db
      .update(customFieldDefinitions)
      .set(updates)
      .where(
        and(
          eq(customFieldDefinitions.organizationId, organizationId),
          eq(customFieldDefinitions.id, id),
        ),
      )
      .returning();

    return row ? mapCustomFieldRow(row) : null;
  }

  async deleteCustomFieldDefinition(organizationId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(customFieldDefinitions)
      .where(
        and(
          eq(customFieldDefinitions.organizationId, organizationId),
          eq(customFieldDefinitions.id, id),
        ),
      )
      .returning({ id: customFieldDefinitions.id });

    return deleted.length > 0;
  }

  // --------------------------------------------------------------------------
  // Custom Record Types
  // --------------------------------------------------------------------------

  async listCustomRecordTypes(
    organizationId: string,
    filters: { recordKey?: string; lifecycle?: string } = {},
  ): Promise<PersistedCustomRecordTypeDefinition[]> {
    const conditions: SQL[] = [eq(customRecordTypes.organizationId, organizationId)];
    if (filters.recordKey) {
      conditions.push(eq(customRecordTypes.recordKey, filters.recordKey));
    }
    if (filters.lifecycle) {
      conditions.push(
        eq(customRecordTypes.lifecycle, filters.lifecycle as CustomRecordLifecycle),
      );
    }

    const rows = await this.db
      .select()
      .from(customRecordTypes)
      .where(and(...conditions))
      .orderBy(asc(customRecordTypes.recordKey));

    return rows.map(mapCustomRecordTypeRow);
  }

  async getCustomRecordTypeById(
    organizationId: string,
    id: string,
  ): Promise<PersistedCustomRecordTypeDefinition | null> {
    const rows = await this.db
      .select()
      .from(customRecordTypes)
      .where(
        and(
          eq(customRecordTypes.organizationId, organizationId),
          eq(customRecordTypes.id, id),
        ),
      )
      .limit(1);

    return rows[0] ? mapCustomRecordTypeRow(rows[0]) : null;
  }

  async getCustomRecordTypeByKey(
    organizationId: string,
    recordKey: string,
  ): Promise<PersistedCustomRecordTypeDefinition | null> {
    const rows = await this.db
      .select()
      .from(customRecordTypes)
      .where(
        and(
          eq(customRecordTypes.organizationId, organizationId),
          eq(customRecordTypes.recordKey, recordKey),
          ne(customRecordTypes.lifecycle, 'deprecated'),
        ),
      )
      .limit(1);

    return rows[0] ? mapCustomRecordTypeRow(rows[0]) : null;
  }

  async createCustomRecordType(
    organizationId: string,
    input: CreateCustomRecordTypeRecordInput,
  ): Promise<PersistedCustomRecordTypeDefinition> {
    const now = new Date();
    const numbering: CustomRecordNumberingJson = {
      mode: input.numbering?.mode ?? 'manual',
      ...(input.numbering?.prefix ? { prefix: input.numbering.prefix } : {}),
      nextNumber: input.numbering?.nextNumber ?? 1,
      minDigits: input.numbering?.minDigits ?? 5,
    };

    const [row] = await this.db
      .insert(customRecordTypes)
      .values({
        ...(input.id ? { id: input.id } : {}),
        organizationId,
        recordKey: input.recordKey,
        label: input.label,
        pluralLabel: input.pluralLabel,
        description: input.description ?? null,
        lifecycle: input.lifecycle ?? 'active',
        fields: input.fields,
        relationships: input.relationships ?? [],
        permissions: input.permissions ?? { readRoles: [], writeRoles: [], adminRoles: [] },
        numbering,
        nextNumber: numbering.nextNumber,
        nameFieldKey: input.nameFieldKey ?? null,
        searchable: input.searchable ?? true,
        auditEnabled: input.auditEnabled ?? true,
        evented: input.evented ?? true,
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return mapCustomRecordTypeRow(row);
  }

  async updateCustomRecordType(
    organizationId: string,
    id: string,
    patch: UpdateCustomRecordTypeRecordInput,
  ): Promise<PersistedCustomRecordTypeDefinition | null> {
    const updates: Partial<typeof customRecordTypes.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (patch.recordKey !== undefined) updates.recordKey = patch.recordKey;
    if (patch.label !== undefined) updates.label = patch.label;
    if (patch.pluralLabel !== undefined) updates.pluralLabel = patch.pluralLabel;
    if (patch.description !== undefined) updates.description = patch.description ?? null;
    if (patch.lifecycle !== undefined) updates.lifecycle = patch.lifecycle;
    if (patch.fields !== undefined) updates.fields = patch.fields;
    if (patch.relationships !== undefined) updates.relationships = patch.relationships;
    if (patch.permissions !== undefined) updates.permissions = patch.permissions;
    if (patch.numbering !== undefined) {
      updates.numbering = patch.numbering;
      updates.nextNumber = patch.numbering.nextNumber;
    }
    if (patch.nameFieldKey !== undefined) updates.nameFieldKey = patch.nameFieldKey ?? null;
    if (patch.searchable !== undefined) updates.searchable = patch.searchable;
    if (patch.auditEnabled !== undefined) updates.auditEnabled = patch.auditEnabled;
    if (patch.evented !== undefined) updates.evented = patch.evented;

    const [row] = await this.db
      .update(customRecordTypes)
      .set(updates)
      .where(
        and(
          eq(customRecordTypes.organizationId, organizationId),
          eq(customRecordTypes.id, id),
        ),
      )
      .returning();

    return row ? mapCustomRecordTypeRow(row) : null;
  }

  /**
   * Atomically increments `next_number` on a custom record type and returns the
   * allocated sequence number (`next_number - 1`) alongside the updated definition.
   * Uses a single row-locked SQL UPDATE so concurrent creators never collide.
   */
  async allocateNextCustomRecordNumber(
    organizationId: string,
    id: string,
  ): Promise<{
    allocatedNumber: number;
    formattedName: string;
    recordType: PersistedCustomRecordTypeDefinition;
  } | null> {
    const [row] = await this.db
      .update(customRecordTypes)
      .set({
        nextNumber: sql`${customRecordTypes.nextNumber} + 1`,
        numbering: sql`jsonb_set(${customRecordTypes.numbering}, '{nextNumber}', to_jsonb(${customRecordTypes.nextNumber} + 1), true)`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(customRecordTypes.organizationId, organizationId),
          eq(customRecordTypes.id, id),
        ),
      )
      .returning();

    if (!row) return null;

    const recordType = mapCustomRecordTypeRow(row);
    const allocatedNumber = row.nextNumber - 1;
    const padded = String(allocatedNumber).padStart(recordType.numbering.minDigits, '0');
    const formattedName = `${recordType.numbering.prefix ?? ''}${padded}`;

    return {
      allocatedNumber,
      formattedName,
      recordType,
    };
  }

  async deleteCustomRecordType(organizationId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(customRecordTypes)
      .where(
        and(
          eq(customRecordTypes.organizationId, organizationId),
          eq(customRecordTypes.id, id),
        ),
      )
      .returning({ id: customRecordTypes.id });

    return deleted.length > 0;
  }

  // --------------------------------------------------------------------------
  // Custom Records
  // --------------------------------------------------------------------------

  async listCustomRecords(
    organizationId: string,
    filters: { recordTypeId?: string; recordKey?: string; lifecycle?: string } = {},
  ): Promise<PersistedCustomRecord[]> {
    const conditions: SQL[] = [eq(customRecords.organizationId, organizationId)];
    if (filters.recordTypeId) {
      conditions.push(eq(customRecords.recordTypeId, filters.recordTypeId));
    }
    if (filters.recordKey) {
      conditions.push(eq(customRecords.recordKey, filters.recordKey));
    }
    if (filters.lifecycle) {
      conditions.push(
        eq(customRecords.lifecycle, filters.lifecycle as CustomRecordInstanceLifecycle),
      );
    }

    const rows = await this.db
      .select()
      .from(customRecords)
      .where(and(...conditions))
      .orderBy(asc(customRecords.recordKey), asc(customRecords.name));

    return rows.map(mapCustomRecordRow);
  }

  async hasCustomRecordsForType(organizationId: string, recordTypeId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: customRecords.id })
      .from(customRecords)
      .where(
        and(
          eq(customRecords.organizationId, organizationId),
          eq(customRecords.recordTypeId, recordTypeId),
        ),
      )
      .limit(1);

    return rows.length > 0;
  }

  async getCustomRecordById(
    organizationId: string,
    id: string,
  ): Promise<PersistedCustomRecord | null> {
    const rows = await this.db
      .select()
      .from(customRecords)
      .where(
        and(
          eq(customRecords.organizationId, organizationId),
          eq(customRecords.id, id),
        ),
      )
      .limit(1);

    return rows[0] ? mapCustomRecordRow(rows[0]) : null;
  }

  async createCustomRecord(
    organizationId: string,
    input: CreateCustomRecordInstanceInput,
  ): Promise<PersistedCustomRecord> {
    const now = new Date();
    const [row] = await this.db
      .insert(customRecords)
      .values({
        ...(input.id ? { id: input.id } : {}),
        organizationId,
        recordTypeId: input.recordTypeId,
        recordKey: input.recordKey,
        externalId: input.externalId ?? null,
        name: input.name,
        lifecycle: input.lifecycle ?? 'active',
        values: input.values ?? {},
        customFields: input.customFields ?? {},
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return mapCustomRecordRow(row);
  }

  async updateCustomRecord(
    organizationId: string,
    id: string,
    patch: UpdateCustomRecordInstanceInput,
  ): Promise<PersistedCustomRecord | null> {
    const updates: Partial<typeof customRecords.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (patch.externalId !== undefined) updates.externalId = patch.externalId;
    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.lifecycle !== undefined) updates.lifecycle = patch.lifecycle;
    if (patch.values !== undefined) updates.values = patch.values;
    if (patch.customFields !== undefined) updates.customFields = patch.customFields;

    const [row] = await this.db
      .update(customRecords)
      .set(updates)
      .where(
        and(
          eq(customRecords.organizationId, organizationId),
          eq(customRecords.id, id),
        ),
      )
      .returning();

    return row ? mapCustomRecordRow(row) : null;
  }

  async deleteCustomRecord(organizationId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(customRecords)
      .where(
        and(
          eq(customRecords.organizationId, organizationId),
          eq(customRecords.id, id),
        ),
      )
      .returning({ id: customRecords.id });

    return deleted.length > 0;
  }

  // --------------------------------------------------------------------------
  // Saved Searches
  // --------------------------------------------------------------------------

  async listSavedSearches(
    organizationId: string,
    filters: { recordKey?: string; visibility?: string; actorId?: string } = {},
  ): Promise<PersistedSavedSearch[]> {
    const conditions: SQL[] = [eq(savedSearches.organizationId, organizationId)];
    if (filters.recordKey) {
      conditions.push(eq(savedSearches.recordKey, filters.recordKey));
    }
    if (filters.visibility) {
      conditions.push(
        eq(savedSearches.visibility, filters.visibility as SavedSearchVisibility),
      );
    }
    if (filters.actorId) {
      conditions.push(
        or(
          eq(savedSearches.visibility, 'system'),
          eq(savedSearches.visibility, 'shared'),
          eq(savedSearches.createdBy, filters.actorId),
        )!,
      );
    }

    const rows = await this.db
      .select()
      .from(savedSearches)
      .where(and(...conditions))
      .orderBy(asc(savedSearches.name));

    return rows.map(mapSavedSearchRow);
  }

  async getSavedSearchById(
    organizationId: string,
    id: string,
  ): Promise<PersistedSavedSearch | null> {
    const rows = await this.db
      .select()
      .from(savedSearches)
      .where(
        and(
          eq(savedSearches.organizationId, organizationId),
          eq(savedSearches.id, id),
        ),
      )
      .limit(1);

    return rows[0] ? mapSavedSearchRow(rows[0]) : null;
  }

  async createSavedSearch(
    organizationId: string,
    input: CreateSavedSearchRecordInput,
  ): Promise<PersistedSavedSearch> {
    const now = new Date();
    const [row] = await this.db
      .insert(savedSearches)
      .values({
        ...(input.id ? { id: input.id } : {}),
        organizationId,
        name: input.name,
        description: input.description ?? null,
        recordKey: input.definition.recordKey,
        visibility: input.visibility ?? 'private',
        definition: input.definition,
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return mapSavedSearchRow(row);
  }

  async updateSavedSearch(
    organizationId: string,
    id: string,
    patch: UpdateSavedSearchRecordInput,
  ): Promise<PersistedSavedSearch | null> {
    const updates: Partial<typeof savedSearches.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.description !== undefined) updates.description = patch.description;
    if (patch.visibility !== undefined) updates.visibility = patch.visibility;
    if (patch.definition !== undefined) {
      updates.definition = patch.definition;
      updates.recordKey = patch.definition.recordKey;
    }

    const [row] = await this.db
      .update(savedSearches)
      .set(updates)
      .where(
        and(
          eq(savedSearches.organizationId, organizationId),
          eq(savedSearches.id, id),
        ),
      )
      .returning();

    return row ? mapSavedSearchRow(row) : null;
  }

  async deleteSavedSearch(organizationId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(savedSearches)
      .where(
        and(
          eq(savedSearches.organizationId, organizationId),
          eq(savedSearches.id, id),
        ),
      )
      .returning({ id: savedSearches.id });

    return deleted.length > 0;
  }

  // --------------------------------------------------------------------------
  // Live Parameterized Saved Search Execution
  // --------------------------------------------------------------------------

  async executeSavedSearchPlan(
    organizationId: string,
    plan: SavedSearchExecutionPlan,
    options: SavedSearchExecutionOptions = {},
  ): Promise<SavedSearchExecutionResult> {
    let customRecordType: PersistedCustomRecordTypeDefinition | undefined;

    if (!resolveStandardSearchTarget(plan.recordKey)) {
      const resolvedType = await this.getCustomRecordTypeByKey(organizationId, plan.recordKey);
      if (resolvedType) {
        customRecordType = resolvedType;
      }
    }

    const parts = compileSavedSearchExecutionParts(
      organizationId,
      plan,
      options,
      customRecordType,
    );

    let countQuery = this.db
      .select({ total: sql<number>`count(*)::int` })
      .from(parts.target.table) as any;

    let dataQuery = this.db
      .select(parts.selection)
      .from(parts.target.table) as any;

    if (parts.target.joinSubsidiary) {
      countQuery = countQuery.innerJoin(
        subsidiaries,
        eq(businessTransactions.subsidiaryId, subsidiaries.id),
      );
      dataQuery = dataQuery.innerJoin(
        subsidiaries,
        eq(businessTransactions.subsidiaryId, subsidiaries.id),
      );
    }

    const [countRows, dataRows] = await Promise.all([
      countQuery.where(parts.whereClause),
      dataQuery
        .where(parts.whereClause)
        .orderBy(...parts.orderBy)
        .limit(parts.pageSize)
        .offset(parts.offset),
    ]);

    const totalCount = Number(countRows[0]?.total ?? 0);

    return {
      queryPlan: {
        ...plan,
        pageSize: parts.pageSize,
      },
      rows: dataRows as Record<string, unknown>[],
      totalCount,
      page: parts.page,
      pageSize: parts.pageSize,
      executed: true,
    };
  }
}

export async function executeSavedSearchPlan(
  db: NodePgDatabase<any>,
  organizationId: string,
  plan: SavedSearchExecutionPlan,
  options: SavedSearchExecutionOptions = {},
): Promise<SavedSearchExecutionResult> {
  const repository = new OntologyExtensibilityRepository(db);
  return repository.executeSavedSearchPlan(organizationId, plan, options);
}
