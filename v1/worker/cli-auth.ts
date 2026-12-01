import { verifySessionCookie, type MagicLinkEnv, type SendEmailPayload } from "./auth.ts";
import {
  SUPERUSER_ACCOUNT,
  ensureAccountTables,
  getAccountMember,
  getOwnerEmail,
  getSuperuserMemberRole,
  hasTestWorkbenchAccess,
  hydrateCliDevice,
  isSiteSuperuser,
  isValidEmail,
  normalizeEmail,
  scopesForRole,
  type CliPkceRequestRow,
} from "./accounts.ts";

export interface CliAuthEnv extends MagicLinkEnv {
  OWNER_EMAIL?: string;
  LIVE_CONTROL_TOKEN?: string;
  TEST_CONTROL_TOKEN?: string;
}

export interface CliAuthIdentity {
  ok: true;
  email: string;
  account: string;
  role: string;
  scopes: string[];
  isSuperuser: boolean;
  testAccess: boolean;
  via: "cli-token" | "session" | "control-token";
  deviceId?: string;
  deviceName?: string;
  prefix?: string;
  expiresAt?: number;
}

export type CliAuthResult = CliAuthIdentity | { ok: false; status: 401 | 403; error: string };

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const PKCE_TTL_SEC = 600; // 10 min
const DEVICE_TOKEN_TTL_SEC = 30 * 86_400; // 30 days

const CLI_AUTH_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "private, no-store",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'self'; frame-ancestors 'none'",
};

