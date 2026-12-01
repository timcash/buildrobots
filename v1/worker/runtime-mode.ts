import type { SendEmailPayload } from "./auth.ts";

export type RuntimeMode = "main" | "test";

export const MODE_COOKIE_NAME = "br_mode";
export const TEST_CONTROL_HOST = "test.buildrobots.us";
export const LIVE_SITE_ORIGIN = "https://buildrobots.us";
const DEFAULT_MODE_TTL_SEC = 12 * 3600;

export interface RuntimeModeEnv {
  SESSION_SIGNING_KEY?: string;
  LIVE_CONTROL_TOKEN?: string;
  TEST_CONTROL_TOKEN?: string;
  LIVE_ORIGIN?: string;
}

export interface RuntimeEnvContext {
  mode: RuntimeMode;
  worker: string;
  catalogName: "global" | "test:global";
  r2Prefix: "live/" | "test/";
  logsNamespace: "main:logs" | "test:logs";
  emailMode: "live" | "sink";
}

function getSigningKey(env: RuntimeModeEnv): string {
  return (env.SESSION_SIGNING_KEY || env.LIVE_CONTROL_TOKEN || env.TEST_CONTROL_TOKEN || "").trim();
}

export function getModeSigningSecret(env: RuntimeModeEnv): string {
  return getSigningKey(env);
}

async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function extractCookie(request: Request, name: string): string {
  const header = request.headers.get("Cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=").trim();
  }
  return "";
}

export async function createModeToken(
  mode: RuntimeMode,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
  ttlSec = DEFAULT_MODE_TTL_SEC,
): Promise<string> {
  const exp = nowSec + ttlSec;
  const payload = `${mode}.${exp}`;
  const sig = await hmacHex(secret, `br-mode-v1:${payload}`);
  return `${payload}.${sig}`;
}

export async function verifyModeToken(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<RuntimeMode | null> {
  if (!token || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [mode, expRaw, sig] = parts as [string, string, string];
  if (mode !== "main" && mode !== "test") return null;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp <= nowSec) return null;
  const expected = await hmacHex(secret, `br-mode-v1:${mode}.${expRaw}`);
  if (!timingSafeEqual(sig, expected)) return null;
  return mode;
}

/**
 * Resolves the active runtime mode (`main` or `test`).
 * Public traffic ALWAYS fails closed to `main`.
 */
export async function resolveRuntimeMode(
  request: Request,
  env: RuntimeModeEnv,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<RuntimeMode> {
  const secret = getSigningKey(env);
  if (secret) {
    const cookieVal = extractCookie(request, MODE_COOKIE_NAME);
    if (cookieVal) {
      const verified = await verifyModeToken(cookieVal, secret, nowSec);
      if (verified) return verified;
    }
  }
  return "main";
}

export function buildModeSetCookieHeader(
  mode: RuntimeMode,
  token: string | null,
  url: URL,
  maxAgeSec = DEFAULT_MODE_TTL_SEC,
): string {
  const host = url.hostname.toLowerCase();
  const isBuildrobots = host === "buildrobots.us" || host.endsWith(".buildrobots.us");
  const isHttps = url.protocol === "https:";
  const attrs: string[] = ["Path=/", "HttpOnly"];

  if (isBuildrobots && isHttps) {
    attrs.push("Domain=.buildrobots.us");
  }
  if (isHttps) {
    attrs.push("Secure", "SameSite=None");
  } else {
    attrs.push("SameSite=Lax");
  }

  if (mode === "main" || !token) {
    attrs.push("Max-Age=0");
    return `${MODE_COOKIE_NAME}=; ${attrs.join("; ")}`;
  }
  attrs.push(`Max-Age=${maxAgeSec}`);
  return `${MODE_COOKIE_NAME}=${token}; ${attrs.join("; ")}`;
}

export function resolveEnvContext(mode: RuntimeMode): RuntimeEnvContext {
  const isTest = mode === "test";
  return {
    mode,
    worker: isTest ? "buildrobots-v1 (test-context)" : "buildrobots-v1 (main-context)",
    catalogName: isTest ? "test:global" : "global",
    r2Prefix: isTest ? "test/" : "live/",
    logsNamespace: isTest ? "test:logs" : "main:logs",
    emailMode: isTest ? "sink" : "live",
  };
}

export function modeResponseHeaders(ctx: RuntimeEnvContext): Record<string, string> {
  return {
    "X-BuildRobots-Mode": ctx.mode,
    "X-BuildRobots-Catalog": ctx.catalogName,
    "X-BuildRobots-R2-Prefix": ctx.r2Prefix,
    "X-BuildRobots-Email-Mode": ctx.emailMode,
  };
}

export interface DurableObjectStubLike {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>;
}

/**
 * Wraps email bindings in `TEST` mode so live tests never send real emails.
 */
export function createTestEmailSink(
  catalogStub: DurableObjectStubLike | null,
  channel: "join" | "auth" | "cli",
  fallbackSink?: Array<Record<string, unknown>>,
): { send: (message: SendEmailPayload | Record<string, unknown>) => Promise<void> } {
  return {
    async send(message: SendEmailPayload | Record<string, unknown>): Promise<void> {
      const m = message as Record<string, unknown>;
      const record = {
        channel,
        from: typeof m.from === "string" ? m.from : JSON.stringify(m.from ?? ""),
        to: typeof m.to === "string" ? m.to : JSON.stringify(m.to ?? ""),
        subject: typeof m.subject === "string" ? m.subject : "",
        preview: typeof m.text === "string" ? m.text.slice(0, 1000) : "",
        ts: new Date().toISOString(),
      };
      if (fallbackSink) fallbackSink.push(record);
      if (catalogStub) {
        await catalogStub
          .fetch("https://catalog.internal/test-mail-sink", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(record),
          })
          .catch(() => {});
      }
    },
  };
}
