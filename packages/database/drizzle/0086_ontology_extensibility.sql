-- Durable Ontology & Extensibility Persistence (glapi-5q5)
-- Tables: custom_field_definitions, custom_record_types, custom_records, saved_searches

DO $$ BEGIN
  CREATE TYPE "custom_field_lifecycle" AS ENUM ('draft', 'active', 'inactive', 'deprecated');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "custom_field_placement" AS ENUM ('body', 'line', 'sublist');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "custom_record_lifecycle" AS ENUM ('draft', 'active', 'inactive', 'deprecated');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "custom_record_instance_lifecycle" AS ENUM ('active', 'inactive', 'archived');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "saved_search_visibility" AS ENUM ('private', 'shared', 'system');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "custom_field_definitions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "record_key" text NOT NULL,
  "field_key" text NOT NULL,
  "label" text NOT NULL,
  "description" text,
  "type" text NOT NULL,
  "lifecycle" "custom_field_lifecycle" DEFAULT 'active' NOT NULL,
  "placement" "custom_field_placement" DEFAULT 'body' NOT NULL,
  "required" boolean DEFAULT false NOT NULL,
  "read_only" boolean DEFAULT false NOT NULL,
  "default_value" jsonb,
  "searchable" boolean DEFAULT false NOT NULL,
  "filterable" boolean DEFAULT false NOT NULL,
  "sortable" boolean DEFAULT false NOT NULL,
  "visible_in_api" boolean DEFAULT true NOT NULL,
  "reference_to" text,
  "validation" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "permissions" jsonb DEFAULT '{"readRoles":[],"writeRoles":[]}'::jsonb NOT NULL,
  "ui" jsonb DEFAULT '{"displayOrder":0}'::jsonb NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "ux_custom_field_definitions_org_record_field"
  ON "custom_field_definitions" ("organization_id", "record_key", "field_key")
  WHERE "lifecycle" <> 'deprecated';

CREATE INDEX IF NOT EXISTS "idx_custom_field_definitions_org_record_lifecycle"
  ON "custom_field_definitions" ("organization_id", "record_key", "lifecycle");

CREATE TABLE IF NOT EXISTS "custom_record_types" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "record_key" text NOT NULL,
  "label" text NOT NULL,
  "plural_label" text NOT NULL,
  "description" text,
  "lifecycle" "custom_record_lifecycle" DEFAULT 'active' NOT NULL,
  "fields" jsonb NOT NULL,
  "relationships" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "permissions" jsonb DEFAULT '{"readRoles":[],"writeRoles":[],"adminRoles":[]}'::jsonb NOT NULL,
  "numbering" jsonb DEFAULT '{"mode":"manual","nextNumber":1,"minDigits":5}'::jsonb NOT NULL,
  "next_number" integer DEFAULT 1 NOT NULL,
  "name_field_key" text,
  "searchable" boolean DEFAULT true NOT NULL,
  "audit_enabled" boolean DEFAULT true NOT NULL,
  "evented" boolean DEFAULT true NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "chk_custom_record_types_next_number" CHECK ("next_number" >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS "ux_custom_record_types_org_record_key"
  ON "custom_record_types" ("organization_id", "record_key")
  WHERE "lifecycle" <> 'deprecated';

CREATE INDEX IF NOT EXISTS "idx_custom_record_types_org_lifecycle"
  ON "custom_record_types" ("organization_id", "lifecycle");

CREATE TABLE IF NOT EXISTS "custom_records" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "record_type_id" uuid NOT NULL REFERENCES "custom_record_types"("id") ON DELETE RESTRICT,
  "record_key" text NOT NULL,
  "external_id" text,
  "name" text NOT NULL,
  "lifecycle" "custom_record_instance_lifecycle" DEFAULT 'active' NOT NULL,
  "values" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "custom_fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_custom_records_org_record_type"
  ON "custom_records" ("organization_id", "record_type_id");

CREATE INDEX IF NOT EXISTS "idx_custom_records_org_key_lifecycle"
  ON "custom_records" ("organization_id", "record_key", "lifecycle");

CREATE UNIQUE INDEX IF NOT EXISTS "ux_custom_records_org_key_external_id"
  ON "custom_records" ("organization_id", "record_key", "external_id")
  WHERE "external_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_custom_records_values_gin"
  ON "custom_records" USING GIN ("values");

CREATE INDEX IF NOT EXISTS "idx_custom_records_custom_fields_gin"
  ON "custom_records" USING GIN ("custom_fields");

CREATE TABLE IF NOT EXISTS "saved_searches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "description" text,
  "record_key" text NOT NULL,
  "visibility" "saved_search_visibility" DEFAULT 'private' NOT NULL,
  "definition" jsonb NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_saved_searches_org_record_key"
  ON "saved_searches" ("organization_id", "record_key");

CREATE INDEX IF NOT EXISTS "idx_saved_searches_org_visibility_creator"
  ON "saved_searches" ("organization_id", "visibility", "created_by");

CREATE INDEX IF NOT EXISTS "idx_saved_searches_org_name"
  ON "saved_searches" ("organization_id", "name");

-- Row Level Security (multi-tenant isolation)
ALTER TABLE "custom_field_definitions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "custom_record_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "custom_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "saved_searches" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "custom_field_definitions_org_isolation" ON "custom_field_definitions";
CREATE POLICY "custom_field_definitions_org_isolation" ON "custom_field_definitions"
  USING ("organization_id" = current_setting('app.current_organization_id', true)::uuid)
  WITH CHECK ("organization_id" = current_setting('app.current_organization_id', true)::uuid);

DROP POLICY IF EXISTS "custom_record_types_org_isolation" ON "custom_record_types";
CREATE POLICY "custom_record_types_org_isolation" ON "custom_record_types"
  USING ("organization_id" = current_setting('app.current_organization_id', true)::uuid)
  WITH CHECK ("organization_id" = current_setting('app.current_organization_id', true)::uuid);

DROP POLICY IF EXISTS "custom_records_org_isolation" ON "custom_records";
CREATE POLICY "custom_records_org_isolation" ON "custom_records"
  USING ("organization_id" = current_setting('app.current_organization_id', true)::uuid)
  WITH CHECK ("organization_id" = current_setting('app.current_organization_id', true)::uuid);

DROP POLICY IF EXISTS "saved_searches_org_isolation" ON "saved_searches";
CREATE POLICY "saved_searches_org_isolation" ON "saved_searches"
  USING ("organization_id" = current_setting('app.current_organization_id', true)::uuid)
  WITH CHECK ("organization_id" = current_setting('app.current_organization_id', true)::uuid);
