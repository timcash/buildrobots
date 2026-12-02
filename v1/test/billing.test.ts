import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  ANNUAL_MEMBERSHIP_SECONDS,
  MEMBER_TOOLS_CATALOG,
  activateMembershipFromStripeSession,
  getMemberSubscription,
  handleBillingRoute,
  verifyStripeWebhookSignature,
  type BillingEnv,
} from "../worker/billing.ts";
import { isEmailAllowedForHostAsync } from "../worker/auth.ts";
import worker, { handleUserApi, type Env } from "../worker/index.ts";
import type { Database } from "../worker/join-email.ts";

type Prepared = ReturnType<Database["prepare"]>;

function makeD1(sqlite: DatabaseSync): Database {
  const prep = (sql: string): Prepared => {
    let args: unknown[] = [];
    const stmt: Prepared = {
      bind(...values: unknown[]) {
        args = values;
        return stmt;
      },
      async run() {
        return sqlite.prepare(sql).run(...(args as never[]));
      },
      async first<T>() {
        return (sqlite.prepare(sql).get(...(args as never[])) as T | undefined) ?? null;
      },
      async all<T>() {
        return { results: sqlite.prepare(sql).all(...(args as never[])) as T[] };
      },
    };
    return stmt;
  };
  return {
    prepare: prep,
    async batch(statements: Prepared[]) {
      const out = [];
      for (const s of statements) out.push(await s.run());
      return out;
    },
  };
}

async function signStripeHeader(payload: string, secret: string, timestamp: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${payload}`));
  const hex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${timestamp},v1=${hex}`;
}

test("Stripe webhook signature verification accepts valid signatures and rejects invalid or stale ones", async () => {
  const secret = "whsec_test_buildrobots_secret_12345";
  const payload = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
  const now = 1_750_000_000;
  const validSig = await signStripeHeader(payload, secret, now - 10);
  assert.equal(await verifyStripeWebhookSignature(payload, validSig, secret, now), true);

  // Tampered payload fails.
  assert.equal(await verifyStripeWebhookSignature(payload + " ", validSig, secret, now), false);
  // Stale timestamp (>5 min) fails.
  const staleSig = await signStripeHeader(payload, secret, now - 400);
  assert.equal(await verifyStripeWebhookSignature(payload, staleSig, secret, now), false);
});

