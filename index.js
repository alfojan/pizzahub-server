import "dotenv/config";
import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth.js";
import { connectDb } from "./db.js";
import usersRouter from "./routes/users.js";
import uploadRouter from "./routes/upload.js";
import productsRouter from "./routes/products.js";
import ordersRouter from "./routes/orders.js";
import paymentsRouter from "./routes/payments.js";
import adminRouter from "./routes/admin.js";

const app = express();
const port = process.env.PORT || 8000;

if (!process.env.BETTER_AUTH_URL) throw new Error("BETTER_AUTH_URL is missing from environment variables.");

const allowedOrigins = [process.env.CLIENT_URL, "http://localhost:3000"].filter(Boolean);
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed by CORS"));
  },
  credentials: true,
}));

// Better Auth handler on the existing Express server (before express.json()).
app.all("/api/auth/*splat", toNodeHandler(auth));

app.use(express.json({ limit: "1mb" }));

app.get("/", (req, res) => {
  res.send("PizzaHub API — Express server running. See PROJECT_CONTEXT.md for endpoints.");
});
app.get("/api/health", (req, res) => res.status(200).send({ success: true, message: "ok" }));

// PizzaHub routers (all backend APIs live here — NO Next.js API routes)
app.use(usersRouter);
app.use(uploadRouter);
app.use(productsRouter);
app.use(ordersRouter);
app.use(paymentsRouter);
app.use(adminRouter);
app.use((req, res) => res.status(404).send({ success: false, message: "Route not found." }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error("Unhandled server error:", err.message);
  res.status(500).send({ success: false, message: "Internal server error." });
});

async function start() {
  try {
    await connectDb();
    app.listen(port, () => console.log(`Server is running on port ${port}`));
  } catch (error) {
    console.error("MongoDB connection failed:", error.message);
    process.exit(1);
  }
}
start();
