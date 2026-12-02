import type { Database } from "./join-email.ts";
import { recordUserLogin } from "./user.ts";
import { getInvitedUser, isAdminEmail } from "./admin.ts";
import { isEmailMemberOfAnyAccount } from "./accounts.ts";
import { hasActiveMemberSubscription } from "./billing.ts";

export interface SendEmailPayload {
  from: string | { email: string; name?: string };
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
}

export interface SendEmailBinding {
  send(message: SendEmailPayload): Promise<unknown>;
}

export interface MagicLinkEnv {
  SIGNUPS: Database;
  SEND_EMAIL?: SendEmailBinding;
  /** 256-bit secret used for HMAC-SHA256 magic tokens and session cookies. */
  SESSION_SIGNING_KEY?: string;
  /**
   * JSON map of exact hostname (or "*") -> array of allowed emails or "@domain" rules,
   * e.g. {"buildrobots.us":["timcash@gmail.com","@advancedmetalresearch.com"]}.
   * Also accepts a JSON array or comma-separated list for single-site installs.
   */
  MAGIC_LINK_ALLOWLIST?: string;
  /** Optional JSON map of login email -> destination email for QA/alias delivery. */
  MAGIC_LINK_DELIVERY_MAP?: string;
  /** Sender address on a Cloudflare Email Sending domain, e.g. "login@buildrobots.us". */
  MAGIC_LINK_FROM?: string;
}

export interface MagicLinkDeps {
  sendEmail?: (payload: SendEmailPayload) => Promise<unknown>;
  nowSec?: () => number;
}

export interface SessionCheckResult {
  valid: boolean;
  email?: string;
  sessionId?: string;
  reason?: string;
}

export const SESSION_COOKIE_NAME = "buildrobots_session";
const MAGIC_TOKEN_TTL_SEC = 600; // 10 minutes
const SESSION_TTL_SEC = 86_400; // 24 hours
const RATE_LIMIT_WINDOW_SEC = 600; // 10 minutes
const RATE_LIMIT_MAX_SENDS = 5;
const DEFAULT_POST_LOGIN_PATH = "/render/";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RULE_RE = /^@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)$/;

const AUTH_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'self'; frame-ancestors 'none'",
};

const authTokensSchema = `CREATE TABLE IF NOT EXISTS auth_magic_tokens (
  jti TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  host TEXT NOT NULL,
  expires_at INTEGER NOT NULL
)`;
const authTokensExpIdx = `CREATE INDEX IF NOT EXISTS idx_auth_magic_tokens_expires ON auth_magic_tokens (expires_at)`;
const authRateLimitsSchema = `CREATE TABLE IF NOT EXISTS auth_rate_limits (
  rate_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_end INTEGER NOT NULL
)`;

const authTablesInitialized = new WeakMap<Database, Promise<unknown>>();

async function ensureAuthTables(db: Database): Promise<void> {
  if (!authTablesInitialized.has(db)) {
    authTablesInitialized.set(
      db,
      db
        .batch([
          db.prepare(authTokensSchema),
          db.prepare(authTokensExpIdx),
          db.prepare(authRateLimitsSchema),
        ])
        .catch((err) => {
          authTablesInitialized.delete(db);
          throw err;
        }),
    );
  }
  await authTablesInitialized.get(db);
}

interface MagicTokenPayload {
  typ: "magic";
  sub: string;
  host: string;
  jti: string;
  next: string;
  iat: number;
  exp: number;
}

interface SessionTokenPayload {
  typ: "session";
  sub: string;
  host: string;
  sid: string;
  iat: number;
  exp: number;
}

function normalizeRule(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned.startsWith("*@")) {
    const domainRule = cleaned.slice(1);
    return DOMAIN_RULE_RE.test(domainRule) ? domainRule : null;
  }
  if (cleaned.startsWith("@")) {
    return DOMAIN_RULE_RE.test(cleaned) ? cleaned : null;
  }
  return EMAIL_RE.test(cleaned) ? cleaned : null;
}

export function parseAllowlistMap(raw: string | undefined): Record<string, string[]> {
  if (!raw || !raw.trim()) return {};
  const trimmed = raw.trim();
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      const rules = parsed
        .filter((item): item is string => typeof item === "string")
        .map(normalizeRule)
        .filter((item): item is string => Boolean(item));
      return rules.length > 0 ? { "*": Array.from(new Set(rules)) } : {};
    }
    if (parsed && typeof parsed === "object") {
      const out: Record<string, string[]> = {};
      for (const [host, value] of Object.entries(parsed)) {
        const normalizedHost = host.trim().toLowerCase();
        if (!normalizedHost) continue;
        const items = Array.isArray(value)
          ? value
          : typeof value === "string"
            ? value.split(",")
            : [];
        const rules = items
          .filter((item): item is string => typeof item === "string")
          .map(normalizeRule)
          .filter((item): item is string => Boolean(item));
        if (rules.length > 0) {
          out[normalizedHost] = Array.from(new Set(rules));
        }
      }
      return out;
    }
  } catch {
    const rules = trimmed
      .split(",")
      .map(normalizeRule)
      .filter((item): item is string => Boolean(item));
    return rules.length > 0 ? { "*": Array.from(new Set(rules)) } : {};
  }
  return {};
}

