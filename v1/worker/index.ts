import { JOIN_REQUEST, deliverJoinEmail, joinEmailSchema, notificationID, retryJoinEmails, type Database, type JoinEmail, type Submission } from "./join-email.ts";
import { resolveRenderModelRoute } from "./render-models.ts";
import {
  buildLoginRedirectUrl,
  handleAuthRoute,
  isMagicLinkEnabledForHost,
  sendInviteMagicLink,
  verifySessionCookie,
  type MagicLinkEnv,
} from "./auth.ts";
import {
  getOrCreateUserProfile,
  loadUserHistoryAndStats,
  updateUserProfile,
} from "./user.ts";
import {
  bulkUpdatePermissions,
  canUserAccessPage,
  checkUserPromptQuota,
  deleteAccessGroup,
  detectPromptCloudUsage,
  getEffectiveUserLimits,
  getInvitedUser,
  getUserAccessSummary,
  getUserDailyUsage,
  isAdminEmail,
  loadAdminOverview,
  pageSlugFromPath,
  parseOptionalLimit,
  recordUsageEntry,
  resetUserDailyUsage,
  setGroupPagePermission,
  setUserGroupMembership,
  setUserGroups,
  setUserPagePermission,
  updateGlobalRateLimits,
  updateUserControlRecord,
  upsertAccessGroup,
  upsertInvitedUser,
} from "./admin.ts";
import {
  canUserAccessToolViaAccounts,
  hasTestWorkbenchAccess,
  isEmailMemberOfAnyAccount,
  isSiteSuperuser,
  listUserAccountMemberships,
} from "./accounts.ts";
import { handleCliAuthRoute } from "./cli-auth.ts";
import { handleAgentAuthRoute } from "./agent-login.ts";
import { handleAccountRoute } from "./account-pages.ts";
import {
  getCatalogStub,
  handleLiveCodeRoute,
  tryServeLaneAsset,
  type R2BucketLike,
} from "./live-code.ts";
import {
  MEMBER_TOOLS_CATALOG,
  createAnnualCheckoutSession,
  getMemberSubscription,
  handleBillingRoute,
  isStripeConfigured,
  type BillingEnv,
} from "./billing.ts";
import {
  createTestEmailSink,
  modeResponseHeaders,
  resolveEnvContext,
  resolveRuntimeMode,
  type DurableObjectStubLike,
} from "./runtime-mode.ts";
import { handleTestControlRoute } from "./test-control.ts";
export { SiteCatalog } from "./site-catalog.ts";

export interface Env extends BillingEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  SIGNUPS: Database;
  SIGNUP_LIMIT: {
    limit(input: { key: string }): Promise<{ success: boolean }>;
  };
  REGISTRY?: R2BucketLike;
  SITE_CATALOG?: {
    idFromName(name: string): unknown;
    get(id: unknown): DurableObjectStubLike;
  };
  BROWSER?: unknown;
  OWNER_EMAIL?: string;
  LIVE_ORIGIN?: string;
  AGENT_LOGIN_KEYS?: string;
  LIVE_CONTROL_TOKEN?: string;
  TEST_CONTROL_TOKEN?: string;
  PREVIEW_ORIGINS?: string;
  JOIN_EMAIL?: { send(message: JoinEmail): Promise<unknown> };
  LEGION_RENDER_ORIGIN?: string;
  RENDER_AGENT_TOKEN?: string;
  RENDER_WAKE_WEBHOOK_URL?: string;
  RENDER_WAKE_TOKEN?: string;
  GCP_RENDER_PROJECT?: string;
  GCP_RENDER_ZONE?: string;
  GCP_RENDER_INSTANCE?: string;
  GCP_RENDER_SA_JSON?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
}

async function canUserAccessToolEffective(
  env: Env,
  rawEmail: string | null | undefined,
  pageSlug: string,
): Promise<boolean> {
  const email = (rawEmail ?? "").trim().toLowerCase();
  if (!email || !env.SIGNUPS) return true;
  if (await isSiteSuperuser(env.SIGNUPS, email, env)) return true;
  const viaAccount = await canUserAccessToolViaAccounts(env.SIGNUPS, email, pageSlug, env);
  if (viaAccount) return true;
  const legacyInvite = await getInvitedUser(env.SIGNUPS, email).catch(() => null);
  const inAnyAccount = await isEmailMemberOfAnyAccount(env.SIGNUPS, email, env).catch(() => false);
  const paidMember = await getMemberSubscription(env.SIGNUPS, email).catch(() => null);
  // If managed solely through a tenant account or annual membership (not legacy global invite), deny tools not explicitly granted.
  if ((inAnyAccount || paidMember) && !legacyInvite) {
    return false;
  }
  return canUserAccessPage(env.SIGNUPS, email, pageSlug);
}
// consent_version is kept for schema compatibility and as historical evidence. Values starting
// "buildrobots-interest-" record the email-updates consent given on the earlier newsletter forms.
// Contacts first created by the join form get JOIN_REQUEST ("join-request-..."), which records a
// join request and no consent to email updates. A later join request never overwrites the value.
const contactSchema = `CREATE TABLE IF NOT EXISTS signups (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
  component TEXT NOT NULL, roles TEXT NOT NULL, message TEXT NOT NULL,
  consent_version TEXT NOT NULL, source TEXT NOT NULL, building TEXT NOT NULL DEFAULT ''
)`;
// Contacts saved before the building question existed get an empty answer.
const addBuilding = `ALTER TABLE signups ADD COLUMN building TEXT NOT NULL DEFAULT ''`;
const messageSchema = `CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, signup_id TEXT NOT NULL REFERENCES signups(id),
  created_at TEXT NOT NULL, component TEXT NOT NULL, roles TEXT NOT NULL,
  message TEXT NOT NULL, source TEXT NOT NULL,
  UNIQUE(signup_id, message, component, roles, source)
)`;
const backfillMessages = `INSERT OR IGNORE INTO messages
  (id,signup_id,created_at,component,roles,message,source)
  SELECT id,id,created_at,component,roles,message,source FROM signups WHERE message <> ''`;
