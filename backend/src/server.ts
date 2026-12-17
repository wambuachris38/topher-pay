import "dotenv/config";
import express, { Request, Response } from "express";
import helmet from "helmet";

const app = express();
const port = Number(process.env.PORT ?? 3000);

app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "32kb" }));

app.get("/health", (_req: Request, res: Response) => {
  res.status(200).json({
    service: "topher-pay-api",
    status: "ok",
    paymentsEnabled: process.env.ENABLE_STK_PUSH === "true"
  });
});

// Do not enable this route until authentication, merchant approval,
// durable transaction records, idempotency and verified callbacks exist.
app.post("/api/payments/stk-push", (_req: Request, res: Response) => {
  if (process.env.ENABLE_STK_PUSH !== "true") {
    return res.status(503).json({
      error: "PAYMENTS_DISABLED",
      message: "M-Pesa payments are not enabled in this development build."
    });
  }

  // Deliberately fail closed. A future implementation must validate the
  // authenticated merchant, persist a pending transaction, then call Daraja.
  return res.status(501).json({
    error: "PAYMENT_FLOW_NOT_IMPLEMENTED",
    message: "Payment processing is not implemented yet."
  });
});

// Callback processing must verify and persist Daraja results before this
// endpoint can acknowledge transactions as paid.
app.post("/api/payments/mpesa/callback", (_req: Request, res: Response) => {
  return res.status(503).json({
    ResultCode: 1,
    ResultDesc: "Callback processing is not configured."
  });
});

app.listen(port, () => {
  console.log(`Topher Pay API listening on port ${port}`);
});
