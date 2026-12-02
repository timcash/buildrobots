import "./user.css";
import { setupSiteMenu } from "./site-menu.ts";
import {
  EFFORT_LABELS,
  RENDER_MODELS,
  getRenderModelOption,
  type RenderEffort,
} from "../worker/render-models.ts";

interface UserProfile {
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

interface UserStats {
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

interface UserComponentSummary {
  scene_id: string;
  blend: string;
  total: number;
  prompts: number;
  chats: number;
  last_at: string;
  last_status: string;
}

interface UserHistoryEntry {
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

interface UserAccountSummary {
  slug: string;
  label: string;
  is_superuser: boolean;
  role: string;
  test_access: boolean;
  can_admin: boolean;
  tools: string[];
}

interface MemberSubscriptionSummary {
  email: string;
  status: "active" | "expired" | "revoked";
  active: boolean;
  expired: boolean;
  plan: string;
  amount_cents: number;
  currency: string;
  started_at: number;
  expires_at: number;
  started_at_iso: string;
  expires_at_iso: string;
  days_remaining: number;
  building: string;
  role: string;
  checkout_url: string;
}

interface MemberToolItem {
  slug: string;
  label: string;
  category: "Database" | "Tool";
  status: "coming_soon";
  description: string;
}

const DEFAULT_MEMBER_TOOLS: MemberToolItem[] = [
  { slug: "supply-chain", label: "Supply Chain", category: "Database", status: "coming_soon", description: "Directory of 200+ U.S. robotics and tooling suppliers across component families, lead times, and sourcing status." },
  { slug: "render", label: "Render", category: "Tool", status: "coming_soon", description: "Shared 3D CAD, scene, and cloud rendering workspace for modular robot components and container workcells." },
  { slug: "video", label: "Video", category: "Tool", status: "coming_soon", description: "Studio motion renders and technical walkthrough clips for modular joints, end-of-arm tooling, and assemblies." },
  { slug: "assembler", label: "Assembler", category: "Database", status: "coming_soon", description: "Open bills of materials, modular mechanical/electrical specs, wiring schematics, and system-integration guides." },
  { slug: "map", label: "Map", category: "Database", status: "coming_soon", description: "National and state map of domestic robot builders, precision machine shops, SI firms, and training sites." },
  { slug: "contracts", label: "Contracts", category: "Database", status: "coming_soon", description: "Active federal, defense, and commercial market solicitations, SBIR/STTR topics, RFIs, and teaming leads." },
  { slug: "policy", label: "Policy", category: "Database", status: "coming_soon", description: "National and state robotics policy briefs, Section 232 filings, domestic testbed grants, standards, and permitting." },
  { slug: "workforce", label: "Workforce", category: "Database", status: "coming_soon", description: "Registered robotics technician and SI apprenticeship templates, 288-hour college pathways, and shop checklists." },
  { slug: "mesh", label: "Mesh", category: "Database", status: "coming_soon", description: "Shared testbed network for calibration datasets, validation benchmarks, and shop-floor uptime records." },
];

const root = document.getElementById("user-app");
if (!root) throw new Error("Missing #user-app");

let profile: UserProfile | null = null;
let canEditSite = false;
let isSuperuser = false;
let hasStudioAccess = false;
let testAccess = false;
let userAccounts: UserAccountSummary[] = [];
let membership: MemberSubscriptionSummary | null = null;
let memberTools: MemberToolItem[] = DEFAULT_MEMBER_TOOLS;
const justWelcomed = new URLSearchParams(window.location.search).get("welcome") === "1";
let stats: UserStats = {
  total_interactions: 0,
  total_prompts: 0,
  total_chats: 0,
  completed_prompts: 0,
  active_prompts: 0,
  failed_prompts: 0,
  components_touched: 0,
  first_activity_at: "",
  last_activity_at: "",
};
let components: UserComponentSummary[] = [];
let interactions: UserHistoryEntry[] = [];
let filterKind: "all" | "render" | "chat" = "all";
let filterScene = "";
let filterQuery = "";
let saving = false;
let saveMessage = "";
let saveStatus: "idle" | "ok" | "err" = "idle";

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] ?? ch));
}

