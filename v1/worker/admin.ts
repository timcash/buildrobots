import type { Database } from "./join-email.ts";

export const ADMIN_EMAIL = "timcash@gmail.com";

export function isAdminEmail(email: string | null | undefined): boolean {
  return (email ?? "").trim().toLowerCase() === ADMIN_EMAIL;
}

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
        ])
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
}

export async function loadAdminOverview(db: Database, dayUtc = todayUtcString()): Promise<{
  day_utc: string;
  settings: GlobalRateLimits;
  totals_today: DailyUsageTotals;
  users: AdminDirectoryUser[];
  recent_usage: UsageLedgerEntry[];
}> {
  await ensureAdminTables(db);
  const settings = await getGlobalRateLimits(db);

  const [invitesRes, profilesRes, usageByEmailRes, recentUsageRes] = await Promise.all([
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
      return {
        email,
        display_name: prof?.display_name || "",
        role: prof?.role || "",
        status: inv?.status === "revoked" ? ("revoked" as const) : ("active" as const),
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
      };
    })
    .sort((a, b) => {
      if (isAdminEmail(a.email) !== isAdminEmail(b.email)) return isAdminEmail(a.email) ? -1 : 1;
      const aTime = a.last_seen_at || a.last_invited_at || a.invited_at || "";
      const bTime = b.last_seen_at || b.last_invited_at || b.invited_at || "";
      return bTime.localeCompare(aTime) || a.email.localeCompare(b.email);
    });

  return {
    day_utc: dayUtc,
    settings,
    totals_today: totalsToday,
    users,
    recent_usage: recentUsageRes.results,
  };
}
