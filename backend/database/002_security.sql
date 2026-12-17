-- ============================================
-- TOPHER PAY - DATABASE SECURITY MIGRATION
-- Apply after 001_initial_schema.sql.
-- ============================================

-- Create a profile automatically for each new Supabase Auth user.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (
    id, full_name, phone_e164, email, role
  )
  values (
    new.id,
    coalesce(
      new.raw_user_meta_data ->> 'full_name',
      new.raw_user_meta_data ->> 'name',
      split_part(coalesce(new.email, ''), '@', 1),
      'Topher Pay User'
    ),
    new.phone,
    new.email,
    'customer'
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

create trigger on_auth_user_created
after insert on auth.users
for each row
execute function public.handle_new_user();

-- Enable Row Level Security on every application table.
alter table public.profiles enable row level security;
alter table public.merchants enable row level security;
alter table public.merchant_payment_accounts enable row level security;
alter table public.payment_requests enable row level security;
alter table public.admin_audit_logs enable row level security;

-- Remove default client privileges, then grant only required operations.
revoke all on public.profiles from anon, authenticated;
revoke all on public.merchants from anon, authenticated;
revoke all on public.merchant_payment_accounts from anon, authenticated;
revoke all on public.payment_requests from anon, authenticated;
revoke all on public.admin_audit_logs from anon, authenticated;

grant select on public.profiles to authenticated;
grant select, insert on public.merchants to authenticated;
grant select on public.payment_requests to authenticated;

-- Users can read only their own profile.
create policy "Users can view own profile"
on public.profiles
for select
to authenticated
using (id = (select auth.uid()));

-- Merchants can read only their own merchant records.
create policy "Merchants can view own records"
on public.merchants
for select
to authenticated
using (owner_user_id = (select auth.uid()));

-- A signed-in user can submit a draft merchant application for themselves.
create policy "Users can register their own business"
on public.merchants
for insert
to authenticated
with check (
  owner_user_id = (select auth.uid())
  and status = 'draft'
);

-- Merchants can read requests belonging to their businesses.
create policy "Merchants can view their payment requests"
on public.payment_requests
for select
to authenticated
using (
  exists (
    select 1
    from public.merchants m
    where m.id = payment_requests.merchant_id
      and m.owner_user_id = (select auth.uid())
  )
);

-- Customers can read payment requests linked to their own account.
create policy "Customers can view their own payment requests"
on public.payment_requests
for select
to authenticated
using (customer_user_id = (select auth.uid()));

-- Payment accounts and admin audit logs intentionally have no
-- client-facing policies or grants. Trusted backend services only.
-- Clients cannot approve merchants or mark payments as successful.
