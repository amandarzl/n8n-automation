-- Schema for the invoice ingestion pipeline (PostgreSQL 14+ and Supabase).
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS invoices (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vendor_name     text          NOT NULL,
  invoice_number  text          NOT NULL,
  invoice_date    date          NOT NULL,
  due_date        date          NOT NULL,
  currency        char(3)       NOT NULL,
  line_items      jsonb         NOT NULL,
  subtotal        numeric(14,2) NOT NULL,
  tax             numeric(14,2) NOT NULL,
  total           numeric(14,2) NOT NULL,
  confidence      numeric(4,3)  NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  source          text          NOT NULL CHECK (source IN ('gmail', 'drive')),
  filename        text          NOT NULL,
  source_ref      text          NOT NULL,
  created_at      timestamptz   NOT NULL DEFAULT now()
);

-- Duplicate key: vendor + invoice number, ignoring letter case.
CREATE UNIQUE INDEX IF NOT EXISTS invoices_vendor_number_key
  ON invoices ((lower(vendor_name)), (lower(invoice_number)));

CREATE TABLE IF NOT EXISTS invoice_exceptions (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_ref      text        NOT NULL UNIQUE,   -- one row per received file, so retries do not duplicate
  source          text        NOT NULL CHECK (source IN ('gmail', 'drive')),
  filename        text        NOT NULL,
  mime_type       text,
  vendor_name     text,
  invoice_number  text,
  raw_extraction  jsonb,
  errors          jsonb       NOT NULL,
  resolved        boolean     NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Supabase exposes public tables through its REST API. With row level security on and
-- no policies, that API cannot read them; the direct Postgres connection used by n8n
-- (the table owner) is unaffected.
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_exceptions ENABLE ROW LEVEL SECURITY;
