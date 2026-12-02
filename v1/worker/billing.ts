import type { Database } from "./join-email.ts";
import type { RuntimeMode } from "./runtime-mode.ts";
import {
  buildSessionCookieForHost,
  signSessionToken,
  type MagicLinkEnv,
  type SendEmailPayload,
} from "./auth.ts";
import { getOrCreateUserProfile, recordUserLogin, updateUserProfile } from "./user.ts";

export const ANNUAL_MEMBERSHIP_DAYS = 365;
export const ANNUAL_MEMBERSHIP_SECONDS = ANNUAL_MEMBERSHIP_DAYS * 86_400;
export const ANNUAL_MEMBERSHIP_AMOUNT_CENTS = 100_000;
export const ANNUAL_MEMBERSHIP_PLAN = "annual_1000";
const MEMBER_SESSION_TTL_SEC = 86_400; // 24 hours (matches auth.ts)
const WEBHOOK_TOLERANCE_SEC = 300; // 5 minutes
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface BillingEnv extends MagicLinkEnv {
  SIGNUP_LIMIT?: { limit(input: { key: string }): Promise<{ success: boolean }> };
  STRIPE_SECRET_KEY?: string;
  STRIPE_PRICE_ID?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_TEST_SECRET_KEY?: string;
  STRIPE_TEST_PRICE_ID?: string;
  STRIPE_TEST_WEBHOOK_SECRET?: string;
  LIVE_ORIGIN?: string;
  PREVIEW_ORIGINS?: string;
}

export interface MemberToolCatalogItem {
  slug: string;
  label: string;
  category: "Database" | "Tool";
  status: "coming_soon";
  description: string;
}

export const MEMBER_TOOLS_CATALOG: readonly MemberToolCatalogItem[] = [
  {
    slug: "supply-chain",
    label: "Supply Chain",
    category: "Database",
    status: "coming_soon",
    description: "Directory of 200+ U.S. robotics and tooling suppliers across component families, lead times, and sourcing status.",
  },
  {
    slug: "render",
    label: "Render",
    category: "Tool",
    status: "coming_soon",
    description: "Shared 3D CAD, scene, and cloud rendering workspace for modular robot components and container workcells.",
  },
  {
    slug: "video",
    label: "Video",
    category: "Tool",
    status: "coming_soon",
    description: "Studio motion renders and technical walkthrough clips for modular joints, end-of-arm tooling, and assemblies.",
  },
  {
    slug: "assembler",
    label: "Assembler",
    category: "Database",
    status: "coming_soon",
    description: "Open bills of materials, modular mechanical/electrical specs, wiring schematics, and system-integration guides.",
  },
  {
    slug: "map",
    label: "Map",
    category: "Database",
    status: "coming_soon",
    description: "National and state map of domestic robot builders, precision machine shops, SI firms, and training sites.",
  },
  {
    slug: "contracts",
    label: "Contracts",
    category: "Database",
    status: "coming_soon",
    description: "Active federal, defense, and commercial market solicitations, SBIR/STTR topics, RFIs, and teaming leads.",
  },
  {
    slug: "policy",
    label: "Policy",
    category: "Database",
    status: "coming_soon",
    description: "National and state robotics policy briefs, Section 232 filings, domestic testbed grants, standards, and permitting.",
  },
  {
    slug: "workforce",
    label: "Workforce",
    category: "Database",
    status: "coming_soon",
    description: "Registered robotics technician and SI apprenticeship templates, 288-hour college pathways, and shop checklists.",
  },
  {
    slug: "mesh",
    label: "Mesh",
    category: "Database",
    status: "coming_soon",
    description: "Shared testbed network for calibration datasets, validation benchmarks, and shop-floor uptime records.",
  },
] as const;

export interface MemberSubscriptionRow {
  email: string;
  status: string;
  plan: string;
  amount_cents: number;
  currency: string;
  stripe_checkout_session_id: string;
  stripe_customer_id: string;
  stripe_payment_intent_id: string;
  building: string;
  role: string;
  started_at: number;
  expires_at: number;
  created_at: string;
  updated_at: string;
}