export function parseDeliveryMap(raw: string | undefined): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const fromKey = k.trim().toLowerCase();
      if (typeof v !== "string") continue;
      const toAddr = v.trim().toLowerCase();
      if (EMAIL_RE.test(fromKey) && EMAIL_RE.test(toAddr)) {
        out[fromKey] = toAddr;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function isBuildrobotsFamilyHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "buildrobots.us" || h.endsWith(".buildrobots.us");
}

function allowedRulesForHost(env: MagicLinkEnv, host: string): string[] {
  const map = parseAllowlistMap(env.MAGIC_LINK_ALLOWLIST);
  const norm = host.toLowerCase();
  const exact = map[norm] ?? [];
  if (exact.length > 0) return exact;
  if (isBuildrobotsFamilyHost(norm) && (map["buildrobots.us"]?.length ?? 0) > 0) {
    return map["buildrobots.us"]!;
  }
  return map["*"] ?? [];
}

export function isEmailAllowedForHost(env: MagicLinkEnv, host: string, email: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) return false;
  const rules = allowedRulesForHost(env, host);
  for (const rule of rules) {
    if (rule.startsWith("@")) {
      if (normalized.endsWith(rule)) return true;
    } else if (normalized === rule) {
      return true;
    }
  }
  return false;
}

export async function isEmailAllowedForHostAsync(
  env: MagicLinkEnv,
  host: string,
  email: string,
): Promise<boolean> {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalized)) return false;
  try {
    const invited = await getInvitedUser(env.SIGNUPS, normalized);
    if (invited) {
      if (invited.status === "revoked" && !isAdminEmail(normalized)) {
        return false;
      }
      if (invited.status === "active") {
        return true;
      }
    }
    if (await isEmailMemberOfAnyAccount(env.SIGNUPS, normalized)) {
      return true;
    }
    if (await hasActiveMemberSubscription(env.SIGNUPS, normalized)) {
      return true;
    }
  } catch {
    // Fall through to static allowlist if D1 invite lookup fails transiently.
  }
  return isEmailAllowedForHost(env, host, normalized);
}

export function isMagicLinkEnabledForHost(env: MagicLinkEnv, host: string): boolean {
  const key = (env.SESSION_SIGNING_KEY ?? "").trim();
  if (key.length < 16) return false;
  return allowedRulesForHost(env, host).length > 0;
}

export function sanitizeNextPath(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value || value.length > 256) return DEFAULT_POST_LOGIN_PATH;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return DEFAULT_POST_LOGIN_PATH;
  }
  if (/[\r\n]/.test(value)) return DEFAULT_POST_LOGIN_PATH;
  if (value === "/login" || value.startsWith("/auth/") || value.startsWith("/api/auth/")) {
    return DEFAULT_POST_LOGIN_PATH;
  }
  return value;
}

export function buildLoginRedirectUrl(requestUrl: URL): string {
  const next = sanitizeNextPath(`${requestUrl.pathname}${requestUrl.search}`);
  return `/login?next=${encodeURIComponent(next)}`;
}

export async function verifySessionCookie(
  request: Request,
  env: MagicLinkEnv,
  host: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<SessionCheckResult> {
  const secret = (env.SESSION_SIGNING_KEY ?? "").trim();
  if (secret.length < 16) {
    return { valid: false, reason: "session_not_configured" };
  }
  const token = extractCookie(request, SESSION_COOKIE_NAME);
  if (!token) {
    return { valid: false, reason: "no_session_cookie" };
  }

  const verified = await verifySignedToken<SessionTokenPayload>(token, secret, "session-v1");
  if (!verified.valid || !verified.payload) {
    return { valid: false, reason: verified.reason ?? "invalid_session" };
  }

  const payload = verified.payload;
  if (payload.typ !== "session") return { valid: false, reason: "wrong_token_type" };
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    return { valid: false, reason: "session_expired" };
  }
  const normHost = host.toLowerCase();
  const payloadHost = typeof payload.host === "string" ? payload.host.toLowerCase() : "";
  const hostMatches =
    payloadHost === normHost ||
    (isBuildrobotsFamilyHost(payloadHost) && isBuildrobotsFamilyHost(normHost));
  if (!hostMatches) {
    return { valid: false, reason: "wrong_host" };
  }

  const email = typeof payload.sub === "string" ? payload.sub.trim().toLowerCase() : "";
  if (!(await isEmailAllowedForHostAsync(env, host, email))) {
    return { valid: false, reason: "subject_not_allowlisted" };
  }

  const sessionId =
    typeof payload.sid === "string" && /^[a-f0-9]{8,64}$/.test(payload.sid)
      ? payload.sid
      : `sess-${payload.iat}`;

  return { valid: true, email, sessionId };
}

