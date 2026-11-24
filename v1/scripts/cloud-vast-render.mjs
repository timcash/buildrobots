#!/usr/bin/env node
/**
 * Cloud VM + Vast.ai GPU Blender Edit & Render Pipeline for Build Robots
 *
 * Orchestrates:
 *   1. Resolve/download .blend (Google Drive URL/ID or local path)
 *   2. Inspect .blend object & material names (handles zstd-compressed Blender 4/5 files)
 *   3. Invoke official `claude` or `codex` CLI to author a Blender 5.2 Python edit script
 *   4. Auto-route to closest healthy Cloud VM (vm-us / vm-eu / vm-asia) via Dialtone mesh
 *   5. Cloud VM rents a verified Vast.ai CUDA GPU (<= $0.40/hr), installs Blender 5.2.4,
 *      applies the edit script, renders 1280x720 Cycles GPU PNG, pulls PNG + edited .blend
 *      back over Dialtone QUIC, and ALWAYS destroys the rented Vast.ai instance in finally.
 */

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

const BLENDER_URL = "https://download.blender.org/release/Blender5.2/blender-5.2.4-linux-x64.tar.xz";

function runCmd(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 25 * 1024 * 1024,
    ...opts,
  });
}

function decodeBase64Url(str) {
  const norm = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = "===".slice((norm.length + 3) % 4);
  return Buffer.from(norm + pad, "base64").toString("utf8");
}

function extractMessageText(payload) {
  if (!payload) return "";
  const parts = [];
  if (payload.body?.data) parts.push(decodeBase64Url(payload.body.data));
  if (Array.isArray(payload.parts)) {
    for (const p of payload.parts) parts.push(extractMessageText(p));
  }
  return parts.join("\n");
}

async function getGooglePersonalAccessToken() {
  const cfgDir = resolve(homedir(), ".config/timcash-auth");
  const clientRaw = JSON.parse(readFileSync(resolve(cfgDir, "google-oauth-client.json"), "utf8"));
  const tokenRaw = JSON.parse(readFileSync(resolve(cfgDir, "google-personal-token.json"), "utf8"));
  const client = clientRaw.installed || clientRaw.web || clientRaw;
  const body = new URLSearchParams({
    client_id: client.client_id,
    client_secret: client.client_secret,
    refresh_token: tokenRaw.refresh_token,
    grant_type: "refresh_token",
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error(`Google OAuth refresh failed: ${JSON.stringify(data)}`);
  return data.access_token;
}

export async function acquireBuildrobotsSessionCookie(origin, email = "timcash@gmail.com") {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const startedSec = Math.floor(Date.now() / 1000) - 5;
  const reqRes = await fetch(`${cleanOrigin}/api/auth/request-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: cleanOrigin },
    body: JSON.stringify({ email, next: "/render/" }),
  });
  if (!reqRes.ok) {
    throw new Error(`Magic-link request failed (HTTP ${reqRes.status}): ${await reqRes.text()}`);
  }

  const escapedOrigin = cleanOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`${escapedOrigin}/auth/verify\\?token=([A-Za-z0-9._~%-]+)`, "g");
  const deadline = Date.now() + 70_000;
  let token = null;

  while (Date.now() < deadline && !token) {
    await new Promise((r) => setTimeout(r, 2500));
    const accessToken = await getGooglePersonalAccessToken();
    const q = encodeURIComponent("from:login@buildrobots.us newer_than:1d");
    const lr = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=5`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!lr.ok) continue;
    const ld = await lr.json();
    for (const m of ld.messages || []) {
      const mr = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=full`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!mr.ok) continue;
      const text = extractMessageText((await mr.json()).payload);
      for (const match of text.matchAll(regex)) {
        const tk = decodeURIComponent(match[1]);
        try {
          const claims = JSON.parse(decodeBase64Url(tk.split(".")[0]));
          if (claims.sub === email && typeof claims.iat === "number" && claims.iat >= startedSec) {
            token = tk;
            break;
          }
        } catch {
          // ignore
        }
      }
      if (token) break;
    }
  }
  if (!token) throw new Error(`Timed out waiting for magic-link email for ${email}`);

  const vr = await fetch(`${cleanOrigin}/api/auth/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: cleanOrigin },
    body: JSON.stringify({ token }),
    redirect: "manual",
  });
  const setCookie = vr.headers.get("set-cookie") || "";
  const cookie = setCookie.split(";")[0];
  if (!vr.ok || !cookie) throw new Error(`Failed to verify magic-link token (HTTP ${vr.status})`);
  return cookie;
}

