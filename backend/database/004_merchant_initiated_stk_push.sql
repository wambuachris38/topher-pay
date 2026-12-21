-- Merchant-initiated STK Push. Daraja credentials remain in Render environment variables.
alter table public.payment_requests
  add column if not exists initiated_by_user_id uuid references public.profiles(id);

create index if not exists payment_requests_initiated_by_idx
  on public.payment_requests(initiated_by_user_id, requested_at desc);