export interface MemberSubscriptionView {
  email: string;
  status: "active" | "expired" | "revoked";
  active: boolean;
  expired: boolean;
  plan: string;
  amount_cents: number;
  currency: string;
  started_at: number;
  expires_at: number;
  started_at_iso: string;
  expires_at_iso: string;
  days_remaining: number;
  building: string;
  role: string;
  checkout_url: string;
}

export interface StripeCheckoutSessionPayload {
  id: string;
  url?: string | null;
  status?: string | null;
  payment_status?: string | null;
  amount_total?: number | null;
  currency?: string | null;
  customer?: string | { id?: string } | null;
  payment_intent?: string | { id?: string } | null;
  customer_email?: string | null;
  customer_details?: { email?: string | null; name?: string | null } | null;
  metadata?: Record<string, string> | null;
}

const memberSubscriptionsSchema = `CREATE TABLE IF NOT EXISTS member_subscriptions (
  email TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'annual_1000',
  amount_cents INTEGER NOT NULL DEFAULT 100000,
  currency TEXT NOT NULL DEFAULT 'usd',
  stripe_checkout_session_id TEXT NOT NULL DEFAULT '',
  stripe_customer_id TEXT NOT NULL DEFAULT '',
  stripe_payment_intent_id TEXT NOT NULL DEFAULT '',
  building TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

const billingSessionsSchema = `CREATE TABLE IF NOT EXISTS billing_sessions_processed (
  session_id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  processed_at TEXT NOT NULL
)`;

const billingTablesReady = new WeakMap<Database, Promise<unknown>>();

export async function ensureBillingTables(db: Database): Promise<void> {
  if (!billingTablesReady.has(db)) {
    billingTablesReady.set(
      db,
      db
        .batch([db.prepare(memberSubscriptionsSchema), db.prepare(billingSessionsSchema)])
        .catch((err) => {
          billingTablesReady.delete(db);
          throw err;
        }),
    );
  }
  await billingTablesReady.get(db);
}

function billingJson(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function billingHtml(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    },
  });
}

function escHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] ?? ch));
}

function toSubscriptionView(row: MemberSubscriptionRow, nowSec: number): MemberSubscriptionView {
  const revoked = row.status === "revoked";
  const active = !revoked && row.status === "active" && row.expires_at > nowSec;
  const expired = !revoked && !active;
  const remainingSec = Math.max(0, row.expires_at - nowSec);
  const daysRemaining = active ? Math.max(1, Math.ceil(remainingSec / 86_400)) : 0;
  return {
    email: row.email,
    status: revoked ? "revoked" : active ? "active" : "expired",
    active,
    expired,
    plan: row.plan || ANNUAL_MEMBERSHIP_PLAN,
    amount_cents: row.amount_cents || ANNUAL_MEMBERSHIP_AMOUNT_CENTS,
    currency: row.currency || "usd",
    started_at: row.started_at,
    expires_at: row.expires_at,
    started_at_iso: new Date(row.started_at * 1000).toISOString(),
    expires_at_iso: new Date(row.expires_at * 1000).toISOString(),
    days_remaining: daysRemaining,
    building: row.building || "",
    role: row.role || "",
    checkout_url: "/checkout",
  };
}

export async function getMemberSubscription(
  db: Database,
  rawEmail: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<MemberSubscriptionView | null> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return null;
  await ensureBillingTables(db);
  const row = await db
    .prepare(
      `SELECT email, status, plan, amount_cents, currency, stripe_checkout_session_id,
              stripe_customer_id, stripe_payment_intent_id, building, role,
              started_at, expires_at, created_at, updated_at
       FROM member_subscriptions WHERE email = ?`,
    )
    .bind(email)
    .first<MemberSubscriptionRow>();
  if (!row) return null;
  return toSubscriptionView(row, nowSec);
}

export async function hasActiveMemberSubscription(
  db: Database,
  rawEmail: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const sub = await getMemberSubscription(db, rawEmail, nowSec);
  return Boolean(sub?.active);
}

export function resolveStripeConfig(
  env: BillingEnv,
  runtimeMode: RuntimeMode = "main",
): { secretKey: string; priceId: string; webhookSecret: string; mode: "live" | "test" } | null {
  if (runtimeMode === "test") {
    const testKey = (env.STRIPE_TEST_SECRET_KEY || "").trim();
    const testPrice = (env.STRIPE_TEST_PRICE_ID || "").trim();
    if (testKey && testPrice) {
      return {
        secretKey: testKey,
        priceId: testPrice,
        webhookSecret: (env.STRIPE_TEST_WEBHOOK_SECRET || env.STRIPE_WEBHOOK_SECRET || "").trim(),
        mode: "test",
      };
    }
  }
  const secretKey = (env.STRIPE_SECRET_KEY || "").trim();
  const priceId = (env.STRIPE_PRICE_ID || "").trim();
  if (!secretKey || !priceId) return null;
  return {
    secretKey,
    priceId,
    webhookSecret: (env.STRIPE_WEBHOOK_SECRET || "").trim(),
    mode: secretKey.startsWith("sk_live_") ? "live" : "test",
  };
}

export function isStripeConfigured(env: BillingEnv, runtimeMode: RuntimeMode = "main"): boolean {
  return resolveStripeConfig(env, runtimeMode) !== null;
}

export async function createAnnualCheckoutSession(
  env: BillingEnv,
  input: {
    origin: string;
    email?: string;
    building?: string;
    role?: string;
  },
  runtimeMode: RuntimeMode = "main",
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true; id: string; url: string; mode: "live" | "test" } | { ok: false; error: string; status: number }> {
  const cfg = resolveStripeConfig(env, runtimeMode);
  if (!cfg) {
    return { ok: false, error: "Stripe checkout is not configured yet.", status: 503 };
  }

  const origin = input.origin.replace(/\/+$/, "");
  const params = new URLSearchParams();
  params.set("mode", "payment");
  params.set("line_items[0][price]", cfg.priceId);
  params.set("line_items[0][quantity]", "1");
  params.set("customer_creation", "always");
  params.set("allow_promotion_codes", "true");
  params.set("success_url", `${origin}/api/billing/checkout/success?session_id={CHECKOUT_SESSION_ID}`);
  params.set("cancel_url", `${origin}/#join`);
  params.set("metadata[site]", "buildrobots.us");
  params.set("metadata[plan]", ANNUAL_MEMBERSHIP_PLAN);
  params.set("metadata[duration_days]", String(ANNUAL_MEMBERSHIP_DAYS));

  const cleanEmail = (input.email || "").trim().toLowerCase();
  if (cleanEmail && EMAIL_RE.test(cleanEmail)) {
    params.set("customer_email", cleanEmail);
    params.set("metadata[email]", cleanEmail);
  }
  const cleanBuilding = (input.building || "").trim().slice(0, 200);
  if (cleanBuilding) {
    params.set("metadata[building]", cleanBuilding);
  }
  const cleanRole = (input.role || "").trim().slice(0, 80);
  if (cleanRole) {
    params.set("metadata[role]", cleanRole);
  }

  let res: Response;
  try {
    res = await fetchFn("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });
  } catch {
    return { ok: false, error: "Unable to reach Stripe Checkout. Please try again.", status: 502 };
  }

  const data = (await res.json().catch(() => null)) as { id?: string; url?: string; error?: { message?: string } } | null;
  if (!res.ok || !data?.id || !data?.url) {
    return {
      ok: false,
      error: data?.error?.message || `Stripe checkout creation failed (HTTP ${res.status}).`,
      status: res.status >= 400 && res.status < 500 ? res.status : 502,
    };
  }

  return { ok: true, id: data.id, url: data.url, mode: cfg.mode };
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyStripeWebhookSignature(
  payload: string,
  sigHeader: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!payload || !sigHeader || !secret) return false;
  let timestamp = 0;
  const signatures: string[] = [];
  for (const part of sigHeader.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") {
      const parsed = Number(v);
      if (Number.isFinite(parsed) && parsed > 0) timestamp = Math.floor(parsed);
    } else if (k === "v1" && /^[a-f0-9]{64}$/i.test(v)) {
      signatures.push(v.toLowerCase());
    }
  }
  if (!timestamp || signatures.length === 0) return false;
  if (Math.abs(nowSec - timestamp) > WEBHOOK_TOLERANCE_SEC) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signedPayload = `${timestamp}.${payload}`;
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signedPayload));
  const expectedHex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
  return signatures.some((sig) => timingSafeEqualHex(sig, expectedHex));
}

