import { ObjectId } from "mongodb";
import { getDb } from "./db.js";

export const ROLES = ["customer", "vendor", "admin"];
export const PRODUCT_CATEGORIES = [
  "Classic Pizzas",
  "Vegetarian Pizzas",
  "Meat Lovers",
  "Specialty/Gourmet",
  "Sides & Appetizers",
  "Beverages & Desserts",
];
export const ORDER_STATUSES = ["pending", "accepted", "cancelled", "completed"];
export const PRODUCT_STATUSES = ["pending", "approved", "rejected"];

// Existing users created before role/premium fields existed may not have
// them stored. Effective values treat missing role as customer and missing
// premium as false. The database field is written on signup / payment.
export function effectiveRole(user) {
  if (!user) return "customer";
  return ROLES.includes(user.role) ? user.role : "customer";
}
export function effectivePremium(user) {
  return Boolean(user && user.premium === true);
}

// Public, safe view of a Better Auth user document (never expose tokens etc).
export function userView(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id ?? doc.id ?? ""),
    name: doc.name || "",
    email: doc.email || "",
    image: doc.image || null,
    photoURL: doc.photoURL || doc.image || null,
    role: effectiveRole(doc),
    premium: effectivePremium(doc),
    premiumActivatedAt: doc.premiumActivatedAt || null,
    emailVerified: Boolean(doc.emailVerified),
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

// Session user.id may be the string form of _id or a stored `id` field.
export async function findUserById(id) {
  if (!id) return null;
  const d = getDb();
  const or = [{ _id: String(id) }, { id: String(id) }];
  if (ObjectId.isValid(String(id))) or.push({ _id: new ObjectId(String(id)) });
  return d.collection("user").findOne({ $or: or });
}

export function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function pagination(query, fallbackLimit = 20, maxLimit = 100) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || fallbackLimit));
  return { page, limit, skip: (page - 1) * limit };
}

export function fail(res, status, message) {
  return res.status(status).send({ success: false, message });
}
