import type { Database } from "./join-email.ts";

export const ADMIN_EMAIL = "timcash@gmail.com";

export function isAdminEmail(email: string | null | undefined): boolean {
  return (email ?? "").trim().toLowerCase() === ADMIN_EMAIL;
}

export interface SitePermissionPage {
  slug: string;
  label: string;
  href: string;
  description: string;
}

export const SITE_PERMISSION_PAGES: readonly SitePermissionPage[] = [
  { slug: "render", label: "Render", href: "/render/", description: "3D Blender render studio & GPU queue" },
  { slug: "video", label: "Video", href: "/video/", description: "Multi-track video composer & renderer" },
  { slug: "supply-chain", label: "Supply Chain", href: "/supply-chain/", description: "Domestic robotics supply-chain workspace" },
  { slug: "generate", label: "Generate", href: "/generate/", description: "AI asset & scene generation workspace" },
  { slug: "assembler", label: "Assembler", href: "/assembler/", description: "Robot cell assembly workspace" },
  { slug: "map", label: "Map", href: "/map/", description: "U.S. manufacturing & deployment map" },
  { slug: "contracts", label: "Contracts", href: "/contracts/", description: "Procurement & manufacturing contracts" },
  { slug: "policy", label: "Policy", href: "/policy/", description: "Robotics policy & trade-group workspace" },
  { slug: "workforce", label: "Workforce", href: "/workforce/", description: "Technician & operator training portal" },
  { slug: "mesh", label: "Mesh", href: "/mesh/", description: "Compute & robot mesh status" },
] as const;

export const VALID_PAGE_SLUGS = new Set(SITE_PERMISSION_PAGES.map((p) => p.slug));

export function normalizePageSlug(raw: string | null | undefined): string | null {
  const cleaned = (raw ?? "").trim().toLowerCase().replace(/^\/+|\/+$/g, "");
  return VALID_PAGE_SLUGS.has(cleaned) ? cleaned : null;
}

export function pageSlugFromPath(path: string): string | null {
  const seg = path.replace(/^\/+/, "").split("/")[0]?.toLowerCase() || "";
  return VALID_PAGE_SLUGS.has(seg) ? seg : null;
}

export interface AccessGroupRow {
  id: string;
  name: string;
  description: string;
  pages: string[];
  member_count: number;
  members: string[];
  created_at: string;
  updated_at: string;
}

export type PagePermissionSource = "admin" | "override-allow" | "override-deny" | "group" | "default" | "none";

export interface GlobalRateLimits {
  default_max_prompts_per_day: number;
  default_max_vast_minutes_per_day: number;
  default_max_higgsfield_minutes_per_day: number;
  exempt_admin: boolean;
  updated_at: string;
  updated_by: string;
}

export interface InvitedUserRow {
  email: string;
  status: "active" | "revoked";
  note: string;
  invited_by: string;
  invited_at: string;
  last_invited_at: string;
  invite_count: number;
  max_prompts_per_day: number | null;
  max_vast_minutes_per_day: number | null;
  max_higgsfield_minutes_per_day: number | null;
  updated_at: string;
}

export interface DailyUsageTotals {
  prompts: number;
  vast_minutes: number;
  higgsfield_minutes: number;
}

export interface EffectiveUserLimits {
  max_prompts_per_day: number;
  max_vast_minutes_per_day: number;
  max_higgsfield_minutes_per_day: number;
  exempt: boolean;
}

export interface UsageLedgerEntry {
  id: string;
  created_at: string;
  day_utc: string;
  email: string;
  kind: "prompt" | "vast" | "higgsfield";
  amount: number;
  scene_id: string;
  job_id: string;
  note: string;
}

export const DEFAULT_GLOBAL_LIMITS: Omit<GlobalRateLimits, "updated_at" | "updated_by"> = {
  default_max_prompts_per_day: 20,
  default_max_vast_minutes_per_day: 15,
  default_max_higgsfield_minutes_per_day: 10,
  exempt_admin: true,
};

const invitedUsersSchema = `CREATE TABLE IF NOT EXISTS invited_users (
  email TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'active',
  note TEXT NOT NULL DEFAULT '',
  invited_by TEXT NOT NULL DEFAULT '',
  invited_at TEXT NOT NULL,
  last_invited_at TEXT NOT NULL,
  invite_count INTEGER NOT NULL DEFAULT 1,
  max_prompts_per_day INTEGER,
  max_vast_minutes_per_day INTEGER,
  max_higgsfield_minutes_per_day INTEGER,
  updated_at TEXT NOT NULL
)`;

const rateLimitSettingsSchema = `CREATE TABLE IF NOT EXISTS rate_limit_settings (
  id TEXT PRIMARY KEY,
  default_max_prompts_per_day INTEGER NOT NULL DEFAULT 20,
  default_max_vast_minutes_per_day INTEGER NOT NULL DEFAULT 15,
  default_max_higgsfield_minutes_per_day INTEGER NOT NULL DEFAULT 10,
  exempt_admin INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
)`;

const usageLedgerSchema = `CREATE TABLE IF NOT EXISTS usage_ledger (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  email TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount REAL NOT NULL,
  scene_id TEXT NOT NULL DEFAULT '',
  job_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
)`;
const usageLedgerEmailDayIdx = `CREATE INDEX IF NOT EXISTS idx_usage_ledger_email_day ON usage_ledger (email, day_utc, kind)`;
const usageLedgerCreatedIdx = `CREATE INDEX IF NOT EXISTS idx_usage_ledger_created ON usage_ledger (created_at DESC)`;

