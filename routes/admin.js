import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDb } from "../db.js";
import { verifyToken, requireRole } from "../middleware.js";
import { userView, effectiveRole, effectivePremium, escapeRegex, pagination, fail, ORDER_STATUSES } from "../utils.js";

const router = Router();
const adminOnly = [verifyToken, requireRole("admin")];

// Role filter that also matches legacy users with no stored role (= customer).
function roleFilter(role) {
  if (!role || role === "all") return {};
  if (role === "customer") return { $or: [{ role: "customer" }, { role: { $exists: false } }, { role: null }] };
  return { role };
}

async function listUsers(req, res, forcedRole) {
  const filter = roleFilter(forcedRole || req.query.role);
  if (req.query.premium === "true") filter.premium = true;
  if (req.query.premium === "false") filter.premium = { $ne: true };
  if (req.query.search) {
    const rx = { $regex: escapeRegex(req.query.search), $options: "i" };
    filter.$and = [{ $or: [{ name: rx }, { email: rx }] }];
  }
  const { page, limit, skip } = pagination(req.query);
  const coll = getDb().collection("user");
  const total = await coll.countDocuments(filter);
  const docs = await coll.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  // Enrich vendors/customers with product & order counts client-side joins are avoided here;
  // counts are computed separately in stats where needed.
  res.status(200).send({ success: true, users: docs.map(userView), total, page, pages: Math.max(1, Math.ceil(total / limit)) });
}

// GET /api/admin/users?search=&role=&premium=&page=&limit=
router.get("/api/admin/users", ...adminOnly, async (req, res) => { try { await listUsers(req, res); } catch { res.status(500).send({ success: false, message: "Failed to load users." }); } });
// GET /api/admin/vendors
router.get("/api/admin/vendors", ...adminOnly, async (req, res) => { try { await listUsers(req, res, "vendor"); } catch { res.status(500).send({ success: false, message: "Failed to load vendors." }); } });
// GET /api/admin/customers
router.get("/api/admin/customers", ...adminOnly, async (req, res) => { try { await listUsers(req, res, "customer"); } catch { res.status(500).send({ success: false, message: "Failed to load customers." }); } });

// GET /api/admin/users/:id
router.get("/api/admin/users/:id", ...adminOnly, async (req, res) => {
  const { id } = req.params;
  const or = [{ _id: String(id) }, { id: String(id) }];
  if (ObjectId.isValid(id)) or.push({ _id: new ObjectId(id) });
  const user = await getDb().collection("user").findOne({ $or: or });
  if (!user) return fail(res, 404, "User not found.");
  const [products, ordersIn, ordersOut] = await Promise.all([
    getDb().collection("products").countDocuments({ vendorId: String(user._id) }),
    getDb().collection("orders").find({ vendorId: String(user._id) }).toArray().catch(() => []),
    getDb().collection("orders").countDocuments({ customerId: String(user._id) }),
  ]);
  res.status(200).send({ success: true, user: { ...userView(user), productCount: products, incomingOrderCount: Array.isArray(ordersIn) ? ordersIn.length : 0, orderCount: ordersOut } });
});

// GET /api/admin/stats
router.get("/api/admin/stats", ...adminOnly, async (req, res) => {
  const d = getDb();
  const users = await d.collection("user").find({}, { projection: { role: 1, premium: 1 } }).toArray();
  const products = await d.collection("products").find({}, { projection: { status: 1, vendorId: 1 } }).toArray();
  const orders = await d.collection("orders").find({}, { projection: { status: 1 } }).toArray();
  const payments = await d.collection("payments").find({}, { projection: { amount: 1, status: 1 } }).toArray();
  const count = (arr, fn) => arr.filter(fn).length;
  res.status(200).send({
    success: true,
    stats: {
      totalUsers: users.length,
      totalVendors: count(users, (u) => effectiveRole(u) === "vendor"),
      totalCustomers: count(users, (u) => effectiveRole(u) === "customer"),
      totalAdmins: count(users, (u) => effectiveRole(u) === "admin"),
      premiumVendors: count(users, (u) => effectiveRole(u) === "vendor" && effectivePremium(u)),
      totalProducts: products.length,
      pendingProducts: count(products, (p) => p.status === "pending"),
      approvedProducts: count(products, (p) => p.status === "approved"),
      rejectedProducts: count(products, (p) => p.status === "rejected"),
      totalOrders: orders.length,
      pendingOrders: count(orders, (o) => o.status === "pending"),
      acceptedOrders: count(orders, (o) => o.status === "accepted"),
      completedOrders: count(orders, (o) => o.status === "completed"),
      cancelledOrders: count(orders, (o) => o.status === "cancelled"),
      totalPayments: payments.length,
      premiumRevenue: Math.round(payments.reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100,
    },
  });
});

// GET /api/admin/orders?status=&search=&page=&limit=
router.get("/api/admin/orders", ...adminOnly, async (req, res) => {
  const filter = {};
  if (ORDER_STATUSES.includes(req.query.status)) filter.status = req.query.status;
  if (req.query.search) {
    const rx = { $regex: escapeRegex(req.query.search), $options: "i" };
    filter.$or = [{ productName: rx }, { customerEmail: rx }, { customerName: rx }, { vendorEmail: rx }];
  }
  const { page, limit, skip } = pagination(req.query);
  const coll = getDb().collection("orders");
  const total = await coll.countDocuments(filter);
  const list = await coll.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  res.status(200).send({ success: true, orders: list, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
});

// GET /api/admin/payments — vendor premium payment records (read-only)
router.get("/api/admin/payments", ...adminOnly, async (req, res) => {
  const { page, limit, skip } = pagination(req.query);
  const coll = getDb().collection("payments");
  const total = await coll.countDocuments({});
  const payments = await coll.find({}).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray();
  const enriched = await Promise.all(payments.map(async (p) => {
    const user = await getDb().collection("user").findOne({ $or: [{ _id: String(p.userId) }, { id: String(p.userId) }] }).catch(() => null)
      || (ObjectId.isValid(String(p.userId)) ? await getDb().collection("user").findOne({ _id: new ObjectId(String(p.userId)) }) : null);
    return { ...p, premiumActive: user ? effectivePremium(user) : p.status === "paid" };
  }));
  res.status(200).send({ success: true, payments: enriched, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
});

export default router;
