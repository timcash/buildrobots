import {
  buildSessionCookieForHost,
  signSessionToken,
  verifySessionCookie,
  type MagicLinkEnv,
} from "./auth.ts";
import { getOwnerEmail, isSiteSuperuser } from "./accounts.ts";
import { authenticateCliOrSession, type CliAuthEnv } from "./cli-auth.ts";

export interface AgentLoginEnv extends MagicLinkEnv, CliAuthEnv {
  AGENT_LOGIN_KEYS?: string;
  OWNER_EMAIL?: string;
}

const AGENT_LOGIN_MAX_SKEW_SEC = 300;
const AGENT_SESSION_TTL_SEC = 86_400;
const SAFE_NODE_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const SAFE_NONCE_RE = /^[a-fA-F0-9_-]{16,128}$/;

const nonceTableSchema = `CREATE TABLE IF NOT EXISTS auth_agent_nonces (
  nonce TEXT PRIMARY KEY,
  node TEXT NOT NULL,
  expires_at INTEGER NOT NULL
)`;
const nonceExpIdx = `CREATE INDEX IF NOT EXISTS idx_auth_agent_nonces_exp ON auth_agent_nonces (expires_at)`;

const nonceTableInit = new WeakMap<object, Promise<unknown>>();

async function ensureNonceTable(db: NonNullable<AgentLoginEnv["SIGNUPS"]>): Promise<void> {
  if (!nonceTableInit.has(db)) {
    nonceTableInit.set(
      db,
      db.batch([db.prepare(nonceTableSchema), db.prepare(nonceExpIdx)]).catch((err) => {
        nonceTableInit.delete(db);
        throw err;
      }),
    );
  }
  await nonceTableInit.get(db);
}

