import type { Database } from "./join-email.ts";
import {
  RENDER_MODELS,
  getRenderModelOption,
  type RenderEffort,
} from "./render-models.ts";

export interface UserProfileRecord {
  email: string;
  display_name: string;
  role: string;
  bio: string;
  default_model: string;
  default_effort: RenderEffort;
  gallery_loop_all: boolean;
  created_at: string;
  updated_at: string;
  last_seen_at: string;
  last_ip: string;
  last_location: string;
  login_count: number;
}

export interface UserStats {
  total_interactions: number;
  total_prompts: number;
  total_chats: number;
  completed_prompts: number;
  active_prompts: number;
  failed_prompts: number;
  components_touched: number;
  first_activity_at: string;
  last_activity_at: string;
}

export interface UserComponentSummary {
  scene_id: string;
  blend: string;
  total: number;
  prompts: number;
  chats: number;
  last_at: string;
  last_status: string;
}

export interface UserHistoryEntry {
  id: string;
  created_at: string;
  updated_at: string;
  kind: "chat" | "render";
  scene_id: string;
  blend: string;
  agent: string;
  model: string;
  effort: string;
  mode: string;
  prompt: string;
  job_id: string;
  status: string;
  response_text: string;
  error: string;
  ip_address: string;
  city: string;
  region: string;
  country: string;
}

const DEFAULT_MODEL_ID = RENDER_MODELS[0].id;
const DEFAULT_EFFORT: RenderEffort = RENDER_MODELS[0].defaultEffort;

const userProfilesSchema = `CREATE TABLE IF NOT EXISTS user_profiles (
  email TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT 'opus',
  default_effort TEXT NOT NULL DEFAULT 'high',
  gallery_loop_all INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_ip TEXT NOT NULL DEFAULT '',
  last_location TEXT NOT NULL DEFAULT '',
  login_count INTEGER NOT NULL DEFAULT 0
)`;

const userProfilesInitialized = new WeakMap<Database, Promise<unknown>>();

export async function ensureUserProfilesTable(db: Database): Promise<void> {
  if (!userProfilesInitialized.has(db)) {
    userProfilesInitialized.set(
      db,
      db.prepare(userProfilesSchema).run().catch((err) => {
        userProfilesInitialized.delete(db);
        throw err;
      }),
    );
  }
  await userProfilesInitialized.get(db);
}

interface RawUserProfileRow {
  email: string;
  display_name: string;
  role: string;
  bio: string;
  default_model: string;
  default_effort: string;
  gallery_loop_all: number;
  created_at: string;
  updated_at: string;
  last_seen_at: string;
  last_ip: string;
  last_location: string;
  login_count: number;
}

function formatLocationFromRequest(request: Request): { ip: string; location: string } {
  const cf = (request as Request & { cf?: Record<string, unknown> }).cf;
  const ip = (
    request.headers.get("CF-Connecting-IP")?.trim() ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    ""
  ).slice(0, 128);
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const parts = [
    str(cf?.city),
    str(cf?.regionCode) || str(cf?.region),
    str(cf?.country) || request.headers.get("CF-IPCountry")?.trim() || "",
  ].filter(Boolean);
  return { ip, location: parts.join(", ").slice(0, 160) };
}

function normalizeModelAndEffort(
  rawModel: string | undefined,
  rawEffort: string | undefined,
): { model: string; effort: RenderEffort } {
  const option = getRenderModelOption((rawModel ?? "").trim().toLowerCase());
  const candidate = (rawEffort ?? "").trim().toLowerCase() as RenderEffort;
  const effort = option.efforts.includes(candidate) ? candidate : option.defaultEffort;
  return { model: option.id, effort };
}

function hydrateProfile(row: RawUserProfileRow): UserProfileRecord {
  const { model, effort } = normalizeModelAndEffort(row.default_model, row.default_effort);
  return {
    email: row.email,
    display_name: row.display_name || "",
    role: row.role || "",
    bio: row.bio || "",
    default_model: model,
    default_effort: effort,
    gallery_loop_all: Boolean(row.gallery_loop_all),
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_seen_at: row.last_seen_at,
    last_ip: row.last_ip || "",
    last_location: row.last_location || "",
    login_count: Number(row.login_count) || 0,
  };
}

