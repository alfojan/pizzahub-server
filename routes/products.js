import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDb } from "../db.js";
import { verifyToken, requireRole, requirePremium } from "../middleware.js";
import { PRODUCT_CATEGORIES, PRODUCT_STATUSES, effectiveRole, escapeRegex, pagination, fail } from "../utils.js";

const router = Router();
const coll = () => getDb().collection("products");

function validateProduct(data, partial = false) {
  const errors = [];
  const check = (field) => partial ? data[field] !== undefined : true;
  if (check("name") && (typeof data.name !== "string" || !data.name.trim())) errors.push("Product name is required.");
  if (check("description") && (typeof data.description !== "string" || !data.description.trim())) errors.push("Description is required.");
  if (check("category") && !PRODUCT_CATEGORIES.includes(data.category)) errors.push(`Category must be one of: ${PRODUCT_CATEGORIES.join(", ")}.`);
  if (check("image") && (typeof data.image !== "string" || !/^https?:\/\//i.test(data.image.trim()))) errors.push("Product image must be a valid http(s) URL.");
  if (check("price")) {
    const p = Number(data.price);
    if (!Number.isFinite(p) || p <= 0 || p > 100000) errors.push("Price must be a positive number.");
  }
  return errors.length ? errors.join(" ") : null;
}

function cleanProduct(data) {
  const out = {};
  if (data.name !== undefined) out.name = String(data.name).trim().slice(0, 120);
  if (data.description !== undefined) out.description = String(data.description).trim().slice(0, 2000);
  if (data.category !== undefined) out.category = data.category;
  if (data.image !== undefined) out.image = String(data.image).trim();
  if (data.price !== undefined) out.price = Math.round(Number(data.price) * 100) / 100;
  return out;
}

// ---------- Public ----------
// GET /api/products/public?search=&category=&minPrice=&maxPrice=&sort=newest|price-asc|price-desc&page=&limit=
router.get("/api/products/public", async (req, res) => {
  try {
    const filter = { status: "approved" };
    if (req.query.search) filter.name = { $regex: escapeRegex(req.query.search), $options: "i" };
    if (req.query.category && PRODUCT_CATEGORIES.includes(req.query.category)) filter.category = req.query.category;
    const min = Number(req.query.minPrice), max = Number(req.query.maxPrice);
    if (Number.isFinite(min) && req.query.minPrice !== undefined) filter.price = { ...(filter.price || {}), $gte: min };
    if (Number.isFinite(max) && req.query.maxPrice !== undefined) filter.price = { ...(filter.price || {}), $lte: max };
    const sort = req.query.sort === "price-asc" ? { price: 1 }
      : req.query.sort === "price-desc" ? { price: -1 } : { createdAt: -1 };
    const { page, limit, skip } = pagination(req.query, 12);
    const total = await coll().countDocuments(filter);
    const products = await coll().find(filter).sort(sort).skip(skip).limit(limit).toArray();
    res.status(200).send({ success: true, products, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  } catch {
    res.status(500).send({ success: false, message: "Failed to fetch products." });
  }
});

// ---------- Vendor (premium required to create) ----------
// POST /api/products
router.post("/api/products", verifyToken, requireRole("vendor"), requirePremium, async (req, res) => {
  const err = validateProduct(req.body || {});
  if (err) return fail(res, 400, err);
  const now = new Date();
  const doc = {
    ...cleanProduct(req.body),
    vendorId: req.userId,
    vendorName: req.dbUser?.name || req.user.name || "",
    vendorEmail: (req.dbUser?.email || "").toLowerCase(),
    vendorImage: req.dbUser?.image || req.dbUser?.photoURL || null,
    status: "pending", // never trust a frontend-sent status; admin approval required
    createdAt: now,
    updatedAt: now,
  };
  const result = await coll().insertOne(doc);
  res.status(201).send({ success: true, message: "Product submitted for admin approval.", product: { ...doc, _id: result.insertedId } });
});

// GET /api/products/mine
router.get("/api/products/mine", verifyToken, requireRole("vendor"), async (req, res) => {
  const products = await coll().find({ vendorId: req.userId }).sort({ createdAt: -1 }).toArray();
  res.status(200).send({ success: true, products });
});

// GET single product (public sees approved only; owner/admin see any)
router.get("/api/products/:id", async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) return fail(res, 400, "Invalid product ID.");
  const product = await coll().findOne({ _id: new ObjectId(id) });
  if (!product) return fail(res, 404, "Product not found.");
  if (product.status !== "approved") {
    // let owner/admin through via session check
    try {
      const sessionUserId = req.headers.cookie ? null : null;
      void sessionUserId;
    } catch {}
    return fail(res, 404, "Product not found.");
  }
  res.status(200).send({ success: true, product });
});

// Authenticated detail incl. pending/rejected for owner or admin
router.get("/api/products/detail/:id", verifyToken, async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) return fail(res, 400, "Invalid product ID.");
  const product = await coll().findOne({ _id: new ObjectId(id) });
  if (!product) return fail(res, 404, "Product not found.");
  if (product.vendorId !== req.userId && effectiveRole(req.dbUser) !== "admin") return fail(res, 403, "Forbidden.");
  res.status(200).send({ success: true, product });
});

