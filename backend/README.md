# Topher Pay API (development foundation)

This is the first backend scaffold for Topher Pay. It is **not a live payment
service** and must not be used to collect real payments.

## Requirements
- Node.js 20 or newer
- npm

## Run locally
1. Copy `.env.example` to `.env`.
2. Leave `ENABLE_STK_PUSH=false`.
3. Install dependencies: `npm install`
4. Start development server: `npm run dev`
5. Check: `http://localhost:3000/health`

## Current endpoints
- `GET /health`: API health and payment-enabled flag.
- `POST /api/payments/stk-push`: deliberately returns 503 while payments are disabled; even when toggled, processing currently fails closed with 501.
- `POST /api/payments/mpesa/callback`: deliberately does not accept or confirm payment callbacks yet.

## Before implementing live M-Pesa
The next work must add:
1. Authentication and authorization for customers and merchants.
2. Merchant approval checks on the server, not in the mobile app.
3. A database table for payment requests and transaction records.
4. Daraja OAuth and STK Push using credentials stored only in server environment secrets.
5. A callback URL on HTTPS, strict callback validation, transaction matching and idempotent updates.
6. Reconciliation and audit logging.

Never mark a payment as paid based on a mobile response, screenshot, customer claim,
or an unverified callback. Only a validated server-side transaction result may update
payment status. Do not commit `.env` or paste Daraja secrets into chat or source files.
