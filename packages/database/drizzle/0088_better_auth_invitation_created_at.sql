-- Better Auth 1.7 validates the Drizzle schema when it starts and refuses every
-- auth request (HTTP 500, SchemaMismatchError) unless invitation.createdAt exists.
-- The column is additive and has a default, so Better Auth 1.6 keeps working
-- with it in place: apply this before rolling out the 1.7 upgrade.
ALTER TABLE "invitation"
  ADD COLUMN IF NOT EXISTS "createdAt" timestamp DEFAULT now() NOT NULL;
