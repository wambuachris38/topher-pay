-- Topher Pay: add Pochi la Biashara as a merchant collection destination.
-- Safe to apply after 001_initial_schema.sql and 002_security.sql.
alter type public.collection_type add value if not exists 'pochi';

alter table public.merchants
  add column if not exists pochi_phone text;

alter table public.merchants
  drop constraint if exists merchant_collection_number_check;

alter table public.merchants
  add constraint merchant_collection_number_check check (
    (collection_type = 'till'
      and nullif(trim(till_number), '') is not null
      and paybill_number is null
      and pochi_phone is null)
    or
    (collection_type = 'paybill'
      and nullif(trim(paybill_number), '') is not null
      and till_number is null
      and pochi_phone is null)
    or
    (collection_type = 'pochi'
      and nullif(trim(pochi_phone), '') is not null
      and till_number is null
      and paybill_number is null)
  );

-- Pochi is linked to the merchant's registered M-Pesa phone, not a shortcode.
alter table public.merchant_payment_accounts
  alter column shortcode drop not null,
  add column if not exists destination_phone text;

alter table public.merchant_payment_accounts
  drop constraint if exists merchant_payment_accounts_collection_type_check;

alter table public.merchant_payment_accounts
  add constraint merchant_payment_accounts_collection_destination_check check (
    (collection_type = 'pochi'
      and nullif(trim(destination_phone), '') is not null
      and shortcode is null)
    or
    (collection_type in ('till', 'paybill')
      and nullif(trim(shortcode), '') is not null
      and destination_phone is null)
  );

comment on column public.merchants.pochi_phone is
  'Merchant M-Pesa phone registered for Pochi la Biashara. Do not store API secrets here.';
