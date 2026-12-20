import "dotenv/config";
import express, { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import { createClient, SupabaseClient } from "@supabase/supabase-js";

const app = express();
const port = Number(process.env.PORT ?? 3000);
const supabaseUrl = process.env.SUPABASE_URL;
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
// Keep the server-only key on Render. Prefer the newer Supabase secret key;
// retain the legacy service-role and publishable-key fallbacks for compatibility.
const supabaseServerKey =
  process.env.SUPABASE_SECRET_KEY ??
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  supabasePublishableKey;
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

// Use a server-only key to validate incoming user JWTs. The user's JWT is
// still passed separately to auth.getUser(); the key only authenticates this API.
const supabase = supabaseUrl && supabaseServerKey
  ? createClient(supabaseUrl, supabaseServerKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: supabaseFetch }
    })
  : null;
const adminKey = supabaseServiceRoleKey ?? process.env.SUPABASE_SECRET_KEY;
const adminDb: SupabaseClient | null = supabaseUrl && adminKey
  ? createClient(supabaseUrl, adminKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    })
  : null;

app.disable("x-powered-by");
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
  if (error) return res.status(500).json({ error: "ADMIN_CHECK_FAILED" });
  if (profile?.role !== "admin") return res.status(403).json({ error: "ADMIN_ONLY" });
  next();
}

app.get("/health", (_req: Request, res: Response) => {
  res.status(200).json({
    service: "topher-pay-api",
    status: "ok",
    supabaseConfigured: Boolean(supabase),
    adminConfigured: Boolean(adminDb),
    paymentsEnabled: false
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

// Admin dashboard data: all admin access is checked against profiles.role on the server.
app.get("/api/admin/overview", requireUser, requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
  const [users, merchants, requests] = await Promise.all([
    adminDb!.from("profiles").select("id", { count: "exact", head: true }),
    adminDb!.from("merchants").select("id", { count: "exact", head: true }),
    adminDb!.from("payment_requests").select("id", { count: "exact", head: true })
  ]);
  if (users.error || merchants.error || requests.error) return res.status(500).json({ error: "DASHBOARD_LOAD_FAILED" });
  return res.json({ users: users.count ?? 0, merchants: merchants.count ?? 0, paymentRequests: requests.count ?? 0, paymentsEnabled: false });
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
  return res.json({ paymentRequests: data, paymentsEnabled: false });
});

// Live M-Pesa collection is intentionally disabled until Safaricom approval,
// merchant destination verification, secure credentials, callbacks and idempotency
// have been implemented and tested.
app.post("/api/payments/stk-push", (_req: Request, res: Response) => res.status(503).json({
  error: "PAYMENTS_DISABLED",
  message: "Live M-Pesa collection is not enabled in this build."
}));
app.post("/api/payments/mpesa/callback", (_req: Request, res: Response) => res.status(503).json({
  ResultCode: 1, ResultDesc: "Callback processing is not configured."
}));

app.listen(port, () => console.log(`Topher Pay API listening on port ${port}`));