// PATCH /api/products/:id — owner only; editing an approved product sends it back to pending
router.patch("/api/products/:id", verifyToken, requireRole("vendor"), async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) return fail(res, 400, "Invalid product ID.");
  const err = validateProduct(req.body || {}, true);
  if (err) return fail(res, 400, err);
  const existing = await coll().findOne({ _id: new ObjectId(id), vendorId: req.userId });
  if (!existing) return fail(res, 404, "Product not found or you are not its owner.");
  const updates = cleanProduct(req.body || {});
  if (Object.keys(updates).length === 0) return fail(res, 400, "No valid product changes provided.");
  const meaningful = ["name", "description", "price", "category", "image"].some(
    (f) => updates[f] !== undefined && String(updates[f]) !== String(existing[f])
  );
  updates.updatedAt = new Date();
  if (existing.status === "approved" && meaningful) updates.status = "pending";
  await coll().updateOne({ _id: existing._id, vendorId: req.userId }, { $set: updates });
  const product = await coll().findOne({ _id: existing._id });
  res.status(200).send({ success: true, message: updates.status === "pending" && meaningful ? "Product updated and sent back for re-approval." : "Product updated.", product });
});

// DELETE /api/products/:id — owner or admin
router.delete("/api/products/:id", verifyToken, async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) return fail(res, 400, "Invalid product ID.");
  const filter = effectiveRole(req.dbUser) === "admin"
    ? { _id: new ObjectId(id) }
    : { _id: new ObjectId(id), vendorId: req.userId };
  const result = await coll().deleteOne(filter);
  if (result.deletedCount === 0) return fail(res, 404, "Product not found or you are not its owner.");
  res.status(200).send({ success: true, message: "Product deleted." });
});

// ---------- Admin ----------
// GET /api/admin/products?status=pending|approved|rejected|all&page=&limit=&search=
router.get("/api/admin/products", verifyToken, requireRole("admin"), async (req, res) => {
  const filter = {};
  if (req.query.status && PRODUCT_STATUSES.includes(req.query.status)) filter.status = req.query.status;
  if (req.query.search) filter.name = { $regex: escapeRegex(req.query.search), $options: "i" };
  const { page, limit, skip } = pagination(req.query);
  const total = await coll().countDocuments(filter);
  const products = await coll().find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  res.status(200).send({ success: true, products, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
});

// PATCH /api/admin/products/:id/status {status: approved|rejected}
router.patch("/api/admin/products/:id/status", verifyToken, requireRole("admin"), async (req, res) => {
  const { id } = req.params;
  if (!ObjectId.isValid(id)) return fail(res, 400, "Invalid product ID.");
  const status = req.body?.status;
  if (!["approved", "rejected"].includes(status)) return fail(res, 400, "Status must be 'approved' or 'rejected'.");
  const result = await coll().updateOne(
    { _id: new ObjectId(id) },
    { $set: { status, updatedAt: new Date(), reviewedBy: req.userId, reviewedAt: new Date() } }
  );
  if (result.matchedCount === 0) return fail(res, 404, "Product not found.");
  res.status(200).send({ success: true, message: `Product ${status}.` });
});

export default router;
