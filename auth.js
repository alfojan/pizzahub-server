import "dotenv/config";
import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { mongoClient, db } from "./db.js";

const isProduction = process.env.NODE_ENV === "production";
const authBaseUrl = (process.env.BETTER_AUTH_URL || "").replace(/\/+$/, "");

if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is missing from environment variables.");
if (!process.env.BETTER_AUTH_SECRET) throw new Error("BETTER_AUTH_SECRET is missing from environment variables.");
if (!process.env.BETTER_AUTH_URL) throw new Error("BETTER_AUTH_URL is missing from environment variables.");
if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
  throw new Error("Google OAuth credentials are missing from environment variables.");
}

// Role self-selection is limited to customer/vendor. Admin is NEVER granted
// through signup or client requests: the create hook forces any other value
// (including "admin") to "customer", and premium is input:false + forced
// false. Admins are promoted manually in MongoDB (see PROJECT_CONTEXT.md).
function sanitizeRequestedRole(role) {
  return role === "vendor" || role === "customer" ? role : "customer";
}

const trustedOrigins = [process.env.CLIENT_URL, "http://localhost:3000"].filter(Boolean);

export { db };

export const auth = betterAuth({
  // Shared singleton client/db with the REST of the Express APIs (db.js).
  database: mongodbAdapter(db, { client: mongoClient }),

  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  trustedOrigins,

  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
    requireEmailVerification: false,
  },

  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    },
  },

  user: {
    additionalFields: {
      photoURL: {
        type: "string",
        required: false,
        input: true,
      },
      role: {
        type: "string",
        required: false,
        defaultValue: "customer",
        input: true, // sanitized by databaseHooks below; "admin" is never honored
      },
      premium: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false, // clients can never set premium; Stripe verification writes it server-side
      },
    },
  },

  databaseHooks: {
    user: {
      create: {
        before: async (user) => ({
          data: {
            ...user,
            role: sanitizeRequestedRole(user.role),
            premium: false,
          },
        }),
      },
      update: {
        // Block role/premium changes through generic profile updates.
        before: async (user) => {
          const { role, premium, ...rest } = user || {};
          return { data: rest };
        },
      },
    },
  },

  advanced: {
    useSecureCookies: isProduction,
    defaultCookieAttributes: {
      sameSite: isProduction ? "none" : "lax",
      secure: isProduction,
      httpOnly: true,
      path: "/",
    },
  },

  account: {
    accountLinking: {
      enabled: true,
      trustedProviders: ["google"],
    },
  },

  plugins: [
    jwt({
      jwks: {
        keyPairConfig: { alg: "EdDSA", crv: "Ed25519" },
      },
      jwt: {
        issuer: authBaseUrl,
        audience: authBaseUrl,
        expirationTime: "15m",
        definePayload: ({ user }) => ({ email: user.email.toLowerCase() }),
        getSubject: ({ user }) => user.id,
      },
    }),
  ],
});
