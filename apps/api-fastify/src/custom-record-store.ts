import type {
  CustomRecord,
  CustomRecordTypeDefinition,
} from '@glapi/types/custom-records';
import {
  ontologyExtensibilityRepository,
  type CustomRecordFieldDefinitionJson,
  type CustomRecordNumberingJson,
  type CustomRecordPermissionJson,
  type CustomRecordRelationshipJson,
  type OntologyExtensibilityRepository,
  type PersistedCustomRecord,
  type PersistedCustomRecordTypeDefinition,
} from '@glapi/database';
import { isPostgresOntologyStoreEnabled } from './custom-field-store';

export type CustomRecordTypeListFilter = {
  recordKey?: string;
  lifecycle?: string;
};

export type CustomRecordListFilter = {
  recordTypeId?: string;
  recordKey?: string;
  lifecycle?: string;
};

export type AllocatedCustomRecordNumber = {
  allocatedNumber: number;
  formattedName: string;
  recordType: CustomRecordTypeDefinition;
};

export interface CustomRecordStore {
  listTypes(
    organizationId: string,
    filters?: CustomRecordTypeListFilter,
  ): Promise<CustomRecordTypeDefinition[]>;
  getTypeById(organizationId: string, id: string): Promise<CustomRecordTypeDefinition | undefined>;
  getTypeByKey(
    organizationId: string,
    recordKey: string,
  ): Promise<CustomRecordTypeDefinition | undefined>;
  createType(
    organizationId: string,
    recordType: CustomRecordTypeDefinition,
  ): Promise<CustomRecordTypeDefinition>;
  updateType(
    organizationId: string,
    id: string,
    recordType: CustomRecordTypeDefinition,
  ): Promise<CustomRecordTypeDefinition | undefined>;
  allocateNextNumber(
    organizationId: string,
    id: string,
  ): Promise<AllocatedCustomRecordNumber | undefined>;
  deleteType(organizationId: string, id: string): Promise<boolean>;

  listRecords(
    organizationId: string,
    filters?: CustomRecordListFilter,
  ): Promise<CustomRecord[]>;
  hasRecordsForType(organizationId: string, recordTypeId: string): Promise<boolean>;
  getRecordById(organizationId: string, id: string): Promise<CustomRecord | undefined>;
  createRecord(organizationId: string, record: CustomRecord): Promise<CustomRecord>;
  updateRecord(
    organizationId: string,
    id: string,
    record: CustomRecord,
  ): Promise<CustomRecord | undefined>;
  deleteRecord(organizationId: string, id: string): Promise<boolean>;
}

