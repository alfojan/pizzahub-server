import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDb } from "../db.js";
import { verifyToken, requireRole } from "../middleware.js";
import { ORDER_STATUSES, escapeRegex, pagination, fail } from "../utils.js";

const router = Router();
const orders = () => getDb().collection("orders");

// POST /api/orders — customer only, no real online payment.
// Prices/totals are computed server-side from the approved MongoDB product.
router.post("/api/orders", verifyToken, requireRole("customer"), async (req, res) => {
  const { productId, quantity } = req.body || {};
  if (!ObjectId.isValid(String(productId || ""))) return fail(res, 400, "Invalid product ID.");
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > 50) return fail(res, 400, "Quantity must be between 1 and 50.");

  const product = await getDb().collection("products").findOne({ _id: new ObjectId(productId), status: "approved" });
  if (!product) return fail(res, 404, "Product not found or not available for ordering.");

  const now = new Date();
  const doc = {
    customerId: req.userId,
    customerName: req.dbUser?.name || "",
    customerEmail: (req.dbUser?.email || "").toLowerCase(),
    customerImage: req.dbUser?.image || req.dbUser?.photoURL || null,
    productId: String(product._id),
    vendorId: product.vendorId,
    vendorName: product.vendorName || "",
    vendorEmail: product.vendorEmail || "",
    productName: product.name,
    productImage: product.image,
    category: product.category,
    price: product.price,
    quantity: qty,
    totalAmount: Math.round(product.price * qty * 100) / 100,
    status: "pending",
    paymentMethod: "Cash on Delivery (Demo)",
    paymentStatus: "unpaid-demo",
    createdAt: now,
    updatedAt: now,
  };
  const result = await orders().insertOne(doc);
  res.status(201).send({ success: true, message: "Order placed successfully.", order: { ...doc, _id: result.insertedId } });
});

// GET /api/orders/my — customer's own orders
router.get("/api/orders/my", verifyToken, requireRole("customer"), async (req, res) => {
  const filter = { customerId: req.userId };
  if (ORDER_STATUSES.includes(req.query.status)) filter.status = req.query.status;
  const list = await orders().find(filter).sort({ createdAt: -1 }).toArray();
  res.status(200).send({ success: true, orders: list });
});

// PATCH /api/orders/my/:id/cancel — own order, only while pending
router.patch("/api/orders/my/:id/cancel", verifyToken, requireRole("customer"), async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) return fail(res, 400, "Invalid order ID.");
  const order = await orders().findOne({ _id: new ObjectId(id), customerId: req.userId });
  if (!order) return fail(res, 404, "Order not found.");
  if (order.status !== "pending") return fail(res, 409, "Only pending orders can be cancelled by the customer.");
  await orders().updateOne({ _id: order._id, customerId: req.userId }, { $set: { status: "cancelled", updatedAt: new Date() } });
  res.status(200).send({ success: true, message: "Order cancelled." });
});

// GET /api/orders/incoming — vendor's incoming orders
router.get("/api/orders/incoming", verifyToken, requireRole("vendor"), async (req, res) => {
  const filter = { vendorId: req.userId };
  if (ORDER_STATUSES.includes(req.query.status)) filter.status = req.query.status;
  const list = await orders().find(filter).sort({ createdAt: -1 }).toArray();
  res.status(200).send({ success: true, orders: list });
});

// PATCH /api/orders/incoming/:id {status: accepted|cancelled|completed}
// Only the owning vendor; transitions: pending->accepted|cancelled, accepted->completed|cancelled
router.patch("/api/orders/incoming/:id", verifyToken, requireRole("vendor"), async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) return fail(res, 400, "Invalid order ID.");
  const target = req.body?.status;
  if (!["accepted", "cancelled", "completed"].includes(target)) return fail(res, 400, "Invalid target status.");
  const order = await orders().findOne({ _id: new ObjectId(id), vendorId: req.userId });
  if (!order) return fail(res, 404, "Order not found or not yours to manage.");
  const allowed = {
    pending: ["accepted", "cancelled"],
    accepted: ["completed", "cancelled"],
    cancelled: [],
    completed: [],
  };
  if (!(allowed[order.status] || []).includes(target)) {
    return fail(res, 409, `Cannot change an order from '${order.status}' to '${target}'.`);
  }
  await orders().updateOne({ _id: order._id, vendorId: req.userId }, { $set: { status: target, updatedAt: new Date() } });
  res.status(200).send({ success: true, message: `Order ${target}.`, order: { ...order, status: target } });
});

export default router;
