-- Ledger posting foundation (glapi-xjx, glapi-qzb.1, glapi-qzb.3, glapi-1us.4, glapi-6au.4)
--
-- 1. Replace UNIQUE indexes that the design documents specify as plain indexes.
--    As created by 0002 they allowed one transaction per subsidiary per day, one
--    transaction per period and status, an account only once per entry, and one
--    balance row per account per period.
-- 2. Give gl_account_balances a unique key that treats NULL dimensions as equal,
--    so balances can be maintained with INSERT ... ON CONFLICT.
-- 3. Let gl_account_mappings hold more than one non-default mapping per role.
-- 4. Add the dimensions that labor-cost and subscription revenue posting need.

-- 0. gl_account_mappings ----------------------------------------------------
-- No migration ever created this table: it exists only where the schema was
-- pushed, and production is not one of those places. Posting resolves its
-- accounts from it, so create it here with the shape the Drizzle schema declares.
CREATE TABLE IF NOT EXISTS "gl_account_mappings" (
  "id" text PRIMARY KEY NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "mapping_name" text NOT NULL,
  "description" text,
  "account_type" text NOT NULL,
  "transaction_type" text NOT NULL,
  "gl_account_code" text NOT NULL,
  "gl_account_name" text NOT NULL,
  "gl_account_type" text,
  "subsidiary_id" uuid REFERENCES "subsidiaries"("id") ON DELETE SET NULL,
  "department_id" uuid REFERENCES "departments"("id") ON DELETE SET NULL,
  "location_id" uuid REFERENCES "locations"("id") ON DELETE SET NULL,
  "class_id" uuid REFERENCES "classes"("id") ON DELETE SET NULL,
  "item_id" uuid REFERENCES "items"("id") ON DELETE SET NULL,
  "item_category" text,
  "priority" integer DEFAULT 0 NOT NULL,
  "mapping_rules" jsonb,
  "is_active" boolean DEFAULT true NOT NULL,
  "is_default" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_by" text,
  "updated_by" text
);

CREATE INDEX IF NOT EXISTS "gl_mappings_org_idx"
  ON "gl_account_mappings" ("organization_id");
CREATE INDEX IF NOT EXISTS "gl_mappings_account_type_idx"
  ON "gl_account_mappings" ("account_type");
CREATE INDEX IF NOT EXISTS "gl_mappings_transaction_type_idx"
  ON "gl_account_mappings" ("transaction_type");
CREATE INDEX IF NOT EXISTS "gl_mappings_priority_idx"
  ON "gl_account_mappings" ("priority");
CREATE INDEX IF NOT EXISTS "gl_mappings_active_idx"
  ON "gl_account_mappings" ("is_active");
CREATE INDEX IF NOT EXISTS "gl_mappings_dimension_idx"
  ON "gl_account_mappings" (
    "organization_id", "account_type", "subsidiary_id", "department_id",
    "location_id", "class_id", "item_id"
  );

-- Tenant isolation, as 0083 applies to the tables it creates.
ALTER TABLE "gl_account_mappings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "gl_account_mappings" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "gl_account_mappings_tenant_isolation"
  ON "gl_account_mappings";