function initialsFor(name: string, email: string): string {
  const source = (name || email.split("@")[0] || "U").trim();
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

function formatDateTime(iso: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function componentKeyOf(sceneId: string, blend: string): string {
  const s = sceneId.trim().toLowerCase();
  if (s) return s;
  const b = blend.split(/[\\/]/).pop()?.trim().toLowerCase() || "";
  return b || "general";
}

function componentDisplayName(sceneId: string, blend: string): string {
  const base = blend.split(/[\\/]/).pop()?.trim();
  return base || sceneId || "General";
}

function componentHref(sceneId: string): string {
  return sceneId ? `/render/#scene=${encodeURIComponent(sceneId)}` : "/render/";
}

function formatEntryLocation(entry: UserHistoryEntry): string {
  return [entry.city, entry.region, entry.country].filter(Boolean).join(", ");
}

function filteredInteractions(): UserHistoryEntry[] {
  const q = filterQuery.trim().toLowerCase();
  return interactions.filter((entry) => {
    if (filterKind === "render" && entry.kind !== "render") return false;
    if (filterKind === "chat" && entry.kind !== "chat") return false;
    if (filterScene) {
      const key = componentKeyOf(entry.scene_id, entry.blend);
      if (
        entry.scene_id.toLowerCase() !== filterScene &&
        entry.blend.toLowerCase() !== filterScene &&
        key !== filterScene
      ) {
        return false;
      }
    }
    if (q) {
      const hay = [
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
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function modelLabel(id: string): string {
  const found = RENDER_MODELS.find((m) => m.id === id.trim().toLowerCase());
  return found?.label || id || "";
}

function renderEffortOptions(modelId: string, selected: RenderEffort): string {
  const opt = getRenderModelOption(modelId) ?? RENDER_MODELS[0];
  const validEffort = opt.efforts.includes(selected) ? selected : opt.defaultEffort;
  return opt.efforts
    .map(
      (effort) =>
        `<option value="${esc(effort)}" ${effort === validEffort ? "selected" : ""}>${esc(EFFORT_LABELS[effort])}</option>`,
    )
    .join("");
}

function renderHistoryFeedHtml(): string {
  const list = filteredInteractions();
  if (list.length === 0) {
    return `
      <div class="empty-state">
        <p>${interactions.length === 0 ? "No prompts or component chats recorded yet." : "No interactions match the current filter."}</p>
        <a class="top-action-btn primary" href="/render/">Open Render Studio</a>
      </div>
    `;
  }
  return list
    .map((entry) => {
      const isChat = entry.kind === "chat";
      const status = (entry.status || (isChat ? "posted" : "submitted")).toLowerCase();
      const compName = componentDisplayName(entry.scene_id, entry.blend);
      const loc = formatEntryLocation(entry);
      return `
        <article class="history-card" data-kind="${esc(entry.kind)}">
          <div class="history-card-top">
            <div class="history-tags">
              <span class="tag ${isChat ? "kind-chat" : "kind-render"}">${isChat ? "Chat" : "Prompt"}</span>
              <span class="tag status-${esc(status)}">${esc(status)}</span>
              ${!isChat && entry.model ? `<span class="tag">${esc(modelLabel(entry.model))}</span>` : ""}
              ${!isChat && entry.effort ? `<span class="tag">${esc(entry.effort)}</span>` : ""}
              <a class="component-pill" href="${esc(componentHref(entry.scene_id))}">${esc(compName)} ↗</a>
            </div>
            <div class="history-meta">
              ${loc ? `<span>${esc(loc)}</span>` : ""}
              <span>${esc(formatDateTime(entry.created_at))}</span>
            </div>
          </div>
          <p class="history-prompt">${esc(entry.prompt)}</p>
          ${entry.error ? `<div class="history-error">${esc(entry.error)}</div>` : ""}
          ${
            entry.response_text
              ? `<details class="history-output"><summary>Response output</summary><pre>${esc(entry.response_text)}</pre></details>`
              : ""
          }
        </article>
      `;
    })
    .join("");
}

function updateHistoryFeedOnly(): void {
  const feedEl = document.getElementById("history-feed");
  if (feedEl) feedEl.innerHTML = renderHistoryFeedHtml();

  const chipWrap = document.getElementById("history-filter-chip");
  if (chipWrap) {
    if (filterScene) {
      const comp = components.find(
        (c) => componentKeyOf(c.scene_id, c.blend) === filterScene || c.scene_id.toLowerCase() === filterScene,
      );
      const label = comp ? componentDisplayName(comp.scene_id, comp.blend) : filterScene;
      chipWrap.innerHTML = `<span class="active-filter-chip"><span>${esc(label)}</span><button type="button" id="clear-scene-filter" aria-label="Clear component filter">×</button></span>`;
      document.getElementById("clear-scene-filter")?.addEventListener("click", () => {
        filterScene = "";
        updateComponentButtons();
        updateHistoryFeedOnly();
      });
    } else {
      chipWrap.innerHTML = "";
    }
  }
}

function updateComponentButtons(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-comp-filter]").forEach((btn) => {
    const key = btn.dataset.compFilter || "";
    btn.classList.toggle("active", key === filterScene);
  });
}

function formatDateOnly(iso: string): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

function renderMembershipBannerHtml(): string {
  const welcomeHtml = justWelcomed
    ? `<div class="welcome-banner" role="status">
         <strong>Welcome to Build Robots.</strong> Your $1,000 annual membership is active${
           membership?.expires_at_iso ? ` through ${esc(formatDateOnly(membership.expires_at_iso))}` : " for 1 year"
         }. All shared databases and tools below are marked Coming soon as we onboard founding members.
       </div>`
    : "";

  if (membership) {
    if (membership.active) {
      return `${welcomeHtml}
        <section class="membership-card active" aria-label="Membership status">
          <div class="membership-card-main">
            <div class="membership-pill-row">
              <span class="membership-status-pill active">Active · 1-Year Membership</span>
              <span class="membership-price-pill">$${Math.round(membership.amount_cents / 100).toLocaleString()} / year</span>
            </div>
            <h2>Build Robots Trade Group &amp; Shared Database Access</h2>
            <p class="membership-dates">
              Active since <strong>${esc(formatDateOnly(membership.started_at_iso))}</strong> ·
              Access valid through <strong>${esc(formatDateOnly(membership.expires_at_iso))}</strong>
              (${membership.days_remaining} day${membership.days_remaining === 1 ? "" : "s"} remaining)
            </p>
          </div>
        </section>`;
    }
    return `${welcomeHtml}
      <section class="membership-card expired" aria-label="Membership status">
        <div class="membership-card-main">
          <div class="membership-pill-row">
            <span class="membership-status-pill expired">Membership Expired</span>
          </div>
          <h2>Your 1-year Build Robots membership has ended</h2>
          <p class="membership-dates">
            Expired on <strong>${esc(formatDateOnly(membership.expires_at_iso))}</strong>. Renew to restore 1 year of account and database access.
          </p>
        </div>
        <a class="top-action-btn primary" href="${esc(membership.checkout_url || "/checkout")}">Renew for $1,000 (1 Year)</a>
      </section>`;
  }

  return welcomeHtml;
}

function renderToolsCatalogHtml(): string {
  const items = memberTools.length > 0 ? memberTools : DEFAULT_MEMBER_TOOLS;
  return `
    <section class="tools-catalog-section" aria-label="Tools and shared databases">
      <div class="tools-catalog-header">
        <div>
          <h2>Tools &amp; Shared Databases</h2>
          <p class="tools-catalog-sub">Included with your 1-year Build Robots membership. Workspaces unlock here as each database opens to founding members.</p>
        </div>
        <span class="tools-count-badge">${items.length} workspaces · Coming soon</span>
      </div>
      <div class="tools-grid" id="member-tools-grid">
        ${items
          .map(
            (tool) => `
              <article class="tool-card" data-tool-slug="${esc(tool.slug)}">
                <div class="tool-card-top">
                  <span class="tool-category">${esc(tool.category)}</span>
                  <span class="tool-status-badge">Coming soon</span>
                </div>
                <h3>${esc(tool.label)}</h3>
                <p>${esc(tool.description)}</p>
              </article>
            `,
          )
          .join("")}
      </div>
    </section>
  `;
}

function renderApp(): void {
  if (!root) return;
  if (!profile) {
    root.innerHTML = `<div class="loading-screen">Loading user profile…</div>`;
    return;
  }

  const displayName = profile.display_name || profile.email.split("@")[0] || profile.email;
  const subParts = [profile.email, profile.last_location || ""].filter(Boolean);
  const showStudioTools = isSuperuser || hasStudioAccess;

  root.innerHTML = `
    <div class="user-shell">
      <header class="user-topbar">
        <div class="user-identity-block">
          <div class="user-avatar" aria-hidden="true">${esc(initialsFor(profile.display_name, profile.email))}</div>
          <div class="user-title-wrap">
            <div class="user-title-row">
              <h1 class="user-title" id="user-header-name">${esc(displayName)}</h1>
              ${profile.role ? `<span class="user-badge">${esc(profile.role)}</span>` : ""}
              ${membership?.active ? `<span class="user-badge editor">Annual Member</span>` : ""}
              ${isSuperuser ? `<span class="user-badge editor">Superuser</span>` : canEditSite ? `<span class="user-badge editor">Site Editor</span>` : ""}
            </div>
            <p class="user-sub">${esc(subParts.join(" · "))}</p>
            ${
              userAccounts.length > 0 || isSuperuser || testAccess
                ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">
                    ${isSuperuser ? `<a class="component-pill" href="/buildrobots/admin">Superuser Admin ↗</a><a class="component-pill" href="/buildrobots/code">Code Portal ↗</a><a class="component-pill" href="/buildrobots/deployments">Deployments ↗</a>` : ""}
                    ${testAccess || isSuperuser ? `<a class="component-pill" href="https://test.buildrobots.us/">Test Workbench ↗</a>` : ""}
                    ${userAccounts
                      .map(
                        (a) =>
                          `<a class="component-pill" href="/${esc(a.slug)}/">${esc(a.label)} (${esc(a.role)}) ↗</a>${
                            a.can_admin ? `<a class="component-pill" href="/${esc(a.slug)}/admin">${esc(a.slug)} Admin ↗</a>` : ""
                          }`,
                      )
                      .join("")}
                  </div>`
                : ""
            }
          </div>
        </div>
        <div class="user-topbar-right">
          ${
            showStudioTools
              ? `<div class="user-stats-strip" aria-label="User activity summary">
                  <div class="stat-cell"><span class="stat-val">${stats.total_interactions}</span><span class="stat-lbl">Total</span></div>
                  <div class="stat-cell"><span class="stat-val">${stats.total_prompts}</span><span class="stat-lbl">Prompts</span></div>
                  <div class="stat-cell"><span class="stat-val">${stats.total_chats}</span><span class="stat-lbl">Chats</span></div>
                  <div class="stat-cell"><span class="stat-val">${stats.components_touched}</span><span class="stat-lbl">Components</span></div>
                  <div class="stat-cell"><span class="stat-val">${profile.login_count}</span><span class="stat-lbl">Logins</span></div>
                </div>
                <a class="top-action-btn primary" href="/render/">Render Studio</a>`
              : `<div class="user-stats-strip" aria-label="Membership summary">
                  <div class="stat-cell"><span class="stat-val">${membership?.active ? String(membership.days_remaining) : "0"}</span><span class="stat-lbl">Days Left</span></div>
                  <div class="stat-cell"><span class="stat-val">${memberTools.length}</span><span class="stat-lbl">Workspaces</span></div>
                </div>`
          }
          <a class="top-action-btn" href="/">Home</a>
          <a class="top-action-btn" href="/auth/logout">Sign out</a>
        </div>
      </header>

      <main class="user-workspace">
        <aside class="user-sidebar">
          <section class="pane-section" aria-label="User settings">
            <div class="pane-heading">
              <h2>Account Settings</h2>
              <span class="pane-meta">Saved in Cloudflare D1</span>
            </div>
            <form id="user-settings-form" class="settings-form">
              <div class="field">
                <label for="user-display-name">Display name</label>
                <input id="user-display-name" name="display_name" type="text" maxlength="80" placeholder="Your name or company" value="${esc(profile.display_name)}" />
              </div>
              <div class="field">
                <label for="user-role">Role / team</label>
                <input id="user-role" name="role" type="text" maxlength="80" placeholder="e.g. Manufacturer, Integrator, Policy" value="${esc(profile.role)}" />
              </div>
              <div class="field">
                <label for="user-bio">What you are building / contributing</label>
                <textarea id="user-bio" name="bio" maxlength="400" placeholder="Components, tooling, workcells, standards, or workforce focus...">${esc(profile.bio)}</textarea>
              </div>
              ${
                showStudioTools
                  ? `<div class="field-row">
                      <div class="field">
                        <label for="user-default-model">Default model</label>
                        <select id="user-default-model" name="default_model">
                          ${RENDER_MODELS.map(
                            (m) => `<option value="${esc(m.id)}" ${m.id === profile!.default_model ? "selected" : ""}>${esc(m.label)}</option>`,
                          ).join("")}
                        </select>
                      </div>
                      <div class="field">
                        <label for="user-default-effort">Default effort</label>
                        <select id="user-default-effort" name="default_effort">
                          ${renderEffortOptions(profile.default_model, profile.default_effort)}
                        </select>
                      </div>
                    </div>
                    <label class="toggle-field" for="user-gallery-loop">
                      <span>Auto-loop all videos in /render/ gallery</span>
                      <input id="user-gallery-loop" name="gallery_loop_all" type="checkbox" ${profile.gallery_loop_all ? "checked" : ""} />
                    </label>`
                  : ""
              }
              <div class="settings-actions">
                <button type="submit" id="save-settings-btn" class="save-btn" ${saving ? "disabled" : ""}>${saving ? "Saving…" : "Save settings"}</button>
                <span id="save-status" class="save-status ${saveStatus === "ok" ? "ok" : saveStatus === "err" ? "err" : ""}" role="status" aria-live="polite">${esc(saveMessage)}</span>
              </div>
            </form>
          </section>

          ${
            showStudioTools
              ? `<section class="pane-section" aria-label="Components interacted with">
                  <div class="pane-heading">
                    <h2>Components</h2>
                    <span class="pane-meta">${components.length} active</span>
                  </div>
                  <div class="component-list">
                    <div class="component-row">
                      <button type="button" class="component-filter-btn ${filterScene === "" ? "active" : ""}" data-comp-filter="">
                        <span class="component-name">All components</span>
                        <span class="component-counts">${stats.total_interactions}</span>
                      </button>
                    </div>
                    ${components
                      .map((comp) => {
                        const key = componentKeyOf(comp.scene_id, comp.blend);
                        const name = componentDisplayName(comp.scene_id, comp.blend);
                        const counts = [
                          comp.prompts ? `${comp.prompts}p` : "",
                          comp.chats ? `${comp.chats}c` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ");
                        return `
                          <div class="component-row">
                            <button type="button" class="component-filter-btn ${filterScene === key ? "active" : ""}" data-comp-filter="${esc(key)}">
                              <span class="component-name">${esc(name)}</span>
                              <span class="component-counts">${esc(counts || String(comp.total))}</span>
                            </button>
                            <a class="component-open-link" href="${esc(componentHref(comp.scene_id))}" title="Open ${esc(name)} in Render Studio" aria-label="Open ${esc(name)}">↗</a>
                          </div>
                        `;
                      })
                      .join("")}
                  </div>
                </section>`
              : ""
          }
        </aside>

        <section class="user-history-pane" aria-label="Account workspaces and history">
          <div class="member-dashboard-body">
            ${renderMembershipBannerHtml()}
            ${renderToolsCatalogHtml()}
          </div>
          ${
            showStudioTools
              ? `<div class="history-toolbar">
                  <div class="history-tabs" role="tablist" aria-label="Filter history by type">
                    <button type="button" class="tab-btn ${filterKind === "all" ? "active" : ""}" data-kind-tab="all">All (${stats.total_interactions})</button>
                    <button type="button" class="tab-btn ${filterKind === "render" ? "active" : ""}" data-kind-tab="render">Prompts (${stats.total_prompts})</button>
                    <button type="button" class="tab-btn ${filterKind === "chat" ? "active" : ""}" data-kind-tab="chat">Chats (${stats.total_chats})</button>
                  </div>
                  <div class="history-controls">
                    <div id="history-filter-chip"></div>
                    <input id="history-search" class="history-search" type="search" placeholder="Search prompts, responses, or components…" value="${esc(filterQuery)}" aria-label="Search interaction history" />
                    <button type="button" id="history-refresh" class="top-action-btn">Refresh</button>
                  </div>
                </div>
                <div id="history-feed" class="history-feed">
                  ${renderHistoryFeedHtml()}
                </div>`
              : ""
          }
        </section>
      </main>
    </div>
  `;

  bindEvents();
  if (showStudioTools) {
    updateHistoryFeedOnly();
  }
}

function bindEvents(): void {
  const modelSel = document.getElementById("user-default-model") as HTMLSelectElement | null;
  const effortSel = document.getElementById("user-default-effort") as HTMLSelectElement | null;
  if (modelSel && effortSel) {
    modelSel.addEventListener("change", () => {
      const opt = getRenderModelOption(modelSel.value) ?? RENDER_MODELS[0];
      const current = effortSel.value as RenderEffort;
      const nextEffort = opt.efforts.includes(current) ? current : opt.defaultEffort;
      effortSel.innerHTML = renderEffortOptions(opt.id, nextEffort);
    });
  }

  const form = document.getElementById("user-settings-form") as HTMLFormElement | null;
  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (saving) return;
      saving = true;
      saveStatus = "idle";
      saveMessage = "Saving…";
      const btn = document.getElementById("save-settings-btn") as HTMLButtonElement | null;
      const statusEl = document.getElementById("save-status");
      if (btn) {
        btn.disabled = true;
        btn.textContent = "Saving…";
      }
      if (statusEl) {
        statusEl.className = "save-status";
        statusEl.textContent = "Saving…";
      }

      const displayName = ((document.getElementById("user-display-name") as HTMLInputElement | null)?.value || "").trim();
      const role = ((document.getElementById("user-role") as HTMLInputElement | null)?.value || "").trim();
      const bio = ((document.getElementById("user-bio") as HTMLTextAreaElement | null)?.value || "").trim();
      const defaultModel = (document.getElementById("user-default-model") as HTMLSelectElement | null)?.value || profile?.default_model || RENDER_MODELS[0].id;
      const defaultEffort = ((document.getElementById("user-default-effort") as HTMLSelectElement | null)?.value || profile?.default_effort || "high") as RenderEffort;
      const galleryLoopEl = document.getElementById("user-gallery-loop") as HTMLInputElement | null;
      const galleryLoopAll = galleryLoopEl ? Boolean(galleryLoopEl.checked) : Boolean(profile?.gallery_loop_all);

      try {
        const res = await fetch("/api/user/profile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            display_name: displayName,
            role,
            bio,
            default_model: defaultModel,
            default_effort: defaultEffort,
            gallery_loop_all: galleryLoopAll,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; profile?: UserProfile; error?: string };
        if (!res.ok || !data.profile) {
          throw new Error(data.error || `Save failed (${res.status})`);
        }
        profile = data.profile;
        saveStatus = "ok";
        saveMessage = "Saved";
      } catch (err) {
        saveStatus = "err";
        saveMessage = err instanceof Error ? err.message : "Failed to save";
      } finally {
        saving = false;
        renderApp();
      }
    });
  }

  document.querySelectorAll<HTMLButtonElement>("[data-comp-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      filterScene = btn.dataset.compFilter || "";
      updateComponentButtons();
      updateHistoryFeedOnly();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-kind-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.kindTab as "all" | "render" | "chat";
      filterKind = next || "all";
      document.querySelectorAll<HTMLButtonElement>("[data-kind-tab]").forEach((t) => {
        t.classList.toggle("active", t.dataset.kindTab === filterKind);
      });
      updateHistoryFeedOnly();
    });
  });

  const searchInput = document.getElementById("history-search") as HTMLInputElement | null;
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      filterQuery = searchInput.value;
      updateHistoryFeedOnly();
    });
  }

  document.getElementById("history-refresh")?.addEventListener("click", () => {
    void loadUserData();
  });
}

async function loadUserData(): Promise<void> {
  const [profileRes, historyRes] = await Promise.all([
    fetch("/api/user/profile", { cache: "no-store" }),
    fetch("/api/user/history?limit=200", { cache: "no-store" }),
  ]);

  if (profileRes.status === 401 || historyRes.status === 401) {
    window.location.href = "/login?next=%2Fuser%2F";
    return;
  }

  if (profileRes.ok) {
    const pData = (await profileRes.json()) as {
      profile: UserProfile;
      stats?: UserStats;
      can_edit_site?: boolean;
      is_superuser?: boolean;
      has_studio_access?: boolean;
      test_access?: boolean;
      accounts?: UserAccountSummary[];
      membership?: MemberSubscriptionSummary | null;
      member_tools?: MemberToolItem[];
    };
    profile = pData.profile;
    canEditSite = Boolean(pData.can_edit_site);
    isSuperuser = Boolean(pData.is_superuser);
    hasStudioAccess = Boolean(pData.has_studio_access);
    testAccess = Boolean(pData.test_access);
    userAccounts = Array.isArray(pData.accounts) ? pData.accounts : [];
    membership = pData.membership ?? null;
    if (Array.isArray(pData.member_tools) && pData.member_tools.length > 0) {
      memberTools = pData.member_tools;
    }
    if (pData.stats) stats = pData.stats;
  }

  if (historyRes.ok) {
    const hData = (await historyRes.json()) as {
      stats: UserStats;
      components: UserComponentSummary[];
      interactions: UserHistoryEntry[];
    };
    stats = hData.stats;
    components = hData.components || [];
    interactions = hData.interactions || [];
  }

  renderApp();
}

setupSiteMenu();
renderApp();
void loadUserData();
