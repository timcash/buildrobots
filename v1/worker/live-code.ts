import { authenticateCliOrSession, type CliAuthEnv } from "./cli-auth.ts";
import { buildLoginRedirectUrl, isMagicLinkEnabledForHost } from "./auth.ts";
import type { CodeStatePayload } from "./site-catalog.ts";
import type { DurableObjectStubLike } from "./runtime-mode.ts";

export interface R2ObjectBodyLike {
  body: ReadableStream | null;
  httpMetadata?: { contentType?: string };
  size?: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  get(
    key: string,
    options?: { range?: { offset?: number; length?: number; suffix?: number } },
  ): Promise<R2ObjectBodyLike | null>;
  head(key: string): Promise<{ size?: number; httpMetadata?: { contentType?: string } } | null>;
  put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
}

export interface LiveCodeEnv extends CliAuthEnv {
  REGISTRY?: R2BucketLike;
  SITE_CATALOG?: {
    idFromName(name: string): unknown;
    get(id: unknown): DurableObjectStubLike;
  };
}

export interface LiveManifestFile {
  sha256: string;
  contentType: string;
  size?: number;
}

export interface LiveManifest {
  sha: string;
  files: Record<string, LiveManifestFile>;
  createdAt: string;
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const BUNDLE_KEY_RE = /^live\/bundles\/[a-zA-Z0-9._-]{4,64}\.bundle$/;

const CODE_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function secHeaders(contentType: string): Headers {
  const h = new Headers();
  h.set("Content-Type", contentType);
  h.set("Content-Security-Policy", CODE_CSP);
  h.set("Cache-Control", "private, no-store");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("X-Robots-Tag", "noindex, nofollow");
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

function wantsJson(request: Request, url: URL): boolean {
  if (url.searchParams.get("format") === "json") return true;
  const accept = (request.headers.get("Accept") ?? "").toLowerCase();
  if (accept.includes("application/json") && !accept.includes("text/html")) return true;
  if ((request.headers.get("Authorization") ?? "").trim().toLowerCase().startsWith("bearer ") && !accept.includes("text/html")) {
    return true;
  }
  return false;
}

export function getCatalogStub(env: LiveCodeEnv, name: "global" | "test:global" = "global"): DurableObjectStubLike | null {
  if (!env.SITE_CATALOG) return null;
  return env.SITE_CATALOG.get(env.SITE_CATALOG.idFromName(name));
}

export function renderInstallSh(origin: string): string {
  return `#!/usr/bin/env sh
set -eu
ORIGIN="\${BUILDROBOTS_ORIGIN:-${origin}}"
EMAIL="\${BUILDROBOTS_EMAIL:-}"
DIR="\${BUILDROBOTS_DIR:-buildrobots}"

if [ -z "$EMAIL" ]; then
  printf "Build Robots email (e.g. timcash@gmail.com): "
  read -r EMAIL
fi

echo "==> Starting Build Robots PKCE CLI sign-in for $EMAIL..."
VERIFIER="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \\n')"
CHALLENGE="$(printf '%s' "$VERIFIER" | (sha256sum 2>/dev/null || shasum -a 256) | awk '{print $1}')"
HOST_NAME="$(hostname 2>/dev/null || echo cli)"
OS_NAME="$(uname -s 2>/dev/null || echo unix)"

START_JSON="$(curl -fsSL -X POST "$ORIGIN/api/auth/cli/start" \\
  -H 'Content-Type: application/json' \\
  -d "{\\"email\\":\\"$EMAIL\\",\\"challengeHash\\":\\"$CHALLENGE\\",\\"hostname\\":\\"$HOST_NAME\\",\\"osName\\":\\"$OS_NAME\\"}")"

REQ_ID="$(printf '%s' "$START_JSON" | sed -n 's/.*"requestId":"\\([^"]*\\)".*/\\1/p')"
CODE="$(printf '%s' "$START_JSON" | sed -n 's/.*"userCode":"\\([^"]*\\)".*/\\1/p')"
if [ -z "$REQ_ID" ]; then
  echo "CLI auth start failed: $START_JSON" >&2
  exit 1
fi
echo ""
echo "  Verification code: $CODE"
echo "  Check your inbox for $EMAIL and click 'Confirm & Sign In CLI'."
echo ""

i=0
while [ "$i" -lt 180 ]; do
  ST="$(curl -fsSL "$ORIGIN/api/auth/cli/status?req=$REQ_ID")"
  case "$ST" in
    *'"status":"approved"'*) break ;;
    *'"status":"expired"'*) echo "Sign-in expired." >&2; exit 1 ;;
  esac
  sleep 2
  i=$((i + 1))
done

CLAIM_JSON="$(curl -fsSL -X POST "$ORIGIN/api/auth/cli/claim" \\
  -H 'Content-Type: application/json' \\
  -d "{\\"requestId\\":\\"$REQ_ID\\",\\"verifier\\":\\"$VERIFIER\\"}")"
TOKEN="$(printf '%s' "$CLAIM_JSON" | sed -n 's/.*"token":"\\([^"]*\\)".*/\\1/p')"
if [ -z "$TOKEN" ]; then
  echo "Token claim failed: $CLAIM_JSON" >&2
  exit 1
fi

mkdir -p "$HOME/.config-buildrobots"
printf '%s\\n' "$TOKEN" > "$HOME/.config-buildrobots/token"
chmod 600 "$HOME/.config-buildrobots/token"

echo "==> Downloading git bundle from $ORIGIN/buildrobots/code/bundle..."
TMP_BUNDLE="$(mktemp)"
curl -fsSL -H "Authorization: Bearer $TOKEN" -o "$TMP_BUNDLE" "$ORIGIN/buildrobots/code/bundle"
git clone "$TMP_BUNDLE" "$DIR"
rm -f "$TMP_BUNDLE"
cd "$DIR"
git remote remove origin 2>/dev/null || true
git config buildrobots.origin "$ORIGIN"
git config buildrobots.repo "buildrobots"
mkdir -p .buildrobots
printf '%s\\n' "$TOKEN" > .buildrobots/token
chmod 600 .buildrobots/token

echo "==> Bootstrapping local .tools/ toolchain..."
./buildrobots.sh install
echo "==> Done! Run: cd $DIR && ./buildrobots.sh watch"
`;
}

export function renderInstallPs1(origin: string): string {
  return `$ErrorActionPreference = "Stop"
$Origin = if ($env:BUILDROBOTS_ORIGIN) { $env:BUILDROBOTS_ORIGIN } else { "${origin}" }
$Email = if ($env:BUILDROBOTS_EMAIL) { $env:BUILDROBOTS_EMAIL } else { Read-Host "Build Robots email (e.g. timcash@gmail.com)" }
$Dir = if ($env:BUILDROBOTS_DIR) { $env:BUILDROBOTS_DIR } else { "buildrobots" }

$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 32
$rng.GetBytes($bytes)
$verifier = ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
$sha = [System.Security.Cryptography.SHA256]::Create()
$challenge = ([System.BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($verifier))) -replace '-', '').ToLowerInvariant()

$startBody = @{
  email = $Email
  challengeHash = $challenge
  hostname = $env:COMPUTERNAME
  osName = "windows"
} | ConvertTo-Json

$start = Invoke-RestMethod -Method Post -Uri "$Origin/api/auth/cli/start" -ContentType "application/json" -Body $startBody
Write-Host ""
Write-Host "  Verification code: $($start.userCode)" -ForegroundColor Cyan
Write-Host "  Check your inbox for $Email and click 'Confirm & Sign In CLI'."
Write-Host ""

for ($i = 0; $i -lt 180; $i++) {
  $st = Invoke-RestMethod -Method Get -Uri "$Origin/api/auth/cli/status?req=$($start.requestId)"
  if ($st.status -eq "approved") { break }
  if ($st.status -eq "expired") { throw "CLI sign-in expired." }
  Start-Sleep -Seconds 2
}

$claimBody = @{ requestId = $start.requestId; verifier = $verifier } | ConvertTo-Json
$claim = Invoke-RestMethod -Method Post -Uri "$Origin/api/auth/cli/claim" -ContentType "application/json" -Body $claimBody
$token = $claim.token

$cfgDir = Join-Path $env:USERPROFILE ".config-buildrobots"
New-Item -ItemType Directory -Force -Path $cfgDir | Out-Null
Set-Content -Path (Join-Path $cfgDir "token") -Value $token -NoNewline

$bundlePath = Join-Path $env:TEMP "buildrobots.bundle"
Invoke-WebRequest -Uri "$Origin/buildrobots/code/bundle" -Headers @{ Authorization = "Bearer $token" } -OutFile $bundlePath
git clone $bundlePath $Dir
Remove-Item -Force $bundlePath
Set-Location $Dir
git remote remove origin 2>$null
git config buildrobots.origin $Origin
git config buildrobots.repo "buildrobots"
New-Item -ItemType Directory -Force -Path ".buildrobots" | Out-Null
Set-Content -Path ".buildrobots/token" -Value $token -NoNewline

Write-Host "==> Bootstrapping local .tools/ toolchain..."
.\\buildrobots.ps1 install
Write-Host "==> Done! Run: cd $Dir; .\\buildrobots.ps1 watch"
`;
}

function renderCodePortalHtml(origin: string, actor: string, state: CodeStatePayload): string {
  const rows = state.history.length
    ? state.history
        .map(
          (item) => `<tr>
            <td>REV ${item.rev}${item.rev === state.activeRev ? ' <span class="badge ok">MAIN LIVE</span>' : ""}</td>
            <td><code>${escapeHtml(item.sha.slice(0, 12))}</code></td>
            <td>${escapeHtml(item.authorEmail)}</td>
            <td>${escapeHtml(item.message)}</td>
            <td>${item.bundleKey ? `<a href="/buildrobots/code/bundle?rev=${item.rev}">bundle</a>` : "—"}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="5" style="color:#8f97a4">No code revisions pushed yet. Run <code>./buildrobots.sh code push</code>.</td></tr>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>buildrobots / code · R2 Code Portal</title>
  <style>
    :root{color-scheme:dark;--bg:#080a0d;--panel:#101318;--fg:#f3f5f8;--muted:#939aa5;--line:#232b38;--ok:#59d494;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
    *{box-sizing:border-box}
    body{margin:0;padding:20px;background:var(--bg);color:var(--fg);font:13px/1.5 var(--mono)}
    .wrap{max-width:980px;margin:0 auto;display:grid;gap:16px}
    .card{background:var(--panel);border:1px solid var(--line)}
    .head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--line);background:#0c0f14}
    .body{padding:16px;display:grid;gap:12px}
    a{color:#fff}
    .nav{display:flex;flex-wrap:wrap;gap:8px}
    .nav a{padding:6px 10px;border:1px solid #2b3545;text-decoration:none;font-size:11px;text-transform:uppercase}
    pre{margin:0;padding:12px;background:#080a0d;border:1px solid var(--line);overflow-x:auto}
    table{width:100%;border-collapse:collapse}
    th,td{text-align:left;padding:8px;border-bottom:1px solid #1b222e}
    th{color:var(--muted);font-size:11px;text-transform:uppercase}
    .badge{padding:2px 6px;border:1px solid #2e7d52;color:var(--ok);font-size:10px}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="head">
        <div><strong>buildrobots / code</strong> — Self-Hosted R2 Git Portal (Zero GitHub)</div>
        <div class="nav">
          <a href="https://test.buildrobots.us/">Test Workbench</a>
          <a href="/buildrobots/deployments">Deployments</a>
          <a href="/buildrobots/logs">Logs</a>
          <a href="/buildrobots/admin">Superuser Admin</a>
        </div>
      </div>
      <div class="body">
        <div>Signed in as <strong>${escapeHtml(actor)}</strong> · Active MAIN: <strong>REV ${state.activeRev}</strong> (<code>${escapeHtml(state.headSha.slice(0, 12) || "none")}</code>) · TEST Preview: <strong>${state.previewActive ? `STAGED (#${state.previewRev})` : "MATCHES MAIN"}</strong></div>
        <div><strong>Bootstrap a brand-new macOS / Linux machine (zero GitHub, zero Node):</strong></div>
        <pre>BUILDROBOTS_EMAIL=${escapeHtml(actor)} curl -fsSL ${escapeHtml(origin)}/buildrobots/code/install.sh | sh</pre>
        <div><strong>Bootstrap a brand-new Windows machine (PowerShell):</strong></div>
        <pre>$env:BUILDROBOTS_EMAIL="${escapeHtml(actor)}"; irm ${escapeHtml(origin)}/buildrobots/code/install.ps1 | iex</pre>
        <div>Downloads: <a href="/buildrobots/code/bundle">latest git bundle</a> · <a href="/buildrobots/code/manifest.json">manifest.json</a> · <a href="/buildrobots/code/install.sh">install.sh</a> · <a href="/buildrobots/code/install.ps1">install.ps1</a></div>
      </div>
    </div>
    <div class="card">
      <div class="head"><strong>Revision History</strong></div>
      <div class="body">
        <table>
          <thead><tr><th>Rev</th><th>Commit</th><th>Author</th><th>Message</th><th>Bundle</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function renderDeploymentsHtml(actor: string, state: CodeStatePayload): string {
  const rows = state.history.length
    ? state.history
        .map(
          (item) => `<tr>
            <td><strong>REV ${item.rev}</strong>${item.rev === state.activeRev ? ' <span class="badge ok">MAIN LIVE</span>' : ""}</td>
            <td><code>${escapeHtml(item.sha.slice(0, 12))}</code></td>
            <td>${escapeHtml(item.authorEmail)}</td>
            <td>${escapeHtml(item.message)}</td>
            <td>${escapeHtml(item.createdAt)}</td>
            <td>${item.rev === state.activeRev ? "Active" : `<button class="btn" data-rollback="${item.rev}">Rollback / Switch</button>`}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="6" style="color:#8f97a4">No deployments recorded yet. Push to TEST and click Deploy on test.buildrobots.us.</td></tr>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <title>buildrobots / deployments</title>
  <style>
    :root{color-scheme:dark;--bg:#080a0d;--panel:#101318;--fg:#f3f5f8;--muted:#939aa5;--line:#232b38;--ok:#59d494;--err:#ff6b78;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
    *{box-sizing:border-box}
    body{margin:0;padding:20px;background:var(--bg);color:var(--fg);font:13px/1.5 var(--mono)}
    .wrap{max-width:1020px;margin:0 auto;display:grid;gap:16px}
    .card{background:var(--panel);border:1px solid var(--line)}
    .head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--line);background:#0c0f14}
    .body{padding:16px;display:grid;gap:12px}
    .nav{display:flex;flex-wrap:wrap;gap:8px}
    .nav a,.btn{display:inline-flex;align-items:center;min-height:36px;padding:0 12px;border:1px solid #2b3545;background:#161b23;color:#fff;text-decoration:none;font:600 11px/1 var(--mono);text-transform:uppercase;cursor:pointer}
    .btn.primary{background:#fff;color:#080a0d;border-color:#fff}
    table{width:100%;border-collapse:collapse}
    th,td{text-align:left;padding:8px;border-bottom:1px solid #1b222e}
    th{color:var(--muted);font-size:11px;text-transform:uppercase}
    .badge.ok{padding:2px 6px;border:1px solid #2e7d52;color:var(--ok);font-size:10px}
    #msg{min-height:18px;color:var(--ok)}
    #msg.err{color:var(--err)}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="head">
        <div><strong>buildrobots / deployments</strong> — TEST &amp; MAIN Promotion / Instant Rollback</div>
        <div class="nav">
          <a href="https://test.buildrobots.us/">Test Workbench</a>
          <a href="/buildrobots/code">Code Portal</a>
          <a href="/buildrobots/admin">Superuser Admin</a>
        </div>
      </div>
      <div class="body">
        <div>Signed in as <strong>${escapeHtml(actor)}</strong> · Active MAIN: <strong>REV ${state.activeRev}</strong> · TEST Preview: <strong>${state.previewActive ? `STAGED #${state.previewRev} (${escapeHtml(state.previewMessage)})` : "None (matches MAIN)"}</strong></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${state.previewActive ? '<button class="btn primary" id="btn-promote">Promote TEST -> MAIN (Test-Gated)</button><button class="btn" id="btn-discard">Discard TEST Preview</button>' : ""}
        </div>
        <div id="msg"></div>
        <table>
          <thead><tr><th>Rev</th><th>Commit</th><th>Author</th><th>Message</th><th>Timestamp</th><th>Action</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  </div>
  <script>
    const msg = document.getElementById("msg");
    async function act(url, method, body) {
      msg.className = "";
      msg.textContent = "Working...";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        msg.className = "err";
        msg.textContent = data.error || ("HTTP " + res.status);
        return;
      }
      location.reload();
    }
    const pBtn = document.getElementById("btn-promote");
    if (pBtn) pBtn.addEventListener("click", () => act("/api/code/promote", "POST", {}));
    const dBtn = document.getElementById("btn-discard");
    if (dBtn) dBtn.addEventListener("click", () => act("/api/code/preview", "DELETE"));
    document.querySelectorAll("[data-rollback]").forEach((btn) => {
      btn.addEventListener("click", () => act("/api/code/rollback", "POST", { rev: Number(btn.getAttribute("data-rollback")) }));
    });
  </script>
</body>
</html>`;
}

/**
 * Serves dynamic R2-backed assets for either the isolated `TEST` preview lane
 * or a promoted `MAIN` revision, falling back to bundled `env.ASSETS` when no
 * R2 manifest overrides the path.
 */
export async function tryServeLaneAsset(
  request: Request,
  env: LiveCodeEnv,
  mode: "main" | "test",
): Promise<Response | null> {
  if (!env.REGISTRY || !env.SITE_CATALOG) return null;
  if (request.method !== "GET" && request.method !== "HEAD") return null;

  try {
    const catalogStub = getCatalogStub(env, "global");
    if (!catalogStub) return null;

    const stateRes = await catalogStub.fetch("https://catalog.internal/code/state");
    if (!stateRes.ok) return null;
    const state = (await stateRes.json()) as CodeStatePayload;

    const manifestKey =
      mode === "test"
        ? (state.previewManifestKey || state.manifestKey)
        : state.manifestKey;
    if (!manifestKey) return null;

    const manifestObj = await env.REGISTRY.get(manifestKey);
    if (!manifestObj) return null;
    const manifest = JSON.parse(await manifestObj.text()) as LiveManifest;

    const url = new URL(request.url);
    const candidates: string[] = [];
    const p = url.pathname;
    candidates.push(p);
    if (p.endsWith("/")) {
      candidates.push(`${p}index.html`);
    } else if (!p.includes(".")) {
      candidates.push(`${p}/index.html`);
    }

    let entry: LiveManifestFile | undefined;
    for (const cand of candidates) {
      const clean = cand.replace(/^\/+/, "");
      entry = manifest.files[cand] ?? manifest.files[clean];
      if (entry) break;
    }
    if (!entry || !SHA256_RE.test(entry.sha256)) return null;

    const blobKey = `live/blobs/${entry.sha256}`;
    const rangeHeader = request.headers.get("Range");
    const isMedia = /\.(mp4|webm|mov|m4v|mp3|ogg|wav)$/i.test(p);

    if (isMedia && rangeHeader && request.method === "GET") {
      const head = await env.REGISTRY.head(blobKey);
      if (!head) return null;
      const total = head.size ?? entry.size ?? 0;
      const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (m && total > 0) {
        let start = m[1] ? Number(m[1]) : 0;
        let end = m[2] ? Number(m[2]) : total - 1;
        if (!m[1] && m[2]) {
          const suffix = Number(m[2]);
          start = Math.max(0, total - suffix);
          end = total - 1;
        }
        if (end >= total) end = total - 1;
        if (start >= total || start > end || start < 0) {
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${total}`, "Accept-Ranges": "bytes" },
          });
        }
        const length = end - start + 1;
        const partial = await env.REGISTRY.get(blobKey, { range: { offset: start, length } });
        if (!partial) return null;
        const headers = new Headers();
        headers.set("Content-Type", entry.contentType || partial.httpMetadata?.contentType || "application/octet-stream");
        headers.set("Accept-Ranges", "bytes");
        headers.set("Content-Range", `bytes ${start}-${end}/${total}`);
        headers.set("Content-Length", String(length));
        headers.set("Cache-Control", mode === "test" ? "no-store" : "public, max-age=3600");
        headers.set("X-BuildRobots-Lane", mode === "test" && state.previewActive ? `test-preview-${state.previewRev}` : `main-rev-${state.activeRev}`);
        headers.set("X-Content-Type-Options", "nosniff");
        return new Response(partial.body, { status: 206, headers });
      }
    }

    const blob = await env.REGISTRY.get(blobKey);
    if (!blob) return null;

    const headers = new Headers();
    headers.set("Content-Type", entry.contentType || blob.httpMetadata?.contentType || "application/octet-stream");
    if (isMedia) {
      headers.set("Accept-Ranges", "bytes");
      const contentLen = blob.size ?? entry.size;
      if (typeof contentLen === "number" && contentLen > 0) {
        headers.set("Content-Length", String(contentLen));
      }
    }
    headers.set("Cache-Control", mode === "test" ? "no-store" : isMedia ? "public, max-age=3600" : "public, max-age=0, must-revalidate");
    headers.set("X-BuildRobots-Lane", mode === "test" && state.previewActive ? `test-preview-${state.previewRev}` : `main-rev-${state.activeRev}`);
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(request.method === "HEAD" ? null : blob.body, { status: 200, headers });
  } catch {
    return null;
  }
}

