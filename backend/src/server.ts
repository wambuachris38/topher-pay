import "dotenv/config";
import express, { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import { createClient } from "@supabase/supabase-js";

const app = express();
const port = Number(process.env.PORT ?? 3000);
const supabaseUrl = process.env.SUPABASE_URL;
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;

const supabase = supabaseUrl && supabasePublishableKey
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    })
  : null;

app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "32kb" }));

type AuthenticatedRequest = Request & {
  userId?: string;
};

async function requireUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  if (!supabase) {
    return res.status(503).json({
      error: "SUPABASE_NOT_CONFIGURED",
      message: "Authentication service is not configured on this server."
    });
  }

  const authorization = req.header("authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return res.status(401).json({
      error: "UNAUTHORIZED",
      message: "A valid Supabase access token is required."
    });
  }

  const { data, error } = await supabase.auth.getUser(match[1]);

  if (error || !data.user) {
    return res.status(401).json({
      error: "INVALID_TOKEN",
      message: "The access token is invalid or expired."
    });
  }

  req.userId = data.user.id;
  next();
}

app.get("/health", (_req: Request, res: Response) => {
  res.status(200).json({
    service: "topher-pay-api",
    status: "ok",
    supabaseConfigured: Boolean(supabase),
    paymentsEnabled: process.env.ENABLE_STK_PUSH === "true"
  });
});

app.get("/api/me", requireUser, (req: AuthenticatedRequest, res: Response) => {
  res.status(200).json({ userId: req.userId });
});

// Payments remain disabled until merchant approval, account ownership,
// idempotency, durable transaction records and verified callbacks exist.
app.post("/api/payments/stk-push", (_req: Request, res: Response) => {
  return res.status(503).json({
    error: "PAYMENTS_DISABLED",
    message: "M-Pesa payments are not enabled in this development build."
  });
});

app.post("/api/payments/mpesa/callback", (_req: Request, res: Response) => {
  return res.status(503).json({
    ResultCode: 1,
    ResultDesc: "Callback processing is not configured."
  });
});

app.listen(port, () => {
  console.log(`Topher Pay API listening on port ${port}`);
});