export async function handleAuthRoute(
  request: Request,
  env: MagicLinkEnv,
  deps: MagicLinkDeps = {},
): Promise<Response | null> {
  const url = new URL(request.url);
  const host = url.hostname.toLowerCase();
  const pathname = url.pathname;
  const nowSec = deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);
  const isSecure = url.protocol === "https:" || (host !== "127.0.0.1" && host !== "localhost");

  if (pathname === "/login" || pathname === "/login/") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowed();
    }
    const next = sanitizeNextPath(url.searchParams.get("next"));
    const existing = await verifySessionCookie(request, env, host, nowSec);
    if (existing.valid) {
      return redirectResponse(next);
    }
    const sent = url.searchParams.get("sent") === "1";
    const loggedOut = url.searchParams.get("logged_out") === "1";
    const err = url.searchParams.get("error") ?? "";
    return htmlResponse(
      renderLoginPage({
        host,
        next,
        sent,
        loggedOut,
        errorCode: err,
        enabled: isMagicLinkEnabledForHost(env, host),
      }),
      200,
    );
  }

  if (pathname === "/api/auth/request-link") {
    if (request.method !== "POST") return methodNotAllowed();
    return handleRequestMagicLink(request, url, host, env, deps, nowSec);
  }

  if (pathname === "/auth/verify") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowed();
    }
    const token = (url.searchParams.get("token") ?? "").trim();
    const check = await validateMagicToken(token, env, host, nowSec, false);
    if (!check.valid || !check.payload) {
      return htmlResponse(renderVerifyPage({ host, valid: false }), 400);
    }
    return htmlResponse(
      renderVerifyPage({
        host,
        valid: true,
        email: check.payload.sub,
        token,
        next: sanitizeNextPath(check.payload.next),
      }),
      200,
    );
  }

  if (pathname === "/api/auth/verify") {
    if (request.method !== "POST") return methodNotAllowed();
    const body = await readFormOrJson(request);
    const token = (body.token ?? "").trim();
    const check = await validateMagicToken(token, env, host, nowSec, true);
    const wantsJson = prefersJson(request);
    if (!check.valid || !check.payload) {
      if (wantsJson) {
        return jsonAuthResponse({ error: "Sign-in link is invalid or expired." }, 401);
      }
      return redirectResponse("/login?error=invalid");
    }

    const secret = (env.SESSION_SIGNING_KEY ?? "").trim();
    const sessionPayload: SessionTokenPayload = {
      typ: "session",
      sub: check.payload.sub,
      host,
      sid: randomHex(12),
      iat: nowSec,
      exp: nowSec + SESSION_TTL_SEC,
    };
    const sessionToken = await signToken(sessionPayload, secret, "session-v1");
    const cookie = buildSessionCookie(sessionToken, SESSION_TTL_SEC, isSecure, host);
    const destination = sanitizeNextPath(body.next || check.payload.next);
    await recordUserLogin(env.SIGNUPS, check.payload.sub, request);

    if (wantsJson) {
      const resp = jsonAuthResponse(
        {
          authenticated: true,
          email: check.payload.sub,
          hostname: host,
          redirect_to: destination,
        },
        200,
      );
      resp.headers.append("Set-Cookie", cookie);
      return resp;
    }
    return redirectResponse(destination, cookie);
  }

  if (pathname === "/auth/logout" || pathname === "/api/auth/logout") {
    if (pathname === "/api/auth/logout" && request.method !== "POST") {
      return methodNotAllowed();
    }
    if (pathname === "/auth/logout" && request.method !== "GET" && request.method !== "POST") {
      return methodNotAllowed();
    }
    const clearCookie = buildSessionCookie("", 0, isSecure, host);
    if (prefersJson(request)) {
      const resp = jsonAuthResponse({ ok: true }, 200);
      resp.headers.append("Set-Cookie", clearCookie);
      return resp;
    }
    return redirectResponse("/login?logged_out=1", clearCookie);
  }

  return null;
}