CREATE POLICY "gl_account_mappings_tenant_isolation" ON "gl_account_mappings"
  USING ("organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK ("organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

-- 0. Preflight --------------------------------------------------------------
-- Deployed databases were not all built the same way: some tables come from the
-- SQL migrations, others from a schema push, and the two disagree in places.
-- Report every column this migration depends on that is absent, in one error,
-- instead of failing on the first one.
DO $$
DECLARE
  missing text;
  found_elsewhere text;
BEGIN
  SELECT string_agg(req.t || '.' || req.c, ', ' ORDER BY req.t, req.c)
    INTO missing
  FROM (VALUES
    ('gl_transactions', 'transaction_date'),
    ('gl_transactions', 'subsidiary_id'),
    ('gl_transactions', 'period_id'),
    ('gl_transactions', 'status'),
    ('gl_transactions', 'source_transaction_id'),
    ('gl_transaction_lines', 'account_id'),
    ('gl_transaction_lines', 'transaction_id'),
    ('gl_posting_rules', 'transaction_type_id'),
    ('gl_posting_rules', 'subsidiary_id'),
    ('gl_posting_rules', 'is_active'),
    ('gl_posting_rules', 'effective_date'),
    ('gl_audit_trail', 'table_name'),
    ('gl_audit_trail', 'record_id'),
    ('gl_audit_trail', 'timestamp'),
    ('gl_account_balances', 'organization_id'),
    ('gl_account_balances', 'account_id'),
    ('gl_account_balances', 'subsidiary_id'),
    ('gl_account_balances', 'period_id'),
    ('gl_account_balances', 'class_id'),
    ('gl_account_balances', 'department_id'),
    ('gl_account_balances', 'location_id'),
    ('gl_account_balances', 'currency_code'),
    ('gl_account_mappings', 'organization_id'),
    ('gl_account_mappings', 'account_type'),
    ('gl_account_mappings', 'transaction_type'),
    ('gl_account_mappings', 'is_default'),
    ('time_entries', 'organization_id'),
    ('time_entries', 'subsidiary_id'),
    ('time_entries', 'entry_date'),
    ('time_entries', 'status'),
    ('time_entries', 'gl_transaction_id'),
    ('time_entries', 'gl_posting_batch_id'),
    ('time_entry_batches', 'organization_id'),
    ('subscriptions', 'organization_id'),
    ('revenue_schedules', 'organization_id'),
    ('revenue_schedules', 'schedule_date'),
    ('revenue_schedules', 'status'),
    ('departments', 'id'),
    ('classes', 'id'),
    ('locations', 'id'),
    ('subsidiaries', 'id')
  ) AS req(t, c)
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns col
    WHERE col.table_schema = current_schema()
      AND col.table_name = req.t
      AND col.column_name = req.c
  );

  IF missing IS NOT NULL THEN
    -- Say where the affected tables do exist, so a table that lives in more
    -- than one schema, or has an older shape, can be told apart from the log.
    SELECT string_agg(
             tab.table_schema || '.' || tab.table_name || ' (' || tab.cols || ')',
             '; ' ORDER BY tab.table_schema, tab.table_name)
      INTO found_elsewhere
    FROM (
      SELECT col.table_schema, col.table_name,
             string_agg(col.column_name, ', ' ORDER BY col.ordinal_position) AS cols
      FROM information_schema.columns col
      WHERE col.table_name IN ('revenue_schedules', 'time_entries',
                               'time_entry_batches', 'subscriptions',
                               'gl_account_mappings', 'gl_account_balances',
                               'gl_audit_trail')
        AND col.table_schema NOT IN ('pg_catalog', 'information_schema')
        AND position(col.table_name || '.' IN missing) > 0
      GROUP BY col.table_schema, col.table_name
    ) tab;

    RAISE EXCEPTION
      '0087_ledger_posting_foundation cannot run: missing columns: %', missing
      USING DETAIL = format('current_schema=%s search_path=%s tables found: %s',
                            current_schema(), current_setting('search_path'),
                            COALESCE(found_elsewhere, 'none'));
  END IF;
END $$;

-- 1. gl_transactions -------------------------------------------------------
DROP INDEX IF EXISTS "idx_gl_trans_date_sub";
CREATE INDEX IF NOT EXISTS "idx_gl_trans_date_sub"
  ON "gl_transactions" ("transaction_date", "subsidiary_id");

DROP INDEX IF EXISTS "idx_gl_trans_period";
CREATE INDEX IF NOT EXISTS "idx_gl_trans_period"
  ON "gl_transactions" ("period_id", "status");

DROP INDEX IF EXISTS "idx_gl_trans_source";
CREATE INDEX IF NOT EXISTS "idx_gl_trans_source"
  ON "gl_transactions" ("source_transaction_id");

-- gl_transaction_lines ------------------------------------------------------
DROP INDEX IF EXISTS "idx_gl_line_account";
CREATE INDEX IF NOT EXISTS "idx_gl_line_account"
  ON "gl_transaction_lines" ("account_id", "transaction_id");

-- gl_posting_rules ----------------------------------------------------------
DROP INDEX IF EXISTS "idx_posting_rules_type_sub";
CREATE INDEX IF NOT EXISTS "idx_posting_rules_type_sub"
  ON "gl_posting_rules" ("transaction_type_id", "subsidiary_id");

DROP INDEX IF EXISTS "idx_posting_rules_active";
CREATE INDEX IF NOT EXISTS "idx_posting_rules_active"
  ON "gl_posting_rules" ("is_active", "effective_date");

-- gl_audit_trail ------------------------------------------------------------
DROP INDEX IF EXISTS "idx_audit_table_record";
CREATE INDEX IF NOT EXISTS "idx_audit_table_record"
  ON "gl_audit_trail" ("table_name", "record_id");

