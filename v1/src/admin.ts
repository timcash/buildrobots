import "./admin.css";
import { setupSiteMenu } from "./site-menu.ts";

interface GlobalRateLimits {
  default_max_prompts_per_day: number;
  default_max_vast_minutes_per_day: number;
  default_max_higgsfield_minutes_per_day: number;
  exempt_admin: boolean;
  updated_at: string;
  updated_by: string;
}

interface DailyUsageTotals {
  prompts: number;
  vast_minutes: number;
  higgsfield_minutes: number;
}

interface AdminPageSummary {
  slug: string;
  label: string;
  href: string;
  description: string;
  enabled_user_count: number;
  group_count: number;
}

interface AccessGroupRow {
  id: string;
  name: string;
  description: string;
  pages: string[];
  member_count: number;
  members: string[];
  created_at: string;
  updated_at: string;
}

type PagePermissionSource = "admin" | "override-allow" | "override-deny" | "group" | "default" | "none";

interface AdminDirectoryUser {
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
  effective_limits: {
    max_prompts_per_day: number;
    max_vast_minutes_per_day: number;
    max_higgsfield_minutes_per_day: number;
    exempt: boolean;
  };
  today_usage: DailyUsageTotals;
  groups: string[];
  page_overrides: Record<string, boolean>;
  effective_pages: Record<string, boolean>;
  page_sources: Record<string, PagePermissionSource>;
}

interface UsageLedgerEntry {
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

interface AdminOverview {
  admin_email: string;
  day_utc: string;
  settings: GlobalRateLimits;
  totals_today: DailyUsageTotals;
  pages: AdminPageSummary[];
  groups: AccessGroupRow[];
  users: AdminDirectoryUser[];
  recent_usage: UsageLedgerEntry[];
}

type AdminTab = "permissions" | "groups" | "pages" | "users" | "usage";

const root = document.getElementById("admin-app");
if (!root) throw new Error("Missing #admin-app");

let overview: AdminOverview | null = null;
let activeTab: AdminTab = "permissions";
let searchQuery = "";
let filterGroup = "all"; // "all" | "unassigned" | <group_id>
let filterPage = "all"; // "all" | <page_slug>
let filterAccess: "any" | "allowed" | "denied" = "any";
let dbStatus = { text: "", status: "idle" as "idle" | "ok" | "err" };
let inviteFeedback = { text: "", status: "idle" as "idle" | "ok" | "err" };
let groupFeedback = { text: "", status: "idle" as "idle" | "ok" | "err" };
let settingsFeedback = { text: "", status: "idle" as "idle" | "ok" | "err" };
let userFeedback: Record<string, { text: string; status: "idle" | "ok" | "err" }> = {};
let busyInvite = false;
let busyGroup = false;
let busySettings = false;
let fatalError = "";

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] ?? ch));
}

function formatDate(iso: string): string {
  if (!iso) return "never";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
}

function groupNameById(id: string): string {
  return overview?.groups.find((g) => g.id === id)?.name || id;
}

function parseQueryTokens(raw: string): {
  text: string[];
  group?: string;
  page?: string;
  status?: string;
  override?: string;
} {
  const tokens = raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const res: { text: string[]; group?: string; page?: string; status?: string; override?: string } = { text: [] };
  for (const tok of tokens) {
    if (tok.startsWith("group:")) res.group = tok.slice(6);
    else if (tok.startsWith("page:")) res.page = tok.slice(5);
    else if (tok.startsWith("status:")) res.status = tok.slice(7);
    else if (tok.startsWith("override:")) res.override = tok.slice(9);
    else res.text.push(tok);
  }
  return res;
}

function filteredUsers(): AdminDirectoryUser[] {
  if (!overview) return [];
  const q = parseQueryTokens(searchQuery);
  const effGroup = q.group || (filterGroup !== "all" ? filterGroup : "");
  const effPage = q.page || (filterPage !== "all" ? filterPage : "");

  return overview.users.filter((u) => {
    if (effGroup) {
      if (effGroup === "unassigned" || effGroup === "none") {
        if (u.groups.length > 0) return false;
      } else if (!u.groups.includes(effGroup)) {
        return false;
      }
    }
    if (q.status && u.status !== q.status) return false;
    if (q.override === "yes" && Object.keys(u.page_overrides).length === 0) return false;
    if (q.override === "no" && Object.keys(u.page_overrides).length > 0) return false;

    if (effPage) {
      const has = Boolean(u.effective_pages[effPage]);
      if (filterAccess === "allowed" && !has) return false;
      if (filterAccess === "denied" && has) return false;
      if (q.page && filterAccess === "any" && !has) return false;
    } else if (filterAccess !== "any") {
      const vals = Object.values(u.effective_pages);
      if (filterAccess === "allowed" && !vals.some(Boolean)) return false;
      if (filterAccess === "denied" && vals.every(Boolean)) return false;
    }

    if (q.text.length > 0) {
      const hay = [
        u.email,
        u.display_name,
        u.role,
        u.note,
        u.status,
        u.last_location,
        ...u.groups,
        ...u.groups.map(groupNameById),
      ]
        .join(" ")
        .toLowerCase();
      for (const word of q.text) {
        if (!hay.includes(word)) return false;
      }
    }
    return true;
  });
}

function filteredGroups(): AccessGroupRow[] {
  if (!overview) return [];
  const q = parseQueryTokens(searchQuery);
  const effPage = q.page || (filterPage !== "all" ? filterPage : "");
  return overview.groups.filter((g) => {
    if (filterGroup !== "all" && filterGroup !== "unassigned" && g.id !== filterGroup) return false;
    if (effPage) {
      const has = g.pages.includes(effPage);
      if (filterAccess === "allowed" && !has) return false;
      if (filterAccess === "denied" && has) return false;
      if (q.page && filterAccess === "any" && !has) return false;
    }
    if (q.text.length > 0) {
      const hay = [g.id, g.name, g.description, ...g.pages, ...g.members].join(" ").toLowerCase();
      for (const word of q.text) {
        if (!hay.includes(word)) return false;
      }
    }
    return true;
  });
}

