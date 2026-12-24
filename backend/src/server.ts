import "dotenv/config";
import { randomUUID, timingSafeEqual } from "node:crypto";
import express, { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import { createClient, SupabaseClient } from "@supabase/supabase-js";

const app = express();
const port = Number(process.env.PORT ?? 3000);
const supabaseUrl = process.env.SUPABASE_URL;
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
// User JWT verification uses the same project publishable key as the Android
// client. Privileged database operations use the server-only secret key below.
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Surface the underlying Node network error without ever logging credentials or tokens.
const supabaseFetch: typeof fetch = async (input, init) => {
  try {
    return await fetch(input, init);
  } catch (caught) {
    const error = caught as any;
    const cause = error?.cause as any;
    let endpoint = "unknown";
    try {
      const parsed = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      endpoint = `${parsed.hostname}${parsed.pathname}`;
    } catch { /* Keep the endpoint redacted if it cannot be parsed. */ }
    console.error("Supabase outbound network request failed", {
      endpoint,
      name: error?.name ?? null,
      message: error?.message ?? null,
      causeName: cause?.name ?? null,
      causeCode: cause?.code ?? null,
      causeMessage: cause?.message ?? null
    });
    throw caught;
  }
};

// Validate user JWTs with the project's publishable key. The user's access
// token is still passed separately to auth.getUser(); the publishable key
// identifies this app, while the JWT identifies the signed-in user.
const supabase = supabaseUrl && supabasePublishableKey
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: supabaseFetch }
    })
  : null;
const adminKey = supabaseServiceRoleKey ?? process.env.SUPABASE_SECRET_KEY;

// Keep supabase-js's default Authorization: Bearer <key> header. Supabase
// uses this header to establish the service_role database role for legacy
// service_role JWT keys; stripping it can downgrade requests to anon.
const adminDb: SupabaseClient | null = supabaseUrl && adminKey
  ? createClient(supabaseUrl, adminKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: supabaseFetch }
    })
  : null;

app.disable("x-powered-by");

// Allow the separately hosted administrator portal to call this API.
// Keep the allowlist explicit; do not use a wildcard for authenticated requests.
const allowedOrigins = new Set(["https://topher-pay-admin.onrender.com"]);
app.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.header("origin");
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, PATCH, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(helmet());
app.use(express.json({ limit: "32kb" }));

type AuthenticatedRequest = Request & {
  userId?: string;
  accessToken?: string;
};

const collectionTypes = ["pochi", "till", "paybill"] as const;
const reviewStatuses = ["needs_information", "approved", "rejected", "suspended"] as const;

function userClient(req: AuthenticatedRequest): SupabaseClient {
  return createClient(supabaseUrl!, supabasePublishableKey!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: supabaseFetch, headers: { Authorization: `Bearer ${req.accessToken}` } }
  });
}

async function requireUser(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!supabase) {
    return res.status(503).json({ error: "SUPABASE_NOT_CONFIGURED" });
  }
  const match = (req.header("authorization") ?? "").match(/^Bearer\s+(.+)$/i);
  if (!match) return res.status(401).json({ error: "UNAUTHORIZED", message: "A valid Supabase access token is required." });
  try {
    const { data, error } = await supabase.auth.getUser(match[1]);
    if (error || !data.user) {
      const diagnostic = error as any;
      // Log only diagnostic metadata; never log the bearer token.
      console.error("Supabase access-token verification failed", {
        status: diagnostic?.status ?? null,
        code: diagnostic?.code ?? null,
        message: diagnostic?.message ?? "No user returned",
        causeCode: diagnostic?.cause?.code ?? null,
        causeMessage: diagnostic?.cause?.message ?? null
      });
      if (!diagnostic?.status || diagnostic.status === 0 || diagnostic.status >= 500) {
        return res.status(503).json({ error: "SUPABASE_UNAVAILABLE", message: "The authentication service could not be reached. Please retry shortly." });
      }
      return res.status(401).json({ error: "INVALID_TOKEN" });
    }
    req.userId = data.user.id;
    req.accessToken = match[1];
    next();
  } catch (caught) {
    const diagnostic = caught as any;
    // Never log the bearer token or request headers.
    console.error("Supabase access-token verification request failed", {
      name: diagnostic?.name ?? null,
      message: diagnostic?.message ?? "Unknown request failure",
      causeCode: diagnostic?.cause?.code ?? null,
      causeMessage: diagnostic?.cause?.message ?? null
    });
    return res.status(503).json({ error: "SUPABASE_UNAVAILABLE", message: "The authentication service could not be reached. Please retry shortly." });
  }
}

