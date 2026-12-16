import { MongoClient } from "mongodb";

// Single shared MongoClient for the whole process (Better Auth adapter AND
// application APIs). Previously auth.js and index.js each created their own
// client, and connections could be closed/recreated per deployment, which
// caused MongoTopologyClosedError. One client, connected lazily once,
// reused for every request, never closed per-request.
const uri = process.env.MONGODB_URI;
if (!uri) throw new Error("MONGODB_URI is missing from environment variables.");

export const DB_NAME = process.env.MONGODB_DB || "assignment8";

export const mongoClient = new MongoClient(uri, {
  maxPoolSize: 10,
  minPoolSize: 0,
  serverSelectionTimeoutMS: 10000,
});

export const db = mongoClient.db(DB_NAME);

let connectPromise = null;

export function connectDb() {
  if (!connectPromise) {
    connectPromise = mongoClient
      .connect()
      .then(async () => {
        console.log("Successfully connected to MongoDB!");
        await ensureIndexes();
      })
      .catch((err) => {
        connectPromise = null; // allow a later retry instead of caching a rejection forever
        throw err;
      });
  }
  return connectPromise;
}

export function getDb() {
  return db;
}

async function ensureIndexes() {
  const d = db;
  await d.collection("joinedEvents").createIndex(
    { eventId: 1, userEmail: 1 },
    { unique: true }
  ).catch(() => {});
  // One premium payment record per Stripe Checkout Session (idempotency).
  await d.collection("payments").createIndex(
    { stripeSessionId: 1 },
    { unique: true, sparse: true }
  ).catch(() => {});
  await d.collection("payments").createIndex({ userId: 1, createdAt: -1 }).catch(() => {});
  await d.collection("products").createIndex({ status: 1, createdAt: -1 }).catch(() => {});
  await d.collection("products").createIndex({ vendorId: 1, createdAt: -1 }).catch(() => {});
  await d.collection("orders").createIndex({ customerId: 1, createdAt: -1 }).catch(() => {});
  await d.collection("orders").createIndex({ vendorId: 1, createdAt: -1 }).catch(() => {});
  await d.collection("orders").createIndex({ status: 1, createdAt: -1 }).catch(() => {});
  await d.collection("user").createIndex({ email: 1 }).catch(() => {});
}
