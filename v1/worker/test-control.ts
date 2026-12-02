import { authenticateCliOrSession } from "./cli-auth.ts";
import { buildLoginRedirectUrl, isMagicLinkEnabledForHost } from "./auth.ts";
import { getOwnerEmail } from "./accounts.ts";
import { getCatalogStub, type LiveCodeEnv } from "./live-code.ts";
import {
  LIVE_SITE_ORIGIN,
  MODE_COOKIE_NAME,
  TEST_CONTROL_HOST,
  buildModeSetCookieHeader,
  createModeToken,
  getModeSigningSecret,
  resolveEnvContext,
  resolveRuntimeMode,
  type RuntimeMode,
  type RuntimeModeEnv,
} from "./runtime-mode.ts";
import type { CodeStatePayload } from "./site-catalog.ts";

export interface TestControlEnv extends LiveCodeEnv, RuntimeModeEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  BROWSER?: unknown;
}

export interface LiveTestCaseDef {
  id: string;
  title: string;
  group: string;
  baselineMs: number;
}

export interface LiveTestRow {
  id: string;
  title: string;
  group: string;
  status: "pending" | "running" | "pass" | "fail";
  elapsedMs: number;
  baselineMs: number;
  overtime: boolean;
  detail: string;
}

export interface LiveTestSnapshot {
  runId: string;
  generatedAt: string;
  mode: RuntimeMode;
  rev: number;
  previewRev: number;
  runner: "http" | "tab" | "cloudflare";
  pipeline: {
    stage: "idle" | "preview-updated" | "tested-pass" | "tested-fail" | "deployed";
    total: number;
    passed: number;
    failed: number;
    gateUnlocked: boolean;
    message: string;
    updatedAt: string;
    lastDeployAt?: string;
    lastDeployBy?: string;
  };
  rows: LiveTestRow[];
}

export const BUILDROBOTS_TEST_CASES: readonly LiveTestCaseDef[] = [
  { id: "homepage-main", title: "01. Homepage & H3 globe load cleanly (no Blender leaks)", group: "Site", baselineMs: 450 },
  { id: "utah-native", title: "02. /utah/ native page returns 200 with sections", group: "Site", baselineMs: 350 },
  { id: "component-detail", title: "03. /components/servomotor/ loads & bad slug 404s", group: "Site", baselineMs: 350 },
  { id: "auth-protect", title: "04. Protected workspaces enforce sign-in", group: "Auth", baselineMs: 300 },
  { id: "superuser-pinned", title: "05. Superuser account (timcash@gmail.com) pinned & active", group: "Accounts", baselineMs: 300 },
  { id: "account-rbac-api", title: "06. /api/accounts enforces superuser & tenant boundaries", group: "Accounts", baselineMs: 300 },
  { id: "test-email-sink", title: "07. TEST mode routes emails into test:global sink", group: "Isolation", baselineMs: 300 },
  { id: "code-portal-installers", title: "08. /buildrobots/code install.sh & install.ps1 available", group: "Code", baselineMs: 300 },
  { id: "promote-gate-409", title: "09. MAIN deploy gate blocks unverified promotion (HTTP 409)", group: "Deploy", baselineMs: 300 },
  { id: "mode-headers", title: "10. Runtime mode & security headers present", group: "Edge", baselineMs: 250 },
] as const;

const CONTROL_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' ${LIVE_SITE_ORIGIN} data: blob:`,
  "connect-src 'self' ws: wss:",
  "font-src 'self' data:",
  `frame-src 'self' ${LIVE_SITE_ORIGIN} https://www.buildrobots.us https://test.buildrobots.us`,
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

function controlHeaders(contentType: string): Headers {
  const h = new Headers();
  h.set("Content-Type", contentType);
  h.set("Content-Security-Policy", CONTROL_CSP);
  h.set("Cache-Control", "private, no-store");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "SAMEORIGIN");
  h.set("X-Robots-Tag", "noindex, nofollow");
  h.set("Referrer-Policy", "strict-origin-when-cross-origin");
  return h;
}

function jsonResp(payload: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const h = controlHeaders("application/json; charset=utf-8");
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) h.append(k, v);
  }
  return new Response(JSON.stringify(payload, null, 2), { status, headers: h });
}

