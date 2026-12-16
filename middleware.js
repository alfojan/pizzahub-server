import { ObjectId } from "mongodb";
import { fromNodeHeaders } from "better-auth/node";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { auth } from "./auth.js";
import { getDb } from "./db.js";
import { findUserById, userView, effectiveRole, effectivePremium, fail } from "./utils.js";

// Session auth via Better Auth (cookie). Loads the FRESH user document from
// MongoDB so role/premium always come from the database, never the client.
export async function verifyToken(req, res, next) {
  try {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session || !session.user) {
      return fail(res, 401, "Unauthorized. Please login first.");
    }
    req.sessionUser = session.user;
    req.session = session.session;

    const dbUser = await findUserById(session.user.id);
    // Fallback to session fields only if the doc lookup somehow fails.
    req.dbUser = dbUser || {
      _id: session.user.id,
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      image: session.user.image,
      photoURL: session.user.photoURL,
      role: session.user.role,
      premium: session.user.premium,
    };
    req.userId = String(session.user.id);
    req.user = userView(req.dbUser);
    next();
  } catch (error) {
    console.error("Authentication error:", error.message);
    return fail(res, 401, "Invalid or expired session. Please login again.");
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    const role = effectiveRole(req.dbUser);
    if (!roles.includes(role)) {
      return fail(res, 403, `Forbidden. This action requires role: ${roles.join(" or ")}.`);
    }
    next();
  };
}

export function requirePremium(req, res, next) {
  if (!effectivePremium(req.dbUser)) {
    return fail(res, 403, "Premium required. Please purchase Vendor Premium to create products.");
  }
  next();
}

// ---- Legacy JWT verification (used by the pre-existing events APIs) ----
const jwtIssuer = (process.env.BETTER_AUTH_URL || "").replace(/\/+$/, "");
let remoteJwks = null;
function getJwks() {
  if (!remoteJwks && jwtIssuer) remoteJwks = createRemoteJWKSet(new URL(`${jwtIssuer}/api/auth/jwks`));
  return remoteJwks;
}

export async function verifyJwt(req, res, next) {
  try {
    const jwks = getJwks();
    if (!jwks) return fail(res, 401, "Unauthorized. A valid JWT is required.");
    const authorization = req.headers.authorization;
    if (typeof authorization !== "string" || !/^Bearer\s+[^\s]+$/i.test(authorization)) {
      return fail(res, 401, "Unauthorized. A valid JWT is required.");
    }
    const token = authorization.replace(/^Bearer\s+/i, "");
    const { payload } = await jwtVerify(token, jwks, {
      issuer: jwtIssuer,
      audience: jwtIssuer,
      algorithms: ["EdDSA"],
    });
    if (typeof payload.sub !== "string" || !payload.sub || typeof payload.email !== "string" || !payload.email) {
      return fail(res, 401, "Invalid JWT identity.");
    }
    let user = null;
    const coll = getDb().collection("user");
    if (ObjectId.isValid(payload.sub)) user = await coll.findOne({ _id: new ObjectId(payload.sub) });
    if (!user) user = await coll.findOne({ $or: [{ id: payload.sub }, { _id: payload.sub }] });
    if (!user || typeof user.email !== "string" || user.email.toLowerCase() !== payload.email.toLowerCase()) {
      return fail(res, 401, "Invalid or unrecognized JWT identity.");
    }
    req.user = {
      id: payload.sub,
      email: user.email,
      name: typeof user.name === "string" ? user.name : "",
      photoURL: typeof user.photoURL === "string" ? user.photoURL : typeof user.image === "string" ? user.image : "",
      role: effectiveRole(user),
      premium: effectivePremium(user),
    };
    req.dbUser = user;
    req.userId = payload.sub;
    next();
  } catch {
    return fail(res, 401, "Invalid or expired JWT.");
  }
}
