import type { SavedSearch, SavedSearchQueryPlan } from '@glapi/types/saved-searches';
import {
  ontologyExtensibilityRepository,
  SavedSearchExecutionError,
  resolveStandardSearchTarget,
  type OntologyExtensibilityRepository,
  type PersistedSavedSearch,
  type SavedSearchDefinitionJson,
  type SavedSearchExecutionOptions,
  type SavedSearchExecutionPlan,
  type SavedSearchExecutionResult,
} from '@glapi/database';
import { isPostgresOntologyStoreEnabled } from './custom-field-store';
import {
  defaultInMemoryCustomRecordStore,
  type CustomRecordStore,
} from './custom-record-store';

export type SavedSearchListFilter = {
  recordKey?: string;
  visibility?: string;
  actorId?: string;
};

export interface SavedSearchStore {
  list(organizationId: string, filters?: SavedSearchListFilter): Promise<SavedSearch[]>;
  getById(organizationId: string, id: string): Promise<SavedSearch | undefined>;
  create(organizationId: string, savedSearch: SavedSearch): Promise<SavedSearch>;
  update(
    organizationId: string,
    id: string,
    savedSearch: SavedSearch,
  ): Promise<SavedSearch | undefined>;
  delete(organizationId: string, id: string): Promise<boolean>;
  executePlan(
    organizationId: string,
    plan: SavedSearchQueryPlan,
    options?: SavedSearchExecutionOptions,
  ): Promise<SavedSearchExecutionResult>;
}

function toDomainSavedSearch(row: PersistedSavedSearch): SavedSearch {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    ...(row.description !== undefined ? { description: row.description } : {}),
    visibility: row.visibility,
    definition: row.definition as SavedSearch['definition'],
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  const numA = typeof a === 'string' && a.trim() !== '' ? Number(a) : NaN;
  const numB = typeof b === 'string' && b.trim() !== '' ? Number(b) : NaN;
  if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
    return numA - numB;
  }
  return String(a).localeCompare(String(b));
}

function evaluateInMemoryFilter(
  rowValue: unknown,
  operator: string,
  expected: unknown,
  fieldKey: string,
): boolean {
  switch (operator) {
    case 'is_null':
      return rowValue === null || rowValue === undefined;
    case 'is_not_null':
      return rowValue !== null && rowValue !== undefined;
    case 'is_empty':
      return rowValue === null || rowValue === undefined || rowValue === '';
    case 'is_not_empty':
      return rowValue !== null && rowValue !== undefined && rowValue !== '';
    case 'eq':
      return expected === null
        ? rowValue === null || rowValue === undefined
        : rowValue === expected || String(rowValue) === String(expected);
    case 'neq':
      return expected === null
        ? rowValue !== null && rowValue !== undefined
        : rowValue !== expected && String(rowValue) !== String(expected);
    case 'gt':
      if (rowValue === null || rowValue === undefined) return false;
      return compareValues(rowValue, expected) > 0;
    case 'gte':
      if (rowValue === null || rowValue === undefined) return false;
      return compareValues(rowValue, expected) >= 0;
    case 'lt':
      if (rowValue === null || rowValue === undefined) return false;
      return compareValues(rowValue, expected) < 0;
    case 'lte':
      if (rowValue === null || rowValue === undefined) return false;
      return compareValues(rowValue, expected) <= 0;
    case 'in':
      if (!Array.isArray(expected)) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "in" requires an array value`,
        );
      }
      return expected.some((item) => item === rowValue || String(item) === String(rowValue));
    case 'not_in':
      if (!Array.isArray(expected)) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "not_in" requires an array value`,
        );
      }
      return !expected.some((item) => item === rowValue || String(item) === String(rowValue));
    case 'contains':
      if (rowValue === null || rowValue === undefined) return false;
      return String(rowValue).toLowerCase().includes(String(expected ?? '').toLowerCase());
    case 'starts_with':
      if (rowValue === null || rowValue === undefined) return false;
      return String(rowValue).toLowerCase().startsWith(String(expected ?? '').toLowerCase());
    case 'ends_with':
      if (rowValue === null || rowValue === undefined) return false;
      return String(rowValue).toLowerCase().endsWith(String(expected ?? '').toLowerCase());
    case 'between': {
      const bounds = Array.isArray(expected)
        ? expected
        : expected && typeof expected === 'object' && 'from' in expected && 'to' in expected
          ? [(expected as { from: unknown }).from, (expected as { to: unknown }).to]
          : null;
      if (!bounds || bounds.length !== 2) {
        throw new SavedSearchExecutionError(
          'INVALID_FILTER_VALUE',
          `Filter "${fieldKey}" with operator "between" requires a two-element range`,
        );
      }
      if (rowValue === null || rowValue === undefined) return false;
      return compareValues(rowValue, bounds[0]) >= 0 && compareValues(rowValue, bounds[1]) <= 0;
    }
    default:
      throw new SavedSearchExecutionError(
        'UNSUPPORTED_OPERATOR',
        `Unsupported filter operator "${operator}"`,
      );
  }
}