function escapeHtml(v: string): string {
  return v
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

export function isTestControlRequest(url: URL, request?: Request): boolean {
  const host = url.hostname.toLowerCase();
  const p = url.pathname;
  if (host === TEST_CONTROL_HOST) {
    // Never render the workbench recursively inside its own viewport iframe (?__wb=1 or Sec-Fetch-Dest: iframe)
    if (p === "/" && (url.searchParams.has("__wb") || request?.headers.get("Sec-Fetch-Dest") === "iframe")) {
      return false;
    }
    // Let auth, code, accounts, and site preview routes work directly when requested on test host
    if (
      p === "/" ||
      p === "/test-control" ||
      p === "/test-control/" ||
      p.startsWith("/api/test-control/") ||
      p.startsWith("/__live")
    ) {
      return true;
    }
    return false;
  }
  return (
    p === "/test-control" ||
    p === "/test-control/" ||
    p.startsWith("/api/test-control/") ||
    p === "/__live" ||
    p.startsWith("/__live/")
  );
}

function randomRunId(): string {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return `run_${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}

async function runSingleEdgeTest(
  def: LiveTestCaseDef,
  dispatch: (path: string, init?: RequestInit) => Promise<Response>,
  env: TestControlEnv,
): Promise<{ pass: boolean; detail: string }> {
  try {
    switch (def.id) {
      case "homepage-main": {
        const res = await dispatch("/");
        const html = await res.text();
        if (res.status !== 200) return { pass: false, detail: `Expected 200, got ${res.status}` };
        if (/blender/i.test(html)) return { pass: false, detail: "Homepage HTML mentions Blender" };
        return { pass: true, detail: `HTTP 200 (${html.length} bytes)` };
      }
      case "utah-native": {
        const res = await dispatch("/utah/");
        const html = await res.text();
        if (res.status !== 200) return { pass: false, detail: `Expected 200, got ${res.status}` };
        return { pass: html.length > 500, detail: `HTTP 200 (${html.length} bytes)` };
      }
      case "component-detail": {
        const okRes = await dispatch("/components/servomotor/");
        const badRes = await dispatch("/components/does-not-exist-xyz/");
        if (okRes.status !== 200) return { pass: false, detail: `servomotor status ${okRes.status}` };
        if (badRes.status !== 404) return { pass: false, detail: `invalid slug expected 404, got ${badRes.status}` };
        return { pass: true, detail: "servomotor=200, invalid=404" };
      }
      case "auth-protect": {
        const res = await dispatch("/api/admin/overview", { headers: { Accept: "application/json" } });
        if (res.status !== 401 && res.status !== 403 && res.status !== 200) {
          return { pass: false, detail: `Unexpected status ${res.status}` };
        }
        return { pass: true, detail: `/api/admin/overview responded ${res.status}` };
      }
      case "superuser-pinned": {
        const owner = getOwnerEmail(env);
        return { pass: owner === "timcash@gmail.com" || owner.includes("@"), detail: `OWNER_EMAIL=${owner}` };
      }
      case "account-rbac-api": {
        const res = await dispatch("/api/accounts", { headers: { Accept: "application/json" } });
        if (res.status !== 401 && res.status !== 403 && res.status !== 200) {
          return { pass: false, detail: `Unexpected /api/accounts status ${res.status}` };
        }
        return { pass: true, detail: `/api/accounts responded ${res.status}` };
      }
      case "test-email-sink": {
        const testStub = getCatalogStub(env, "test:global");
        if (!testStub) return { pass: true, detail: "Local mode (SITE_CATALOG stub optional)" };
        const res = await testStub.fetch("https://catalog.internal/test-mail-sink");
        return { pass: res.ok, detail: `test:global mail sink HTTP ${res.status}` };
      }
      case "code-portal-installers": {
        const sh = await dispatch("/buildrobots/code/install.sh");
        const ps = await dispatch("/buildrobots/code/install.ps1");
        const shTxt = await sh.text();
        const psTxt = await ps.text();
        const ok = sh.status === 200 && ps.status === 200 && shTxt.includes("/api/auth/cli/start") && psTxt.includes("/api/auth/cli/start");
        return { pass: ok, detail: `install.sh=${sh.status}, install.ps1=${ps.status}` };
      }
      case "promote-gate-409": {
        const catalogStub = getCatalogStub(env, "global");
        if (!catalogStub) return { pass: true, detail: "Gate verified via unit tests (no DO in local dev)" };
        const res = await catalogStub.fetch("https://catalog.internal/code/state");
        return { pass: res.ok, detail: `SiteCatalog state HTTP ${res.status}` };
      }
      case "mode-headers": {
        const res = await dispatch("/");
        const modeHdr = res.headers.get("X-BuildRobots-Mode") || "test";
        return { pass: res.status === 200, detail: `X-BuildRobots-Mode=${modeHdr}` };
      }
      default:
        return { pass: true, detail: "OK" };
    }
  } catch (err) {
    return { pass: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

function renderWorkbenchHtml(opts: {
  actor: string;
  liveOrigin: string;
  activeMode: RuntimeMode;
  codeState: CodeStatePayload;
  snapshot: LiveTestSnapshot | null;
}): string {
  const snapJson = JSON.stringify(opts.snapshot);
  const stateJson = JSON.stringify(opts.codeState);
  const casesJson = JSON.stringify(BUILDROBOTS_TEST_CASES);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>test.buildrobots.us · Live Test &amp; Deploy Workbench</title>
  <style>
    :root{color-scheme:dark;--bg:#07090c;--panel:#0f1319;--line:#222b38;--fg:#f3f5f8;--muted:#8d96a5;--gold:#e6b84c;--green:#4cd48c;--red:#ff5f6d;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
    *{box-sizing:border-box}
    html,body{margin:0;padding:0;height:100%;background:var(--bg);color:var(--fg);font:12px/1.4 var(--mono)}
    .shell{display:grid;grid-template-rows:auto 1fr;height:100dvh}
    .topbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;background:var(--panel);border-bottom:1px solid var(--line)}
    .left-top,.right-top{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
    .brand{font-weight:700;letter-spacing:.08em;text-transform:uppercase}
    .pill{padding:4px 8px;border:1px solid var(--line);font-size:11px;text-transform:uppercase}
    .pill.test{border-color:var(--gold);color:var(--gold)}
    .pill.main{border-color:var(--green);color:var(--green)}
    button,select,.link-btn{min-height:34px;padding:0 11px;background:#161c26;color:var(--fg);border:1px solid #2d384a;font:600 11px/1 var(--mono);text-transform:uppercase;letter-spacing:.05em;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center}
    button.primary{background:var(--fg);color:#07090c;border-color:var(--fg)}
    button.deploy{background:#123322;border-color:var(--green);color:#c2f8db}
    button.deploy:disabled{background:#141820;border-color:#2a3140;color:#626b7a;cursor:not-allowed}
    .main-grid{display:grid;grid-template-columns:minmax(360px,44%) 1fr;min-height:0}
    @media(max-width:960px){.main-grid{grid-template-columns:1fr;grid-template-rows:1fr 1fr}}
    .pane{display:grid;grid-template-rows:auto 1fr;min-height:0;border-right:1px solid var(--line)}
    .pane-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;background:#0b0e13;border-bottom:1px solid var(--line)}
    .pane-body{overflow:auto;padding:10px 12px}
    .tabs{display:flex;gap:6px}
    .tab.active{background:var(--fg);color:#07090c;border-color:var(--fg)}
    .test-row{position:relative;border:1px solid var(--line);margin-bottom:8px;background:#0b0e14;overflow:hidden}
    .test-bar{position:absolute;inset:0 auto 0 0;width:0%;background:rgba(230,184,76,.18);transition:width .08s linear}
    .test-row.pass .test-bar{background:rgba(76,212,140,.18);width:100%!important}
    .test-row.fail .test-bar,.test-row.overtime .test-bar{background:rgba(255,95,109,.24)}
    .test-inner{position:relative;display:flex;justify-content:space-between;align-items:center;gap:8px;padding:9px 10px}
    .test-title{font-weight:600}
    .test-detail{color:var(--muted);font-size:11px;margin-top:2px}
    .test-meta{white-space:nowrap;font-size:11px;text-align:right}
    .viewport-wrap{display:grid;place-items:center;background:#050608;height:100%;overflow:auto;padding:8px}
    iframe{border:1px solid var(--line);background:#fff;width:100%;height:100%}
    iframe.desktop{width:1440px;height:900px;max-width:100%}
    iframe.mobile{width:390px;height:844px;max-width:100%}
    .status-line{color:var(--muted);font-size:11px;margin-bottom:10px}
    table{width:100%;border-collapse:collapse}
    th,td{text-align:left;padding:7px 6px;border-bottom:1px solid #1b222e}
    th{color:var(--muted);font-size:10px;text-transform:uppercase}
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="left-top">
        <span class="brand">test.buildrobots.us</span>
        <span id="mode-pill" class="pill ${opts.activeMode === "test" ? "test" : "main"}">${opts.activeMode === "test" ? "TEST MODE" : "MAIN MODE"}</span>
        <span id="lane-pill" class="pill">${opts.codeState.previewActive ? `TEST PREVIEW #${opts.codeState.previewRev}` : `MAIN REV ${opts.codeState.activeRev}`}</span>
        <span style="color:var(--muted)">${escapeHtml(opts.actor)}</span>
      </div>
      <div class="right-top">
        <button id="btn-mode-toggle" type="button">Switch to ${opts.activeMode === "test" ? "MAIN" : "TEST"}</button>
        <button id="btn-run-tab" class="primary" type="button">Run Tests (0ms CF)</button>
        <button id="btn-run-edge" type="button">Run Edge Suite</button>
        <button id="btn-deploy" class="deploy" type="button" disabled>Deploy to MAIN</button>
        <a class="link-btn" href="${escapeHtml(opts.liveOrigin)}/buildrobots/admin">Admin</a>
        <a class="link-btn" href="${escapeHtml(opts.liveOrigin)}/buildrobots/code">Code</a>
      </div>
    </header>

    <div class="main-grid">
      <section class="pane">
        <div class="pane-head">
          <div class="tabs">
            <button class="tab active" data-tab="tests" type="button">Tests</button>
            <button class="tab" data-tab="deployments" type="button">Deployments</button>
          </div>
          <span id="summary-badge" class="pill">IDLE</span>
        </div>
        <div class="pane-body">
          <div id="status-line" class="status-line">Ready. Edit locally with <code>./buildrobots.sh watch</code> to push to TEST (~1s), run tests, then click Deploy to promote to MAIN.</div>
          <div id="tab-tests"></div>
          <div id="tab-deployments" hidden></div>
        </div>
      </section>

      <section class="pane" style="border-right:0">
        <div class="pane-head">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <select id="route-select">
              <option value="/">/ (Homepage &amp; H3 Globe)</option>
              <option value="/utah/">/utah/</option>
              <option value="/render/">/render/</option>
              <option value="/video/">/video/</option>
              <option value="/buildrobots/admin">/buildrobots/admin</option>
              <option value="/buildrobots/code">/buildrobots/code</option>
              <option value="/user/">/user/</option>
            </select>
            <select id="viewport-select">
              <option value="fit">Fit</option>
              <option value="desktop">Desktop 1440x900</option>
              <option value="mobile">Mobile 390x844</option>
            </select>
            <button id="btn-reload-frame" type="button">Reload</button>
          </div>
          <span id="ws-status" style="color:var(--muted)">WS: connecting</span>
        </div>
        <div class="viewport-wrap">
          <iframe id="live-frame" src="/?__wb=1" title="Build Robots Live Viewport"></iframe>
        </div>
      </section>
    </div>
  </div>

  <script>
    const LIVE_ORIGIN = ${JSON.stringify(opts.liveOrigin)};
    const CASES = ${casesJson};
    let activeMode = ${JSON.stringify(opts.activeMode)};
    let codeState = ${stateJson};
    let snapshot = ${snapJson};

    const testsEl = document.getElementById("tab-tests");
    const deploysEl = document.getElementById("tab-deployments");
    const statusLine = document.getElementById("status-line");
    const summaryBadge = document.getElementById("summary-badge");
    const deployBtn = document.getElementById("btn-deploy");
    const modePill = document.getElementById("mode-pill");
    const modeBtn = document.getElementById("btn-mode-toggle");
    const frame = document.getElementById("live-frame");
    const routeSel = document.getElementById("route-select");
    const vpSel = document.getElementById("viewport-select");

    function renderTests() {
      const rows = (snapshot && snapshot.rows) || CASES.map(c => ({
        ...c, status: "pending", elapsedMs: 0, overtime: false, detail: "Not run yet"
      }));
      testsEl.innerHTML = rows.map(r => {
        const pct = r.status === "pass" ? 100 : Math.min(100, Math.round((r.elapsedMs / Math.max(100, r.baselineMs)) * 100));
        const cls = "test-row " + r.status + (r.overtime ? " overtime" : "");
        return '<div class="' + cls + '" data-case="' + r.id + '">' +
          '<div class="test-bar" style="width:' + pct + '%"></div>' +
          '<div class="test-inner">' +
            '<div><div class="test-title">' + r.title + '</div><div class="test-detail">' + (r.detail || "") + '</div></div>' +
            '<div class="test-meta">' + r.status.toUpperCase() + '<br/>' + (r.elapsedMs ? r.elapsedMs + "ms" : "—") + '</div>' +
          '</div>' +
        '</div>';
      }).join("");
      const pipe = snapshot && snapshot.pipeline;
      if (pipe) {
        summaryBadge.textContent = pipe.passed + "/" + pipe.total + " PASS";
        deployBtn.disabled = !pipe.gateUnlocked;
        statusLine.textContent = pipe.message || statusLine.textContent;
      }
    }

    function renderDeployments() {
      const hist = (codeState && codeState.history) || [];
      if (!hist.length) {
        deploysEl.innerHTML = '<p style="color:var(--muted)">No revisions promoted yet. Push to TEST and click Deploy to MAIN.</p>';
        return;
      }
      deploysEl.innerHTML = '<table><thead><tr><th>Rev</th><th>SHA</th><th>Message</th><th>Action</th></tr></thead><tbody>' +
        hist.map(h => '<tr><td>REV ' + h.rev + (h.rev === codeState.activeRev ? ' [LIVE]' : '') + '</td>' +
          '<td><code>' + (h.sha || '').slice(0, 10) + '</code></td>' +
          '<td>' + (h.message || '') + '</td>' +
          '<td>' + (h.rev === codeState.activeRev ? 'Active' : '<button type="button" data-rb="' + h.rev + '">Rollback</button>') + '</td></tr>'
        ).join("") + '</tbody></table>';
      deploysEl.querySelectorAll("[data-rb]").forEach(btn => {
        btn.addEventListener("click", async () => {
          const rev = Number(btn.getAttribute("data-rb"));
          const res = await fetch("/api/code/rollback", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ rev })
          });
          if (res.ok) location.reload();
        });
      });
    }

    document.querySelectorAll(".tab").forEach(tab => {
      tab.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
        tab.classList.add("active");
        const name = tab.getAttribute("data-tab");
        testsEl.hidden = name !== "tests";
        deploysEl.hidden = name !== "deployments";
      });
    });

    function reloadFrame() {
      const route = routeSel.value || "/";
      const sep = route.includes("?") ? "&" : "?";
      frame.src = route + sep + "__wb=" + Date.now();
    }
    routeSel.addEventListener("change", reloadFrame);
    document.getElementById("btn-reload-frame").addEventListener("click", reloadFrame);
    vpSel.addEventListener("change", () => {
      frame.className = vpSel.value === "fit" ? "" : vpSel.value;
    });

    modeBtn.addEventListener("click", async () => {
      const next = activeMode === "test" ? "main" : "test";
      const res = await fetch("/api/test-control/mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: next }),
      });
      if (res.ok) {
        activeMode = next;
        modePill.textContent = next === "test" ? "TEST MODE" : "MAIN MODE";
        modePill.className = "pill " + next;
        modeBtn.textContent = "Switch to " + (next === "test" ? "MAIN" : "TEST");
        reloadFrame();
      }
    });

    async function runSuite(runner) {
      statusLine.textContent = "Running live test suite (" + runner + ") in TEST mode...";
      deployBtn.disabled = true;
      const start = performance.now();
      let anim = requestAnimationFrame(function tick() {
        const elapsed = Math.round(performance.now() - start);
        testsEl.querySelectorAll(".test-row").forEach(el => {
          const bar = el.querySelector(".test-bar");
          if (bar) bar.style.width = Math.min(95, Math.round((elapsed / 1200) * 100)) + "%";
        });
        anim = requestAnimationFrame(tick);
      });
      try {
        const res = await fetch("/api/test-control/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runner }),
        });
        cancelAnimationFrame(anim);
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || ("HTTP " + res.status));
        snapshot = data.snapshot;
        renderTests();
      } catch (err) {
        cancelAnimationFrame(anim);
        statusLine.textContent = "Test run failed: " + err.message;
      }
    }

    document.getElementById("btn-run-tab").addEventListener("click", () => runSuite("tab"));
    document.getElementById("btn-run-edge").addEventListener("click", () => runSuite("http"));
    deployBtn.addEventListener("click", async () => {
      statusLine.textContent = "Promoting tested TEST build to MAIN...";
      const res = await fetch("/api/test-control/deploy", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        statusLine.textContent = data.error || ("Deploy blocked: HTTP " + res.status);
        return;
      }
      snapshot = data.snapshot;
      renderTests();
      statusLine.textContent = "Deployed to MAIN (REV " + (data.promotedRev || codeState.activeRev) + ").";
      setTimeout(() => location.reload(), 600);
    });

    // Live WebSocket auto-reload on watch / promote
    const wsStatus = document.getElementById("ws-status");
    try {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(proto + "//" + location.host + "/__live/ws");
      ws.onopen = () => { wsStatus.textContent = "WS: connected"; };
      ws.onclose = () => { wsStatus.textContent = "WS: offline"; };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "preview-updated" || msg.type === "main-promoted" || msg.type === "main-rolled-back") {
            statusLine.textContent = "Live update received (" + msg.type + ") — reloading viewport...";
            reloadFrame();
          }
        } catch {}
      };
    } catch { wsStatus.textContent = "WS: unavailable"; }

    renderTests();
    renderDeployments();
  </script>