async function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!adminDb) {
    return res.status(503).json({
      error: "ADMIN_NOT_CONFIGURED",
      message: "The secure admin service is not configured. Set SUPABASE_SERVICE_ROLE_KEY on the backend host."
    });
  }
  const { data: profile, error } = await adminDb
    .from("profiles").select("role").eq("id", req.userId).maybeSingle();
  if (error) {
    // Log database error metadata only; never expose user IDs or credentials.
    console.error("Administrator profile lookup failed", {
      code: (error as any).code ?? null,
      message: error.message,
      details: error.details ?? null,
      hint: error.hint ?? null
    });
    return res.status(500).json({ error: "ADMIN_CHECK_FAILED" });
  }
  if (profile?.role !== "admin") return res.status(403).json({ error: "ADMIN_ONLY" });
  next();
}

app.get("/health", (_req: Request, res: Response) => {
  res.status(200).json({
    service: "topher-pay-api",
    status: "ok",
    supabaseConfigured: Boolean(supabase),
    adminConfigured: Boolean(adminDb),
    stkPushConfigured: isStkPushConfigured(),
    paymentsEnabled: isStkPushConfigured()
  });
});

app.get("/api/me", requireUser, async (req: AuthenticatedRequest, res: Response) => {
  const { data, error } = await userClient(req).from("profiles")
    .select("id,full_name,email,phone_e164,role,created_at")
    .eq("id", req.userId).maybeSingle();
  if (error) return res.status(500).json({ error: "PROFILE_LOOKUP_FAILED" });
  return res.json({ userId: req.userId, profile: data });
});

// Merchant applications support Pochi, Till and Paybill. Applications start as drafts;
// approval is performed only by the protected admin API.
app.post("/api/merchants", requireUser, async (req: AuthenticatedRequest, res: Response) => {
  const body = req.body ?? {};
  const type = String(body.collectionType ?? "");
  const businessName = String(body.businessName ?? "").trim();
  const contactName = String(body.contactName ?? "").trim();
  const contactPhone = String(body.contactPhone ?? "").trim();
  const contactEmail = String(body.contactEmail ?? "").trim() || null;
  const destination = String(body.destination ?? "").trim();
  if (!businessName || !contactName || !/^\+?[0-9]{9,15}$/.test(contactPhone) ||
      !collectionTypes.includes(type as typeof collectionTypes[number]) || !destination) {
    return res.status(400).json({ error: "INVALID_APPLICATION", message: "Provide business/contact details, a valid phone number, collection type and destination." });
  }
  const row: Record<string, unknown> = {
    owner_user_id: req.userId, business_name: businessName, contact_name: contactName,
    contact_phone: contactPhone, contact_email: contactEmail,
    collection_type: type, status: "draft",
    till_number: type === "till" ? destination : null,
    paybill_number: type === "paybill" ? destination : null,
    pochi_phone: type === "pochi" ? destination : null
  };
  const { data, error } = await userClient(req).from("merchants")
    .insert(row).select("id,business_name,collection_type,status,created_at").single();
  if (error) return res.status(400).json({ error: "APPLICATION_NOT_SAVED", message: error.message });
  return res.status(201).json({ merchant: data });
});

app.get("/api/merchants/mine", requireUser, async (req: AuthenticatedRequest, res: Response) => {
  const { data, error } = await userClient(req).from("merchants")
    .select("id,business_name,collection_type,status,created_at,updated_at")
    .eq("owner_user_id", req.userId).order("created_at", { ascending: false });
  if (error) return res.status(500).json({ error: "MERCHANT_LOOKUP_FAILED" });
  return res.json({ merchants: data });
});

// Merchant dashboard: return payment activity only for businesses owned by the signed-in user.
app.get("/api/merchant/payments", requireUser, async (req: AuthenticatedRequest, res: Response) => {
  if (!adminDb) return res.status(503).json({ error: "PAYMENTS_NOT_CONFIGURED" });
  const { data: ownedMerchants, error: merchantError } = await adminDb.from("merchants")
    .select("id").eq("owner_user_id", req.userId);
  if (merchantError) return res.status(500).json({ error: "MERCHANT_ACCESS_LOOKUP_FAILED" });
  const merchantIds = (ownedMerchants ?? []).map((merchant: { id: string }) => merchant.id);
  if (merchantIds.length === 0) return res.json({ payments: [] });
  const { data, error } = await adminDb.from("payment_requests")
    .select("id,merchant_id,customer_phone,amount_kes,description,status,customer_submitted_receipt,mpesa_receipt_number,requested_at,completed_at")
    .in("merchant_id", merchantIds).order("requested_at", { ascending: false }).limit(100);
  if (error) return res.status(500).json({ error: "MERCHANT_PAYMENTS_LOOKUP_FAILED" });
  return res.json({ payments: data ?? [] });
});