function randomHex(byteLen: number): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function generateUserCode(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let code = "BR-";
  for (let i = 0; i < 4; i++) {
    code += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return code;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function signApproveSig(requestId: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`cli-approve-v1:${requestId}`));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function signingSecret(env: CliAuthEnv): string {
  return (env.SESSION_SIGNING_KEY || env.LIVE_CONTROL_TOKEN || "buildrobots-local-dev-cli-signing-key").trim();
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function jsonResp(payload: unknown, status = 200): Response {
  const headers = new Headers(CLI_AUTH_HEADERS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(payload), { status, headers });
}

function htmlResp(html: string, status = 200): Response {
  const headers = new Headers(CLI_AUTH_HEADERS);
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(html, { status, headers });
}

function isLoopback(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

function isStaticControlBearer(request: Request, env: CliAuthEnv): boolean {
  const auth = (request.headers.get("Authorization") ?? "").trim();
  if (!auth.toLowerCase().startsWith("bearer ")) return false;
  const provided = auth.slice(7).trim();
  if (!provided) return false;
  for (const candidate of [env.LIVE_CONTROL_TOKEN, env.TEST_CONTROL_TOKEN]) {
    const tok = (candidate ?? "").trim();
    if (tok && timingSafeEqual(provided, tok)) return true;
  }
  return false;
}

/**
 * Authenticates either a PKCE CLI Bearer token (`br_cli_*`), a static control
 * token, or a browser magic-link session cookie.
 */
export async function authenticateCliOrSession(
  request: Request,
  env: CliAuthEnv,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<CliAuthResult> {
  const url = new URL(request.url);
  if (isStaticControlBearer(request, env)) {
    const owner = getOwnerEmail(env);
    return {
      ok: true,
      email: owner,
      account: SUPERUSER_ACCOUNT,
      role: "owner",
      scopes: scopesForRole("owner", true),
      isSuperuser: true,
      testAccess: true,
      via: "control-token",
    };
  }

  const authHeader = (request.headers.get("Authorization") ?? "").trim();
  if (authHeader.toLowerCase().startsWith("bearer ") && env.SIGNUPS) {
    const token = authHeader.slice(7).trim();
    if (token) {
      await ensureAccountTables(env.SIGNUPS, env);
      const tokenHash = await sha256Hex(token);
      const row = await env.SIGNUPS
        .prepare("SELECT * FROM cli_devices WHERE token_hash = ? LIMIT 1")
        .bind(tokenHash)
        .first<Record<string, unknown>>();
      if (!row) {
        return { ok: false, status: 401, error: "Invalid or expired CLI token." };
      }
      const device = hydrateCliDevice(row);
      if (device.revoked_at !== null) {
        return { ok: false, status: 401, error: "CLI token has been revoked." };
      }
      if (device.expires_at > 0 && device.expires_at <= nowSec) {
        return { ok: false, status: 401, error: "CLI token expired. Run `buildrobots auth login` again." };
      }
      await env.SIGNUPS
        .prepare("UPDATE cli_devices SET last_used_at = ? WHERE device_id = ?")
        .bind(nowSec, device.device_id)
        .run()
        .catch(() => {});

      const superuser = await isSiteSuperuser(env.SIGNUPS, device.email, env);
      const testAccess = await hasTestWorkbenchAccess(env.SIGNUPS, device.email, env);
      return {
        ok: true,
        email: device.email,
        account: device.account_slug,
        role: superuser ? "owner" : device.role,
        scopes: device.scopes.length > 0 ? device.scopes : scopesForRole(device.role, superuser),
        isSuperuser: superuser,
        testAccess,
        via: "cli-token",
        deviceId: device.device_id,
        deviceName: device.device_name,
        prefix: device.prefix,
        expiresAt: device.expires_at,
      };
    }
  }

  const session = await verifySessionCookie(request, env, url.hostname.toLowerCase(), nowSec);
  if (session.valid && session.email) {
    const email = normalizeEmail(session.email);
    const superuser = env.SIGNUPS ? await isSiteSuperuser(env.SIGNUPS, email, env) : email === getOwnerEmail(env);
    const testAccess = env.SIGNUPS ? await hasTestWorkbenchAccess(env.SIGNUPS, email, env) : superuser;
    const superRole = env.SIGNUPS ? await getSuperuserMemberRole(env.SIGNUPS, email, env) : (superuser ? "owner" : "viewer");
    const role = superuser ? "owner" : (superRole ?? "viewer");
    return {
      ok: true,
      email,
      account: SUPERUSER_ACCOUNT,
      role,
      scopes: scopesForRole(role, superuser),
      isSuperuser: superuser,
      testAccess,
      via: "session",
    };
  }

  return { ok: false, status: 401, error: "Sign in required." };
}

function renderApprovePage(opts: {
  requestId: string;
  sig: string;
  email: string;
  account: string;
  role: string;
  userCode: string;
  hostname: string;
  osName: string;
  status: string;
  error?: string;
}): string {
  const scopes = scopesForRole(opts.role, opts.account === SUPERUSER_ACCOUNT && (opts.role === "owner" || opts.role === "admin")).join(", ");
  const body = opts.error
    ? `<p class="err">${escapeHtml(opts.error)}</p>`
    : opts.status === "approved" || opts.status === "claimed"
      ? `<p class="ok">CLI sign-in approved for <strong>${escapeHtml(opts.email)}</strong> (${escapeHtml(opts.account)}). Return to your terminal — it is now signed in automatically.</p>`
      : `<div class="code-box" data-cli-user-code>${escapeHtml(opts.userCode)}</div>
        <dl class="meta">
          <div><dt>Email</dt><dd>${escapeHtml(opts.email)}</dd></div>
          <div><dt>Account</dt><dd>${escapeHtml(opts.account)}</dd></div>
          <div><dt>Role</dt><dd>${escapeHtml(opts.role)}</dd></div>
          <div><dt>Scopes</dt><dd>${escapeHtml(scopes)}</dd></div>
          ${opts.hostname ? `<div><dt>Device</dt><dd>${escapeHtml(opts.hostname)}${opts.osName ? ` (${escapeHtml(opts.osName)})` : ""}</dd></div>` : ""}
        </dl>
        <p class="hint">Confirm the verification code above matches your terminal before approving.</p>
        <form method="post" action="/auth/cli/approve" data-cli-approve-form>
          <input type="hidden" name="req" value="${escapeHtml(opts.requestId)}" />
          <input type="hidden" name="sig" value="${escapeHtml(opts.sig)}" />
          <button type="submit" data-cli-approve-btn>Confirm &amp; Sign In CLI</button>
        </form>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Build Robots CLI Sign-In</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:20px;background:#080a0d;color:#f3f5f8;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    .card{width:100%;max-width:460px;background:#101318;border:1px solid #262f3e;padding:24px}
    h1{margin:0 0 6px;font:700 15px/1.3 ui-monospace,monospace;text-transform:uppercase;letter-spacing:.08em}
    .sub{margin:0 0 18px;color:#8e97a4;font-size:13px}
    .code-box{padding:14px;background:#080a0d;border:1px solid #3c485c;text-align:center;font:700 24px/1 ui-monospace,monospace;letter-spacing:.14em;margin-bottom:16px}
    .meta{margin:0 0 16px;display:grid;gap:8px;font-size:13px}
    .meta div{display:flex;justify-content:space-between;gap:12px;border-bottom:1px solid #1c232e;padding-bottom:6px}
    .meta dt{color:#8e97a4;font-family:ui-monospace,monospace;font-size:11px;text-transform:uppercase}
    .meta dd{margin:0;text-align:right;word-break:break-word}
    .hint{margin:0 0 16px;color:#9ea7b4;font-size:12px;line-height:1.5}
    button{width:100%;min-height:44px;border:0;background:#f3f5f8;color:#080a0d;font:700 13px/1 ui-monospace,monospace;text-transform:uppercase;letter-spacing:.06em;cursor:pointer}
    .ok{margin:0;padding:14px;background:#0d2318;border:1px solid #2a6a4a;color:#c7f5dc;font-size:14px;line-height:1.5}
    .err{margin:0;padding:14px;background:#2a1215;border:1px solid #7d2c35;color:#ffd0d6;font-size:14px;line-height:1.5}
  </style>
</head>
<body>
  <main class="card">
    <h1>Build Robots // CLI Sign-In</h1>
    <p class="sub">One-click PKCE device authentication</p>
    ${body}
  </main>
</body>
</html>`;
}

export interface CliAuthDeps {
  sendEmail?: (payload: SendEmailPayload) => Promise<unknown>;
  nowSec?: () => number;
  runtimeMode?: "main" | "test";
}

export async function handleCliAuthRoute(
  request: Request,
  env: CliAuthEnv,
  deps: CliAuthDeps = {},
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const nowSec = deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);

  if (
    !path.startsWith("/api/auth/cli/") &&
    path !== "/auth/cli/approve"
  ) {
    return null;
  }

  if (!env.SIGNUPS) {
    return jsonResp({ ok: false, error: "Database binding SIGNUPS is not configured." }, 503);
  }
  await ensureAccountTables(env.SIGNUPS, env);

  // 1. POST /api/auth/cli/start — start PKCE email sign-in
  if (path === "/api/auth/cli/start") {
    if (request.method !== "POST") return jsonResp({ ok: false, error: "Use POST." }, 405);
    const body = (await request.json().catch(() => null)) as {
      email?: string;
      account?: string;
      challengeHash?: string;
      hostname?: string;
      osName?: string;
    } | null;
    const email = normalizeEmail(body?.email);
    const challengeHash = (body?.challengeHash ?? "").trim().toLowerCase();
    const account = (body?.account ?? SUPERUSER_ACCOUNT).trim().toLowerCase() || SUPERUSER_ACCOUNT;
    if (!isValidEmail(email)) {
      return jsonResp({ ok: false, error: "Valid email is required." }, 400);
    }
    if (!SHA256_HEX_RE.test(challengeHash)) {
      return jsonResp({ ok: false, error: "Valid SHA-256 PKCE challengeHash is required." }, 400);
    }

    // Resolve role for requested account (superuser owner is always owner on buildrobots)
    let role: string | null = null;
    if (email === getOwnerEmail(env)) {
      role = "owner";
    } else if (account === SUPERUSER_ACCOUNT) {
      role = await getSuperuserMemberRole(env.SIGNUPS, email, env);
    } else {
      const m = await getAccountMember(env.SIGNUPS, account, email, env);
      if (m && m.status === "active") role = m.role;
      else if (await isSiteSuperuser(env.SIGNUPS, email, env)) role = "owner";
    }

    if (!role) {
      return jsonResp(
        { ok: false, error: `Email ${email} is not an active member of account "${account}".` },
        403,
      );
    }

    const requestId = randomHex(16);
    const userCode = generateUserCode();
    const hostname = (body?.hostname ?? "").trim().slice(0, 80);
    const osName = (body?.osName ?? "").trim().slice(0, 60);
    const expiresAt = nowSec + PKCE_TTL_SEC;

    await env.SIGNUPS
      .prepare(
        `INSERT INTO cli_pkce_requests (
           request_id, email, account_slug, role, challenge_hash, user_code,
           hostname, os_name, status, created_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .bind(requestId, email, account, role, challengeHash, userCode, hostname, osName, nowSec, expiresAt)
      .run();

    const sig = await signApproveSig(requestId, signingSecret(env));
    const approveUrl = `${url.origin}/auth/cli/approve?req=${encodeURIComponent(requestId)}&sig=${encodeURIComponent(sig)}`;

    const mailFrom = (env.MAGIC_LINK_FROM ?? "login@buildrobots.us").trim();
    const sendFn = deps.sendEmail ?? (env.SEND_EMAIL ? (p: SendEmailPayload) => env.SEND_EMAIL!.send(p) : null);
    let emailed = false;
    if (sendFn) {
      try {
        await sendFn({
          from: { email: mailFrom, name: "Build Robots CLI" },
          to: email,
          subject: `Sign in CLI (${userCode}) on ${url.hostname}`,
          text: `Approve Build Robots CLI sign-in\n\nCode: ${userCode}\nAccount: ${account}\nRole: ${role}\nDevice: ${hostname || "CLI"}\n\nOpen to approve (expires in 10 minutes):\n${approveUrl}\n`,
          html: `<div style="font-family:sans-serif;max-width:480px;margin:24px auto;padding:24px;background:#101318;color:#f3f5f8;border:1px solid #262f3e">
            <h2 style="margin:0 0 8px;font-family:monospace;text-transform:uppercase">Build Robots CLI Sign-In</h2>
            <p style="font-size:22px;font-family:monospace;font-weight:700;letter-spacing:0.12em;background:#080a0d;padding:12px;text-align:center;border:1px solid #3c485c">${escapeHtml(userCode)}</p>
            <p style="font-size:13px;color:#9ea7b4">Account: <strong>${escapeHtml(account)}</strong> · Role: <strong>${escapeHtml(role)}</strong></p>
            <p><a href="${escapeHtml(approveUrl)}" style="display:inline-block;padding:12px 20px;background:#f3f5f8;color:#080a0d;text-decoration:none;font-family:monospace;font-weight:700">Confirm &amp; Sign In CLI</a></p>
            <p style="font-size:11px;color:#7a8391">Expires in 10 minutes. Ignore if you did not request this.</p>
          </div>`,
        });
        emailed = true;
      } catch {
        emailed = false;
      }
    }

    const exposeApproveUrl = isLoopback(url.hostname) || deps.runtimeMode === "test";
    return jsonResp(
      {
        ok: true,
        requestId,
        userCode,
        account,
        role,
        expiresAt,
        emailed,
        ...(exposeApproveUrl ? { approveUrl } : {}),
      },
      201,
    );
  }

  // 2. GET /auth/cli/approve — show confirmation page
  if (path === "/auth/cli/approve" && request.method === "GET") {
    const reqId = (url.searchParams.get("req") ?? "").trim();
    const sig = (url.searchParams.get("sig") ?? "").trim();
    if (!reqId || !sig) {
      return htmlResp(
        renderApprovePage({
          requestId: "",
          sig: "",
          email: "",
          account: "",
          role: "",
          userCode: "",
          hostname: "",
          osName: "",
          status: "invalid",
          error: "Missing sign-in parameters.",
        }),
        400,
      );
    }
    const expected = await signApproveSig(reqId, signingSecret(env));
    if (!timingSafeEqual(sig, expected)) {
      return htmlResp(
        renderApprovePage({
          requestId: reqId,
          sig: "",
          email: "",
          account: "",
          role: "",
          userCode: "",
          hostname: "",
          osName: "",
          status: "invalid",
          error: "Invalid or tampered approval link.",
        }),
        403,
      );
    }
    const row = await env.SIGNUPS
      .prepare("SELECT * FROM cli_pkce_requests WHERE request_id = ? LIMIT 1")
      .bind(reqId)
      .first<CliPkceRequestRow>();
    if (!row) {
      return htmlResp(
        renderApprovePage({
          requestId: reqId,
          sig: "",
          email: "",
          account: "",
          role: "",
          userCode: "",
          hostname: "",
          osName: "",
          status: "invalid",
          error: "Sign-in request not found.",
        }),
        404,
      );
    }
    if (row.expires_at <= nowSec && row.status === "pending") {
      return htmlResp(
        renderApprovePage({
          requestId: reqId,
          sig: "",
          email: row.email,
          account: row.account_slug,
          role: row.role,
          userCode: row.user_code,
          hostname: row.hostname,
          osName: row.os_name,
          status: "expired",
          error: "This sign-in link has expired. Run `buildrobots auth login` again.",
        }),
        410,
      );
    }
    return htmlResp(
      renderApprovePage({
        requestId: reqId,
        sig,
        email: row.email,
        account: row.account_slug,
        role: row.role,
        userCode: row.user_code,
        hostname: row.hostname,
        osName: row.os_name,
        status: row.status,
      }),
      200,
    );
  }

  // 3. POST /auth/cli/approve — approve the PKCE request
  if (path === "/auth/cli/approve" && request.method === "POST") {
    const ct = (request.headers.get("Content-Type") ?? "").toLowerCase();
    let reqId = "";
    let sig = "";
    if (ct.includes("application/json")) {
      const body = (await request.json().catch(() => null)) as { req?: string; sig?: string } | null;
      reqId = (body?.req ?? "").trim();
      sig = (body?.sig ?? "").trim();
    } else {
      const form = new URLSearchParams(await request.text());
      reqId = (form.get("req") ?? "").trim();
      sig = (form.get("sig") ?? "").trim();
    }
    const wantsJson =
      (request.headers.get("Accept") ?? "").includes("application/json") || ct.includes("application/json");

    const expected = reqId ? await signApproveSig(reqId, signingSecret(env)) : "";
    if (!reqId || !sig || !timingSafeEqual(sig, expected)) {
      if (wantsJson) return jsonResp({ ok: false, error: "Invalid approval signature." }, 403);
      return htmlResp(
        renderApprovePage({
          requestId: reqId,
          sig: "",
          email: "",
          account: "",
          role: "",
          userCode: "",
          hostname: "",
          osName: "",
          status: "invalid",
          error: "Invalid approval signature.",
        }),
        403,
      );
    }

    const row = await env.SIGNUPS
      .prepare("SELECT * FROM cli_pkce_requests WHERE request_id = ? LIMIT 1")
      .bind(reqId)
      .first<CliPkceRequestRow>();
    if (!row) {
      if (wantsJson) return jsonResp({ ok: false, error: "Request not found." }, 404);
      return htmlResp(
        renderApprovePage({
          requestId: reqId,
          sig: "",
          email: "",
          account: "",
          role: "",
          userCode: "",
          hostname: "",
          osName: "",
          status: "invalid",
          error: "Request not found.",
        }),
        404,
      );
    }
    if (row.expires_at <= nowSec && row.status === "pending") {
      if (wantsJson) return jsonResp({ ok: false, error: "Request expired." }, 410);
      return htmlResp(
        renderApprovePage({
          requestId: reqId,
          sig: "",
          email: row.email,
          account: row.account_slug,
          role: row.role,
          userCode: row.user_code,
          hostname: row.hostname,
          osName: row.os_name,
          status: "expired",
          error: "Sign-in request expired.",
        }),
        410,
      );
    }

    if (row.status === "pending") {
      await env.SIGNUPS
        .prepare("UPDATE cli_pkce_requests SET status = 'approved', approved_at = ? WHERE request_id = ?")
        .bind(nowSec, reqId)
        .run();
    }

    if (wantsJson) {
      return jsonResp({ ok: true, status: "approved", email: row.email, account: row.account_slug, role: row.role });
    }
    return htmlResp(
      renderApprovePage({
        requestId: reqId,
        sig: "",
        email: row.email,
        account: row.account_slug,
        role: row.role,
        userCode: row.user_code,
        hostname: row.hostname,
        osName: row.os_name,
        status: "approved",
      }),
      200,
    );
  }

  // 4. GET /api/auth/cli/status?req=...
  if (path === "/api/auth/cli/status" && request.method === "GET") {
    const reqId = (url.searchParams.get("req") ?? "").trim();
    if (!reqId) return jsonResp({ ok: false, error: "req parameter required." }, 400);
    const row = await env.SIGNUPS
      .prepare("SELECT status, expires_at FROM cli_pkce_requests WHERE request_id = ? LIMIT 1")
      .bind(reqId)
      .first<{ status: string; expires_at: number }>();
    if (!row) return jsonResp({ ok: true, status: "pending" }, 200);
    const status = row.status === "pending" && row.expires_at <= nowSec ? "expired" : row.status;
    return jsonResp({ ok: true, status }, 200);
  }

  // 5. POST /api/auth/cli/claim — verify PKCE verifier and mint hashed device token ONCE
  if (path === "/api/auth/cli/claim") {
    if (request.method !== "POST") return jsonResp({ ok: false, error: "Use POST." }, 405);
    const body = (await request.json().catch(() => null)) as { requestId?: string; verifier?: string } | null;
    const reqId = (body?.requestId ?? "").trim();
    const verifier = (body?.verifier ?? "").trim();
    if (!reqId || verifier.length < 32) {
      return jsonResp({ ok: false, error: "requestId and PKCE verifier (>=32 chars) are required." }, 400);
    }

    const row = await env.SIGNUPS
      .prepare("SELECT * FROM cli_pkce_requests WHERE request_id = ? LIMIT 1")
      .bind(reqId)
      .first<CliPkceRequestRow>();
    if (!row) return jsonResp({ ok: false, error: "Login request not found." }, 404);
    if (row.status === "claimed") return jsonResp({ ok: false, error: "Token already claimed." }, 409);
    if (row.status !== "approved") return jsonResp({ ok: false, error: "Login request not approved yet." }, 409);
    if (row.expires_at <= nowSec) return jsonResp({ ok: false, error: "Login request expired." }, 410);

    const computedHash = await sha256Hex(verifier);
    if (!timingSafeEqual(computedHash, row.challenge_hash)) {
      return jsonResp({ ok: false, error: "PKCE verifier mismatch." }, 403);
    }

    const superuser = await isSiteSuperuser(env.SIGNUPS, row.email, env);
    const scopes = scopesForRole(row.role, superuser);
    const deviceId = `dev_${randomHex(12)}`;
    const prefix = `br_cli_${randomHex(4)}`;
    const rawToken = `${prefix}_${randomHex(24)}`;
    const tokenHash = await sha256Hex(rawToken);
    const expiresAt = nowSec + DEVICE_TOKEN_TTL_SEC;
    const deviceName = [row.hostname, row.os_name].filter(Boolean).join(" / ") || "Build Robots CLI";

    await env.SIGNUPS.batch([
      env.SIGNUPS
        .prepare("UPDATE cli_pkce_requests SET status = 'claimed', claimed_at = ? WHERE request_id = ?")
        .bind(nowSec, reqId),
      env.SIGNUPS
        .prepare(
          `INSERT INTO cli_devices (
             device_id, token_hash, prefix, email, account_slug, role,
             scopes_json, device_name, created_at, expires_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          deviceId,
          tokenHash,
          prefix,
          row.email,
          row.account_slug,
          row.role,
          JSON.stringify(scopes),
          deviceName,
          nowSec,
          expiresAt,
        ),
    ]);

    return jsonResp(
      {
        ok: true,
        deviceId,
        prefix,
        email: row.email,
        account: row.account_slug,
        role: superuser ? "owner" : row.role,
        scopes,
        isSuperuser: superuser,
        expiresAt,
        token: rawToken,
      },
      201,
    );
  }

  // 6. GET /api/auth/cli/whoami
  if (path === "/api/auth/cli/whoami" && request.method === "GET") {
    const auth = await authenticateCliOrSession(request, env, nowSec);
    if (!auth.ok) {
      return jsonResp({ ok: false, authenticated: false, error: auth.error }, auth.status);
    }
    return jsonResp(
      {
        ok: true,
        authenticated: true,
        email: auth.email,
        account: auth.account,
        role: auth.role,
        scopes: auth.scopes,
        isSuperuser: auth.isSuperuser,
        testAccess: auth.testAccess,
        via: auth.via,
        deviceId: auth.deviceId ?? "",
        deviceName: auth.deviceName ?? "",
        prefix: auth.prefix ?? "",
        expiresAt: auth.expiresAt ?? 0,
      },
      200,
    );
  }

  // 7. POST /api/auth/cli/logout — revoke caller's device token immediately
  if (path === "/api/auth/cli/logout" && request.method === "POST") {
    const authHeader = (request.headers.get("Authorization") ?? "").trim();
    if (!authHeader.toLowerCase().startsWith("bearer ")) {
      return jsonResp({ ok: false, error: "Bearer token required." }, 401);
    }
    const provided = authHeader.slice(7).trim();
    const tokenHash = await sha256Hex(provided);
    await env.SIGNUPS
      .prepare("UPDATE cli_devices SET revoked_at = ? WHERE token_hash = ?")
      .bind(nowSec, tokenHash)
      .run();
    return jsonResp({ ok: true, revoked: true }, 200);
  }

  return null;
}