test("Stripe $1,000 checkout activation grants 1-year /user/ access, is idempotent, lists all 9 tools as Coming soon, and expires after 1 year", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    const db = makeD1(sqlite);
    const sentEmails: Array<{ to: string | string[]; subject: string; text: string }> = [];
    const signingKey = "test-session-signing-key-at-least-32-chars-long";
    const webhookSecret = "whsec_unit_test_secret_987654321";

    const env: Env = {
      ASSETS: { async fetch() { return new Response("ok"); } },
      SIGNUPS: db,
      SIGNUP_LIMIT: { async limit() { return { success: true }; } },
      SESSION_SIGNING_KEY: signingKey,
      MAGIC_LINK_ALLOWLIST: JSON.stringify({ "buildrobots.us": ["timcash@gmail.com"] }),
      MAGIC_LINK_FROM: "login@buildrobots.us",
      LIVE_ORIGIN: "https://buildrobots.us",
      STRIPE_SECRET_KEY: "sk_live_fake_unit_test",
      STRIPE_PRICE_ID: "price_1000_annual",
      STRIPE_WEBHOOK_SECRET: webhookSecret,
      SEND_EMAIL: {
        async send(msg) {
          sentEmails.push({ to: msg.to, subject: msg.subject, text: msg.text });
        },
      },
    };

    const stripeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.stripe.com/v1/checkout/sessions" && init?.method === "POST") {
        const bodyText = String(init.body || "");
        assert.match(bodyText, /line_items%5B0%5D%5Bprice%5D=price_1000_annual/);
        assert.match(bodyText, /mode=payment/);
        return new Response(
          JSON.stringify({ id: "cs_live_unit12345", url: "https://checkout.stripe.com/c/pay/cs_live_unit12345" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://api.stripe.com/v1/checkout/sessions/cs_live_unit12345") {
        return new Response(
          JSON.stringify({
            id: "cs_live_unit12345",
            payment_status: "paid",
            amount_total: 100000,
            currency: "usd",
            customer: "cus_member_1",
            payment_intent: "pi_member_1",
            customer_details: { email: "founder@robotshop.us", name: "Alex Shop" },
            metadata: { building: "Modular servomotors", role: "builder" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    };

    // 1. GET /checkout redirects to Stripe Checkout for the $1,000 price.
    const checkoutRes = await handleBillingRoute(
      new Request("https://buildrobots.us/checkout?email=founder@robotshop.us"),
      env,
      "main",
      stripeFetch,
    );
    assert.ok(checkoutRes);
    assert.equal(checkoutRes.status, 303);
    assert.equal(checkoutRes.headers.get("Location"), "https://checkout.stripe.com/c/pay/cs_live_unit12345");

    // 2. Return from Stripe Checkout verifies session, activates 1-year access, sets session cookie, redirects to /user/?welcome=1.
    const successRes = await handleBillingRoute(
      new Request("https://buildrobots.us/api/billing/checkout/success?session_id=cs_live_unit12345"),
      env,
      "main",
      stripeFetch,
    );
    assert.ok(successRes);
    assert.equal(successRes.status, 303);
    assert.equal(successRes.headers.get("Location"), "/user/?welcome=1");
    const setCookie = successRes.headers.get("Set-Cookie") || "";
    assert.match(setCookie, /buildrobots_session=/);
    const cookiePair = setCookie.split(";")[0]!;

    // Welcome receipt email sent with 1-year expiration notice.
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0]!.to, "founder@robotshop.us");
    assert.match(sentEmails[0]!.text, /Coming soon/i);

    const subBefore = await getMemberSubscription(db, "founder@robotshop.us");
    assert.ok(subBefore);
    assert.equal(subBefore.active, true);
    assert.equal(subBefore.amount_cents, 100000);
    assert.equal(subBefore.days_remaining, 365);

    // 3. Duplicate webhook for the same session is idempotent (expires_at unchanged).
    const whBody = JSON.stringify({
      id: "evt_dup_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_live_unit12345",
          payment_status: "paid",
          amount_total: 100000,
          currency: "usd",
          customer_details: { email: "founder@robotshop.us" },
        },
      },
    });
    const nowSec = Math.floor(Date.now() / 1000);
    const whSig = await signStripeHeader(whBody, webhookSecret, nowSec);
    const whRes = await handleBillingRoute(
      new Request("https://buildrobots.us/api/billing/webhook", {
        method: "POST",
        headers: { "Stripe-Signature": whSig, "Content-Type": "application/json" },
        body: whBody,
      }),
      env,
      "main",
      stripeFetch,
    );
    assert.ok(whRes);
    assert.equal(whRes.status, 200);
    const whJson = (await whRes.json()) as { newly_activated: boolean };
    assert.equal(whJson.newly_activated, false);
    const subAfter = await getMemberSubscription(db, "founder@robotshop.us");
    assert.equal(subAfter?.expires_at, subBefore.expires_at);

    // 4. Paid member is allowed magic-link login while active and denied once 1 year passes.
    assert.equal(await isEmailAllowedForHostAsync(env, "buildrobots.us", "founder@robotshop.us"), true);
    const expiredCheck = await getMemberSubscription(db, "founder@robotshop.us", subBefore.started_at + ANNUAL_MEMBERSHIP_SECONDS + 10);
    assert.equal(expiredCheck?.active, false);
    assert.equal(expiredCheck?.expired, true);

    // 5. GET /api/user/profile with the member's session cookie returns active 1-year membership & all 9 tools as Coming soon.
    const profileRes = await handleUserApi(
      new Request("https://buildrobots.us/api/user/profile", {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    assert.equal(profileRes.status, 200);
    const profileJson = (await profileRes.json()) as {
      membership: { active: boolean; days_remaining: number; amount_cents: number };
      member_tools: Array<{ slug: string; status: string }>;
      has_studio_access: boolean;
      profile: { display_name: string; role: string; bio: string };
    };
    assert.equal(profileJson.membership.active, true);
    assert.equal(profileJson.membership.days_remaining, 365);
    assert.equal(profileJson.has_studio_access, false);
    assert.equal(profileJson.profile.display_name, "Alex Shop");
    assert.equal(profileJson.profile.role, "builder");
    assert.equal(profileJson.profile.bio, "Modular servomotors");
    assert.equal(profileJson.member_tools.length, MEMBER_TOOLS_CATALOG.length);
    assert.ok(profileJson.member_tools.every((t) => t.status === "coming_soon"));

    // 6. Paid member can also load /user/ directly via worker.fetch with their session cookie.
    const userPageRes = await worker.fetch(
      new Request("https://buildrobots.us/user/", { headers: { Cookie: cookiePair } }),
      env,
    );
    assert.equal(userPageRes.status, 200);

    // 7. Renewal with a brand-new session extends expires_at by another 365 days.
    const renew = await activateMembershipFromStripeSession(
      env as BillingEnv,
      {
        id: "cs_live_renewal_2",
        payment_status: "paid",
        amount_total: 100000,
        currency: "usd",
        customer_details: { email: "founder@robotshop.us" },
      },
      undefined,
      subBefore.started_at + 100,
    );
    assert.equal(renew.ok, true);
    if (renew.ok) {
      assert.equal(renew.subscription.expires_at, subBefore.expires_at + ANNUAL_MEMBERSHIP_SECONDS);
    }
  } finally {
    sqlite.close();
  }
});