const accessGroupsSchema = `CREATE TABLE IF NOT EXISTS access_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  pages_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;
const userGroupsSchema = `CREATE TABLE IF NOT EXISTS user_groups (
  email TEXT NOT NULL,
  group_id TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  assigned_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (email, group_id)
)`;
const userGroupsGroupIdx = `CREATE INDEX IF NOT EXISTS idx_user_groups_group_id ON user_groups (group_id)`;
const userPagePermissionsSchema = `CREATE TABLE IF NOT EXISTS user_page_permissions (
  email TEXT NOT NULL,
  page_slug TEXT NOT NULL,
  allowed INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (email, page_slug)
)`;

const DEFAULT_ACCESS_GROUPS: Array<{ id: string; name: string; description: string; pages: string[] }> = [
  {
    id: "all-access",
    name: "All Access",
    description: "Full access to every gated Build Robots workspace page",
    pages: SITE_PERMISSION_PAGES.map((p) => p.slug),
  },
  {
    id: "render-studio",
    name: "Render Studio",
    description: "3D Blender render studio & generation tools",
    pages: ["render", "generate"],
  },
  {
    id: "video-team",
    name: "Video Team",
    description: "Video composer and render studio access",
    pages: ["video", "render"],
  },
  {
    id: "supply-chain",
    name: "Supply Chain",
    description: "Supply chain, map, contracts, policy, workforce, and mesh",
    pages: ["supply-chain", "map", "contracts", "policy", "workforce", "mesh"],
  },
];

const adminTablesInitialized = new WeakMap<Database, Promise<unknown>>();

export async function ensureAdminTables(db: Database): Promise<void> {
  if (!adminTablesInitialized.has(db)) {
    adminTablesInitialized.set(
      db,
      db
        .batch([
          db.prepare(invitedUsersSchema),
          db.prepare(rateLimitSettingsSchema),
          db.prepare(usageLedgerSchema),
          db.prepare(usageLedgerEmailDayIdx),
          db.prepare(usageLedgerCreatedIdx),
          db.prepare(accessGroupsSchema),
          db.prepare(userGroupsSchema),
          db.prepare(userGroupsGroupIdx),
          db.prepare(userPagePermissionsSchema),
        ])
        .then(async () => {
          const seeded = await db
            .prepare("SELECT id FROM rate_limit_settings WHERE id = 'groups_seeded'")
            .first<{ id: string }>();
          if (!seeded) {
            const now = new Date().toISOString();
            const stmts = DEFAULT_ACCESS_GROUPS.map((g) =>
              db
                .prepare(
                  `INSERT OR IGNORE INTO access_groups (id, name, description, pages_json, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?)`,
                )
                .bind(g.id, g.name, g.description, JSON.stringify(g.pages), now, now),
            );
            stmts.push(
              db
                .prepare(
                  `INSERT OR IGNORE INTO rate_limit_settings (
                     id, default_max_prompts_per_day, default_max_vast_minutes_per_day,
                     default_max_higgsfield_minutes_per_day, exempt_admin, updated_at, updated_by
                   ) VALUES ('groups_seeded', 0, 0, 0, 1, ?, 'system')`,
                )
                .bind(now),
            );
            await db.batch(stmts);
          }
        })
        .catch((err) => {
          adminTablesInitialized.delete(db);
          throw err;
        }),
    );
  }
  await adminTablesInitialized.get(db);
}

export function todayUtcString(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function clampLimit(value: unknown, fallback: number, max = 100_000): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.min(max, Math.floor(num));
}

export function parseOptionalLimit(value: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (value === null || value === undefined || value === "") {
    return { ok: true, value: null };
  }
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 100_000) {
    return { ok: false, error: "Limit must be a non-negative number (0 to 100000) or blank." };
  }
  return { ok: true, value: Math.floor(num) };
}

export async function getGlobalRateLimits(db: Database): Promise<GlobalRateLimits> {
  await ensureAdminTables(db);
  const row = await db
    .prepare("SELECT * FROM rate_limit_settings WHERE id = 'global'")
    .first<{
      default_max_prompts_per_day: number;
      default_max_vast_minutes_per_day: number;
      default_max_higgsfield_minutes_per_day: number;
      exempt_admin: number;
      updated_at: string;
      updated_by: string;
    }>();

  if (!row) {
    return {
      ...DEFAULT_GLOBAL_LIMITS,
      updated_at: "",
      updated_by: "",
    };
  }

  return {
    default_max_prompts_per_day: clampLimit(
      row.default_max_prompts_per_day,
      DEFAULT_GLOBAL_LIMITS.default_max_prompts_per_day,
    ),
    default_max_vast_minutes_per_day: clampLimit(
      row.default_max_vast_minutes_per_day,
      DEFAULT_GLOBAL_LIMITS.default_max_vast_minutes_per_day,
    ),
    default_max_higgsfield_minutes_per_day: clampLimit(
      row.default_max_higgsfield_minutes_per_day,
      DEFAULT_GLOBAL_LIMITS.default_max_higgsfield_minutes_per_day,
    ),
    exempt_admin: Boolean(row.exempt_admin),
    updated_at: row.updated_at || "",
    updated_by: row.updated_by || "",
  };
}

export async function updateGlobalRateLimits(
  db: Database,
  adminEmail: string,
  input: Record<string, unknown>,
): Promise<{ ok: true; settings: GlobalRateLimits } | { ok: false; error: string }> {
  const current = await getGlobalRateLimits(db);

  const parseReq = (key: string, fallback: number): { ok: true; value: number } | { ok: false; error: string } => {
    if (!Object.prototype.hasOwnProperty.call(input, key)) return { ok: true, value: fallback };
    const raw = input[key];
    const num = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(num) || num < 0 || num > 100_000) {
      return { ok: false, error: `${key} must be a non-negative integer.` };
    }
    return { ok: true, value: Math.floor(num) };
  };

  const prompts = parseReq("default_max_prompts_per_day", current.default_max_prompts_per_day);
  if (!prompts.ok) return prompts;
  const vast = parseReq("default_max_vast_minutes_per_day", current.default_max_vast_minutes_per_day);
  if (!vast.ok) return vast;
  const higgs = parseReq("default_max_higgsfield_minutes_per_day", current.default_max_higgsfield_minutes_per_day);
  if (!higgs.ok) return higgs;

  let exemptAdmin = current.exempt_admin;
  if (Object.prototype.hasOwnProperty.call(input, "exempt_admin")) {
    if (typeof input.exempt_admin !== "boolean") {
      return { ok: false, error: "exempt_admin must be a boolean." };
    }
    exemptAdmin = input.exempt_admin;
  }

  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO rate_limit_settings (
        id, default_max_prompts_per_day, default_max_vast_minutes_per_day,
        default_max_higgsfield_minutes_per_day, exempt_admin, updated_at, updated_by
      ) VALUES ('global', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        default_max_prompts_per_day = excluded.default_max_prompts_per_day,
        default_max_vast_minutes_per_day = excluded.default_max_vast_minutes_per_day,
        default_max_higgsfield_minutes_per_day = excluded.default_max_higgsfield_minutes_per_day,
        exempt_admin = excluded.exempt_admin,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by`,
    )
    .bind(prompts.value, vast.value, higgs.value, exemptAdmin ? 1 : 0, now, adminEmail)
    .run();

  return {
    ok: true,
    settings: {
      default_max_prompts_per_day: prompts.value,
      default_max_vast_minutes_per_day: vast.value,
      default_max_higgsfield_minutes_per_day: higgs.value,
      exempt_admin: exemptAdmin,
      updated_at: now,
      updated_by: adminEmail,
    },
  };
}

