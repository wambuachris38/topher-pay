# Topher Pay backend setup

## Required Render environment variables

Set these in the private environment settings for the `topher-pay-api` service:

- `SUPABASE_URL`: the Supabase project URL.
- `SUPABASE_PUBLISHABLE_KEY`: the project's publishable key.
- `SUPABASE_SERVICE_ROLE_KEY`: the Supabase service-role secret. **Keep this only in Render's secret environment settings. Never add it to GitHub, the Android app, or a chat message.**

After saving environment variables, redeploy the backend. The `/health` response should report `supabaseConfigured: true` and `adminConfigured: true`. Payments must continue to report `paymentsEnabled: false`.

## Apply the Pochi migration

After the initial schema and security migrations, run `database/003_pochi_collection.sql` in the Supabase SQL Editor. It adds Pochi as a collection type and stores the merchant's Pochi phone separately from Till/Paybill numbers.

Pochi is associated with the merchant's existing M-Pesa line. This API records the destination for review; it does not claim to initiate a Pochi payment automatically. Confirm the exact Daraja product access and Safaricom approval before implementing live collection.

## Bootstrap the first administrator

1. Create and verify the account that will be the administrator using the normal app sign-up flow.
2. In Supabase SQL Editor, run the statement below, replacing the email with the exact verified administrator email:

```sql
update public.profiles p
set role = 'admin', updated_at = now()
from auth.users u
where p.id = u.id
  and lower(u.email) = lower('YOUR-VERIFIED-ADMIN-EMAIL');
```

3. Confirm exactly one row was updated. Do not expose a public admin-registration route or allow a mobile client to change its own role.
4. Sign out and sign back in so the app obtains a fresh authenticated session.

## Admin API

All admin routes require a valid Supabase bearer token and a matching `profiles.role = 'admin'` record:

- `GET /api/admin/overview`
- `GET /api/admin/merchants`
- `PATCH /api/admin/merchants/:id/review` with `status` set to `needs_information`, `approved`, `rejected`, or `suspended`; optional `notes`.
- `GET /api/admin/payment-requests`

Review actions are written to `admin_audit_logs`. Admin access is enforced on the backend, not by hiding controls in the app.

## Merchant API

- `POST /api/merchants` creates a draft application. Required JSON fields: `businessName`, `contactName`, `contactPhone`, `collectionType` (`pochi`, `till`, or `paybill`), and `destination`. Optional: `contactEmail`.
- `GET /api/merchants/mine` lists the signed-in user's applications.

## Payment safety

STK Push and callback routes deliberately return disabled responses. Do not enable payment collection until merchant ownership is verified, Safaricom/Daraja product eligibility is confirmed, credentials are stored only as server secrets, callbacks are authenticated and idempotent, and end-to-end sandbox tests pass.
