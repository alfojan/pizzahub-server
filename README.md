# PizzaHub — Backend API

PizzaHub Marketplace Backend API: the Express server for the PizzaHub pizza ordering marketplace. It owns **all** backend operations — Better Auth authentication, users/roles, products and admin approval, orders, Stripe Checkout + payment verification, and ImgBB image uploads. The Next.js frontend (separate project) contains no API routes and talks only to this server.

> Local URL: http://localhost:8000 · Health check: `GET /api/health`

## Production links

- **Live API URL:** https://pizzahub-server-qvgk.onrender.com (health check: `GET https://pizzahub-server-qvgk.onrender.com/api/health`)
- **GitHub Repository:** https://github.com/alfojan/pizzahub-server
- **Client Live Website:** https://pizzahub-client-gray.vercel.app/

## Tech stack

From `package.json`:

| Package | Version |
|---|---|
| express | ^5.3.0 |
| better-auth | ^1.7.29 |
| @better-auth/mongo-adapter | ^1.7.29 |
| mongodb | ^7.10.0 |
| stripe | ^23.3.0 |
| multer | ^2.5.0 |
| cors | ^2.8.6 |
| dotenv | ^18.0.10 |
| jose | ^6.3.1 |
| nodemon (dev) | ^3.1.14 |

ES modules (`"type": "module"`), entry point `index.js`.

## Project structure

```
Server/
├── index.js          # Express bootstrap: CORS, Better Auth handler, router mounts, listen
├── auth.js           # Better Auth config (email/password, Google, JWT plugin, role/premium fields)
├── db.js             # Single shared MongoClient singleton, cached connect, startup indexes
├── middleware.js     # verifyToken (session + fresh DB user), requireRole, requirePremium
├── utils.js          # userView, effectiveRole/Premium, pagination, findUserById, categories/statuses
├── routes/
│   ├── users.js      # GET /api/me, PATCH /api/me/profile, GET /api/me/premium
│   ├── upload.js     # POST /api/upload/image (ImgBB)
│   ├── products.js   # public listing, vendor CRUD, admin approval endpoints
│   ├── orders.js     # customer orders + vendor incoming-order management
│   ├── payments.js   # Stripe Checkout session creation + verify-payment (no webhooks)
│   └── admin.js      # stats, all users/vendors/customers, all orders, payment records
├── .env.example      # required server variables (placeholders only)
└── package.json
```

## Prerequisites

- Node.js 18 or newer (global `fetch`/`FormData` are used for ImgBB)
- npm
- A MongoDB database (see “MongoDB configuration” below)

## Installation & local development

```bash
npm install
cp .env.example .env   # then fill in your own values (never commit .env)
npm run dev            # nodemon index.js — http://localhost:8000
# or: npm start        # node index.js
```

## Environment variables

Required server variables (see `.env.example` for placeholders):

| Variable | Purpose |
|---|---|
| `MONGODB_URI` | MongoDB connection string |
| `MONGODB_DB` | Database name — set explicitly to `pizzahub` (code falls back to `assignment8` if unset, for legacy compatibility) |
| `BETTER_AUTH_SECRET` | Better Auth signing secret |
| `BETTER_AUTH_URL` | Public base URL of this server (auth base URL, JWT issuer/audience) |
| `CLIENT_URL` | Public origin of the Next.js client (CORS, trusted origins, Stripe success/cancel URLs) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth credentials |
| `STRIPE_SECRET_KEY` | Stripe secret key (server-side only) |
| `STRIPE_PRICE_ID` | One-time Vendor Premium Price ID (falls back in code to the project’s configured price) |
| `IMGBB_API_KEY` | ImgBB API key (server-side only) |
| `PORT` | Listen port (default 8000) |
| `NODE_ENV` | Set to `production` when deployed (enables `Secure; SameSite=None` auth cookies) |

Never expose `STRIPE_SECRET_KEY` or `IMGBB_API_KEY` to the frontend.

## Authentication & authorization