function toDomainCustomRecordType(
  row: PersistedCustomRecordTypeDefinition,
): CustomRecordTypeDefinition {
  return {
    id: row.id,
    organizationId: row.organizationId,
    recordKey: row.recordKey,
    label: row.label,
    pluralLabel: row.pluralLabel,
    ...(row.description !== undefined ? { description: row.description } : {}),
    lifecycle: row.lifecycle,
    fields: row.fields as CustomRecordTypeDefinition['fields'],
    relationships: row.relationships as CustomRecordTypeDefinition['relationships'],
    permissions: row.permissions,
    numbering: row.numbering,
    ...(row.nameFieldKey !== undefined ? { nameFieldKey: row.nameFieldKey } : {}),
    searchable: row.searchable,
    auditEnabled: row.auditEnabled,
    evented: row.evented,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toDomainCustomRecord(row: PersistedCustomRecord): CustomRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    recordTypeId: row.recordTypeId,
    recordKey: row.recordKey,
    ...(row.externalId !== undefined ? { externalId: row.externalId } : {}),
    name: row.name,
    lifecycle: row.lifecycle,
    values: row.values,
    customFields: row.customFields,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class InMemoryCustomRecordStore implements CustomRecordStore {
  private readonly typeStore = new Map<string, Map<string, CustomRecordTypeDefinition>>();
  private readonly recordStore = new Map<string, Map<string, CustomRecord>>();

  private orgTypes(organizationId: string): Map<string, CustomRecordTypeDefinition> {
    let map = this.typeStore.get(organizationId);
    if (!map) {
      map = new Map<string, CustomRecordTypeDefinition>();
      this.typeStore.set(organizationId, map);
    }
    return map;
  }

  private orgRecords(organizationId: string): Map<string, CustomRecord> {
    let map = this.recordStore.get(organizationId);
    if (!map) {
      map = new Map<string, CustomRecord>();
      this.recordStore.set(organizationId, map);
    }
    return map;
  }

  async listTypes(
    organizationId: string,
    filters: CustomRecordTypeListFilter = {},
  ): Promise<CustomRecordTypeDefinition[]> {
    return Array.from(this.orgTypes(organizationId).values())
      .filter((recordType) => {
        if (filters.recordKey && recordType.recordKey !== filters.recordKey) {
          return false;
        }
        if (filters.lifecycle && recordType.lifecycle !== filters.lifecycle) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.recordKey.localeCompare(b.recordKey));
  }

  async getTypeById(
    organizationId: string,
    id: string,
  ): Promise<CustomRecordTypeDefinition | undefined> {
    return this.orgTypes(organizationId).get(id);
  }

  async getTypeByKey(
    organizationId: string,
    recordKey: string,
  ): Promise<CustomRecordTypeDefinition | undefined> {
    return Array.from(this.orgTypes(organizationId).values()).find(
      (type) => type.recordKey === recordKey && type.lifecycle !== 'deprecated',
    );
  }

  async createType(
    organizationId: string,
    recordType: CustomRecordTypeDefinition,
  ): Promise<CustomRecordTypeDefinition> {
    this.orgTypes(organizationId).set(recordType.id, recordType);
    return recordType;
  }

  async updateType(
    organizationId: string,
    id: string,
    recordType: CustomRecordTypeDefinition,
  ): Promise<CustomRecordTypeDefinition | undefined> {
    const map = this.orgTypes(organizationId);
    if (!map.has(id)) return undefined;
    map.set(id, recordType);
    return recordType;
  }

  async allocateNextNumber(
    organizationId: string,
    id: string,
  ): Promise<AllocatedCustomRecordNumber | undefined> {
    const map = this.orgTypes(organizationId);
    const existing = map.get(id);
    if (!existing) return undefined;

    const allocatedNumber = existing.numbering.nextNumber;
    const updated: CustomRecordTypeDefinition = {
      ...existing,
      numbering: {
        ...existing.numbering,
        nextNumber: allocatedNumber + 1,
      },
      updatedAt: new Date().toISOString(),
    };
    map.set(id, updated);

    const padded = String(allocatedNumber).padStart(updated.numbering.minDigits, '0');
    return {
      allocatedNumber,
      formattedName: `${updated.numbering.prefix ?? ''}${padded}`,
      recordType: updated,
    };
  }

  async deleteType(organizationId: string, id: string): Promise<boolean> {
    return this.orgTypes(organizationId).delete(id);
  }

  async listRecords(
    organizationId: string,
    filters: CustomRecordListFilter = {},
  ): Promise<CustomRecord[]> {
    return Array.from(this.orgRecords(organizationId).values())
      .filter((record) => {
        if (filters.recordTypeId && record.recordTypeId !== filters.recordTypeId) {
          return false;
        }
        if (filters.recordKey && record.recordKey !== filters.recordKey) {
          return false;
        }
        if (filters.lifecycle && record.lifecycle !== filters.lifecycle) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.recordKey.localeCompare(b.recordKey) || a.name.localeCompare(b.name));
  }

  async hasRecordsForType(organizationId: string, recordTypeId: string): Promise<boolean> {
    for (const record of this.orgRecords(organizationId).values()) {
      if (record.recordTypeId === recordTypeId) return true;
    }
    return false;
  }

  async getRecordById(organizationId: string, id: string): Promise<CustomRecord | undefined> {
    return this.orgRecords(organizationId).get(id);
  }

  async createRecord(organizationId: string, record: CustomRecord): Promise<CustomRecord> {
    this.orgRecords(organizationId).set(record.id, record);
    return record;
  }

  async updateRecord(
    organizationId: string,
    id: string,
    record: CustomRecord,
  ): Promise<CustomRecord | undefined> {
    const map = this.orgRecords(organizationId);
    if (!map.has(id)) return undefined;
    map.set(id, record);
    return record;
  }

  async deleteRecord(organizationId: string, id: string): Promise<boolean> {
    return this.orgRecords(organizationId).delete(id);
  }

  reset(): void {
    this.typeStore.clear();
    this.recordStore.clear();
  }
}

export class PostgresCustomRecordStore implements CustomRecordStore {
  constructor(
    private readonly repository: Pick<
      OntologyExtensibilityRepository,
      | 'listCustomRecordTypes'
      | 'getCustomRecordTypeById'
      | 'getCustomRecordTypeByKey'
      | 'createCustomRecordType'
      | 'updateCustomRecordType'
      | 'allocateNextCustomRecordNumber'
      | 'deleteCustomRecordType'
      | 'listCustomRecords'
      | 'hasCustomRecordsForType'
      | 'getCustomRecordById'
      | 'createCustomRecord'
      | 'updateCustomRecord'
      | 'deleteCustomRecord'
    > = ontologyExtensibilityRepository,
  ) {}

  async listTypes(
    organizationId: string,
    filters: CustomRecordTypeListFilter = {},
  ): Promise<CustomRecordTypeDefinition[]> {
    const rows = await this.repository.listCustomRecordTypes(organizationId, filters);
    return rows.map(toDomainCustomRecordType);
  }

  async getTypeById(
    organizationId: string,
    id: string,
  ): Promise<CustomRecordTypeDefinition | undefined> {
    const row = await this.repository.getCustomRecordTypeById(organizationId, id);
    return row ? toDomainCustomRecordType(row) : undefined;
  }

  async getTypeByKey(
    organizationId: string,
    recordKey: string,
  ): Promise<CustomRecordTypeDefinition | undefined> {
    const row = await this.repository.getCustomRecordTypeByKey(organizationId, recordKey);
    return row ? toDomainCustomRecordType(row) : undefined;
  }

  async createType(
    organizationId: string,
    recordType: CustomRecordTypeDefinition,
  ): Promise<CustomRecordTypeDefinition> {
    const created = await this.repository.createCustomRecordType(organizationId, {
      id: recordType.id,
      recordKey: recordType.recordKey,
      label: recordType.label,
      pluralLabel: recordType.pluralLabel,
      description: recordType.description,
      lifecycle: recordType.lifecycle,
      fields: (recordType.fields ?? []) as CustomRecordFieldDefinitionJson[],
      relationships: (recordType.relationships ?? []) as CustomRecordRelationshipJson[],
      permissions: {
        readRoles: recordType.permissions?.readRoles ?? [],
        writeRoles: recordType.permissions?.writeRoles ?? [],
        adminRoles: recordType.permissions?.adminRoles ?? [],
      } as CustomRecordPermissionJson,
      numbering: {
        mode: recordType.numbering?.mode ?? 'manual',
        ...(recordType.numbering?.prefix ? { prefix: recordType.numbering.prefix } : {}),
        nextNumber: recordType.numbering?.nextNumber ?? 1,
        minDigits: recordType.numbering?.minDigits ?? 5,
      } as CustomRecordNumberingJson,
      nameFieldKey: recordType.nameFieldKey,
      searchable: recordType.searchable,
      auditEnabled: recordType.auditEnabled,
      evented: recordType.evented,
      createdBy: recordType.createdBy,
    });
    return toDomainCustomRecordType(created);
  }

  async updateType(
    organizationId: string,
    id: string,
    recordType: CustomRecordTypeDefinition,
  ): Promise<CustomRecordTypeDefinition | undefined> {
    const updated = await this.repository.updateCustomRecordType(organizationId, id, {
      recordKey: recordType.recordKey,
      label: recordType.label,
      pluralLabel: recordType.pluralLabel,
      description: recordType.description,
      lifecycle: recordType.lifecycle,
      fields: (recordType.fields ?? []) as CustomRecordFieldDefinitionJson[],
      relationships: (recordType.relationships ?? []) as CustomRecordRelationshipJson[],
      permissions: {
        readRoles: recordType.permissions?.readRoles ?? [],
        writeRoles: recordType.permissions?.writeRoles ?? [],
        adminRoles: recordType.permissions?.adminRoles ?? [],
      } as CustomRecordPermissionJson,
      numbering: {
        mode: recordType.numbering?.mode ?? 'manual',
        ...(recordType.numbering?.prefix ? { prefix: recordType.numbering.prefix } : {}),
        nextNumber: recordType.numbering?.nextNumber ?? 1,
        minDigits: recordType.numbering?.minDigits ?? 5,
      } as CustomRecordNumberingJson,
      nameFieldKey: recordType.nameFieldKey,
      searchable: recordType.searchable,
      auditEnabled: recordType.auditEnabled,
      evented: recordType.evented,
    });
    return updated ? toDomainCustomRecordType(updated) : undefined;
  }

  async allocateNextNumber(
    organizationId: string,
    id: string,
  ): Promise<AllocatedCustomRecordNumber | undefined> {
    const result = await this.repository.allocateNextCustomRecordNumber(organizationId, id);
    if (!result) return undefined;
    return {
      allocatedNumber: result.allocatedNumber,
      formattedName: result.formattedName,
      recordType: toDomainCustomRecordType(result.recordType),
    };
  }

  async deleteType(organizationId: string, id: string): Promise<boolean> {
    return this.repository.deleteCustomRecordType(organizationId, id);
  }

  async listRecords(
    organizationId: string,
    filters: CustomRecordListFilter = {},
  ): Promise<CustomRecord[]> {
    const rows = await this.repository.listCustomRecords(organizationId, filters);
    return rows.map(toDomainCustomRecord);
  }

  async hasRecordsForType(organizationId: string, recordTypeId: string): Promise<boolean> {
    return this.repository.hasCustomRecordsForType(organizationId, recordTypeId);
  }

  async getRecordById(organizationId: string, id: string): Promise<CustomRecord | undefined> {
    const row = await this.repository.getCustomRecordById(organizationId, id);
    return row ? toDomainCustomRecord(row) : undefined;
  }

  async createRecord(organizationId: string, record: CustomRecord): Promise<CustomRecord> {
    const created = await this.repository.createCustomRecord(organizationId, {
      id: record.id,
      recordTypeId: record.recordTypeId,
      recordKey: record.recordKey,
      externalId: record.externalId,
      name: record.name,
      lifecycle: record.lifecycle,
      values: record.values,
      customFields: record.customFields,
      createdBy: record.createdBy,
    });
    return toDomainCustomRecord(created);
  }

  async updateRecord(
    organizationId: string,
    id: string,
    record: CustomRecord,
  ): Promise<CustomRecord | undefined> {
    const updated = await this.repository.updateCustomRecord(organizationId, id, {
      externalId: record.externalId ?? null,
      name: record.name,
      lifecycle: record.lifecycle,
      values: record.values,
      customFields: record.customFields,
    });
    return updated ? toDomainCustomRecord(updated) : undefined;
  }

  async deleteRecord(organizationId: string, id: string): Promise<boolean> {
    return this.repository.deleteCustomRecord(organizationId, id);
  }
}

export const defaultInMemoryCustomRecordStore = new InMemoryCustomRecordStore();

export function getDefaultCustomRecordStore(): CustomRecordStore {
  return isPostgresOntologyStoreEnabled()
    ? new PostgresCustomRecordStore()
    : defaultInMemoryCustomRecordStore;
}

export async function listCustomRecordTypesForOrganization(
  organizationId: string,
  store: CustomRecordStore = getDefaultCustomRecordStore(),
): Promise<CustomRecordTypeDefinition[]> {
  return store.listTypes(organizationId);
}

export async function listCustomRecordsForOrganization(
  organizationId: string,
  store: CustomRecordStore = getDefaultCustomRecordStore(),
): Promise<CustomRecord[]> {
  return store.listRecords(organizationId);
}

export function resetCustomRecordStore(): void {
  defaultInMemoryCustomRecordStore.reset();
}
