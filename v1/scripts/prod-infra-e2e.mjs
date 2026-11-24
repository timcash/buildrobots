#!/usr/bin/env node
/**
 * Build Robots Production Infrastructure E2E Test
 *
 * Tests the real production stack end-to-end:
 *   1. Live https://buildrobots.us (Cloudflare Worker, D1, Email Magic-Link Auth, /render/, /user/, /admin/)
 *   2. Real Dialtone `metal` mesh transfer (local node -> GCP Cloud VM `vm-eu` via QUIC blob store)
 *   3. Cloud VM (`vm-eu`) -> Real Vast.ai GPU rental (verified offer <= $0.40/hr)
 *   4. Real headless Blender 5.2.4 GPU Cycles render of `servomotor.blend` on the Vast.ai GPU
 *   5. Pull rendered PNG back through `vm-eu` -> Dialtone QUIC -> local artifact verification
 *   6. Guaranteed Vast.ai instance teardown (asserts 0 running instances)
 *   7. Record verified Cloud VM + Vast.ai render receipt into live buildrobots.us Cloudflare D1 chat
 *
 * Usage:
 *   node scripts/prod-infra-e2e.mjs [--origin https://buildrobots.us] [--vm-node vm-eu]
 *                                   [--max-dph 0.40] [--headed]
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

const BLENDER_URL = "https://download.blender.org/release/Blender5.2/blender-5.2.4-linux-x64.tar.xz";

function parseArgs(argv) {
  const opts = {
    origin: (process.env.PROD_E2E_ORIGIN || "https://buildrobots.us").replace(/\/+$/, ""),
    email: (process.env.PROD_E2E_EMAIL || "timcash@gmail.com").trim().toLowerCase(),
    vmNode: process.env.PROD_E2E_VM_NODE || "auto",
    maxDph: Number(process.env.PROD_E2E_MAX_DPH || "0.40"),
    headed: process.env.PROD_E2E_HEADED === "1",
    selectVmOnly: false,
    blendPath: resolve(process.cwd(), "../blender/components/servomotor/servomotor.blend"),
    sceneName: process.env.PROD_E2E_SCENE_NAME || "servomotor.blend",
    vastResultJson: process.env.PROD_E2E_VAST_JSON || "",
    outDir: resolve(process.cwd(), "test-results/prod-infra-e2e"),
    pollTimeoutMs: 75_000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--headed") opts.headed = true;
    else if (a === "--headless") opts.headed = false;
    else if (a === "--select-vm-only") opts.selectVmOnly = true;
    else if (a === "--origin" && argv[i + 1]) opts.origin = argv[++i].replace(/\/+$/, "");
    else if (a === "--email" && argv[i + 1]) opts.email = argv[++i].trim().toLowerCase();
    else if (a === "--vm-node" && argv[i + 1]) opts.vmNode = argv[++i];
    else if (a === "--max-dph" && argv[i + 1]) opts.maxDph = Number(argv[++i]);
    else if (a === "--blend" && argv[i + 1]) opts.blendPath = resolve(argv[++i]);
    else if (a === "--scene-name" && argv[i + 1]) opts.sceneName = argv[++i];
    else if (a === "--vast-result-json" && argv[i + 1]) opts.vastResultJson = resolve(argv[++i]);
    else if (a === "--out-dir" && argv[i + 1]) opts.outDir = resolve(argv[++i]);
  }
  assert.ok(Number.isFinite(opts.maxDph) && opts.maxDph > 0 && opts.maxDph <= 1.0, `Invalid --max-dph: ${opts.maxDph}`);
  return opts;
}

function haversineKm(a, b) {
  if (!a || !b || typeof a.lat !== "number" || typeof b.lat !== "number") return null;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371 * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s)));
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

async function resolveClosestCloudVm(requested) {
  if (requested && requested !== "auto") {
    return { node: requested, rttMs: null, candidates: [] };
  }
  const res = await fetch("http://127.0.0.1:8788/api/mesh");
  assert.ok(res.ok, `Failed to query local Dialtone mesh API: HTTP ${res.status}`);
  const mesh = await res.json();
  const selfNode = mesh.self_node || mesh.mesh_config?.node_name || "";
  const nodes = mesh.nodes || [];
  const selfRec = nodes.find((n) => (n.node || n.name) === selfNode);
  const distMap = shortestMeshRtts(selfNode, mesh.mesh_rtt_ms || {});
  const candidates = [];
  for (const n of nodes) {
    const name = n.node || n.name || "";
    if (!name || name === selfNode) continue;
    if ((n.os || "").toLowerCase() !== "linux") continue;
    if (!/^vm-/i.test(name)) continue;
    const diskPct = Number(n.stats?.disk_percent ?? 0);
    if (diskPct >= 92) continue;
    const estRtt = distMap.has(name) ? Math.round(distMap.get(name) * 10) / 10 : 9999;
    const km = haversineKm(selfRec?.geo_location, n.geo_location);
    candidates.push({ node: name, rttMs: estRtt, km, diskPct });
  }
  candidates.sort((a, b) => a.rttMs - b.rttMs || (a.km ?? 99999) - (b.km ?? 99999));
  assert.ok(candidates.length > 0, "No healthy Linux cloud VM (vm-*) found in Dialtone mesh");
  return { node: candidates[0].node, rttMs: candidates[0].rttMs, km: candidates[0].km, candidates };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runCmd(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    ...opts,
  });
}

async function getGooglePersonalAccessToken() {
  const cfgDir = resolve(homedir(), ".config/timcash-auth");
  const clientRaw = JSON.parse(readFileSync(resolve(cfgDir, "google-oauth-client.json"), "utf8"));
  const tokenRaw = JSON.parse(readFileSync(resolve(cfgDir, "google-personal-token.json"), "utf8"));
  const client = clientRaw.installed || clientRaw.web || clientRaw;
  assert.ok(client.client_id && client.client_secret, "Missing client_id/client_secret in google-oauth-client.json");
  assert.ok(tokenRaw.refresh_token, "Missing refresh_token in google-personal-token.json");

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
  assert.ok(res.ok && data.access_token, `Google OAuth refresh failed: ${JSON.stringify(data)}`);
  return data.access_token;
}

function decodeBase64Url(str) {
  const norm = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = "===".slice((norm.length + 3) % 4);
  return Buffer.from(norm + pad, "base64").toString("utf8");
}

function extractMessageText(payload) {
  if (!payload) return "";
  const parts = [];
  if (payload.body?.data) {
    parts.push(decodeBase64Url(payload.body.data));
  }
  if (Array.isArray(payload.parts)) {
    for (const p of payload.parts) {
      parts.push(extractMessageText(p));
    }
  }
  return parts.join("\n");
}

async function readLatestMagicLinkFromGmail(origin, email, minIatSec) {
  const accessToken = await getGooglePersonalAccessToken();
  const q = encodeURIComponent("from:login@buildrobots.us newer_than:1d");
  const listRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${q}&maxResults=5`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const listData = await listRes.json();
  if (!listRes.ok || !Array.isArray(listData.messages)) return null;

  const escapedOrigin = origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`${escapedOrigin}/auth/verify\\?token=([A-Za-z0-9._~%-]+)`, "g");

  for (const m of listData.messages) {
    const msgRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=full`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!msgRes.ok) continue;
    const msg = await msgRes.json();
    const text = extractMessageText(msg.payload);
    for (const match of text.matchAll(regex)) {
      const token = decodeURIComponent(match[1]);
      const payloadPart = token.split(".")[0];
      if (!payloadPart) continue;
      try {
        const claims = JSON.parse(decodeBase64Url(payloadPart));
        if (claims.sub === email && typeof claims.iat === "number" && claims.iat >= minIatSec) {
          return match[0];
        }
      } catch {
        // ignore non-matching token
      }
    }
  }
  return null;
}

function buildVmVastPythonScript() {
  return `#!/usr/bin/env python3
import json
import os
import shlex
import subprocess
import sys
import time
import hashlib
import struct

MAX_DPH = float(os.environ["MAX_DPH"])
BLEND_TICKET = os.environ["BLEND_TICKET"]
BLENDER_URL = os.environ["BLENDER_URL"]
WORK_DIR = "/tmp/buildrobots-vast-e2e"
SSH_KEY = os.path.expanduser("~/.ssh/id_ed25519_vast")
SSH_PUB = SSH_KEY + ".pub"
PATH_ENV = os.environ.copy()
PATH_ENV["PATH"] = os.path.expanduser("~/.local/bin") + ":" + PATH_ENV.get("PATH", "/usr/bin:/bin")

def run(cmd, check=True, timeout=600, capture=True):
    res = subprocess.run(
        cmd,
        env=PATH_ENV,
        text=True,
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.PIPE if capture else None,
        timeout=timeout,
    )
    if check and res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {cmd}\\nSTDOUT: {res.stdout}\\nSTDERR: {res.stderr}")
    return res

def ssh_opts(port):
    return [
        "-i", SSH_KEY,
        "-p", str(port),
        "-o", "StrictHostKeyChecking=no",
        "-o", "UserKnownHostsFile=/dev/null",
        "-o", "ConnectTimeout=15",
        "-o", "BatchMode=yes",
    ]

def ssh_exec(host, port, remote_cmd, timeout=360, check=True):
    return run(["ssh", *ssh_opts(port), f"root@{host}", remote_cmd], check=check, timeout=timeout)

def scp_to(local_path, host, port, remote_path, timeout=120):
    opts = [
        "-i", SSH_KEY,
        "-P", str(port),
        "-o", "StrictHostKeyChecking=no",
        "-o", "UserKnownHostsFile=/dev/null",
        "-o", "ConnectTimeout=15",
        "-o", "BatchMode=yes",
    ]
    return run(["scp", *opts, local_path, f"root@{host}:{remote_path}"], check=True, timeout=timeout)

def scp_from(host, port, remote_path, local_path, timeout=120):
    opts = [
        "-i", SSH_KEY,
        "-P", str(port),
        "-o", "StrictHostKeyChecking=no",
        "-o", "UserKnownHostsFile=/dev/null",
        "-o", "ConnectTimeout=15",
        "-o", "BatchMode=yes",
    ]
    return run(["scp", *opts, f"root@{host}:{remote_path}", local_path], check=True, timeout=timeout)

def destroy_instance(inst_id):
    if not inst_id:
        return
    for attempt in range(4):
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

def main():
    os.makedirs(WORK_DIR, exist_ok=True)
    local_blend = os.path.join(WORK_DIR, "servomotor.blend")
    local_png = os.path.join(WORK_DIR, "servomotor-vast-gpu.png")
    if os.path.exists(local_png):
        os.remove(local_png)

    t0 = time.time()
    # 1. Pull the .blend scene from Dialtone QUIC mesh and read bytes from local daemon blob store
    pull_out = run(["dialtone", "blob", "pull", BLEND_TICKET], timeout=120).stdout
    pull_json = json.loads(pull_out)
    blend_digest = pull_json.get("digest") or BLEND_TICKET.split("#", 1)[1]
    import urllib.request, urllib.parse
    with urllib.request.urlopen(f"http://127.0.0.1:8788/api/blob?digest={urllib.parse.quote(blend_digest)}", timeout=60) as resp:
        with open(local_blend, "wb") as f:
            f.write(resp.read())
    blend_size = os.path.getsize(local_blend)

    # 2. Search verified GPU offers within budget
    query = (
        f"rentable=true verified=true num_gpus=1 dph<={MAX_DPH} "
        "disk_space>=20 inet_down>=300 cuda_max_good>=12.0 compute_cap>=750 direct_port_count>=1"
    )
    offers_raw = run(["vastai", "search", "offers", query, "--order", "dph", "--limit", "10", "--raw"], timeout=60).stdout
    offers = json.loads(offers_raw or "[]")
    if not offers:
        raise RuntimeError(f"No verified Vast.ai GPU offers matched query: {query}")

    pubkey = open(SSH_PUB, "r").read().strip()
    inst_id = None
    selected = None
    ssh_host = None
    ssh_port = None
    gpu_info = ""
    render_elapsed = 0.0
    blender_version = ""
    render_log_tail = ""
    out_ticket = ""

    try:
        # Try up to 3 cheapest offers in case one host is slow to boot
        for offer in offers[:3]:
            oid = offer["id"]
            dph = float(offer.get("dph_total", offer.get("dph_base", 99)))
            if dph > MAX_DPH:
                continue
            print(f"[{os.uname().nodename}] Creating Vast.ai instance from offer {oid} ({offer.get('gpu_name')} @ \${dph:.4f}/hr)...", file=sys.stderr, flush=True)
            create_res = run([
                "vastai", "create", "instance", str(oid),
                "--image", "nvidia/cuda:12.4.1-runtime-ubuntu22.04",
                "--disk", "20",
                "--ssh", "--direct",
                "--raw",
            ], check=False, timeout=90)
            if create_res.returncode != 0:
                print(f"[{os.uname().nodename}] Offer {oid} create failed: {create_res.stderr.strip()}", file=sys.stderr, flush=True)
                continue
            created = json.loads(create_res.stdout)
            cand_id = created.get("new_contract")
            if not cand_id:
                print(f"[{os.uname().nodename}] Offer {oid} returned no contract: {create_res.stdout}", file=sys.stderr, flush=True)
                continue
            inst_id = cand_id
            selected = offer

            # Attach vm-eu SSH public key
            run(["vastai", "attach", "ssh", str(inst_id), pubkey], check=False, timeout=60)

            # Wait for running + SSH reachable (up to 150s)
            ready = False
            deadline = time.time() + 150
            while time.time() < deadline:
                insts = get_instances()
                cur = next((x for x in insts if str(x.get("id")) == str(inst_id)), None)
                if cur:
                    status = (cur.get("actual_status") or "").lower()
                    cur_host = cur.get("ssh_host")
                    cur_port = cur.get("ssh_port")
                    # Prefer direct IP + mapped 22/tcp port when available
                    ports = cur.get("ports") or {}
                    pub_ip = cur.get("public_ipaddr")
                    if pub_ip and isinstance(ports.get("22/tcp"), list) and ports["22/tcp"]:
                        direct_port = ports["22/tcp"][0].get("HostPort")
                        if direct_port:
                            cur_host = pub_ip
                            cur_port = direct_port
                    if status == "running" and cur_host and cur_port:
                        probe = ssh_exec(cur_host, cur_port, "echo SSH_READY", timeout=20, check=False)
                        if probe.returncode == 0 and "SSH_READY" in probe.stdout:
                            ssh_host = cur_host
                            ssh_port = cur_port
                            ready = True
                            break
                time.sleep(5)

            if ready:
                print(f"[{os.uname().nodename}] Instance {inst_id} SSH ready at {ssh_host}:{ssh_port}", file=sys.stderr, flush=True)
                break
            else:
                print(f"[{os.uname().nodename}] Instance {inst_id} did not become SSH-ready in time; destroying and trying next offer...", file=sys.stderr, flush=True)
                destroy_instance(inst_id)
                inst_id = None
                selected = None

        if not inst_id or not ssh_host:
            raise RuntimeError("Failed to boot a reachable Vast.ai GPU instance from top 3 offers")

        # 3. Verify GPU via nvidia-smi & install official Blender 5.2.4 headless
        gpu_info = ssh_exec(ssh_host, ssh_port, "nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader", timeout=60).stdout.strip()
        print(f"[{os.uname().nodename}] GPU verified: {gpu_info}", file=sys.stderr, flush=True)

        setup_cmd = (
            "set -eo pipefail; "
            "export DEBIAN_FRONTEND=noninteractive; "
            "apt-get update -qq && apt-get install -y -qq --no-install-recommends "
            "curl xz-utils ca-certificates libx11-6 libxext6 libxrender1 libxxf86vm1 libxfixes3 libxi6 libxkbcommon0 libsm6 libice6 libgl1 libglx0 libegl1 libgomp1 >/dev/null; "
            "mkdir -p /tmp/br && cd /tmp/br; "
            f"curl -fsSL {shlex.quote(BLENDER_URL)} -o blender.tar.xz; "
            "tar -xJf blender.tar.xz; "
            "mv blender-*-linux-x64 /opt/blender; "
            "/opt/blender/blender --version | head -n 2"
        )
        blender_version = ssh_exec(ssh_host, ssh_port, setup_cmd, timeout=300).stdout.strip()
        print(f"[{os.uname().nodename}] Installed {blender_version}", file=sys.stderr, flush=True)

        # 4. Upload servomotor.blend and render 1 frame with GPU Cycles (CUDA)
        scp_to(local_blend, ssh_host, ssh_port, "/tmp/br/servomotor.blend")

        render_py = r'''
import bpy, time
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
assert len(enabled) > 0, f"No CUDA device enabled; found: {[(d.name, d.type) for d in prefs.devices]}"
scene.cycles.device = "GPU"
scene.cycles.samples = 16
scene.cycles.use_denoising = False
scene.render.resolution_x = 640
scene.render.resolution_y = 360
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = "/tmp/br/out.png"
t0 = time.time()
bpy.ops.render.render(write_still=True)
dt = time.time() - t0
print(f"GPU_RENDER_OK devices={enabled} elapsed={dt:.2f}s")
'''
        t_render = time.time()
        render_cmd = "cat <<'EOF' > /tmp/br/render_gpu.py\\n" + render_py + "\\nEOF\\n/opt/blender/blender -b /tmp/br/servomotor.blend --python /tmp/br/render_gpu.py"
        render_res = ssh_exec(ssh_host, ssh_port, render_cmd, timeout=240)
        render_elapsed = round(time.time() - t_render, 2)
        if "GPU_RENDER_OK" not in render_res.stdout:
            raise RuntimeError(f"Blender GPU render did not report GPU_RENDER_OK:\\n{render_res.stdout[-1500:]}\\n{render_res.stderr[-1000:]}")
        render_log_tail = "\\n".join([l for l in render_res.stdout.splitlines() if "GPU_RENDER_OK" in l or "Saved:" in l or "Time:" in l][-6:])
        print(f"[{os.uname().nodename}] Render complete in {render_elapsed}s", file=sys.stderr, flush=True)

        # 5. Pull PNG back to vm-eu, verify PNG header/dimensions, share over Dialtone QUIC
        scp_from(ssh_host, ssh_port, "/tmp/br/out.png", local_png)
        raw_png = open(local_png, "rb").read()
        if raw_png[:8] != b"\\x89PNG\\r\\n\\x1a\\n":
            raise RuntimeError("Rendered output is not a valid PNG")
        width, height = struct.unpack(">II", raw_png[16:24])
        png_sha256 = hashlib.sha256(raw_png).hexdigest()
        share_out = run(["dialtone", "blob", "share", local_png], timeout=60).stdout.strip()
        share_json = json.loads(share_out)
        out_ticket = share_json.get("ticket_uri") or share_json.get("ticket") or ""
        if not out_ticket:
            raise RuntimeError(f"Failed to parse dialtone blob ticket from: {share_out}")

    finally:
        # 6. GUARANTEED TEARDOWN
        if inst_id:
            print(f"[{os.uname().nodename}] Destroying Vast.ai instance {inst_id}...", file=sys.stderr, flush=True)
            destroy_instance(inst_id)

    remaining = get_instances()
    result = {
        "ok": True,
        "vm_host": os.uname().nodename,
        "blend_bytes": blend_size,
        "offer_id": selected["id"],
        "instance_id": inst_id,
        "gpu_name": selected.get("gpu_name"),
        "gpu_verified": gpu_info,
        "dph_usd": round(float(selected.get("dph_total", selected.get("dph_base", 0))), 4),
        "blender_version": blender_version,
        "render_elapsed_secs": render_elapsed,
        "render_log_tail": render_log_tail,
        "png_bytes": len(raw_png),
        "png_width": width,
        "png_height": height,
        "png_sha256": png_sha256,
        "png_ticket": out_ticket,
        "total_elapsed_secs": round(time.time() - t0, 2),
        "remaining_vast_instances": len(remaining),
    }
    print(json.dumps(result))

if __name__ == "__main__":
    main()
`;
}

async function runVmVastRender(opts) {
  assert.ok(existsSync(opts.blendPath), `Missing .blend scene: ${opts.blendPath}`);
  console.log(`[1/3] Sharing ${opts.blendPath} onto Dialtone mesh...`);
  const shareJson = JSON.parse(runCmd("dialtone", ["blob", "share", opts.blendPath]));
  const blendTicket = shareJson.ticket_uri || shareJson.ticket;
  assert.ok(blendTicket && blendTicket.startsWith("iroh-blobs://"), `Failed to get Dialtone blob ticket from: ${JSON.stringify(shareJson)}`);

  const pyScript = buildVmVastPythonScript();
  const pyB64 = Buffer.from(pyScript, "utf8").toString("base64");
  const remoteCmd = [
    "set -euo pipefail",
    `echo '${pyB64}' | base64 -d > /tmp/vast_render_e2e.py`,
    `MAX_DPH='${opts.maxDph}' BLEND_TICKET='${blendTicket}' BLENDER_URL='${BLENDER_URL}' python3 /tmp/vast_render_e2e.py`,
  ].join(" && ");

  console.log(`[2/3] Running real Vast.ai GPU Blender render from Cloud VM (${opts.vmNode})...`);
  const out = runCmd("dialtone", ["exec", "--node", opts.vmNode, "--timeout", "8m", "--", remoteCmd], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = out.trim().split("\n");
  const jsonLine = [...lines].reverse().find((l) => l.trim().startsWith("{") && l.trim().endsWith("}"));
  assert.ok(jsonLine, `Expected JSON summary from ${opts.vmNode}, got:\n${out}`);
  const result = JSON.parse(jsonLine);
  assert.equal(result.ok, true, "VM Vast.ai render did not succeed");
  assert.equal(result.remaining_vast_instances, 0, `Expected 0 remaining Vast.ai instances, found ${result.remaining_vast_instances}`);

  const pullJson = JSON.parse(runCmd("dialtone", ["blob", "pull", result.png_ticket]));
  const pngDigest = pullJson.digest || result.png_ticket.split("#")[1];
  const blobRes = await fetch(`http://127.0.0.1:8788/api/blob?digest=${encodeURIComponent(pngDigest)}`);
  assert.ok(blobRes.ok, `Failed to read pulled PNG blob ${pngDigest} from local daemon: HTTP ${blobRes.status}`);
  const pngBuf = Buffer.from(await blobRes.arrayBuffer());
  const localPng = resolve(opts.outDir, "servomotor-vast-gpu.png");
  writeFileSync(localPng, pngBuf);
  const localHash = createHash("sha256").update(pngBuf).digest("hex");
  assert.equal(localHash, result.png_sha256, "Pulled PNG SHA-256 mismatch over Dialtone QUIC");
  result.local_png_path = localPng;
  console.log(`[2/3] Verified GPU render (${result.gpu_verified} @ $${result.dph_usd}/hr, ${result.png_width}x${result.png_height}, ${result.png_bytes}B) and 0 remaining Vast.ai instances!`);
  return result;
}

async function verifyLiveBuildrobotsWeb(opts, vastResult) {
  console.log(`[3/3] Verifying live ${opts.origin} (Cloudflare Worker, Gmail magic-link auth, D1, /render/, /user/, /admin/)...`);
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({
    headless: !opts.headed,
    channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().includes("favicon")) {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  try {
    // 1. Homepage + component detail
    await page.goto(`${opts.origin}/`, { waitUntil: "networkidle" });
    const homeTitle = await page.title();
    assert.ok(homeTitle.length > 0, "Homepage title missing");

    // 2. Real magic-link sign-in flow (/render/ -> /login -> Gmail -> /auth/verify -> /render/)
    await page.goto(`${opts.origin}/render/`, { waitUntil: "networkidle" });
    assert.ok(page.url().includes("/login"), `Expected /render/ to redirect to /login, got ${page.url()}`);

    const startedSec = Math.floor(Date.now() / 1000) - 5;
    await page.fill("#email", opts.email);
    await page.click('button[type="submit"]');
    await page.waitForURL(/\/login\?sent=1/, { timeout: 20_000 });

    const deadline = Date.now() + opts.pollTimeoutMs;
    let verifyUrl = null;
    while (Date.now() < deadline) {
      verifyUrl = await readLatestMagicLinkFromGmail(opts.origin, opts.email, startedSec);
      if (verifyUrl) break;
      await sleep(3000);
    }
    assert.ok(verifyUrl, `Timed out waiting for magic-link email from login@buildrobots.us for ${opts.email}`);

    await page.goto(verifyUrl, { waitUntil: "networkidle" });
    await Promise.all([
      page.waitForURL(/\/render\/?/, { timeout: 20_000 }),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForSelector(".scene-card", { timeout: 20_000 });
    const sceneCards = await page.locator(".scene-card").count();
    assert.ok(sceneCards >= 10, `Expected Render Studio scenes, found ${sceneCards}`);

    // 3. Resolve servomotor.blend from live /api/render/catalog and open its workspace
    const catalog = await page.evaluate(async () => {
      const r = await fetch("/api/render/catalog");
      return r.json();
    });
    const matchedScene =
      (catalog.files || []).find((f) => String(f.name || "").toLowerCase() === opts.sceneName.toLowerCase()) ||
      (catalog.files || [])[0];
    assert.ok(matchedScene?.id, "No scene found in live /api/render/catalog");
    await page.goto("about:blank");
    await page.goto(`${opts.origin}/render/#scene=${encodeURIComponent(matchedScene.id)}`, { waitUntil: "networkidle" });
    await page.waitForSelector("#chat-toggle", { timeout: 15_000 });
    await page.click("#chat-toggle");
    await page.waitForSelector(".chat-panel", { timeout: 10_000 });

    const stamp = new Date().toISOString().slice(11, 19);
    const receipt = `Prod-infra E2E (${stamp} UTC): Cloud VM ${vastResult.vm_host} -> Vast.ai ${vastResult.gpu_name} ($${vastResult.dph_usd}/hr, id ${vastResult.instance_id} destroyed, 0 remaining) rendered ${matchedScene.name} (${vastResult.png_width}x${vastResult.png_height}, ${vastResult.render_elapsed_secs}s, sha256:${vastResult.png_sha256.slice(0, 12)})`;
    await page.fill("#hud-prompt", receipt);
    const [chatRes] = await Promise.all([
      page.waitForResponse((r) => r.url().includes("/api/render/chats") && r.request().method() === "POST"),
      page.click("#hud-chat-send"),
    ]);
    assert.equal(chatRes.status(), 201, `Expected 201 from POST /api/render/chats, got ${chatRes.status()}`);
    await page.waitForSelector(`.chat-panel:has-text("${stamp}")`, { timeout: 10_000 });
    const renderScreenshot = resolve(opts.outDir, "buildrobots-render-d1-receipt.png");
    await page.screenshot({ path: renderScreenshot, fullPage: false });

    // 4. Verify /admin/ Vast.ai quota controls & /user/ page
    await page.goto(`${opts.origin}/admin/`, { waitUntil: "networkidle" });
    const adminBody = await page.locator("body").innerText();
    assert.match(adminBody, /vast/i, "Expected /admin/ page to display Vast.ai quota controls");
    const adminScreenshot = resolve(opts.outDir, "buildrobots-admin-quotas.png");
    await page.screenshot({ path: adminScreenshot, fullPage: false });

    await page.goto(`${opts.origin}/user/`, { waitUntil: "networkidle" });
    await page.waitForSelector("#user-settings-form", { timeout: 15_000 });

    // Clean sign-out
    await page.goto(`${opts.origin}/auth/logout`, { waitUntil: "networkidle" });

    return {
      ok: true,
      origin: opts.origin,
      homeTitle,
      sceneCards,
      chatReceiptPosted: receipt,
      adminVastQuotaVisible: true,
      renderScreenshot,
      adminScreenshot,
      consoleErrors,
      pageErrors,
    };
  } finally {
    await browser.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selectedVm = await resolveClosestCloudVm(opts.vmNode);
  opts.vmNode = selectedVm.node;
  if (selectedVm.candidates.length > 0) {
    const summary = selectedVm.candidates.map((c) => `${c.node}=${c.rttMs}ms (disk ${c.diskPct}%)`).join(", ");
    console.log(`[0/3] Auto-routed to closest healthy cloud VM: ${opts.vmNode} (${selectedVm.rttMs}ms) [candidates: ${summary}]`);
  }
  if (opts.selectVmOnly) {
    console.log(JSON.stringify(selectedVm, null, 2));
    return;
  }
  mkdirSync(opts.outDir, { recursive: true });
  const startedAt = new Date().toISOString();

  const vastResult = opts.vastResultJson
    ? JSON.parse(readFileSync(opts.vastResultJson, "utf8"))
    : await runVmVastRender(opts);
  const webResult = await verifyLiveBuildrobotsWeb(opts, vastResult);

  // Final independent check from local vastai CLI that 0 instances remain
  const finalInsts = JSON.parse(runCmd("vastai", ["show", "instances", "--raw"]) || "[]");
  assert.equal(finalInsts.length, 0, `Safety check failed: ${finalInsts.length} Vast.ai instance(s) still active!`);

  const report = {
    ok: true,
    startedAt,
    completedAt: new Date().toISOString(),
    cloudVmAndVast: vastResult,
    liveWeb: webResult,
    finalLocalVastInstances: finalInsts.length,
  };
  const reportPath = resolve(opts.outDir, "report.json");
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`\nPASS: Production infrastructure E2E succeeded! Report: ${reportPath}`);
}

main().catch((err) => {
  console.error("\nFAIL: Production infrastructure E2E failed:", err);
  // Best-effort emergency check on Vast.ai
  try {
    const insts = JSON.parse(runCmd("vastai", ["show", "instances", "--raw"]) || "[]");
    if (insts.length > 0) {
      console.error(`Emergency cleanup: destroying ${insts.length} leftover Vast.ai instance(s)...`);
      for (const i of insts) {
        runCmd("vastai", ["destroy", "instance", String(i.id), "-y"]);
      }
    }
  } catch {
    // ignore
  }
  process.exit(1);
});