export async function recordUserLogin(
  db: Database,
  rawEmail: string,
  request: Request,
): Promise<void> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return;
  try {
    await ensureUserProfilesTable(db);
    const now = new Date().toISOString();
    const { ip, location } = formatLocationFromRequest(request);
    await db
      .prepare(
        `INSERT INTO user_profiles (
          email, display_name, role, bio, default_model, default_effort, gallery_loop_all,
          created_at, updated_at, last_seen_at, last_ip, last_location, login_count
        ) VALUES (?, '', '', '', ?, ?, 0, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(email) DO UPDATE SET
          last_seen_at = excluded.last_seen_at,
          last_ip = CASE WHEN excluded.last_ip <> '' THEN excluded.last_ip ELSE user_profiles.last_ip END,
          last_location = CASE WHEN excluded.last_location <> '' THEN excluded.last_location ELSE user_profiles.last_location END,
          login_count = user_profiles.login_count + 1`,
      )
      .bind(email, DEFAULT_MODEL_ID, DEFAULT_EFFORT, now, now, now, ip, location)
      .run();
  } catch {
    // Non-blocking audit update.
  }
}

export async function getOrCreateUserProfile(
  db: Database,
  rawEmail: string,
  request: Request,
): Promise<UserProfileRecord> {
  const email = rawEmail.trim().toLowerCase();
  await ensureUserProfilesTable(db);
  const now = new Date().toISOString();
  const { ip, location } = formatLocationFromRequest(request);
  const existing = await db
    .prepare("SELECT * FROM user_profiles WHERE email = ?")
    .bind(email)
    .first<RawUserProfileRow>();

  if (!existing) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO user_profiles (
          email, display_name, role, bio, default_model, default_effort, gallery_loop_all,
          created_at, updated_at, last_seen_at, last_ip, last_location, login_count
        ) VALUES (?, '', '', '', ?, ?, 0, ?, ?, ?, ?, ?, 1)`,
      )
      .bind(email, DEFAULT_MODEL_ID, DEFAULT_EFFORT, now, now, now, ip, location)
      .run();
  } else {
    await db
      .prepare(
        `UPDATE user_profiles SET
          last_seen_at = ?,
          last_ip = CASE WHEN ? <> '' THEN ? ELSE last_ip END,
          last_location = CASE WHEN ? <> '' THEN ? ELSE last_location END
        WHERE email = ?`,
      )
      .bind(now, ip, ip, location, location, email)
      .run();
  }

  const row = await db
    .prepare("SELECT * FROM user_profiles WHERE email = ?")
    .bind(email)
    .first<RawUserProfileRow>();

  if (!row) {
    return {
      email,
      display_name: "",
      role: "",
      bio: "",
      default_model: DEFAULT_MODEL_ID,
      default_effort: DEFAULT_EFFORT,
      gallery_loop_all: false,
      created_at: now,
      updated_at: now,
      last_seen_at: now,
      last_ip: ip,
      last_location: location,
      login_count: 1,
    };
  }
  return hydrateProfile(row);
}

export async function updateUserProfile(
  db: Database,
  rawEmail: string,
  request: Request,
  input: Record<string, unknown>,
): Promise<{ ok: true; profile: UserProfileRecord } | { ok: false; error: string }> {
  const email = rawEmail.trim().toLowerCase();
  const current = await getOrCreateUserProfile(db, email, request);

  let displayName = current.display_name;
  if (Object.prototype.hasOwnProperty.call(input, "display_name")) {
    if (typeof input.display_name !== "string") {
      return { ok: false, error: "display_name must be a string." };
    }
    displayName = input.display_name.trim().slice(0, 80);
  }

  let role = current.role;
  if (Object.prototype.hasOwnProperty.call(input, "role")) {
    if (typeof input.role !== "string") {
      return { ok: false, error: "role must be a string." };
    }
    role = input.role.trim().slice(0, 80);
  }

  let bio = current.bio;
  if (Object.prototype.hasOwnProperty.call(input, "bio")) {
    if (typeof input.bio !== "string") {
      return { ok: false, error: "bio must be a string." };
    }
    bio = input.bio.trim().slice(0, 400);
  }

  let defaultModel = current.default_model;
  if (Object.prototype.hasOwnProperty.call(input, "default_model")) {
    if (typeof input.default_model !== "string") {
      return { ok: false, error: "default_model must be a string." };
    }
    const normalizedId = input.default_model.trim().toLowerCase();
    const modelOption = RENDER_MODELS.find((m) => m.id === normalizedId);
    if (!modelOption) {
      return { ok: false, error: `Unsupported model "${input.default_model}".` };
    }
    defaultModel = modelOption.id;
  }

  const activeModelOption = getRenderModelOption(defaultModel);
  let defaultEffort: RenderEffort = activeModelOption.efforts.includes(current.default_effort)
    ? current.default_effort
    : activeModelOption.defaultEffort;

  if (Object.prototype.hasOwnProperty.call(input, "default_effort")) {
    if (typeof input.default_effort !== "string") {
      return { ok: false, error: "default_effort must be a string." };
    }
    const candidate = input.default_effort.trim().toLowerCase() as RenderEffort;
    if (!activeModelOption.efforts.includes(candidate)) {
      return {
        ok: false,
        error: `Effort "${input.default_effort}" is not supported for ${activeModelOption.label}.`,
      };
    }
    defaultEffort = candidate;
  }

  let galleryLoopAll = current.gallery_loop_all;
  if (Object.prototype.hasOwnProperty.call(input, "gallery_loop_all")) {
    if (typeof input.gallery_loop_all !== "boolean") {
      return { ok: false, error: "gallery_loop_all must be a boolean." };
    }
    galleryLoopAll = input.gallery_loop_all;
  }

  const now = new Date().toISOString();
  const { ip, location } = formatLocationFromRequest(request);
  await db
    .prepare(
      `UPDATE user_profiles
       SET display_name = ?, role = ?, bio = ?, default_model = ?, default_effort = ?,
           gallery_loop_all = ?, updated_at = ?, last_seen_at = ?,
           last_ip = CASE WHEN ? <> '' THEN ? ELSE last_ip END,
           last_location = CASE WHEN ? <> '' THEN ? ELSE last_location END
       WHERE email = ?`,
    )
    .bind(
      displayName,
      role,
      bio,
      defaultModel,
      defaultEffort,
      galleryLoopAll ? 1 : 0,
      now,
      now,
      ip,
      ip,
      location,
      location,
      email,
    )
    .run();

  const updated = await db
    .prepare("SELECT * FROM user_profiles WHERE email = ?")
    .bind(email)
    .first<RawUserProfileRow>();

  return {
    ok: true,
    profile: updated
      ? hydrateProfile(updated)
      : {
          ...current,
          display_name: displayName,
          role,
          bio,
          default_model: defaultModel,
          default_effort: defaultEffort,
          gallery_loop_all: galleryLoopAll,
          updated_at: now,
          last_seen_at: now,
        },
  };
}

interface RawHistoryRow {
  id: string;
  created_at: string;
  updated_at: string;
  kind: string;
  scene_id: string;
  blend: string;
  agent: string;
  model: string;
  effort: string;
  mode: string;
  prompt: string;
  job_id: string;
  status: string;
  response_text: string;
  error: string;
  ip_address: string;
  city: string;
  region: string;
  country: string;
}

function componentKey(sceneId: string, blend: string): string {
  const s = sceneId.trim().toLowerCase();
  if (s) return s;
  const b = blend.split(/[\\/]/).pop()?.trim().toLowerCase() || "";
  return b || "general";
}

export async function loadUserHistoryAndStats(
  db: Database,
  rawEmail: string,
  rawUserId: string,
  options: { kind?: string; scene?: string; q?: string; limit?: number } = {},
): Promise<{
  stats: UserStats;
  components: UserComponentSummary[];
  interactions: UserHistoryEntry[];
}> {
  const email = rawEmail.trim().toLowerCase();
  const userId = rawUserId.trim().toLowerCase() || email;
  const matchEmail = email || userId;
  const { results } = await db
    .prepare(
      `SELECT id, created_at, updated_at, kind, scene_id, blend, agent, model, effort, mode,
              prompt, job_id, status, response_text, error, ip_address, city, region, country
       FROM render_chat_logs
       WHERE LOWER(user_email) = ? OR LOWER(user_id) = ?
       ORDER BY created_at DESC
       LIMIT 500`,
    )
    .bind(matchEmail, userId)
    .all<RawHistoryRow>();

  const stats: UserStats = {
    total_interactions: results.length,
    total_prompts: 0,
    total_chats: 0,
    completed_prompts: 0,
    active_prompts: 0,
    failed_prompts: 0,
    components_touched: 0,
    first_activity_at: results.length > 0 ? results[results.length - 1].created_at : "",
    last_activity_at: results.length > 0 ? results[0].created_at : "",
  };

  const componentMap = new Map<string, UserComponentSummary>();

  const allEntries: UserHistoryEntry[] = results.map((row) => {
    const kind: "chat" | "render" = row.kind === "chat" ? "chat" : "render";
    const status = (row.status || (kind === "chat" ? "posted" : "submitted")).toLowerCase();
    if (kind === "chat") {
      stats.total_chats += 1;
    } else {
      stats.total_prompts += 1;
      if (status === "completed") stats.completed_prompts += 1;
      else if (status === "failed" || status === "error") stats.failed_prompts += 1;
      else stats.active_prompts += 1;
    }

    const key = componentKey(row.scene_id || "", row.blend || "");
    const existingComp = componentMap.get(key);
    const cleanBlend = row.blend || row.scene_id || "General";
    if (!existingComp) {
      componentMap.set(key, {
        scene_id: row.scene_id || "",
        blend: cleanBlend,
        total: 1,
        prompts: kind === "render" ? 1 : 0,
        chats: kind === "chat" ? 1 : 0,
        last_at: row.created_at,
        last_status: status,
      });
    } else {
      existingComp.total += 1;
      if (kind === "render") existingComp.prompts += 1;
      else existingComp.chats += 1;
      if (!existingComp.scene_id && row.scene_id) existingComp.scene_id = row.scene_id;
    }

    return {
      id: row.id,
      created_at: row.created_at,
      updated_at: row.updated_at,
      kind,
      scene_id: row.scene_id || "",
      blend: row.blend || "",
      agent: row.agent || "",
      model: row.model || "",
      effort: row.effort || "",
      mode: row.mode || "",
      prompt: row.prompt || "",
      job_id: row.job_id || "",
      status,
      response_text: row.response_text || "",
      error: row.error || "",
      ip_address: row.ip_address || "",
      city: row.city || "",
      region: row.region || "",
      country: row.country || "",
    };
  });

  const components = Array.from(componentMap.values()).sort((a, b) =>
    b.last_at.localeCompare(a.last_at),
  );
  stats.components_touched = components.length;

  const kindFilter = (options.kind || "all").trim().toLowerCase();
  const sceneFilter = (options.scene || "").trim().toLowerCase();
  const queryFilter = (options.q || "").trim().toLowerCase();
  const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 100)));

  const filtered = allEntries
    .filter((entry) => {
      if (kindFilter === "render" && entry.kind !== "render") return false;
      if (kindFilter === "chat" && entry.kind !== "chat") return false;
      if (sceneFilter) {
        const key = componentKey(entry.scene_id, entry.blend);
        if (
          entry.scene_id.toLowerCase() !== sceneFilter &&
          entry.blend.toLowerCase() !== sceneFilter &&
          key !== sceneFilter
        ) {
          return false;
        }
      }
      if (queryFilter) {
        const haystack = [
          entry.prompt,
          entry.response_text,
          entry.error,
          entry.scene_id,
          entry.blend,
          entry.model,
          entry.status,
        ]
          .join("\n")
          .toLowerCase();
        if (!haystack.includes(queryFilter)) return false;
      }
      return true;
    })
    .slice(0, limit);

  return { stats, components, interactions: filtered };
}
