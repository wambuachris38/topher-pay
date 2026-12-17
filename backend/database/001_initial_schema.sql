-- Topher Pay initial PostgreSQL schema
-- Designed for a managed PostgreSQL database (for example, Supabase).
-- Apply only to a fresh development database after reviewing the migration.
-- Row-level security and policies must be added alongside the chosen auth integration
-- before exposing any table to client applications.

create extension if not exists pgcrypto;

create type public.merchant_status as enum (
  'draft',
  'pending_review',
  'needs_information',
  'approved',
  'rejected',
  'suspended'
);

create type public.collection_type as enum ('till', 'paybill');

create type public.payment_status as enum (
  'created',
  'pending',
  'succeeded',
  'failed',
  'cancelled',
  'expired'
);

create table public.profiles (
  id uuid primary key,
  full_name text not null,
  phone_e164 text,
  email text,
  role text not null default 'customer'
    check (role in ('customer', 'merchant', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.merchants (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.profiles(id),
  business_name text not null,
  contact_name text not null,
  contact_phone text not null,
  contact_email text,
  collection_type public.collection_type not null,
  till_number text,
  paybill_number text,
  account_reference_format text,
  status public.merchant_status not null default 'draft',
  review_notes text,
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint merchant_collection_number_check check (
    (collection_type = 'till' and nullif(trim(till_number), '') is not null and paybill_number is null)
    or
    (collection_type = 'paybill' and nullif(trim(paybill_number), '') is not null and till_number is null)
  )
);

create index merchants_owner_user_id_idx on public.merchants(owner_user_id);
create index merchants_status_idx on public.merchants(status);

-- This table stores non-secret identifiers and a reference to secrets held
-- outside the database in a secrets manager. Never store Consumer Secrets
-- or Lipa na M-Pesa passkeys in plaintext here.
create table public.merchant_payment_accounts (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants(id),
  provider text not null default 'safaricom',
  environment text not null default 'sandbox'
    check (environment in ('sandbox', 'production')),
  shortcode text not null,
  collection_type public.collection_type not null,
  credential_secret_ref text not null,
  is_active boolean not null default false,
  configured_by uuid references public.profiles(id),
  configured_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (merchant_id, environment, shortcode)
);

create index merchant_payment_accounts_merchant_idx
  on public.merchant_payment_accounts(merchant_id);

create table public.payment_requests (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants(id),
  payment_account_id uuid not null references public.merchant_payment_accounts(id),
  customer_user_id uuid references public.profiles(id),
  customer_phone text not null,
  amount_kes numeric(12, 2) not null check (amount_kes > 0),
  description text not null,
  status public.payment_status not null default 'created',
  idempotency_key text not null,
  daraja_checkout_request_id text unique,
  daraja_merchant_request_id text,
  mpesa_receipt_number text unique,
  result_code text,
  result_description text,
  requested_at timestamptz not null default now(),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (merchant_id, idempotency_key)
);

create index payment_requests_merchant_created_idx
  on public.payment_requests(merchant_id, created_at desc);
create index payment_requests_status_idx on public.payment_requests(status);

create table public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references public.profiles(id),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index admin_audit_logs_entity_idx
  on public.admin_audit_logs(entity_type, entity_id, created_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

create trigger merchants_set_updated_at
before update on public.merchants
for each row execute function public.set_updated_at();

create trigger merchant_payment_accounts_set_updated_at
before update on public.merchant_payment_accounts
for each row execute function public.set_updated_at();

create trigger payment_requests_set_updated_at
before update on public.payment_requests
for each row execute function public.set_updated_at();

-- IMPORTANT:
-- Do not expose these tables to an untrusted client until row-level security
-- policies have been implemented and tested for the selected auth provider.
-- Admin-only updates, merchant ownership checks, and payment callback writes
-- must be enforced server-side. Do not let clients mark payments as succeeded.
