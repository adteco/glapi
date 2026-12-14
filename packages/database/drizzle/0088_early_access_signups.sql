CREATE TABLE IF NOT EXISTS public.early_access_signups (
  email varchar(254) PRIMARY KEY,
  requested_at timestamptz NOT NULL DEFAULT now()
);
