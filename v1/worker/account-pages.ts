import {
  buildLoginRedirectUrl,
  isMagicLinkEnabledForHost,
  sendInviteMagicLink,
} from "./auth.ts";
import {
  ACCOUNT_ROLES,
  SITE_PERMISSION_PAGES,
  SUPERUSER_ACCOUNT,
  createTopLevelAccount,
  ensureAccountTables,
  getAccount,
  getAccountMember,
  getOwnerEmail,
  isAccountAdmin,
  isSiteSuperuser,
  isValidAccountSlug,
  listAccounts,
  listCliDevices,
  listUserAccountMemberships,
  loadAccountOverview,
  normalizeEmail,
  removeAccountMember,
  revokeCliDevice,
  setAccountMemberGroups,
  setAccountMemberToolPermission,
  upsertAccountAccessGroup,
  upsertAccountMember,
} from "./accounts.ts";
import { authenticateCliOrSession, type CliAuthEnv } from "./cli-auth.ts";

const PAGE_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function secHeaders(contentType: string): Headers {
  const h = new Headers();
  h.set("Content-Type", contentType);
  h.set("Content-Security-Policy", PAGE_CSP);
  h.set("Cache-Control", "private, no-store");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("X-Robots-Tag", "noindex, nofollow");
  h.set("Referrer-Policy", "strict-origin-when-cross-origin");
  return h;
}

function jsonResp(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: secHeaders("application/json; charset=utf-8"),
  });
}