const roles = ["builder", "venture", "media", "policy", "investor"];
const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const initialized = new WeakMap<Database, Promise<unknown>>();
const renderThumbnailsInitialized = new WeakMap<Database, Promise<unknown>>();
const renderHiddenInitialized = new WeakMap<Database, Promise<unknown>>();
const renderChatLogsInitialized = new WeakMap<Database, Promise<unknown>>();
const siteContentInitialized = new WeakMap<Database, Promise<unknown>>();
const SITE_EDITOR_EMAIL = "timcash@gmail.com";
const renderThumbnailSchema = `CREATE TABLE IF NOT EXISTS render_thumbnails (
  scene_id TEXT PRIMARY KEY,
  frame_time REAL NOT NULL,
  image_data TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;
const renderHiddenSchema = `CREATE TABLE IF NOT EXISTS render_hidden (
  scene_id TEXT PRIMARY KEY,
  hidden_at TEXT NOT NULL
)`;
const renderChatLogsSchema = `CREATE TABLE IF NOT EXISTS render_chat_logs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_email TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  region_code TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  postal_code TEXT NOT NULL DEFAULT '',
  latitude TEXT NOT NULL DEFAULT '',
  longitude TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT '',
  continent TEXT NOT NULL DEFAULT '',
  colo TEXT NOT NULL DEFAULT '',
  asn TEXT NOT NULL DEFAULT '',
  as_organization TEXT NOT NULL DEFAULT '',
  geo_json TEXT NOT NULL DEFAULT '{}',
  user_agent TEXT NOT NULL DEFAULT '',
  scene_id TEXT NOT NULL DEFAULT '',
  blend TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'render',
  agent TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL,
  job_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'submitted',
  upstream_status INTEGER NOT NULL DEFAULT 0,
  response_text TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT ''
)`;
const renderChatLogsCreatedIdx = `CREATE INDEX IF NOT EXISTS idx_render_chat_logs_created_at ON render_chat_logs (created_at DESC)`;
const renderChatLogsJobIdx = `CREATE INDEX IF NOT EXISTS idx_render_chat_logs_job_id ON render_chat_logs (job_id)`;
const renderChatLogsSceneIdx = `CREATE INDEX IF NOT EXISTS idx_render_chat_logs_scene_created ON render_chat_logs (scene_id, created_at DESC)`;
const siteContentSchema = `CREATE TABLE IF NOT EXISTS site_content (
  content_key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
)`;

async function ensureRenderThumbnailsTable(db: Database): Promise<void> {
  if (!renderThumbnailsInitialized.has(db)) {
    renderThumbnailsInitialized.set(
      db,
      db.prepare(renderThumbnailSchema).run().catch((err) => {
        renderThumbnailsInitialized.delete(db);
        throw err;
      }),
    );
  }
  await renderThumbnailsInitialized.get(db);
}

async function ensureRenderHiddenTable(db: Database): Promise<void> {
  if (!renderHiddenInitialized.has(db)) {
    renderHiddenInitialized.set(
      db,
      db.prepare(renderHiddenSchema).run().catch((err) => {
        renderHiddenInitialized.delete(db);
        throw err;
      }),
    );
  }
  await renderHiddenInitialized.get(db);
}

async function ensureRenderChatLogsTable(db: Database): Promise<void> {
  if (!renderChatLogsInitialized.has(db)) {
    renderChatLogsInitialized.set(
      db,
      db
        .batch([
          db.prepare(renderChatLogsSchema),
          db.prepare(renderChatLogsCreatedIdx),
          db.prepare(renderChatLogsJobIdx),
          db.prepare(renderChatLogsSceneIdx),
        ])
        .then(async () => {
          const columns = await db.prepare("PRAGMA table_info(render_chat_logs)").all<{ name: string }>();
          const existing = new Set(columns.results.map((column) => column.name));
          if (!existing.has("effort")) {
            await db.prepare("ALTER TABLE render_chat_logs ADD COLUMN effort TEXT NOT NULL DEFAULT ''").run().catch((err) => {
              if (!/duplicate column/i.test(String(err))) throw err;
            });
          }
          if (!existing.has("kind")) {
            await db.prepare("ALTER TABLE render_chat_logs ADD COLUMN kind TEXT NOT NULL DEFAULT 'render'").run().catch((err) => {
              if (!/duplicate column/i.test(String(err))) throw err;
            });
          }
        })
        .catch((err) => {
          renderChatLogsInitialized.delete(db);
          throw err;
        }),
    );
  }
  await renderChatLogsInitialized.get(db);
}

async function ensureSiteContentTable(db: Database): Promise<void> {
  if (!siteContentInitialized.has(db)) {
    siteContentInitialized.set(
      db,
      db.prepare(siteContentSchema).run().catch((err) => {
        siteContentInitialized.delete(db);
        throw err;
      }),
    );
  }
  await siteContentInitialized.get(db);
}

function escapeHtmlText(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] ?? ch));
}

export function applySiteContentToHtml(html: string, content: Record<string, string>): string {
  const keys = Object.keys(content);
  if (keys.length === 0) return html;
  return html.replace(
    /(<[a-z0-9]+\b[^>]*\bdata-content-key="([a-z0-9._-]+)"[^>]*>)([^<]*)(<\/[a-z0-9]+>)/gi,
    (match, openTag: string, key: string, _inner: string, closeTag: string) => {
      if (!Object.prototype.hasOwnProperty.call(content, key)) return match;
      return `${openTag}${escapeHtmlText(content[key])}${closeTag}`;
    },
  );
}
async function body(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("empty");
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    bytes += next.value.length;
    if (bytes > 8192) {
      await reader.cancel();
      throw new Error("large");
    }
    chunks.push(next.value);
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  const value: unknown = JSON.parse(new TextDecoder().decode(data));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid");
  return value as Record<string, unknown>;
}
export async function signup(
  request: Request,
  env: Env,
  runtimeMode: "main" | "test" = "main",
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "Use POST." }, 405);
  const url = new URL(request.url),
    origin = request.headers.get("Origin");
  const local = ["127.0.0.1", "localhost"].includes(url.hostname);
  let allowed = origin === url.origin;
  if (origin && env.PREVIEW_ORIGINS?.split(",").includes(origin))
    allowed = true;
  if (local && origin) {
    try {
      allowed = ["127.0.0.1", "localhost", "legion.tail3786ed.ts.net"].includes(
        new URL(origin).hostname,
      );
    } catch {
      allowed = false;
    }
  }
  if (!origin || !allowed)
    return json({ error: "Please submit from this website." }, 403);
  if (!request.headers.get("Content-Type")?.startsWith("application/json"))
    return json({ error: "Unsupported request." }, 415);
  try {
    const key = request.headers.get("CF-Connecting-IP") || "local-preview";
    if (!(await env.SIGNUP_LIMIT.limit({ key })).success)
      return json({ error: "Please wait a minute before trying again." }, 429);
    let data: Record<string, unknown>;
    try {
      data = await body(request);
    } catch {
      return json({ error: "Please check your details and retry." }, 400);
    }
    const email =
      typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
      return json({ error: "Enter a valid email address." }, 400);
    // A join request asks for no consent. A `consent` value sent by an old cached page is ignored, not recorded.
    const fields: Record<string, string> = {};
    for (const [field, max] of [
      ["component", 120],
      ["building", 200],
      ["message", 600],
    ] as const) {
      const value = data[field] ?? "";
      if (
        typeof value !== "string" ||
        value.length > max ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)
      )
        return json({ error: `Please check your ${field}.` }, 400);
      fields[field] = value.trim();
    }
    if (
      !Array.isArray(data.roles) ||
      data.roles.length > roles.length ||
      data.roles.some(
        (role) => typeof role !== "string" || !roles.includes(role),
      )
    )
      return json({ error: "Choose one of the listed roles." }, 400);
    if (data.website) return json({ ok: true }, 202);
    if (!initialized.has(env.SIGNUPS))
      initialized.set(
        env.SIGNUPS,
        env.SIGNUPS.batch([
          env.SIGNUPS.prepare(contactSchema),
          env.SIGNUPS.prepare(messageSchema),
          env.SIGNUPS.prepare(backfillMessages),
          env.SIGNUPS.prepare(joinEmailSchema),
        ])
          .then(async () => {
            const columns = await env.SIGNUPS.prepare("PRAGMA table_info(signups)").all<{ name: string }>();
            if (columns.results.some((column) => column.name === "building")) return;
            // Another isolate may add the column first.
            await env.SIGNUPS.prepare(addBuilding).run().catch((error) => {
              if (!/duplicate column/i.test(String(error))) throw error;
            });
          })
          .catch((error) => {
            initialized.delete(env.SIGNUPS);
            throw error;
          }),
      );
    await initialized.get(env.SIGNUPS);
    const createdAt = new Date().toISOString();
    const selectedRoles = [...new Set(data.roles)].sort().join(",");
    const submission: Submission = {
      email, component: fields.component, building: fields.building, roles: selectedRoles, message: fields.message,
      request: JOIN_REQUEST, source: url.hostname, submitted_at: createdAt,
    };
    const emailID = await notificationID(submission);
    await env.SIGNUPS.batch([
      // An existing contact keeps its original consent_version: historical consent is neither
      // erased nor extended to this request.
      env.SIGNUPS.prepare(
        `INSERT INTO signups (id,email,created_at,component,building,roles,message,consent_version,source)
         VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(email) DO UPDATE SET
         component=excluded.component,building=excluded.building,roles=excluded.roles,message=excluded.message,
         source=excluded.source`,
      ).bind(
        crypto.randomUUID(), email, createdAt, fields.component, fields.building, selectedRoles,
        fields.message, JOIN_REQUEST, url.hostname,
      ),
      env.SIGNUPS.prepare(
        `INSERT OR IGNORE INTO messages (id,signup_id,created_at,component,roles,message,source)
         SELECT ?,id,?,?,?,?,? FROM signups WHERE email=? AND ? <> ''`,
      ).bind(
        crypto.randomUUID(), createdAt, fields.component, selectedRoles,
        fields.message, url.hostname, email, fields.message,
      ),
      env.SIGNUPS.prepare(`INSERT OR IGNORE INTO signup_email_outbox (id,payload,created_at) VALUES (?,?,?)`)
        .bind(emailID, JSON.stringify(submission), createdAt),
    ]);
    await deliverJoinEmail(emailID, env);
    if (isStripeConfigured(env, runtimeMode)) {
      const checkout = await createAnnualCheckoutSession(
        env,
        { origin: url.origin, email, building: fields.building, role: selectedRoles },
        runtimeMode,
      );
      if (checkout.ok) {
        return json({ ok: true, checkout_url: checkout.url }, 202);
      }
    }
    return json({ ok: true }, 202);
  } catch {
    return json(
      { error: "Your request could not be saved. Please try again shortly." },
      503,
    );
  }
}
interface AccessJwksCache {
  domain: string;
  expiresAt: number;
  keys: JsonWebKey[];
}

let accessJwksCache: AccessJwksCache | null = null;

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function readAccessJwtFromRequest(request: Request): string {
  const headerJwt = request.headers.get("Cf-Access-Jwt-Assertion")?.trim();
  if (headerJwt) return headerJwt;
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith("CF_Authorization=")) {
      return trimmed.slice("CF_Authorization=".length).trim();
    }
  }
  return "";
}

export async function verifyCloudflareAccessJwt(
  jwt: string,
  teamDomain: string,
  expectedAud: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; email?: string; userId?: string }> {
  const parts = jwt.split(".");
  if (parts.length !== 3) return { ok: false };
  try {
    const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0]))) as { alg?: string; kid?: string };
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1]))) as {
      aud?: string | string[];
      exp?: number;
      email?: string;
      sub?: string;
    };
    if (header.alg !== "RS256" || !header.kid) return { ok: false };
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number" || payload.exp <= now) return { ok: false };
    const audOk = Array.isArray(payload.aud)
      ? payload.aud.includes(expectedAud)
      : payload.aud === expectedAud;
    if (!audOk) return { ok: false };

    const cleanDomain = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    let keys: JsonWebKey[];
    if (accessJwksCache && accessJwksCache.domain === cleanDomain && accessJwksCache.expiresAt > Date.now()) {
      keys = accessJwksCache.keys;
    } else {
      const certsRes = await fetchFn(`https://${cleanDomain}/cdn-cgi/access/certs`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!certsRes.ok) return { ok: false };
      const jwks = (await certsRes.json()) as { keys?: JsonWebKey[] };
      if (!Array.isArray(jwks.keys)) return { ok: false };
      keys = jwks.keys;
      accessJwksCache = { domain: cleanDomain, expiresAt: Date.now() + 10 * 60 * 1000, keys };
    }

    const jwk = keys.find((k) => (k as { kid?: string }).kid === header.kid);
    if (!jwk) return { ok: false };
    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const sig = base64UrlToBytes(parts[2]);
    const signedData = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, sig, signedData);
    if (!valid) return { ok: false };
    const email = typeof payload.email === "string" ? payload.email : undefined;
    const userId = typeof payload.sub === "string" && payload.sub.trim() ? payload.sub.trim() : email;
    return { ok: true, email, userId };
  } catch {
    return { ok: false };
  }
}

interface RenderAuthUser {
  userId: string;
  email: string;
}

interface RequestGeoMetadata {
  ipAddress: string;
  country: string;
  region: string;
  regionCode: string;
  city: string;
  postalCode: string;
  latitude: string;
  longitude: string;
  timezone: string;
  continent: string;
  colo: string;
  asn: string;
  asOrganization: string;
  geoJson: string;
  userAgent: string;
}

function cfString(value: unknown): string {
  if (typeof value === "string") return value.trim().slice(0, 200);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function extractRequestGeo(request: Request): RequestGeoMetadata {
  const cf = (request as Request & { cf?: Record<string, unknown> }).cf;
  const ipAddress =
    request.headers.get("CF-Connecting-IP")?.trim() ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "unknown";
  const country = cfString(cf?.country) || request.headers.get("CF-IPCountry")?.trim() || "";
  const region = cfString(cf?.region);
  const regionCode = cfString(cf?.regionCode);
  const city = cfString(cf?.city);
  const postalCode = cfString(cf?.postalCode);
  const latitude = cfString(cf?.latitude);
  const longitude = cfString(cf?.longitude);
  const timezone = cfString(cf?.timezone);
  const continent = cfString(cf?.continent);
  const colo = cfString(cf?.colo);
  const asn = cfString(cf?.asn);
  const asOrganization = cfString(cf?.asOrganization);
  const geoJson = JSON.stringify({
    country,
    region,
    region_code: regionCode,
    city,
    postal_code: postalCode,
    latitude,
    longitude,
    timezone,
    continent,
    colo,
    asn,
    as_organization: asOrganization,
  });
  const userAgent = (request.headers.get("User-Agent") || "").slice(0, 512);
  return {
    ipAddress: ipAddress.slice(0, 128),
    country,
    region,
    regionCode,
    city,
    postalCode,
    latitude,
    longitude,
    timezone,
    continent,
    colo,
    asn,
    asOrganization,
    geoJson,
    userAgent,
  };
}

async function authenticateRenderRequest(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<{ error: Response } | { user: RenderAuthUser }> {
  const host = new URL(request.url).hostname.toLowerCase();
  const magicLinkEnabled = isMagicLinkEnabledForHost(env, host);
  if (magicLinkEnabled) {
    const session = await verifySessionCookie(request, env, host);
    if (session.valid && session.email) {
      return { user: { userId: session.email, email: session.email } };
    }
  }

  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim() || "";
  const expectedAud = env.CF_ACCESS_AUD?.trim() || "";
  if (teamDomain && expectedAud) {
    const jwt = readAccessJwtFromRequest(request);
    if (jwt) {
      const check = await verifyCloudflareAccessJwt(jwt, teamDomain, expectedAud, fetchFn);
      if (check.ok) {
        const email = (check.email || request.headers.get("Cf-Access-Authenticated-User-Email") || "").trim();
        const userId = (check.userId || request.headers.get("Cf-Access-Authenticated-User-Id") || email || "authenticated").trim();
        return { user: { userId, email } };
      }
      if (!magicLinkEnabled) {
        return { error: json({ error: "Invalid or expired Cloudflare Access session." }, 401) };
      }
    } else if (!magicLinkEnabled) {
      return { error: json({ error: "Cloudflare Access sign-in required." }, 401) };
    }
  }

  if (magicLinkEnabled) {
    return { error: json({ error: "Sign-in required.", login_url: "/login" }, 401) };
  }

  const email = (request.headers.get("Cf-Access-Authenticated-User-Email") || "").trim();
  const userId = (request.headers.get("Cf-Access-Authenticated-User-Id") || email || "local-dev").trim();
  return { user: { userId, email } };
}

function isAllowedRenderOrigin(request: Request, env: Env): boolean {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (!origin) return true; // non-browser or same-origin without Origin header
  if (origin === url.origin) return true;
  if (env.PREVIEW_ORIGINS?.split(",").includes(origin)) return true;
  const local = ["127.0.0.1", "localhost"].includes(url.hostname);
  if (local) {
    try {
      return ["127.0.0.1", "localhost", "legion.tail3786ed.ts.net"].includes(new URL(origin).hostname);
    } catch {
      return false;
    }
  }
  return false;
}

async function requireRenderAuth(request: Request, env: Env, fetchFn: typeof fetch = fetch): Promise<Response | null> {
  const auth = await authenticateRenderRequest(request, env, fetchFn);
  if ("error" in auth) return auth.error;
  if (auth.user.email && env.SIGNUPS) {
    const allowed = await canUserAccessToolEffective(env, auth.user.email, "render");
    if (!allowed) return json({ error: 'Access to "render" is not enabled for your account.' }, 403);
  }
  return null;
}

function extractRenderToken(request: Request): string {
  const headerToken = request.headers.get("X-Render-Token")?.trim();
  if (headerToken) return headerToken;
  const auth = request.headers.get("Authorization")?.trim() || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return "";
}

function hasValidWorkerToken(request: Request, env: Env): boolean {
  const expected = env.RENDER_AGENT_TOKEN?.trim() || "";
  if (!expected) return false;
  const provided = extractRenderToken(request);
  return Boolean(provided && provided === expected);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToPkcs8Bytes(pem: string): ArrayBuffer {
  const clean = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export function isRenderAutoscaleConfigured(env: Env): boolean {
  if (env.RENDER_WAKE_WEBHOOK_URL?.trim()) return true;
  return Boolean(
    env.GCP_RENDER_PROJECT?.trim() &&
      env.GCP_RENDER_ZONE?.trim() &&
      env.GCP_RENDER_INSTANCE?.trim() &&
      env.GCP_RENDER_SA_JSON?.trim(),
  );
}

export async function triggerRenderNodeWakeup(
  env: Env,
  job: { id: string; agent: string; model: string; effort: string; scene_id: string; blend: string },
  fetchFn: typeof fetch = fetch,
): Promise<{ triggered: boolean; provider: "webhook" | "gcp" | "none"; error?: string }> {
  const webhookUrl = env.RENDER_WAKE_WEBHOOK_URL?.trim() || "";
  if (webhookUrl) {
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const wakeToken = env.RENDER_WAKE_TOKEN?.trim() || env.RENDER_AGENT_TOKEN?.trim() || "";
      if (wakeToken) headers["X-Render-Token"] = wakeToken;
      const res = await fetchFn(webhookUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ event: "render.job.queued", idle_shutdown_seconds: 120, job }),
        signal: AbortSignal.timeout(8000),
      });
      return res.ok
        ? { triggered: true, provider: "webhook" }
        : { triggered: false, provider: "webhook", error: `HTTP ${res.status}` };
    } catch (err) {
      return { triggered: false, provider: "webhook", error: err instanceof Error ? err.message : String(err) };
    }
  }

  const project = env.GCP_RENDER_PROJECT?.trim() || "";
  const zone = env.GCP_RENDER_ZONE?.trim() || "";
  const instance = env.GCP_RENDER_INSTANCE?.trim() || "";
  const saRaw = env.GCP_RENDER_SA_JSON?.trim() || "";
  if (!project || !zone || !instance || !saRaw) {
    return { triggered: false, provider: "none" };
  }

  try {
    const sa = JSON.parse(saRaw) as { client_email?: string; private_key?: string; token_uri?: string };
    if (!sa.client_email || !sa.private_key) {
      return { triggered: false, provider: "gcp", error: "Invalid GCP_RENDER_SA_JSON" };
    }
    const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
    const now = Math.floor(Date.now() / 1000);
    const enc = new TextEncoder();
    const jwtHeader = bytesToBase64Url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
    const jwtPayload = bytesToBase64Url(
      enc.encode(
        JSON.stringify({
          iss: sa.client_email,
          scope: "https://www.googleapis.com/auth/compute",
          aud: tokenUri,
          iat: now,
          exp: now + 300,
        }),
      ),
    );
    const key = await crypto.subtle.importKey(
      "pkcs8",
      pemToPkcs8Bytes(sa.private_key),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(`${jwtHeader}.${jwtPayload}`)),
    );
    const assertion = `${jwtHeader}.${jwtPayload}.${bytesToBase64Url(sig)}`;

    const tokenRes = await fetchFn(tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
      signal: AbortSignal.timeout(8000),
    });
    if (!tokenRes.ok) {
      return { triggered: false, provider: "gcp", error: `OAuth HTTP ${tokenRes.status}` };
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      return { triggered: false, provider: "gcp", error: "Missing OAuth access_token" };
    }

    const startUrl = `https://compute.googleapis.com/compute/v1/projects/${encodeURIComponent(project)}/zones/${encodeURIComponent(zone)}/instances/${encodeURIComponent(instance)}/start`;
    const startRes = await fetchFn(startUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(8000),
    });
    return startRes.ok
      ? { triggered: true, provider: "gcp" }
      : { triggered: false, provider: "gcp", error: `Compute start HTTP ${startRes.status}` };
  } catch (err) {
    return { triggered: false, provider: "gcp", error: err instanceof Error ? err.message : String(err) };
  }
}

function safeParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function formatUpstreamError(status: number, bodyText: string): string {
  const trimmed = bodyText.replace(/\s+/g, " ").trim();
  const cfError = /^error code:\s*(\d+)/i.exec(trimmed);
  if (cfError) {
    return `Legion render backend is offline (Cloudflare error ${cfError[1]}, HTTP ${status}).`;
  }
  if (status === 530 || status === 502 || status === 503 || status === 504) {
    return `Legion render backend is unreachable (HTTP ${status}).`;
  }
  if (trimmed && !/^</.test(trimmed)) {
    return `Legion render backend error (HTTP ${status}): ${trimmed.slice(0, 180)}`;
  }
  return `Legion render backend returned an unexpected response (HTTP ${status}).`;
}

async function proxyLegionJson(url: string, init: RequestInit, fetchFn: typeof fetch = fetch): Promise<Response> {
  const upstream = await fetchFn(url, init);
  const text = await upstream.text();
  const parsed = safeParseJson(text);
  if (!parsed.ok) {
    const status = upstream.status >= 500 || upstream.status === 0 ? 503 : upstream.status;
    return json(
      {
        ok: false,
        offline: true,
        error: formatUpstreamError(upstream.status, text),
        upstream_status: upstream.status,
      },
      status,
    );
  }
  return new Response(text, {
    status: upstream.status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function truncateText(value: string, max = 32768): string {
  return value.length > max ? value.slice(0, max) : value;
}

export async function handleRenderApi(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
  ctx?: { waitUntil(task: Promise<unknown>): void },
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const origin = env.LEGION_RENDER_ORIGIN?.trim().replace(/\/+$/, "") || "";

  if (path === "/api/render/catalog") {
    if (request.method !== "GET") return json({ error: "Use GET." }, 405);
    if (origin) {
      try {
        const res = await fetchFn(`${origin}/api/render/catalog`, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          const text = await res.text();
          return new Response(text, {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
      } catch {
        // Fall through to bundled static catalog when Legion is unreachable.
      }
    }
    const fallback = await env.ASSETS.fetch(
      new Request(new URL("/render/blender-index.json", request.url), { method: "GET" }),
    );
    return new Response(fallback.body, {
      status: fallback.status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (path === "/api/render/chats") {
    const auth = await authenticateRenderRequest(request, env, fetchFn);
    if ("error" in auth) return auth.error;
    if (auth.user.email && env.SIGNUPS) {
      const allowed = await canUserAccessPage(env.SIGNUPS, auth.user.email, "render");
      if (!allowed) return json({ error: 'Access to "render" is not enabled for your account.' }, 403);
    }

    type ChatRow = {
      id: string;
      created_at: string;
      updated_at: string;
      user_id: string;
      user_email: string;
      ip_address: string;
      country: string;
      region: string;
      region_code: string;
      city: string;
      postal_code: string;
      latitude: string;
      longitude: string;
      timezone: string;
      continent: string;
      colo: string;
      asn: string;
      as_organization: string;
      geo_json: string;
      user_agent: string;
      scene_id: string;
      blend: string;
      kind: string;
      agent: string;
      model: string;
      effort: string;
      mode: string;
      prompt: string;
      job_id: string;
      status: string;
      upstream_status: number;
      response_text: string;
      error: string;
    };

    const hydrateChat = (row: ChatRow) => {
      let geo: Record<string, unknown> = {};
      try {
        geo = JSON.parse(row.geo_json) as Record<string, unknown>;
      } catch {
        geo = {};
      }
      return { ...row, kind: row.kind || "render", geo };
    };

    if (request.method === "GET") {
      const rawLimit = Number(url.searchParams.get("limit") || "50");
      const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 50;
      const sceneFilter = (url.searchParams.get("scene_id") || "").trim();
      const blendFilter = (url.searchParams.get("blend") || "").trim().toLowerCase();
      try {
        await ensureRenderChatLogsTable(env.SIGNUPS);
        const stmt =
          sceneFilter && blendFilter
            ? env.SIGNUPS.prepare(
                "SELECT * FROM render_chat_logs WHERE scene_id = ? OR LOWER(blend) = ? ORDER BY created_at DESC LIMIT ?",
              ).bind(sceneFilter, blendFilter, limit)
            : sceneFilter
              ? env.SIGNUPS.prepare(
                  "SELECT * FROM render_chat_logs WHERE scene_id = ? ORDER BY created_at DESC LIMIT ?",
                ).bind(sceneFilter, limit)
              : env.SIGNUPS.prepare(
                  "SELECT * FROM render_chat_logs ORDER BY created_at DESC LIMIT ?",
                ).bind(limit);
        const { results } = await stmt.all<ChatRow>();
        return json({ chats: results.map(hydrateChat) });
      } catch {
        return json({ chats: [] });
      }
    }

    if (request.method === "POST") {
      if (!isAllowedRenderOrigin(request, env)) {
        return json({ error: "Please submit from this website." }, 403);
      }
      const ip = request.headers.get("CF-Connecting-IP") || "local-preview";
      if (!(await env.SIGNUP_LIMIT.limit({ key: `render-chat:${ip}` })).success) {
        return json({ error: "Rate limit reached. Please wait a minute." }, 429);
      }
      const rawBody = await request.text();
      if (rawBody.length > 16384) {
        return json({ error: "Message payload too large." }, 413);
      }
      let parsedBody: Record<string, unknown>;
      try {
        const val = JSON.parse(rawBody) as unknown;
        if (!val || typeof val !== "object" || Array.isArray(val)) throw new Error("invalid");
        parsedBody = val as Record<string, unknown>;
      } catch {
        return json({ error: "Invalid JSON payload." }, 400);
      }
      const sceneId = typeof parsedBody.scene_id === "string" ? parsedBody.scene_id.trim().slice(0, 160) : "";
      const blend = typeof parsedBody.blend === "string" ? parsedBody.blend.trim().slice(0, 512) : "";
      const message =
        typeof parsedBody.message === "string"
          ? parsedBody.message.trim().slice(0, 4000)
          : typeof parsedBody.prompt === "string"
            ? parsedBody.prompt.trim().slice(0, 4000)
            : "";
      if (!sceneId) {
        return json({ error: "scene_id is required." }, 400);
      }
      if (!message) {
        return json({ error: "Message cannot be empty." }, 400);
      }
      const geo = extractRequestGeo(request);
      const chatId = crypto.randomUUID();
      const now = new Date().toISOString();
      try {
        await ensureRenderChatLogsTable(env.SIGNUPS);
        await env.SIGNUPS.prepare(
          `INSERT INTO render_chat_logs (
            id, created_at, updated_at, user_id, user_email, ip_address,
            country, region, region_code, city, postal_code, latitude, longitude,
            timezone, continent, colo, asn, as_organization, geo_json, user_agent,
            scene_id, blend, kind, agent, model, effort, mode, prompt, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '', '', ?, 'posted')`,
        )
          .bind(
            chatId,
            now,
            now,
            auth.user.userId,
            auth.user.email,
            geo.ipAddress,
            geo.country,
            geo.region,
            geo.regionCode,
            geo.city,
            geo.postalCode,
            geo.latitude,
            geo.longitude,
            geo.timezone,
            geo.continent,
            geo.colo,
            geo.asn,
            geo.asOrganization,
            geo.geoJson,
            geo.userAgent,
            sceneId,
            blend,
            "chat",
            message,
          )
          .run();

        const saved = await env.SIGNUPS.prepare("SELECT * FROM render_chat_logs WHERE id = ?").bind(chatId).first<ChatRow>();
        return json({ ok: true, chat: saved ? hydrateChat(saved) : { id: chatId, scene_id: sceneId, kind: "chat", prompt: message, user_id: auth.user.userId, user_email: auth.user.email, created_at: now } }, 201);
      } catch {
        return json({ error: "Could not save chat message right now. Please try again." }, 503);
      }
    }

    return json({ error: "Use GET or POST." }, 405);
  }

  if (path === "/api/render/queue") {
    if (request.method !== "GET") return json({ error: "Use GET." }, 405);
    if (!hasValidWorkerToken(request, env)) {
      const authErr = await requireRenderAuth(request, env, fetchFn);
      if (authErr) return authErr;
    }

    const sceneFilter = (url.searchParams.get("scene_id") || "").trim();
    const blendFilter = (url.searchParams.get("blend") || "").trim().toLowerCase();
    const agentsParam = (url.searchParams.get("agents") || "").trim();
    const allowedAgents = agentsParam
      ? new Set(
          agentsParam
            .split(",")
            .map((a) => a.trim().toLowerCase())
            .filter(Boolean),
        )
      : null;
    const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

    type QueueRow = {
      id: string;
      job_id: string;
      scene_id: string;
      blend: string;
      user_id: string;
      user_email: string;
      agent: string;
      model: string;
      effort: string;
      mode: string;
      prompt: string;
      status: string;
      created_at: string;
      updated_at: string;
    };

    const normalizeBlendBase = (value: string) => value.split(/[\\/]/).pop()?.trim().toLowerCase() || value.trim().toLowerCase();
    const matchesSceneFilter = (item: { scene_id: string; blend: string; agent?: string }): boolean => {
      if (allowedAgents && (!item.agent || !allowedAgents.has(item.agent.toLowerCase()))) return false;
      if (!sceneFilter && !blendFilter) return true;
      if (sceneFilter && item.scene_id && item.scene_id.toLowerCase() === sceneFilter.toLowerCase()) return true;
      const itemBase = normalizeBlendBase(item.blend);
      if (blendFilter && itemBase && (itemBase === normalizeBlendBase(blendFilter) || item.blend.toLowerCase() === blendFilter)) {
        return true;
      }
      if (sceneFilter && itemBase && itemBase === normalizeBlendBase(sceneFilter)) return true;
      return false;
    };

    let dbRows: QueueRow[] = [];
    try {
      await ensureRenderChatLogsTable(env.SIGNUPS);
      const { results } = await env.SIGNUPS.prepare(
        `SELECT id, job_id, scene_id, blend, user_id, user_email, agent, model, effort, mode, prompt, status, created_at, updated_at
         FROM render_chat_logs
         WHERE kind = 'render' AND status IN ('submitted', 'queued', 'accepted', 'running') AND created_at >= ?
         ORDER BY created_at ASC
         LIMIT 100`,
      )
        .bind(cutoff)
        .all<QueueRow>();
      dbRows = results;
    } catch {
      dbRows = [];
    }

    type LegionJob = {
      id?: string;
      agent?: string;
      model?: string;
      effort?: string;
      mode?: string;
      prompt?: string;
      blend?: string;
      status?: string;
      startedAt?: string;
      log?: string;
      logTail?: string;
    };
    const legionJobsById = new Map<string, LegionJob>();
    if (origin) {
      try {
        const res = await fetchFn(`${origin}/api/render/jobs`, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(4000),
        });
        if (res.ok) {
          const data = (await res.json()) as { jobs?: LegionJob[] };
          if (Array.isArray(data.jobs)) {
            for (const job of data.jobs) {
              if (job && typeof job.id === "string" && job.id) {
                legionJobsById.set(job.id, job);
              }
            }
          }
        }
      } catch {
        // Keep D1 queue state when Legion is unreachable.
      }
    }

    const activeQueue: QueueRow[] = [];
    const seenJobIds = new Set<string>();

    for (const row of dbRows) {
      if (row.job_id) seenJobIds.add(row.job_id);
      const liveJob = row.job_id ? legionJobsById.get(row.job_id) : undefined;
      if (liveJob && typeof liveJob.status === "string" && liveJob.status !== "running" && liveJob.status !== "queued") {
        // Reconcile finished Legion jobs back into D1 so they leave the active queue immediately.
        const logSummary = truncateText(liveJob.log || liveJob.logTail || "");
        try {
          await env.SIGNUPS.prepare(
            "UPDATE render_chat_logs SET updated_at = ?, status = ?, response_text = CASE WHEN ? <> '' THEN ? ELSE response_text END WHERE id = ?",
          )
            .bind(new Date().toISOString(), liveJob.status.slice(0, 64), logSummary, logSummary, row.id)
            .run();
        } catch {
          // best-effort reconciliation
        }
        continue;
      }
      const item: QueueRow = {
        ...row,
        status: liveJob?.status || row.status,
      };
      if (matchesSceneFilter(item)) {
        activeQueue.push(item);
      }
    }

    // Include any live Legion running/queued jobs not yet in D1 (e.g. triggered directly on Legion).
    for (const [jobId, liveJob] of legionJobsById.entries()) {
      if (seenJobIds.has(jobId)) continue;
      const st = (liveJob.status || "").toLowerCase();
      if (st !== "running" && st !== "queued") continue;
      const item: QueueRow = {
        id: jobId,
        job_id: jobId,
        scene_id: "",
        blend: typeof liveJob.blend === "string" ? liveJob.blend : "",
        user_id: "legion",
        user_email: "",
        agent: typeof liveJob.agent === "string" ? liveJob.agent : "",
        model: typeof liveJob.model === "string" ? liveJob.model : "",
        effort: typeof liveJob.effort === "string" ? liveJob.effort : "",
        mode: typeof liveJob.mode === "string" ? liveJob.mode : "full-access",
        prompt: typeof liveJob.prompt === "string" ? liveJob.prompt : "",
        status: st,
        created_at: typeof liveJob.startedAt === "string" ? liveJob.startedAt : new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (matchesSceneFilter(item)) {
        activeQueue.push(item);
      }
    }

    return json({ queue: activeQueue });
  }

  if (path === "/api/render/thumbnails") {
    const authErr = await requireRenderAuth(request, env);
    if (authErr) return authErr;
    if (request.method === "GET") {
      try {
        await ensureRenderThumbnailsTable(env.SIGNUPS);
        const { results } = await env.SIGNUPS.prepare(
          "SELECT scene_id, frame_time, image_data, updated_at FROM render_thumbnails",
        ).all<{ scene_id: string; frame_time: number; image_data: string; updated_at: string }>();
        const thumbnails: Record<string, { frame_time: number; image_data: string; updated_at: string }> = {};
        for (const row of results) {
          thumbnails[row.scene_id] = {
            frame_time: Number(row.frame_time) || 0,
            image_data: row.image_data,
            updated_at: row.updated_at,
          };
        }
        return json({ thumbnails });
      } catch {
        return json({ thumbnails: {} });
      }
    }
    if (request.method === "POST") {
      if (!isAllowedRenderOrigin(request, env)) {
        return json({ error: "Please submit from this website." }, 403);
      }
      const raw = await request.text();
      if (raw.length > 524288) {
        return json({ error: "Thumbnail payload too large." }, 413);
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return json({ error: "Invalid JSON payload." }, 400);
      }
      const sceneId = typeof parsed.scene_id === "string" ? parsed.scene_id.trim() : "";
      if (!sceneId || sceneId.length > 160) {
        return json({ error: "Invalid scene_id." }, 400);
      }
      await ensureRenderThumbnailsTable(env.SIGNUPS);
      if (parsed.reset === true) {
        await env.SIGNUPS.prepare("DELETE FROM render_thumbnails WHERE scene_id = ?").bind(sceneId).run();
        return json({ ok: true, scene_id: sceneId, reset: true });
      }
      const frameTime = typeof parsed.frame_time === "number" && Number.isFinite(parsed.frame_time) && parsed.frame_time >= 0
        ? parsed.frame_time
        : -1;
      const imageData = typeof parsed.image_data === "string" ? parsed.image_data : "";
      if (frameTime < 0) {
        return json({ error: "Invalid frame_time." }, 400);
      }
      if (!/^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/.test(imageData) || imageData.length > 400000) {
        return json({ error: "Invalid thumbnail image data." }, 400);
      }
      const updatedAt = new Date().toISOString();
      await env.SIGNUPS.prepare(
        "INSERT OR REPLACE INTO render_thumbnails (scene_id, frame_time, image_data, updated_at) VALUES (?, ?, ?, ?)",
      )
        .bind(sceneId, frameTime, imageData, updatedAt)
        .run();
      return json({ ok: true, scene_id: sceneId, frame_time: frameTime, updated_at: updatedAt });
    }
    return json({ error: "Use GET or POST." }, 405);
  }

  if (path === "/api/render/hidden") {
    const authErr = await requireRenderAuth(request, env);
    if (authErr) return authErr;
    const readHidden = async () => {
      await ensureRenderHiddenTable(env.SIGNUPS);
      const { results } = await env.SIGNUPS.prepare(
        "SELECT scene_id FROM render_hidden ORDER BY scene_id ASC",
      ).all<{ scene_id: string }>();
      return results.map((row) => row.scene_id);
    };
    if (request.method === "GET") {
      try {
        return json({ hidden: await readHidden() });
      } catch {
        return json({ hidden: [] });
      }
    }
    if (request.method === "POST") {
      if (!isAllowedRenderOrigin(request, env)) {
        return json({ error: "Please submit from this website." }, 403);
      }
      const raw = await request.text();
      if (raw.length > 4096) {
        return json({ error: "Payload too large." }, 413);
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return json({ error: "Invalid JSON payload." }, 400);
      }
      const sceneId = typeof parsed.scene_id === "string" ? parsed.scene_id.trim().toLowerCase() : "";
      if (!sceneId || sceneId.length > 160) {
        return json({ error: "Invalid scene_id." }, 400);
      }
      if (typeof parsed.hidden !== "boolean") {
        return json({ error: "Expected boolean hidden flag." }, 400);
      }
      await ensureRenderHiddenTable(env.SIGNUPS);
      if (parsed.hidden) {
        await env.SIGNUPS.prepare(
          "INSERT OR REPLACE INTO render_hidden (scene_id, hidden_at) VALUES (?, ?)",
        )
          .bind(sceneId, new Date().toISOString())
          .run();
      } else {
        await env.SIGNUPS.prepare("DELETE FROM render_hidden WHERE scene_id = ?").bind(sceneId).run();
      }
      return json({ ok: true, hidden: await readHidden() });
    }
    return json({ error: "Use GET or POST." }, 405);
  }

  if (path === "/api/render/health") {
    if (request.method !== "GET") return json({ error: "Use GET." }, 405);
    if (!origin) {
      let queued = 0;
      try {
        await ensureRenderChatLogsTable(env.SIGNUPS);
        const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
        const row = await env.SIGNUPS.prepare(
          `SELECT COUNT(*) AS count FROM render_chat_logs
           WHERE kind = 'render' AND status IN ('submitted', 'queued', 'accepted', 'running') AND created_at >= ?`,
        )
          .bind(cutoff)
          .first<{ count: number }>();
        queued = Number(row?.count) || 0;
      } catch {
        queued = 0;
      }
      return json({
        ok: true,
        mode: "cloudflare-d1",
        queued,
        autoscale: {
          configured: isRenderAutoscaleConfigured(env),
          idle_shutdown_seconds: 120,
        },
      });
    }
    try {
      return await proxyLegionJson(
        `${origin}/api/render/health`,
        {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(5000),
        },
        fetchFn,
      );
    } catch {
      return json({ ok: false, offline: true, error: "Render backend unreachable." }, 503);
    }
  }

  if (path === "/api/render/jobs/claim") {
    if (request.method !== "POST") return json({ error: "Use POST." }, 405);
    const workerAuthed = hasValidWorkerToken(request, env);
    if (!workerAuthed) {
      if (env.RENDER_AGENT_TOKEN?.trim()) {
        return json({ error: "Valid X-Render-Token required." }, 401);
      }
      if (!isAllowedRenderOrigin(request, env)) {
        return json({ error: "Please submit from this website." }, 403);
      }
      const authErr = await requireRenderAuth(request, env, fetchFn);
      if (authErr) return authErr;
    }

    let payload: Record<string, unknown> = {};
    const raw = await request.text();
    if (raw.trim()) {
      const parsed = safeParseJson(raw);
      if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
        return json({ error: "Invalid JSON payload." }, 400);
      }
      payload = parsed.value as Record<string, unknown>;
    }

    const requestedAgents = Array.isArray(payload.agents)
      ? payload.agents
          .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim().toLowerCase())
      : ["claude", "codex"];
    const agentSet = new Set(requestedAgents.length > 0 ? requestedAgents : ["claude", "codex"]);
    const workerId =
      typeof payload.worker_id === "string" && payload.worker_id.trim()
        ? payload.worker_id.trim().slice(0, 80)
        : "render-worker";

    await ensureRenderChatLogsTable(env.SIGNUPS);
    const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    type ClaimRow = {
      id: string;
      job_id: string;
      scene_id: string;
      blend: string;
      user_id: string;
      user_email: string;
      agent: string;
      model: string;
      effort: string;
      mode: string;
      prompt: string;
      status: string;
      created_at: string;
    };
    const { results } = await env.SIGNUPS.prepare(
      `SELECT id, job_id, scene_id, blend, user_id, user_email, agent, model, effort, mode, prompt, status, created_at
       FROM render_chat_logs
       WHERE kind = 'render' AND status = 'queued' AND job_id <> '' AND created_at >= ?
       ORDER BY created_at ASC, rowid ASC
       LIMIT 25`,
    )
      .bind(cutoff)
      .all<ClaimRow>();

    for (const candidate of results) {
      if (!agentSet.has((candidate.agent || "").toLowerCase())) continue;
      const now = new Date().toISOString();
      const claimLog = `[${workerId}] Claimed job ${candidate.job_id} (${candidate.agent}/${candidate.model} · ${candidate.effort}).`;
      const runResult = (await env.SIGNUPS.prepare(
        `UPDATE render_chat_logs
         SET status = 'running', updated_at = ?, response_text = ?
         WHERE id = ? AND status = 'queued'`,
      )
        .bind(now, claimLog, candidate.id)
        .run()) as { changes?: number; meta?: { changes?: number } } | undefined;
      const changed =
        typeof runResult?.meta?.changes === "number"
          ? runResult.meta.changes
          : typeof runResult?.changes === "number"
            ? runResult.changes
            : 1;
      if (changed > 0) {
        return json({
          ok: true,
          job: {
            id: candidate.job_id,
            status: "running",
            worker_id: workerId,
            scene_id: candidate.scene_id,
            blend: candidate.blend,
            user_id: candidate.user_id,
            user_email: candidate.user_email,
            agent: candidate.agent,
            model: candidate.model,
            effort: candidate.effort,
            mode: candidate.mode,
            prompt: candidate.prompt,
            created_at: candidate.created_at,
            updated_at: now,
            log: claimLog,
            logTail: claimLog,
          },
        });
      }
    }

    return json({ ok: true, job: null });
  }

  if (path === "/api/render/jobs" || /^\/api\/render\/jobs\/[a-zA-Z0-9_-]+$/.test(path)) {
    const jobMatch = /^\/api\/render\/jobs\/([a-zA-Z0-9_-]+)$/.exec(path);

    if (request.method === "POST" && jobMatch) {
      const workerAuthed = hasValidWorkerToken(request, env);
      if (!workerAuthed) {
        if (!isAllowedRenderOrigin(request, env)) {
          return json({ error: "Please submit from this website." }, 403);
        }
        const authErr = await requireRenderAuth(request, env, fetchFn);
        if (authErr) return authErr;
      }
      let payload: Record<string, unknown>;
      try {
        payload = await body(request);
      } catch {
        return json({ error: "Invalid JSON payload." }, 400);
      }
      const nextStatus = typeof payload.status === "string" ? payload.status.trim().toLowerCase() : "";
      if (!["queued", "running", "completed", "failed"].includes(nextStatus)) {
        return json({ error: 'status must be "queued", "running", "completed", or "failed".' }, 400);
      }
      const logText =
        typeof payload.log === "string"
          ? payload.log
          : typeof payload.logTail === "string"
            ? payload.logTail
            : "";
      const errText = typeof payload.error === "string" ? payload.error.slice(0, 1024) : "";
      const now = new Date().toISOString();
      await ensureRenderChatLogsTable(env.SIGNUPS);
      const existing = await env.SIGNUPS.prepare(
        "SELECT id, job_id, scene_id, blend, user_id, user_email, agent, model, effort, mode, prompt, status, response_text, error, created_at, updated_at FROM render_chat_logs WHERE job_id = ? LIMIT 1",
      )
        .bind(jobMatch[1])
        .first<{
          id: string;
          job_id: string;
          scene_id: string;
          blend: string;
          user_id: string;
          user_email: string;
          agent: string;
          model: string;
          effort: string;
          mode: string;
          prompt: string;
          status: string;
          response_text: string;
          error: string;
          created_at: string;
          updated_at: string;
        }>();
      if (!existing) {
        return json({ error: "Job not found." }, 404);
      }
      const updatedResponse = logText ? truncateText(logText) : existing.response_text;
      await env.SIGNUPS.prepare(
        "UPDATE render_chat_logs SET updated_at = ?, status = ?, response_text = ?, error = ? WHERE job_id = ?",
      )
        .bind(now, nextStatus, updatedResponse, errText || existing.error, jobMatch[1])
        .run();
      if (nextStatus === "completed" || nextStatus === "failed") {
        const jobEmail = (existing.user_email || existing.user_id || "").trim().toLowerCase();
        const combined = `${existing.prompt || ""}\n${updatedResponse}`;
        const detected = detectPromptCloudUsage(combined);
        if (jobEmail && jobEmail !== "local-dev" && detected.usesVast) {
          const startedMs = Date.parse(existing.created_at || "");
          const elapsedMin = Number.isFinite(startedMs)
            ? Math.max(0.25, Math.min(240, (Date.now() - startedMs) / 60_000))
            : 0.5;
          await recordUsageEntry(env.SIGNUPS, {
            id: `job:${jobMatch[1]}:vast`,
            email: jobEmail,
            kind: "vast",
            amount: elapsedMin,
            sceneId: existing.scene_id,
            jobId: jobMatch[1],
            note: "Vast.ai GPU render time",
          }).catch(() => {});
        }
      }
      return json({
        ok: true,
        job: {
          id: existing.job_id,
          status: nextStatus,
          scene_id: existing.scene_id,
          blend: existing.blend,
          agent: existing.agent,
          model: existing.model,
          effort: existing.effort,
          mode: existing.mode,
          prompt: existing.prompt,
          created_at: existing.created_at,
          updated_at: now,
          log: updatedResponse,
          logTail: updatedResponse.slice(-400),
          error: errText || existing.error,
        },
      });
    }

    if (request.method !== "GET") return json({ error: "Use GET or POST." }, 405);
    if (!hasValidWorkerToken(request, env)) {
      const authErr = await requireRenderAuth(request, env, fetchFn);
      if (authErr) return authErr;
    }

    const readD1Jobs = async () => {
      await ensureRenderChatLogsTable(env.SIGNUPS);
      type D1JobRow = {
        job_id: string;
        scene_id: string;
        blend: string;
        user_id: string;
        user_email: string;
        agent: string;
        model: string;
        effort: string;
        mode: string;
        prompt: string;
        status: string;
        response_text: string;
        error: string;
        created_at: string;
        updated_at: string;
      };
      const toJob = (row: D1JobRow) => ({
        id: row.job_id,
        status: row.status,
        scene_id: row.scene_id,
        blend: row.blend,
        user_id: row.user_id,
        user_email: row.user_email,
        agent: row.agent,
        model: row.model,
        effort: row.effort,
        mode: row.mode,
        prompt: row.prompt,
        created_at: row.created_at,
        updated_at: row.updated_at,
        log: row.response_text || row.error || "",
        logTail: (row.response_text || row.error || "").slice(-400),
        error: row.error || "",
      });
      if (jobMatch) {
        const row = await env.SIGNUPS.prepare(
          `SELECT job_id, scene_id, blend, user_id, user_email, agent, model, effort, mode, prompt, status, response_text, error, created_at, updated_at
           FROM render_chat_logs WHERE job_id = ? LIMIT 1`,
        )
          .bind(jobMatch[1])
          .first<D1JobRow>();
        return row ? json({ job: toJob(row) }) : json({ error: "Job not found." }, 404);
      }
      const { results } = await env.SIGNUPS.prepare(
        `SELECT job_id, scene_id, blend, user_id, user_email, agent, model, effort, mode, prompt, status, response_text, error, created_at, updated_at
         FROM render_chat_logs WHERE kind = 'render' AND job_id <> '' ORDER BY created_at DESC LIMIT 50`,
      ).all<D1JobRow>();
      return json({ jobs: results.map(toJob) });
    };

    if (!origin) {
      return await readD1Jobs();
    }
    try {
      const upstream = await fetchFn(`${origin}${path}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      const text = await upstream.text();
      if (jobMatch && upstream.ok) {
        try {
          const parsed = JSON.parse(text) as {
            job?: { status?: string; log?: string; logTail?: string; outputs?: unknown[] };
          };
          if (parsed.job && typeof parsed.job.status === "string") {
            const logSummary = parsed.job.log || parsed.job.logTail || "";
            const responseText = truncateText(
              logSummary || (Array.isArray(parsed.job.outputs) ? JSON.stringify(parsed.job.outputs) : ""),
            );
            await ensureRenderChatLogsTable(env.SIGNUPS);
            await env.SIGNUPS.prepare(
              "UPDATE render_chat_logs SET updated_at = ?, status = ?, response_text = CASE WHEN ? <> '' THEN ? ELSE response_text END WHERE job_id = ?",
            )
              .bind(new Date().toISOString(), parsed.job.status.slice(0, 64), responseText, responseText, jobMatch[1])
              .run();

            const normalizedStatus = parsed.job.status.toLowerCase();
            if (normalizedStatus === "completed" || normalizedStatus === "failed") {
              const jobRow = await env.SIGNUPS.prepare(
                "SELECT user_email, user_id, scene_id, prompt, created_at FROM render_chat_logs WHERE job_id = ? LIMIT 1",
              )
                .bind(jobMatch[1])
                .first<{ user_email: string; user_id: string; scene_id: string; prompt: string; created_at: string }>();
              if (jobRow) {
                const jobEmail = (jobRow.user_email || jobRow.user_id || "").trim().toLowerCase();
                const combined = `${jobRow.prompt || ""}\n${responseText}`;
                const detected = detectPromptCloudUsage(combined);
                const startedMs = Date.parse(jobRow.created_at || "");
                const elapsedMin = Number.isFinite(startedMs)
                  ? Math.max(0.25, Math.min(240, (Date.now() - startedMs) / 60_000))
                  : 0.5;
                if (detected.usesVast) {
                  await recordUsageEntry(env.SIGNUPS, {
                    id: `job:${jobMatch[1]}:vast`,
                    email: jobEmail,
                    kind: "vast",
                    amount: elapsedMin,
                    sceneId: jobRow.scene_id,
                    jobId: jobMatch[1],
                    note: "Vast.ai GPU render time",
                  });
                }
              }
            }
          }
        } catch {
          // Best-effort chat log sync; never disrupt job polling.
        }
      }
      const parsedUpstream = safeParseJson(text);
      if (!parsedUpstream.ok) {
        const status = upstream.status >= 500 || upstream.status === 0 ? 503 : upstream.status;
        return json(
          {
            jobs: [],
            offline: true,
            error: formatUpstreamError(upstream.status, text),
            upstream_status: upstream.status,
          },
          status,
        );
      }
      return new Response(text, {
        status: upstream.status,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return json({ jobs: [], offline: true, error: "Render backend unreachable." }, 503);
    }
  }

  if (/^\/api\/render\/outputs\/[a-f0-9]{16}\/[A-Za-z0-9._-]+$/.test(path)) {
    if (request.method !== "GET") return json({ error: "Use GET." }, 405);
    const authErr = await requireRenderAuth(request, env, fetchFn);
    if (authErr) return authErr;
    if (!origin) return json({ error: "Legion origin not configured." }, 503);
    try {
      const upstream = await fetchFn(`${origin}${path}`, { signal: AbortSignal.timeout(15000) });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "Content-Type": upstream.headers.get("Content-Type") || "application/octet-stream",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return json({ error: "Failed to load rendered output from Legion." }, 503);
    }
  }

  if (path === "/api/render/prompt") {
    if (request.method !== "POST") return json({ error: "Use POST." }, 405);
    if (!isAllowedRenderOrigin(request, env)) {
      return json({ error: "Please submit from this website." }, 403);
    }
    const auth = await authenticateRenderRequest(request, env, fetchFn);
    if ("error" in auth) return auth.error;
    if (auth.user.email && env.SIGNUPS) {
      const allowed = await canUserAccessPage(env.SIGNUPS, auth.user.email, "render");
      if (!allowed) return json({ error: 'Access to "render" is not enabled for your account.' }, 403);
    }
    const ip = request.headers.get("CF-Connecting-IP") || "local-preview";
    if (!(await env.SIGNUP_LIMIT.limit({ key: `render:${ip}` })).success) {
      return json({ error: "Rate limit reached. Please wait a minute." }, 429);
    }
    const rawBody = await request.text();
    if (rawBody.length > 32768) {
      return json({ error: "Prompt payload too large." }, 413);
    }
    let parsedBody: Record<string, unknown> = {};
    try {
      const maybeObj = JSON.parse(rawBody) as unknown;
      if (maybeObj && typeof maybeObj === "object" && !Array.isArray(maybeObj)) {
        parsedBody = maybeObj as Record<string, unknown>;
      }
    } catch {
      return json({ error: "Invalid JSON payload." }, 400);
    }
    const sceneId = typeof parsedBody.scene_id === "string" ? parsedBody.scene_id.trim().slice(0, 160) : "";
    const blend = typeof parsedBody.blend === "string" ? parsedBody.blend.trim().slice(0, 512) : "";
    const rawModel = typeof parsedBody.model === "string" ? parsedBody.model.trim().slice(0, 128) : "";
    const rawEffort = typeof parsedBody.effort === "string" ? parsedBody.effort.trim().slice(0, 32) : "";
    const prompt = typeof parsedBody.prompt === "string" ? parsedBody.prompt.trim().slice(0, 16384) : "";
    const route = resolveRenderModelRoute(rawModel, rawEffort);
    if (!route.ok) {
      return json({ error: route.error }, 400);
    }
    const quotaEmail = (auth.user.email || auth.user.userId || "").trim().toLowerCase();
    if (quotaEmail && quotaEmail !== "local-dev") {
      const quotaCheck = await checkUserPromptQuota(env.SIGNUPS, quotaEmail, prompt);
      if (!quotaCheck.allowed) {
        return json(
          {
            error: quotaCheck.error,
            quota_type: quotaCheck.quota_type,
            limits: quotaCheck.limits,
            usage: quotaCheck.usage,
          },
          429,
        );
      }
    }
    const agent = route.agent;
    const model = route.providerModel;
    const effort = route.effort;
    const mode = route.mode;
    const forwardBody = JSON.stringify({ ...parsedBody, agent, model, effort, mode });
    const geo = extractRequestGeo(request);
    const chatId = crypto.randomUUID();
    const now = new Date().toISOString();

    const recordChatStart = async () => {
      await ensureRenderChatLogsTable(env.SIGNUPS);
      await env.SIGNUPS.prepare(
        `INSERT INTO render_chat_logs (
          id, created_at, updated_at, user_id, user_email, ip_address,
          country, region, region_code, city, postal_code, latitude, longitude,
          timezone, continent, colo, asn, as_organization, geo_json, user_agent,
          scene_id, blend, agent, model, effort, mode, prompt, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          chatId,
          now,
          now,
          auth.user.userId,
          auth.user.email,
          geo.ipAddress,
          geo.country,
          geo.region,
          geo.regionCode,
          geo.city,
          geo.postalCode,
          geo.latitude,
          geo.longitude,
          geo.timezone,
          geo.continent,
          geo.colo,
          geo.asn,
          geo.asOrganization,
          geo.geoJson,
          geo.userAgent,
          sceneId,
          blend,
          agent,
          model,
          effort,
          mode,
          prompt,
          "submitted",
        )
        .run();
    };

    const recordChatOutcome = async (
      jobId: string,
      status: string,
      upstreamStatus: number,
      responseText: string,
      errorMsg: string,
    ) => {
      try {
        await env.SIGNUPS.prepare(
          "UPDATE render_chat_logs SET updated_at = ?, job_id = ?, status = ?, upstream_status = ?, response_text = ?, error = ? WHERE id = ?",
        )
          .bind(
            new Date().toISOString(),
            jobId.slice(0, 128),
            status.slice(0, 64),
            upstreamStatus,
            truncateText(responseText),
            errorMsg.slice(0, 1024),
            chatId,
          )
          .run();
      } catch {
        // Do not hide upstream response if D1 update fails.
      }
    };

    try {
      await recordChatStart();
      if (quotaEmail && quotaEmail !== "local-dev") {
        await recordUsageEntry(env.SIGNUPS, {
          id: `prompt:${chatId}`,
          email: quotaEmail,
          kind: "prompt",
          amount: 1,
          sceneId,
          note: `${model}/${effort}`,
        });
      }
    } catch {
      // Proceed even if D1 logging fails transiently.
    }

    if (!origin) {
      const d1JobId = chatId.replace(/-/g, "").slice(0, 16);
      const queueLog = `Queued in Cloudflare D1 (${model}/${effort} · ${agent}) for ${blend || sceneId || "scene"}.`;
      await recordChatOutcome(d1JobId, "queued", 202, queueLog, "");
      const jobSummary = {
        id: d1JobId,
        status: "queued",
        scene_id: sceneId,
        blend,
        agent,
        model,
        effort,
        mode,
        prompt,
        created_at: now,
        log: queueLog,
        logTail: queueLog,
      };
      if ((agent === "claude" || agent === "codex") && isRenderAutoscaleConfigured(env)) {
        const wakeTask = triggerRenderNodeWakeup(
          env,
          { id: d1JobId, agent, model, effort, scene_id: sceneId, blend },
          fetchFn,
        ).catch(() => {});
        if (ctx?.waitUntil) {
          ctx.waitUntil(wakeTask);
        } else {
          await wakeTask;
        }
      }
      return json(
        {
          ok: true,
          mode: "cloudflare-d1",
          autoscale_triggered: (agent === "claude" || agent === "codex") && isRenderAutoscaleConfigured(env),
          job: jobSummary,
        },
        202,
      );
    }

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const serverToken = env.RENDER_AGENT_TOKEN?.trim() || extractRenderToken(request);
    if (serverToken) headers["X-Render-Token"] = serverToken;
    try {
      const upstream = await fetchFn(`${origin}/api/render/prompt`, {
        method: "POST",
        headers,
        body: forwardBody,
        signal: AbortSignal.timeout(15000),
      });
      const text = await upstream.text();
      let jobId = "";
      let status = upstream.ok ? "accepted" : "failed";
      let responseText = "";
      let errorMsg = "";
      const parsedUpstream = safeParseJson(text);
      if (parsedUpstream.ok && parsedUpstream.value && typeof parsedUpstream.value === "object" && !Array.isArray(parsedUpstream.value)) {
        const respJson = parsedUpstream.value as {
          job?: { id?: string; status?: string; log?: string; logTail?: string };
          error?: string;
        };
        if (respJson.job) {
          if (typeof respJson.job.id === "string") jobId = respJson.job.id;
          if (typeof respJson.job.status === "string") status = respJson.job.status;
          responseText = respJson.job.log || respJson.job.logTail || "";
        }
        if (typeof respJson.error === "string") errorMsg = respJson.error;
      } else {
        responseText = text;
        errorMsg = formatUpstreamError(upstream.status, text);
        status = "error";
      }
      if (!upstream.ok && !errorMsg) {
        errorMsg = `HTTP ${upstream.status}`;
      }
      await recordChatOutcome(jobId, status, upstream.status, responseText, errorMsg);
      if (!parsedUpstream.ok) {
        const responseStatus = upstream.status >= 500 || upstream.status === 0 ? 503 : upstream.status;
        return json(
          {
            error: errorMsg,
            offline: true,
            upstream_status: upstream.status,
          },
          responseStatus,
        );
      }
      return new Response(text, {
        status: upstream.status,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      await recordChatOutcome("", "error", 503, "", "Failed to reach render backend.");
      return json({ error: "Failed to reach render backend." }, 503);
    }
  }

  return json({ error: "Not found." }, 404);
}

const PROTECTED_EXTRA_PREFIXES = [
  "/supply-chain",
  "/render",
  "/video",
  "/generate",
  "/user",
  "/admin",
  "/assembler",
  "/map",
  "/contracts",
  "/policy",
  "/workforce",
  "/mesh",
];

export function isProtectedExtraPath(path: string): boolean {
  return PROTECTED_EXTRA_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export async function handleAuthSession(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") return json({ error: "Use GET." }, 405);
  const host = new URL(request.url).hostname.toLowerCase();
  const magicLinkEnabled = isMagicLinkEnabledForHost(env, host);
  if (magicLinkEnabled) {
    const session = await verifySessionCookie(request, env, host);
    if (session.valid && session.email) {
      const access = env.SIGNUPS
        ? await getUserAccessSummary(env.SIGNUPS, session.email).catch(() => null)
        : null;
      return json({
        authenticated: true,
        gateway: "buildrobots-magic-link",
        email: session.email,
        is_admin: isAdminEmail(session.email),
        groups: access?.groups ?? [],
        allowed_pages: access?.allowed_pages ?? [],
        login_url: "/login",
        logout_url: "/auth/logout",
      });
    }
  }
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim() || "";
  const expectedAud = env.CF_ACCESS_AUD?.trim() || "";
  if (teamDomain && expectedAud) {
    const jwt = readAccessJwtFromRequest(request);
    if (jwt) {
      const check = await verifyCloudflareAccessJwt(jwt, teamDomain, expectedAud);
      if (check.ok) {
        return json({ authenticated: true, access_configured: true, email: check.email ?? null });
      }
      if (!magicLinkEnabled) {
        return json({ authenticated: false, error: "Invalid or expired Cloudflare Access session." }, 401);
      }
    } else if (!magicLinkEnabled) {
      return json({ authenticated: false, error: "Cloudflare Access sign-in required." }, 401);
    }
  }
  if (magicLinkEnabled) {
    return json({ authenticated: false, login_url: "/login", error: "Sign-in required." }, 401);
  }
  return json({ authenticated: true, access_configured: false });
}

async function getAuthenticatedEmail(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const host = new URL(request.url).hostname.toLowerCase();
  if (isMagicLinkEnabledForHost(env, host)) {
    const session = await verifySessionCookie(request, env, host);
    if (session.valid && session.email) return session.email.trim().toLowerCase();
  }
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim() || "";
  const expectedAud = env.CF_ACCESS_AUD?.trim() || "";
  if (!teamDomain || !expectedAud) return null;
  const jwt = readAccessJwtFromRequest(request);
  if (!jwt) return null;
  const check = await verifyCloudflareAccessJwt(jwt, teamDomain, expectedAud, fetchFn);
  if (!check.ok || !check.email) return null;
  return check.email.trim().toLowerCase();
}

async function loadSiteContentMap(db: Database): Promise<Record<string, string>> {
  try {
    await ensureSiteContentTable(db);
    const { results } = await db.prepare("SELECT content_key, value FROM site_content").all<{
      content_key: string;
      value: string;
    }>();
    const out: Record<string, string> = {};
    for (const row of results) {
      out[row.content_key] = row.value;
    }
    return out;
  } catch {
    return {};
  }
}

export async function handleSiteContentApi(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const email = await getAuthenticatedEmail(request, env, fetchFn);
  const canEdit = email === SITE_EDITOR_EMAIL;

  if (request.method === "GET") {
    const content = await loadSiteContentMap(env.SIGNUPS);
    return json({ content, canEdit, ...(canEdit ? { email } : {}) });
  }

  if (request.method === "POST") {
    if (!isAllowedRenderOrigin(request, env)) {
      return json({ error: "Please submit from this website." }, 403);
    }
    if (!email) {
      return json({ error: "Sign in required." }, 401);
    }
    if (!canEdit) {
      return json({ error: "Only timcash@gmail.com can edit site text." }, 403);
    }
    const raw = await request.text();
    if (raw.length > 65536) {
      return json({ error: "Content payload too large." }, 413);
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json({ error: "Invalid JSON payload." }, 400);
    }
    await ensureSiteContentTable(env.SIGNUPS);
    const now = new Date().toISOString();

    if (Array.isArray(parsed.reset_keys)) {
      const statements = [];
      for (const rawKey of parsed.reset_keys) {
        if (typeof rawKey !== "string" || !/^[a-z0-9._-]{1,80}$/.test(rawKey)) {
          return json({ error: "Invalid reset key." }, 400);
        }
        statements.push(env.SIGNUPS.prepare("DELETE FROM site_content WHERE content_key = ?").bind(rawKey));
      }
      if (statements.length > 0) await env.SIGNUPS.batch(statements);
      const content = await loadSiteContentMap(env.SIGNUPS);
      return json({ ok: true, content });
    }

    const updates = parsed.updates;
    if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
      return json({ error: "Expected an updates object." }, 400);
    }
    const entries = Object.entries(updates as Record<string, unknown>);
    if (entries.length === 0 || entries.length > 60) {
      return json({ error: "Provide between 1 and 60 content updates." }, 400);
    }
    const statements = [];
    for (const [key, val] of entries) {
      if (!/^[a-z0-9._-]{1,80}$/.test(key)) {
        return json({ error: `Invalid content key: ${key}` }, 400);
      }
      if (typeof val !== "string" || val.length > 4000) {
        return json({ error: `Invalid content value for ${key}.` }, 400);
      }
      const trimmed = val.trim();
      if (!trimmed) {
        statements.push(env.SIGNUPS.prepare("DELETE FROM site_content WHERE content_key = ?").bind(key));
      } else {
        statements.push(
          env.SIGNUPS.prepare(
            "INSERT OR REPLACE INTO site_content (content_key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)",
          ).bind(key, trimmed, now, email),
        );
      }
    }
    await env.SIGNUPS.batch(statements);
    const content = await loadSiteContentMap(env.SIGNUPS);
    return json({ ok: true, content });
  }

  return json({ error: "Use GET or POST." }, 405);
}

export async function handleUserApi(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const auth = await authenticateRenderRequest(request, env, fetchFn);
  if ("error" in auth) return auth.error;

  const email = (auth.user.email || auth.user.userId || "").trim().toLowerCase();
  if (!email) {
    return json({ error: "Authenticated email required." }, 401);
  }
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/user/profile") {
    if (request.method === "GET") {
      await ensureRenderChatLogsTable(env.SIGNUPS);
      const [profile, activity, limits, usage, accounts, superuser, testAccess, membership, canRender] = await Promise.all([
        getOrCreateUserProfile(env.SIGNUPS, email, request),
        loadUserHistoryAndStats(env.SIGNUPS, email, auth.user.userId, { limit: 1 }),
        getEffectiveUserLimits(env.SIGNUPS, email),
        getUserDailyUsage(env.SIGNUPS, email),
        listUserAccountMemberships(env.SIGNUPS, email, env),
        isSiteSuperuser(env.SIGNUPS, email, env),
        hasTestWorkbenchAccess(env.SIGNUPS, email, env),
        getMemberSubscription(env.SIGNUPS, email),
        canUserAccessToolEffective(env, email, "render"),
      ]);
      return json({
        profile,
        stats: activity.stats,
        quota: { limits, usage },
        accounts,
        membership,
        member_tools: MEMBER_TOOLS_CATALOG,
        has_studio_access: superuser || canRender,
        is_superuser: superuser,
        test_access: testAccess,
        can_edit_site: superuser || email === SITE_EDITOR_EMAIL,
        is_admin: superuser || isAdminEmail(email),
        logout_url: "/auth/logout",
      });
    }
    if (request.method === "POST" || request.method === "PUT" || request.method === "PATCH") {
      if (!isAllowedRenderOrigin(request, env)) {
        return json({ error: "Please submit from this website." }, 403);
      }
      const ip = request.headers.get("CF-Connecting-IP") || "local-preview";
      if (!(await env.SIGNUP_LIMIT.limit({ key: `user-profile:${ip}` })).success) {
        return json({ error: "Too many profile updates. Wait a minute." }, 429);
      }
      let payload: Record<string, unknown>;
      try {
        payload = await body(request);
      } catch {
        return json({ error: "Invalid JSON payload." }, 400);
      }
      const updated = await updateUserProfile(env.SIGNUPS, email, request, payload);
      if (!updated.ok) {
        return json({ error: updated.error }, 400);
      }
      return json({ ok: true, profile: updated.profile });
    }
    return json({ error: "Use GET or POST." }, 405);
  }

  if (path === "/api/user/history") {
    if (request.method !== "GET") return json({ error: "Use GET." }, 405);
    await ensureRenderChatLogsTable(env.SIGNUPS);
    const rawLimit = Number(url.searchParams.get("limit") || "100");
    const limit = Number.isFinite(rawLimit) ? rawLimit : 100;
    const data = await loadUserHistoryAndStats(env.SIGNUPS, email, auth.user.userId, {
      kind: url.searchParams.get("kind") || "all",
      scene: url.searchParams.get("scene") || "",
      q: url.searchParams.get("q") || "",
      limit,
    });
    return json(data);
  }

  return json({ error: "Not found." }, 404);
}

export async function handleAdminApi(
  request: Request,
  env: Env,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const auth = await authenticateRenderRequest(request, env, fetchFn);
  if ("error" in auth) return auth.error;
  const adminEmail = (auth.user.email || auth.user.userId || "").trim().toLowerCase();
  if (!isAdminEmail(adminEmail)) {
    return json({ error: "Admin access is restricted to timcash@gmail.com." }, 403);
  }

  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/admin/overview") {
    if (request.method !== "GET") return json({ error: "Use GET." }, 405);
    const overview = await loadAdminOverview(env.SIGNUPS);
    return json({ admin_email: adminEmail, ...overview });
  }

  if (request.method !== "POST") return json({ error: "Use POST." }, 405);
  if (!isAllowedRenderOrigin(request, env)) {
    return json({ error: "Please submit from this website." }, 403);
  }

  let payload: Record<string, unknown>;
  try {
    payload = await body(request);
  } catch {
    return json({ error: "Invalid JSON payload." }, 400);
  }

  if (path === "/api/admin/settings") {
    const updated = await updateGlobalRateLimits(env.SIGNUPS, adminEmail, payload);
    if (!updated.ok) return json({ error: updated.error }, 400);
    return json({ ok: true, settings: updated.settings });
  }

  if (path === "/api/admin/invites") {
    const rawEmails = payload.emails ?? payload.email;
    const candidates: string[] = [];
    if (typeof rawEmails === "string") {
      for (const token of rawEmails.split(/[\s,;]+/)) {
        const cleaned = token.trim().toLowerCase();
        if (cleaned) candidates.push(cleaned);
      }
    } else if (Array.isArray(rawEmails)) {
      for (const item of rawEmails) {
        if (typeof item === "string") {
          const cleaned = item.trim().toLowerCase();
          if (cleaned) candidates.push(cleaned);
        }
      }
    }
    const unique = Array.from(new Set(candidates)).slice(0, 50);
    if (unique.length === 0) {
      return json({ error: "Provide at least one email address to invite." }, 400);
    }

    const note = typeof payload.note === "string" ? payload.note.trim().slice(0, 200) : "";
    const sendEmail = payload.send_email !== false;
    const promptsLim = parseOptionalLimit(payload.max_prompts_per_day);
    if (!promptsLim.ok) return json({ error: promptsLim.error }, 400);
    const vastLim = parseOptionalLimit(payload.max_vast_minutes_per_day);
    if (!vastLim.ok) return json({ error: vastLim.error }, 400);
    const higgsLim = parseOptionalLimit(payload.max_higgsfield_minutes_per_day);
    if (!higgsLim.ok) return json({ error: higgsLim.error }, 400);

    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const invalid: string[] = [];
    const invited: Array<{ email: string; emailed: boolean; email_error?: string }> = [];

    for (const candidate of unique) {
      if (!emailRe.test(candidate)) {
        invalid.push(candidate);
        continue;
      }
      await upsertInvitedUser(env.SIGNUPS, {
        email: candidate,
        invitedBy: adminEmail,
        note,
        maxPromptsPerDay: promptsLim.value,
        maxVastMinutesPerDay: vastLim.value,
        maxHiggsfieldMinutesPerDay: higgsLim.value,
        incrementInviteCount: true,
      });
      if (Array.isArray(payload.groups)) {
        const gIds = payload.groups.filter((g): g is string => typeof g === "string");
        await setUserGroups(env.SIGNUPS, candidate, gIds, adminEmail);
      }
      if (Array.isArray(payload.pages)) {
        const pSlugs = payload.pages.filter((p): p is string => typeof p === "string");
        await bulkUpdatePermissions(env.SIGNUPS, adminEmail, { mode: "user-all", email: candidate, allowed: false });
        for (const slug of pSlugs) {
          await setUserPagePermission(env.SIGNUPS, candidate, slug, true, adminEmail);
        }
      }
      let emailed = false;
      let emailError: string | undefined;
      if (sendEmail) {
        const mailRes = await sendInviteMagicLink(env, url.origin, candidate, {
          invitedBy: adminEmail,
          note,
          next: "/render/",
        });
        emailed = mailRes.sent;
        emailError = mailRes.error;
      }
      invited.push({ email: candidate, emailed, ...(emailError ? { email_error: emailError } : {}) });
    }

    if (invited.length === 0) {
      return json({ error: "No valid email addresses found.", invalid }, 400);
    }
    return json({ ok: true, invited, invalid }, 201);
  }

  if (path === "/api/admin/invites/resend") {
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: "Valid email required." }, 400);
    }
    const record = await upsertInvitedUser(env.SIGNUPS, {
      email,
      invitedBy: adminEmail,
      incrementInviteCount: true,
    });
    const mailRes = await sendInviteMagicLink(env, url.origin, email, {
      invitedBy: adminEmail,
      note: record.note,
      next: "/render/",
    });
    return json({ ok: true, email, emailed: mailRes.sent, ...(mailRes.error ? { email_error: mailRes.error } : {}) });
  }

  if (path === "/api/admin/users") {
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const updated = await updateUserControlRecord(env.SIGNUPS, email, adminEmail, payload);
    if (!updated.ok) return json({ error: updated.error }, 400);
    return json({ ok: true, user: updated.user });
  }

  if (path === "/api/admin/usage/reset") {
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    if (!email) return json({ error: "email required." }, 400);
    await resetUserDailyUsage(env.SIGNUPS, email);
    return json({ ok: true, email });
  }

  if (path === "/api/admin/usage/log") {
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const kind = payload.kind;
    const amount = Number(payload.amount);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Valid email required." }, 400);
    if (kind !== "prompt" && kind !== "vast" && kind !== "higgsfield") {
      return json({ error: 'kind must be "prompt", "vast", or "higgsfield".' }, 400);
    }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000) {
      return json({ error: "amount must be a positive number." }, 400);
    }
    await recordUsageEntry(env.SIGNUPS, {
      email,
      kind,
      amount,
      sceneId: typeof payload.scene_id === "string" ? payload.scene_id : "",
      note: typeof payload.note === "string" ? payload.note : "Logged by admin",
    });
    return json({ ok: true });
  }

  if (path === "/api/admin/groups") {
    if (payload.action === "delete") {
      const id = typeof payload.id === "string" ? payload.id : "";
      const del = await deleteAccessGroup(env.SIGNUPS, id);
      if (!del.ok) return json({ error: del.error }, 400);
      return json(del);
    }
    const saved = await upsertAccessGroup(env.SIGNUPS, {
      id: typeof payload.id === "string" ? payload.id : undefined,
      name: typeof payload.name === "string" ? payload.name : undefined,
      description: typeof payload.description === "string" ? payload.description : undefined,
      pages: payload.pages,
    });
    if (!saved.ok) return json({ error: saved.error }, 400);
    return json(saved);
  }

  if (path === "/api/admin/groups/members") {
    const email = typeof payload.email === "string" ? payload.email : "";
    if (Array.isArray(payload.groups)) {
      const gIds = payload.groups.filter((g): g is string => typeof g === "string");
      const res = await setUserGroups(env.SIGNUPS, email, gIds, adminEmail);
      if (!res.ok) return json({ error: res.error }, 400);
      return json(res);
    }
    const groupId = typeof payload.group_id === "string" ? payload.group_id : "";
    const member = Boolean(payload.member);
    const res = await setUserGroupMembership(env.SIGNUPS, email, groupId, member, adminEmail);
    if (!res.ok) return json({ error: res.error }, 400);
    return json(res);
  }

  if (path === "/api/admin/permissions/toggle") {
    const target = typeof payload.target === "string" ? payload.target : "user";
    const page = typeof payload.page === "string" ? payload.page : "";
    if (target === "group") {
      const groupId = typeof payload.group_id === "string" ? payload.group_id : "";
      const res = await setGroupPagePermission(env.SIGNUPS, groupId, page, Boolean(payload.allowed));
      if (!res.ok) return json({ error: res.error }, 400);
      return json(res);
    }
    const email = typeof payload.email === "string" ? payload.email : "";
    const allowed = payload.allowed === null ? null : Boolean(payload.allowed);
    const res = await setUserPagePermission(env.SIGNUPS, email, page, allowed, adminEmail);
    if (!res.ok) return json({ error: res.error }, 400);
    return json(res);
  }

  if (path === "/api/admin/permissions/bulk") {
    const res = await bulkUpdatePermissions(env.SIGNUPS, adminEmail, payload);
    if (!res.ok) return json({ error: res.error }, 400);
    return json(res);
  }

  return json({ error: "Not found." }, 404);
}

async function handleVideoApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const auth = await authenticateRenderRequest(request, env);
  if ("error" in auth) return auth.error;
  if (auth.user.email && env.SIGNUPS) {
    const allowed = await canUserAccessToolEffective(env, auth.user.email, "video");
    if (!allowed) {
      return json({ error: 'Access to "video" is not enabled for your account.' }, 403);
    }
  }

  const owner = (auth.user.email || "local").trim().toLowerCase() || "local";
  if (path === "/api/video/project") {
    if (!env.SIGNUPS) {
      return request.method === "GET" ? json({ ok: true, project: null }) : json({ ok: true });
    }
    await env.SIGNUPS.prepare(
      `CREATE TABLE IF NOT EXISTS video_projects (
        owner_email TEXT PRIMARY KEY,
        project_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`
    ).run();

    if (request.method === "GET") {
      const row = await env.SIGNUPS.prepare(
        "SELECT project_json, updated_at FROM video_projects WHERE owner_email = ? LIMIT 1"
      )
        .bind(owner)
        .first<{ project_json: string; updated_at: number }>();
      if (!row?.project_json) return json({ ok: true, project: null });
      try {
        return json({ ok: true, project: JSON.parse(row.project_json), updated_at: row.updated_at });
      } catch {
        return json({ ok: true, project: null });
      }
    }

    if (request.method === "POST") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: "Invalid JSON." }, 400);
      }
      const raw = JSON.stringify(body ?? {});
      if (raw.length > 500_000) return json({ error: "Project payload too large." }, 413);
      const now = Date.now();
      await env.SIGNUPS.prepare(
        `INSERT INTO video_projects (owner_email, project_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(owner_email) DO UPDATE SET
           project_json = excluded.project_json,
           updated_at = excluded.updated_at`
      )
        .bind(owner, raw, now)
        .run();
      return json({ ok: true, updated_at: now });
    }

    return json({ error: "Method not allowed." }, 405);
  }

  return json({ error: "Not found." }, 404);
}

