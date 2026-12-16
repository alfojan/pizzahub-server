import { Router } from "express";
import multer from "multer";
import { fail } from "../utils.js";

const router = Router();

const ALLOWED = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED.includes(file.mimetype)) cb(null, true);
    else cb(new Error("Only JPG, PNG, WebP or GIF images are allowed."));
  },
});

// POST /api/upload/image — ImgBB upload, API key stays server-side only.
// Intentionally usable before signup (profile photo at registration) and by
// authenticated vendors (product photos); strict type/size validation applies.
router.post("/api/upload/image", (req, res) => {
  upload.single("image")(req, res, async (err) => {
    try {
      if (err) {
        if (err.code === "LIMIT_FILE_SIZE") return fail(res, 400, "Image is too large. Maximum size is 5 MB.");
        return fail(res, 400, err.message || "Invalid image upload.");
      }
      if (!req.file) return fail(res, 400, "No image file provided. Send the file in the 'image' field.");
      const apiKey = process.env.IMGBB_API_KEY;
      if (!apiKey) return fail(res, 500, "Image hosting is not configured on the server.");

      const form = new FormData();
      form.append("image", req.file.buffer.toString("base64"));
      form.append("name", `pizzahub-${Date.now()}`);

      const resp = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        body: form,
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.success || !data?.data?.url) {
        return fail(res, 502, "Image upload failed. Please try again.");
      }
      res.status(200).send({
        success: true,
        url: data.data.url,
        displayUrl: data.data.display_url || data.data.url,
        thumb: data.data.thumb?.url || null,
      });
    } catch (e) {
      console.error("ImgBB upload error:", e.message);
      return fail(res, 502, "Image upload failed. Please try again.");
    }
  });
});

export default router;