// Merchant-initiated M-Pesa Express (STK Push). Funds are collected by Topher's
// central shortcode; merchant ownership is retained on each payment request.
const stkEnabled = process.env.ENABLE_STK_PUSH === "true";
const darajaEnvironment = process.env.DARAJA_ENVIRONMENT === "production" ? "production" : "sandbox";
const darajaBaseUrl = darajaEnvironment === "production"
  ? "https://api.safaricom.co.ke"
  : "https://sandbox.safaricom.co.ke";
const darajaCallbackToken = process.env.DARAJA_CALLBACK_TOKEN ?? "";

function isStkPushConfigured(): boolean {
  return stkEnabled && Boolean(
    adminDb &&
    process.env.DARAJA_CONSUMER_KEY &&
    process.env.DARAJA_CONSUMER_SECRET &&
    process.env.DARAJA_SHORTCODE &&
    process.env.DARAJA_PASSKEY &&
    darajaCallbackToken.length >= 32
  );
}

function darajaTimestamp(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return values.year + values.month + values.day + values.hour + values.minute + values.second;
}

async function darajaAccessToken(): Promise<string> {
  const key = process.env.DARAJA_CONSUMER_KEY ?? "";
  const secret = process.env.DARAJA_CONSUMER_SECRET ?? "";
  if (!key || !secret) throw new Error("DARAJA_CREDENTIALS_MISSING");
  const authorization = Buffer.from(key + ":" + secret).toString("base64");
  const response = await fetch(darajaBaseUrl + "/oauth/v1/generate?grant_type=client_credentials", {
    headers: { Authorization: "Basic " + authorization }
  });
  const payload = await response.json() as { access_token?: string };
  if (!response.ok || !payload.access_token) throw new Error("DARAJA_AUTH_FAILED");
  return payload.access_token;
}

