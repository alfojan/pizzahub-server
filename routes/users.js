import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDb } from "../db.js";
import { verifyToken } from "../middleware.js";
import { userView, effectiveRole, effectivePremium, fail, findUserById } from "../utils.js";

const router = Router();

// GET /api/me — fresh role/premium from MongoDB (database is source of truth)
router.get("/api/me", verifyToken, (req, res) => {
  res.status(200).send({ success: true, user: userView(req.dbUser) });
});

// PATCH /api/me/profile — name, photo/image. Role may only switch between
// customer <-> vendor (never admin, which is manual in MongoDB only).
router.patch("/api/me/profile", verifyToken, async (req, res) => {
  try {
    const updates = {};
    if (typeof req.body?.name === "string" && req.body.name.trim()) updates.name = req.body.name.trim().slice(0, 80);
    const image = typeof req.body?.image === "string" ? req.body.image : typeof req.body?.photoURL === "string" ? req.body.photoURL : null;
    if (image !== null) {
      const val = image.trim();
      if (val && !/^https?:\/\//i.test(val)) return fail(res, 400, "Image must be a valid http(s) URL.");
      updates.image = val || null;
      updates.photoURL = val || null;
    }
    if (req.body?.role !== undefined) {
      if (!["customer", "vendor"].includes(req.body.role)) {
        return fail(res, 400, "You can only switch between Customer and Vendor. Admin role is assigned manually.");
      }
      if (effectiveRole(req.dbUser) === "admin") return fail(res, 403, "Admin role cannot be changed here.");
      updates.role = req.body.role;
    }
    // premium / role-admin / email are deliberately NEVER accepted here.
    if (Object.keys(updates).length === 0) return fail(res, 400, "No valid profile changes provided.");
    updates.updatedAt = new Date();

    const match = req.dbUser?._id ? { _id: req.dbUser._id } : { _id: String(req.userId) };
    await getDb().collection("user").updateOne(match, { $set: updates });
    const fresh = await findUserById(req.userId);
    res.status(200).send({ success: true, message: "Profile updated.", user: userView(fresh || req.dbUser) });
  } catch (err) {
    console.error("profile update error:", err.message);
    res.status(500).send({ success: false, message: "Failed to update profile." });
  }
});

// GET /api/me/premium — current premium + payment history for dashboards
router.get("/api/me/premium", verifyToken, async (req, res) => {
  try {
    const payments = await getDb()
      .collection("payments")
      .find({ userId: req.userId })
      .sort({ createdAt: -1 })
      .toArray();
    res.status(200).send({
      success: true,
      premium: effectivePremium(req.dbUser),
      role: effectiveRole(req.dbUser),
      payments,
    });
  } catch {
    res.status(500).send({ success: false, message: "Failed to load premium status." });
  }
});

export default router;
