# Topher Pay

Topher Pay is a payment-request platform concept for merchants and customers in Kenya.

## Product decisions
- Platforms: Android and iOS
- Payment method: direct M-Pesa payments to each merchant
- Supported merchant destinations: Till, Paybill, and Pochi la Biashara
- Merchant onboarding: approval required
- Pricing: free

## Payment flow
- Customers select an approved merchant and create a payment request.
- Topher Pay displays the merchant's own payment destination and instructions.
- Customers pay through their normal M-Pesa menu or app.
- Customers submit the M-Pesa receipt code in Topher Pay.
- Till and Paybill requests are marked successful only after a matching Safaricom C2B confirmation is received.
- Pochi la Biashara remains pending for manual verification because this C2B callback flow does not verify Pochi payments.

## Safaricom setup
- Each Till or Paybill shortcode must have the Topher Pay C2B confirmation URL registered with Safaricom.
- Obtain the shortcode owner's authorization before registering a callback URL.
- Production callback URLs must use HTTPS.
- The callback endpoint uses a private random path token. Keep it in Render environment variables only.
- Do not enable `ENABLE_C2B_CONFIRMATIONS` until the callback endpoint is deployed and registered for the relevant merchant shortcodes.
- A Safaricom confirmation callback must match the merchant shortcode, receipt code, and exact amount before a request is marked successful.

## Development status
The backend manual-payment request and C2B callback foundation is in progress. The database migration must be applied and the Android customer payment screens must be completed before this workflow is ready for use. Live payments are not enabled by default.

## Security
Daraja credentials and callback secrets must remain on the backend. Never store them in GitHub source or the Android app. Clients cannot mark payments as successful.