function visiblePages(): AdminPageSummary[] {
  if (!overview) return [];
  const q = parseQueryTokens(searchQuery);
  const effPage = q.page || (filterPage !== "all" ? filterPage : "");
  if (effPage && overview.pages.some((p) => p.slug === effPage)) {
    return overview.pages.filter((p) => p.slug === effPage);
  }
  return overview.pages;
}

function filteredUsage(): UsageLedgerEntry[] {
  if (!overview) return [];
  const q = searchQuery.trim().toLowerCase();
  if (!q) return overview.recent_usage;
  return overview.recent_usage.filter((entry) =>
    [entry.email, entry.kind, entry.scene_id, entry.note, entry.day_utc]
      .join(" ")
      .toLowerCase()
      .includes(q),
  );
}

function renderPermissionsDbHtml(): string {
  if (!overview) return "";
  const users = filteredUsers();
  const pages = visiblePages();
  const activePage = filterPage !== "all" ? overview.pages.find((p) => p.slug === filterPage) : null;
  const nonAdminEmails = users.filter((u) => u.email !== "timcash@gmail.com").map((u) => u.email);

  const bulkBar = activePage
    ? `
      <div class="db-bulk-bar">
        <span class="db-bulk-label">Query: <strong>${esc(activePage.label)}</strong> (${esc(activePage.href)}) · ${users.length} row${users.length === 1 ? "" : "s"}</span>
        <div class="btn-group">
          <button type="button" class="btn small primary" data-bulk-page="${esc(activePage.slug)}" data-bulk-val="true" ${nonAdminEmails.length === 0 ? "disabled" : ""}>Turn ON for Shown (${nonAdminEmails.length})</button>
          <button type="button" class="btn small danger" data-bulk-page="${esc(activePage.slug)}" data-bulk-val="false" ${nonAdminEmails.length === 0 ? "disabled" : ""}>Turn OFF for Shown (${nonAdminEmails.length})</button>
          <button type="button" class="btn small" data-bulk-page="${esc(activePage.slug)}" data-bulk-val="inherit" ${nonAdminEmails.length === 0 ? "disabled" : ""}>Reset Overrides</button>
        </div>
      </div>
    `
    : "";

  if (users.length === 0) {
    return `${bulkBar}<div class="user-card"><span class="feedback">No users match your current group/page query.</span></div>`;
  }

  return `
    ${bulkBar}
    <div class="db-table-wrap">
      <table class="db-table" aria-label="User page permissions database">
        <thead>
          <tr>
            <th class="db-sticky-col">User &amp; Groups</th>
            ${pages
              .map(
                (p) => `
              <th class="db-page-col" title="${esc(p.description)}">
                <button type="button" class="db-col-btn" data-filter-page-col="${esc(p.slug)}">
                  <span>${esc(p.label)}</span>
                  <span class="db-col-sub">${p.enabled_user_count}/${overview!.users.length}</span>
                </button>
              </th>
            `,
              )
              .join("")}
            <th class="db-actions-col">Row Actions</th>
          </tr>
        </thead>
        <tbody>
          ${users
            .map((u) => {
              const isOwner = u.email === "timcash@gmail.com";
              const availableGroups = overview!.groups.filter((g) => !u.groups.includes(g.id));
              const hasOverrides = Object.keys(u.page_overrides).length > 0;
              return `
                <tr data-perm-row="${esc(u.email)}">
                  <td class="db-sticky-col">
                    <div class="db-user-cell">
                      <div class="db-user-head">
                        <span class="db-email">${esc(u.email)}</span>
                        ${isOwner ? `<span class="badge ok">Admin</span>` : ""}
                        ${u.status === "revoked" ? `<span class="badge err">Revoked</span>` : ""}
                      </div>
                      <div class="db-group-chips">
                        ${
                          u.groups.length > 0
                            ? u.groups
                                .map(
                                  (gid) => `
                              <span class="group-chip">
                                <button type="button" class="group-chip-label" data-jump-group="${esc(gid)}">${esc(groupNameById(gid))}</button>
                                <button type="button" class="group-chip-x" data-remove-group="${esc(gid)}" data-email="${esc(u.email)}" aria-label="Remove ${esc(u.email)} from ${esc(gid)}">×</button>
                              </span>
                            `,
                                )
                                .join("")
                            : `<span class="db-muted-tag">${isOwner ? "All Access" : "Default (all pages)"}</span>`
                        }
                        ${
                          availableGroups.length > 0 && !isOwner
                            ? `
                          <select class="group-add-select" data-add-group-for="${esc(u.email)}" aria-label="Add group to ${esc(u.email)}">
                            <option value="">+ Group</option>
                            ${availableGroups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join("")}
                          </select>
                        `
                            : ""
                        }
                      </div>
                    </div>
                  </td>
                  ${pages
                    .map((p) => {
                      const allowed = Boolean(u.effective_pages[p.slug]);
                      const src = u.page_sources[p.slug] || "none";
                      if (isOwner) {
                        return `<td class="db-cell"><span class="perm-btn perm-admin" title="Primary admin always has full access">ADM</span></td>`;
                      }
                      const label =
                        src === "override-allow"
                          ? "ON*"
                          : src === "override-deny"
                            ? "OFF*"
                            : allowed
                              ? "ON"
                              : "OFF";
                      const cls =
                        src === "override-allow"
                          ? "perm-on-override"
                          : src === "override-deny"
                            ? "perm-off-override"
                            : allowed
                              ? "perm-on"
                              : "perm-off";
                      const title = `${u.email} -> /${p.slug}/ (${src}). Click to toggle ${allowed ? "OFF" : "ON"}.`;
                      return `
                        <td class="db-cell">
                          <button
                            type="button"
                            class="perm-btn ${cls}"
                            data-perm-toggle="user"
                            data-email="${esc(u.email)}"
                            data-page="${esc(p.slug)}"
                            data-next="${allowed ? "false" : "true"}"
                            aria-pressed="${allowed ? "true" : "false"}"
                            title="${esc(title)}"
                          >${label}</button>
                        </td>
                      `;
                    })
                    .join("")}
                  <td class="db-actions-col">
                    ${
                      isOwner
                        ? `<span class="db-muted-tag">Owner</span>`
                        : `
                      <div class="db-row-btns">
                        <button type="button" class="btn small" data-user-bulk="all-on" data-email="${esc(u.email)}" title="Grant every page">All ON</button>
                        <button type="button" class="btn small" data-user-bulk="all-off" data-email="${esc(u.email)}" title="Block every page">All OFF</button>
                        ${hasOverrides ? `<button type="button" class="btn small" data-user-bulk="inherit" data-email="${esc(u.email)}" title="Clear explicit overrides and inherit from groups">Inherit</button>` : ""}
                      </div>
                    `
                    }
                  </td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>
    </div>
    <div class="db-legend">
      <span><strong class="leg-on">ON</strong> via group/default</span>
      <span><strong class="leg-on-ov">ON*</strong> explicit user grant</span>
      <span><strong class="leg-off">OFF</strong> not in user's groups</span>
      <span><strong class="leg-off-ov">OFF*</strong> explicit user block</span>
    </div>
  `;
}

function renderGroupsDbHtml(): string {
  if (!overview) return "";
  const groups = filteredGroups();
  const pages = visiblePages();

  if (groups.length === 0) {
    return `<div class="user-card"><span class="feedback">No groups match your query. Create one in the left sidebar.</span></div>`;
  }

  return `
    <div class="db-table-wrap">
      <table class="db-table" aria-label="Groups page permissions database">
        <thead>
          <tr>
            <th class="db-sticky-col">Group &amp; Members</th>
            ${pages
              .map(
                (p) => `
              <th class="db-page-col" title="${esc(p.description)}">
                <span>${esc(p.label)}</span>
                <span class="db-col-sub">${p.group_count} grp</span>
              </th>
            `,
              )
              .join("")}
            <th class="db-actions-col">Group Actions</th>
          </tr>
        </thead>
        <tbody>
          ${groups
            .map(
              (g) => `
            <tr data-group-row="${esc(g.id)}">
              <td class="db-sticky-col">
                <div class="db-user-cell">
                  <div class="db-user-head">
                    <span class="db-email">${esc(g.name)}</span>
                    <span class="badge blue">${esc(g.id)}</span>
                    <button type="button" class="btn small" data-jump-group="${esc(g.id)}">${g.member_count} member${g.member_count === 1 ? "" : "s"}</button>
                  </div>
                  ${g.description ? `<div class="db-desc">${esc(g.description)}</div>` : ""}
                </div>
              </td>
              ${pages
                .map((p) => {
                  const allowed = g.pages.includes(p.slug);
                  return `
                    <td class="db-cell">
                      <button
                        type="button"
                        class="perm-btn ${allowed ? "perm-on-override" : "perm-off"}"
                        data-perm-toggle="group"
                        data-group-id="${esc(g.id)}"
                        data-page="${esc(p.slug)}"
                        data-next="${allowed ? "false" : "true"}"
                        aria-pressed="${allowed ? "true" : "false"}"
                        title="Group ${esc(g.name)} -> /${esc(p.slug)}/"
                      >${allowed ? "ON" : "OFF"}</button>
                    </td>
                  `;
                })
                .join("")}
              <td class="db-actions-col">
                <div class="db-row-btns">
                  <button type="button" class="btn small" data-group-bulk="all-on" data-group-id="${esc(g.id)}">All ON</button>
                  <button type="button" class="btn small" data-group-bulk="all-off" data-group-id="${esc(g.id)}">All OFF</button>
                  <button type="button" class="btn small danger" data-delete-group="${esc(g.id)}">Delete</button>
                </div>
              </td>
            </tr>
          `,
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderPagesDirectoryHtml(): string {
  if (!overview) return "";
  const q = searchQuery.trim().toLowerCase();
  const pages = overview.pages.filter((p) =>
    !q || [p.slug, p.label, p.href, p.description].join(" ").toLowerCase().includes(q),
  );

  return `
    <div class="db-table-wrap">
      <table class="db-table" aria-label="Gated site pages directory">
        <thead>
          <tr>
            <th>Page Slug</th>
            <th>Path</th>
            <th>Description</th>
            <th>Allowed Users</th>
            <th>Groups</th>
            <th>Query / Open</th>
          </tr>
        </thead>
        <tbody>
          ${pages
            .map(
              (p) => `
            <tr data-page-row="${esc(p.slug)}">
              <td><strong>${esc(p.label)}</strong> <span class="badge">${esc(p.slug)}</span></td>
              <td><code>${esc(p.href)}</code></td>
              <td class="db-desc">${esc(p.description)}</td>
              <td><strong>${p.enabled_user_count}</strong> / ${overview!.users.length}</td>
              <td><strong>${p.group_count}</strong> / ${overview!.groups.length}</td>
              <td>
                <div class="db-row-btns">
                  <button type="button" class="btn small primary" data-query-page="${esc(p.slug)}" data-query-access="allowed">Allowed Users</button>
                  <button type="button" class="btn small" data-query-page="${esc(p.slug)}" data-query-access="denied">Denied Users</button>
                  <a class="btn small" href="${esc(p.href)}">Open</a>
                </div>
              </td>
            </tr>
          `,
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderUsersHtml(): string {
  const list = filteredUsers();
  if (list.length === 0) {
    return `<div class="user-card"><span class="feedback">No users match your search.</span></div>`;
  }
  return list
    .map((u) => {
      const isOwner = u.email === "timcash@gmail.com";
      const fb = userFeedback[u.email];
      const allowedCount = Object.values(u.effective_pages).filter(Boolean).length;
      const metaParts = [
        u.display_name || "",
        u.role || "",
        u.groups.length > 0 ? `Groups: ${u.groups.map(groupNameById).join(", ")}` : "Groups: Default",
        `Pages: ${allowedCount}/${overview!.pages.length}`,
        u.note ? `Note: ${u.note}` : "",
        u.invite_count > 0 ? `Invited ${u.invite_count}× (${formatDate(u.last_invited_at)})` : "",
        u.login_count > 0 ? `Logins: ${u.login_count}` : "Not signed in yet",
        u.last_location || "",
      ].filter(Boolean);

      return `
        <article class="user-card" data-user-card="${esc(u.email)}">
          <div class="user-card-top">
            <div>
              <div class="user-email-row">
                <span class="user-email">${esc(u.email)}</span>
                ${isOwner ? `<span class="badge ok">Admin</span>` : ""}
                <span class="badge ${u.status === "revoked" ? "err" : "blue"}">${esc(u.status)}</span>
                ${u.effective_limits.exempt ? `<span class="badge warn">Exempt</span>` : ""}
              </div>
              <div class="user-meta-line">${esc(metaParts.join(" · "))}</div>
            </div>
            <div class="btn-group">
              <button type="button" class="btn small" data-action="resend" data-email="${esc(u.email)}">Send Invite</button>
              <button type="button" class="btn small" data-action="reset-usage" data-email="${esc(u.email)}">Reset Today</button>
              ${
                !isOwner
                  ? `<button type="button" class="btn small ${u.status === "active" ? "danger" : ""}" data-action="toggle-status" data-email="${esc(u.email)}" data-next-status="${u.status === "active" ? "revoked" : "active"}">${u.status === "active" ? "Revoke" : "Restore"}</button>`
                  : ""
              }
            </div>
          </div>

          <div class="usage-grid">
            <div class="usage-box">
              <div class="usage-head">
                <span>Prompts / day</span>
                <span class="usage-val">${u.today_usage.prompts} / ${u.effective_limits.exempt ? "∞" : u.effective_limits.max_prompts_per_day}</span>
              </div>
              <input
                type="number"
                min="0"
                max="100000"
                class="usage-input"
                data-limit-field="prompts"
                data-email="${esc(u.email)}"
                placeholder="Default (${overview!.settings.default_max_prompts_per_day})"
                value="${u.max_prompts_per_day !== null ? String(u.max_prompts_per_day) : ""}"
                aria-label="Max prompts per day for ${esc(u.email)}"
              />
            </div>

            <div class="usage-box">
              <div class="usage-head">
                <span>Vast.ai min / day</span>
                <span class="usage-val">${u.today_usage.vast_minutes} / ${u.effective_limits.exempt ? "∞" : u.effective_limits.max_vast_minutes_per_day}m</span>
              </div>
              <input
                type="number"
                min="0"
                max="100000"
                class="usage-input"
                data-limit-field="vast"
                data-email="${esc(u.email)}"
                placeholder="Default (${overview!.settings.default_max_vast_minutes_per_day})"
                value="${u.max_vast_minutes_per_day !== null ? String(u.max_vast_minutes_per_day) : ""}"
                aria-label="Max Vast.ai minutes per day for ${esc(u.email)}"
              />
            </div>
          </div>

          <div class="user-card-actions">
            <span class="feedback ${fb?.status === "ok" ? "ok" : fb?.status === "err" ? "err" : ""}">${esc(fb?.text || "Blank fields inherit global defaults")}</span>
            <button type="button" class="btn small primary" data-action="save-limits" data-email="${esc(u.email)}">Save User Limits</button>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderUsageHtml(): string {
  const list = filteredUsage();
  if (list.length === 0) {
    return `<div class="user-card"><span class="feedback">No usage logged yet.</span></div>`;
  }
  return list
    .map((entry) => {
      const unit = entry.kind === "prompt" ? (entry.amount === 1 ? "prompt" : "prompts") : "min";
      const badgeCls = entry.kind === "vast" ? "warn" : entry.kind === "higgsfield" ? "blue" : "ok";
      return `
        <div class="ledger-row">
          <div class="ledger-left">
            <span class="badge ${badgeCls}">${esc(entry.kind)}</span>
            <strong>${esc(entry.email)}</strong>
            <span>${entry.amount} ${unit}</span>
            ${entry.scene_id ? `<span class="badge">${esc(entry.scene_id)}</span>` : ""}
            ${entry.note ? `<span class="feedback">${esc(entry.note)}</span>` : ""}
          </div>
          <div class="ledger-right">${esc(formatDate(entry.created_at))}</div>
        </div>
      `;
    })
    .join("");
}

function renderActiveTabContent(): string {
  if (activeTab === "permissions") return renderPermissionsDbHtml();
  if (activeTab === "groups") return renderGroupsDbHtml();
  if (activeTab === "pages") return renderPagesDirectoryHtml();
  if (activeTab === "users") return renderUsersHtml();
  return renderUsageHtml();
}

function renderApp(): void {
  if (!root) return;
  if (fatalError) {
    root.innerHTML = `<div class="loading-screen">${esc(fatalError)}</div>`;
    return;
  }
  if (!overview) {
    root.innerHTML = `<div class="loading-screen">Loading Build Robots admin…</div>`;
    return;
  }

  const s = overview.settings;
  root.innerHTML = `
    <div class="admin-shell">
      <header class="admin-topbar">
        <div class="admin-brand">
          <div class="admin-mark" aria-hidden="true">ADM</div>
          <div>
            <div class="admin-title-row">
              <h1 class="admin-title">Access &amp; Permissions DB</h1>
              <span class="badge ok">Cloudflare D1</span>
            </div>
            <p class="admin-sub">${esc(overview.admin_email)} · UTC Day ${esc(overview.day_utc)}</p>
          </div>
        </div>
        <div class="admin-topbar-right">
          <div class="stats-strip" aria-label="Platform summary">
            <div class="stat-cell"><span class="stat-val">${overview.users.length}</span><span class="stat-lbl">Users</span></div>
            <div class="stat-cell"><span class="stat-val">${overview.groups.length}</span><span class="stat-lbl">Groups</span></div>
            <div class="stat-cell"><span class="stat-val">${overview.pages.length}</span><span class="stat-lbl">Pages</span></div>
            <div class="stat-cell"><span class="stat-val">${overview.totals_today.prompts}</span><span class="stat-lbl">Prompts</span></div>
          </div>
          <a class="btn primary" href="/render/">Render</a>
          <a class="btn" href="/video/">Video</a>
          <a class="btn" href="/user/">Account</a>
        </div>
      </header>

      <main class="admin-workspace">
        <aside class="admin-sidebar">
          <section class="pane-section" aria-label="Invite users">
            <div class="pane-heading">
              <h2>Invite Users</h2>
              <span class="pane-meta">Assign groups on invite</span>
            </div>
            <form id="invite-form" class="form-stack">
              <div class="field">
                <label for="invite-emails">Emails (one per line or comma-separated)</label>
                <textarea id="invite-emails" name="emails" placeholder="engineer@company.com&#10;designer@partner.org" required></textarea>
              </div>
              <div class="field">
                <label>Assign Groups</label>
                <div class="check-grid" id="invite-groups-grid">
                  ${overview.groups
                    .map(
                      (g) => `
                    <label class="check-pill">
                      <input type="checkbox" name="invite_group" value="${esc(g.id)}" />
                      <span>${esc(g.name)}</span>
                    </label>
                  `,
                    )
                    .join("")}
                </div>
              </div>
              <div class="field">
                <label for="invite-note">Note</label>
                <input id="invite-note" name="note" type="text" maxlength="200" placeholder="Welcome to Build Robots" />
              </div>
              <div class="field-grid-2">
                <div class="field">
                  <label for="invite-max-prompts">Prompts/day</label>
                  <input id="invite-max-prompts" type="number" min="0" max="100000" placeholder="${s.default_max_prompts_per_day}" />
                </div>
                <div class="field">
                  <label for="invite-max-vast">Vast min/day</label>
                  <input id="invite-max-vast" type="number" min="0" max="100000" placeholder="${s.default_max_vast_minutes_per_day}" />
                </div>
              </div>
              <label class="toggle-field" for="invite-send-email">
                <span>Send sign-in invite email</span>
                <input id="invite-send-email" type="checkbox" checked />
              </label>
              <div class="form-footer">
                <button type="submit" id="invite-submit-btn" class="btn primary" ${busyInvite ? "disabled" : ""}>${busyInvite ? "Sending…" : "Add & Send Invite"}</button>
                <span id="invite-feedback" class="feedback ${inviteFeedback.status === "ok" ? "ok" : inviteFeedback.status === "err" ? "err" : ""}" role="status">${esc(inviteFeedback.text)}</span>
              </div>
            </form>
          </section>

          <section class="pane-section" aria-label="Create access group">
            <div class="pane-heading">
              <h2>New Group</h2>
              <span class="pane-meta">D1 access_groups</span>
            </div>
            <form id="group-form" class="form-stack">
              <div class="field-grid-2">
                <div class="field">
                  <label for="group-name">Group Name</label>
                  <input id="group-name" type="text" maxlength="80" placeholder="Hardware Partners" required />
                </div>
                <div class="field">
                  <label for="group-id">Slug (optional)</label>
                  <input id="group-id" type="text" maxlength="48" placeholder="partners" />
                </div>
              </div>
              <div class="field">
                <label for="group-desc">Description</label>
                <input id="group-desc" type="text" maxlength="200" placeholder="Access to render and supply-chain" />
              </div>
              <div class="field">
                <label>Enabled Pages</label>
                <div class="check-grid">
                  ${overview.pages
                    .map(
                      (p) => `
                    <label class="check-pill">
                      <input type="checkbox" name="group_page" value="${esc(p.slug)}" />
                      <span>${esc(p.label)}</span>
                    </label>
                  `,
                    )
                    .join("")}
                </div>
              </div>
              <div class="form-footer">
                <button type="submit" id="group-submit-btn" class="btn primary" ${busyGroup ? "disabled" : ""}>${busyGroup ? "Saving…" : "Save Group"}</button>
                <span id="group-feedback" class="feedback ${groupFeedback.status === "ok" ? "ok" : groupFeedback.status === "err" ? "err" : ""}" role="status">${esc(groupFeedback.text)}</span>
              </div>
            </form>
          </section>

          <section class="pane-section" aria-label="Global rate controls">
            <div class="pane-heading">
              <h2>Global Rate Controls</h2>
              <span class="pane-meta">Daily UTC defaults</span>
            </div>
            <form id="global-limits-form" class="form-stack">
              <div class="field-grid-2">
                <div class="field">
                  <label for="global-prompts">Max prompts / day</label>
                  <input id="global-prompts" type="number" min="0" max="100000" value="${s.default_max_prompts_per_day}" required />
                </div>
                <div class="field">
                  <label for="global-vast">Vast.ai min / day</label>
                  <input id="global-vast" type="number" min="0" max="100000" value="${s.default_max_vast_minutes_per_day}" required />
                </div>
              </div>
              <label class="toggle-field" for="global-exempt-admin">
                <span>Exempt admin (timcash@gmail.com)</span>
                <input id="global-exempt-admin" type="checkbox" ${s.exempt_admin ? "checked" : ""} />
              </label>
              <div class="form-footer">
                <button type="submit" id="save-global-btn" class="btn primary" ${busySettings ? "disabled" : ""}>${busySettings ? "Saving…" : "Save Limits"}</button>
                <span id="settings-feedback" class="feedback ${settingsFeedback.status === "ok" ? "ok" : settingsFeedback.status === "err" ? "err" : ""}" role="status">${esc(settingsFeedback.text)}</span>
              </div>
            </form>
          </section>
        </aside>

        <section class="admin-main" aria-label="Permissions database editor">
          <div class="main-toolbar">
            <div class="tabs" role="tablist">
              <button type="button" class="tab-btn ${activeTab === "permissions" ? "active" : ""}" data-admin-tab="permissions">Permissions DB (${overview.users.length})</button>
              <button type="button" class="tab-btn ${activeTab === "groups" ? "active" : ""}" data-admin-tab="groups">Groups (${overview.groups.length})</button>
              <button type="button" class="tab-btn ${activeTab === "pages" ? "active" : ""}" data-admin-tab="pages">Pages (${overview.pages.length})</button>
              <button type="button" class="tab-btn ${activeTab === "users" ? "active" : ""}" data-admin-tab="users">Users &amp; Limits</button>
              <button type="button" class="tab-btn ${activeTab === "usage" ? "active" : ""}" data-admin-tab="usage">Usage (${overview.recent_usage.length})</button>
            </div>
            <div class="db-status-inline feedback ${dbStatus.status === "ok" ? "ok" : dbStatus.status === "err" ? "err" : ""}" id="db-status-bar" role="status">${esc(dbStatus.text)}</div>
          </div>

          <div class="query-bar" aria-label="Database query filters">
            <input
              id="admin-search"
              class="search-input"
              type="search"
              placeholder="Query: email, group:video-team, page:render, status:active…"
              value="${esc(searchQuery)}"
              aria-label="Query users, groups, or pages"
            />
            <select id="filter-group" class="query-select" aria-label="Filter by group">
              <option value="all"${filterGroup === "all" ? " selected" : ""}>Group: All</option>
              <option value="unassigned"${filterGroup === "unassigned" ? " selected" : ""}>Group: Unassigned</option>
              ${overview.groups
                .map(
                  (g) => `<option value="${esc(g.id)}"${filterGroup === g.id ? " selected" : ""}>Group: ${esc(g.name)} (${g.member_count})</option>`,
                )
                .join("")}
            </select>
            <select id="filter-page" class="query-select" aria-label="Filter by page">
              <option value="all"${filterPage === "all" ? " selected" : ""}>Page: All (${overview.pages.length})</option>
              ${overview.pages
                .map(
                  (p) => `<option value="${esc(p.slug)}"${filterPage === p.slug ? " selected" : ""}>Page: ${esc(p.label)} (${p.enabled_user_count})</option>`,
                )
                .join("")}
            </select>
            <select id="filter-access" class="query-select" aria-label="Filter by access state">
              <option value="any"${filterAccess === "any" ? " selected" : ""}>Access: Any</option>
              <option value="allowed"${filterAccess === "allowed" ? " selected" : ""}>Access: Allowed</option>
              <option value="denied"${filterAccess === "denied" ? " selected" : ""}>Access: Denied</option>
            </select>
            <button type="button" id="admin-clear-query" class="btn small">Clear</button>
            <button type="button" id="admin-refresh" class="btn small">Refresh</button>
          </div>

          <div id="admin-list" class="main-scroll">
            ${renderActiveTabContent()}
          </div>
        </section>
      </main>
    </div>
  `;

  bindEvents();
}

function updateMainListOnly(): void {
  const listEl = document.getElementById("admin-list");
  if (!listEl || !overview) return;
  listEl.innerHTML = renderActiveTabContent();
  bindTableAndCardActions();
}

function setDbStatus(text: string, status: "idle" | "ok" | "err" = "ok"): void {
  dbStatus = { text, status };
  const el = document.getElementById("db-status-bar");
  if (el) {
    el.textContent = text;
    el.className = `db-status-inline feedback ${status === "ok" ? "ok" : status === "err" ? "err" : ""}`;
  }
}

async function postAdminJson(url: string, bodyObj: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(bodyObj),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
  return data;
}

function bindTableAndCardActions(): void {
  // 1-click permission cell toggles (Users x Pages and Groups x Pages)
  document.querySelectorAll<HTMLButtonElement>("[data-perm-toggle]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = btn.dataset.permToggle || "user";
      const page = btn.dataset.page || "";
      const next = btn.dataset.next === "true";
      btn.disabled = true;
      try {
        if (target === "group") {
          const groupId = btn.dataset.groupId || "";
          await postAdminJson("/api/admin/permissions/toggle", {
            target: "group",
            group_id: groupId,
            page,
            allowed: next,
          });
          setDbStatus(`Group "${groupId}" → /${page}/ ${next ? "ON" : "OFF"}`, "ok");
        } else {
          const email = btn.dataset.email || "";
          await postAdminJson("/api/admin/permissions/toggle", {
            target: "user",
            email,
            page,
            allowed: next,
          });
          setDbStatus(`${email} → /${page}/ ${next ? "ON" : "OFF"}`, "ok");
        }
        await loadOverview();
      } catch (err) {
        setDbStatus(err instanceof Error ? err.message : "Toggle failed", "err");
        btn.disabled = false;
      }
    });
  });

  // Add user to group via inline <select>
  document.querySelectorAll<HTMLSelectElement>("[data-add-group-for]").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const email = sel.dataset.addGroupFor || "";
      const groupId = sel.value;
      if (!email || !groupId) return;
      sel.disabled = true;
      try {
        await postAdminJson("/api/admin/groups/members", { email, group_id: groupId, member: true });
        setDbStatus(`Added ${email} to ${groupId}`, "ok");
        await loadOverview();
      } catch (err) {
        setDbStatus(err instanceof Error ? err.message : "Group update failed", "err");
        sel.disabled = false;
      }
    });
  });

  // Remove user from group chip
  document.querySelectorAll<HTMLButtonElement>("[data-remove-group]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const email = btn.dataset.email || "";
      const groupId = btn.dataset.removeGroup || "";
      if (!email || !groupId) return;
      btn.disabled = true;
      try {
        await postAdminJson("/api/admin/groups/members", { email, group_id: groupId, member: false });
        setDbStatus(`Removed ${email} from ${groupId}`, "ok");
        await loadOverview();
      } catch (err) {
        setDbStatus(err instanceof Error ? err.message : "Remove failed", "err");
        btn.disabled = false;
      }
    });
  });

  // Click group chip/count -> jump to Permissions DB filtered to that group
  document.querySelectorAll<HTMLButtonElement>("[data-jump-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      filterGroup = btn.dataset.jumpGroup || "all";
      activeTab = "permissions";
      renderApp();
    });
  });

  // Click column header -> filter/unfilter that page
  document.querySelectorAll<HTMLButtonElement>("[data-filter-page-col]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slug = btn.dataset.filterPageCol || "all";
      filterPage = filterPage === slug ? "all" : slug;
      renderApp();
    });
  });

  // Bulk page action for currently filtered users
  document.querySelectorAll<HTMLButtonElement>("[data-bulk-page]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const page = btn.dataset.bulkPage || "";
      const rawVal = btn.dataset.bulkVal || "";
      const allowed = rawVal === "inherit" ? null : rawVal === "true";
      const emails = filteredUsers().map((u) => u.email).filter((e) => e !== "timcash@gmail.com");
      if (!page || emails.length === 0) return;
      btn.disabled = true;
      try {
        await postAdminJson("/api/admin/permissions/bulk", { mode: "page-users", page, emails, allowed });
        setDbStatus(`Updated /${page}/ for ${emails.length} users`, "ok");
        await loadOverview();
      } catch (err) {
        setDbStatus(err instanceof Error ? err.message : "Bulk update failed", "err");
        btn.disabled = false;
      }
    });
  });

  // Row bulk actions for a single user (All ON / All OFF / Inherit)
  document.querySelectorAll<HTMLButtonElement>("[data-user-bulk]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const mode = btn.dataset.userBulk || "";
      const email = btn.dataset.email || "";
      if (!email) return;
      const allowed = mode === "inherit" ? null : mode === "all-on";
      btn.disabled = true;
      try {
        await postAdminJson("/api/admin/permissions/bulk", { mode: "user-all", email, allowed });
        setDbStatus(`${email} → ${mode === "inherit" ? "inherited from groups" : allowed ? "all pages ON" : "all pages OFF"}`, "ok");
        await loadOverview();
      } catch (err) {
        setDbStatus(err instanceof Error ? err.message : "Update failed", "err");
        btn.disabled = false;
      }
    });
  });

  // Group bulk actions (All ON / All OFF)
  document.querySelectorAll<HTMLButtonElement>("[data-group-bulk]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const groupId = btn.dataset.groupId || "";
      const allowed = btn.dataset.groupBulk === "all-on";
      if (!groupId) return;
      btn.disabled = true;
      try {
        await postAdminJson("/api/admin/permissions/bulk", { mode: "group-all", group_id: groupId, allowed });
        setDbStatus(`Group "${groupId}" → ${allowed ? "all pages ON" : "all pages OFF"}`, "ok");
        await loadOverview();
      } catch (err) {
        setDbStatus(err instanceof Error ? err.message : "Group bulk failed", "err");
        btn.disabled = false;
      }
    });
  });

  // Delete group
  document.querySelectorAll<HTMLButtonElement>("[data-delete-group]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.deleteGroup || "";
      if (!id) return;
      btn.disabled = true;
      try {
        await postAdminJson("/api/admin/groups", { action: "delete", id });
        if (filterGroup === id) filterGroup = "all";
        setDbStatus(`Deleted group "${id}"`, "ok");
        await loadOverview();
      } catch (err) {
        setDbStatus(err instanceof Error ? err.message : "Delete failed", "err");
        btn.disabled = false;
      }
    });
  });

  // Query Users from Pages Directory
  document.querySelectorAll<HTMLButtonElement>("[data-query-page]").forEach((btn) => {
    btn.addEventListener("click", () => {
      filterPage = btn.dataset.queryPage || "all";
      filterAccess = (btn.dataset.queryAccess as "allowed" | "denied") || "any";
      activeTab = "permissions";
      renderApp();
    });
  });

  // Legacy Users & Limits card actions
  document.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const action = btn.dataset.action || "";
      const email = btn.dataset.email || "";
      if (!email) return;

      if (action === "save-limits") {
        const card = btn.closest("[data-user-card]");
        const pVal = (card?.querySelector<HTMLInputElement>('[data-limit-field="prompts"]')?.value ?? "").trim();
        const vVal = (card?.querySelector<HTMLInputElement>('[data-limit-field="vast"]')?.value ?? "").trim();
        btn.disabled = true;
        try {
          await postAdminJson("/api/admin/users", {
            email,
            max_prompts_per_day: pVal === "" ? null : Number(pVal),
            max_vast_minutes_per_day: vVal === "" ? null : Number(vVal),
          });
          userFeedback[email] = { text: "User limits saved", status: "ok" };
          await loadOverview();
        } catch (err) {
          userFeedback[email] = { text: err instanceof Error ? err.message : "Save failed", status: "err" };
          renderApp();
        }
        return;
      }

      if (action === "resend") {
        btn.disabled = true;
        try {
          const data = (await postAdminJson("/api/admin/invites/resend", { email })) as { emailed?: boolean; email_error?: string };
          userFeedback[email] = {
            text: data.emailed ? "Invite email sent" : `Added (email note: ${data.email_error || "not sent"})`,
            status: data.emailed ? "ok" : "err",
          };
          await loadOverview();
        } catch (err) {
          userFeedback[email] = { text: err instanceof Error ? err.message : "Resend failed", status: "err" };
          renderApp();
        }
        return;
      }

      if (action === "reset-usage") {
        btn.disabled = true;
        try {
          await postAdminJson("/api/admin/usage/reset", { email });
          userFeedback[email] = { text: "Today's usage reset to 0", status: "ok" };
          await loadOverview();
        } catch (err) {
          userFeedback[email] = { text: err instanceof Error ? err.message : "Reset failed", status: "err" };
          renderApp();
        }
        return;
      }

      if (action === "toggle-status") {
        const nextStatus = btn.dataset.nextStatus === "revoked" ? "revoked" : "active";
        btn.disabled = true;
        try {
          await postAdminJson("/api/admin/users", { email, status: nextStatus });
          userFeedback[email] = { text: nextStatus === "revoked" ? "Access revoked" : "Access restored", status: "ok" };
          await loadOverview();
        } catch (err) {
          userFeedback[email] = { text: err instanceof Error ? err.message : "Update failed", status: "err" };
          renderApp();
        }
      }
    });
  });
}