export async function getInvitedUser(db: Database, rawEmail: string): Promise<InvitedUserRow | null> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) return null;
  await ensureAdminTables(db);
  const row = await db
    .prepare("SELECT * FROM invited_users WHERE email = ?")
    .bind(email)
    .first<InvitedUserRow>();
  if (!row) return null;
  return {
    ...row,
    status: row.status === "revoked" ? "revoked" : "active",
    max_prompts_per_day: row.max_prompts_per_day === null || row.max_prompts_per_day === undefined ? null : Number(row.max_prompts_per_day),
    max_vast_minutes_per_day:
      row.max_vast_minutes_per_day === null || row.max_vast_minutes_per_day === undefined ? null : Number(row.max_vast_minutes_per_day),
    max_higgsfield_minutes_per_day:
      row.max_higgsfield_minutes_per_day === null || row.max_higgsfield_minutes_per_day === undefined
        ? null
        : Number(row.max_higgsfield_minutes_per_day),
    invite_count: Number(row.invite_count) || 0,
  };
}

export async function hasAnyActiveInvites(db: Database): Promise<boolean> {
  await ensureAdminTables(db);
  const row = await db
    .prepare("SELECT email FROM invited_users WHERE status = 'active' LIMIT 1")
    .first<{ email: string }>();
  return Boolean(row);
}