function htmlResp(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: secHeaders("text/html; charset=utf-8"),
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isLoopback(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

function redirectToLogin(url: URL): Response {
  const h = secHeaders("text/plain; charset=utf-8");
  h.set("Location", buildLoginRedirectUrl(url));
  return new Response(null, { status: 302, headers: h });
}

function renderForbiddenHtml(opts: { email: string; message: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>Access Restricted · Build Robots</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:20px;background:#080a0d;color:#f3f5f8;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    .card{max-width:480px;width:100%;background:#101318;border:1px solid #262f3e;padding:24px}
    h1{margin:0 0 10px;font:700 15px/1.3 ui-monospace,monospace;text-transform:uppercase;letter-spacing:.08em}
    p{margin:0 0 16px;color:#b4bcc8;font-size:14px;line-height:1.5}
    .row{display:flex;gap:8px;flex-wrap:wrap}
    a{display:inline-flex;align-items:center;min-height:40px;padding:0 14px;background:#171c24;color:#f3f5f8;text-decoration:none;font:600 12px/1 ui-monospace,monospace;text-transform:uppercase;letter-spacing:.06em;border:1px solid #2b3545}
    a.primary{background:#f3f5f8;color:#080a0d;border-color:#f3f5f8}
  </style>
</head>
<body>
  <main class="card">
    <h1>Access Restricted</h1>
    <p>${escapeHtml(opts.message)}</p>
    <p style="font-size:12px;color:#7e8795">Signed in as <strong>${escapeHtml(opts.email)}</strong></p>
    <div class="row">
      <a class="primary" href="/user/">My Account</a>
      <a href="/">Home</a>
      <a href="/auth/logout">Sign out</a>
    </div>
  </main>
</body>
</html>`;
}

const SHARED_ADMIN_CSS = `
  :root{color-scheme:dark;--bg:#080a0d;--panel:#101318;--panel2:#0c0f14;--fg:#f3f5f8;--muted:#939aa5;--line:#232b38;--hi:#ffffff;--ok:#59d494;--err:#ff6b78;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
  body{padding:max(16px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(28px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
  .wrap{max-width:1180px;margin:0 auto;display:grid;gap:16px}
  .topbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;background:var(--panel);border:1px solid var(--line)}
  .brand{font:700 14px/1.2 var(--mono);text-transform:uppercase;letter-spacing:.09em}
  .sub{color:var(--muted);font-size:12px;margin-top:2px}
  .nav{display:flex;flex-wrap:wrap;gap:8px}
  .nav a,.btn{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 12px;background:#161b23;color:var(--fg);text-decoration:none;border:1px solid #2b3545;font:600 11px/1 var(--mono);text-transform:uppercase;letter-spacing:.06em;cursor:pointer}
  .btn.primary,.nav a.primary{background:var(--fg);color:var(--bg);border-color:var(--fg)}
  .btn.danger{border-color:#6e2a33;color:#ffb4bc;background:#221115}
  .btn:disabled{opacity:.5;cursor:not-allowed}
  .card{background:var(--panel);border:1px solid var(--line)}
  .card-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--line);background:var(--panel2)}
  .card-head h2{margin:0;font:700 12px/1.2 var(--mono);text-transform:uppercase;letter-spacing:.08em}
  .card-body{padding:16px;display:grid;gap:14px}
  .grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
  .field{display:grid;gap:5px}
  .field label{font:600 11px/1 var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
  input,select{width:100%;min-height:44px;padding:8px 10px;background:#080a0d;color:var(--fg);border:1px solid #2f3a4d;font:16px/1.3 inherit}
  .tools-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px}
  .tool-chip{display:flex;align-items:center;gap:8px;min-height:42px;padding:8px 10px;background:#0b0e13;border:1px solid var(--line);cursor:pointer;font-size:13px}
  .tool-chip input{width:18px;height:18px;min-height:18px;margin:0}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{text-align:left;padding:10px 8px;border-bottom:1px solid #1b222e;vertical-align:top}
  th{font:700 11px/1.2 var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
  .badge{display:inline-block;padding:2px 6px;border:1px solid #354155;font:700 10px/1.2 var(--mono);text-transform:uppercase;letter-spacing:.05em}
  .badge.ok{border-color:#2d6e4c;color:var(--ok)}
  .badge.err{border-color:#782f39;color:var(--err)}
  .matrix-cell{display:inline-flex;align-items:center;gap:4px;margin:2px 4px 2px 0}
  .pill-btn{min-height:32px;padding:4px 8px;border:1px solid #2b3545;background:#0c1016;color:#9ea7b4;font:600 11px/1 var(--mono);cursor:pointer}
  .pill-btn.on{background:#122b1e;border-color:#2e7d52;color:#b8f5d3}
  .status{min-height:20px;font:12px/1.4 var(--mono);color:var(--ok)}
  .status.err{color:var(--err)}
  @media (max-width:760px){
    table,thead,tbody,th,td,tr{display:block;width:100%}
    thead{display:none}
    tr{border:1px solid var(--line);background:#0c0f14;padding:10px;margin-bottom:10px}
    td{border:0;padding:4px 0}
    td::before{content:attr(data-label) " ";display:block;font:700 10px/1.2 var(--mono);text-transform:uppercase;color:var(--muted);margin-bottom:2px}
  }
`;

function renderSuperuserAdminHtml(opts: {
  actor: string;
  ownerEmail: string;
  accounts: Awaited<ReturnType<typeof listAccounts>>;
  superOverview: NonNullable<Awaited<ReturnType<typeof loadAccountOverview>>>;
  allDevices: Awaited<ReturnType<typeof listCliDevices>>;
}): string {
  const accountRows = opts.accounts
    .map(
      (a) => `<tr>
        <td data-label="Account"><strong><a href="/${escapeHtml(a.slug)}/" style="color:#fff">${escapeHtml(a.slug)}</a></strong>${a.is_superuser ? ' <span class="badge ok">SUPERUSER</span>' : ""}<div class="sub">${escapeHtml(a.label)}</div></td>
        <td data-label="Owner">${escapeHtml(a.owner_email)}</td>
        <td data-label="Admins">${escapeHtml(a.admin_emails.join(", ") || "—")}</td>
        <td data-label="Members">${a.member_count}</td>
        <td data-label="Links"><a class="btn" href="/${escapeHtml(a.slug)}/admin">Manage Admin</a></td>
      </tr>`,
    )
    .join("");

  const teamRows = opts.superOverview.members
    .map((m) => {
      const isPrimaryOwner = m.email === opts.ownerEmail;
      return `<tr>
        <td data-label="Email"><strong>${escapeHtml(m.email)}</strong>${isPrimaryOwner ? ' <span class="badge ok">OWNER (PINNED)</span>' : ""}</td>
        <td data-label="Role">${escapeHtml(m.role)}</td>
        <td data-label="test.buildrobots.us">${m.test_access || isPrimaryOwner ? '<span class="badge ok">ENABLED</span>' : '<span class="badge">OFF</span>'}</td>
        <td data-label="Status">${escapeHtml(m.status)}</td>
        <td data-label="Actions">
          ${
            isPrimaryOwner
              ? '<span class="sub">Permanent site owner</span>'
              : `<button class="btn" data-toggle-test="${escapeHtml(m.email)}" data-next-test="${m.test_access ? "0" : "1"}">${m.test_access ? "Revoke Test" : "Grant Test"}</button>
                 <button class="btn danger" data-remove-super="${escapeHtml(m.email)}">Remove</button>`
          }
        </td>
      </tr>`;
    })
    .join("");

  const deviceRows = opts.allDevices.length
    ? opts.allDevices
        .map(
          (d) => `<tr>
            <td data-label="Prefix"><code>${escapeHtml(d.prefix)}</code></td>
            <td data-label="Email">${escapeHtml(d.email)}</td>
            <td data-label="Account">${escapeHtml(d.account_slug)}</td>
            <td data-label="Role">${escapeHtml(d.role)}</td>
            <td data-label="Device">${escapeHtml(d.device_name)}</td>
            <td data-label="Action"><button class="btn danger" data-revoke-device="${escapeHtml(d.device_id)}">Revoke</button></td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="6" class="sub">No active CLI devices yet. Run <code>./buildrobots.sh auth login ${escapeHtml(opts.ownerEmail)}</code>.</td></tr>`;

  const toolCheckboxes = SITE_PERMISSION_PAGES.map(
    (p) =>
      `<label class="tool-chip"><input type="checkbox" name="default_tools" value="${escapeHtml(p.slug)}" checked /> <span>${escapeHtml(p.label)}</span></label>`,
  ).join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>buildrobots / admin · Superuser Console</title>
  <style>${SHARED_ADMIN_CSS}</style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div>
        <div class="brand">buildrobots / admin — Site Superuser Console</div>
        <div class="sub">Signed in as ${escapeHtml(opts.actor)} · Owner pinned: ${escapeHtml(opts.ownerEmail)}</div>
      </div>
      <nav class="nav">
        <a class="primary" href="https://test.buildrobots.us/">Test Workbench</a>
        <a href="/buildrobots/code">Code Portal</a>
        <a href="/buildrobots/deployments">Deployments</a>
        <a href="/buildrobots/logs">Logs</a>
        <a href="/admin/">Permissions DB</a>
        <a href="/user/">My Account</a>
        <a href="/">Home</a>
      </nav>
    </header>

    <div id="status" class="status" role="status"></div>

    <section class="card">
      <div class="card-head">
        <h2>Create Top-Level Account &amp; Grant Account Admin</h2>
        <span class="sub">Superuser-only: top-level accounts get /&lt;slug&gt;/ and /&lt;slug&gt;/admin</span>
      </div>
      <div class="card-body">
        <form id="create-account-form" class="grid2">
          <div class="field"><label for="acc-slug">Account Slug (URL)</label><input id="acc-slug" name="slug" placeholder="e.g. acme-robotics" required /></div>
          <div class="field"><label for="acc-label">Display Name</label><input id="acc-label" name="label" placeholder="e.g. Acme Robotics" /></div>
          <div class="field"><label for="acc-admin">Initial Account Admin Email</label><input id="acc-admin" name="admin_email" type="email" placeholder="founder@acme.com" required /></div>
          <div class="field"><label for="acc-note">Note</label><input id="acc-note" name="note" placeholder="Optional note" /></div>
          <div style="grid-column:1/-1">
            <div class="sub" style="margin-bottom:6px">Initial tools enabled for this account's default Team group:</div>
            <div class="tools-grid">${toolCheckboxes}</div>
          </div>
          <div style="grid-column:1/-1;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px"><input type="checkbox" name="send_email" checked style="width:18px;height:18px;min-height:18px" /> Email sign-in link to initial admin</label>
            <button class="btn primary" type="submit">Create Top-Level Account</button>
          </div>
        </form>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>All Top-Level Accounts (${opts.accounts.length})</h2></div>
      <div class="card-body">
        <table>
          <thead><tr><th>Account</th><th>Owner</th><th>Admins</th><th>Members</th><th>Manage</th></tr></thead>
          <tbody>${accountRows}</tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>Superuser Account Team (buildrobots) &amp; test.buildrobots.us Access</h2></div>
      <div class="card-body">
        <form id="super-member-form" class="grid2">
          <div class="field"><label for="sm-email">Email</label><input id="sm-email" name="email" type="email" placeholder="teammate@advancedmetalresearch.com" required /></div>
          <div class="field"><label for="sm-role">Role</label>
            <select id="sm-role" name="role">
              ${ACCOUNT_ROLES.map((r) => `<option value="${r}">${r}</option>`).join("")}
            </select>
          </div>
          <div style="display:flex;align-items:end;gap:10px;flex-wrap:wrap">
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px"><input type="checkbox" name="test_access" checked style="width:18px;height:18px;min-height:18px" /> test.buildrobots.us access</label>
            <button class="btn primary" type="submit">Save Superuser Member</button>
          </div>
        </form>
        <table>
          <thead><tr><th>Email</th><th>Role</th><th>test.buildrobots.us</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${teamRows}</tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>Active CLI Devices (${opts.allDevices.length})</h2></div>
      <div class="card-body">
        <table>
          <thead><tr><th>Prefix</th><th>Email</th><th>Account</th><th>Role</th><th>Device</th><th>Action</th></tr></thead>
          <tbody>${deviceRows}</tbody>
        </table>
      </div>
    </section>
  </div>

  <script>
    const statusEl = document.getElementById("status");
    function setStatus(msg, isErr) {
      statusEl.textContent = msg;
      statusEl.className = isErr ? "status err" : "status";
    }
    async function postJson(url, body) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.error || ("HTTP " + res.status));
      return data;
    }
    document.getElementById("create-account-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const tools = fd.getAll("default_tools").map(String);
      try {
        setStatus("Creating account...");
        await postJson("/api/accounts", {
          slug: String(fd.get("slug") || ""),
          label: String(fd.get("label") || ""),
          admin_email: String(fd.get("admin_email") || ""),
          note: String(fd.get("note") || ""),
          default_tools: tools,
          send_email: fd.get("send_email") !== null,
        });
        location.reload();
      } catch (err) {
        setStatus(err.message, true);
      }
    });
    document.getElementById("super-member-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      try {
        setStatus("Saving superuser team member...");
        await postJson("/api/accounts/buildrobots/members", {
          email: String(fd.get("email") || ""),
          role: String(fd.get("role") || "editor"),
          test_access: fd.get("test_access") !== null,
        });
        location.reload();
      } catch (err) {
        setStatus(err.message, true);
      }
    });
    document.querySelectorAll("[data-toggle-test]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await postJson("/api/accounts/buildrobots/members", {
            email: btn.getAttribute("data-toggle-test"),
            test_access: btn.getAttribute("data-next-test") === "1",
          });
          location.reload();
        } catch (err) {
          setStatus(err.message, true);
        }
      });
    });
    document.querySelectorAll("[data-remove-super]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await postJson("/api/accounts/buildrobots/members/remove", {
            email: btn.getAttribute("data-remove-super"),
          });
          location.reload();
        } catch (err) {
          setStatus(err.message, true);
        }
      });
    });
    document.querySelectorAll("[data-revoke-device]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await postJson("/api/accounts/buildrobots/devices/revoke", {
            device_id: btn.getAttribute("data-revoke-device"),
          });
          location.reload();
        } catch (err) {
          setStatus(err.message, true);
        }
      });
    });
  </script>
</body>
</html>`;
}

function renderScopedAccountAdminHtml(opts: {
  actor: string;
  actorIsSuperuser: boolean;
  overview: NonNullable<Awaited<ReturnType<typeof loadAccountOverview>>>;
}): string {
  const slug = opts.overview.account.slug;
  const memberRows = opts.overview.members
    .map((m) => {
      const toolButtons = SITE_PERMISSION_PAGES.map((p) => {
        const enabled = Boolean(m.effective_pages[p.slug]);
        return `<span class="matrix-cell"><button type="button" class="pill-btn ${enabled ? "on" : ""}" data-tool-email="${escapeHtml(m.email)}" data-tool-slug="${escapeHtml(p.slug)}" data-tool-next="${enabled ? "0" : "1"}">${escapeHtml(p.label)}</button></span>`;
      }).join("");
      const canRemove = opts.actorIsSuperuser || m.email !== opts.overview.account.owner_email;
      return `<tr>
        <td data-label="Member"><strong>${escapeHtml(m.email)}</strong>${m.email === opts.overview.account.owner_email ? ' <span class="badge ok">ACCOUNT OWNER</span>' : ""}<div class="sub">Role: ${escapeHtml(m.role)} · ${escapeHtml(m.status)}</div></td>
        <td data-label="Tool Access (click to toggle)">${toolButtons}</td>
        <td data-label="Actions">${canRemove ? `<button class="btn danger" data-remove-member="${escapeHtml(m.email)}">Remove</button>` : '<span class="sub">Owner</span>'}</td>
      </tr>`;
    })
    .join("");

  const deviceRows = opts.overview.devices.length
    ? opts.overview.devices
        .map(
          (d) => `<tr>
            <td data-label="Prefix"><code>${escapeHtml(d.prefix)}</code></td>
            <td data-label="Email">${escapeHtml(d.email)}</td>
            <td data-label="Role">${escapeHtml(d.role)}</td>
            <td data-label="Device">${escapeHtml(d.device_name)}</td>
            <td data-label="Action"><button class="btn danger" data-revoke-device="${escapeHtml(d.device_id)}">Revoke</button></td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="5" class="sub">No active CLI devices for this account.</td></tr>`;

  const roleOptions = (opts.actorIsSuperuser ? ACCOUNT_ROLES : ACCOUNT_ROLES.filter((r) => r !== "admin"))
    .map((r) => `<option value="${r}">${r}</option>`)
    .join("");

  const toolCheckboxes = SITE_PERMISSION_PAGES.map(
    (p) =>
      `<label class="tool-chip"><input type="checkbox" name="tools" value="${escapeHtml(p.slug)}" ${p.slug === "render" || p.slug === "video" ? "checked" : ""} /> <span>${escapeHtml(p.label)}</span></label>`,
  ).join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>${escapeHtml(slug)} / admin · Build Robots</title>
  <style>${SHARED_ADMIN_CSS}</style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div>
        <div class="brand">${escapeHtml(slug)} / admin — ${escapeHtml(opts.overview.account.label)}</div>
        <div class="sub">Signed in as ${escapeHtml(opts.actor)} · Scoped account admin</div>
      </div>
      <nav class="nav">
        <a class="primary" href="/${escapeHtml(slug)}/">Account Hub</a>
        ${opts.actorIsSuperuser ? '<a href="/buildrobots/admin">Superuser Admin</a>' : ""}
        <a href="/user/">My Profile</a>
        <a href="/">Home</a>
      </nav>
    </header>

    <div id="status" class="status" role="status"></div>

    <section class="card">
      <div class="card-head">
        <h2>Invite Member &amp; Assign Tool Access</h2>
        <span class="sub">Choose which Build Robots tools this person can use</span>
      </div>
      <div class="card-body">
        <form id="invite-member-form" class="grid2">
          <div class="field"><label for="m-email">Member Email</label><input id="m-email" name="email" type="email" placeholder="engineer@company.com" required /></div>
          <div class="field"><label for="m-role">Role</label><select id="m-role" name="role">${roleOptions}</select></div>
          <div style="grid-column:1/-1">
            <div class="sub" style="margin-bottom:6px">Grant tools:</div>
            <div class="tools-grid">${toolCheckboxes}</div>
          </div>
          <div style="grid-column:1/-1;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px"><input type="checkbox" name="send_email" checked style="width:18px;height:18px;min-height:18px" /> Send magic-link invite email</label>
            <button class="btn primary" type="submit">Add Member &amp; Save Tools</button>
          </div>
        </form>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>Account Members &amp; Tool Permissions (${opts.overview.members.length})</h2></div>
      <div class="card-body">
        <table>
          <thead><tr><th>Member</th><th>Enabled Tools</th><th>Actions</th></tr></thead>
          <tbody>${memberRows}</tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>Account CLI Devices (${opts.overview.devices.length})</h2></div>
      <div class="card-body">
        <table>
          <thead><tr><th>Prefix</th><th>Email</th><th>Role</th><th>Device</th><th>Action</th></tr></thead>
          <tbody>${deviceRows}</tbody>
        </table>
      </div>
    </section>
  </div>

  <script>
    const SLUG = ${JSON.stringify(slug)};
    const statusEl = document.getElementById("status");
    function setStatus(msg, isErr) {
      statusEl.textContent = msg;
      statusEl.className = isErr ? "status err" : "status";
    }
    async function postJson(url, body) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.error || ("HTTP " + res.status));
      return data;
    }
    document.getElementById("invite-member-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      try {
        setStatus("Saving member...");
        await postJson("/api/accounts/" + encodeURIComponent(SLUG) + "/members", {
          email: String(fd.get("email") || ""),
          role: String(fd.get("role") || "viewer"),
          tools: fd.getAll("tools").map(String),
          send_email: fd.get("send_email") !== null,
        });
        location.reload();
      } catch (err) {
        setStatus(err.message, true);
      }
    });
    document.querySelectorAll("[data-tool-email]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          setStatus("Updating tool permission...");
          await postJson("/api/accounts/" + encodeURIComponent(SLUG) + "/tools", {
            email: btn.getAttribute("data-tool-email"),
            page: btn.getAttribute("data-tool-slug"),
            allowed: btn.getAttribute("data-tool-next") === "1",
          });
          location.reload();
        } catch (err) {
          setStatus(err.message, true);
        }
      });
    });
    document.querySelectorAll("[data-remove-member]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await postJson("/api/accounts/" + encodeURIComponent(SLUG) + "/members/remove", {
            email: btn.getAttribute("data-remove-member"),
          });
          location.reload();
        } catch (err) {
          setStatus(err.message, true);
        }
      });
    });
    document.querySelectorAll("[data-revoke-device]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await postJson("/api/accounts/" + encodeURIComponent(SLUG) + "/devices/revoke", {
            device_id: btn.getAttribute("data-revoke-device"),
          });
          location.reload();
        } catch (err) {
          setStatus(err.message, true);
        }
      });
    });
  </script>
</body>
</html>`;
}

function renderAccountHomeHtml(opts: {
  actor: string;
  account: NonNullable<Awaited<ReturnType<typeof getAccount>>>;
  role: string;
  canAdmin: boolean;
  isSuperuser: boolean;
  enabledTools: string[];
}): string {
  const enabledSet = new Set(opts.enabledTools);
  const cards = SITE_PERMISSION_PAGES.map((p) => {
    const allowed = opts.isSuperuser || enabledSet.has(p.slug);
    return `<div class="card">
      <div class="card-head">
        <h2>${escapeHtml(p.label)}</h2>
        <span class="badge ${allowed ? "ok" : ""}">${allowed ? "ENABLED" : "LOCKED"}</span>
      </div>
      <div class="card-body">
        <div class="sub">${escapeHtml(p.description)}</div>
        <div>${allowed ? `<a class="btn primary" href="${escapeHtml(p.href)}">Open ${escapeHtml(p.label)}</a>` : '<span class="sub">Ask your account admin to enable this tool.</span>'}</div>
      </div>
    </div>`;
  }).join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>${escapeHtml(opts.account.label)} · Build Robots</title>
  <style>${SHARED_ADMIN_CSS}</style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div>
        <div class="brand">${escapeHtml(opts.account.slug)} — ${escapeHtml(opts.account.label)}</div>
        <div class="sub">Signed in as ${escapeHtml(opts.actor)} · Role: ${escapeHtml(opts.role)}</div>
      </div>
      <nav class="nav">
        ${opts.canAdmin ? `<a class="primary" href="/${escapeHtml(opts.account.slug)}/admin">Account Admin</a>` : ""}
        ${opts.isSuperuser ? '<a href="/buildrobots/admin">Superuser Admin</a>' : ""}
        <a href="/user/">My Profile</a>
        <a href="/">Home</a>
        <a href="/auth/logout">Sign out</a>
      </nav>
    </header>
    <div class="grid2">${cards}</div>
  </div>
</body>
</html>`;
}