app.post("/api/merchant/payments/stk-push", requireUser, async (req: AuthenticatedRequest, res: Response) => {
  if (!adminDb) return res.status(503).json({ error: "PAYMENTS_NOT_CONFIGURED" });
  if (!stkEnabled) return res.status(503).json({ error: "STK_PUSH_DISABLED", message: "STK Push is not enabled on this server." });
  const shortcode = (process.env.DARAJA_SHORTCODE ?? "").trim();
  const passkey = process.env.DARAJA_PASSKEY ?? "";
  if (!shortcode || !passkey || !/^[0-9]{5,7}$/.test(shortcode) || darajaCallbackToken.length < 32) {
    return res.status(503).json({ error: "DARAJA_CONFIGURATION_INCOMPLETE", message: "Daraja shortcode, passkey and callback token must be configured." });
  }
  const merchantId = String(req.body?.merchantId ?? "");
  const amount = Number(req.body?.amountKes);
  const customerPhone = String(req.body?.customerPhone ?? "").replace(/^\+/, "").trim();
  const description = String(req.body?.description ?? "Topher Pay").trim().slice(0, 120) || "Topher Pay";
  if (!merchantId || !Number.isSafeInteger(amount) || amount < 1 || amount > 250000 ||
      !/^254(?:7|1)[0-9]{8}$/.test(customerPhone)) {
    return res.status(400).json({ error: "INVALID_STK_REQUEST", message: "Enter a valid approved business, whole KES amount and Kenyan M-Pesa number in 2547XXXXXXXX format." });
  }
  const { data: merchant, error: merchantError } = await adminDb.from("merchants")
    .select("id,business_name,owner_user_id,status")
    .eq("id", merchantId).eq("owner_user_id", req.userId).eq("status", "approved").maybeSingle();
  if (merchantError || !merchant) return res.status(404).json({ error: "APPROVED_MERCHANT_NOT_FOUND" });

  const transactionType = process.env.DARAJA_TRANSACTION_TYPE === "CustomerBuyGoodsOnline"
    ? "CustomerBuyGoodsOnline" : "CustomerPayBillOnline";
  const partyB = (process.env.DARAJA_PARTY_B ?? shortcode).trim();
  if (!/^[0-9]{5,7}$/.test(partyB)) return res.status(503).json({ error: "DARAJA_PARTY_B_INVALID" });

  const reference = ("TP" + randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()).slice(0, 12);
  const { data: payment, error: insertError } = await adminDb.from("payment_requests").insert({
    merchant_id: merchant.id,
    payment_account_id: null,
    customer_user_id: null,
    initiated_by_user_id: req.userId,
    customer_phone: customerPhone,
    amount_kes: amount,
    description,
    status: "pending",
    idempotency_key: randomUUID(),
    merchant_shortcode: shortcode,
    payment_instructions: "STK Push requested from Topher's central M-Pesa account."
  }).select("id,merchant_id,amount_kes,status,customer_phone,description,requested_at").single();
  if (insertError || !payment) return res.status(500).json({ error: "PAYMENT_REQUEST_FAILED", message: "Could not create the payment record." });

  try {
    const timestamp = darajaTimestamp();
    const password = Buffer.from(shortcode + passkey + timestamp).toString("base64");
    const accessToken = await darajaAccessToken();
    const callbackUrl = "https://topher-pay-api.onrender.com/api/payments/stk/callback/" + darajaCallbackToken;
    const stkResponse = await fetch(darajaBaseUrl + "/mpesa/stkpush/v1/processrequest", {
      method: "POST",
      headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
      body: JSON.stringify({
        BusinessShortCode: shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: transactionType,
        Amount: amount,
        PartyA: customerPhone,
        PartyB: partyB,
        PhoneNumber: customerPhone,
        CallBackURL: callbackUrl,
        AccountReference: reference,
        TransactionDesc: description.replace(/[^A-Za-z0-9 ]/g, "").slice(0, 13) || "Topher Pay"
      })
    });
    const provider = await stkResponse.json() as {
      ResponseCode?: string; ResponseDescription?: string; CustomerMessage?: string;
      CheckoutRequestID?: string; MerchantRequestID?: string; errorMessage?: string;
    };
    if (!stkResponse.ok || provider.ResponseCode !== "0" || !provider.CheckoutRequestID) {
      await adminDb!.from("payment_requests").update({
        status: "failed",
        result_code: provider.ResponseCode ?? "DARAJA_REQUEST_FAILED",
        result_description: String(provider.errorMessage ?? provider.ResponseDescription ?? "Safaricom did not accept the STK request.").slice(0, 500),
        completed_at: new Date().toISOString()
      }).eq("id", payment.id).eq("status", "pending");
      return res.status(502).json({ error: "STK_PUSH_REQUEST_FAILED", message: provider.errorMessage ?? provider.ResponseDescription ?? "Safaricom did not accept the STK request." });
    }
    const { error: updateError } = await adminDb!.from("payment_requests").update({
      daraja_checkout_request_id: provider.CheckoutRequestID,
      daraja_merchant_request_id: provider.MerchantRequestID ?? null,
      result_description: provider.ResponseDescription ?? "STK Push accepted by Safaricom."
    }).eq("id", payment.id);
    if (updateError) return res.status(500).json({ error: "STK_REQUEST_TRACKING_FAILED", message: "Safaricom accepted the request but tracking could not be saved. Contact support before retrying." });
    return res.status(201).json({
      payment: { ...payment, status: "pending" },
      checkoutRequestId: provider.CheckoutRequestID,
      message: provider.CustomerMessage ?? "STK Push sent. Ask the customer to enter their M-Pesa PIN."
    });
  } catch (caught) {
    console.error("Daraja STK Push request failed", { message: (caught as Error)?.message ?? "unknown" });
    await adminDb.from("payment_requests").update({
      status: "failed", result_code: "STK_REQUEST_ERROR",
      result_description: "The STK request could not be completed.",
      completed_at: new Date().toISOString()
    }).eq("id", payment.id).eq("status", "pending");
    return res.status(502).json({ error: "STK_PUSH_UNAVAILABLE", message: "Could not contact Safaricom. Please retry after checking payment activity." });
  }
});

app.get("/api/merchant/payments/:id", requireUser, async (req: AuthenticatedRequest, res: Response) => {
  if (!adminDb) return res.status(503).json({ error: "PAYMENTS_NOT_CONFIGURED" });
  const { data, error } = await adminDb.from("payment_requests")
    .select("id,merchant_id,amount_kes,customer_phone,description,status,mpesa_receipt_number,result_description,requested_at,completed_at")
    .eq("id", req.params.id).eq("initiated_by_user_id", req.userId).maybeSingle();
  if (error) return res.status(500).json({ error: "PAYMENT_STATUS_LOOKUP_FAILED" });
  if (!data) return res.status(404).json({ error: "PAYMENT_NOT_FOUND" });
  return res.json({ payment: data, verified: data.status === "succeeded" });
});