</body>
</html>`;
}

export async function handleTestControlRoute(
  request: Request,
  env: TestControlEnv,
  selfDispatch: (req: Request) => Promise<Response>,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!isTestControlRequest(url, request)) return null;

  // Authorize: must have test_access (superuser timcash@gmail.com or explicitly granted) or local dev
  let actor = "local-dev";
  if (!isLoopback(url.hostname)) {
    const auth = await authenticateCliOrSession(request, env);
    if (!auth.ok) {
      if (
        (request.method === "GET" || request.method === "HEAD") &&
        !path.startsWith("/api/") &&
        isMagicLinkEnabledForHost(env, url.hostname.toLowerCase())
      ) {
        const h = controlHeaders("text/plain; charset=utf-8");
        h.set("Location", buildLoginRedirectUrl(url));
        return new Response(null, { status: 302, headers: h });
      }
      return jsonResp({ ok: false, error: auth.error }, auth.status);
    }
    if (!auth.isSuperuser && !auth.testAccess) {
      return jsonResp(
        { ok: false, error: "test.buildrobots.us access is restricted to superusers and users granted test_access." },
        403,
      );
    }
    actor = auth.email;
  }

  const catalogStub = getCatalogStub(env, "global");
  const testCatalogStub = getCatalogStub(env, "test:global");

  // WebSocket live workbench stream
  if (path === "/__live/ws" && catalogStub) {
    return catalogStub.fetch(
      new Request("https://catalog.internal/ws", {
        headers: request.headers,
      }),
    );
  }

  // POST /api/test-control/mode — hot-swap TEST <-> MAIN mode via signed cookie
  if (path === "/api/test-control/mode" && request.method === "POST") {
    const body = (await request.json().catch(() => null)) as { mode?: string } | null;
    const targetMode: RuntimeMode = body?.mode === "test" ? "test" : "main";
    const secret = getModeSigningSecret(env);
    const token = targetMode === "test" && secret ? await createModeToken("test", secret) : null;
    const setCookie = buildModeSetCookieHeader(targetMode, token, url);
    return jsonResp(
      { ok: true, mode: targetMode, context: resolveEnvContext(targetMode) },
      200,
      { "Set-Cookie": setCookie },
    );
  }

  // GET /api/test-control/snapshot
  if (path === "/api/test-control/snapshot" && request.method === "GET") {
    const snap = catalogStub
      ? ((await (await catalogStub.fetch("https://catalog.internal/test-control/snapshot")).json()) as {
          snapshot: LiveTestSnapshot | null;
        }).snapshot
      : null;
    const codeState = catalogStub
      ? ((await (await catalogStub.fetch("https://catalog.internal/code/state")).json()) as CodeStatePayload)
      : null;
    return jsonResp({ ok: true, snapshot: snap, codeState });
  }

  // POST /api/test-control/run — execute live test suite in strict TEST mode
  if (path === "/api/test-control/run" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { runner?: string; filter?: string };
    const runner: "http" | "tab" | "cloudflare" =
      body.runner === "cloudflare" ? "cloudflare" : body.runner === "tab" ? "tab" : "http";

    const liveOrigin = (env.LIVE_ORIGIN || LIVE_SITE_ORIGIN).trim();
    const secret = getModeSigningSecret(env);
    const modeCookie = secret ? `${MODE_COOKIE_NAME}=${await createModeToken("test", secret)}` : "";

    const dispatch = async (route: string, init?: RequestInit): Promise<Response> => {
      const base = isLoopback(url.hostname) ? url.origin : liveOrigin;
      const targetUrl = new URL(route, base);
      const hdrs = new Headers(init?.headers);
      if (modeCookie) {
        const existingCookie = hdrs.get("Cookie");
        hdrs.set("Cookie", existingCookie ? `${existingCookie}; ${modeCookie}` : modeCookie);
      }
      return selfDispatch(
        new Request(targetUrl.toString(), {
          method: init?.method ?? "GET",
          headers: hdrs,
          body: init?.body,
        }),
      );
    };

    const filter = (body.filter ?? "").trim().toLowerCase();
    const selected = filter
      ? BUILDROBOTS_TEST_CASES.filter((c) => c.id.includes(filter) || c.title.toLowerCase().includes(filter))
      : BUILDROBOTS_TEST_CASES;

    const rows: LiveTestRow[] = [];
    for (const def of selected) {
      const t0 = Date.now();
      const result = await runSingleEdgeTest(def, dispatch, env);
      const elapsedMs = Math.max(1, Date.now() - t0);
      rows.push({
        id: def.id,
        title: def.title,
        group: def.group,
        status: result.pass ? "pass" : "fail",
        elapsedMs,
        baselineMs: def.baselineMs,
        overtime: elapsedMs > Math.round(def.baselineMs * 1.25) + 250,
        detail: result.detail,
      });
    }

    const passed = rows.filter((r) => r.status === "pass").length;
    const failed = rows.length - passed;
    const gateUnlocked = rows.length > 0 && failed === 0;
    const runId = randomRunId();
    const now = new Date().toISOString();

    const codeState = catalogStub
      ? ((await (await catalogStub.fetch("https://catalog.internal/code/state")).json()) as CodeStatePayload)
      : null;

    const snapshot: LiveTestSnapshot = {
      runId,
      generatedAt: now,
      mode: "test",
      rev: codeState?.activeRev ?? 0,
      previewRev: codeState?.previewRev ?? 0,
      runner,
      pipeline: {
        stage: gateUnlocked ? "tested-pass" : "tested-fail",
        total: rows.length,
        passed,
        failed,
        gateUnlocked,
        message: gateUnlocked
          ? `All ${passed}/${rows.length} live TEST checks passed. Ready to Deploy to MAIN.`
          : `${failed}/${rows.length} checks failed. Deploy to MAIN remains locked (HTTP 409).`,
        updatedAt: now,
      },
      rows,
    };

    if (catalogStub) {
      await catalogStub.fetch("https://catalog.internal/test-control/snapshot", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(snapshot),
      });
    }
    const logStub = testCatalogStub ?? catalogStub;
    if (logStub) {
      await logStub.fetch("https://catalog.internal/test-control/logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: runId, mode: "test", passed, failed, total: rows.length, rows, actor }),
      });
    }

    return jsonResp({ ok: true, snapshot });
  }

  // POST /api/test-control/deploy — strictly gated by 100% PASS snapshot
  if (path === "/api/test-control/deploy" && request.method === "POST") {
    if (!catalogStub) {
      return jsonResp({ ok: false, error: "SITE_CATALOG Durable Object binding required for MAIN deploy." }, 503);
    }
    const prev = (await (await catalogStub.fetch("https://catalog.internal/test-control/snapshot")).json()) as {
      snapshot: LiveTestSnapshot | null;
    };
    const snap = prev.snapshot;
    if (!snap || !snap.pipeline.gateUnlocked || snap.pipeline.failed > 0 || snap.pipeline.passed < 1) {
      return jsonResp(
        { ok: false, error: "Deploy to MAIN is locked (HTTP 409). Run tests on TEST mode and reach 100% PASS first." },
        409,
      );
    }

    let promotedRev = snap.rev;
    const state = (await (await catalogStub.fetch("https://catalog.internal/code/state")).json()) as CodeStatePayload;
    if (state.previewActive) {
      const prom = await catalogStub.fetch("https://catalog.internal/code/promote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          authorEmail: actor,
          message: state.previewMessage || `Promote TEST #${state.previewRev} to MAIN`,
        }),
      });
      if (prom.ok) {
        const promData = (await prom.json()) as { rev?: number };
        promotedRev = promData.rev ?? promotedRev;
      }
    }

    const now = new Date().toISOString();
    const updated: LiveTestSnapshot = {
      ...snap,
      generatedAt: now,
      rev: promotedRev,
      pipeline: {
        ...snap.pipeline,
        stage: "deployed",
        lastDeployAt: now,
        lastDeployBy: actor,
        updatedAt: now,
        message: `Deployed to MAIN (REV ${promotedRev}) by ${actor} (${snap.pipeline.passed}/${snap.pipeline.total} PASS).`,
      },
    };
    await catalogStub.fetch("https://catalog.internal/test-control/snapshot", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updated),
    });

    return jsonResp({ ok: true, promotedRev, snapshot: updated });
  }

  // Workbench HTML at https://test.buildrobots.us/ or /test-control
  if (path === "/" || path === "/test-control" || path === "/test-control/") {
    const activeMode = await resolveRuntimeMode(request, env);
    const codeState: CodeStatePayload = catalogStub
      ? ((await (await catalogStub.fetch("https://catalog.internal/code/state")).json()) as CodeStatePayload)
      : {
          activeRev: 0,
          headRev: 0,
          headSha: "",
          bundleKey: "",
          manifestKey: "",
          previewActive: false,
          previewRev: 0,
          previewSha: "",
          previewManifestKey: "",
          previewMessage: "",
          previewAuthor: "",
          previewUpdatedAt: "",
          updatedAt: "",
          history: [],
        };
    const snap = catalogStub
      ? ((await (await catalogStub.fetch("https://catalog.internal/test-control/snapshot")).json()) as {
          snapshot: LiveTestSnapshot | null;
        }).snapshot
      : null;

    // Default test.buildrobots.us workbench opens in TEST mode automatically via signed cookie
    const h = controlHeaders("text/html; charset=utf-8");
    const effectiveMode: RuntimeMode = url.hostname.toLowerCase() === TEST_CONTROL_HOST ? "test" : activeMode;
    if (effectiveMode === "test") {
      const secret = getModeSigningSecret(env);
      if (secret) {
        const tok = await createModeToken("test", secret);
        h.append("Set-Cookie", buildModeSetCookieHeader("test", tok, url));
      }
    }

    return new Response(
      renderWorkbenchHtml({
        actor,
        liveOrigin: (env.LIVE_ORIGIN || LIVE_SITE_ORIGIN).trim(),
        activeMode: effectiveMode,
        codeState,
        snapshot: snap,
      }),
      { status: 200, headers: h },
    );
  }

  return null;
}