async function resolveActor(
  request: Request,
  env: CliAuthEnv,
): Promise<{ ok: true; email: string; isSuperuser: boolean; testAccess: boolean } | { ok: false; status: 401 | 403; error: string }> {
  const url = new URL(request.url);
  const auth = await authenticateCliOrSession(request, env);
  if (auth.ok) {
    return { ok: true, email: auth.email, isSuperuser: auth.isSuperuser, testAccess: auth.testAccess };
  }
  if (isLoopback(url.hostname) && !isMagicLinkEnabledForHost(env, url.hostname)) {
    const owner = getOwnerEmail(env);
    return { ok: true, email: owner, isSuperuser: true, testAccess: true };
  }
  return { ok: false, status: auth.status, error: auth.error };
}

export async function handleAccountRoute(
  request: Request,
  env: CliAuthEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (!env.SIGNUPS) return null;

  // --- API: /api/accounts and /api/accounts/:slug/... ---
  if (path === "/api/accounts" || path.startsWith("/api/accounts/")) {
    await ensureAccountTables(env.SIGNUPS, env);
    const actor = await resolveActor(request, env);
    if (!actor.ok) return jsonResp({ ok: false, error: actor.error }, actor.status);

    // GET /api/accounts — superuser sees all accounts; others see their memberships
    if (path === "/api/accounts" && request.method === "GET") {
      if (actor.isSuperuser) {
        const accounts = await listAccounts(env.SIGNUPS, env);
        return jsonResp({ ok: true, isSuperuser: true, accounts });
      }
      const memberships = await listUserAccountMemberships(env.SIGNUPS, actor.email, env);
      return jsonResp({ ok: true, isSuperuser: false, memberships });
    }

    // POST /api/accounts — ONLY site superuser may create top-level accounts
    if (path === "/api/accounts" && request.method === "POST") {
      if (!actor.isSuperuser) {
        return jsonResp({ ok: false, error: "Only the site superuser can create top-level accounts." }, 403);
      }
      const body = (await request.json().catch(() => null)) as {
        slug?: string;
        label?: string;
        admin_email?: string;
        note?: string;
        default_tools?: string[];
        send_email?: boolean;
      } | null;
      const created = await createTopLevelAccount(
        env.SIGNUPS,
        actor.email,
        {
          slug: body?.slug ?? "",
          label: body?.label,
          admin_email: body?.admin_email ?? "",
          note: body?.note,
          default_tools: body?.default_tools,
        },
        env,
      );
      if (!created.ok) return jsonResp({ ok: false, error: created.error }, created.status ?? 400);

      let emailed = false;
      if (body?.send_email !== false) {
        const mail = await sendInviteMagicLink(env, url.origin, created.account.owner_email, {
          invitedBy: actor.email,
          note: `You are now admin of the ${created.account.label} account on Build Robots.`,
          next: `/${created.account.slug}/admin`,
        });
        emailed = mail.sent;
      }
      return jsonResp({ ok: true, account: created.account, emailed }, 201);
    }

    // Account-scoped API routes: /api/accounts/:slug/...
    const match = path.match(/^\/api\/accounts\/([a-z0-9][a-z0-9-]{1,47})(?:\/(.*))?$/);
    if (!match) return jsonResp({ ok: false, error: "Not found." }, 404);
    const slug = match[1]!;
    const sub = (match[2] ?? "").replace(/\/+$/, "");

    const canAdmin = actor.isSuperuser || (await isAccountAdmin(env.SIGNUPS, slug, actor.email, env));
    if (!canAdmin) {
      return jsonResp({ ok: false, error: `Admin permission for account "${slug}" required.` }, 403);
    }

    if (sub === "" && request.method === "GET") {
      const overview = await loadAccountOverview(env.SIGNUPS, slug, env);
      if (!overview) return jsonResp({ ok: false, error: `Account "${slug}" not found.` }, 404);
      return jsonResp({ ok: true, ...overview });
    }

    if (sub === "members" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        email?: string;
        role?: string;
        test_access?: boolean;
        status?: "active" | "revoked";
        groups?: string[];
        tools?: string[];
        send_email?: boolean;
      } | null;
      const saved = await upsertAccountMember(
        env.SIGNUPS,
        slug,
        actor.email,
        {
          email: body?.email ?? "",
          role: body?.role,
          test_access: body?.test_access,
          status: body?.status,
          groups: body?.groups,
          tools: body?.tools,
        },
        env,
      );
      if (!saved.ok) return jsonResp({ ok: false, error: saved.error }, saved.status ?? 400);

      let emailed = false;
      if (body?.send_email === true) {
        const mail = await sendInviteMagicLink(env, url.origin, saved.member.email, {
          invitedBy: actor.email,
          note: `You were added to ${slug} on Build Robots.`,
          next: `/${slug}/`,
        });
        emailed = mail.sent;
      }
      return jsonResp({ ok: true, member: saved.member, emailed });
    }

    if (sub === "members/remove" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { email?: string } | null;
      const removed = await removeAccountMember(env.SIGNUPS, slug, actor.email, body?.email ?? "", env);
      if (!removed.ok) return jsonResp({ ok: false, error: removed.error }, removed.status ?? 400);
      return jsonResp({ ok: true });
    }

    if (sub === "tools" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        email?: string;
        page?: string;
        allowed?: boolean | null;
      } | null;
      const updated = await setAccountMemberToolPermission(
        env.SIGNUPS,
        slug,
        actor.email,
        body?.email ?? "",
        body?.page ?? "",
        body?.allowed === null ? null : Boolean(body?.allowed),
        env,
      );
      if (!updated.ok) return jsonResp({ ok: false, error: updated.error }, updated.status ?? 400);
      return jsonResp({ ok: true });
    }

    if (sub === "groups" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        id?: string;
        name?: string;
        description?: string;
        pages?: string[];
      } | null;
      const saved = await upsertAccountAccessGroup(
        env.SIGNUPS,
        slug,
        actor.email,
        {
          id: body?.id,
          name: body?.name ?? "",
          description: body?.description,
          pages: Array.isArray(body?.pages) ? body.pages : [],
        },
        env,
      );
      if (!saved.ok) return jsonResp({ ok: false, error: saved.error }, saved.status ?? 400);
      return jsonResp({ ok: true, group: saved.group });
    }

    if (sub === "groups/members" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { email?: string; groups?: string[] } | null;
      const saved = await setAccountMemberGroups(
        env.SIGNUPS,
        slug,
        body?.email ?? "",
        Array.isArray(body?.groups) ? body.groups : [],
        actor.email,
        env,
      );
      if (!saved.ok) return jsonResp({ ok: false, error: saved.error }, saved.status ?? 400);
      return jsonResp({ ok: true });
    }

    if (sub === "devices" && request.method === "GET") {
      const devices =
        slug === SUPERUSER_ACCOUNT && actor.isSuperuser
          ? await listCliDevices(env.SIGNUPS, undefined, env)
          : await listCliDevices(env.SIGNUPS, { account_slug: slug }, env);
      return jsonResp({ ok: true, devices });
    }

    if (sub === "devices/revoke" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { device_id?: string } | null;
      const devId = (body?.device_id ?? "").trim();
      if (!devId) return jsonResp({ ok: false, error: "device_id required." }, 400);
      if (!actor.isSuperuser) {
        const ownDevices = await listCliDevices(env.SIGNUPS, { account_slug: slug }, env);
        if (!ownDevices.some((d) => d.device_id === devId)) {
          return jsonResp({ ok: false, error: "Device does not belong to this account." }, 403);
        }
      }
      const revoked = await revokeCliDevice(env.SIGNUPS, devId, undefined, env);
      return jsonResp({ ok: revoked });
    }

    return jsonResp({ ok: false, error: "Not found." }, 404);
  }

  // --- Browser HTML pages: /buildrobots/admin, /<account>/admin, /<account>/ ---
  if (request.method !== "GET" && request.method !== "HEAD") return null;

  const parts = path.split("/").filter(Boolean);
  if (parts.length < 1 || parts.length > 2) return null;
  const slug = parts[0]!.toLowerCase();
  const tail = (parts[1] ?? "").toLowerCase();

  // Only intercept `buildrobots` (for /buildrobots/admin and /buildrobots/) or valid non-reserved account slugs
  if (!isValidAccountSlug(slug, true)) return null;
  if (tail && tail !== "admin") return null;

  await ensureAccountTables(env.SIGNUPS, env);
  const account = await getAccount(env.SIGNUPS, slug, env);
  if (!account) return null; // Let normal 404 handling take over for unknown slugs

  const actor = await resolveActor(request, env);
  if (!actor.ok) {
    if (isMagicLinkEnabledForHost(env, url.hostname.toLowerCase())) {
      return redirectToLogin(url);
    }
    return jsonResp({ ok: false, error: actor.error }, actor.status);
  }

  // 1. /buildrobots/admin — Site Superuser Admin Console
  if (slug === SUPERUSER_ACCOUNT && tail === "admin") {
    if (!actor.isSuperuser) {
      return htmlResp(
        renderForbiddenHtml({
          email: actor.email,
          message: "Site superuser access (/buildrobots/admin) is restricted to Build Robots superusers.",
        }),
        403,
      );
    }
    const [accounts, superOverview, allDevices] = await Promise.all([
      listAccounts(env.SIGNUPS, env),
      loadAccountOverview(env.SIGNUPS, SUPERUSER_ACCOUNT, env),
      listCliDevices(env.SIGNUPS, undefined, env),
    ]);
    return htmlResp(
      renderSuperuserAdminHtml({
        actor: actor.email,
        ownerEmail: getOwnerEmail(env),
        accounts,
        superOverview: superOverview!,
        allDevices,
      }),
      200,
    );
  }

  // 2. /<account>/admin — Scoped Account Admin Page
  if (tail === "admin") {
    const canAdmin = actor.isSuperuser || (await isAccountAdmin(env.SIGNUPS, slug, actor.email, env));
    if (!canAdmin) {
      return htmlResp(
        renderForbiddenHtml({
          email: actor.email,
          message: `You do not have admin permission for account "${slug}".`,
        }),
        403,
      );
    }
    const overview = await loadAccountOverview(env.SIGNUPS, slug, env);
    if (!overview) return null;
    return htmlResp(
      renderScopedAccountAdminHtml({
        actor: actor.email,
        actorIsSuperuser: actor.isSuperuser,
        overview,
      }),
      200,
    );
  }

  // 3. /<account>/ — Account Hub Page
  const member = await getAccountMember(env.SIGNUPS, slug, actor.email, env);
  const activeMember = member && member.status === "active" ? member : null;
  if (!actor.isSuperuser && !activeMember) {
    return htmlResp(
      renderForbiddenHtml({
        email: actor.email,
        message: `You are not a member of account "${slug}".`,
      }),
      403,
    );
  }
  const overview = await loadAccountOverview(env.SIGNUPS, slug, env);
  const memberView = overview?.members.find((m) => m.email === normalizeEmail(actor.email));
  const enabledTools = memberView
    ? SITE_PERMISSION_PAGES.filter((p) => memberView.effective_pages[p.slug]).map((p) => p.slug)
    : [];
  const role = actor.isSuperuser ? "superuser" : (activeMember?.role ?? "viewer");
  const canAdmin = actor.isSuperuser || activeMember?.role === "admin";
  return htmlResp(
    renderAccountHomeHtml({
      actor: actor.email,
      account,
      role,
      canAdmin,
      isSuperuser: actor.isSuperuser,
      enabledTools,
    }),
    200,
  );
}
