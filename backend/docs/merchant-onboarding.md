# Topher Pay — Merchant onboarding and payment-account model

## Product decision

Merchants do not enter Daraja API secrets during registration. They submit their business and M-Pesa collection details. An administrator verifies the submission, approves the merchant, and configures the payment integration through a secure server-side process.

## Merchant registration

Collect only the information needed for review:
- Business or trading name
- Merchant contact name
- Contact phone and email
- Collection type: Till or Paybill
- Till number, or Paybill business number and any required account/reference format
- Business verification details required by the operator and applicable law

Do not collect a merchant's Daraja Consumer Secret or Lipa na M-Pesa passkey in the mobile app, browser, chat, or ordinary registration form.

## Approval lifecycle

Use explicit states:
- `draft`: registration not submitted
- `pending_review`: submitted and awaiting review
- `needs_information`: administrator requested clarification
- `approved`: business and payment details verified
- `rejected`: application declined
- `suspended`: previously approved merchant disabled

Only an approved, active merchant may create payment requests. Every state change must record the administrator, timestamp, and reason.

## Payment-account configuration

After approval, an authorized administrator configures the merchant's payment integration using a protected server-side workflow. Store credentials in a secrets manager or encrypted credential store with strict access controls and key rotation. Never return secrets from an API, log them, or commit them to Git.

A merchant's Till or Paybill details alone do not grant API access. The merchant must have the required Safaricom onboarding and authorization for the chosen collection method. Confirm the supported Daraja product and account arrangement with Safaricom before production use.

## Payment routing and records

Every payment request must be associated with:
- An authenticated merchant ID
- The merchant's approved payment-account configuration ID
- A unique internal transaction ID and idempotency key
- Amount, currency, customer phone, and purpose/reference
- Daraja checkout/request identifiers where applicable
- A status updated only after a verified callback or trusted reconciliation process

Never trust a client-supplied shortcode, merchant ID, callback result, or claim that a payment succeeded. Resolve the destination from the authenticated merchant's server-side approved configuration.

## Required safeguards before enabling STK Push

The current API intentionally keeps `ENABLE_STK_PUSH=false`. Do not enable it until all of the following exist and are tested:
1. Authentication and authorization for merchants and administrators.
2. Persistent database records and migrations.
3. Merchant review and approval enforcement on the server.
4. Secure per-merchant credential storage and access controls.
5. Server-side Daraja OAuth and STK Push request construction.
6. Callback authenticity/validation strategy, strict schema validation, and idempotent processing.
7. Transaction audit trail, rate limiting, input validation, monitoring, and reconciliation.
8. Safaricom approval and production credentials for the intended multi-merchant arrangement.

## Current implementation status

This document records the agreed product workflow. The existing Express API is still a scaffold: no database, authentication, merchant approval workflow, credential vault, Daraja OAuth, STK Push integration, or callback verification is implemented. Sandbox credentials must remain private and STK Push must remain disabled until the safeguards above are implemented.