export async function handleLiveCodeRoute(
  request: Request,
  env: LiveCodeEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  const isPortalPath =
    path === "/buildrobots/code" ||
    path.startsWith("/buildrobots/code/") ||
    path === "/buildrobots/deployments" ||
    path === "/buildrobots/deployments/" ||
    path === "/buildrobots/logs" ||
    path.startsWith("/buildrobots/logs/");
  const isCodeApi = path.startsWith("/api/code/");

  if (!isPortalPath && !isCodeApi) return null;

  // Publicly fetchable bootstrap scripts (they perform PKCE auth before downloading any bundle)
  if (path === "/buildrobots/code/install.sh" && (request.method === "GET" || request.method === "HEAD")) {
    return new Response(request.method === "HEAD" ? null : renderInstallSh(url.origin), {
      status: 200,
      headers: {
        "Content-Type": "text/x-shellscript; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  if (path === "/buildrobots/code/install.ps1" && (request.method === "GET" || request.method === "HEAD")) {
    return new Response(request.method === "HEAD" ? null : renderInstallPs1(url.origin), {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const auth = await authenticateCliOrSession(request, env);
  if (!auth.ok) {
    if (isPortalPath && !wantsJson(request, url) && isMagicLinkEnabledForHost(env, url.hostname.toLowerCase())) {
      const h = secHeaders("text/plain; charset=utf-8");
      h.set("Location", buildLoginRedirectUrl(url));
      return new Response(null, { status: 302, headers: h });
    }
    return jsonResp({ ok: false, error: auth.error }, auth.status);
  }

  const catalogStub = getCatalogStub(env, "global");
  const testCatalogStub = getCatalogStub(env, "test:global");
  const loadState = async (): Promise<CodeStatePayload> => {
    if (!catalogStub) {
      return {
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
    }
    const res = await catalogStub.fetch("https://catalog.internal/code/state");
    return (await res.json()) as CodeStatePayload;
  };

  // --- Portal HTML & Downloads ---
  if (path === "/buildrobots/code" || path === "/buildrobots/code/") {
    if (!auth.isSuperuser && !auth.scopes.includes("code:pull")) {
      return jsonResp({ ok: false, error: "Code pull permission required." }, 403);
    }
    const state = await loadState();
    if (wantsJson(request, url)) return jsonResp({ ok: true, ...state });
    return htmlResp(renderCodePortalHtml(url.origin, auth.email, state));
  }

  if (path === "/buildrobots/code/manifest.json" && request.method === "GET") {
    if (!auth.isSuperuser && !auth.scopes.includes("code:pull")) {
      return jsonResp({ ok: false, error: "Code pull permission required." }, 403);
    }
    const state = await loadState();
    return jsonResp({
      ok: true,
      repo: "buildrobots",
      origin: url.origin,
      activeRev: state.activeRev,
      headRev: state.headRev,
      headSha: state.headSha,
      bundleUrl: `${url.origin}/buildrobots/code/bundle`,
      installShUrl: `${url.origin}/buildrobots/code/install.sh`,
      installPs1Url: `${url.origin}/buildrobots/code/install.ps1`,
      previewActive: state.previewActive,
      previewRev: state.previewRev,
      updatedAt: state.updatedAt,
    });
  }

  if (path === "/buildrobots/code/bundle" && request.method === "GET") {
    if (!auth.isSuperuser && !auth.scopes.includes("code:pull")) {
      return jsonResp({ ok: false, error: "Code pull permission required." }, 403);
    }
    if (!env.REGISTRY) return jsonResp({ ok: false, error: "REGISTRY R2 bucket not configured." }, 503);
    const state = await loadState();
    const revParam = Number(url.searchParams.get("rev") ?? "0");
    const targetKey =
      revParam > 0
        ? (state.history.find((h) => h.rev === revParam)?.bundleKey ?? "")
        : (state.history.find((h) => Boolean(h.bundleKey))?.bundleKey || state.bundleKey || "");
    if (!targetKey) {
      return jsonResp({ ok: false, error: "No git bundle uploaded yet. Run `./buildrobots.sh code push`." }, 404);
    }
    const obj = await env.REGISTRY.get(targetKey);
    if (!obj) return jsonResp({ ok: false, error: "Bundle object missing in R2." }, 404);
    return new Response(obj.body, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="buildrobots.bundle"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (path === "/buildrobots/deployments" || path === "/buildrobots/deployments/") {
    if (!auth.isSuperuser && !auth.scopes.includes("code:push")) {
      return jsonResp({ ok: false, error: "Editor or superuser role required." }, 403);
    }
    const state = await loadState();
    if (wantsJson(request, url)) return jsonResp({ ok: true, ...state });
    return htmlResp(renderDeploymentsHtml(auth.email, state));
  }

  if (path === "/buildrobots/logs" || path === "/buildrobots/logs/") {
    if (!auth.isSuperuser && !auth.scopes.includes("logs:read")) {
      return jsonResp({ ok: false, error: "Logs read permission required." }, 403);
    }
    const stub = testCatalogStub ?? catalogStub;
    const logsData = stub
      ? ((await (await stub.fetch("https://catalog.internal/test-control/logs")).json()) as {
          logs?: Array<Record<string, unknown>>;
        })
      : { logs: [] };
    if (wantsJson(request, url)) return jsonResp({ ok: true, logs: logsData.logs ?? [] });
    const rows = (logsData.logs ?? [])
      .map(
        (l) => `<tr>
          <td><a href="/buildrobots/logs/${escapeHtml(String(l.id ?? ""))}">${escapeHtml(String(l.id ?? ""))}</a></td>
          <td>${escapeHtml(String(l.mode ?? "test"))}</td>
          <td>${escapeHtml(String(l.passed ?? 0))}/${escapeHtml(String(l.total ?? 0))}</td>
          <td>${escapeHtml(String(l.createdAt ?? ""))}</td>
        </tr>`,
      )
      .join("");
    return htmlResp(`<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>buildrobots / logs</title><style>body{margin:0;padding:20px;background:#080a0d;color:#f3f5f8;font:13px/1.5 ui-monospace,monospace}a{color:#fff}table{width:100%;max-width:960px;border-collapse:collapse}th,td{text-align:left;padding:8px;border-bottom:1px solid #232b38}</style></head><body><h2>buildrobots / logs</h2><p><a href="https://test.buildrobots.us/">Test Workbench</a> · <a href="/buildrobots/admin">Superuser Admin</a></p><table><thead><tr><th>Run ID</th><th>Mode</th><th>Result</th><th>Time</th></tr></thead><tbody>${rows || '<tr><td colspan="4">No test runs logged yet.</td></tr>'}</tbody></table></body></html>`);
  }

  const logIdMatch = path.match(/^\/buildrobots\/logs\/([a-zA-Z0-9_-]{6,64})$/);
  if (logIdMatch && request.method === "GET") {
    if (!auth.isSuperuser && !auth.scopes.includes("logs:read")) {
      return jsonResp({ ok: false, error: "Logs read permission required." }, 403);
    }
    for (const stub of [testCatalogStub, catalogStub]) {
      if (!stub) continue;
      const res = await stub.fetch(`https://catalog.internal/test-control/logs/${logIdMatch[1]}`);
      if (res.ok) {
        return new Response(await res.text(), {
          status: 200,
          headers: secHeaders("application/json; charset=utf-8"),
        });
      }
    }
    return jsonResp({ ok: false, error: "Log not found." }, 404);
  }

  // --- API: /api/code/* ---
  if (path === "/api/code/state" && request.method === "GET") {
    return jsonResp({ ok: true, ...(await loadState()) });
  }

  // Batch missing-blob check: POST /api/code/blobs/missing -> 1 fast round-trip for sub-second delta pushes.
  if (path === "/api/code/blobs/missing" && request.method === "POST") {
    if (!auth.isSuperuser && !auth.scopes.includes("code:push")) {
      return jsonResp({ ok: false, error: "Editor role (code:push) required." }, 403);
    }
    if (!env.REGISTRY) return jsonResp({ ok: false, error: "REGISTRY R2 bucket not configured." }, 503);
    const body = (await request.json().catch(() => null)) as { hashes?: unknown } | null;
    if (!Array.isArray(body?.hashes)) {
      return jsonResp({ ok: false, error: "hashes array required." }, 400);
    }
    const uniqueHashes = Array.from(
      new Set(
        body.hashes
          .filter((h): h is string => typeof h === "string" && SHA256_RE.test(h))
          .slice(0, 2000),
      ),
    );
    const known = new Set<string>();
    try {
      const state = await loadState();
      const manifestKeys = Array.from(new Set([state.previewManifestKey, state.manifestKey].filter(Boolean)));
      for (const mk of manifestKeys) {
        const obj = await env.REGISTRY.get(mk);
        if (!obj) continue;
        const parsed = JSON.parse(await obj.text()) as LiveManifest;
        for (const f of Object.values(parsed.files || {})) {
          if (f?.sha256) known.add(f.sha256);
        }
      }
    } catch {
      // Fall back to direct R2 head checks below.
    }
    const unchecked = uniqueHashes.filter((h) => !known.has(h));
    const missing: string[] = [];
    for (let i = 0; i < unchecked.length; i += 24) {
      const batch = unchecked.slice(i, i + 24);
      const results = await Promise.all(
        batch.map(async (h) => ({ h, exists: Boolean(await env.REGISTRY!.head(`live/blobs/${h}`)) })),
      );
      for (const r of results) {
        if (!r.exists) missing.push(r.h);
      }
    }
    return jsonResp({
      ok: true,
      missing,
      cached: uniqueHashes.length - missing.length,
      checked: uniqueHashes.length,
    });
  }

  // Content-addressed blob check/upload: /api/code/blobs/:sha256
  const blobMatch = path.match(/^\/api\/code\/blobs\/([a-f0-9]{64})$/);
  if (blobMatch) {
    if (!auth.isSuperuser && !auth.scopes.includes("code:push")) {
      return jsonResp({ ok: false, error: "Editor role (code:push) required." }, 403);
    }
    if (!env.REGISTRY) return jsonResp({ ok: false, error: "REGISTRY R2 bucket not configured." }, 503);
    const key = `live/blobs/${blobMatch[1]}`;
    if (request.method === "HEAD") {
      const head = await env.REGISTRY.head(key);
      return new Response(null, { status: head ? 200 : 404 });
    }
    if (request.method === "PUT") {
      const data = await request.arrayBuffer();
      const ct = request.headers.get("Content-Type") || "application/octet-stream";
      await env.REGISTRY.put(key, data, { httpMetadata: { contentType: ct } });
      return jsonResp({ ok: true, sha256: blobMatch[1], size: data.byteLength }, 201);
    }
    return jsonResp({ ok: false, error: "Use HEAD or PUT." }, 405);
  }

  // Git bundle upload: PUT /api/code/bundle?sha=...&message=...
  if (path === "/api/code/bundle" && request.method === "PUT") {
    if (!auth.isSuperuser && !auth.scopes.includes("code:push")) {
      return jsonResp({ ok: false, error: "Editor role (code:push) required." }, 403);
    }
    if (!env.REGISTRY || !catalogStub) {
      return jsonResp({ ok: false, error: "REGISTRY and SITE_CATALOG bindings required." }, 503);
    }
    const sha = (url.searchParams.get("sha") ?? `sha-${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 64);
    const message = (url.searchParams.get("message") ?? "Code bundle upload").slice(0, 200);
    const bundleKey = `live/bundles/${sha}.bundle`;
    const buf = await request.arrayBuffer();
    if (buf.byteLength === 0) return jsonResp({ ok: false, error: "Empty git bundle." }, 400);
    await env.REGISTRY.put(bundleKey, buf, { httpMetadata: { contentType: "application/octet-stream" } });
    const record = url.searchParams.get("record") !== "0";
    if (record) {
      const recRes = await catalogStub.fetch("https://catalog.internal/code/record-bundle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sha, bundleKey, authorEmail: auth.email, message }),
      });
      return jsonResp({ ok: true, sha, bundleKey, size: buf.byteLength, ...(await recRes.json()) }, 201);
    }
    return jsonResp({ ok: true, sha, bundleKey, size: buf.byteLength }, 201);
  }

  // TEST preview lane publish (MAIN untouched!)
  if (path === "/api/code/preview" && request.method === "POST") {
    if (!auth.isSuperuser && !auth.scopes.includes("code:push")) {
      return jsonResp({ ok: false, error: "Editor role (code:push) required." }, 403);
    }
    if (!env.REGISTRY || !catalogStub) {
      return jsonResp({ ok: false, error: "REGISTRY and SITE_CATALOG bindings required." }, 503);
    }
    const body = (await request.json().catch(() => null)) as {
      sha?: string;
      message?: string;
      files?: Record<string, LiveManifestFile>;
    } | null;
    if (!body?.files || typeof body.files !== "object") {
      return jsonResp({ ok: false, error: "files manifest is required." }, 400);
    }
    const sha = (body.sha ?? "test-live").trim() || "test-live";
    const manifestKey = `live/manifests/preview-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.json`;
    const manifest: LiveManifest = { sha, files: body.files, createdAt: new Date().toISOString() };
    await env.REGISTRY.put(manifestKey, JSON.stringify(manifest), {
      httpMetadata: { contentType: "application/json" },
    });
    const res = await catalogStub.fetch("https://catalog.internal/code/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        manifestKey,
        sha,
        authorEmail: auth.email,
        message: body.message ?? "TEST preview edit",
      }),
    });
    return jsonResp(await res.json(), res.status);
  }

  // Discard unpromoted TEST preview
  if (path === "/api/code/preview" && request.method === "DELETE") {
    if (!auth.isSuperuser && !auth.scopes.includes("code:push")) {
      return jsonResp({ ok: false, error: "Editor role (code:push) required." }, 403);
    }
    if (!catalogStub) return jsonResp({ ok: false, error: "SITE_CATALOG binding required." }, 503);
    const res = await catalogStub.fetch("https://catalog.internal/code/preview", { method: "DELETE" });
    return jsonResp(await res.json(), res.status);
  }

  // Test-gated atomic promote TEST -> MAIN (HTTP 409 unless live tests passed!)
  if (path === "/api/code/promote" && request.method === "POST") {
    if (!auth.isSuperuser && !auth.scopes.includes("code:push")) {
      return jsonResp({ ok: false, error: "Editor role (code:push) required." }, 403);
    }
    if (!catalogStub) return jsonResp({ ok: false, error: "SITE_CATALOG binding required." }, 503);
    const body = (await request.json().catch(() => ({}))) as {
      sha?: string;
      bundleKey?: string;
      message?: string;
      force?: boolean;
    };
    const forceAllowed = Boolean(body.force && auth.isSuperuser);
    if (!forceAllowed) {
      const snapRes = await catalogStub.fetch("https://catalog.internal/test-control/snapshot");
      const snapData = (await snapRes.json().catch(() => ({ snapshot: null }))) as {
        snapshot?: { pipeline?: { gateUnlocked?: boolean; failed?: number; passed?: number } } | null;
      };
      const pipe = snapData.snapshot?.pipeline;
      if (!pipe || !pipe.gateUnlocked || (pipe.failed ?? 0) > 0 || (pipe.passed ?? 0) < 1) {
        return jsonResp(
          {
            ok: false,
            error: "Deploy to MAIN blocked (HTTP 409): run live tests on TEST mode first and verify 100% pass before deploying to MAIN.",
          },
          409,
        );
      }
    }

    let bundleKey = "";
    if (typeof body.bundleKey === "string" && BUNDLE_KEY_RE.test(body.bundleKey.trim()) && env.REGISTRY) {
      const candidate = body.bundleKey.trim();
      if (await env.REGISTRY.head(candidate)) bundleKey = candidate;
    }

    const res = await catalogStub.fetch("https://catalog.internal/code/promote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sha: body.sha ?? "",
        bundleKey,
        authorEmail: auth.email,
        message: body.message ?? "",
      }),
    });
    return jsonResp(await res.json(), res.status);
  }

  // Instant <50ms rollback / roll-forward
  if (path === "/api/code/rollback" && request.method === "POST") {
    if (!auth.isSuperuser && !auth.scopes.includes("code:rollback")) {
      return jsonResp({ ok: false, error: "Rollback permission required." }, 403);
    }
    if (!catalogStub) return jsonResp({ ok: false, error: "SITE_CATALOG binding required." }, 503);
    const body = (await request.json().catch(() => ({}))) as { rev?: number };
    const res = await catalogStub.fetch("https://catalog.internal/code/rollback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rev: body.rev, by: auth.email }),
    });
    return jsonResp(await res.json(), res.status);
  }

  return null;
}