- **Better Auth** is mounted on Express at `ALL /api/auth/*` via `toNodeHandler(auth)` before `express.json()` (`index.js:30`). Email/password and Google social sign-in are enabled (Google account linking to trusted provider `google`); email verification is currently disabled in config.
- The Better Auth `user` model carries two extra fields: `role` (`customer` default) and `premium` (boolean, default `false`, `input: false` — clients can never set it). Database hooks force any requested role other than `customer`/`vendor` to `customer` (so `admin` can never be self-assigned at signup, including via Google which defaults to customer) and strip role/premium from generic profile updates (`auth.js:50–91`).
- `verifyToken` resolves the Better Auth session, then loads the **fresh user document from MongoDB**; `requireRole(...)` and `requirePremium` enforce authorization from that database record on every protected route (`middleware.js`). Frontend-sent role/premium/status/price values are never trusted.
- A signed-in non-admin user may switch **customer ↔ vendor** through `PATCH /api/me/profile` (explicit action; admins are excluded). Admin is granted only by manually setting `role: "admin"` on the user document in MongoDB.

### Permissions summary

| Action | Customer | Vendor | Admin |
|---|---|---|---|
| Place/view own orders | ✓ | — | — |
| Create products | — | Premium required | — |
| Edit/delete products | — | own only | delete any |
| Accept/cancel/complete orders | cancel own pending | own incoming only | view all |
| Approve/reject products | — | — | ✓ |
| Users/stats/payments | — | — | ✓ |

## API routes

All routes actually implemented in `routes/` (auth handler and health check in `index.js`):

**Health / root**
- `GET /` — plain-text service banner
- `GET /api/health` — `{ success: true, message: "ok" }`

**Authentication**
- `ALL /api/auth/*` — Better Auth endpoints (email/password, Google OAuth, session, JWT plugin)

**Users & profile** (`routes/users.js`)
- `GET /api/me` — fresh authenticated user (role/premium from MongoDB)
- `PATCH /api/me/profile` — update name/image; customer↔vendor switch (never admin/premium)
- `GET /api/me/premium` — premium status + own payment history

**Image upload** (`routes/upload.js`)
- `POST /api/upload/image` — multipart `image` field; JPG/PNG/WebP/GIF, max 5 MB; uploads to ImgBB server-side and returns `{ url, displayUrl, thumb }`. Intentionally reachable before signup (profile photo at registration); strict type/size validation applies.

**Products** (`routes/products.js`)
- `GET /api/products/public` — approved products only, with `search`, `category`, `minPrice`/`maxPrice`, `sort` (`newest|price-asc|price-desc`), `page`/`limit`
- `GET /api/products/:id` — single approved product
- `GET /api/products/detail/:id` — owner/admin view incl. pending/rejected (authenticated)
- `POST /api/products` — vendor + Premium only; new products are forced to `status:"pending"`
- `GET /api/products/mine` — vendor’s own products
- `PATCH /api/products/:id` — owner only; meaningful edits to an approved product reset it to `pending`
- `DELETE /api/products/:id` — owner or admin
- `GET /api/admin/products` — admin list (optional `status`/`search`)
- `PATCH /api/admin/products/:id/status` — admin approve/reject (`approved`/`rejected`)

**Orders** (`routes/orders.js`)
- `POST /api/orders` — customer only; price/total computed server-side from the approved product; stored as Cash on Delivery (demo), `paymentStatus:"unpaid-demo"`
- `GET /api/orders/my` — customer’s own orders (optional `status` filter)
- `PATCH /api/orders/my/:id/cancel` — customer cancels own *pending* order
- `GET /api/orders/incoming` — vendor’s incoming orders (optional `status` filter)
- `PATCH /api/orders/incoming/:id` — vendor accepts/cancels/completes own orders (`pending→accepted|cancelled`, `accepted→completed|cancelled`; invalid transitions return 409)

**Stripe / Premium payments** (`routes/payments.js`) — **no webhooks are used anywhere**
- `POST /api/stripe/create-checkout-session` — vendor only, rejects already-Premium vendors (409); creates a one-time (`mode:"payment"`) Checkout Session for `STRIPE_PRICE_ID` × quantity 1 with `customer_email` pre-filled from the authenticated account, `client_reference_id` = user id, and metadata `{userId, email, purpose:"vendor_premium"}`
- `POST /api/stripe/verify-payment` — the frontend sends the Checkout `session_id` after redirect; the server independently retrieves the session from Stripe and verifies ownership, `mode`, `payment_status==="paid"`, exact price ID, quantity 1, one-time price type, and amount/currency before setting `premium:true` on the Better Auth user document and recording the payment. Idempotent: a unique index on `stripeSessionId` prevents duplicate payment records on retries.
- `GET /api/stripe/payment-status` — vendor’s premium flag + payment history

