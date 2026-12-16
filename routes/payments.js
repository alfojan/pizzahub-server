import { Router } from "express";
import Stripe from "stripe";
import { getDb } from "../db.js";
import { verifyToken, requireRole } from "../middleware.js";
import { findUserById, effectivePremium, fail } from "../utils.js";

const router = Router();

// One-time Vendor Premium price. Configured server-side; the fallback is the
// exact price provided for this project (price_1UnBlAAdfweiqx9TSV20q3NJ).
const PRICE_ID = process.env.STRIPE_PRICE_ID || "price_1UnBlAAdfweiqx9TSV20q3NJ";
const CLIENT_URL = (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");

let stripeClient = null;
function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  if (!stripeClient) stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
  return stripeClient;
}

// POST /api/stripe/create-checkout-session — vendor only, never if already premium.
// NO WEBHOOKS anywhere in this flow: premium is activated only by the
// backend verify-payment call below.
router.post("/api/stripe/create-checkout-session", verifyToken, requireRole("vendor"), async (req, res) => {
  const stripe = getStripe();
  if (!stripe) return fail(res, 500, "Stripe is not configured on the server.");
  if (effectivePremium(req.dbUser)) {
    return fail(res, 409, "You already have lifetime Premium. No further payment is needed.");
  }
  const email = (req.dbUser?.email || req.sessionUser?.email || "").toLowerCase();
  if (!email) return fail(res, 400, "Authenticated email is required for checkout.");

  const session = await stripe.checkout.sessions.create({
    mode: "payment", // one-time payment, NOT a subscription
    customer_email: email, // vendor email appears automatically on Checkout
    client_reference_id: req.userId,
    line_items: [{ price: PRICE_ID, quantity: 1 }],
    metadata: { userId: req.userId, email, purpose: "vendor_premium" },
    success_url: `${CLIENT_URL}/payment-success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${CLIENT_URL}/payment-cancel`,
  });
  res.status(200).send({ success: true, url: session.url, sessionId: session.id });
});

// POST /api/stripe/verify-payment { sessionId }
// Backend independently retrieves the real Checkout Session from Stripe and
// verifies ownership, mode, payment_status, price id and quantity before
// setting premium:true on the Better Auth user document. Idempotent:
// the payments collection has a unique index on stripeSessionId.
router.post("/api/stripe/verify-payment", verifyToken, requireRole("vendor"), async (req, res) => {
  const stripe = getStripe();
  if (!stripe) return fail(res, 500, "Stripe is not configured on the server.");
  const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
  if (!sessionId.startsWith("cs_")) return fail(res, 400, "A valid Checkout Session ID is required.");

  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["line_items.data.price"] });
  } catch {
    return fail(res, 404, "Checkout Session not found in Stripe.");
  }

  // Ownership: Stripe metadata + client_reference_id must match the session user.
  if (session.metadata?.userId !== req.userId || session.client_reference_id !== req.userId ||
      (session.metadata?.email || "").toLowerCase() !== (req.dbUser?.email || "").toLowerCase()) {
    return fail(res, 403, "This payment does not belong to your account.");
  }
  if (session.mode !== "payment") return fail(res, 400, "Checkout mode must be one-time payment.");
  if (session.payment_status !== "paid") {
    return fail(res, 402, "Payment is not completed yet. Premium has not been activated.");
  }

  // Verify the actual line items: exact price id, quantity 1, amount consistency.
  const lines = session.line_items?.data || [];
  if (lines.length !== 1) return fail(res, 400, "Unexpected checkout contents.");
  const line = lines[0];
  if (line.price?.id !== PRICE_ID || line.quantity !== 1) {
    return fail(res, 400, "Checkout does not match the expected Vendor Premium price.");
  }
  let priceObj = line.price;
  if (!priceObj || typeof priceObj.unit_amount !== "number") {
    priceObj = await stripe.prices.retrieve(PRICE_ID);
  }
  if (priceObj.type !== "one_time") return fail(res, 400, "Configured price is not a one-time payment price.");
  if (session.amount_total !== priceObj.unit_amount || session.currency !== priceObj.currency) {
    return fail(res, 400, "Payment amount does not match the Vendor Premium price.");
  }

  const paymentsColl = getDb().collection("payments");
  const existing = await paymentsColl.findOne({ stripeSessionId: session.id });
  if (existing) {
    return res.status(200).send({ success: true, message: "Payment already verified. Premium is active.", alreadyVerified: true, premium: true });
  }

  const now = new Date();
  const paymentDoc = {
    userId: req.userId,
    userEmail: (req.dbUser?.email || "").toLowerCase(),
    userName: req.dbUser?.name || "",
    stripeSessionId: session.id,
    stripePaymentIntentId: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id || null,
    stripeCustomerId: typeof session.customer === "string" ? session.customer : session.customer?.id || null,
    priceId: PRICE_ID,
    amount: session.amount_total / 100,
    amountCents: session.amount_total,
    currency: session.currency,
    status: session.payment_status,
    mode: session.mode,
    createdAt: new Date(session.created * 1000),
    verifiedAt: now,
  };

  // Database is the source of truth: update the Better Auth user document.
  const userDoc = await findUserById(req.userId);
  if (!userDoc) return fail(res, 404, "User record not found.");
  await getDb().collection("user").updateOne(
    { _id: userDoc._id },
    { $set: { premium: true, premiumActivatedAt: now, premiumStripeSessionId: session.id, premiumPaymentIntentId: paymentDoc.stripePaymentIntentId, updatedAt: now } }
  );

  try {
    await paymentsColl.insertOne(paymentDoc);
  } catch (e) {
    if (e.code !== 11000) throw e; // duplicate concurrent verification: payment already recorded
  }

  res.status(200).send({ success: true, message: "Premium activated successfully.", premium: true, payment: paymentDoc });
});

// GET /api/stripe/payment-status — current vendor premium + history
router.get("/api/stripe/payment-status", verifyToken, requireRole("vendor"), async (req, res) => {
  const payments = await getDb().collection("payments").find({ userId: req.userId }).sort({ createdAt: -1 }).toArray();
  res.status(200).send({ success: true, premium: effectivePremium(req.dbUser), payments });
});

export default router;