export class InMemorySavedSearchStore implements SavedSearchStore {
  private readonly store = new Map<string, Map<string, SavedSearch>>();
  private readonly seededDatasets = new Map<string, Map<string, Record<string, unknown>[]>>();

  constructor(
    private readonly customRecordStore: CustomRecordStore = defaultInMemoryCustomRecordStore,
  ) {}

  private orgStore(organizationId: string): Map<string, SavedSearch> {
    let orgMap = this.store.get(organizationId);
    if (!orgMap) {
      orgMap = new Map<string, SavedSearch>();
      this.store.set(organizationId, orgMap);
    }
    return orgMap;
  }

  /**
   * Seeds in-memory rows for a given organization and ontology recordKey so
   * unit tests can exercise `executionMode: 'execute'` without a live Postgres DB.
   */
  seedRecords(
    organizationId: string,
    recordKey: string,
    rows: Record<string, unknown>[],
  ): void {
    let orgData = this.seededDatasets.get(organizationId);
    if (!orgData) {
      orgData = new Map<string, Record<string, unknown>[]>();
      this.seededDatasets.set(organizationId, orgData);
    }
    orgData.set(recordKey, rows);
  }

  async list(
    organizationId: string,
    filters: SavedSearchListFilter = {},
  ): Promise<SavedSearch[]> {
    return Array.from(this.orgStore(organizationId).values())
      .filter((search) => {
        if (filters.recordKey && search.definition.recordKey !== filters.recordKey) {
          return false;
        }
        if (filters.visibility && search.visibility !== filters.visibility) {
          return false;
        }
        if (filters.actorId) {
          const visible =
            search.visibility === 'system' ||
            search.visibility === 'shared' ||
            search.createdBy === filters.actorId;
          if (!visible) return false;
        }
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getById(organizationId: string, id: string): Promise<SavedSearch | undefined> {
    return this.orgStore(organizationId).get(id);
  }

  async create(organizationId: string, savedSearch: SavedSearch): Promise<SavedSearch> {
    this.orgStore(organizationId).set(savedSearch.id, savedSearch);
    return savedSearch;
  }

  async update(
    organizationId: string,
    id: string,
    savedSearch: SavedSearch,
  ): Promise<SavedSearch | undefined> {
    const orgMap = this.orgStore(organizationId);
    if (!orgMap.has(id)) return undefined;
    orgMap.set(id, savedSearch);
    return savedSearch;
  }

  async delete(organizationId: string, id: string): Promise<boolean> {
    return this.orgStore(organizationId).delete(id);
  }

  async executePlan(
    organizationId: string,
    plan: SavedSearchQueryPlan,
    options: SavedSearchExecutionOptions = {},
  ): Promise<SavedSearchExecutionResult> {
    const standardTarget = resolveStandardSearchTarget(plan.recordKey);
    const customType = standardTarget
      ? undefined
      : await this.customRecordStore.getTypeByKey(organizationId, plan.recordKey);

    if (!standardTarget && !customType) {
      throw new SavedSearchExecutionError(
        'UNSUPPORTED_RECORD',
        `Record "${plan.recordKey}" is not supported for saved search execution`,
      );
    }

    const allowedFields = new Set<string>(
      standardTarget
        ? Array.from(standardTarget.columns.keys())
        : [
            ...Array.from(resolveStandardSearchTarget('custom_record')!.columns.keys()),
            ...(customType?.fields.map((field) => field.key) ?? []),
          ],
    );

    for (const column of plan.columns) {
      if (!allowedFields.has(column.key)) {
        throw new SavedSearchExecutionError(
          'UNSUPPORTED_FIELD',
          `Field "${column.key}" is not allowlisted for record "${plan.recordKey}"`,
        );
      }
    }

    for (const filter of plan.filters) {
      if (!allowedFields.has(filter.fieldKey)) {
        throw new SavedSearchExecutionError(
          'UNSUPPORTED_FIELD',
          `Field "${filter.fieldKey}" is not allowlisted for record "${plan.recordKey}"`,
        );
      }
    }

    for (const sort of plan.sort) {
      if (!allowedFields.has(sort.fieldKey)) {
        throw new SavedSearchExecutionError(
          'UNSUPPORTED_SORT_FIELD',
          `Field "${sort.fieldKey}" is not allowlisted for record "${plan.recordKey}"`,
        );
      }
    }

    let sourceRows: Record<string, unknown>[];
    if (plan.recordKey === 'custom_record' || customType) {
      const records = await this.customRecordStore.listRecords(
        organizationId,
        customType ? { recordKey: customType.recordKey } : {},
      );
      sourceRows = records.map((record) => ({
        ...record.values,
        id: record.id,
        organizationId: record.organizationId,
        recordTypeId: record.recordTypeId,
        recordKey: record.recordKey,
        externalId: record.externalId ?? null,
        name: record.name,
        lifecycle: record.lifecycle,
        values: record.values,
        customFields: record.customFields,
        createdBy: record.createdBy,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      }));
    } else {
      sourceRows = [...(this.seededDatasets.get(organizationId)?.get(plan.recordKey) ?? [])];
    }

    const parameters = options.parameters ?? {};
    const filtered = sourceRows.filter((row) =>
      plan.filters.every((filter) => {
        const expected =
          filter.value !== undefined
            ? filter.value
            : filter.parameterKey !== undefined
              ? parameters[filter.parameterKey]
              : undefined;
        return evaluateInMemoryFilter(row[filter.fieldKey], filter.operator, expected, filter.fieldKey);
      }),
    );

    const sorted = [...filtered].sort((a, b) => {
      for (const sort of plan.sort) {
        const cmp = compareValues(a[sort.fieldKey], b[sort.fieldKey]);
        if (cmp !== 0) {
          return sort.direction === 'desc' ? -cmp : cmp;
        }
      }
      return 0;
    });

    const page = Math.max(1, Math.floor(options.page ?? 1));
    const pageSize = Math.min(1000, Math.max(1, Math.floor(options.pageSize ?? plan.pageSize ?? 100)));
    const offset = (page - 1) * pageSize;

    const projected = sorted.slice(offset, offset + pageSize).map((row) => {
      const projectedRow: Record<string, unknown> = {};
      for (const column of plan.columns) {
        projectedRow[column.key] = row[column.key] ?? null;
      }
      return projectedRow;
    });

    return {
      queryPlan: {
        ...(plan as SavedSearchExecutionPlan),
        pageSize,
      },
      rows: projected,
      totalCount: sorted.length,
      page,
      pageSize,
      executed: true,
    };
  }

  reset(): void {
    this.store.clear();
    this.seededDatasets.clear();
  }
}

export class PostgresSavedSearchStore implements SavedSearchStore {
  constructor(
    private readonly repository: Pick<
      OntologyExtensibilityRepository,
      | 'listSavedSearches'
      | 'getSavedSearchById'
      | 'createSavedSearch'
      | 'updateSavedSearch'
      | 'deleteSavedSearch'
      | 'executeSavedSearchPlan'
    > = ontologyExtensibilityRepository,
  ) {}

  async list(
    organizationId: string,
    filters: SavedSearchListFilter = {},
  ): Promise<SavedSearch[]> {
    const rows = await this.repository.listSavedSearches(organizationId, filters);
    return rows.map(toDomainSavedSearch);
  }

  async getById(organizationId: string, id: string): Promise<SavedSearch | undefined> {
    const row = await this.repository.getSavedSearchById(organizationId, id);
    return row ? toDomainSavedSearch(row) : undefined;
  }

  async create(organizationId: string, savedSearch: SavedSearch): Promise<SavedSearch> {
    const created = await this.repository.createSavedSearch(organizationId, {
      id: savedSearch.id,
      name: savedSearch.name,
      description: savedSearch.description,
      visibility: savedSearch.visibility,
      definition: savedSearch.definition as SavedSearchDefinitionJson,
      createdBy: savedSearch.createdBy,
    });
    return toDomainSavedSearch(created);
  }

  async update(
    organizationId: string,
    id: string,
    savedSearch: SavedSearch,
  ): Promise<SavedSearch | undefined> {
    const updated = await this.repository.updateSavedSearch(organizationId, id, {
      name: savedSearch.name,
      description: savedSearch.description ?? null,
      visibility: savedSearch.visibility,
      definition: savedSearch.definition as SavedSearchDefinitionJson,
    });
    return updated ? toDomainSavedSearch(updated) : undefined;
  }

  async delete(organizationId: string, id: string): Promise<boolean> {
    return this.repository.deleteSavedSearch(organizationId, id);
  }

  async executePlan(
    organizationId: string,
    plan: SavedSearchQueryPlan,
    options: SavedSearchExecutionOptions = {},
  ): Promise<SavedSearchExecutionResult> {
    return this.repository.executeSavedSearchPlan(
      organizationId,
      plan as SavedSearchExecutionPlan,
      options,
    );
  }
}

export const defaultInMemorySavedSearchStore = new InMemorySavedSearchStore(
  defaultInMemoryCustomRecordStore,
);

export function getDefaultSavedSearchStore(): SavedSearchStore {
  return isPostgresOntologyStoreEnabled()
    ? new PostgresSavedSearchStore()
    : defaultInMemorySavedSearchStore;
}

export function resetSavedSearchStore(): void {
  defaultInMemorySavedSearchStore.reset();
}
