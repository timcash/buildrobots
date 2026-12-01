import type { Database } from "./join-email.ts";
import {
  ADMIN_EMAIL,
  SITE_PERMISSION_PAGES,
  VALID_PAGE_SLUGS,
  normalizePageSlug,
} from "./admin.ts";

export const SUPERUSER_ACCOUNT = "buildrobots";

export type AccountRole = "admin" | "editor" | "tester" | "viewer";
export const ACCOUNT_ROLES: readonly AccountRole[] = ["admin", "editor", "tester", "viewer"];

export const ROLE_SCOPES: Record<AccountRole | "owner", readonly string[]> = {
  owner: ["admin:accounts", "admin:users", "code:pull", "code:push", "code:rollback", "test:run", "diagnostic", "logs:read"],
  admin: ["admin:users", "code:pull", "code:push", "code:rollback", "test:run", "diagnostic", "logs:read"],
  editor: ["code:pull", "code:push", "code:rollback", "test:run", "diagnostic", "logs:read"],
  tester: ["code:pull", "test:run", "diagnostic", "logs:read"],
  viewer: ["code:pull", "logs:read"],
};

export function scopesForRole(role: string, isSuperuser = false): string[] {
  const key = role.trim().toLowerCase();
  if (isSuperuser && (key === "owner" || key === "admin")) {
    return [...ROLE_SCOPES.owner];
  }
  if (key === "owner") return [...ROLE_SCOPES.owner];
  if (key === "admin") return [...ROLE_SCOPES.admin];
  if (key === "editor") return [...ROLE_SCOPES.editor];
  if (key === "tester") return [...ROLE_SCOPES.tester];
  return [...ROLE_SCOPES.viewer];
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const RESERVED_ACCOUNT_SLUGS = new Set([
  "api",
  "assets",
  "auth",
  "login",
  "logout",
  "admin",
  "user",
  "render",
  "video",
  "generate",
  "supply-chain",
  "assembler",
  "map",
  "contracts",
  "policy",
  "workforce",
  "mesh",
  "utah",
  "tour",
  "components",
  "plan",
  "signup",
  "join",
  "media",
  "test-control",
  "__live",
  "code",
  "deployments",
  "logs",
  "screenshots",
  "diagnostics",
  "favicon.ico",
  "favicon.svg",
  "404.html",
  "index.html",
]);

export function normalizeEmail(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

export function isValidEmail(raw: string | null | undefined): boolean {
  return EMAIL_RE.test(normalizeEmail(raw));
}

export function isValidRole(raw: string | null | undefined): raw is AccountRole {
  const v = (raw ?? "").trim().toLowerCase();
  return v === "admin" || v === "editor" || v === "tester" || v === "viewer";
}

export function normalizeAccountSlug(raw: string | null | undefined): string {
  return (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function isValidAccountSlug(raw: string | null | undefined, allowSuperuser = false): boolean {
  const slug = (raw ?? "").trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return false;
  if (slug === SUPERUSER_ACCOUNT) return allowSuperuser;
  return !RESERVED_ACCOUNT_SLUGS.has(slug);
}

export function getOwnerEmail(env?: { OWNER_EMAIL?: string }): string {
  const explicit = normalizeEmail(env?.OWNER_EMAIL);
  return isValidEmail(explicit) ? explicit : ADMIN_EMAIL;
}

export interface AccountRecord {
  slug: string;
  label: string;
  owner_email: string;
  is_superuser: boolean;
  status: "active" | "suspended";
  note: string;
  max_prompts_per_day: number | null;
  max_vast_minutes_per_day: number | null;
  max_higgsfield_minutes_per_day: number | null;
  created_at: string;
  updated_at: string;
}

export interface AccountMemberRecord {
  account_slug: string;
  email: string;
  role: AccountRole;
  test_access: boolean;
  status: "active" | "revoked";
  added_by: string;
  created_at: string;
  updated_at: string;
}

export interface AccountAccessGroupRecord {
  account_slug: string;
  id: string;
  name: string;
  description: string;
  pages: string[];
  members: string[];
  created_at: string;
  updated_at: string;
}

export interface AccountMemberOverview extends AccountMemberRecord {
  groups: string[];
  page_overrides: Record<string, boolean>;
  effective_pages: Record<string, boolean>;
  page_sources: Record<string, "superuser" | "override-allow" | "override-deny" | "group" | "none">;
}

export interface UserAccountMembershipSummary {
  slug: string;
  label: string;
  is_superuser: boolean;
  role: AccountRole;
  test_access: boolean;
  can_admin: boolean;
  tools: string[];
}

export interface CliDeviceRow {
  device_id: string;
  token_hash: string;
  prefix: string;
  email: string;
  account_slug: string;
  role: string;
  scopes: string[];
  device_name: string;
  created_at: number;
  expires_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export interface CliPkceRequestRow {
  request_id: string;
  email: string;
  account_slug: string;
  role: string;
  challenge_hash: string;
  user_code: string;
  hostname: string;
  os_name: string;
  status: "pending" | "approved" | "claimed" | "expired";
  created_at: number;
  expires_at: number;
  approved_at: number | null;
  claimed_at: number | null;
}

const accountsSchema = `CREATE TABLE IF NOT EXISTS accounts (
  slug TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  is_superuser INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  note TEXT NOT NULL DEFAULT '',
  max_prompts_per_day INTEGER,
  max_vast_minutes_per_day INTEGER,
  max_higgsfield_minutes_per_day INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

const accountMembersSchema = `CREATE TABLE IF NOT EXISTS account_members (
  account_slug TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer',
  test_access INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  added_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_slug, email)
)`;
const accountMembersEmailIdx = `CREATE INDEX IF NOT EXISTS idx_account_members_email ON account_members (email)`;

const accountGroupsSchema = `CREATE TABLE IF NOT EXISTS account_access_groups (
  account_slug TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  pages_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_slug, id)
)`;

const accountUserGroupsSchema = `CREATE TABLE IF NOT EXISTS account_user_groups (
  account_slug TEXT NOT NULL,
  email TEXT NOT NULL,
  group_id TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  assigned_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (account_slug, email, group_id)
)`;

const accountUserPagePermsSchema = `CREATE TABLE IF NOT EXISTS account_user_page_permissions (
  account_slug TEXT NOT NULL,
  email TEXT NOT NULL,
  page_slug TEXT NOT NULL,
  allowed INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (account_slug, email, page_slug)
)`;

const cliPkceSchema = `CREATE TABLE IF NOT EXISTS cli_pkce_requests (
  request_id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  account_slug TEXT NOT NULL,
  role TEXT NOT NULL,
  challenge_hash TEXT NOT NULL,
  user_code TEXT NOT NULL,
  hostname TEXT NOT NULL DEFAULT '',
  os_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  approved_at INTEGER,
  claimed_at INTEGER
)`;

const cliDevicesSchema = `CREATE TABLE IF NOT EXISTS cli_devices (
  device_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  email TEXT NOT NULL,
  account_slug TEXT NOT NULL,
  role TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
)`;
const cliDevicesEmailIdx = `CREATE INDEX IF NOT EXISTS idx_cli_devices_email ON cli_devices (email)`;
const cliDevicesAccountIdx = `CREATE INDEX IF NOT EXISTS idx_cli_devices_account ON cli_devices (account_slug)`;

const accountsInitialized = new WeakMap<Database, Promise<unknown>>();

export async function ensureAccountTables(
  db: Database,
  env?: { OWNER_EMAIL?: string },
): Promise<void> {
  const owner = getOwnerEmail(env);
  if (!accountsInitialized.has(db)) {
    accountsInitialized.set(
      db,
      db
        .batch([
          db.prepare(accountsSchema),
          db.prepare(accountMembersSchema),
          db.prepare(accountMembersEmailIdx),
          db.prepare(accountGroupsSchema),
          db.prepare(accountUserGroupsSchema),
          db.prepare(accountUserPagePermsSchema),
          db.prepare(cliPkceSchema),
          db.prepare(cliDevicesSchema),
          db.prepare(cliDevicesEmailIdx),
          db.prepare(cliDevicesAccountIdx),
        ])
        .then(async () => {
          await ensureSuperuserInvariant(db, owner);
        })
        .catch((err) => {
          accountsInitialized.delete(db);
          throw err;
        }),
    );
  }
  await accountsInitialized.get(db);
}

/**
 * Permanently pins the `buildrobots` superuser account and OWNER_EMAIL
 * (default timcash@gmail.com) as admin with test.buildrobots.us access so the
 * site owner can never be locked out.
 */
export async function ensureSuperuserInvariant(db: Database, ownerEmail: string): Promise<void> {
  const owner = normalizeEmail(ownerEmail) || ADMIN_EMAIL;
  const now = new Date().toISOString();
  const allPagesJson = JSON.stringify(SITE_PERMISSION_PAGES.map((p) => p.slug));
  await db.batch([
    db
      .prepare(
        `INSERT INTO accounts (
           slug, label, owner_email, is_superuser, status, note, created_at, updated_at
         ) VALUES (?, 'Build Robots Superuser', ?, 1, 'active', 'Site superuser account', ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           is_superuser = 1,
           status = 'active',
           owner_email = excluded.owner_email`,
      )
      .bind(SUPERUSER_ACCOUNT, owner, now, now),
    db
      .prepare(
        `INSERT INTO account_members (
           account_slug, email, role, test_access, status, added_by, created_at, updated_at
         ) VALUES (?, ?, 'admin', 1, 'active', 'system', ?, ?)
         ON CONFLICT(account_slug, email) DO UPDATE SET
           role = 'admin',
           test_access = 1,
           status = 'active'`,
      )
      .bind(SUPERUSER_ACCOUNT, owner, now, now),
    db
      .prepare(
        `INSERT OR IGNORE INTO account_access_groups (
           account_slug, id, name, description, pages_json, created_at, updated_at
         ) VALUES (?, 'all-tools', 'All Tools', 'Full access to all Build Robots tools', ?, ?, ?)`,
      )
      .bind(SUPERUSER_ACCOUNT, allPagesJson, now, now),
  ]);
}

function hydrateAccount(row: Record<string, unknown>): AccountRecord {
  return {
    slug: String(row.slug),
    label: String(row.label ?? row.slug),
    owner_email: normalizeEmail(String(row.owner_email ?? "")),
    is_superuser: Boolean(Number(row.is_superuser ?? 0)),
    status: row.status === "suspended" ? "suspended" : "active",
    note: String(row.note ?? ""),
    max_prompts_per_day: row.max_prompts_per_day === null || row.max_prompts_per_day === undefined ? null : Number(row.max_prompts_per_day),
    max_vast_minutes_per_day: row.max_vast_minutes_per_day === null || row.max_vast_minutes_per_day === undefined ? null : Number(row.max_vast_minutes_per_day),
    max_higgsfield_minutes_per_day:
      row.max_higgsfield_minutes_per_day === null || row.max_higgsfield_minutes_per_day === undefined
        ? null
        : Number(row.max_higgsfield_minutes_per_day),
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

function hydrateMember(row: Record<string, unknown>): AccountMemberRecord {
  const rawRole = String(row.role ?? "viewer").toLowerCase();
  const role: AccountRole = isValidRole(rawRole) ? rawRole : "viewer";
  return {
    account_slug: String(row.account_slug),
    email: normalizeEmail(String(row.email ?? "")),
    role,
    test_access: Boolean(Number(row.test_access ?? 0)),
    status: row.status === "revoked" ? "revoked" : "active",
    added_by: normalizeEmail(String(row.added_by ?? "")),
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

function parsePagesJson(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const slug = normalizePageSlug(item);
      if (slug && !seen.has(slug)) {
        seen.add(slug);
        out.push(slug);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function isSiteSuperuser(
  db: Database,
  email: string | null | undefined,
  env?: { OWNER_EMAIL?: string },
): Promise<boolean> {
  const norm = normalizeEmail(email);
  if (!norm) return false;
  const owner = getOwnerEmail(env);
  if (norm === owner) return true;
  await ensureAccountTables(db, env);
  const row = await db
    .prepare(
      `SELECT role, status FROM account_members
       WHERE account_slug = ? AND email = ? LIMIT 1`,
    )
    .bind(SUPERUSER_ACCOUNT, norm)
    .first<{ role: string; status: string }>();
  return Boolean(row && row.status === "active" && row.role === "admin");
}

export async function hasTestWorkbenchAccess(
  db: Database,
  email: string | null | undefined,
  env?: { OWNER_EMAIL?: string },
): Promise<boolean> {
  const norm = normalizeEmail(email);
  if (!norm) return false;
  if (await isSiteSuperuser(db, norm, env)) return true;
  await ensureAccountTables(db, env);
  const row = await db
    .prepare(
      `SELECT test_access, status FROM account_members
       WHERE account_slug = ? AND email = ? LIMIT 1`,
    )
    .bind(SUPERUSER_ACCOUNT, norm)
    .first<{ test_access: number; status: string }>();
  return Boolean(row && row.status === "active" && Number(row.test_access) === 1);
}

export async function getSuperuserMemberRole(
  db: Database,
  email: string | null | undefined,
  env?: { OWNER_EMAIL?: string },
): Promise<AccountRole | "owner" | null> {
  const norm = normalizeEmail(email);
  if (!norm) return null;
  if (norm === getOwnerEmail(env)) return "owner";
  await ensureAccountTables(db, env);
  const row = await db
    .prepare(
      `SELECT role, status FROM account_members
       WHERE account_slug = ? AND email = ? LIMIT 1`,
    )
    .bind(SUPERUSER_ACCOUNT, norm)
    .first<{ role: string; status: string }>();
  if (!row || row.status !== "active") return null;
  return isValidRole(row.role) ? row.role : "viewer";
}

export async function getAccount(
  db: Database,
  slug: string,
  env?: { OWNER_EMAIL?: string },
): Promise<AccountRecord | null> {
  const clean = slug.trim().toLowerCase();
  if (!clean) return null;
  await ensureAccountTables(db, env);
  const row = await db
    .prepare("SELECT * FROM accounts WHERE slug = ? LIMIT 1")
    .bind(clean)
    .first<Record<string, unknown>>();
  return row ? hydrateAccount(row) : null;
}

export async function listAccounts(
  db: Database,
  env?: { OWNER_EMAIL?: string },
): Promise<Array<AccountRecord & { member_count: number; admin_emails: string[] }>> {
  await ensureAccountTables(db, env);
  const [{ results: accountRows }, { results: memberRows }] = await Promise.all([
    db.prepare("SELECT * FROM accounts ORDER BY is_superuser DESC, slug ASC").all<Record<string, unknown>>(),
    db
      .prepare("SELECT account_slug, email, role, status FROM account_members WHERE status = 'active'")
      .all<{ account_slug: string; email: string; role: string; status: string }>(),
  ]);
  const counts = new Map<string, number>();
  const admins = new Map<string, string[]>();
  for (const m of memberRows) {
    counts.set(m.account_slug, (counts.get(m.account_slug) ?? 0) + 1);
    if (m.role === "admin") {
      const list = admins.get(m.account_slug) ?? [];
      list.push(m.email);
      admins.set(m.account_slug, list);
    }
  }
  return accountRows.map((row) => {
    const acc = hydrateAccount(row);
    return {
      ...acc,
      member_count: counts.get(acc.slug) ?? 0,
      admin_emails: (admins.get(acc.slug) ?? []).sort(),
    };
  });
}

/**
 * Only a site superuser (timcash@gmail.com or superuser admin) may call this to
 * create top-level accounts and assign their initial admin.
 */
export async function createTopLevelAccount(
  db: Database,
  actorEmail: string,
  input: {
    slug: string;
    label?: string;
    admin_email: string;
    note?: string;
    default_tools?: string[];
  },
  env?: { OWNER_EMAIL?: string },
): Promise<{ ok: true; account: AccountRecord } | { ok: false; error: string; status?: number }> {
  const actor = normalizeEmail(actorEmail);
  if (!(await isSiteSuperuser(db, actor, env))) {
    return { ok: false, error: "Only the site superuser can create top-level accounts.", status: 403 };
  }
  const slug = normalizeAccountSlug(input.slug);
  if (!isValidAccountSlug(slug, false)) {
    return {
      ok: false,
      error: "Account slug must be 2–48 lowercase letters, numbers, or hyphens and cannot use a reserved site route.",
      status: 400,
    };
  }
  const adminEmail = normalizeEmail(input.admin_email);
  if (!isValidEmail(adminEmail)) {
    return { ok: false, error: "A valid initial admin email is required.", status: 400 };
  }
  await ensureAccountTables(db, env);
  const existing = await getAccount(db, slug, env);
  if (existing) {
    return { ok: false, error: `Account "${slug}" already exists.`, status: 409 };
  }

  const label = (input.label ?? "").trim().slice(0, 80) || slug;
  const note = (input.note ?? "").trim().slice(0, 240);
  const now = new Date().toISOString();

  const rawTools = Array.isArray(input.default_tools) && input.default_tools.length > 0
    ? input.default_tools.map(normalizePageSlug).filter((s): s is string => Boolean(s))
    : SITE_PERMISSION_PAGES.map((p) => p.slug);
  const uniqueTools = Array.from(new Set(rawTools));

  const stmts = [
    db
      .prepare(
        `INSERT INTO accounts (
           slug, label, owner_email, is_superuser, status, note, created_at, updated_at
         ) VALUES (?, ?, ?, 0, 'active', ?, ?, ?)`,
      )
      .bind(slug, label, adminEmail, note, now, now),
    db
      .prepare(
        `INSERT INTO account_members (
           account_slug, email, role, test_access, status, added_by, created_at, updated_at
         ) VALUES (?, ?, 'admin', 0, 'active', ?, ?, ?)`,
      )
      .bind(slug, adminEmail, actor, now, now),
    db
      .prepare(
        `INSERT INTO account_access_groups (
           account_slug, id, name, description, pages_json, created_at, updated_at
         ) VALUES (?, 'team', 'Team Tools', 'Default tool bundle for this account', ?, ?, ?)`,
      )
      .bind(slug, JSON.stringify(uniqueTools), now, now),
    db
      .prepare(
        `INSERT INTO account_user_groups (
           account_slug, email, group_id, assigned_at, assigned_by
         ) VALUES (?, ?, 'team', ?, ?)`,
      )
      .bind(slug, adminEmail, now, actor),
  ];

  await db.batch(stmts);
  return { ok: true, account: (await getAccount(db, slug, env))! };
}

export async function isAccountAdmin(
  db: Database,
  accountSlug: string,
  email: string | null | undefined,
  env?: { OWNER_EMAIL?: string },
): Promise<boolean> {
  const norm = normalizeEmail(email);
  if (!norm) return false;
  if (await isSiteSuperuser(db, norm, env)) return true;
  const clean = accountSlug.trim().toLowerCase();
  if (!clean) return false;
  await ensureAccountTables(db, env);
  const acc = await getAccount(db, clean, env);
  if (!acc || acc.status !== "active") return false;
  const row = await db
    .prepare(
      `SELECT role, status FROM account_members
       WHERE account_slug = ? AND email = ? LIMIT 1`,
    )
    .bind(clean, norm)
    .first<{ role: string; status: string }>();
  return Boolean(row && row.status === "active" && row.role === "admin");
}

export async function getAccountMember(
  db: Database,
  accountSlug: string,
  email: string | null | undefined,
  env?: { OWNER_EMAIL?: string },
): Promise<AccountMemberRecord | null> {
  const norm = normalizeEmail(email);
  const clean = accountSlug.trim().toLowerCase();
  if (!norm || !clean) return null;
  await ensureAccountTables(db, env);
  const row = await db
    .prepare(
      `SELECT * FROM account_members WHERE account_slug = ? AND email = ? LIMIT 1`,
    )
    .bind(clean, norm)
    .first<Record<string, unknown>>();
  return row ? hydrateMember(row) : null;
}

export async function isEmailMemberOfAnyAccount(
  db: Database,
  email: string | null | undefined,
  env?: { OWNER_EMAIL?: string },
): Promise<boolean> {
  const norm = normalizeEmail(email);
  if (!norm) return false;
  if (norm === getOwnerEmail(env)) return true;
  await ensureAccountTables(db, env);
  const row = await db
    .prepare(
      `SELECT m.email
       FROM account_members m
       INNER JOIN accounts a ON a.slug = m.account_slug
       WHERE m.email = ? AND m.status = 'active' AND a.status = 'active'
       LIMIT 1`,
    )
    .bind(norm)
    .first<{ email: string }>();
  return Boolean(row);
}

export async function upsertAccountMember(
  db: Database,
  accountSlug: string,
  actorEmail: string,
  input: {
    email: string;
    role?: string;
    test_access?: boolean;
    status?: "active" | "revoked";
    groups?: string[];
    tools?: string[];
  },
  env?: { OWNER_EMAIL?: string },
): Promise<{ ok: true; member: AccountMemberRecord } | { ok: false; error: string; status?: number }> {
  const clean = accountSlug.trim().toLowerCase();
  const actor = normalizeEmail(actorEmail);
  const target = normalizeEmail(input.email);
  if (!isValidEmail(target)) {
    return { ok: false, error: "A valid email address is required.", status: 400 };
  }
  await ensureAccountTables(db, env);
  const acc = await getAccount(db, clean, env);
  if (!acc) return { ok: false, error: `Account "${clean}" not found.`, status: 404 };

  const actorIsSuperuser = await isSiteSuperuser(db, actor, env);
  const actorIsAccAdmin = actorIsSuperuser || (await isAccountAdmin(db, clean, actor, env));
  if (!actorIsAccAdmin) {
    return { ok: false, error: "Account admin permission required.", status: 403 };
  }
  if (acc.is_superuser && !actorIsSuperuser) {
    return { ok: false, error: "Site superuser permission required.", status: 403 };
  }

  const owner = getOwnerEmail(env);
  if (clean === SUPERUSER_ACCOUNT && target === owner) {
    if (input.status === "revoked" || (input.role && input.role !== "admin") || input.test_access === false) {
      return { ok: false, error: "Cannot demote, revoke, or remove test access from the site owner.", status: 400 };
    }
  }

  const existing = await getAccountMember(db, clean, target, env);
  const nextRole: AccountRole =
    input.role && isValidRole(input.role)
      ? input.role
      : (existing?.role ?? "viewer");

  // Only site superusers can grant admin role on a top-level account or grant test_access
  if (nextRole === "admin" && existing?.role !== "admin" && !actorIsSuperuser) {
    return {
      ok: false,
      error: "Only the site superuser can grant top-level account admin access.",
      status: 403,
    };
  }
  const nextTestAccess =
    clean === SUPERUSER_ACCOUNT && actorIsSuperuser && typeof input.test_access === "boolean"
      ? input.test_access
      : (existing?.test_access ?? false);
  const nextStatus: "active" | "revoked" =
    input.status === "revoked" || input.status === "active"
      ? input.status
      : (existing?.status ?? "active");

  if (nextStatus === "revoked" && target === acc.owner_email && !actorIsSuperuser) {
    return { ok: false, error: "Only the site superuser can revoke the account owner.", status: 403 };
  }

  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO account_members (
         account_slug, email, role, test_access, status, added_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_slug, email) DO UPDATE SET
         role = excluded.role,
         test_access = excluded.test_access,
         status = excluded.status,
         updated_at = excluded.updated_at`,
    )
    .bind(clean, target, nextRole, nextTestAccess ? 1 : 0, nextStatus, actor, now, now)
    .run();

  if (Array.isArray(input.groups)) {
    await setAccountMemberGroups(db, clean, target, input.groups, actor, env);
  }
  if (Array.isArray(input.tools)) {
    const allowedSet = new Set(
      input.tools.map(normalizePageSlug).filter((s): s is string => Boolean(s)),
    );
    const stmts = SITE_PERMISSION_PAGES.map((p) =>
      db
        .prepare(
          `INSERT INTO account_user_page_permissions (
             account_slug, email, page_slug, allowed, updated_at, updated_by
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_slug, email, page_slug) DO UPDATE SET
             allowed = excluded.allowed,
             updated_at = excluded.updated_at,
             updated_by = excluded.updated_by`,
        )
        .bind(clean, target, p.slug, allowedSet.has(p.slug) ? 1 : 0, now, actor),
    );
    await db.batch(stmts);
  }

  return { ok: true, member: (await getAccountMember(db, clean, target, env))! };
}

export async function removeAccountMember(
  db: Database,
  accountSlug: string,
  actorEmail: string,
  targetEmail: string,
  env?: { OWNER_EMAIL?: string },
): Promise<{ ok: true } | { ok: false; error: string; status?: number }> {
  const clean = accountSlug.trim().toLowerCase();
  const actor = normalizeEmail(actorEmail);
  const target = normalizeEmail(targetEmail);
  await ensureAccountTables(db, env);
  const acc = await getAccount(db, clean, env);
  if (!acc) return { ok: false, error: `Account "${clean}" not found.`, status: 404 };
  const actorIsSuperuser = await isSiteSuperuser(db, actor, env);
  if (!actorIsSuperuser && !(await isAccountAdmin(db, clean, actor, env))) {
    return { ok: false, error: "Account admin permission required.", status: 403 };
  }
  if (clean === SUPERUSER_ACCOUNT && target === getOwnerEmail(env)) {
    return { ok: false, error: "Cannot remove the site owner from the superuser account.", status: 400 };
  }
  if (target === acc.owner_email && !actorIsSuperuser) {
    return { ok: false, error: "Only the site superuser can remove the account owner.", status: 403 };
  }
  await db.batch([
    db.prepare("DELETE FROM account_members WHERE account_slug = ? AND email = ?").bind(clean, target),
    db.prepare("DELETE FROM account_user_groups WHERE account_slug = ? AND email = ?").bind(clean, target),
    db.prepare("DELETE FROM account_user_page_permissions WHERE account_slug = ? AND email = ?").bind(clean, target),
  ]);
  return { ok: true };
}

export async function setAccountMemberToolPermission(
  db: Database,
  accountSlug: string,
  actorEmail: string,
  targetEmail: string,
  pageSlug: string,
  allowed: boolean | null,
  env?: { OWNER_EMAIL?: string },
): Promise<{ ok: true } | { ok: false; error: string; status?: number }> {
  const clean = accountSlug.trim().toLowerCase();
  const actor = normalizeEmail(actorEmail);
  const target = normalizeEmail(targetEmail);
  const tool = normalizePageSlug(pageSlug);
  if (!tool) return { ok: false, error: `Unknown tool "${pageSlug}".`, status: 400 };
  if (!isValidEmail(target)) return { ok: false, error: "Valid email required.", status: 400 };
  await ensureAccountTables(db, env);
  if (!(await isAccountAdmin(db, clean, actor, env))) {
    return { ok: false, error: "Account admin permission required.", status: 403 };
  }
  const now = new Date().toISOString();
  if (allowed === null) {
    await db
      .prepare("DELETE FROM account_user_page_permissions WHERE account_slug = ? AND email = ? AND page_slug = ?")
      .bind(clean, target, tool)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO account_user_page_permissions (
           account_slug, email, page_slug, allowed, updated_at, updated_by
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_slug, email, page_slug) DO UPDATE SET
           allowed = excluded.allowed,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`,
      )
      .bind(clean, target, tool, allowed ? 1 : 0, now, actor)
      .run();
  }
  return { ok: true };
}

export async function upsertAccountAccessGroup(
  db: Database,
  accountSlug: string,
  actorEmail: string,
  input: { id?: string; name: string; description?: string; pages: string[] },
  env?: { OWNER_EMAIL?: string },
): Promise<{ ok: true; group: AccountAccessGroupRecord } | { ok: false; error: string; status?: number }> {
  const clean = accountSlug.trim().toLowerCase();
  const actor = normalizeEmail(actorEmail);
  await ensureAccountTables(db, env);
  if (!(await isAccountAdmin(db, clean, actor, env))) {
    return { ok: false, error: "Account admin permission required.", status: 403 };
  }
  const name = (input.name ?? "").trim().slice(0, 80);
  if (!name) return { ok: false, error: "Group name is required.", status: 400 };
  const id = normalizeAccountSlug(input.id || name);
  if (!id) return { ok: false, error: "Invalid group id.", status: 400 };
  const pages = Array.from(
    new Set((Array.isArray(input.pages) ? input.pages : []).map(normalizePageSlug).filter((s): s is string => Boolean(s))),
  );
  const desc = (input.description ?? "").trim().slice(0, 200);
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO account_access_groups (
         account_slug, id, name, description, pages_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_slug, id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         pages_json = excluded.pages_json,
         updated_at = excluded.updated_at`,
    )
    .bind(clean, id, name, desc, JSON.stringify(pages), now, now)
    .run();
  return {
    ok: true,
    group: {
      account_slug: clean,
      id,
      name,
      description: desc,
      pages,
      members: [],
      created_at: now,
      updated_at: now,
    },
  };
}

export async function setAccountMemberGroups(
  db: Database,
  accountSlug: string,
  targetEmail: string,
  groupIds: string[],
  actorEmail: string,
  env?: { OWNER_EMAIL?: string },
): Promise<{ ok: true } | { ok: false; error: string; status?: number }> {
  const clean = accountSlug.trim().toLowerCase();
  const target = normalizeEmail(targetEmail);
  const actor = normalizeEmail(actorEmail);
  await ensureAccountTables(db, env);
  if (!(await isAccountAdmin(db, clean, actor, env))) {
    return { ok: false, error: "Account admin permission required.", status: 403 };
  }
  const now = new Date().toISOString();
  const uniqueIds = Array.from(new Set(groupIds.map((g) => g.trim().toLowerCase()).filter(Boolean)));
  const stmts = [
    db.prepare("DELETE FROM account_user_groups WHERE account_slug = ? AND email = ?").bind(clean, target),
    ...uniqueIds.map((gid) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO account_user_groups (account_slug, email, group_id, assigned_at, assigned_by)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(clean, target, gid, now, actor),
    ),
  ];
  await db.batch(stmts);
  return { ok: true };
}

export async function loadAccountOverview(
  db: Database,
  accountSlug: string,
  env?: { OWNER_EMAIL?: string },
): Promise<{
  account: AccountRecord;
  groups: AccountAccessGroupRecord[];
  members: AccountMemberOverview[];
  devices: CliDeviceRow[];
  pages: typeof SITE_PERMISSION_PAGES;
} | null> {
  const clean = accountSlug.trim().toLowerCase();
  await ensureAccountTables(db, env);
  const account = await getAccount(db, clean, env);
  if (!account) return null;

  const [
    { results: memberRows },
    { results: groupRows },
    { results: userGroupRows },
    { results: overrideRows },
    { results: deviceRows },
  ] = await Promise.all([
    db.prepare("SELECT * FROM account_members WHERE account_slug = ? ORDER BY role ASC, email ASC").bind(clean).all<Record<string, unknown>>(),
    db.prepare("SELECT * FROM account_access_groups WHERE account_slug = ? ORDER BY name ASC").bind(clean).all<Record<string, unknown>>(),
    db.prepare("SELECT email, group_id FROM account_user_groups WHERE account_slug = ?").bind(clean).all<{ email: string; group_id: string }>(),
    db
      .prepare("SELECT email, page_slug, allowed FROM account_user_page_permissions WHERE account_slug = ?")
      .bind(clean)
      .all<{ email: string; page_slug: string; allowed: number }>(),
    db
      .prepare("SELECT * FROM cli_devices WHERE account_slug = ? AND revoked_at IS NULL ORDER BY created_at DESC")
      .bind(clean)
      .all<Record<string, unknown>>(),
  ]);

  const groupMembersMap = new Map<string, string[]>();
  const userGroupsMap = new Map<string, string[]>();
  for (const row of userGroupRows) {
    const email = normalizeEmail(row.email);
    const gList = userGroupsMap.get(email) ?? [];
    gList.push(row.group_id);
    userGroupsMap.set(email, gList);
    const mList = groupMembersMap.get(row.group_id) ?? [];
    mList.push(email);
    groupMembersMap.set(row.group_id, mList);
  }

  const groupPagesMap = new Map<string, Set<string>>();
  const groups: AccountAccessGroupRecord[] = groupRows.map((row) => {
    const pages = parsePagesJson(row.pages_json);
    const id = String(row.id);
    groupPagesMap.set(id, new Set(pages));
    return {
      account_slug: clean,
      id,
      name: String(row.name ?? id),
      description: String(row.description ?? ""),
      pages,
      members: (groupMembersMap.get(id) ?? []).sort(),
      created_at: String(row.created_at ?? ""),
      updated_at: String(row.updated_at ?? ""),
    };
  });

  const overridesMap = new Map<string, Record<string, boolean>>();
  for (const row of overrideRows) {
    const email = normalizeEmail(row.email);
    const slug = normalizePageSlug(row.page_slug);
    if (!slug) continue;
    const map = overridesMap.get(email) ?? {};
    map[slug] = Boolean(Number(row.allowed));
    overridesMap.set(email, map);
  }

  const owner = getOwnerEmail(env);
  const members: AccountMemberOverview[] = memberRows.map((row) => {
    const m = hydrateMember(row);
    const uGroups = userGroupsMap.get(m.email) ?? [];
    const uOverrides = overridesMap.get(m.email) ?? {};
    const effective_pages: Record<string, boolean> = {};
    const page_sources: Record<string, "superuser" | "override-allow" | "override-deny" | "group" | "none"> = {};
    const isSuper = m.email === owner || (clean === SUPERUSER_ACCOUNT && m.role === "admin" && m.status === "active");

    for (const p of SITE_PERMISSION_PAGES) {
      if (isSuper) {
        effective_pages[p.slug] = true;
        page_sources[p.slug] = "superuser";
      } else if (Object.prototype.hasOwnProperty.call(uOverrides, p.slug)) {
        const allow = Boolean(uOverrides[p.slug]);
        effective_pages[p.slug] = allow;
        page_sources[p.slug] = allow ? "override-allow" : "override-deny";
      } else {
        let fromGroup = false;
        for (const gid of uGroups) {
          if (groupPagesMap.get(gid)?.has(p.slug)) {
            fromGroup = true;
            break;
          }
        }
        effective_pages[p.slug] = fromGroup;
        page_sources[p.slug] = fromGroup ? "group" : "none";
      }
    }

    return {
      ...m,
      groups: uGroups,
      page_overrides: uOverrides,
      effective_pages,
      page_sources,
    };
  });

  const devices = deviceRows.map(hydrateCliDevice);
  return { account, groups, members, devices, pages: SITE_PERMISSION_PAGES };
}

/**
 * Checks whether any active account membership grants `email` access to a
 * Build Robots tool (`render`, `video`, `generate`, etc.).
 */
export async function canUserAccessToolViaAccounts(
  db: Database,
  rawEmail: string,
  pageSlug: string,
  env?: { OWNER_EMAIL?: string },
): Promise<boolean> {
  const email = normalizeEmail(rawEmail);
  const tool = normalizePageSlug(pageSlug);
  if (!email || !tool) return false;
  if (await isSiteSuperuser(db, email, env)) return true;
  await ensureAccountTables(db, env);

  const { results: memberships } = await db
    .prepare(
      `SELECT m.account_slug, m.role
       FROM account_members m
       INNER JOIN accounts a ON a.slug = m.account_slug
       WHERE m.email = ? AND m.status = 'active' AND a.status = 'active'`,
    )
    .bind(email)
    .all<{ account_slug: string; role: string }>();

  for (const m of memberships) {
    const override = await db
      .prepare(
        `SELECT allowed FROM account_user_page_permissions
         WHERE account_slug = ? AND email = ? AND page_slug = ? LIMIT 1`,
      )
      .bind(m.account_slug, email, tool)
      .first<{ allowed: number }>();
    if (override !== null && override !== undefined) {
      if (Number(override.allowed) === 1) return true;
      continue;
    }
    const { results: groupRows } = await db
      .prepare(
        `SELECT g.pages_json
         FROM account_user_groups ug
         INNER JOIN account_access_groups g
           ON g.account_slug = ug.account_slug AND g.id = ug.group_id
         WHERE ug.account_slug = ? AND ug.email = ?`,
      )
      .bind(m.account_slug, email)
      .all<{ pages_json: string }>();
    for (const g of groupRows) {
      if (parsePagesJson(g.pages_json).includes(tool)) {
        return true;
      }
    }
  }
  return false;
}

export async function listUserAccountMemberships(
  db: Database,
  rawEmail: string,
  env?: { OWNER_EMAIL?: string },
): Promise<UserAccountMembershipSummary[]> {
  const email = normalizeEmail(rawEmail);
  if (!email) return [];
  await ensureAccountTables(db, env);
  const superuser = await isSiteSuperuser(db, email, env);

  const { results } = await db
    .prepare(
      `SELECT a.slug, a.label, a.is_superuser, m.role, m.test_access
       FROM account_members m
       INNER JOIN accounts a ON a.slug = m.account_slug
       WHERE m.email = ? AND m.status = 'active' AND a.status = 'active'
       ORDER BY a.is_superuser DESC, a.slug ASC`,
    )
    .bind(email)
    .all<{ slug: string; label: string; is_superuser: number; role: string; test_access: number }>();

  const out: UserAccountMembershipSummary[] = [];
  for (const row of results) {
    const overview = await loadAccountOverview(db, row.slug, env);
    const member = overview?.members.find((m) => m.email === email);
    const tools = member
      ? SITE_PERMISSION_PAGES.filter((p) => member.effective_pages[p.slug]).map((p) => p.slug)
      : [];
    const role: AccountRole = isValidRole(row.role) ? row.role : "viewer";
    out.push({
      slug: row.slug,
      label: row.label,
      is_superuser: Boolean(Number(row.is_superuser)),
      role,
      test_access: Boolean(Number(row.test_access)) || superuser,
      can_admin: superuser || role === "admin",
      tools,
    });
  }
  return out;
}

export function hydrateCliDevice(row: Record<string, unknown>): CliDeviceRow {
  let scopes: string[] = [];
  if (typeof row.scopes_json === "string") {
    try {
      const parsed = JSON.parse(row.scopes_json);
      if (Array.isArray(parsed)) {
        scopes = parsed.filter((s): s is string => typeof s === "string");
      }
    } catch {
      scopes = [];
    }
  }
  return {
    device_id: String(row.device_id),
    token_hash: String(row.token_hash),
    prefix: String(row.prefix ?? ""),
    email: normalizeEmail(String(row.email ?? "")),
    account_slug: String(row.account_slug ?? SUPERUSER_ACCOUNT),
    role: String(row.role ?? "viewer"),
    scopes,
    device_name: String(row.device_name ?? ""),
    created_at: Number(row.created_at ?? 0),
    expires_at: Number(row.expires_at ?? 0),
    last_used_at: row.last_used_at === null || row.last_used_at === undefined ? null : Number(row.last_used_at),
    revoked_at: row.revoked_at === null || row.revoked_at === undefined ? null : Number(row.revoked_at),
  };
}

export async function listCliDevices(
  db: Database,
  filter?: { account_slug?: string; email?: string },
  env?: { OWNER_EMAIL?: string },
): Promise<CliDeviceRow[]> {
  await ensureAccountTables(db, env);
  if (filter?.account_slug) {
    const { results } = await db
      .prepare("SELECT * FROM cli_devices WHERE account_slug = ? AND revoked_at IS NULL ORDER BY created_at DESC")
      .bind(filter.account_slug.trim().toLowerCase())
      .all<Record<string, unknown>>();
    return results.map(hydrateCliDevice);
  }
  if (filter?.email) {
    const { results } = await db
      .prepare("SELECT * FROM cli_devices WHERE email = ? AND revoked_at IS NULL ORDER BY created_at DESC")
      .bind(normalizeEmail(filter.email))
      .all<Record<string, unknown>>();
    return results.map(hydrateCliDevice);
  }
  const { results } = await db
    .prepare("SELECT * FROM cli_devices WHERE revoked_at IS NULL ORDER BY created_at DESC LIMIT 200")
    .all<Record<string, unknown>>();
  return results.map(hydrateCliDevice);
}

export async function revokeCliDevice(
  db: Database,
  deviceId: string,
  nowSec = Math.floor(Date.now() / 1000),
  env?: { OWNER_EMAIL?: string },
): Promise<boolean> {
  await ensureAccountTables(db, env);
  const existing = await db
    .prepare("SELECT device_id FROM cli_devices WHERE device_id = ? LIMIT 1")
    .bind(deviceId.trim())
    .first<{ device_id: string }>();
  if (!existing) return false;
  await db
    .prepare("UPDATE cli_devices SET revoked_at = ? WHERE device_id = ?")
    .bind(nowSec, deviceId.trim())
    .run();
  return true;
}

export { SITE_PERMISSION_PAGES, VALID_PAGE_SLUGS };