app.post("/api/payments/stk/callback/:token", async (req: Request, res: Response) => {
  if (!adminDb || darajaCallbackToken.length < 32) {
    return res.status(503).json({ ResultCode: 1, ResultDesc: "Callback not configured." });
  }
  const supplied = Buffer.from(String(req.params.token ?? ""));
  const expected = Buffer.from(darajaCallbackToken);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return res.status(403).json({ ResultCode: 1, ResultDesc: "Unauthorized callback." });
  }
  const callback = req.body?.Body?.stkCallback;
  const checkoutId = String(callback?.CheckoutRequestID ?? "");
  const resultCode = Number(callback?.ResultCode);
  if (!checkoutId || !Number.isInteger(resultCode)) {
    return res.status(400).json({ ResultCode: 1, ResultDesc: "Invalid callback payload." });
  }
  const { data: payment, error } = await adminDb.from("payment_requests")
    .select("id,amount_kes,customer_phone,status")
    .eq("daraja_checkout_request_id", checkoutId).maybeSingle();
  if (error) return res.status(500).json({ ResultCode: 1, ResultDesc: "Payment lookup failed." });
  if (!payment || payment.status !== "pending") return res.json({ ResultCode: 0, ResultDesc: "Accepted" });

  const items = callback?.CallbackMetadata?.Item ?? [];
  const metadata = Object.fromEntries(items.map((item: any) => [String(item.Name), item.Value]));
  const amount = Number(metadata.Amount);
  const phone = String(metadata.PhoneNumber ?? "");
  const receipt = String(metadata.MpesaReceiptNumber ?? "").toUpperCase();
  if (resultCode === 0) {
    if (!Number.isFinite(amount) || amount !== Number(payment.amount_kes) ||
        phone !== String(payment.customer_phone) || !/^[A-Z0-9]{8,16}$/.test(receipt)) {
      console.error("STK callback did not match expected payment details", { checkoutId });
      return res.status(409).json({ ResultCode: 1, ResultDesc: "Payment details did not match." });
    }
    const { error: updateError } = await adminDb.from("payment_requests").update({
      status: "succeeded", mpesa_receipt_number: receipt, result_code: "0",
      result_description: String(callback.ResultDesc ?? "Confirmed by Safaricom STK callback").slice(0, 500),
      completed_at: new Date().toISOString()
    }).eq("id", payment.id).eq("status", "pending");
    if (updateError) return res.status(500).json({ ResultCode: 1, ResultDesc: "Could not update payment." });
  } else {
    const { error: updateError } = await adminDb.from("payment_requests").update({
      status: "failed", result_code: String(resultCode),
      result_description: String(callback.ResultDesc ?? "Customer did not complete the M-Pesa prompt.").slice(0, 500),
      completed_at: new Date().toISOString()
    }).eq("id", payment.id).eq("status", "pending");
    if (updateError) return res.status(500).json({ ResultCode: 1, ResultDesc: "Could not update payment." });
  }
  return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
});

// Admin dashboard data: all admin access is checked against profiles.role on the server.
app.get("/api/admin/overview", requireUser, requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
  const [users, merchants, requests] = await Promise.all([
    adminDb!.from("profiles").select("id", { count: "exact", head: true }),
    adminDb!.from("merchants").select("id", { count: "exact", head: true }),
    adminDb!.from("payment_requests").select("id", { count: "exact", head: true })
  ]);
  if (users.error || merchants.error || requests.error) return res.status(500).json({ error: "DASHBOARD_LOAD_FAILED" });
  return res.json({ users: users.count ?? 0, merchants: merchants.count ?? 0, paymentRequests: requests.count ?? 0, paymentsEnabled: isStkPushConfigured() });
});

app.get("/api/admin/merchants", requireUser, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  let query = adminDb!.from("merchants")
    .select("id,owner_user_id,business_name,contact_name,contact_phone,contact_email,collection_type,till_number,paybill_number,pochi_phone,status,review_notes,created_at")
    .order("created_at", { ascending: false }).limit(200);
  if (status) query = query.eq("status", status);
  const { data, error } = await query;
  if (error) return res.status(500).json({ error: "MERCHANT_QUEUE_FAILED" });
  return res.json({ merchants: data });
});

app.patch("/api/admin/merchants/:id/review", requireUser, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  const { status, notes } = req.body ?? {};
  if (!reviewStatuses.includes(status)) return res.status(400).json({ error: "INVALID_REVIEW_STATUS" });
  const merchantId = req.params.id;
  const reviewNotes = typeof notes === "string" ? notes.trim().slice(0, 2000) : null;
  const { data, error } = await adminDb!.from("merchants").update({
    status, review_notes: reviewNotes, reviewed_by: req.userId, reviewed_at: new Date().toISOString()
  }).eq("id", merchantId).select("id,business_name,status,review_notes,reviewed_at").single();
  if (error) return res.status(400).json({ error: "MERCHANT_REVIEW_FAILED", message: error.message });
  const { error: auditError } = await adminDb!.from("admin_audit_logs").insert({
    actor_user_id: req.userId, action: `merchant_${status}`, entity_type: "merchant",
    entity_id: merchantId, reason: reviewNotes
  });
  if (auditError) return res.status(500).json({ error: "AUDIT_LOG_FAILED", message: "Review changed but audit logging failed. Contact support." });
  return res.json({ merchant: data });
});