-- The actor column is user_id where 0002 created the table and entity_id where
-- the table was pushed from the Drizzle schema. Either way its index was UNIQUE
-- on (actor, timestamp), which allowed one audit row per actor per instant.
DROP INDEX IF EXISTS "idx_audit_user";
DROP INDEX IF EXISTS "idx_audit_entity";
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'gl_audit_trail' AND column_name = 'user_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS "idx_audit_user"
      ON "gl_audit_trail" ("user_id", "timestamp");
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'gl_audit_trail' AND column_name = 'entity_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS "idx_audit_entity"
      ON "gl_audit_trail" ("entity_id", "timestamp");
  END IF;
END $$;

-- 2. gl_account_balances ----------------------------------------------------
DROP INDEX IF EXISTS "idx_balance_account_period";
CREATE INDEX IF NOT EXISTS "idx_balance_account_period"
  ON "gl_account_balances" ("account_id", "period_id");

DROP INDEX IF EXISTS "idx_balance_sub_period";
CREATE INDEX IF NOT EXISTS "idx_balance_sub_period"
  ON "gl_account_balances" ("subsidiary_id", "period_id");

-- NULL class, department and location must collide, which a plain unique index
-- does not do. This fails if duplicate balance rows already exist; rebuild
-- balances from gl_transaction_lines before re-running in that case.
CREATE UNIQUE INDEX IF NOT EXISTS "ux_gl_account_balances_key"
  ON "gl_account_balances" (
    "organization_id",
    "account_id",
    "subsidiary_id",
    "period_id",
    (COALESCE("class_id", '00000000-0000-0000-0000-000000000000'::uuid)),
    (COALESCE("department_id", '00000000-0000-0000-0000-000000000000'::uuid)),
    (COALESCE("location_id", '00000000-0000-0000-0000-000000000000'::uuid)),
    "currency_code"
  );

-- 3. gl_account_mappings ----------------------------------------------------
ALTER TABLE "gl_account_mappings"
  DROP CONSTRAINT IF EXISTS "gl_mappings_default_unique";

CREATE UNIQUE INDEX IF NOT EXISTS "ux_gl_mappings_default"
  ON "gl_account_mappings" ("organization_id", "account_type", "transaction_type")
  WHERE "is_default" = true;

-- 4. Posting dimensions -----------------------------------------------------
ALTER TABLE "time_entries"
  ADD COLUMN IF NOT EXISTS "department_id" uuid REFERENCES "departments"("id"),
  ADD COLUMN IF NOT EXISTS "class_id" uuid REFERENCES "classes"("id"),
  ADD COLUMN IF NOT EXISTS "location_id" uuid REFERENCES "locations"("id");

CREATE INDEX IF NOT EXISTS "idx_time_entries_labor_posting"
  ON "time_entries" ("organization_id", "subsidiary_id", "entry_date")
  WHERE "status" = 'APPROVED' AND "gl_transaction_id" IS NULL;

-- A posting batch is the source event of one labor-cost ledger entry.
ALTER TABLE "time_entry_batches"
  ADD COLUMN IF NOT EXISTS "subsidiary_id" uuid REFERENCES "subsidiaries"("id"),
  ADD COLUMN IF NOT EXISTS "idempotency_key" text,
  ADD COLUMN IF NOT EXISTS "gl_transaction_id" uuid REFERENCES "gl_transactions"("id");

CREATE UNIQUE INDEX IF NOT EXISTS "ux_time_entry_batches_idempotency"
  ON "time_entry_batches" ("organization_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_time_entries_posting_batch"
  ON "time_entries" ("gl_posting_batch_id")
  WHERE "gl_posting_batch_id" IS NOT NULL;

ALTER TABLE "subscriptions"
  ADD COLUMN IF NOT EXISTS "subsidiary_id" uuid REFERENCES "subsidiaries"("id"),
  ADD COLUMN IF NOT EXISTS "currency_code" text,
  ADD COLUMN IF NOT EXISTS "exchange_rate" numeric(12, 6) DEFAULT 1 NOT NULL,
  ADD COLUMN IF NOT EXISTS "department_id" uuid REFERENCES "departments"("id"),
  ADD COLUMN IF NOT EXISTS "class_id" uuid REFERENCES "classes"("id"),
  ADD COLUMN IF NOT EXISTS "location_id" uuid REFERENCES "locations"("id");

CREATE INDEX IF NOT EXISTS "idx_subscriptions_org_subsidiary"
  ON "subscriptions" ("organization_id", "subsidiary_id");

CREATE INDEX IF NOT EXISTS "idx_revenue_schedules_recognition_queue"
  ON "revenue_schedules" ("organization_id", "schedule_date")
  WHERE "status" = 'scheduled';