export async function upsertInvitedUser(
  db: Database,
  opts: {
    email: string;
    invitedBy: string;
    note?: string;
    maxPromptsPerDay?: number | null;
    maxVastMinutesPerDay?: number | null;
    maxHiggsfieldMinutesPerDay?: number | null;
    incrementInviteCount?: boolean;
  },
): Promise<InvitedUserRow> {
  const email = opts.email.trim().toLowerCase();
  await ensureAdminTables(db);
  const now = new Date().toISOString();
  const existing = await getInvitedUser(db, email);

  if (!existing) {
    await db
      .prepare(
        `INSERT INTO invited_users (
          email, status, note, invited_by, invited_at, last_invited_at, invite_count,
          max_prompts_per_day, max_vast_minutes_per_day, max_higgsfield_minutes_per_day, updated_at
        ) VALUES (?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        email,
        (opts.note ?? "").trim().slice(0, 200),
        opts.invitedBy,
        now,
        now,
        opts.incrementInviteCount === false ? 0 : 1,
        opts.maxPromptsPerDay ?? null,
        opts.maxVastMinutesPerDay ?? null,
        opts.maxHiggsfieldMinutesPerDay ?? null,
        now,
      )
      .run();
  } else {
    const nextNote = opts.note !== undefined ? opts.note.trim().slice(0, 200) : existing.note;
    const nextPrompts = opts.maxPromptsPerDay !== undefined ? opts.maxPromptsPerDay : existing.max_prompts_per_day;
    const nextVast = opts.maxVastMinutesPerDay !== undefined ? opts.maxVastMinutesPerDay : existing.max_vast_minutes_per_day;
    const nextHiggs =
      opts.maxHiggsfieldMinutesPerDay !== undefined ? opts.maxHiggsfieldMinutesPerDay : existing.max_higgsfield_minutes_per_day;
    const nextCount = opts.incrementInviteCount ? existing.invite_count + 1 : existing.invite_count;
    const nextLastInvited = opts.incrementInviteCount ? now : existing.last_invited_at;

    await db
      .prepare(
        `UPDATE invited_users
         SET status = 'active', note = ?, last_invited_at = ?, invite_count = ?,
             max_prompts_per_day = ?, max_vast_minutes_per_day = ?, max_higgsfield_minutes_per_day = ?,
             updated_at = ?
         WHERE email = ?`,
      )
      .bind(nextNote, nextLastInvited, nextCount, nextPrompts, nextVast, nextHiggs, now, email)
      .run();
  }

  return (await getInvitedUser(db, email))!;
}

export async function updateUserControlRecord(
  db: Database,
  rawEmail: string,
  adminEmail: string,
  input: Record<string, unknown>,
): Promise<{ ok: true; user: InvitedUserRow } | { ok: false; error: string }> {
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: "Valid email required." };
  }
  await ensureAdminTables(db);

  const prompts = Object.prototype.hasOwnProperty.call(input, "max_prompts_per_day")
    ? parseOptionalLimit(input.max_prompts_per_day)
    : ({ ok: true, value: undefined } as const);
  if (!prompts.ok) return prompts;

  const vast = Object.prototype.hasOwnProperty.call(input, "max_vast_minutes_per_day")
    ? parseOptionalLimit(input.max_vast_minutes_per_day)
    : ({ ok: true, value: undefined } as const);
  if (!vast.ok) return vast;

  const higgs = Object.prototype.hasOwnProperty.call(input, "max_higgsfield_minutes_per_day")
    ? parseOptionalLimit(input.max_higgsfield_minutes_per_day)
    : ({ ok: true, value: undefined } as const);
  if (!higgs.ok) return higgs;

  const existing = await getInvitedUser(db, email);
  const now = new Date().toISOString();

  let status: "active" | "revoked" = existing?.status ?? "active";
  if (Object.prototype.hasOwnProperty.call(input, "status")) {
    if (input.status !== "active" && input.status !== "revoked") {
      return { ok: false, error: 'status must be "active" or "revoked".' };
    }
    if (input.status === "revoked" && isAdminEmail(email)) {
      return { ok: false, error: "Cannot revoke the primary admin account." };
    }
    status = input.status;
  }

  const note =
    Object.prototype.hasOwnProperty.call(input, "note") && typeof input.note === "string"
      ? input.note.trim().slice(0, 200)
      : (existing?.note ?? "");

  const nextPrompts = prompts.value !== undefined ? prompts.value : (existing?.max_prompts_per_day ?? null);
  const nextVast = vast.value !== undefined ? vast.value : (existing?.max_vast_minutes_per_day ?? null);
  const nextHiggs = higgs.value !== undefined ? higgs.value : (existing?.max_higgsfield_minutes_per_day ?? null);

  if (!existing) {
    await db
      .prepare(
        `INSERT INTO invited_users (
          email, status, note, invited_by, invited_at, last_invited_at, invite_count,
          max_prompts_per_day, max_vast_minutes_per_day, max_higgsfield_minutes_per_day, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      )
      .bind(email, status, note, adminEmail, now, now, nextPrompts, nextVast, nextHiggs, now)
      .run();
  } else {
    await db
      .prepare(
        `UPDATE invited_users
         SET status = ?, note = ?, max_prompts_per_day = ?, max_vast_minutes_per_day = ?,
             max_higgsfield_minutes_per_day = ?, updated_at = ?
         WHERE email = ?`,
      )
      .bind(status, note, nextPrompts, nextVast, nextHiggs, now, email)
      .run();
  }

  return { ok: true, user: (await getInvitedUser(db, email))! };
}

export async function getUserDailyUsage(
  db: Database,
  rawEmail: string,
  dayUtc = todayUtcString(),
): Promise<DailyUsageTotals> {
  const email = rawEmail.trim().toLowerCase();
  await ensureAdminTables(db);
  const { results } = await db
    .prepare(
      `SELECT kind, COALESCE(SUM(amount), 0) AS total
       FROM usage_ledger
       WHERE email = ? AND day_utc = ?
       GROUP BY kind`,
    )
    .bind(email, dayUtc)
    .all<{ kind: string; total: number }>();

  const totals: DailyUsageTotals = { prompts: 0, vast_minutes: 0, higgsfield_minutes: 0 };
  for (const row of results) {
    const val = Number(row.total) || 0;
    if (row.kind === "prompt") totals.prompts = Math.round(val);
    else if (row.kind === "vast") totals.vast_minutes = Math.round(val * 100) / 100;
    else if (row.kind === "higgsfield") totals.higgsfield_minutes = Math.round(val * 100) / 100;
  }
  return totals;
}

export async function getEffectiveUserLimits(
  db: Database,
  rawEmail: string,
): Promise<EffectiveUserLimits> {
  const email = rawEmail.trim().toLowerCase();
  const [globalLimits, invite] = await Promise.all([
    getGlobalRateLimits(db),
    getInvitedUser(db, email),
  ]);
  const exempt = isAdminEmail(email) && globalLimits.exempt_admin;
  return {
    max_prompts_per_day:
      invite?.max_prompts_per_day !== null && invite?.max_prompts_per_day !== undefined
        ? invite.max_prompts_per_day
        : globalLimits.default_max_prompts_per_day,
    max_vast_minutes_per_day:
      invite?.max_vast_minutes_per_day !== null && invite?.max_vast_minutes_per_day !== undefined
        ? invite.max_vast_minutes_per_day
        : globalLimits.default_max_vast_minutes_per_day,
    max_higgsfield_minutes_per_day:
      invite?.max_higgsfield_minutes_per_day !== null && invite?.max_higgsfield_minutes_per_day !== undefined
        ? invite.max_higgsfield_minutes_per_day
        : globalLimits.default_max_higgsfield_minutes_per_day,
    exempt,
  };
}

export function detectPromptCloudUsage(prompt: string): { usesVast: boolean; usesHiggsfield: boolean } {
  const text = prompt.toLowerCase();
  const explicitlyNoVast = /\b(do not|don't|no|skip|without)\s+(start|use|spin up)?\s*vast(?:\.ai)?\b/.test(text);
  const usesVast = !explicitlyNoVast && /\b(vast\.ai|vastai|rtx\s*(?:4090|5090)|cloud\s+gpu|render\s+on\s+vast)\b/.test(text);
  const explicitlyNoHiggs = /\b(do not|don't|no|skip|without)\s+(use\s+)?higgsfield\b/.test(text);
  const usesHiggsfield =
    !explicitlyNoHiggs && /\b(higgsfield|seedance|kling|soul[\s_-]?id|flux\s+video|generate\s+video)\b/.test(text);
  return { usesVast, usesHiggsfield };
}

export async function checkUserPromptQuota(
  db: Database,
  rawEmail: string,
  prompt: string,
  dayUtc = todayUtcString(),
): Promise<
  | { allowed: true; limits: EffectiveUserLimits; usage: DailyUsageTotals }
  | { allowed: false; error: string; quota_type: "prompt" | "vast" | "higgsfield"; limits: EffectiveUserLimits; usage: DailyUsageTotals }
> {
  const email = rawEmail.trim().toLowerCase();
  const [limits, usage] = await Promise.all([
    getEffectiveUserLimits(db, email),
    getUserDailyUsage(db, email, dayUtc),
  ]);
  if (limits.exempt) {
    return { allowed: true, limits, usage };
  }
  if (usage.prompts >= limits.max_prompts_per_day) {
    return {
      allowed: false,
      quota_type: "prompt",
      error: `Daily prompt limit reached (${usage.prompts}/${limits.max_prompts_per_day} prompts today). Contact timcash@gmail.com to raise your limit.`,
      limits,
      usage,
    };
  }
  const detected = detectPromptCloudUsage(prompt);
  if (detected.usesVast && usage.vast_minutes >= limits.max_vast_minutes_per_day) {
    return {
      allowed: false,
      quota_type: "vast",
      error: `Daily Vast.ai GPU time limit reached (${usage.vast_minutes}/${limits.max_vast_minutes_per_day} min today). Contact timcash@gmail.com to raise your limit.`,
      limits,
      usage,
    };
  }
  if (detected.usesHiggsfield && usage.higgsfield_minutes >= limits.max_higgsfield_minutes_per_day) {
    return {
      allowed: false,
      quota_type: "higgsfield",
      error: `Daily Higgsfield time limit reached (${usage.higgsfield_minutes}/${limits.max_higgsfield_minutes_per_day} min today). Contact timcash@gmail.com to raise your limit.`,
      limits,
      usage,
    };
  }
  return { allowed: true, limits, usage };
}

export async function recordUsageEntry(
  db: Database,
  opts: {
    id?: string;
    email: string;
    kind: "prompt" | "vast" | "higgsfield";
    amount: number;
    sceneId?: string;
    jobId?: string;
    note?: string;
    now?: Date;
  },
): Promise<void> {
  const email = opts.email.trim().toLowerCase();
  if (!email || !Number.isFinite(opts.amount) || opts.amount <= 0) return;
  await ensureAdminTables(db);
  const now = opts.now ?? new Date();
  const id = opts.id || crypto.randomUUID();
  await db
    .prepare(
      `INSERT OR IGNORE INTO usage_ledger (id, created_at, day_utc, email, kind, amount, scene_id, job_id, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      now.toISOString(),
      todayUtcString(now),
      email,
      opts.kind,
      Math.round(opts.amount * 100) / 100,
      (opts.sceneId || "").slice(0, 160),
      (opts.jobId || "").slice(0, 128),
      (opts.note || "").slice(0, 300),
    )
    .run();
}

export async function resetUserDailyUsage(
  db: Database,
  rawEmail: string,
  dayUtc = todayUtcString(),
): Promise<void> {
  const email = rawEmail.trim().toLowerCase();
  await ensureAdminTables(db);
  await db
    .prepare("DELETE FROM usage_ledger WHERE email = ? AND day_utc = ?")
    .bind(email, dayUtc)
    .run();
}

export interface AdminDirectoryUser {
  email: string;
  display_name: string;
  role: string;
  status: "active" | "revoked";
  source: "invited" | "profile" | "both";
  note: string;
  invited_at: string;
  last_invited_at: string;
  invite_count: number;
  login_count: number;
  last_seen_at: string;
  last_location: string;
  max_prompts_per_day: number | null;
  max_vast_minutes_per_day: number | null;
  max_higgsfield_minutes_per_day: number | null;
  effective_limits: EffectiveUserLimits;
  today_usage: DailyUsageTotals;
  groups: string[];
  page_overrides: Record<string, boolean>;
  effective_pages: Record<string, boolean>;
  page_sources: Record<string, PagePermissionSource>;
}

export interface AdminPageSummary extends SitePermissionPage {
  enabled_user_count: number;
  group_count: number;
}

function parsePagesJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      if (item === "*") return SITE_PERMISSION_PAGES.map((p) => p.slug);
      const slug = normalizePageSlug(item);
      if (slug && !out.includes(slug)) out.push(slug);
    }
    return out;
  } catch {
    return [];
  }
}

export function normalizeGroupId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function computeEffectiveUserPages(
  email: string,
  status: "active" | "revoked",
  groupIds: string[],
  groupsById: Map<string, { pages: string[] }>,
  overrides: Record<string, boolean>,
): { effective: Record<string, boolean>; sources: Record<string, PagePermissionSource> } {
  const effective: Record<string, boolean> = {};
  const sources: Record<string, PagePermissionSource> = {};

  if (isAdminEmail(email)) {
    for (const p of SITE_PERMISSION_PAGES) {
      effective[p.slug] = true;
      sources[p.slug] = "admin";
    }
    return { effective, sources };
  }

  if (status === "revoked") {
    for (const p of SITE_PERMISSION_PAGES) {
      effective[p.slug] = false;
      sources[p.slug] = "none";
    }
    return { effective, sources };
  }

  const validGroupIds = groupIds.filter((gid) => groupsById.has(gid));
  const groupAllowedSet = new Set<string>();
  for (const gid of validGroupIds) {
    for (const slug of groupsById.get(gid)!.pages) {
      groupAllowedSet.add(slug);
    }
  }
  const hasGroups = validGroupIds.length > 0;

  for (const p of SITE_PERMISSION_PAGES) {
    if (Object.prototype.hasOwnProperty.call(overrides, p.slug)) {
      const allowed = Boolean(overrides[p.slug]);
      effective[p.slug] = allowed;
      sources[p.slug] = allowed ? "override-allow" : "override-deny";
    } else if (hasGroups) {
      const allowed = groupAllowedSet.has(p.slug);
      effective[p.slug] = allowed;
      sources[p.slug] = allowed ? "group" : "none";
    } else {
      effective[p.slug] = true;
      sources[p.slug] = "default";
    }
  }
  return { effective, sources };
}

export async function getUserAccessSummary(
  db: Database,
  rawEmail: string,
): Promise<{
  groups: string[];
  allowed_pages: string[];
  effective_pages: Record<string, boolean>;
}> {
  const email = rawEmail.trim().toLowerCase();
  if (!email) {
    const all = SITE_PERMISSION_PAGES.map((p) => p.slug);
    return {
      groups: [],
      allowed_pages: all,
      effective_pages: Object.fromEntries(all.map((s) => [s, true])),
    };
  }
  if (isAdminEmail(email)) {
    const all = SITE_PERMISSION_PAGES.map((p) => p.slug);
    return {
      groups: [],
      allowed_pages: all,
      effective_pages: Object.fromEntries(all.map((s) => [s, true])),
    };
  }
  await ensureAdminTables(db);
  const [invite, userGroupsRes, allGroupsRes, overridesRes] = await Promise.all([
    getInvitedUser(db, email),
    db.prepare("SELECT group_id FROM user_groups WHERE email = ?").bind(email).all<{ group_id: string }>(),
    db.prepare("SELECT id, pages_json FROM access_groups").all<{ id: string; pages_json: string }>(),
    db.prepare("SELECT page_slug, allowed FROM user_page_permissions WHERE email = ?").bind(email).all<{ page_slug: string; allowed: number }>(),
  ]);

  const groupsById = new Map<string, { pages: string[] }>();
  for (const g of allGroupsRes.results) {
    groupsById.set(g.id, { pages: parsePagesJson(g.pages_json) });
  }
  const groupIds = userGroupsRes.results.map((r) => r.group_id).filter((id) => groupsById.has(id));
  const overrides: Record<string, boolean> = {};
  for (const row of overridesRes.results) {
    const slug = normalizePageSlug(row.page_slug);
    if (slug) overrides[slug] = Boolean(row.allowed);
  }
  const status = invite?.status === "revoked" ? "revoked" : "active";
  const { effective } = computeEffectiveUserPages(email, status, groupIds, groupsById, overrides);
  return {
    groups: groupIds,
    allowed_pages: SITE_PERMISSION_PAGES.filter((p) => effective[p.slug]).map((p) => p.slug),
    effective_pages: effective,
  };
}

export async function canUserAccessPage(
  db: Database,
  rawEmail: string | null | undefined,
  rawPageSlug: string,
): Promise<boolean> {
  const slug = normalizePageSlug(rawPageSlug);
  if (!slug) return true;
  const email = (rawEmail ?? "").trim().toLowerCase();
  if (!email) return true; // local unauthenticated dev mode
  if (isAdminEmail(email)) return true;
  const summary = await getUserAccessSummary(db, email);
  return Boolean(summary.effective_pages[slug]);
}

export async function upsertAccessGroup(
  db: Database,
  input: { id?: string; name?: string; description?: string; pages?: unknown },
): Promise<{ ok: true; group: AccessGroupRow } | { ok: false; error: string }> {
  await ensureAdminTables(db);
  const rawName = typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
  const id = normalizeGroupId(typeof input.id === "string" && input.id.trim() ? input.id : rawName);
  if (!id) {
    return { ok: false, error: "Provide a valid group name or slug." };
  }
  const existing = await db
    .prepare("SELECT * FROM access_groups WHERE id = ?")
    .bind(id)
    .first<{ id: string; name: string; description: string; pages_json: string; created_at: string; updated_at: string }>();

  const name = rawName || existing?.name || id;
  const description =
    typeof input.description === "string" ? input.description.trim().slice(0, 200) : (existing?.description ?? "");

  let pages = existing ? parsePagesJson(existing.pages_json) : [];
  if (Array.isArray(input.pages)) {
    const next: string[] = [];
    for (const item of input.pages) {
      if (typeof item !== "string") continue;
      if (item === "*") {
        pages = SITE_PERMISSION_PAGES.map((p) => p.slug);
        break;
      }
      const slug = normalizePageSlug(item);
      if (slug && !next.includes(slug)) next.push(slug);
    }
    if (!input.pages.includes("*")) pages = next;
  }

  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO access_groups (id, name, description, pages_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         pages_json = excluded.pages_json,
         updated_at = excluded.updated_at`,
    )
    .bind(id, name, description, JSON.stringify(pages), existing?.created_at || now, now)
    .run();

  const membersRes = await db
    .prepare("SELECT email FROM user_groups WHERE group_id = ? ORDER BY email ASC")
    .bind(id)
    .all<{ email: string }>();
  const members = membersRes.results.map((r) => r.email);

  return {
    ok: true,
    group: {
      id,
      name,
      description,
      pages,
      member_count: members.length,
      members,
      created_at: existing?.created_at || now,
      updated_at: now,
    },
  };
}

export async function deleteAccessGroup(
  db: Database,
  rawId: string,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  await ensureAdminTables(db);
  const id = normalizeGroupId(rawId);
  if (!id) return { ok: false, error: "Valid group id required." };
  await db.batch([
    db.prepare("DELETE FROM user_groups WHERE group_id = ?").bind(id),
    db.prepare("DELETE FROM access_groups WHERE id = ?").bind(id),
  ]);
  return { ok: true, id };
}

export async function setGroupPagePermission(
  db: Database,
  rawGroupId: string,
  rawPageSlug: string,
  allowed: boolean,
): Promise<{ ok: true; group_id: string; page: string; allowed: boolean; pages: string[] } | { ok: false; error: string }> {
  await ensureAdminTables(db);
  const groupId = normalizeGroupId(rawGroupId);
  const slug = normalizePageSlug(rawPageSlug);
  if (!groupId) return { ok: false, error: "Valid group_id required." };
  if (!slug) return { ok: false, error: `Unknown page "${rawPageSlug}".` };

  const row = await db
    .prepare("SELECT id, pages_json FROM access_groups WHERE id = ?")
    .bind(groupId)
    .first<{ id: string; pages_json: string }>();
  if (!row) return { ok: false, error: `Group "${groupId}" not found.` };

  const set = new Set(parsePagesJson(row.pages_json));
  if (allowed) set.add(slug);
  else set.delete(slug);
  const pages = SITE_PERMISSION_PAGES.map((p) => p.slug).filter((s) => set.has(s));
  const now = new Date().toISOString();

  await db
    .prepare("UPDATE access_groups SET pages_json = ?, updated_at = ? WHERE id = ?")
    .bind(JSON.stringify(pages), now, groupId)
    .run();

  return { ok: true, group_id: groupId, page: slug, allowed, pages };
}

export async function setUserGroupMembership(
  db: Database,
  rawEmail: string,
  rawGroupId: string,
  member: boolean,
  adminEmail: string,
): Promise<{ ok: true; email: string; group_id: string; member: boolean } | { ok: false; error: string }> {
  await ensureAdminTables(db);
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "Valid email required." };
  const groupId = normalizeGroupId(rawGroupId);
  if (!groupId) return { ok: false, error: "Valid group_id required." };

  const exists = await db.prepare("SELECT id FROM access_groups WHERE id = ?").bind(groupId).first<{ id: string }>();
  if (!exists) return { ok: false, error: `Group "${groupId}" not found.` };

  if (member) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO user_groups (email, group_id, assigned_at, assigned_by)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(email, groupId, new Date().toISOString(), adminEmail)
      .run();
  } else {
    await db
      .prepare("DELETE FROM user_groups WHERE email = ? AND group_id = ?")
      .bind(email, groupId)
      .run();
  }
  return { ok: true, email, group_id: groupId, member };
}

export async function setUserGroups(
  db: Database,
  rawEmail: string,
  rawGroupIds: string[],
  adminEmail: string,
): Promise<{ ok: true; email: string; groups: string[] } | { ok: false; error: string }> {
  await ensureAdminTables(db);
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "Valid email required." };

  const allGroups = await db.prepare("SELECT id FROM access_groups").all<{ id: string }>();
  const validSet = new Set(allGroups.results.map((g) => g.id));
  const cleanIds = Array.from(new Set(rawGroupIds.map(normalizeGroupId).filter((id) => validSet.has(id))));
  const now = new Date().toISOString();

  const stmts = [db.prepare("DELETE FROM user_groups WHERE email = ?").bind(email)];
  for (const gid of cleanIds) {
    stmts.push(
      db
        .prepare("INSERT OR IGNORE INTO user_groups (email, group_id, assigned_at, assigned_by) VALUES (?, ?, ?, ?)")
        .bind(email, gid, now, adminEmail),
    );
  }
  await db.batch(stmts);
  return { ok: true, email, groups: cleanIds };
}

