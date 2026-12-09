import type { CustomFieldDefinition } from '@glapi/types/custom-fields';
import {
  ontologyExtensibilityRepository,
  type OntologyExtensibilityRepository,
  type PersistedCustomFieldDefinition,
} from '@glapi/database';

export type CustomFieldListFilter = {
  recordKey?: string;
  lifecycle?: string;
};

export interface CustomFieldStore {
  list(organizationId: string, filters?: CustomFieldListFilter): Promise<CustomFieldDefinition[]>;
  getById(organizationId: string, id: string): Promise<CustomFieldDefinition | undefined>;
  create(organizationId: string, definition: CustomFieldDefinition): Promise<CustomFieldDefinition>;
  update(
    organizationId: string,
    id: string,
    definition: CustomFieldDefinition,
  ): Promise<CustomFieldDefinition | undefined>;
  delete(organizationId: string, id: string): Promise<boolean>;
}

export function isPostgresOntologyStoreEnabled(): boolean {
  const mode = process.env.ONTOLOGY_STORE_MODE?.trim().toLowerCase();
  if (mode === 'postgres') return true;
  if (mode === 'memory') return false;
  return Boolean(process.env.DATABASE_URL) && !process.env.VITEST && process.env.NODE_ENV !== 'test';
}

function toDomainCustomFieldDefinition(row: PersistedCustomFieldDefinition): CustomFieldDefinition {
  return {
    id: row.id,
    organizationId: row.organizationId,
    recordKey: row.recordKey,
    fieldKey: row.fieldKey,
    label: row.label,
    ...(row.description !== undefined ? { description: row.description } : {}),
    type: row.type as CustomFieldDefinition['type'],
    lifecycle: row.lifecycle,
    placement: row.placement,
    required: row.required,
    readOnly: row.readOnly,
    ...(row.defaultValue !== undefined
      ? { defaultValue: row.defaultValue as CustomFieldDefinition['defaultValue'] }
      : {}),
    searchable: row.searchable,
    filterable: row.filterable,
    sortable: row.sortable,
    visibleInApi: row.visibleInApi,
    ...(row.referenceTo !== undefined ? { referenceTo: row.referenceTo } : {}),
    validation: row.validation,
    permissions: row.permissions,
    ui: row.ui,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class InMemoryCustomFieldStore implements CustomFieldStore {
  private readonly store = new Map<string, Map<string, CustomFieldDefinition>>();

  private orgStore(organizationId: string): Map<string, CustomFieldDefinition> {
    let orgMap = this.store.get(organizationId);
    if (!orgMap) {
      orgMap = new Map<string, CustomFieldDefinition>();
      this.store.set(organizationId, orgMap);
    }
    return orgMap;
  }

  async list(
    organizationId: string,
    filters: CustomFieldListFilter = {},
  ): Promise<CustomFieldDefinition[]> {
    return Array.from(this.orgStore(organizationId).values())
      .filter((definition) => {
        if (filters.recordKey && definition.recordKey !== filters.recordKey) {
          return false;
        }
        if (filters.lifecycle && definition.lifecycle !== filters.lifecycle) {
          return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          a.recordKey.localeCompare(b.recordKey) || a.ui.displayOrder - b.ui.displayOrder,
      );
  }

  async getById(organizationId: string, id: string): Promise<CustomFieldDefinition | undefined> {
    return this.orgStore(organizationId).get(id);
  }

  async create(
    organizationId: string,
    definition: CustomFieldDefinition,
  ): Promise<CustomFieldDefinition> {
    this.orgStore(organizationId).set(definition.id, definition);
    return definition;
  }

  async update(
    organizationId: string,
    id: string,
    definition: CustomFieldDefinition,
  ): Promise<CustomFieldDefinition | undefined> {
    const orgMap = this.orgStore(organizationId);
    if (!orgMap.has(id)) return undefined;
    orgMap.set(id, definition);
    return definition;
  }

  async delete(organizationId: string, id: string): Promise<boolean> {
    return this.orgStore(organizationId).delete(id);
  }

  reset(): void {
    this.store.clear();
  }
}

export class PostgresCustomFieldStore implements CustomFieldStore {
  constructor(
    private readonly repository: Pick<
      OntologyExtensibilityRepository,
      | 'listCustomFieldDefinitions'
      | 'getCustomFieldDefinitionById'
      | 'createCustomFieldDefinition'
      | 'updateCustomFieldDefinition'
      | 'deleteCustomFieldDefinition'
    > = ontologyExtensibilityRepository,
  ) {}

  async list(
    organizationId: string,
    filters: CustomFieldListFilter = {},
  ): Promise<CustomFieldDefinition[]> {
    const rows = await this.repository.listCustomFieldDefinitions(organizationId, filters);
    return rows.map(toDomainCustomFieldDefinition);
  }

  async getById(organizationId: string, id: string): Promise<CustomFieldDefinition | undefined> {
    const row = await this.repository.getCustomFieldDefinitionById(organizationId, id);
    return row ? toDomainCustomFieldDefinition(row) : undefined;
  }

  async create(
    organizationId: string,
    definition: CustomFieldDefinition,
  ): Promise<CustomFieldDefinition> {
    const created = await this.repository.createCustomFieldDefinition(organizationId, {
      id: definition.id,
      recordKey: definition.recordKey,
      fieldKey: definition.fieldKey,
      label: definition.label,
      description: definition.description,
      type: definition.type,
      lifecycle: definition.lifecycle,
      placement: definition.placement,
      required: definition.required,
      readOnly: definition.readOnly,
      defaultValue: definition.defaultValue,
      searchable: definition.searchable,
      filterable: definition.filterable,
      sortable: definition.sortable,
      visibleInApi: definition.visibleInApi,
      referenceTo: definition.referenceTo,
      validation: definition.validation ?? {},
      permissions: {
        readRoles: definition.permissions?.readRoles ?? [],
        writeRoles: definition.permissions?.writeRoles ?? [],
      },
      ui: {
        ...(definition.ui?.section ? { section: definition.ui.section } : {}),
        ...(definition.ui?.helpText ? { helpText: definition.ui.helpText } : {}),
        ...(definition.ui?.placeholder ? { placeholder: definition.ui.placeholder } : {}),
        displayOrder: definition.ui?.displayOrder ?? 0,
      },
      createdBy: definition.createdBy,
    });
    return toDomainCustomFieldDefinition(created);
  }

  async update(
    organizationId: string,
    id: string,
    definition: CustomFieldDefinition,
  ): Promise<CustomFieldDefinition | undefined> {
    const updated = await this.repository.updateCustomFieldDefinition(organizationId, id, {
      recordKey: definition.recordKey,
      fieldKey: definition.fieldKey,
      label: definition.label,
      description: definition.description,
      type: definition.type,
      lifecycle: definition.lifecycle,
      placement: definition.placement,
      required: definition.required,
      readOnly: definition.readOnly,
      defaultValue: definition.defaultValue,
      searchable: definition.searchable,
      filterable: definition.filterable,
      sortable: definition.sortable,
      visibleInApi: definition.visibleInApi,
      referenceTo: definition.referenceTo,
      validation: definition.validation ?? {},
      permissions: {
        readRoles: definition.permissions?.readRoles ?? [],
        writeRoles: definition.permissions?.writeRoles ?? [],
      },
      ui: {
        ...(definition.ui?.section ? { section: definition.ui.section } : {}),
        ...(definition.ui?.helpText ? { helpText: definition.ui.helpText } : {}),
        ...(definition.ui?.placeholder ? { placeholder: definition.ui.placeholder } : {}),
        displayOrder: definition.ui?.displayOrder ?? 0,
      },
    });
    return updated ? toDomainCustomFieldDefinition(updated) : undefined;
  }

  async delete(organizationId: string, id: string): Promise<boolean> {
    return this.repository.deleteCustomFieldDefinition(organizationId, id);
  }
}

export const defaultInMemoryCustomFieldStore = new InMemoryCustomFieldStore();

export function getDefaultCustomFieldStore(): CustomFieldStore {
  return isPostgresOntologyStoreEnabled()
    ? new PostgresCustomFieldStore()
    : defaultInMemoryCustomFieldStore;
}

export async function listCustomFieldDefinitionsForOrganization(
  organizationId: string,
  store: CustomFieldStore = getDefaultCustomFieldStore(),
): Promise<CustomFieldDefinition[]> {
  return store.list(organizationId);
}

export function resetCustomFieldStore(): void {
  defaultInMemoryCustomFieldStore.reset();
}