function shortestMeshRtts(selfNode, rttMap) {
  const adj = new Map();
  const addEdge = (u, v, w) => {
    if (!adj.has(u)) adj.set(u, []);
    adj.get(u).push([v, w]);
  };
  for (const [edge, w] of Object.entries(rttMap || {})) {
    const parts = edge.split("<->");
    if (parts.length !== 2 || !Number.isFinite(Number(w))) continue;
    addEdge(parts[0], parts[1], Number(w));
    addEdge(parts[1], parts[0], Number(w));
  }
  const dist = new Map([[selfNode, 0]]);
  const visited = new Set();
  while (true) {
    let best = null;
    let bestD = Infinity;
    for (const [node, d] of dist.entries()) {
      if (!visited.has(node) && d < bestD) {
        best = node;
        bestD = d;
      }
    }
    if (!best) break;
    visited.add(best);
    for (const [nxt, w] of adj.get(best) || []) {
      const nd = bestD + w;
      if (nd < (dist.get(nxt) ?? Infinity)) dist.set(nxt, nd);
    }
  }
  return dist;
}

export async function resolveClosestCloudVm(requested = "auto") {
  if (requested && requested !== "auto") return { node: requested, rttMs: null };
  const res = await fetch("http://127.0.0.1:8788/api/mesh", { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Dialtone mesh API failed: HTTP ${res.status}`);
  const mesh = await res.json();
  const selfNode = mesh.self_node || mesh.mesh_config?.node_name || "";
  const distMap = shortestMeshRtts(selfNode, mesh.mesh_rtt_ms || {});
  const candidates = [];
  for (const n of mesh.nodes || []) {
    const name = n.node || n.name || "";
    if (!name || name === selfNode) continue;
    if ((n.os || "").toLowerCase() !== "linux") continue;
    if (!/^vm-/i.test(name)) continue;
    const diskPct = Number(n.stats?.disk_percent ?? 0);
    if (diskPct >= 92) continue;
    const rttMs = distMap.has(name) ? Math.round(distMap.get(name) * 10) / 10 : 9999;
    candidates.push({ node: name, rttMs, diskPct });
  }
  candidates.sort((a, b) => a.rttMs - b.rttMs);
  if (!candidates.length) throw new Error("No healthy Linux cloud VM (vm-*) found in Dialtone mesh");
  return candidates[0];
}

export function extractDriveId(blendOrScene) {
  const s = String(blendOrScene || "").trim();
  const m = /\/file\/d\/([a-zA-Z0-9_-]{15,})/.exec(s);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(s) && !s.includes(".")) return s;
  return "";
}

export function resolveAndDownloadBlend(job, workDir) {
  mkdirSync(workDir, { recursive: true });
  const localRaw = String(job.blend || "").trim();
  if (localRaw && existsSync(localRaw)) {
    return { path: localRaw, filename: basename(localRaw) };
  }
  const driveId = extractDriveId(job.blend) || extractDriveId(job.scene_id);
  if (!driveId) {
    throw new Error(`Could not resolve .blend file from blend="${job.blend}" scene_id="${job.scene_id}"`);
  }
  let filename = `${driveId}.blend`;
  try {
    const info = runCmd("gdrive", ["readonly", "info", driveId], { timeout: 30_000 });
    const nm = /^Name:\s*(.+)$/m.exec(info);
    if (nm && nm[1].trim()) filename = nm[1].trim();
  } catch {
    // Keep fallback filename
  }
  const outPath = join(workDir, filename);
  runCmd("gdrive", ["readonly", "download", driveId, "--out", outPath], { timeout: 120_000 });
  if (!existsSync(outPath)) throw new Error(`Failed to download Drive file ${driveId}`);
  return { path: outPath, filename, driveId };
}

export function inspectBlendNames(blendPath) {
  try {
    const py = `
import zstandard, re, io, json, sys
raw = open(sys.argv[1], 'rb').read()
data = zstandard.ZstdDecompressor().stream_reader(io.BytesIO(raw)).read() if raw[:4] == b'\\x28\\xb5\\x2f\\xfd' else raw
names = sorted(set(m.decode('ascii') for m in re.findall(rb'(?:OB|ME)([a-zA-Z0-9_.\\-:]{3,60})\\x00', data) if not m.startswith((b'JECT_', b'SH_', b'D_', b'NT_', b'NU_'))))
print(json.dumps(names[:120]))
`;
    const out = runCmd("uv", ["run", "--with", "zstandard", "python3", "-c", py, blendPath], { timeout: 30_000 });
    return JSON.parse(out.trim() || "[]");
  } catch {
    return [];
  }
}

export async function generateBlenderEditScript(job, sceneFilename, objectNames, workDir) {
  const requestedAgent = (job.agent || "claude").trim().toLowerCase();
  const requestedModel = (job.model || "").trim();
  const effort = (job.effort || "").trim();

  const prompt = [
    `Write a complete, standalone, error-free Blender 5.2 Python script (bpy) to edit "${sceneFilename}" according to this user request:`,
    `USER REQUEST: ${job.prompt}`,
    "",
    objectNames.length
      ? `Detected object/mesh names inside ${sceneFilename}:\n${objectNames.join(", ")}`
      : `Inspect bpy.data.objects dynamically at runtime inside the script.`,
    "",
    "Strict requirements for the Python script:",
    "- Must run headlessly with `blender -b input.blend --python edit_scene.py` (NO GUI/viewport ops that fail in background mode).",
    "- Use Principled BSDF materials (`bsdf = mat.node_tree.nodes.get('Principled BSDF')`). Use Blender 4/5 safe input names (`Base Color`, `Metallic`, `Roughness`, `Coat Weight`).",
    "- Apply distinct, realistic, industrial PBR colors/materials cleanly to the scene's mesh objects based on their names/roles (e.g. machined aluminum robot links, AMR signal red accents, matte dark charcoal steel base/H-frame/floor, steel fixture tables, copper/brass torch nozzle & hardware, rich contrast).",
    "- Ensure clean studio lighting (world background + 3-point area lights if lighting is dim or missing) and ensure an active camera nicely frames all mesh objects so the render is bright, sharp, and well-composed.",
    "- Save the updated scene to `os.environ.get('OUT_BLEND', '/tmp/br/edited.blend')` via `bpy.ops.wm.save_as_mainfile(filepath=...)`.",
    "- Print a concise `EDIT_SUMMARY: ...` line describing the exact materials/changes applied.",
    "- Output ONLY the Python code inside a single ```python ... ``` fenced block and nothing else.",
  ].join("\n");

  const runHarness = (agent, model, eff) => {
    let bin;
    let args;
    if (agent === "codex") {
      bin = process.env.CODEX_BIN || "codex";
      args = ["exec", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check"];
      const codexModel = model || process.env.CODEX_FALLBACK_MODEL || "gpt-6-astra";
      args.push("--model", codexModel);
      if (eff) args.push("-c", `model_reasoning_effort="${eff}"`);
      args.push(prompt);
    } else {
      bin = process.env.CLAUDE_BIN || "claude";
      args = ["-p", prompt, "--dangerously-skip-permissions", "--output-format", "text"];
      if (model) args.push("--model", model);
      if (eff) args.push("--effort", eff);
    }

    return new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(bin, args, { cwd: workDir, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
      child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
      child.once("error", rejectPromise);
      child.once("exit", (code) => {
        if (code === 0 && !/model_not_found|Failed to authenticate|OAuth session expired/i.test(stdout + stderr)) {
          resolvePromise(stdout);
        } else {
          rejectPromise(new Error(`${bin} exited ${code}: ${(stderr || stdout).slice(-600)}`));
        }
      });
    });
  };

  const attempts =
    requestedAgent === "codex"
      ? [
          { agent: "codex", model: requestedModel || "gpt-6-astra", effort: effort || "medium" },
          { agent: "codex", model: "gpt-6-astra", effort: "medium" },
          { agent: "claude", model: "sonnet", effort: "medium" },
        ]
      : [
          { agent: "claude", model: requestedModel, effort },
          { agent: "codex", model: process.env.CODEX_FALLBACK_MODEL || "gpt-6-astra", effort: "medium" },
        ];

  let rawOut = "";
  let used = attempts[0];
  let lastErr = null;
  for (const att of attempts) {
    try {
      rawOut = await runHarness(att.agent, att.model, att.effort);
      used = att;
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      console.warn(`[cloud-vast] ${att.agent}/${att.model || "default"} failed, trying fallback: ${String(err.message || err).slice(0, 180)}`);
    }
  }
  if (lastErr) throw lastErr;

  const fenced = /```(?:python)?\s*\n([\s\S]*?)```/i.exec(rawOut);
  const code = (fenced ? fenced[1] : rawOut).trim();
  if (!code.includes("import bpy")) {
    throw new Error(`Agent ${used.agent} did not produce a valid bpy script:\n${rawOut.slice(0, 600)}`);
  }
  const scriptPath = join(workDir, "edit_scene.py");
  writeFileSync(scriptPath, code + "\n", "utf8");
  return { scriptPath, code, agent: used.agent, model: used.model, effort: used.effort };
}

function buildVmVastRenderPython() {
  return `#!/usr/bin/env python3
import hashlib, json, os, shlex, struct, subprocess, sys, time, urllib.parse, urllib.request

MAX_DPH = float(os.environ["MAX_DPH"])
BLEND_TICKET = os.environ["BLEND_TICKET"]
EDIT_TICKET = os.environ["EDIT_TICKET"]
BLENDER_URL = os.environ["BLENDER_URL"]
JOB_ID = os.environ["JOB_ID"]
WORK_DIR = f"/tmp/buildrobots-job-{JOB_ID}"
SSH_KEY = os.path.expanduser("~/.ssh/id_ed25519_vast")
SSH_PUB = SSH_KEY + ".pub"
PATH_ENV = os.environ.copy()
PATH_ENV["PATH"] = os.path.expanduser("~/.local/bin") + ":" + PATH_ENV.get("PATH", "/usr/bin:/bin")

def run(cmd, check=True, timeout=600, capture=True):
    res = subprocess.run(cmd, env=PATH_ENV, text=True,
                         stdout=subprocess.PIPE if capture else None,
                         stderr=subprocess.PIPE if capture else None,
                         timeout=timeout)
    if check and res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {cmd}\\nSTDOUT: {res.stdout}\\nSTDERR: {res.stderr}")
    return res

def ssh_opts(port):
    return ["-i", SSH_KEY, "-p", str(port), "-o", "StrictHostKeyChecking=no",
            "-o", "UserKnownHostsFile=/dev/null", "-o", "ConnectTimeout=15", "-o", "BatchMode=yes"]

def ssh_exec(host, port, remote_cmd, timeout=360, check=True):
    return run(["ssh", *ssh_opts(port), f"root@{host}", remote_cmd], check=check, timeout=timeout)

def scp_to(local_path, host, port, remote_path, timeout=120):
    opts = ["-i", SSH_KEY, "-P", str(port), "-o", "StrictHostKeyChecking=no",
            "-o", "UserKnownHostsFile=/dev/null", "-o", "ConnectTimeout=15", "-o", "BatchMode=yes"]
    return run(["scp", *opts, local_path, f"root@{host}:{remote_path}"], check=True, timeout=timeout)

def scp_from(host, port, remote_path, local_path, timeout=120):
    opts = ["-i", SSH_KEY, "-P", str(port), "-o", "StrictHostKeyChecking=no",
            "-o", "UserKnownHostsFile=/dev/null", "-o", "ConnectTimeout=15", "-o", "BatchMode=yes"]
    return run(["scp", *opts, f"root@{host}:{remote_path}", local_path], check=True, timeout=timeout)

def destroy_instance(inst_id):
    if not inst_id:
        return
    for _ in range(4):
        try:
            r = run(["vastai", "destroy", "instance", str(inst_id), "-y"], check=False, timeout=60)
            if r.returncode == 0 or "not found" in (r.stdout + r.stderr).lower():
                return
        except Exception:
            pass
        time.sleep(3)

def get_instances():
    r = run(["vastai", "show", "instances", "--raw"], check=True, timeout=60)
    return json.loads(r.stdout or "[]")

def pull_blob(ticket, out_path):
    pull_out = run(["dialtone", "blob", "pull", ticket], timeout=120).stdout
    pull_json = json.loads(pull_out)
    digest = pull_json.get("digest") or ticket.split("#", 1)[1]
    with urllib.request.urlopen(f"http://127.0.0.1:8788/api/blob?digest={urllib.parse.quote(digest)}", timeout=60) as resp:
        with open(out_path, "wb") as f:
            f.write(resp.read())
    return os.path.getsize(out_path)

def share_blob(local_path):
    out = run(["dialtone", "blob", "share", local_path], timeout=60).stdout.strip()
    j = json.loads(out)
    t = j.get("ticket_uri") or j.get("ticket") or ""
    if not t:
        raise RuntimeError(f"Failed to share blob {local_path}: {out}")
    return t

def main():
    os.makedirs(WORK_DIR, exist_ok=True)
    local_blend = os.path.join(WORK_DIR, "input.blend")
    local_edit = os.path.join(WORK_DIR, "edit_scene.py")
    local_png = os.path.join(WORK_DIR, "out.png")
    local_edited_blend = os.path.join(WORK_DIR, "edited.blend")

    t0 = time.time()
    blend_size = pull_blob(BLEND_TICKET, local_blend)
    pull_blob(EDIT_TICKET, local_edit)

    query = (
        f"rentable=true verified=true num_gpus=1 dph<={MAX_DPH} "
        "disk_space>=20 inet_down>=300 cuda_max_good>=12.0 compute_cap>=750 direct_port_count>=1"
    )
    offers = json.loads(run(["vastai", "search", "offers", query, "--order", "dph", "--limit", "10", "--raw"], timeout=60).stdout or "[]")
    if not offers:
        raise RuntimeError(f"No verified Vast.ai GPU offers matched: {query}")

    pubkey = open(SSH_PUB, "r").read().strip()
    inst_id = None
    selected = None
    ssh_host = None
    ssh_port = None
    gpu_info = ""
    blender_version = ""
    edit_summary = ""
    render_elapsed = 0.0
    png_ticket = ""
    edited_blend_ticket = ""
    png_sha256 = ""
    width = 0
    height = 0
    png_bytes = 0

    try:
        for offer in offers[:4]:
            oid = offer["id"]
            dph = float(offer.get("dph_total", offer.get("dph_base", 99)))
            if dph > MAX_DPH:
                continue
            print(f"[{os.uname().nodename}] Renting Vast.ai GPU offer {oid} ({offer.get('gpu_name')} @ \${dph:.4f}/hr)...", file=sys.stderr, flush=True)
            create_res = run([
                "vastai", "create", "instance", str(oid),
                "--image", "nvidia/cuda:12.4.1-runtime-ubuntu22.04",
                "--disk", "20", "--ssh", "--direct",
                "--label", f"buildrobots-job-{JOB_ID}",
                "--raw",
            ], check=False, timeout=90)
            if create_res.returncode != 0:
                continue
            cand_id = json.loads(create_res.stdout).get("new_contract")
            if not cand_id:
                continue
            inst_id = cand_id
            selected = offer
            run(["vastai", "attach", "ssh", str(inst_id), pubkey], check=False, timeout=60)

            ready = False
            deadline = time.time() + 150
            while time.time() < deadline:
                cur = next((x for x in get_instances() if str(x.get("id")) == str(inst_id)), None)
                if cur:
                    status = (cur.get("actual_status") or "").lower()
                    ch, cp = cur.get("ssh_host"), cur.get("ssh_port")
                    ports = cur.get("ports") or {}
                    pub_ip = cur.get("public_ipaddr")
                    if pub_ip and isinstance(ports.get("22/tcp"), list) and ports["22/tcp"]:
                        dp = ports["22/tcp"][0].get("HostPort")
                        if dp:
                            ch, cp = pub_ip, dp
                    if status == "running" and ch and cp:
                        probe = ssh_exec(ch, cp, "echo SSH_READY", timeout=20, check=False)
                        if probe.returncode == 0 and "SSH_READY" in probe.stdout:
                            ssh_host, ssh_port, ready = ch, cp, True
                            break
                time.sleep(5)

            if ready:
                print(f"[{os.uname().nodename}] Vast.ai instance {inst_id} SSH ready at {ssh_host}:{ssh_port}", file=sys.stderr, flush=True)
                break
            destroy_instance(inst_id)
            inst_id = None
            selected = None

        if not inst_id or not ssh_host:
            raise RuntimeError("Failed to boot a reachable Vast.ai GPU instance")

        gpu_info = ssh_exec(ssh_host, ssh_port, "nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader", timeout=60).stdout.strip()
        print(f"[{os.uname().nodename}] GPU verified: {gpu_info}", file=sys.stderr, flush=True)

        setup_cmd = (
            "set -eo pipefail; export DEBIAN_FRONTEND=noninteractive; "
            "apt-get update -qq && apt-get install -y -qq --no-install-recommends "
            "curl xz-utils ca-certificates libx11-6 libxext6 libxrender1 libxxf86vm1 libxfixes3 libxi6 libxkbcommon0 libsm6 libice6 libgl1 libglx0 libegl1 libgomp1 >/dev/null; "
            "mkdir -p /tmp/br && cd /tmp/br; "
            f"curl -fsSL {shlex.quote(BLENDER_URL)} -o blender.tar.xz; "
            "tar -xJf blender.tar.xz && mv blender-*-linux-x64 /opt/blender; "
            "/opt/blender/blender --version | head -n 2"
        )
        blender_version = ssh_exec(ssh_host, ssh_port, setup_cmd, timeout=300).stdout.strip()

        scp_to(local_blend, ssh_host, ssh_port, "/tmp/br/input.blend")
        scp_to(local_edit, ssh_host, ssh_port, "/tmp/br/edit_scene.py")

        # 1. Apply Claude/Codex edit script to input.blend -> /tmp/br/edited.blend
        edit_res = ssh_exec(ssh_host, ssh_port, "OUT_BLEND=/tmp/br/edited.blend /opt/blender/blender -b /tmp/br/input.blend --python-exit-code 1 --python /tmp/br/edit_scene.py", timeout=180)
        summary_lines = [l.strip() for l in edit_res.stdout.splitlines() if "EDIT_SUMMARY:" in l]
        edit_summary = summary_lines[-1] if summary_lines else "Applied edit script cleanly."
        print(f"[{os.uname().nodename}] {edit_summary}", file=sys.stderr, flush=True)

        # 2. Render 1280x720 Cycles GPU PNG
        render_py = r'''
import bpy, os, time
scene = bpy.context.scene
scene.render.engine = "CYCLES"
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "CUDA"
prefs.get_devices()
enabled = []
for d in prefs.devices:
    if d.type == "CUDA":
        d.use = True
        enabled.append(d.name)
    else:
        d.use = False
if enabled:
    scene.cycles.device = "GPU"
else:
    scene.cycles.device = "CPU"
scene.cycles.samples = 48
try:
    scene.cycles.use_denoising = True
except Exception:
    pass
scene.render.resolution_x = 1280
scene.render.resolution_y = 720
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = "/tmp/br/out.png"
t0 = time.time()
bpy.ops.render.render(write_still=True)
dt = time.time() - t0
print(f"GPU_RENDER_OK devices={enabled} elapsed={dt:.2f}s")
'''
        t_render = time.time()
        render_cmd = "cat <<'EOF' > /tmp/br/render_gpu.py\\n" + render_py + "\\nEOF\\n/opt/blender/blender -b /tmp/br/edited.blend --python-exit-code 1 --python /tmp/br/render_gpu.py"
        render_res = ssh_exec(ssh_host, ssh_port, render_cmd, timeout=240)
        render_elapsed = round(time.time() - t_render, 2)
        if "GPU_RENDER_OK" not in render_res.stdout:
            raise RuntimeError(f"Blender render failed:\\n{render_res.stdout[-1500:]}\\n{render_res.stderr[-1000:]}")

        scp_from(ssh_host, ssh_port, "/tmp/br/out.png", local_png)
        scp_from(ssh_host, ssh_port, "/tmp/br/edited.blend", local_edited_blend)
        raw_png = open(local_png, "rb").read()
        if raw_png[:8] != b"\\x89PNG\\r\\n\\x1a\\n":
            raise RuntimeError("Rendered output is not a valid PNG")
        width, height = struct.unpack(">II", raw_png[16:24])
        png_sha256 = hashlib.sha256(raw_png).hexdigest()
        png_bytes = len(raw_png)

        png_ticket = share_blob(local_png)
        edited_blend_ticket = share_blob(local_edited_blend)
    finally:
        if inst_id:
            print(f"[{os.uname().nodename}] Destroying Vast.ai instance {inst_id}...", file=sys.stderr, flush=True)
            destroy_instance(inst_id)

    still_present = any(str(x.get("id")) == str(inst_id) for x in get_instances()) if inst_id else False
    print(json.dumps({
        "ok": True,
        "vm_host": os.uname().nodename,
        "blend_bytes": blend_size,
        "offer_id": selected["id"],
        "instance_id": inst_id,
        "instance_destroyed": not still_present,
        "gpu_name": selected.get("gpu_name"),
        "gpu_verified": gpu_info,
        "dph_usd": round(float(selected.get("dph_total", selected.get("dph_base", 0))), 4),
        "blender_version": blender_version,
        "edit_summary": edit_summary,
        "render_elapsed_secs": render_elapsed,
        "png_bytes": png_bytes,
        "png_width": width,
        "png_height": height,
        "png_sha256": png_sha256,
        "png_ticket": png_ticket,
        "edited_blend_ticket": edited_blend_ticket,
        "total_elapsed_secs": round(time.time() - t0, 2),
    }))

if __name__ == "__main__":
    main()
`;
}

export async function runCloudVmVastBlenderJob({ job, workDir, vmNode = "auto", maxDph = 0.4, onProgress }) {
  const progress = async (msg) => {
    console.log(`[cloud-vast] ${msg}`);
    if (onProgress) await onProgress(msg);
  };

  await progress(`Resolving Blender scene (${job.blend || job.scene_id})...`);
  const resolved = resolveAndDownloadBlend(job, workDir);
  const objectNames = inspectBlendNames(resolved.path);
  await progress(`Loaded ${resolved.filename} (${objectNames.length} objects detected). Running ${job.agent}/${job.model} (${job.effort}) to author Blender edit script...`);

  const edit = await generateBlenderEditScript(job, resolved.filename, objectNames, workDir);
  await progress(`Edit script authored by ${edit.agent}/${edit.model}. Selecting closest healthy Cloud VM...`);

  const vm = await resolveClosestCloudVm(vmNode);
  await progress(`Routed to Cloud VM ${vm.node} (${vm.rttMs ?? "?"}ms RTT). Transferring scene + edit script over Dialtone QUIC...`);

  const blendShare = JSON.parse(runCmd("dialtone", ["blob", "share", resolved.path]));
  const editShare = JSON.parse(runCmd("dialtone", ["blob", "share", edit.scriptPath]));
  const blendTicket = blendShare.ticket_uri || blendShare.ticket;
  const editTicket = editShare.ticket_uri || editShare.ticket;
  if (!blendTicket || !editTicket) throw new Error("Failed to create Dialtone blob tickets");

  const pyB64 = Buffer.from(buildVmVastRenderPython(), "utf8").toString("base64");
  const remoteCmd = [
    "set -euo pipefail",
    `echo '${pyB64}' | base64 -d > /tmp/vast_render_job_${job.id}.py`,
    `JOB_ID='${job.id}' MAX_DPH='${maxDph}' BLEND_TICKET='${blendTicket}' EDIT_TICKET='${editTicket}' BLENDER_URL='${BLENDER_URL}' python3 /tmp/vast_render_job_${job.id}.py`,
  ].join(" && ");

  await progress(`Launching Vast.ai CUDA GPU render from Cloud VM ${vm.node} (max $${maxDph}/hr)...`);
  const out = runCmd("dialtone", ["exec", "--node", vm.node, "--timeout", "9m", "--", remoteCmd], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = out.trim().split("\n");
  const jsonLine = [...lines].reverse().find((l) => l.trim().startsWith("{") && l.trim().endsWith("}"));
  if (!jsonLine) throw new Error(`Missing JSON summary from ${vm.node}:\n${out}`);
  const result = JSON.parse(jsonLine);
  if (!result.ok || !result.instance_destroyed) {
    throw new Error(`Vast.ai render incomplete or teardown failed: ${jsonLine}`);
  }

  // Pull rendered PNG and edited .blend back over Dialtone QUIC
  const pullFile = async (ticket, outFile) => {
    const pj = JSON.parse(runCmd("dialtone", ["blob", "pull", ticket]));
    const digest = pj.digest || ticket.split("#")[1];
    const r = await fetch(`http://127.0.0.1:8788/api/blob?digest=${encodeURIComponent(digest)}`);
    if (!r.ok) throw new Error(`Failed to fetch blob ${digest}: HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    writeFileSync(outFile, buf);
    return buf;
  };

  const outPng = join(workDir, `${job.id}-render.png`);
  const outBlend = join(workDir, `${job.id}-${resolved.filename}`);
  const pngBuf = await pullFile(result.png_ticket, outPng);
  await pullFile(result.edited_blend_ticket, outBlend);

  const localHash = createHash("sha256").update(pngBuf).digest("hex");
  if (localHash !== result.png_sha256) throw new Error("Pulled PNG SHA-256 mismatch");

  // Create compact JPEG data URL for /api/render/thumbnails
  const outJpg = join(workDir, `${job.id}-thumb.jpg`);
  runCmd("uv", [
    "run", "--with", "imageio-ffmpeg", "python3", "-c",
    "import subprocess, sys, imageio_ffmpeg; subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), '-y', '-i', sys.argv[1], '-vf', 'scale=960:-2', '-q:v', '4', sys.argv[2]], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)",
    outPng, outJpg,
  ], { timeout: 30_000 });
  const thumbDataUrl = `data:image/jpeg;base64,${readFileSync(outJpg).toString("base64")}`;

  // Optional upload to Google Drive for full-resolution artifact link
  let drivePngUrl = "";
  let driveBlendUrl = "";
  try {
    const upPng = runCmd("gdrive", ["mutate", "upload", outPng, "--mime-type", "image/png"], { timeout: 60_000 });
    const pm = /\(ID:\s*([^)]+)\)/.exec(upPng);
    if (pm) drivePngUrl = `https://drive.google.com/file/d/${pm[1].trim()}/view`;
  } catch {
    // Non-fatal if gdrive CLI is not connected on this host
  }
  try {
    const upBlend = runCmd("gdrive", ["mutate", "upload", outBlend, "--mime-type", "application/x-blender"], { timeout: 60_000 });
    const bm = /\(ID:\s*([^)]+)\)/.exec(upBlend);
    if (bm) driveBlendUrl = `https://drive.google.com/file/d/${bm[1].trim()}/view`;
  } catch {
    // Non-fatal
  }

  return {
    ...result,
    sceneFilename: resolved.filename,
    outPng,
    outBlend,
    outJpg,
    thumbDataUrl,
    drivePngUrl,
    driveBlendUrl,
  };
}