export async function setUserPagePermission(
  db: Database,
  rawEmail: string,
  rawPageSlug: string,
  allowed: boolean | null,
  adminEmail: string,
): Promise<{ ok: true; email: string; page: string; allowed: boolean | null } | { ok: false; error: string }> {
  await ensureAdminTables(db);
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "Valid email required." };
  if (isAdminEmail(email) && allowed === false) {
    return { ok: false, error: "Cannot disable page access for the primary admin account." };
  }
  const slug = normalizePageSlug(rawPageSlug);
  if (!slug) return { ok: false, error: `Unknown page "${rawPageSlug}".` };

  if (allowed === null) {
    await db
      .prepare("DELETE FROM user_page_permissions WHERE email = ? AND page_slug = ?")
      .bind(email, slug)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO user_page_permissions (email, page_slug, allowed, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(email, page_slug) DO UPDATE SET
           allowed = excluded.allowed,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`,
      )
      .bind(email, slug, allowed ? 1 : 0, new Date().toISOString(), adminEmail)
      .run();
  }
  return { ok: true, email, page: slug, allowed };
}

export async function bulkUpdatePermissions(
  db: Database,
  adminEmail: string,
  input: Record<string, unknown>,
): Promise<{ ok: true; updated: number } | { ok: false; error: string }> {
  await ensureAdminTables(db);
  const now = new Date().toISOString();
  const mode = typeof input.mode === "string" ? input.mode.trim() : "";

  if (mode === "user-all") {
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "Valid email required." };
    const allowed = input.allowed === null ? null : Boolean(input.allowed);
    if (isAdminEmail(email) && allowed === false) {
      return { ok: false, error: "Cannot disable pages for the primary admin account." };
    }
    if (allowed === null) {
      await db.prepare("DELETE FROM user_page_permissions WHERE email = ?").bind(email).run();
      return { ok: true, updated: SITE_PERMISSION_PAGES.length };
    }
    const stmts = SITE_PERMISSION_PAGES.map((p) =>
      db
        .prepare(
          `INSERT INTO user_page_permissions (email, page_slug, allowed, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(email, page_slug) DO UPDATE SET
             allowed = excluded.allowed,
             updated_at = excluded.updated_at,
             updated_by = excluded.updated_by`,
        )
        .bind(email, p.slug, allowed ? 1 : 0, now, adminEmail),
    );
    await db.batch(stmts);
    return { ok: true, updated: stmts.length };
  }

  if (mode === "group-all") {
    const groupId = normalizeGroupId(typeof input.group_id === "string" ? input.group_id : "");
    if (!groupId) return { ok: false, error: "Valid group_id required." };
    const allowed = Boolean(input.allowed);
    const pages = allowed ? SITE_PERMISSION_PAGES.map((p) => p.slug) : [];
    await db
      .prepare("UPDATE access_groups SET pages_json = ?, updated_at = ? WHERE id = ?")
      .bind(JSON.stringify(pages), now, groupId)
      .run();
    return { ok: true, updated: SITE_PERMISSION_PAGES.length };
  }

  if (mode === "page-users") {
    const slug = normalizePageSlug(typeof input.page === "string" ? input.page : "");
    if (!slug) return { ok: false, error: "Valid page slug required." };
    const emails = Array.isArray(input.emails)
      ? input.emails
          .filter((e): e is string => typeof e === "string")
          .map((e) => e.trim().toLowerCase())
          .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && !isAdminEmail(e))
      : [];
    if (emails.length === 0) return { ok: true, updated: 0 };
    const allowed = input.allowed === null ? null : Boolean(input.allowed);
    const stmts = emails.map((email) =>
      allowed === null
        ? db.prepare("DELETE FROM user_page_permissions WHERE email = ? AND page_slug = ?").bind(email, slug)
        : db
            .prepare(
              `INSERT INTO user_page_permissions (email, page_slug, allowed, updated_at, updated_by)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(email, page_slug) DO UPDATE SET
                 allowed = excluded.allowed,
                 updated_at = excluded.updated_at,
                 updated_by = excluded.updated_by`,
            )
            .bind(email, slug, allowed ? 1 : 0, now, adminEmail),
    );
    await db.batch(stmts);
    return { ok: true, updated: stmts.length };
  }

  return { ok: false, error: "Unsupported bulk permission mode." };
}

export async function loadAdminOverview(db: Database, dayUtc = todayUtcString()): Promise<{
  day_utc: string;
  settings: GlobalRateLimits;
  totals_today: DailyUsageTotals;
  pages: AdminPageSummary[];
  groups: AccessGroupRow[];
  users: AdminDirectoryUser[];
  recent_usage: UsageLedgerEntry[];
}> {
  await ensureAdminTables(db);
  const settings = await getGlobalRateLimits(db);

  const [invitesRes, profilesRes, usageByEmailRes, recentUsageRes, groupsRes, userGroupsRes, userOverridesRes] = await Promise.all([
    db.prepare("SELECT * FROM invited_users ORDER BY updated_at DESC").all<InvitedUserRow>(),
    db
      .prepare("SELECT email, display_name, role, login_count, last_seen_at, last_location FROM user_profiles ORDER BY last_seen_at DESC")
      .all<{
        email: string;
        display_name: string;
        role: string;
        login_count: number;
        last_seen_at: string;
        last_location: string;
      }>()
      .catch(() => ({ results: [] })),
    db
      .prepare(
        `SELECT email, kind, COALESCE(SUM(amount), 0) AS total
         FROM usage_ledger
         WHERE day_utc = ?
         GROUP BY email, kind`,
      )
      .bind(dayUtc)
      .all<{ email: string; kind: string; total: number }>(),
    db
      .prepare("SELECT * FROM usage_ledger ORDER BY created_at DESC LIMIT 60")
      .all<UsageLedgerEntry>(),
    db
      .prepare("SELECT * FROM access_groups ORDER BY name ASC")
      .all<{ id: string; name: string; description: string; pages_json: string; created_at: string; updated_at: string }>(),
    db
      .prepare("SELECT email, group_id FROM user_groups ORDER BY email ASC")
      .all<{ email: string; group_id: string }>(),
    db
      .prepare("SELECT email, page_slug, allowed FROM user_page_permissions")
      .all<{ email: string; page_slug: string; allowed: number }>(),
  ]);

  const usageMap = new Map<string, DailyUsageTotals>();
  const totalsToday: DailyUsageTotals = { prompts: 0, vast_minutes: 0, higgsfield_minutes: 0 };
  for (const row of usageByEmailRes.results) {
    const email = row.email.trim().toLowerCase();
    const cur = usageMap.get(email) ?? { prompts: 0, vast_minutes: 0, higgsfield_minutes: 0 };
    const val = Number(row.total) || 0;
    if (row.kind === "prompt") {
      cur.prompts = Math.round(val);
      totalsToday.prompts += cur.prompts;
    } else if (row.kind === "vast") {
      cur.vast_minutes = Math.round(val * 100) / 100;
      totalsToday.vast_minutes = Math.round((totalsToday.vast_minutes + cur.vast_minutes) * 100) / 100;
    } else if (row.kind === "higgsfield") {
      cur.higgsfield_minutes = Math.round(val * 100) / 100;
      totalsToday.higgsfield_minutes = Math.round((totalsToday.higgsfield_minutes + cur.higgsfield_minutes) * 100) / 100;
    }
    usageMap.set(email, cur);
  }

  const membersByGroup = new Map<string, string[]>();
  const groupsByEmail = new Map<string, string[]>();
  for (const ug of userGroupsRes.results) {
    const email = ug.email.trim().toLowerCase();
    const gid = ug.group_id;
    if (!membersByGroup.has(gid)) membersByGroup.set(gid, []);
    membersByGroup.get(gid)!.push(email);
    if (!groupsByEmail.has(email)) groupsByEmail.set(email, []);
    groupsByEmail.get(email)!.push(gid);
  }

  const groups: AccessGroupRow[] = groupsRes.results.map((g) => {
    const members = membersByGroup.get(g.id) ?? [];
    return {
      id: g.id,
      name: g.name,
      description: g.description || "",
      pages: parsePagesJson(g.pages_json),
      member_count: members.length,
      members,
      created_at: g.created_at || "",
      updated_at: g.updated_at || "",
    };
  });
  const groupsById = new Map<string, { pages: string[] }>(groups.map((g) => [g.id, { pages: g.pages }]));

  const overridesByEmail = new Map<string, Record<string, boolean>>();
  for (const ov of userOverridesRes.results) {
    const email = ov.email.trim().toLowerCase();
    const slug = normalizePageSlug(ov.page_slug);
    if (!slug) continue;
    if (!overridesByEmail.has(email)) overridesByEmail.set(email, {});
    overridesByEmail.get(email)![slug] = Boolean(ov.allowed);
  }

  const invitesByEmail = new Map<string, InvitedUserRow>();
  for (const inv of invitesRes.results) {
    invitesByEmail.set(inv.email.trim().toLowerCase(), inv);
  }
  const profilesByEmail = new Map<
    string,
    { display_name: string; role: string; login_count: number; last_seen_at: string; last_location: string }
  >();
  for (const prof of profilesRes.results) {
    profilesByEmail.set(prof.email.trim().toLowerCase(), prof);
  }

  const allEmails = new Set<string>([
    ADMIN_EMAIL,
    ...invitesByEmail.keys(),
    ...profilesByEmail.keys(),
    ...usageMap.keys(),
    ...groupsByEmail.keys(),
    ...overridesByEmail.keys(),
  ]);

  const users: AdminDirectoryUser[] = Array.from(allEmails)
    .map((email) => {
      const inv = invitesByEmail.get(email);
      const prof = profilesByEmail.get(email);
      const today = usageMap.get(email) ?? { prompts: 0, vast_minutes: 0, higgsfield_minutes: 0 };
      const maxP = inv && inv.max_prompts_per_day !== null && inv.max_prompts_per_day !== undefined ? Number(inv.max_prompts_per_day) : null;
      const maxV =
        inv && inv.max_vast_minutes_per_day !== null && inv.max_vast_minutes_per_day !== undefined
          ? Number(inv.max_vast_minutes_per_day)
          : null;
      const maxH =
        inv && inv.max_higgsfield_minutes_per_day !== null && inv.max_higgsfield_minutes_per_day !== undefined
          ? Number(inv.max_higgsfield_minutes_per_day)
          : null;
      const status = inv?.status === "revoked" ? ("revoked" as const) : ("active" as const);
      const userGroupIds = (groupsByEmail.get(email) ?? []).filter((gid) => groupsById.has(gid));
      const userOverrides = overridesByEmail.get(email) ?? {};
      const { effective: effectivePages, sources: pageSources } = computeEffectiveUserPages(
        email,
        status,
        userGroupIds,
        groupsById,
        userOverrides,
      );
      return {
        email,
        display_name: prof?.display_name || "",
        role: prof?.role || "",
        status,
        source: inv && prof ? ("both" as const) : inv ? ("invited" as const) : ("profile" as const),
        note: inv?.note || "",
        invited_at: inv?.invited_at || "",
        last_invited_at: inv?.last_invited_at || "",
        invite_count: Number(inv?.invite_count) || 0,
        login_count: Number(prof?.login_count) || 0,
        last_seen_at: prof?.last_seen_at || "",
        last_location: prof?.last_location || "",
        max_prompts_per_day: maxP,
        max_vast_minutes_per_day: maxV,
        max_higgsfield_minutes_per_day: maxH,
        effective_limits: {
          max_prompts_per_day: maxP ?? settings.default_max_prompts_per_day,
          max_vast_minutes_per_day: maxV ?? settings.default_max_vast_minutes_per_day,
          max_higgsfield_minutes_per_day: maxH ?? settings.default_max_higgsfield_minutes_per_day,
          exempt: isAdminEmail(email) && settings.exempt_admin,
        },
        today_usage: today,
        groups: userGroupIds,
        page_overrides: userOverrides,
        effective_pages: effectivePages,
        page_sources: pageSources,
      };
    })
    .sort((a, b) => {
      if (isAdminEmail(a.email) !== isAdminEmail(b.email)) return isAdminEmail(a.email) ? -1 : 1;
      const aTime = a.last_seen_at || a.last_invited_at || a.invited_at || "";
      const bTime = b.last_seen_at || b.last_invited_at || b.invited_at || "";
      return bTime.localeCompare(aTime) || a.email.localeCompare(b.email);
    });

  const pages: AdminPageSummary[] = SITE_PERMISSION_PAGES.map((p) => ({
    ...p,
    enabled_user_count: users.filter((u) => u.effective_pages[p.slug]).length,
    group_count: groups.filter((g) => g.pages.includes(p.slug)).length,
  }));

  return {
    day_utc: dayUtc,
    settings,
    totals_today: totalsToday,
    pages,
    groups,
    users,
    recent_usage: recentUsageRes.results,
  };
}