function extractStripeId(value: string | { id?: string } | null | undefined): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  return typeof value.id === "string" ? value.id : "";
}

export async function activateMembershipFromStripeSession(
  env: BillingEnv,
  session: StripeCheckoutSessionPayload,
  request?: Request,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ ok: true; subscription: MemberSubscriptionView; newlyActivated: boolean } | { ok: false; error: string }> {
  if (!session?.id) return { ok: false, error: "Missing Stripe session id." };
  if (session.payment_status !== "paid") {
    return { ok: false, error: `Checkout session is not paid (status=${session.payment_status || "unknown"}).` };
  }
  const rawEmail =
    session.customer_details?.email ||
    session.customer_email ||
    session.metadata?.email ||
    "";
  const email = rawEmail.trim().toLowerCase();
  if (!email || !EMAIL_RE.test(email)) {
    return { ok: false, error: "No valid customer email found on Stripe Checkout session." };
  }

  await ensureBillingTables(env.SIGNUPS);
  const nowIso = new Date(nowSec * 1000).toISOString();
  const amountCents =
    typeof session.amount_total === "number" && session.amount_total > 0
      ? Math.round(session.amount_total)
      : ANNUAL_MEMBERSHIP_AMOUNT_CENTS;
  const currency = (session.currency || "usd").toLowerCase();
  const customerId = extractStripeId(session.customer);
  const paymentIntentId = extractStripeId(session.payment_intent);
  const building = (session.metadata?.building || "").trim().slice(0, 200);
  const role = (session.metadata?.role || "").trim().slice(0, 80);
  const customerName = (session.customer_details?.name || "").trim().slice(0, 80);

  // Idempotency check: never double-extend if both browser return and webhook process the same Checkout Session.
  const already = await env.SIGNUPS
    .prepare("SELECT session_id FROM billing_sessions_processed WHERE session_id = ?")
    .bind(session.id)
    .first<{ session_id: string }>();

  if (already) {
    const existing = await getMemberSubscription(env.SIGNUPS, email, nowSec);
    if (existing) {
      return { ok: true, subscription: existing, newlyActivated: false };
    }
  }

  const prev = await env.SIGNUPS
    .prepare("SELECT started_at, expires_at, created_at FROM member_subscriptions WHERE email = ?")
    .bind(email)
    .first<{ started_at: number; expires_at: number; created_at: string }>();

  const baseStart = prev && prev.expires_at > nowSec ? prev.expires_at : nowSec;
  const startedAt = prev && prev.expires_at > nowSec ? prev.started_at : nowSec;
  const expiresAt = baseStart + ANNUAL_MEMBERSHIP_SECONDS;
  const createdAt = prev?.created_at || nowIso;

  await env.SIGNUPS.batch([
    env.SIGNUPS
      .prepare(
        `INSERT OR IGNORE INTO billing_sessions_processed (session_id, email, amount_cents, processed_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(session.id, email, amountCents, nowIso),
    env.SIGNUPS
      .prepare(
        `INSERT INTO member_subscriptions (
           email, status, plan, amount_cents, currency,
           stripe_checkout_session_id, stripe_customer_id, stripe_payment_intent_id,
           building, role, started_at, expires_at, created_at, updated_at
         ) VALUES (?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET
           status = 'active',
           plan = excluded.plan,
           amount_cents = excluded.amount_cents,
           currency = excluded.currency,
           stripe_checkout_session_id = excluded.stripe_checkout_session_id,
           stripe_customer_id = CASE WHEN excluded.stripe_customer_id <> '' THEN excluded.stripe_customer_id ELSE member_subscriptions.stripe_customer_id END,
           stripe_payment_intent_id = CASE WHEN excluded.stripe_payment_intent_id <> '' THEN excluded.stripe_payment_intent_id ELSE member_subscriptions.stripe_payment_intent_id END,
           building = CASE WHEN excluded.building <> '' THEN excluded.building ELSE member_subscriptions.building END,
           role = CASE WHEN excluded.role <> '' THEN excluded.role ELSE member_subscriptions.role END,
           started_at = excluded.started_at,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
      )
      .bind(
        email,
        ANNUAL_MEMBERSHIP_PLAN,
        amountCents,
        currency,
        session.id,
        customerId,
        paymentIntentId,
        building,
        role,
        startedAt,
        expiresAt,
        createdAt,
        nowIso,
      ),
  ]);

  // Seed user profile with name/role/focus if blank.
  if (request) {
    try {
      const existingProfile = await getOrCreateUserProfile(env.SIGNUPS, email, request);
      const patch: Record<string, unknown> = {};
      if (!existingProfile.display_name && customerName) patch.display_name = customerName;
      if (!existingProfile.role && role) patch.role = role;
      if (!existingProfile.bio && building) patch.bio = building;
      if (Object.keys(patch).length > 0) {
        await updateUserProfile(env.SIGNUPS, email, request, patch);
      }
    } catch {
      // Non-fatal; profile can be created on first /user/ visit.
    }
  }

  const sub = (await getMemberSubscription(env.SIGNUPS, email, nowSec))!;

  // Best-effort welcome confirmation email with 1-year expiry date and direct /user/ link.
  if (env.SEND_EMAIL) {
    const fromAddr = (env.MAGIC_LINK_FROM || "login@buildrobots.us").trim();
    const origin = (env.LIVE_ORIGIN || "https://buildrobots.us").replace(/\/+$/, "");
    const expiresLabel = new Date(sub.expires_at * 1000).toISOString().slice(0, 10);
    const payload: SendEmailPayload = {
      from: { email: fromAddr, name: "Build Robots" },
      to: email,
      subject: "Welcome to Build Robots — 1-Year Membership Active",
      text: [
        "Welcome to Build Robots.",
        "",
        "Your $1,000 annual membership payment is confirmed and your account is active for 1 year.",
        `Valid through: ${expiresLabel}`,
        "",
        `Open your account page: ${origin}/user/`,
        `Sign in anytime via magic link: ${origin}/login?next=%2Fuser%2F`,
        "",
        "All shared databases and tools (Supply Chain, Render, Video, Assembler, Map, Contracts, Policy, Workforce, and Mesh) are listed on your account page as Coming soon while we onboard founding members.",
      ].join("\n"),
    };
    try {
      await env.SEND_EMAIL.send(payload);
    } catch {
      // Never block activation on welcome email delivery.
    }
  }

  return { ok: true, subscription: sub, newlyActivated: true };
}

function isAllowedBillingOrigin(request: Request, env: BillingEnv): boolean {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  if (origin === url.origin) return true;
  if (env.PREVIEW_ORIGINS?.split(",").map((s) => s.trim()).includes(origin)) return true;
  if (["127.0.0.1", "localhost"].includes(url.hostname)) {
    try {
      return ["127.0.0.1", "localhost"].includes(new URL(origin).hostname);
    } catch {
      return false;
    }
  }
  return false;
}

export async function handleBillingRoute(
  request: Request,
  env: BillingEnv,
  runtimeMode: RuntimeMode = "main",
  fetchFn: typeof fetch = fetch,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  // Direct link to start $1,000 Stripe Checkout: GET /checkout or /join/checkout
  if ((path === "/checkout" || path === "/checkout/" || path === "/join/checkout") && request.method === "GET") {
    const email = (url.searchParams.get("email") || "").trim().toLowerCase();
    const role = (url.searchParams.get("role") || "").trim();
    const building = (url.searchParams.get("building") || "").trim();
    const created = await createAnnualCheckoutSession(
      env,
      { origin: url.origin, email, role, building },
      runtimeMode,
      fetchFn,
    );
    if (!created.ok) {
      return billingHtml(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Checkout Unavailable · Build Robots</title></head><body style="font-family:system-ui,sans-serif;padding:40px;max-width:520px;margin:0 auto"><h1>Checkout unavailable</h1><p>${escHtml(created.error)}</p><p><a href="/#join">Return to Build Robots</a></p></body></html>`,
        created.status,
      );
    }
    return new Response(null, {
      status: 303,
      headers: {
        Location: created.url,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // Programmatic Checkout Session creation: POST /api/billing/checkout
  if (path === "/api/billing/checkout") {
    if (request.method !== "POST") return billingJson({ error: "Use POST." }, 405);
    if (!isAllowedBillingOrigin(request, env)) {
      return billingJson({ error: "Please start checkout from this website." }, 403);
    }
    if (env.SIGNUP_LIMIT) {
      const ip = request.headers.get("CF-Connecting-IP") || "local-preview";
      if (!(await env.SIGNUP_LIMIT.limit({ key: `billing-checkout:${ip}` })).success) {
        return billingJson({ error: "Too many checkout attempts. Please wait a minute." }, 429);
      }
    }
    const payload = (await request.json().catch(() => ({}))) as {
      email?: string;
      building?: string;
      role?: string;
    };
    const created = await createAnnualCheckoutSession(
      env,
      {
        origin: url.origin,
        email: typeof payload.email === "string" ? payload.email : "",
        building: typeof payload.building === "string" ? payload.building : "",
        role: typeof payload.role === "string" ? payload.role : "",
      },
      runtimeMode,
      fetchFn,
    );
    if (!created.ok) return billingJson({ ok: false, error: created.error }, created.status);
    return billingJson({ ok: true, id: created.id, url: created.url, mode: created.mode });
  }

  // Stripe Checkout return handler: verifies session directly with Stripe, activates 1-year access, sets session cookie, redirects to /user/?welcome=1
  if (path === "/api/billing/checkout/success" && request.method === "GET") {
    const sessionId = (url.searchParams.get("session_id") || "").trim();
    if (!sessionId || !/^cs_(?:live|test)_[a-zA-Z0-9]+$/.test(sessionId)) {
      return billingHtml(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Invalid Checkout Session · Build Robots</title></head><body style="font-family:system-ui,sans-serif;padding:40px;max-width:520px;margin:0 auto"><h1>Invalid checkout session</h1><p>We could not verify this Stripe checkout session.</p><p><a href="/#join">Return to Build Robots</a></p></body></html>`,
        400,
      );
    }

    // Choose matching live/test Stripe key based on session prefix so test checkouts verify cleanly.
    const effectiveMode: RuntimeMode = sessionId.startsWith("cs_test_") ? "test" : runtimeMode;
    const cfg = resolveStripeConfig(env, effectiveMode);
    if (!cfg) {
      return billingHtml(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Checkout Unavailable · Build Robots</title></head><body style="font-family:system-ui,sans-serif;padding:40px;max-width:520px;margin:0 auto"><h1>Billing configuration missing</h1><p><a href="/#join">Return to Build Robots</a></p></body></html>`,
        503,
      );
    }

    let stripeRes: Response;
    try {
      stripeRes = await fetchFn(
        `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${cfg.secretKey}` },
        },
      );
    } catch {
      return billingHtml(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Verification Delayed · Build Robots</title></head><body style="font-family:system-ui,sans-serif;padding:40px;max-width:520px;margin:0 auto"><h1>Could not reach Stripe</h1><p>Please refresh this page in a few seconds, or sign in at <a href="/login?next=%2Fuser%2F">/login</a>.</p></body></html>`,
        502,
      );
    }

    const sessionData = (await stripeRes.json().catch(() => null)) as StripeCheckoutSessionPayload | null;
    if (!stripeRes.ok || !sessionData) {
      return billingHtml(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Verification Error · Build Robots</title></head><body style="font-family:system-ui,sans-serif;padding:40px;max-width:520px;margin:0 auto"><h1>Session not found</h1><p>Please sign in at <a href="/login?next=%2Fuser%2F">/login</a> or contact support.</p></body></html>`,
        400,
      );
    }

    const activated = await activateMembershipFromStripeSession(env, sessionData, request);
    if (!activated.ok) {
      return billingHtml(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Payment Pending · Build Robots</title></head><body style="font-family:system-ui,sans-serif;padding:40px;max-width:520px;margin:0 auto"><h1>Payment not yet completed</h1><p>${escHtml(activated.error)}</p><p><a href="/#join">Return to Build Robots</a></p></body></html>`,
        402,
      );
    }

    const headers = new Headers({
      Location: "/user/?welcome=1",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });

    const signingKey = (env.SESSION_SIGNING_KEY || "").trim();
    if (signingKey.length >= 16) {
      const nowSec = Math.floor(Date.now() / 1000);
      const token = await signSessionToken(
        {
          sub: activated.subscription.email,
          host: url.hostname.toLowerCase(),
          iat: nowSec,
          exp: nowSec + MEMBER_SESSION_TTL_SEC,
        },
        signingKey,
      );
      headers.append(
        "Set-Cookie",
        buildSessionCookieForHost(token, MEMBER_SESSION_TTL_SEC, url.protocol === "https:", url.hostname.toLowerCase()),
      );
      await recordUserLogin(env.SIGNUPS, activated.subscription.email, request).catch(() => {});
    }

    return new Response(null, { status: 303, headers });
  }

  // Stripe Webhook receiver: POST /api/billing/webhook
  if (path === "/api/billing/webhook") {
    if (request.method !== "POST") return billingJson({ error: "Use POST." }, 405);
    const rawBody = await request.text();
    const sigHeader = request.headers.get("Stripe-Signature") || "";
    const cfg = resolveStripeConfig(env, runtimeMode);
    const webhookSecret = cfg?.webhookSecret || (env.STRIPE_WEBHOOK_SECRET || "").trim();
    if (!webhookSecret) {
      return billingJson({ error: "Stripe webhook secret not configured." }, 503);
    }

    const valid = await verifyStripeWebhookSignature(rawBody, sigHeader, webhookSecret);
    if (!valid) {
      return billingJson({ error: "Invalid Stripe signature." }, 400);
    }

    let event: { type?: string; data?: { object?: StripeCheckoutSessionPayload } };
    try {
      event = JSON.parse(rawBody) as { type?: string; data?: { object?: StripeCheckoutSessionPayload } };
    } catch {
      return billingJson({ error: "Invalid JSON payload." }, 400);
    }

    if (
      (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") &&
      event.data?.object
    ) {
      const obj = event.data.object;
      if (obj.payment_status === "paid") {
        const res = await activateMembershipFromStripeSession(env, obj);
        if (!res.ok) return billingJson({ ok: false, error: res.error }, 400);
        return billingJson({
          ok: true,
          activated: true,
          newly_activated: res.newlyActivated,
          email: res.subscription.email,
          expires_at: res.subscription.expires_at_iso,
        });
      }
    }

    return billingJson({ ok: true, ignored: true, type: event.type || "" });
  }

  return null;
}