async function handleRequestMagicLink(
  request: Request,
  url: URL,
  host: string,
  env: MagicLinkEnv,
  deps: MagicLinkDeps,
  nowSec: number,
): Promise<Response> {
  const wantsJson = prefersJson(request);
  const body = await readFormOrJson(request);
  const email = (body.email ?? "").trim().toLowerCase();
  const next = sanitizeNextPath(body.next);

  if (!EMAIL_RE.test(email)) {
    if (wantsJson) {
      return jsonAuthResponse({ error: "Please enter a valid email address." }, 400);
    }
    return redirectResponse(`/login?error=email&next=${encodeURIComponent(next)}`);
  }

  const secret = (env.SESSION_SIGNING_KEY ?? "").trim();
  const isAuthorized = secret.length >= 16 && (await isEmailAllowedForHostAsync(env, host, email));

  if (isAuthorized) {
    const rateLimited = await checkAndIncrementRateLimit(env.SIGNUPS, host, email, nowSec);
    if (!rateLimited) {
      const jti = randomHex(16);
      const expiresAt = nowSec + MAGIC_TOKEN_TTL_SEC;
      const payload: MagicTokenPayload = {
        typ: "magic",
        sub: email,
        host,
        jti,
        next,
        iat: nowSec,
        exp: expiresAt,
      };
      const token = await signToken(payload, secret, "magic-v1");

      await ensureAuthTables(env.SIGNUPS);
      await env.SIGNUPS.batch([
        env.SIGNUPS.prepare("DELETE FROM auth_magic_tokens WHERE expires_at <= ?").bind(nowSec),
        env.SIGNUPS.prepare(
          "INSERT INTO auth_magic_tokens (jti, email, host, expires_at) VALUES (?, ?, ?, ?)",
        ).bind(jti, email, host, expiresAt),
      ]);

      const verifyUrl = `${url.origin}/auth/verify?token=${encodeURIComponent(token)}`;
      const fromEmail = (env.MAGIC_LINK_FROM ?? "").trim() || "login@buildrobots.us";
      const deliveryMap = parseDeliveryMap(env.MAGIC_LINK_DELIVERY_MAP);
      const deliveryTo = deliveryMap[email] ?? email;
      const isAliased = deliveryTo !== email;
      const message: SendEmailPayload = {
        from: { email: fromEmail, name: "Build Robots" },
        to: deliveryTo,
        subject: isAliased ? `Sign in to Build Robots (${email})` : "Sign in to Build Robots",
        text: [
          `Sign in to Build Robots (${host}) as ${email}`,
          "",
          "Open this single-use link to sign in (valid for 10 minutes):",
          verifyUrl,
          "",
          "If you did not request this sign-in link, you can safely ignore this email.",
        ].join("\n"),
        html: renderMagicLinkEmailHtml(host, email, verifyUrl),
      };

      try {
        if (deps.sendEmail) {
          await deps.sendEmail(message);
        } else if (env.SEND_EMAIL) {
          await env.SEND_EMAIL.send(message);
        } else {
          console.error("[auth] SEND_EMAIL binding is not configured");
        }
      } catch (err) {
        console.error(
          "[auth] failed to send magic link email:",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  // Always return a uniform response so account membership cannot be enumerated.
  if (wantsJson) {
    return jsonAuthResponse(
      { ok: true, message: "If that email is authorized, a sign-in link has been sent." },
      200,
    );
  }
  return redirectResponse(`/login?sent=1&next=${encodeURIComponent(next)}`);
}

const INVITE_TOKEN_TTL_SEC = 86_400; // 24 hours for admin invites

export async function sendInviteMagicLink(
  env: MagicLinkEnv,
  originUrl: string,
  rawEmail: string,
  opts: { invitedBy: string; note?: string; next?: string } = { invitedBy: "" },
  deps: MagicLinkDeps = {},
): Promise<{ sent: boolean; error?: string }> {
  const email = rawEmail.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return { sent: false, error: "Invalid email address." };
  const secret = (env.SESSION_SIGNING_KEY ?? "").trim();
  if (secret.length < 16) return { sent: false, error: "SESSION_SIGNING_KEY is not configured." };

  const url = new URL(originUrl);
  const host = url.hostname.toLowerCase();
  const nowSec = deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);
  const jti = randomHex(16);
  const expiresAt = nowSec + INVITE_TOKEN_TTL_SEC;
  const next = sanitizeNextPath(opts.next || DEFAULT_POST_LOGIN_PATH);

  const payload: MagicTokenPayload = {
    typ: "magic",
    sub: email,
    host,
    jti,
    next,
    iat: nowSec,
    exp: expiresAt,
  };
  const token = await signToken(payload, secret, "magic-v1");

  await ensureAuthTables(env.SIGNUPS);
  await env.SIGNUPS.batch([
    env.SIGNUPS.prepare("DELETE FROM auth_magic_tokens WHERE expires_at <= ?").bind(nowSec),
    env.SIGNUPS.prepare(
      "INSERT INTO auth_magic_tokens (jti, email, host, expires_at) VALUES (?, ?, ?, ?)",
    ).bind(jti, email, host, expiresAt),
  ]);

  const verifyUrl = `${url.origin}/auth/verify?token=${encodeURIComponent(token)}`;
  const fromEmail = (env.MAGIC_LINK_FROM ?? "").trim() || "login@buildrobots.us";
  const deliveryMap = parseDeliveryMap(env.MAGIC_LINK_DELIVERY_MAP);
  const deliveryTo = deliveryMap[email] ?? email;
  const noteText = (opts.note ?? "").trim();
  const message: SendEmailPayload = {
    from: { email: fromEmail, name: "Build Robots" },
    to: deliveryTo,
    subject: "You're invited to Build Robots",
    text: [
      `You've been invited to Build Robots (${host})${opts.invitedBy ? ` by ${opts.invitedBy}` : ""}.`,
      ...(noteText ? ["", `Note: ${noteText}`] : []),
      "",
      "Open this single-use sign-in link (valid for 24 hours):",
      verifyUrl,
      "",
      `After signing in, you can request a fresh link anytime at ${url.origin}/login.`,
    ].join("\n"),
    html: renderInviteEmailHtml(host, email, verifyUrl, opts.invitedBy, noteText),
  };

  try {
    if (deps.sendEmail) {
      await deps.sendEmail(message);
      return { sent: true };
    }
    if (env.SEND_EMAIL) {
      await env.SEND_EMAIL.send(message);
      return { sent: true };
    }
    return { sent: false, error: "SEND_EMAIL binding is not configured." };
  } catch (err) {
    return { sent: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function renderInviteEmailHtml(
  host: string,
  email: string,
  verifyUrl: string,
  invitedBy: string,
  note: string,
): string {
  const safeHost = escapeHtml(host);
  const safeEmail = escapeHtml(email);
  const safeUrl = escapeHtml(verifyUrl);
  const safeBy = escapeHtml(invitedBy);
  const safeNote = escapeHtml(note);
  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:32px 16px;background:#080a0d;color:#f3f5f8;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:440px;margin:0 auto;background:#111419;">
      <tr>
        <td style="padding:28px 24px;">
          <div style="font-size:15px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#f3f5f8;margin-bottom:4px;">Build Robots</div>
          <div style="font-size:12px;color:#939aa5;margin-bottom:16px;">Invitation for ${safeEmail}${safeBy ? ` · from ${safeBy}` : ""}</div>
          ${safeNote ? `<p style="margin:0 0 18px;padding:10px 12px;background:#181c23;color:#d8dee6;font-size:12px;line-height:1.45;">${safeNote}</p>` : ""}
          <a href="${safeUrl}" style="display:inline-block;padding:12px 20px;background:#f3f5f8;color:#080a0d;text-decoration:none;font-size:13px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;">Accept Invite &amp; Sign In</a>
          <p style="margin:20px 0 8px;font-size:12px;line-height:1.5;color:#939aa5;">This single-use link expires in 24 hours. Anytime after, sign in at https://${safeHost}/login.</p>
          <p style="margin:0;font-size:11px;line-height:1.4;color:#656d78;word-break:break-all;">${safeUrl}</p>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

async function validateMagicToken(
  token: string,
  env: MagicLinkEnv,
  host: string,
  nowSec: number,
  consume: boolean,
): Promise<{ valid: boolean; payload?: MagicTokenPayload; reason?: string }> {
  const secret = (env.SESSION_SIGNING_KEY ?? "").trim();
  if (!token || secret.length < 16) {
    return { valid: false, reason: "missing_token_or_key" };
  }

  const verified = await verifySignedToken<MagicTokenPayload>(token, secret, "magic-v1");
  if (!verified.valid || !verified.payload) {
    return { valid: false, reason: verified.reason ?? "bad_signature" };
  }

  const payload = verified.payload;
  if (payload.typ !== "magic") return { valid: false, reason: "wrong_token_type" };
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    return { valid: false, reason: "expired" };
  }
  const normHost = host.toLowerCase();
  const payloadHost = typeof payload.host === "string" ? payload.host.toLowerCase() : "";
  const hostMatches =
    payloadHost === normHost ||
    (isBuildrobotsFamilyHost(payloadHost) && isBuildrobotsFamilyHost(normHost));
  if (!hostMatches) {
    return { valid: false, reason: "wrong_host" };
  }
  if (!payload.jti || !/^[a-f0-9]{16,64}$/.test(payload.jti)) {
    return { valid: false, reason: "invalid_jti" };
  }

  const email = typeof payload.sub === "string" ? payload.sub.trim().toLowerCase() : "";
  if (!(await isEmailAllowedForHostAsync(env, host, email))) {
    return { valid: false, reason: "subject_not_allowlisted" };
  }

  await ensureAuthTables(env.SIGNUPS);
  if (consume) {
    const deleted = await env.SIGNUPS.prepare(
      "DELETE FROM auth_magic_tokens WHERE jti = ? AND email = ? AND host = ? AND expires_at > ? RETURNING jti",
    )
      .bind(payload.jti, email, host.toLowerCase(), nowSec)
      .first<{ jti: string }>();
    if (!deleted) {
      return { valid: false, reason: "already_used_or_expired" };
    }
  } else {
    const existing = await env.SIGNUPS.prepare(
      "SELECT jti FROM auth_magic_tokens WHERE jti = ? AND email = ? AND host = ? AND expires_at > ?",
    )
      .bind(payload.jti, email, host.toLowerCase(), nowSec)
      .first<{ jti: string }>();
    if (!existing) {
      return { valid: false, reason: "already_used_or_expired" };
    }
  }

  return { valid: true, payload: { ...payload, sub: email } };
}

async function checkAndIncrementRateLimit(
  db: Database,
  host: string,
  email: string,
  nowSec: number,
): Promise<boolean> {
  await ensureAuthTables(db);
  const key = `rl:${host.toLowerCase()}:${email.toLowerCase()}`;
  const existing = await db
    .prepare("SELECT count, window_end FROM auth_rate_limits WHERE rate_key = ?")
    .bind(key)
    .first<{ count: number; window_end: number }>();

  if (existing && existing.window_end > nowSec) {
    if (existing.count >= RATE_LIMIT_MAX_SENDS) {
      return true;
    }
    await db
      .prepare("UPDATE auth_rate_limits SET count = count + 1 WHERE rate_key = ?")
      .bind(key)
      .run();
    return false;
  }

  await db
    .prepare(
      "INSERT OR REPLACE INTO auth_rate_limits (rate_key, count, window_end) VALUES (?, 1, ?)",
    )
    .bind(key, nowSec + RATE_LIMIT_WINDOW_SEC)
    .run();
  return false;
}

async function signToken(payload: object, secret: string, domain: string): Promise<string> {
  const payloadB64 = encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret, domain, ["sign"]);
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${domain}.${payloadB64}`),
  );
  const sigB64 = encodeBase64Url(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

async function verifySignedToken<T>(
  token: string,
  secret: string,
  domain: string,
): Promise<{ valid: boolean; payload?: T; reason?: string }> {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, reason: "malformed_token" };
  }
  try {
    const key = await importHmacKey(secret, domain, ["verify"]);
    const signature = decodeBase64Url(parts[1]);
    const ok = await crypto.subtle.verify(
      "HMAC",
      key,
      signature,
      new TextEncoder().encode(`${domain}.${parts[0]}`),
    );
    if (!ok) return { valid: false, reason: "bad_signature" };
    const decoded = new TextDecoder().decode(decodeBase64Url(parts[0]));
    const payload = JSON.parse(decoded) as T;
    return { valid: true, payload };
  } catch {
    return { valid: false, reason: "verification_error" };
  }
}

async function importHmacKey(
  secret: string,
  domain: string,
  usages: Array<"sign" | "verify">,
): Promise<CryptoKey> {
  const material = new TextEncoder().encode(`${domain}:${secret}`);
  const derived = await crypto.subtle.digest("SHA-256", material);
  return crypto.subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, usages);
}

const BRAND_ICON_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' fill='%23181c23'/%3E%3Crect x='8' y='8' width='16' height='16' fill='%23f3f5f8'/%3E%3C/svg%3E";

function renderLoginPage(opts: {
  host: string;
  next: string;
  sent: boolean;
  loggedOut: boolean;
  errorCode: string;
  enabled: boolean;
}): string {
  let statusBanner = "";
  if (opts.sent) {
    statusBanner = `<p class="notice" role="status">Check your email for a sign-in link. It expires in 10 minutes.</p>`;
  } else if (opts.loggedOut) {
    statusBanner = `<p class="notice" role="status">You have been signed out.</p>`;
  } else if (opts.errorCode === "invalid" || opts.errorCode === "expired") {
    statusBanner = `<p class="notice" role="alert">That sign-in link has expired or was already used. Request a new one.</p>`;
  } else if (opts.errorCode === "email") {
    statusBanner = `<p class="notice" role="alert">Enter a valid email address.</p>`;
  } else if (!opts.enabled) {
    statusBanner = `<p class="notice" role="status">Sign-in is not enabled on this hostname.</p>`;
  }

  return renderAuthShell(
    "Sign in · Build Robots",
    `
      <div class="brand">
        <img src="${BRAND_ICON_URI}" alt="" width="28" height="28" />
        <div class="brand-text">
          <h1>Build Robots</h1>
          <p class="sub">${escapeHtml(opts.host)}</p>
        </div>
      </div>
      ${statusBanner}
      <form method="POST" action="/api/auth/request-link" class="auth-form">
        <input type="hidden" name="next" value="${escapeHtml(opts.next)}" />
        <label class="sr-only" for="email">Email address</label>
        <input
          id="email"
          name="email"
          type="email"
          inputmode="email"
          autocomplete="email"
          placeholder="Email address"
          required
          autofocus
        />
        <button type="submit">Send sign-in link</button>
      </form>
      <a class="back-link" href="/">← Back to buildrobots.us</a>
    `,
  );
}

function renderVerifyPage(opts: {
  host: string;
  valid: boolean;
  email?: string;
  token?: string;
  next?: string;
}): string {
  if (!opts.valid || !opts.token) {
    return renderAuthShell(
      "Link expired · Build Robots",
      `
        <div class="brand">
          <img src="${BRAND_ICON_URI}" alt="" width="28" height="28" />
          <div class="brand-text">
            <h1>Build Robots</h1>
            <p class="sub">${escapeHtml(opts.host)}</p>
          </div>
        </div>
        <p class="notice" role="alert">This sign-in link has expired or was already used.</p>
        <a class="btn-link" href="/login">Request a new link</a>
        <a class="back-link" href="/">← Back to buildrobots.us</a>
      `,
    );
  }

  return renderAuthShell(
    "Confirm sign in · Build Robots",
    `
      <div class="brand">
        <img src="${BRAND_ICON_URI}" alt="" width="28" height="28" />
        <div class="brand-text">
          <h1>Build Robots</h1>
          <p class="sub">${escapeHtml(opts.host)}</p>
        </div>
      </div>
      <p class="identity">${escapeHtml(opts.email ?? "")}</p>
      <form method="POST" action="/api/auth/verify" class="auth-form">
        <input type="hidden" name="token" value="${escapeHtml(opts.token)}" />
        <input type="hidden" name="next" value="${escapeHtml(opts.next ?? DEFAULT_POST_LOGIN_PATH)}" />
        <button type="submit">Continue to ${escapeHtml(opts.host)}</button>
      </form>
    `,
  );
}

function renderAuthShell(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="en" data-theme="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="color-scheme" content="dark" />
    <meta name="theme-color" content="#080a0d" />
    <link rel="icon" href="${BRAND_ICON_URI}" type="image/svg+xml" />
    <title>${escapeHtml(title)}</title>
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      :root {
        --bg: #080a0d;
        --panel: #111419;
        --input-bg: #181c23;
        --notice-bg: #181c23;
        --ink: #f3f5f8;
        --muted: rgba(243, 245, 248, 0.56);
        --btn-bg: #f3f5f8;
        --btn-bg-hover: #ffffff;
        --btn-ink: #080a0d;
      }
      html, body {
        margin: 0;
        min-height: 100%;
        background: var(--bg);
        color: var(--ink);
        font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
        -webkit-font-smoothing: antialiased;
      }
      body {
        min-height: 100dvh;
        display: grid;
        place-items: center;
        padding: 24px;
      }
      main {
        width: 100%;
        max-width: 368px;
        background: var(--panel);
        border: 0;
        border-radius: 0;
        padding: 28px 24px;
      }
      .brand {
        display: flex;
        align-items: center;
        gap: 12px;
        margin-bottom: 22px;
      }
      .brand img {
        display: block;
        flex: none;
      }
      .brand-text h1 {
        margin: 0;
        font-size: 1rem;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--ink);
      }
      .brand-text .sub {
        margin: 3px 0 0;
        font-size: 0.78rem;
        color: var(--muted);
      }
      .notice {
        margin: 0 0 16px;
        padding: 10px 12px;
        border: 0;
        background: var(--notice-bg);
        color: #d8dee6;
        font-size: 0.82rem;
        line-height: 1.45;
      }
      .identity {
        margin: 0 0 16px;
        color: var(--muted);
        font-size: 0.85rem;
        word-break: break-all;
      }
      .auth-form {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
        border: 0;
      }
      input[type="email"] {
        width: 100%;
        height: 44px;
        padding: 0 12px;
        border: 0;
        border-radius: 0;
        background: var(--input-bg);
        color: var(--ink);
        font: inherit;
        font-size: 0.92rem;
        outline: none;
      }
      input[type="email"]::placeholder {
        color: rgba(243, 245, 248, 0.36);
      }
      input[type="email"]:focus {
        background: #202630;
      }
      button, .btn-link {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 44px;
        padding: 0 14px;
        border: 0;
        border-radius: 0;
        background: var(--btn-bg);
        color: var(--btn-ink);
        font: inherit;
        font-size: 0.84rem;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        text-decoration: none;
        cursor: pointer;
        transition: background-color 120ms ease;
      }
      button:hover, .btn-link:hover {
        background: var(--btn-bg-hover);
      }
      button:focus-visible, .btn-link:focus-visible {
        outline: 2px solid #b5b5b5;
        outline-offset: 2px;
      }
      .back-link {
        display: inline-block;
        margin-top: 18px;
        color: var(--muted);
        font-size: 0.78rem;
        text-decoration: none;
      }
      .back-link:hover {
        color: var(--ink);
      }
    </style>
  </head>
  <body>
    <main>${bodyHtml}</main>
  </body>
</html>`;
}

function renderMagicLinkEmailHtml(host: string, email: string, verifyUrl: string): string {
  const safeHost = escapeHtml(host);
  const safeEmail = escapeHtml(email);
  const safeUrl = escapeHtml(verifyUrl);
  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:32px 16px;background:#080a0d;color:#f3f5f8;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:440px;margin:0 auto;background:#111419;">
      <tr>
        <td style="padding:28px 24px;">
          <div style="font-size:15px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#f3f5f8;margin-bottom:4px;">Build Robots</div>
          <div style="font-size:12px;color:#939aa5;margin-bottom:20px;">${safeHost} · ${safeEmail}</div>
          <a href="${safeUrl}" style="display:inline-block;padding:12px 20px;background:#f3f5f8;color:#080a0d;text-decoration:none;font-size:13px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;">Sign in to ${safeHost}</a>
          <p style="margin:20px 0 8px;font-size:12px;line-height:1.5;color:#939aa5;">This single-use link expires in 10 minutes. If you did not request it, you can ignore this email.</p>
          <p style="margin:0;font-size:11px;line-height:1.4;color:#656d78;word-break:break-all;">${safeUrl}</p>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

async function readFormOrJson(request: Request): Promise<Record<string, string>> {
  const contentType = (request.headers.get("Content-Type") ?? "").toLowerCase();
  if (contentType.includes("application/json")) {
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "string") out[k] = v;
        }
        return out;
      }
    } catch {
      return {};
    }
    return {};
  }
  try {
    const text = await request.text();
    const params = new URLSearchParams(text);
    const out: Record<string, string> = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function prefersJson(request: Request): boolean {
  const accept = (request.headers.get("Accept") ?? "").toLowerCase();
  const contentType = (request.headers.get("Content-Type") ?? "").toLowerCase();
  return accept.includes("application/json") || contentType.includes("application/json");
}

export async function signSessionToken(
  input: { sub: string; host: string; iat: number; exp: number },
  secret: string,
): Promise<string> {
  const payload: SessionTokenPayload = {
    typ: "session",
    sub: input.sub,
    host: input.host,
    sid: randomHex(12),
    iat: input.iat,
    exp: input.exp,
  };
  return signToken(payload, secret, "session-v1");
}

export function buildSessionCookieForHost(
  value: string,
  maxAgeSec: number,
  isSecure: boolean,
  host = "",
): string {
  return buildSessionCookie(value, maxAgeSec, isSecure, host);
}

function buildSessionCookie(value: string, maxAgeSec: number, isSecure: boolean, host = ""): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
  ];
  if (isSecure && isBuildrobotsFamilyHost(host)) {
    parts.push("Domain=.buildrobots.us");
  }
  if (isSecure) parts.push("Secure");
  return parts.join("; ");
}

function extractCookie(request: Request, name: string): string {
  const header = request.headers.get("Cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=").trim();
  }
  return "";
}

function htmlResponse(html: string, status: number): Response {
  const headers = new Headers(AUTH_SECURITY_HEADERS);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "private, no-store");
  return new Response(html, { status, headers });
}

function jsonAuthResponse(payload: unknown, status: number): Response {
  const headers = new Headers(AUTH_SECURITY_HEADERS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "private, no-store");
  return new Response(JSON.stringify(payload), { status, headers });
}

function redirectResponse(location: string, setCookie?: string): Response {
  const headers = new Headers(AUTH_SECURITY_HEADERS);
  headers.set("Location", location);
  headers.set("Cache-Control", "private, no-store");
  if (setCookie) headers.append("Set-Cookie", setCookie);
  return new Response(null, { status: 303, headers });
}

function methodNotAllowed(): Response {
  return jsonAuthResponse({ error: "Method not allowed." }, 405);
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64Url(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
