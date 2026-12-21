-- Topher Pay manual M-Pesa collection with C2B confirmation callbacks.
-- Apply after 001_initial_schema.sql and 002_security.sql.
-- This migration does not enable live collection by itself.

-- Use text for collection types so Pochi can be represented without an enum migration.
alter table public.merchants
  alter column collection_type type text using collection_type::text;
alter table public.merchants
  add column if not exists pochi_phone text;

alter table public.merchants
  drop constraint if exists merchant_collection_number_check;
alter table public.merchants
  add constraint merchant_collection_number_check check (
    (collection_type = 'till'
      and nullif(trim(till_number), '') is not null
      and paybill_number is null and pochi_phone is null)
    or
    (collection_type = 'paybill'
      and nullif(trim(paybill_number), '') is not null
      and till_number is null and pochi_phone is null)
    or
    (collection_type = 'pochi'
      and nullif(trim(pochi_phone), '') is not null
      and till_number is null and paybill_number is null)
  );

alter table public.merchant_payment_accounts
  alter column collection_type type text using collection_type::text;

-- Manual payments do not require a Daraja Lipa-na-M-Pesa account/passkey.
alter table public.payment_requests
  alter column payment_account_id drop not null;

alter table public.payment_requests
  add column if not exists merchant_shortcode text,
  add column if not exists customer_submitted_receipt text,
  add column if not exists payment_instructions text;

-- Store incoming C2B confirmation notices independently. This supports both
-- callback-first and customer-reference-first arrival order, and prevents
-- clients from fabricating a successful payment.
create table if not exists public.mpesa_c2b_transactions (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants(id),
  shortcode text not null,
  transaction_id text not null unique,
  amount_kes numeric(12,2) not null check (amount_kes > 0),
  bill_reference text,
  phone_masked text,
  transaction_time text,
  raw_payload jsonb not null default '{}'::jsonb,
  matched_payment_request_id uuid references public.payment_requests(id),
  received_at timestamptz not null default now()
);

create index if not exists mpesa_c2b_transactions_merchant_received_idx
  on public.mpesa_c2b_transactions(merchant_id, received_at desc);

alter table public.mpesa_c2b_transactions enable row level security;
revoke all on public.mpesa_c2b_transactions from anon, authenticated;
-- Writes and reads are performed only by the trusted backend service role.

-- Do not grant clients update rights on payment_requests. Only the backend
-- may change a request to succeeded after matching a Safaricom C2B callback.

-- Prevent the same customer-supplied receipt from being attached to multiple requests.
create unique index if not exists payment_requests_customer_receipt_unique
  on public.payment_requests(customer_submitted_receipt)
  where customer_submitted_receipt is not null;
