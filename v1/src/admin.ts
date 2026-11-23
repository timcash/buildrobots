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
  users: AdminDirectoryUser[];
  recent_usage: UsageLedgerEntry[];
}

const root = document.getElementById("admin-app");
if (!root) throw new Error("Missing #admin-app");

let overview: AdminOverview | null = null;
let activeTab: "users" | "usage" = "users";
let searchQuery = "";
let inviteFeedback = { text: "", status: "idle" as "idle" | "ok" | "err" };
let settingsFeedback = { text: "", status: "idle" as "idle" | "ok" | "err" };
let userFeedback: Record<string, { text: string; status: "idle" | "ok" | "err" }> = {};
let busyInvite = false;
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

function filteredUsers(): AdminDirectoryUser[] {
  if (!overview) return [];
  const q = searchQuery.trim().toLowerCase();
  if (!q) return overview.users;
  return overview.users.filter((u) =>
    [u.email, u.display_name, u.role, u.note, u.status, u.last_location]
      .join(" ")
      .toLowerCase()
      .includes(q),
  );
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

function renderUsersHtml(): string {
  const list = filteredUsers();
  if (list.length === 0) {
    return `<div class="user-card"><span class="feedback">No users match your search.</span></div>`;
  }
  return list
    .map((u) => {
      const isOwner = u.email === "timcash@gmail.com";
      const fb = userFeedback[u.email];
      const metaParts = [
        u.display_name || "",
        u.role || "",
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

            <div class="usage-box">
              <div class="usage-head">
                <span>Higgsfield min / day</span>
                <span class="usage-val">${u.today_usage.higgsfield_minutes} / ${u.effective_limits.exempt ? "∞" : u.effective_limits.max_higgsfield_minutes_per_day}m</span>
              </div>
              <input
                type="number"
                min="0"
                max="100000"
                class="usage-input"
                data-limit-field="higgsfield"
                data-email="${esc(u.email)}"
                placeholder="Default (${overview!.settings.default_max_higgsfield_minutes_per_day})"
                value="${u.max_higgsfield_minutes_per_day !== null ? String(u.max_higgsfield_minutes_per_day) : ""}"
                aria-label="Max Higgsfield minutes per day for ${esc(u.email)}"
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
              <h1 class="admin-title">User Admin</h1>
              <span class="badge ok">Owner Only</span>
            </div>
            <p class="admin-sub">${esc(overview.admin_email)} · UTC Day ${esc(overview.day_utc)}</p>
          </div>
        </div>
        <div class="admin-topbar-right">
          <div class="stats-strip" aria-label="Daily platform totals">
            <div class="stat-cell"><span class="stat-val">${overview.users.length}</span><span class="stat-lbl">Users</span></div>
            <div class="stat-cell"><span class="stat-val">${overview.totals_today.prompts}</span><span class="stat-lbl">Prompts Today</span></div>
            <div class="stat-cell"><span class="stat-val">${overview.totals_today.vast_minutes}m</span><span class="stat-lbl">Vast.ai Today</span></div>
            <div class="stat-cell"><span class="stat-val">${overview.totals_today.higgsfield_minutes}m</span><span class="stat-lbl">Higgsfield Today</span></div>
          </div>
          <a class="btn primary" href="/render/">Render Studio</a>
          <a class="btn" href="/user/">Account</a>
        </div>
      </header>

      <main class="admin-workspace">
        <aside class="admin-sidebar">
          <section class="pane-section" aria-label="Invite users">
            <div class="pane-heading">
              <h2>Invite Users</h2>
              <span class="pane-meta">Auto-emails via login@buildrobots.us</span>
            </div>
            <form id="invite-form" class="form-stack">
              <div class="field">
                <label for="invite-emails">Email list (one per line or comma-separated)</label>
                <textarea id="invite-emails" name="emails" placeholder="engineer@company.com&#10;designer@partner.org" required></textarea>
              </div>
              <div class="field">
                <label for="invite-note">Optional invite note</label>
                <input id="invite-note" name="note" type="text" maxlength="200" placeholder="Welcome to Build Robots Render Studio" />
              </div>
              <div class="field-grid-3">
                <div class="field">
                  <label for="invite-max-prompts">Prompts/day</label>
                  <input id="invite-max-prompts" type="number" min="0" max="100000" placeholder="${s.default_max_prompts_per_day}" />
                </div>
                <div class="field">
                  <label for="invite-max-vast">Vast min/day</label>
                  <input id="invite-max-vast" type="number" min="0" max="100000" placeholder="${s.default_max_vast_minutes_per_day}" />
                </div>
                <div class="field">
                  <label for="invite-max-higgs">Higgs min/day</label>
                  <input id="invite-max-higgs" type="number" min="0" max="100000" placeholder="${s.default_max_higgsfield_minutes_per_day}" />
                </div>
              </div>
              <label class="toggle-field" for="invite-send-email">
                <span>Automatically send sign-in invite email</span>
                <input id="invite-send-email" type="checkbox" checked />
              </label>
              <div class="form-footer">
                <button type="submit" id="invite-submit-btn" class="btn primary" ${busyInvite ? "disabled" : ""}>${busyInvite ? "Sending…" : "Add & Send Invite"}</button>
                <span id="invite-feedback" class="feedback ${inviteFeedback.status === "ok" ? "ok" : inviteFeedback.status === "err" ? "err" : ""}" role="status">${esc(inviteFeedback.text)}</span>
              </div>
            </form>
          </section>

          <section class="pane-section" aria-label="Global rate controls">
            <div class="pane-heading">
              <h2>Global Rate Controls</h2>
              <span class="pane-meta">Daily UTC defaults</span>
            </div>
            <form id="global-limits-form" class="form-stack">
              <div class="field">
                <label for="global-prompts">Default max prompts / day</label>
                <input id="global-prompts" type="number" min="0" max="100000" value="${s.default_max_prompts_per_day}" required />
              </div>
              <div class="field">
                <label for="global-vast">Default max Vast.ai GPU minutes / day</label>
                <input id="global-vast" type="number" min="0" max="100000" value="${s.default_max_vast_minutes_per_day}" required />
              </div>
              <div class="field">
                <label for="global-higgs">Default max Higgsfield minutes / day</label>
                <input id="global-higgs" type="number" min="0" max="100000" value="${s.default_max_higgsfield_minutes_per_day}" required />
              </div>
              <label class="toggle-field" for="global-exempt-admin">
                <span>Exempt admin (timcash@gmail.com) from caps</span>
                <input id="global-exempt-admin" type="checkbox" ${s.exempt_admin ? "checked" : ""} />
              </label>
              <div class="form-footer">
                <button type="submit" id="save-global-btn" class="btn primary" ${busySettings ? "disabled" : ""}>${busySettings ? "Saving…" : "Save Global Limits"}</button>
                <span id="settings-feedback" class="feedback ${settingsFeedback.status === "ok" ? "ok" : settingsFeedback.status === "err" ? "err" : ""}" role="status">${esc(settingsFeedback.text)}</span>
              </div>
            </form>
          </section>
        </aside>

        <section class="admin-main" aria-label="Invited users and usage ledger">
          <div class="main-toolbar">
            <div class="tabs" role="tablist">
              <button type="button" class="tab-btn ${activeTab === "users" ? "active" : ""}" data-admin-tab="users">Users &amp; Limits (${overview.users.length})</button>
              <button type="button" class="tab-btn ${activeTab === "usage" ? "active" : ""}" data-admin-tab="usage">Usage Ledger (${overview.recent_usage.length})</button>
            </div>
            <div class="search-wrap">
              <input id="admin-search" class="search-input" type="search" placeholder="Filter by email, role, note…" value="${esc(searchQuery)}" aria-label="Filter users or usage" />
              <button type="button" id="admin-refresh" class="btn">Refresh</button>
            </div>
          </div>
          <div id="admin-list" class="main-scroll">
            ${activeTab === "users" ? renderUsersHtml() : renderUsageHtml()}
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
  listEl.innerHTML = activeTab === "users" ? renderUsersHtml() : renderUsageHtml();
  bindUserCardActions();
}

function bindUserCardActions(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const action = btn.dataset.action || "";
      const email = btn.dataset.email || "";
      if (!email) return;

      if (action === "save-limits") {
        const card = btn.closest("[data-user-card]");
        const pVal = (card?.querySelector<HTMLInputElement>('[data-limit-field="prompts"]')?.value ?? "").trim();
        const vVal = (card?.querySelector<HTMLInputElement>('[data-limit-field="vast"]')?.value ?? "").trim();
        const hVal = (card?.querySelector<HTMLInputElement>('[data-limit-field="higgsfield"]')?.value ?? "").trim();
        btn.disabled = true;
        try {
          const res = await fetch("/api/admin/users", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              email,
              max_prompts_per_day: pVal === "" ? null : Number(pVal),
              max_vast_minutes_per_day: vVal === "" ? null : Number(vVal),
              max_higgsfield_minutes_per_day: hVal === "" ? null : Number(hVal),
            }),
          });
          const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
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
          const res = await fetch("/api/admin/invites/resend", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email }),
          });
          const data = (await res.json().catch(() => ({}))) as { emailed?: boolean; email_error?: string; error?: string };
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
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
          const res = await fetch("/api/admin/usage/reset", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
          const res = await fetch("/api/admin/users", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, status: nextStatus }),
          });
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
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
    const emails = ((document.getElementById("invite-emails") as HTMLTextAreaElement | null)?.value || "").trim();
    const note = ((document.getElementById("invite-note") as HTMLInputElement | null)?.value || "").trim();
    const maxP = ((document.getElementById("invite-max-prompts") as HTMLInputElement | null)?.value || "").trim();
    const maxV = ((document.getElementById("invite-max-vast") as HTMLInputElement | null)?.value || "").trim();
    const maxH = ((document.getElementById("invite-max-higgs") as HTMLInputElement | null)?.value || "").trim();
    const sendEmail = Boolean((document.getElementById("invite-send-email") as HTMLInputElement | null)?.checked);
    if (!emails) return;

    busyInvite = true;
    inviteFeedback = { text: "Inviting…", status: "idle" };
    renderApp();
    try {
      const res = await fetch("/api/admin/invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          emails,
          note,
          send_email: sendEmail,
          max_prompts_per_day: maxP === "" ? null : Number(maxP),
          max_vast_minutes_per_day: maxV === "" ? null : Number(maxV),
          max_higgsfield_minutes_per_day: maxH === "" ? null : Number(maxH),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        invited?: Array<{ email: string; emailed: boolean }>;
        invalid?: string[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const count = data.invited?.length || 0;
      const emailedCount = data.invited?.filter((x) => x.emailed).length || 0;
      inviteFeedback = {
        text: sendEmail ? `Invited ${count} (${emailedCount} emailed)` : `Added ${count} to allowlist`,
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

  const globalForm = document.getElementById("global-limits-form") as HTMLFormElement | null;
  globalForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busySettings) return;
    const p = Number((document.getElementById("global-prompts") as HTMLInputElement | null)?.value || "20");
    const v = Number((document.getElementById("global-vast") as HTMLInputElement | null)?.value || "15");
    const h = Number((document.getElementById("global-higgs") as HTMLInputElement | null)?.value || "10");
    const exempt = Boolean((document.getElementById("global-exempt-admin") as HTMLInputElement | null)?.checked);

    busySettings = true;
    settingsFeedback = { text: "Saving…", status: "idle" };
    renderApp();
    try {
      const res = await fetch("/api/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          default_max_prompts_per_day: p,
          default_max_vast_minutes_per_day: v,
          default_max_higgsfield_minutes_per_day: h,
          exempt_admin: exempt,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      settingsFeedback = { text: "Global limits saved", status: "ok" };
      await loadOverview();
    } catch (err) {
      settingsFeedback = { text: err instanceof Error ? err.message : "Save failed", status: "err" };
    } finally {
      busySettings = false;
      renderApp();
    }
  });

  document.querySelectorAll<HTMLButtonElement>("[data-admin-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTab = btn.dataset.adminTab === "usage" ? "usage" : "users";
      document.querySelectorAll<HTMLButtonElement>("[data-admin-tab]").forEach((t) => {
        t.classList.toggle("active", t.dataset.adminTab === activeTab);
      });
      updateMainListOnly();
    });
  });

  const searchEl = document.getElementById("admin-search") as HTMLInputElement | null;
  searchEl?.addEventListener("input", () => {
    searchQuery = searchEl.value;
    updateMainListOnly();
  });

  document.getElementById("admin-refresh")?.addEventListener("click", () => {
    void loadOverview();
  });

  bindUserCardActions();
}

async function loadOverview(): Promise<void> {
  const res = await fetch("/api/admin/overview", { cache: "no-store" });
  if (res.status === 401) {
    window.location.href = "/login?next=%2Fadmin%2F";
    return;
  }
  if (res.status === 403) {
    fatalError = "403 Forbidden — Admin access is restricted to timcash@gmail.com.";
    renderApp();
    return;
  }
  if (!res.ok) {
    fatalError = `Failed to load admin overview (HTTP ${res.status}).`;
    renderApp();
    return;
  }
  overview = (await res.json()) as AdminOverview;
  renderApp();
}

setupSiteMenu();
renderApp();
void loadOverview();