Local configuration uses **test-mode keys** (`sk_test_…`). For the assignment demo, the deployed application can also use Stripe test-mode keys with a matching test-mode Price ID (`STRIPE_SECRET_KEY` / `STRIPE_PRICE_ID`, set only in the host environment). Live-mode keys and a live-mode Price ID are only required when accepting real payments — never commit real keys (or any keys) to the repository.

**Admin** (`routes/admin.js`, all admin-only)
- `GET /api/admin/stats` — totals: users/vendors/customers/admins, premium vendors, products by status, orders by status, payment count/revenue
- `GET /api/admin/users` (search, role, premium filters, pagination), `GET /api/admin/vendors`, `GET /api/admin/customers`, `GET /api/admin/users/:id` (detail + counts; passwords/tokens are never exposed — responses use a sanitized user view)
- `GET /api/admin/orders` — all orders (status/search filters, pagination)
- `GET /api/admin/payments` — Premium payment records incl. premium-active flag (read-only)

All API responses use the shape `{ success: boolean, message?: string, ... }`.

## MongoDB configuration & database isolation

- One shared `MongoClient` singleton (`db.js`) serves both the Better Auth MongoDB adapter and all API routes; `connectDb()` caches a single connection promise and the client is never closed per-request. Startup ensures indexes (unique `payments.stripeSessionId`; product/order lookups; user email; legacy joins).
- The database name comes from `MONGODB_DB` — **set it explicitly to `pizzahub`** in every environment. (The code default `assignment8` exists only for the legacy project on the same cluster; an unset value would target that other database.)
- Collections: Better Auth (`user`, `session`, `account`, `verification`, `jwks`) plus `products`, `orders`, and `payments`.
- The `user` document additionally stores `photoURL`, `role`, `premium`, `premiumActivatedAt`, `premiumStripeSessionId`, `premiumPaymentIntentId`. Users created before these fields existed are treated as `customer` / non-Premium by the backend’s effective-value helpers.

## Products, orders & payments — workflow notes

- **Approval workflow:** vendor creates (Premium required) → `pending` → admin approves/rejects → only `approved` items are listed publicly or orderable. Client-sent `status`, vendor identity, price, and totals are never trusted; server snapshots product/vendor/customer data onto orders.
- **Orders** are Cash on Delivery (demo): no real payment is processed for food orders, and order/payment status is stored explicitly as demo/unpaid.
- **Premium activation** only ever happens in `verify-payment` after independent Stripe retrieval — never from the frontend, never via webhook. Receipt emails are a Stripe Dashboard setting (Checkout already carries the vendor’s email via `customer_email`).

## Production configuration notes

- This backend is deployed on Render at https://pizzahub-server-qvgk.onrender.com (repository: https://github.com/alfojan/pizzahub-server) as a long-lived Node **Web Service** (`npm start`); the single-client pooling in `db.js` assumes a persistent server rather than per-request serverless invocations.
- The deployed client is https://pizzahub-client-gray.vercel.app/ — set `CLIENT_URL` to that origin and `BETTER_AUTH_URL` to this service’s production URL in the host environment.
- Set `NODE_ENV=production` (auth cookies become `Secure; SameSite=None`) and real `BETTER_AUTH_URL`/`CLIENT_URL` values in the host environment. For Stripe, test-mode keys with a matching test-mode Price ID are sufficient for the assignment demo; use live-mode keys and a live-mode Price ID only when accepting real payments, and never commit keys to the repository.
- Google OAuth redirect URI must be `{BETTER_AUTH_URL}/api/auth/callback/google` — for this deployment: `https://pizzahub-server-qvgk.onrender.com/api/auth/callback/google` (register it in the Google Cloud Console).
- CORS and Better Auth `trustedOrigins` allow only `CLIENT_URL` (plus `http://localhost:3000` for local dev); deployed origins must be added via `CLIENT_URL`.
- Health-check the deployment with `GET /api/health`.
- Create the first admin by manually updating that user’s document in MongoDB: `db.user.updateOne({ email: "you@example.com" }, { $set: { role: "admin" } })` in the `pizzahub` database, then have them refresh/re-login.

## Security & deployment notes

- Keep all secrets in the server `.env` only; `.env` files are gitignored in both repos and must stay untracked. Never prefix server secrets with `NEXT_PUBLIC_`.
- Role/Premium checks read the fresh MongoDB user on every protected request; ownership is verified before every product/order mutation (no cross-vendor/customer access).
- Current known limitations to be aware of: email verification is disabled in Better Auth config, there is no rate limiting, and the image-upload endpoint is reachable pre-signup by design (profile photos) with strict type/size validation. Review these before public production exposure.