app.get("/api/admin/payment-requests", requireUser, requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
  const { data, error } = await adminDb!.from("payment_requests")
    .select("id,merchant_id,customer_phone,amount_kes,description,status,requested_at,completed_at")
    .order("created_at", { ascending: false }).limit(200);
  if (error) return res.status(500).json({ error: "PAYMENT_REQUESTS_LOOKUP_FAILED" });
  return res.json({ paymentRequests: data, paymentsEnabled: isStkPushConfigured() });
});

// Manual payment requests: customers pay the merchant directly using the
// merchant's own Till or Paybill, then submit the M-Pesa receipt code.
// A payment is marked succeeded only after a matching Safaricom C2B callback.
const c2bCallbackToken = process.env.DARAJA_C2B_CALLBACK_TOKEN ?? "";
const c2bEnabled = process.env.ENABLE_C2B_CONFIRMATIONS === "true" && c2bCallbackToken.length >= 32;

app.get("/api/merchants/available", requireUser, async (_req: AuthenticatedRequest, res: Response) => {
  if (!adminDb) return res.status(503).json({ error: "ADMIN_NOT_CONFIGURED" });
  const { data, error } = await adminDb.from("merchants")
    .select("id,business_name,collection_type,till_number,paybill_number,pochi_phone")
    .eq("status", "approved").order("business_name", { ascending: true }).limit(500);
  if (error) return res.status(500).json({ error: "MERCHANT_LOOKUP_FAILED" });
  return res.json({ merchants: data ?? [] });
});