const workerHandler = {
  scheduled(_controller: unknown, env: Env, ctx: { waitUntil(task: Promise<unknown>): void }) {
    ctx.waitUntil(retryJoinEmails(env));
  },
  async fetch(request: Request, env: Env, ctx?: { waitUntil(task: Promise<unknown>): void }): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const runtimeMode = await resolveRuntimeMode(request, env);
    const envCtx = resolveEnvContext(runtimeMode);
    const effectiveEnv: Env =
      runtimeMode === "test"
        ? {
            ...env,
            SEND_EMAIL: createTestEmailSink(getCatalogStub(env, "test:global"), "auth"),
            JOIN_EMAIL: createTestEmailSink(getCatalogStub(env, "test:global"), "join"),
          }
        : env;

    const isTestWorkbenchFrame =
      url.hostname.toLowerCase() === "test.buildrobots.us" &&
      (url.searchParams.has("__wb") || request.headers.get("Sec-Fetch-Dest") === "iframe") &&
      path !== "/login" &&
      !path.startsWith("/auth/");

    const attachModeHeaders = (res: Response): Response => {
      if (runtimeMode !== "test" && !isTestWorkbenchFrame) return res;
      const h = new Headers(res.headers);
      if (runtimeMode === "test") {
        for (const [k, v] of Object.entries(modeResponseHeaders(envCtx))) {
          h.set(k, v);
        }
      }
      if (isTestWorkbenchFrame) {
        const csp = h.get("Content-Security-Policy");
        if (csp && csp.includes("frame-ancestors 'none'")) {
          h.set("Content-Security-Policy", csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
        }
        if ((h.get("X-Frame-Options") || "").toUpperCase() === "DENY") {
          h.set("X-Frame-Options", "SAMEORIGIN");
        }
      }
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
    };

    // 1. PKCE CLI Auth & Ed25519 Agent Login routes (/api/auth/cli/*, /auth/cli/approve, /api/auth/me, /api/auth/agent-login)
    const cliAuthRes = await handleCliAuthRoute(request, effectiveEnv, { runtimeMode });
    if (cliAuthRes) return attachModeHeaders(cliAuthRes);

    const agentAuthRes = await handleAgentAuthRoute(request, effectiveEnv);
    if (agentAuthRes) return attachModeHeaders(agentAuthRes);

    // 2. Magic-link web auth routes
    if (
      path === "/login" ||
      path === "/login/" ||
      path.startsWith("/auth/") ||
      path === "/api/auth/request-link" ||
      path === "/api/auth/verify" ||
      path === "/api/auth/logout"
    ) {
      const authRes = await handleAuthRoute(request, effectiveEnv);
      if (authRes) return attachModeHeaders(authRes);
    }

    // 3. test.buildrobots.us Live Workbench & Test Control routes
    const testCtrlRes = await handleTestControlRoute(request, effectiveEnv, (innerReq) =>
      workerHandler.fetch(innerReq, env, ctx),
    );
    if (testCtrlRes) return testCtrlRes;

    // 4. Self-hosted R2 code portal, deployments, logs, and /api/code/*
    const codeRes = await handleLiveCodeRoute(request, effectiveEnv);
    if (codeRes) return attachModeHeaders(codeRes);

    // 5. Multi-tenant accounts & superuser admin (/buildrobots/admin, /<account>/, /<account>/admin, /api/accounts/*)
    const accountRes = await handleAccountRoute(request, effectiveEnv);
    if (accountRes) return attachModeHeaders(accountRes);

    // 5b. Stripe $1,000 Annual Membership Checkout & Webhook routes (/checkout, /api/billing/*)
    const billingRes = await handleBillingRoute(request, effectiveEnv, runtimeMode);
    if (billingRes) return attachModeHeaders(billingRes);

    if (path === "/api/signup") return attachModeHeaders(await signup(request, effectiveEnv, runtimeMode));
    if (path === "/api/site-content") return attachModeHeaders(await handleSiteContentApi(request, effectiveEnv));
    if (path === "/api/auth/session") return attachModeHeaders(await handleAuthSession(request, effectiveEnv));
    if (path.startsWith("/api/admin/")) return attachModeHeaders(await handleAdminApi(request, effectiveEnv));
    if (path.startsWith("/api/user/")) return attachModeHeaders(await handleUserApi(request, effectiveEnv));
    if (path.startsWith("/api/video/")) return attachModeHeaders(await handleVideoApi(request, effectiveEnv));
    if (path.startsWith("/api/render/")) return attachModeHeaders(await handleRenderApi(request, effectiveEnv, fetch, ctx));
    if (path.startsWith("/api/")) return attachModeHeaders(json({ error: "Not found." }, 404));
    if (isProtectedExtraPath(path)) {
      const auth = await authenticateRenderRequest(request, effectiveEnv);
      if ("error" in auth) {
        const host = url.hostname.toLowerCase();
        const accept = (request.headers.get("Accept") || "").toLowerCase();
        const wantsJson = accept.includes("application/json") && !accept.includes("text/html");
        if (isMagicLinkEnabledForHost(effectiveEnv, host) && (request.method === "GET" || request.method === "HEAD") && !wantsJson) {
          return new Response(null, {
            status: 303,
            headers: {
              Location: buildLoginRedirectUrl(url),
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
        return auth.error;
      }
      if (
        (path === "/admin" || path.startsWith("/admin/")) &&
        !(await isSiteSuperuser(effectiveEnv.SIGNUPS, auth.user.email, effectiveEnv))
      ) {
        return new Response("Forbidden", {
          status: 403,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      const gatedSlug = pageSlugFromPath(path);
      if (gatedSlug && auth.user.email && effectiveEnv.SIGNUPS) {
        const permitted = await canUserAccessToolEffective(effectiveEnv, auth.user.email, gatedSlug);
        if (!permitted) {
          const accept = (request.headers.get("Accept") || "").toLowerCase();
          if (accept.includes("application/json") && !accept.includes("text/html")) {
            return json({ error: `Access to "${gatedSlug}" is not enabled for your account.`, page: gatedSlug }, 403);
          }
          const html = `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Access Restricted · Build Robots</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080a0d;color:#f3f5f8;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.card{max-width:460px;padding:28px;background:#101318;border:1px solid #262f3e}h1{margin:0 0 10px;font-size:18px;font-family:ui-monospace,monospace;text-transform:uppercase;letter-spacing:.06em}p{margin:0 0 16px;color:rgba(243,245,248,.75);font-size:14px;line-height:1.5}.row{display:flex;gap:8px;flex-wrap:wrap}a{display:inline-flex;align-items:center;height:34px;padding:0 12px;background:#171c24;color:#f3f5f8;text-decoration:none;font-family:ui-monospace,monospace;font-size:11px;text-transform:uppercase;letter-spacing:.06em}a.primary{background:#f3f5f8;color:#080a0d}</style></head><body><main class="card"><h1>Access Restricted</h1><p>Your account (<strong>${escapeHtmlText(auth.user.email)}</strong>) does not currently have permission to view <code>/${escapeHtmlText(gatedSlug)}/</code>. Ask your account admin or <code>timcash@gmail.com</code> to enable this tool.</p><div class="row"><a class="primary" href="/">Home</a><a href="/user/">Account</a><a href="/auth/logout">Sign out</a></div></main></body></html>`;
          return new Response(html, {
            status: 403,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
      }
    }

    // 6. Serve R2 TEST/MAIN lane override if active; otherwise fall back to bundled static ASSETS
    if (runtimeMode === "test" || (!path.startsWith("/video/media/") && !path.startsWith("/media/"))) {
      const laneRes = await tryServeLaneAsset(request, effectiveEnv, runtimeMode);
      if (laneRes) return attachModeHeaders(laneRes);
    }

    const response = await effectiveEnv.ASSETS.fetch(request);
    if (
      path.startsWith("/video/") &&
      /\.(mp4|webm)$/i.test(path) &&
      (request.method === "GET" || request.method === "HEAD") &&
      response.status === 200
    ) {
      const rangeHeader = request.headers.get("Range");
      if (rangeHeader && request.method === "GET") {
        const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (m) {
          const buf = await response.arrayBuffer();
          const total = buf.byteLength;
          let start = m[1] ? Number(m[1]) : 0;
          let end = m[2] ? Number(m[2]) : total - 1;
          if (!m[1] && m[2]) {
            const suffix = Number(m[2]);
            start = Math.max(0, total - suffix);
            end = total - 1;
          }
          if (start >= total || start > end || start < 0) {
            return new Response(null, {
              status: 416,
              headers: { "Content-Range": `bytes */${total}`, "Accept-Ranges": "bytes" },
            });
          }
          end = Math.min(end, total - 1);
          const slice = buf.slice(start, end + 1);
          const headers = new Headers(response.headers);
          headers.set("Accept-Ranges", "bytes");
          headers.set("Content-Range", `bytes ${start}-${end}/${total}`);
          headers.set("Content-Length", String(slice.byteLength));
          return new Response(slice, { status: 206, headers });
        }
      }
      if (!response.headers.get("Accept-Ranges")) {
        const headers = new Headers(response.headers);
        headers.set("Accept-Ranges", "bytes");
        return new Response(response.body, { status: response.status, headers });
      }
    }
    if ((path === "/" || path === "/index.html") && request.method === "GET" && response.ok) {
      const contentType = response.headers.get("Content-Type") || "";
      if (contentType.includes("text/html") || contentType === "") {
        const saved = await loadSiteContentMap(env.SIGNUPS);
        if (Object.keys(saved).length > 0) {
          const html = await response.text();
          const updated = applySiteContentToHtml(html, saved);
          const headers = new Headers(response.headers);
          headers.set("Cache-Control", "no-store");
          headers.delete("Content-Length");
          return attachModeHeaders(new Response(updated, { status: response.status, headers }));
        }
      }
    }
    return attachModeHeaders(response);
  },
};

export default workerHandler;
