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

DROP INDEX IF EXISTS "idx_audit_entity";
CREATE INDEX IF NOT EXISTS "idx_audit_entity"
  ON "gl_audit_trail" ("entity_id", "timestamp");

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