app.post("/api/payments/requests", requireUser, async (req: AuthenticatedRequest, res: Response) => {
  if (!adminDb) return res.status(503).json({ error: "PAYMENTS_NOT_CONFIGURED" });
  const merchantId = String(req.body?.merchantId ?? "");
  const amount = Number(req.body?.amountKes);
  const customerPhone = String(req.body?.customerPhone ?? "").trim();
  const description = String(req.body?.description ?? "Topher Pay purchase").trim().slice(0, 120);
  if (!merchantId || !Number.isSafeInteger(amount) || amount < 1 || amount > 250000 ||
      !/^254[0-9]{9}$/.test(customerPhone)) {
    return res.status(400).json({ error: "INVALID_PAYMENT_REQUEST", message: "Enter a valid merchant, whole KES amount and phone number in 2547XXXXXXXX format." });
  }
  const { data: merchant, error: merchantError } = await adminDb.from("merchants")
    .select("id,business_name,collection_type,till_number,paybill_number,pochi_phone,status")
    .eq("id", merchantId).eq("status", "approved").maybeSingle();
  if (merchantError || !merchant) return res.status(404).json({ error: "MERCHANT_NOT_AVAILABLE" });

  const type = String(merchant.collection_type);
  const shortcode = type === "till" ? merchant.till_number : type === "paybill" ? merchant.paybill_number : null;
  const destination = type === "till" ? String(merchant.till_number ?? "") :
    type === "paybill" ? String(merchant.paybill_number ?? "") : String(merchant.pochi_phone ?? "");
  if (!destination) return res.status(409).json({ error: "MERCHANT_DESTINATION_MISSING" });
  if (type !== "pochi" && !c2bEnabled) {
    return res.status(503).json({ error: "C2B_CONFIRMATIONS_NOT_ENABLED", message: "Automatic payment verification is not yet configured." });
  }

  const reference = `TP-${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
  const { data: payment, error } = await adminDb.from("payment_requests").insert({
    merchant_id: merchant.id,
    payment_account_id: null,
    customer_user_id: req.userId,
    customer_phone: customerPhone,
    amount_kes: amount,
    description: description || "Topher Pay purchase",
    status: "pending",
    idempotency_key: randomUUID(),
    merchant_shortcode: shortcode,
    payment_instructions: type === "paybill"
      ? `Paybill: ${destination}. Account number/reference: ${reference}`
      : type === "till"
        ? `Buy Goods Till: ${destination}. Pay exactly KES ${amount}.`
        : `Pochi la Biashara: ${destination}. Pay exactly KES ${amount}; verification is manual.`
  }).select("id,merchant_id,amount_kes,status,payment_instructions,created_at").single();
  if (error) return res.status(500).json({ error: "PAYMENT_REQUEST_FAILED", message: "Could not create the payment request." });
  return res.status(201).json({
    payment,
    merchant: { id: merchant.id, businessName: merchant.business_name, collectionType: type, destination },
    reference,
    verification: type === "pochi" ? "manual" : "safaricom_c2b"
  });
});

app.post("/api/payments/requests/:id/receipt", requireUser, async (req: AuthenticatedRequest, res: Response) => {
  if (!adminDb) return res.status(503).json({ error: "PAYMENTS_NOT_CONFIGURED" });
  const receipt = String(req.body?.receiptCode ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{8,16}$/.test(receipt)) {
    return res.status(400).json({ error: "INVALID_RECEIPT_CODE", message: "Enter the M-Pesa receipt code exactly as shown in your confirmation message." });
  }
  const { data: payment, error: lookupError } = await adminDb.from("payment_requests")
    .select("id,merchant_id,customer_user_id,amount_kes,status,merchant_shortcode")
    .eq("id", req.params.id).eq("customer_user_id", req.userId).maybeSingle();
  if (lookupError || !payment) return res.status(404).json({ error: "PAYMENT_NOT_FOUND" });
  if (payment.status === "succeeded") return res.json({ status: "succeeded", verified: true });
  if (!payment.merchant_shortcode) {
    const { error } = await adminDb.from("payment_requests").update({ customer_submitted_receipt: receipt })
      .eq("id", payment.id).eq("status", "pending");
    if (error) return res.status(409).json({ error: "RECEIPT_ALREADY_USED_OR_NOT_SAVED" });
    return res.json({ status: "pending", verified: false, message: "Pochi receipt submitted. This payment requires merchant verification." });
  }

  const { data: callback, error: callbackError } = await adminDb.from("mpesa_c2b_transactions")
    .select("id,amount_kes,merchant_id,transaction_id")
    .eq("transaction_id", receipt).eq("merchant_id", payment.merchant_id).maybeSingle();
  if (callbackError) return res.status(500).json({ error: "PAYMENT_VERIFICATION_LOOKUP_FAILED" });
  if (!callback) {
    const { error } = await adminDb.from("payment_requests").update({ customer_submitted_receipt: receipt })
      .eq("id", payment.id).eq("status", "pending");
    if (error) return res.status(500).json({ error: "RECEIPT_SUBMISSION_FAILED" });
    return res.json({ status: "pending", verified: false, message: "Receipt submitted. Waiting for Safaricom confirmation." });
  }
  if (Number(callback.amount_kes) !== Number(payment.amount_kes)) {
    return res.status(409).json({ error: "PAYMENT_AMOUNT_MISMATCH", message: "The confirmed M-Pesa amount does not match this payment request." });
  }
  const { error: updateError } = await adminDb.from("payment_requests").update({
    customer_submitted_receipt: receipt, mpesa_receipt_number: receipt,
    status: "succeeded", result_code: "0", result_description: "Confirmed by Safaricom C2B callback",
    completed_at: new Date().toISOString()
  }).eq("id", payment.id).eq("status", "pending");
  if (updateError) return res.status(500).json({ error: "PAYMENT_UPDATE_FAILED" });
  await adminDb.from("mpesa_c2b_transactions").update({ matched_payment_request_id: payment.id }).eq("id", callback.id);
  return res.json({ status: "succeeded", verified: true });
});

app.get("/api/payments/requests/:id", requireUser, async (req: AuthenticatedRequest, res: Response) => {
  if (!adminDb) return res.status(503).json({ error: "PAYMENTS_NOT_CONFIGURED" });
  const { data, error } = await adminDb.from("payment_requests")
    .select("id,merchant_id,amount_kes,description,status,customer_submitted_receipt,mpesa_receipt_number,created_at,completed_at")
    .eq("id", req.params.id).eq("customer_user_id", req.userId).maybeSingle();
  if (error) return res.status(500).json({ error: "PAYMENT_STATUS_LOOKUP_FAILED" });
  if (!data) return res.status(404).json({ error: "PAYMENT_NOT_FOUND" });
  return res.json({ payment: data, verified: data.status === "succeeded" });
});

app.post("/api/merchant/payments/:id/verify-pochi", requireUser, async (req: AuthenticatedRequest, res: Response) => {
  if (!adminDb) return res.status(503).json({ error: "PAYMENTS_NOT_CONFIGURED" });
  const { data: payment, error } = await adminDb.from("payment_requests")
    .select("id,merchant_id,status,customer_submitted_receipt")
    .eq("id", req.params.id).maybeSingle();
  if (error || !payment) return res.status(404).json({ error: "PAYMENT_NOT_FOUND" });
  if (payment.status !== "pending" || !payment.customer_submitted_receipt) {
    return res.status(409).json({ error: "PAYMENT_NOT_READY_FOR_REVIEW" });
  }
  const { data: merchant } = await adminDb.from("merchants")
    .select("id,owner_user_id,collection_type")
    .eq("id", payment.merchant_id).maybeSingle();
  if (!merchant || merchant.owner_user_id !== req.userId || merchant.collection_type !== "pochi") {
    return res.status(403).json({ error: "MERCHANT_ACCESS_DENIED" });
  }
  const { error: updateError } = await adminDb.from("payment_requests").update({
    status: "succeeded",
    mpesa_receipt_number: payment.customer_submitted_receipt,
    result_code: "MANUAL_MERCHANT_VERIFICATION",
    result_description: "Pochi payment manually verified by merchant",
    completed_at: new Date().toISOString()
  }).eq("id", payment.id).eq("status", "pending");
  if (updateError) return res.status(500).json({ error: "PAYMENT_VERIFICATION_FAILED" });
  return res.json({ status: "succeeded", verified: true, verificationMethod: "merchant_manual" });
});

// Safaricom C2B v2 confirmation callback. This endpoint accepts only callbacks
// for a known approved merchant shortcode and stores each transaction once.
app.post("/api/payments/c2b/confirmation/:token", async (req: Request, res: Response) => {
  if (!adminDb || !c2bEnabled) return res.status(503).json({ ResultCode: 1, ResultDesc: "C2B confirmation is not configured." });
  const suppliedToken = Buffer.from(String(req.params.token ?? ""));
  const expectedToken = Buffer.from(c2bCallbackToken);
  if (suppliedToken.length !== expectedToken.length || !timingSafeEqual(suppliedToken, expectedToken)) {
    return res.status(403).json({ ResultCode: 1, ResultDesc: "Unauthorized callback." });
  }
  const body = req.body ?? {};
  const transactionId = String(body.TransID ?? "").trim().toUpperCase();
  const shortcode = String(body.BusinessShortCode ?? "").trim();
  const amount = Number(body.TransAmount);
  if (!/^[A-Z0-9]{8,16}$/.test(transactionId) || !/^[0-9]{5,7}$/.test(shortcode) ||
      !Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ ResultCode: 1, ResultDesc: "Invalid confirmation payload." });
  }
  const { data: merchant, error: merchantError } = await adminDb.from("merchants")
    .select("id,collection_type,till_number,paybill_number")
    .eq("status", "approved")
    .or(`till_number.eq.${shortcode},paybill_number.eq.${shortcode}`)
    .maybeSingle();
  if (merchantError || !merchant) {
    console.warn("C2B callback received for an unregistered shortcode.");
    return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
  }
  const { error: insertError } = await adminDb.from("mpesa_c2b_transactions").upsert({
    merchant_id: merchant.id,
    shortcode,
    transaction_id: transactionId,
    amount_kes: amount,
    bill_reference: body.BillRefNumber ? String(body.BillRefNumber).trim() : null,
    phone_masked: body.MSISDN ? String(body.MSISDN) : null,
    transaction_time: body.TransTime ? String(body.TransTime) : null,
    raw_payload: body
  }, { onConflict: "transaction_id", ignoreDuplicates: true });
  if (insertError) {
    console.error("Could not store C2B callback", { code: insertError.code, message: insertError.message });
    return res.status(500).json({ ResultCode: 1, ResultDesc: "Could not record confirmation." });
  }

  // A Till callback often has no bill reference, so the customer supplies the
  // receipt code in-app. Match by receipt + merchant + exact amount.
  const { data: payment } = await adminDb.from("payment_requests")
    .select("id,amount_kes")
    .eq("merchant_id", merchant.id)
    .eq("customer_submitted_receipt", transactionId)
    .eq("status", "pending")
    .maybeSingle();
  if (payment && Number(payment.amount_kes) === amount) {
    const { error: updateError } = await adminDb.from("payment_requests").update({
      mpesa_receipt_number: transactionId,
      status: "succeeded",
      result_code: "0",
      result_description: "Confirmed by Safaricom C2B callback",
      completed_at: new Date().toISOString()
    }).eq("id", payment.id).eq("status", "pending");
    if (!updateError) {
      await adminDb.from("mpesa_c2b_transactions").update({ matched_payment_request_id: payment.id }).eq("transaction_id", transactionId);
    }
  }
  return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
});

app.listen(port, () => console.log(`Topher Pay API listening on port ${port}`));