function bindEvents(): void {
  const inviteForm = document.getElementById("invite-form") as HTMLFormElement | null;
  inviteForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busyInvite) return;
    const emailsEl = document.getElementById("invite-emails") as HTMLTextAreaElement | null;
    const noteEl = document.getElementById("invite-note") as HTMLInputElement | null;
    const pEl = document.getElementById("invite-max-prompts") as HTMLInputElement | null;
    const vEl = document.getElementById("invite-max-vast") as HTMLInputElement | null;
    const sendEl = document.getElementById("invite-send-email") as HTMLInputElement | null;
    const selectedGroups = Array.from(inviteForm.querySelectorAll<HTMLInputElement>('input[name="invite_group"]:checked')).map(
      (i) => i.value,
    );

    const emails = (emailsEl?.value ?? "").trim();
    if (!emails) {
      inviteFeedback = { text: "Enter at least one email address.", status: "err" };
      renderApp();
      return;
    }

    busyInvite = true;
    inviteFeedback = { text: "", status: "idle" };
    renderApp();
    try {
      const data = (await postAdminJson("/api/admin/invites", {
        emails,
        note: (noteEl?.value ?? "").trim(),
        max_prompts_per_day: pEl?.value.trim() ? Number(pEl.value) : null,
        max_vast_minutes_per_day: vEl?.value.trim() ? Number(vEl.value) : null,
        send_email: sendEl ? sendEl.checked : true,
        ...(selectedGroups.length > 0 ? { groups: selectedGroups } : {}),
      })) as { invited?: Array<{ email: string; emailed: boolean }> };
      const count = data.invited?.length ?? 0;
      const emailedCount = data.invited?.filter((row) => row.emailed).length ?? 0;
      inviteFeedback = {
        text: `Added ${count} user${count === 1 ? "" : "s"} (${emailedCount} emailed)`,
        status: "ok",
      };
      await loadOverview();
    } catch (err) {
      inviteFeedback = { text: err instanceof Error ? err.message : "Invite failed", status: "err" };
    } finally {
      busyInvite = false;
      renderApp();
    }
  });

  const groupForm = document.getElementById("group-form") as HTMLFormElement | null;
  groupForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busyGroup) return;
    const nameEl = document.getElementById("group-name") as HTMLInputElement | null;
    const idEl = document.getElementById("group-id") as HTMLInputElement | null;
    const descEl = document.getElementById("group-desc") as HTMLInputElement | null;
    const pages = Array.from(groupForm.querySelectorAll<HTMLInputElement>('input[name="group_page"]:checked')).map(
      (i) => i.value,
    );

    const name = (nameEl?.value ?? "").trim();
    if (!name) return;

    busyGroup = true;
    groupFeedback = { text: "", status: "idle" };
    renderApp();
    try {
      const data = (await postAdminJson("/api/admin/groups", {
        name,
        id: (idEl?.value ?? "").trim() || undefined,
        description: (descEl?.value ?? "").trim(),
        pages,
      })) as { group?: AccessGroupRow };
      groupFeedback = { text: `Saved group "${data.group?.id || name}"`, status: "ok" };
      activeTab = "groups";
      await loadOverview();
    } catch (err) {
      groupFeedback = { text: err instanceof Error ? err.message : "Group save failed", status: "err" };
    } finally {
      busyGroup = false;
      renderApp();
    }
  });

  const globalForm = document.getElementById("global-limits-form") as HTMLFormElement | null;
  globalForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busySettings) return;
    const pEl = document.getElementById("global-prompts") as HTMLInputElement | null;
    const vEl = document.getElementById("global-vast") as HTMLInputElement | null;
    const exemptEl = document.getElementById("global-exempt-admin") as HTMLInputElement | null;

    busySettings = true;
    settingsFeedback = { text: "", status: "idle" };
    renderApp();
    try {
      await postAdminJson("/api/admin/settings", {
        default_max_prompts_per_day: Number(pEl?.value ?? 20),
        default_max_vast_minutes_per_day: Number(vEl?.value ?? 15),
        exempt_admin: Boolean(exemptEl?.checked),
      });
      settingsFeedback = { text: "Global limits saved", status: "ok" };
      await loadOverview();
    } catch (err) {
      settingsFeedback = { text: err instanceof Error ? err.message : "Save failed", status: "err" };
    } finally {
      busySettings = false;
      renderApp();
    }
  });

  document.querySelectorAll<HTMLButtonElement>("[data-admin-tab]").forEach((tab) => {
    tab.addEventListener("click", () => {
      activeTab = (tab.dataset.adminTab as AdminTab) || "permissions";
      renderApp();
    });
  });

  const searchEl = document.getElementById("admin-search") as HTMLInputElement | null;
  searchEl?.addEventListener("input", () => {
    searchQuery = searchEl.value;
    updateMainListOnly();
  });

  const groupSel = document.getElementById("filter-group") as HTMLSelectElement | null;
  groupSel?.addEventListener("change", () => {
    filterGroup = groupSel.value;
    updateMainListOnly();
  });

  const pageSel = document.getElementById("filter-page") as HTMLSelectElement | null;
  pageSel?.addEventListener("change", () => {
    filterPage = pageSel.value;
    updateMainListOnly();
  });

  const accessSel = document.getElementById("filter-access") as HTMLSelectElement | null;
  accessSel?.addEventListener("change", () => {
    filterAccess = (accessSel.value as "any" | "allowed" | "denied") || "any";
    updateMainListOnly();
  });

  document.getElementById("admin-clear-query")?.addEventListener("click", () => {
    searchQuery = "";
    filterGroup = "all";
    filterPage = "all";
    filterAccess = "any";
    renderApp();
  });

  document.getElementById("admin-refresh")?.addEventListener("click", () => {
    void loadOverview();
  });

  bindTableAndCardActions();
}

async function loadOverview(): Promise<void> {
  try {
    const res = await fetch("/api/admin/overview", { cache: "no-store" });
    if (res.status === 401) {
      window.location.href = `/login?next=${encodeURIComponent("/admin/")}`;
      return;
    }
    if (res.status === 403) {
      fatalError = "Admin access is restricted to timcash@gmail.com.";
      renderApp();
      return;
    }
    if (!res.ok) throw new Error(`Failed to load admin overview (HTTP ${res.status}).`);
    overview = (await res.json()) as AdminOverview;
    fatalError = "";
    renderApp();
  } catch (err) {
    fatalError = err instanceof Error ? err.message : "Failed to load admin overview.";
    renderApp();
  }
}

setupSiteMenu();
renderApp();
void loadOverview();