export function parseAgentLoginKeys(raw: string | undefined): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [node, pub] of Object.entries(parsed)) {
      const cleanNode = node.trim();
      if (SAFE_NODE_RE.test(cleanNode) && typeof pub === "string" && pub.trim().length >= 32) {
        out[cleanNode] = pub.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function decodeBase64Std(b64: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bin = atob(b64.trim());
    const buf = new ArrayBuffer(bin.length);
    const out = new Uint8Array(buf);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function jsonResp(payload: unknown, status = 200, setCookie?: string): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (setCookie) headers.append("Set-Cookie", setCookie);
  return new Response(JSON.stringify(payload), { status, headers });
}

/**
 * Handles `GET /api/auth/me` and `POST /api/auth/agent-login` for `timcash/auth`
 * (`auth site login --site buildrobots.us` and `auth site status --site buildrobots.us`).
 */
export async function handleAgentAuthRoute(
  request: Request,
  env: AgentLoginEnv,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const host = url.hostname.toLowerCase();

  // 1. GET /api/auth/me — probed by `auth site status` and `resolveSiteBasePath`
  if (path === "/api/auth/me") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResp({ error: "Use GET." }, 405);
    }
    const session = await verifySessionCookie(request, env, host, nowSec);
    if (session.valid && session.email) {
      const superuser = env.SIGNUPS
        ? await isSiteSuperuser(env.SIGNUPS, session.email, env)
        : session.email === getOwnerEmail(env);
      return jsonResp({
        signed_in: true,
        subject: session.email,
        via: "session",
        host,
        is_superuser: superuser,
      });
    }
    const cli = await authenticateCliOrSession(request, env, nowSec);
    if (cli.ok) {
      return jsonResp({
        signed_in: true,
        subject: cli.email,
        via: cli.via,
        host,
        is_superuser: cli.isSuperuser,
      });
    }
    return jsonResp({ signed_in: false, host });
  }

  // 2. POST /api/auth/agent-login — Ed25519 challenge-free signed node login
  if (path === "/api/auth/agent-login") {
    if (request.method !== "POST") {
      return jsonResp({ ok: false, error: "Use POST." }, 405);
    }
    const secret = (env.SESSION_SIGNING_KEY ?? "").trim();
    if (secret.length < 16) {
      return jsonResp({ ok: false, error: "Session signing key not configured." }, 503);
    }
    const keyMap = parseAgentLoginKeys(env.AGENT_LOGIN_KEYS);
    if (Object.keys(keyMap).length === 0) {
      return jsonResp({ ok: false, error: "AGENT_LOGIN_KEYS not configured." }, 503);
    }

    const body = (await request.json().catch(() => null)) as {
      node?: string;
      host?: string;
      ts?: number;
      nonce?: string;
      sig?: string;
    } | null;

    const node = (body?.node ?? "").trim();
    const bodyHost = (body?.host ?? "").trim().toLowerCase();
    const ts = Number(body?.ts ?? 0);
    const nonce = (body?.nonce ?? "").trim();
    const sigB64 = (body?.sig ?? "").trim();

    if (!SAFE_NODE_RE.test(node) || !keyMap[node]) {
      return jsonResp({ ok: false, error: "Unknown or unauthorized node." }, 403);
    }
    if (bodyHost !== host) {
      return jsonResp({ ok: false, error: "Host mismatch." }, 403);
    }
    if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > AGENT_LOGIN_MAX_SKEW_SEC) {
      return jsonResp({ ok: false, error: "Timestamp outside allowed window." }, 401);
    }
    if (!SAFE_NONCE_RE.test(nonce)) {
      return jsonResp({ ok: false, error: "Invalid nonce." }, 400);
    }

    const pubBytes = decodeBase64Std(keyMap[node]!);
    const sigBytes = decodeBase64Std(sigB64);
    if (!pubBytes || pubBytes.byteLength !== 32 || !sigBytes || sigBytes.byteLength !== 64) {
      return jsonResp({ ok: false, error: "Invalid Ed25519 key or signature encoding." }, 400);
    }

    const canonical = `agent-login-v1|${bodyHost}|${node}|${ts}|${nonce}`;
    let valid = false;
    try {
      const cryptoKey = await crypto.subtle.importKey(
        "raw",
        pubBytes,
        { name: "Ed25519" },
        false,
        ["verify"],
      );
      valid = await crypto.subtle.verify(
        "Ed25519",
        cryptoKey,
        sigBytes,
        new TextEncoder().encode(canonical),
      );
    } catch {
      valid = false;
    }

    if (!valid) {
      return jsonResp({ ok: false, error: "Ed25519 signature verification failed." }, 401);
    }

    // Replay check in D1
    if (env.SIGNUPS) {
      await ensureNonceTable(env.SIGNUPS);
      const existing = await env.SIGNUPS
        .prepare("SELECT nonce FROM auth_agent_nonces WHERE nonce = ? LIMIT 1")
        .bind(nonce)
        .first<{ nonce: string }>();
      if (existing) {
        return jsonResp({ ok: false, error: "Nonce already used." }, 401);
      }
      await env.SIGNUPS.batch([
        env.SIGNUPS.prepare("DELETE FROM auth_agent_nonces WHERE expires_at <= ?").bind(nowSec),
        env.SIGNUPS
          .prepare("INSERT INTO auth_agent_nonces (nonce, node, expires_at) VALUES (?, ?, ?)")
          .bind(nonce, node, nowSec + AGENT_LOGIN_MAX_SKEW_SEC * 2),
      ]);
    }

    const owner = getOwnerEmail(env);
    const exp = nowSec + AGENT_SESSION_TTL_SEC;
    const sessionToken = await signSessionToken(
      { sub: owner, host, iat: nowSec, exp },
      secret,
    );
    const cookie = buildSessionCookieForHost(sessionToken, AGENT_SESSION_TTL_SEC, url.protocol === "https:", host);

    return jsonResp(
      {
        ok: true,
        signed_in: true,
        subject: owner,
        node,
        host,
        exp,
        expires_at: new Date(exp * 1000).toISOString(),
      },
      200,
      cookie,
    );
  }

  return null;
}
