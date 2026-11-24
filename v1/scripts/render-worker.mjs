#!/usr/bin/env node
/**
 * Build Robots Isolated Render Pull-Worker
 *
 * Designed for standalone VMs with ZERO Dialtone metal network access and ZERO inbound ports.
 * Outbound HTTPS only:
 *   1. Polls POST <origin>/api/render/jobs/claim (authenticated with X-Render-Token)
 *      for queued `claude` and `codex` Blender jobs.
 *   2. Invokes Anthropic's official `claude` CLI or OpenAI's official `codex` CLI
 *      using the host's scoped subscription credentials (e.g., synced via
 *      `auth login --services claude,codex`) to edit the .blend file and render it on Vast.ai.
 *   3. Streams progress & final logs back to POST <origin>/api/render/jobs/:id.
 *
 * Usage:
 *   node scripts/render-worker.mjs [--origin https://buildrobots.us]
 *                                  [--token <RENDER_AGENT_TOKEN>]
 *                                  [--agents claude,codex]
 *                                  [--workdir <path>]
 *                                  [--worker-id <name>]
 *                                  [--poll-ms 3000]
 *                                  [--idle-shutdown-sec 120]
 *                                  [--self-shutdown]
 *                                  [--idle-shutdown-cmd "<shell cmd>"]
 *                                  [--once] [--dry-run]
 */

import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { acquireBuildrobotsSessionCookie, runCloudVmVastBlenderJob } from "./cloud-vast-render.mjs";

export const ALLOWED_HARNESS_AGENTS = new Set(["claude", "codex"]);
export const DEFAULT_IDLE_SHUTDOWN_MS = 120_000; // 2 minutes

export function parseRenderWorkerArgs(argv = []) {
  const envIdleSec = process.env.RENDER_WORKER_IDLE_SHUTDOWN_SEC;
  const envIdleMs = process.env.RENDER_WORKER_IDLE_SHUTDOWN_MS;
  const defaultIdleMs =
    envIdleMs !== undefined && envIdleMs !== ""
      ? Number(envIdleMs)
      : envIdleSec !== undefined && envIdleSec !== ""
        ? Number(envIdleSec) * 1000
        : DEFAULT_IDLE_SHUTDOWN_MS;

  const opts = {
    origin: (process.env.BUILDROBOTS_ORIGIN || "https://buildrobots.us").trim().replace(/\/+$/, ""),
    token: (process.env.RENDER_AGENT_TOKEN || "").trim(),
    agents: (process.env.RENDER_WORKER_AGENTS || "claude,codex")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => ALLOWED_HARNESS_AGENTS.has(s)),
    workdir: resolve(process.env.RENDER_WORKER_DIR || process.cwd()),
    workerId: (process.env.RENDER_WORKER_ID || hostname() || "render-worker").trim(),
    pollMs: Number(process.env.RENDER_WORKER_POLL_MS || 3000),
    idleShutdownMs: defaultIdleMs,
    selfShutdown: process.env.RENDER_WORKER_SELF_SHUTDOWN === "1",
    idleShutdownCmd: (process.env.RENDER_WORKER_IDLE_SHUTDOWN_CMD || "").trim(),
    cloudVast: process.env.RENDER_USE_CLOUD_VAST === "1",
    email: (process.env.RENDER_WORKER_EMAIL || "").trim().toLowerCase(),
    cookie: (process.env.RENDER_WORKER_COOKIE || "").trim(),
    vmNode: (process.env.RENDER_WORKER_VM_NODE || "auto").trim(),
    maxDph: Number(process.env.RENDER_WORKER_MAX_DPH || "0.40"),
    once: false,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--origin" && argv[i + 1]) opts.origin = argv[++i].trim().replace(/\/+$/, "");
    else if (arg === "--token" && argv[i + 1]) opts.token = argv[++i].trim();
    else if (arg === "--agents" && argv[i + 1]) {
      opts.agents = argv[++i]
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => ALLOWED_HARNESS_AGENTS.has(s));
    } else if (arg === "--workdir" && argv[i + 1]) opts.workdir = resolve(argv[++i]);
    else if (arg === "--worker-id" && argv[i + 1]) opts.workerId = argv[++i].trim();
    else if (arg === "--poll-ms" && argv[i + 1]) opts.pollMs = Number(argv[++i]);
    else if (arg === "--idle-shutdown-sec" && argv[i + 1]) opts.idleShutdownMs = Number(argv[++i]) * 1000;
    else if (arg === "--idle-shutdown-ms" && argv[i + 1]) opts.idleShutdownMs = Number(argv[++i]);
    else if (arg === "--no-idle-shutdown") opts.idleShutdownMs = 0;
    else if (arg === "--self-shutdown") opts.selfShutdown = true;
    else if (arg === "--idle-shutdown-cmd" && argv[i + 1]) opts.idleShutdownCmd = argv[++i].trim();
    else if (arg === "--cloud-vast") opts.cloudVast = true;
    else if (arg === "--email" && argv[i + 1]) opts.email = argv[++i].trim().toLowerCase();
    else if (arg === "--cookie" && argv[i + 1]) opts.cookie = argv[++i].trim();
    else if (arg === "--vm-node" && argv[i + 1]) opts.vmNode = argv[++i].trim();
    else if (arg === "--max-dph" && argv[i + 1]) opts.maxDph = Number(argv[++i]);
    else if (arg === "--once") opts.once = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
  }

  if (opts.agents.length === 0) opts.agents = ["claude", "codex"];
  if (!Number.isFinite(opts.pollMs) || opts.pollMs < 50) opts.pollMs = 3000;
  if (!Number.isFinite(opts.idleShutdownMs) || opts.idleShutdownMs < 0) opts.idleShutdownMs = DEFAULT_IDLE_SHUTDOWN_MS;
  return opts;
}

export function buildBlenderRenderPrompt(job) {
  const target = job.blend || job.scene_id || "scene.blend";
  return [
    `You are executing Build Robots Render job ${job.id}.`,
    `Target Blender scene: ${target}`,
    `User request: ${job.prompt}`,
    "",
    "Workflow:",
    "1. Inspect and edit the target .blend file cleanly to satisfy the user's request.",
    "2. Render the updated Blender scene on Vast.ai GPU (never use Higgsfield — Higgsfield is separated on /generate/).",
    "3. Print a concise summary of the edits made, the Vast.ai render result, and output artifact paths.",
  ].join("\n");
}

/**
 * Build the exact invocation for Anthropic's official `claude` CLI
 * or OpenAI's official `codex` CLI (no Dialtone or third-party wrapper).
 */
export function buildHarnessInvocation(job) {
  const agent = (job.agent || "").trim().toLowerCase();
  const model = (job.model || "").trim();
  const effort = (job.effort || "").trim();
  const fullPrompt = buildBlenderRenderPrompt(job);

  if (agent === "claude") {
    const args = ["-p", fullPrompt, "--dangerously-skip-permissions", "--output-format", "text"];
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    return { bin: process.env.CLAUDE_BIN || "claude", args };
  }

  if (agent === "codex") {
    const args = ["exec", "--dangerously-bypass-approvals-and-sandbox"];
    if (model) args.push("--model", model);
    if (effort) args.push("-c", `model_reasoning_effort="${effort}"`);
    args.push(fullPrompt);
    return { bin: process.env.CODEX_BIN || "codex", args };
  }

  throw new Error(`Unsupported isolated worker agent "${agent}" (only "claude" and "codex" are allowed)`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildApiHeaders(opts) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    Origin: opts.origin,
  };
  if (opts.token) headers["X-Render-Token"] = opts.token;
  if (opts.cookie) headers.Cookie = opts.cookie;
  return headers;
}

async function claimNextJob(opts, fetchFn = fetch) {
  const res = await fetchFn(`${opts.origin}/api/render/jobs/claim`, {
    method: "POST",
    headers: buildApiHeaders(opts),
    body: JSON.stringify({ agents: opts.agents, worker_id: opts.workerId }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (res.status === 401 && !opts.token && opts.cookie) {
    // Fallback for authenticated admin session cookie when RENDER_AGENT_TOKEN is configured on the Worker:
    // read GET /api/render/jobs and mark the oldest queued job running via POST /api/render/jobs/:id.
    const listRes = await fetchFn(`${opts.origin}/api/render/jobs`, {
      headers: buildApiHeaders(opts),
      signal: AbortSignal.timeout(15_000),
    });
    if (!listRes.ok) {
      throw new Error(`Jobs list failed (HTTP ${listRes.status}): ${(await listRes.text()).slice(0, 200)}`);
    }
    const listData = await listRes.json();
    const agentSet = new Set(opts.agents);
    const queued = (listData?.jobs || [])
      .filter((j) => String(j.status || "").toLowerCase() === "queued" && agentSet.has(String(j.agent || "").toLowerCase()))
      .sort((a, b) => Date.parse(a.created_at || "") - Date.parse(b.created_at || ""));
    const job = queued[0] || null;
    if (!job) return null;
    await reportJobUpdate(
      opts,
      job.id,
      { status: "running", log: `[${opts.workerId}] Claimed job ${job.id} (${job.agent}/${job.model} · ${job.effort}).` },
      fetchFn,
    );
    return { ...job, status: "running", worker_id: opts.workerId };
  }
  if (!res.ok) {
    throw new Error(`Claim failed (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  const data = JSON.parse(text);
  return data?.job || null;
}

async function reportJobUpdate(opts, jobId, update, fetchFn = fetch) {
  const res = await fetchFn(`${opts.origin}/api/render/jobs/${encodeURIComponent(jobId)}`, {
    method: "POST",
    headers: buildApiHeaders(opts),
    body: JSON.stringify(update),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error(`[render-worker] Failed to update job ${jobId} (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
}

async function uploadSceneThumbnail(opts, sceneId, dataUrl, fetchFn = fetch) {
  if (!sceneId || !dataUrl) return false;
  const res = await fetchFn(`${opts.origin}/api/render/thumbnails`, {
    method: "POST",
    headers: buildApiHeaders(opts),
    body: JSON.stringify({ scene_id: sceneId, frame_time: 0, image_data: dataUrl }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error(`[render-worker] Failed to update scene thumbnail (${res.status}): ${text.slice(0, 200)}`);
    return false;
  }
  return true;
}

async function executeJob(opts, job, fetchFn = fetch) {
  if (opts.cloudVast && !opts.dryRun) {
    const header = `[${opts.workerId}] Cloud VM + Vast.ai render for job ${job.id} (${job.agent}/${job.model} · ${job.effort})\n`;
    let logBuf = header;
    const push = async (line) => {
      logBuf += `${line}\n`;
      await reportJobUpdate(opts, job.id, { status: "running", log: logBuf.slice(-30_000) }, fetchFn);
    };
    try {
      await push(`Prompt: ${job.prompt}`);
      const jobDir = join(opts.workdir, "test-results", "render-jobs", job.id);
      mkdirSync(jobDir, { recursive: true });
      const res = await runCloudVmVastBlenderJob({
        job,
        workDir: jobDir,
        vmNode: opts.vmNode,
        maxDph: opts.maxDph,
        onProgress: push,
      });
      const thumbOk = await uploadSceneThumbnail(opts, job.scene_id, res.thumbDataUrl, fetchFn);
      const summaryLines = [
        `Completed render for ${res.sceneFilename} via Cloud VM ${res.vm_host} -> Vast.ai ${res.gpu_name} ($${res.dph_usd}/hr, instance ${res.instance_id} destroyed).`,
        `Edits: ${res.edit_summary}`,
        `Output: ${res.png_width}x${res.png_height} Cycles GPU PNG (${res.render_elapsed_secs}s render, ${res.total_elapsed_secs}s total, sha256:${res.png_sha256.slice(0, 12)})`,
        thumbOk ? `Preview thumbnail updated live on /render/ for ${res.sceneFilename}.` : "",
        res.drivePngUrl ? `Rendered PNG (Google Drive): ${res.drivePngUrl}` : "",
        res.driveBlendUrl ? `Updated .blend (Google Drive): ${res.driveBlendUrl}` : "",
      ].filter(Boolean);
      logBuf += "\n" + summaryLines.join("\n") + "\n";
      await reportJobUpdate(opts, job.id, { status: "completed", log: logBuf.slice(-30_000) }, fetchFn);
      console.log(summaryLines.join("\n"));
      return { ok: true, result: res };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logBuf += `\nERROR: ${msg}\n`;
      await reportJobUpdate(opts, job.id, { status: "failed", log: logBuf.slice(-30_000), error: msg }, fetchFn);
      return { ok: false, error: msg };
    }
  }

  const invocation = buildHarnessInvocation(job);
  const header = `[${opts.workerId}] Running ${invocation.bin} for job ${job.id} (${job.agent}/${job.model} · ${job.effort})\n`;
  console.log(header.trim());

  if (opts.dryRun) {
    const dryLog = `${header}[dry-run] Command: ${invocation.bin} ${invocation.args.slice(0, -1).join(" ")} <prompt>\n[dry-run] Completed cleanly.`;
    await reportJobUpdate(opts, job.id, { status: "completed", log: dryLog }, fetchFn);
    return { ok: true, dryRun: true };
  }

  let logBuf = header;
  let lastPushAt = 0;

  const flushProgress = async (force = false) => {
    const now = Date.now();
    if (!force && now - lastPushAt < 2500) return;
    lastPushAt = now;
    await reportJobUpdate(opts, job.id, { status: "running", log: logBuf.slice(-30_000) }, fetchFn);
  };

  await flushProgress(true);

  return new Promise((resolvePromise) => {
    const child = spawn(invocation.bin, invocation.args, {
      cwd: opts.workdir,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const append = (chunk) => {
      const text = chunk.toString("utf8");
      process.stdout.write(text);
      logBuf += text;
      if (logBuf.length > 60_000) logBuf = logBuf.slice(-45_000);
      void flushProgress(false);
    };

    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    child.once("error", async (err) => {
      const errMsg = `Failed to launch ${invocation.bin}: ${err.message}`;
      logBuf += `\n${errMsg}\n`;
      await reportJobUpdate(opts, job.id, { status: "failed", log: logBuf.slice(-30_000), error: errMsg }, fetchFn);
      resolvePromise({ ok: false, error: errMsg });
    });

    child.once("exit", async (code) => {
      const ok = code === 0;
      const tail = `\n[${opts.workerId}] ${invocation.bin} exited with code ${code ?? -1}.\n`;
      logBuf += tail;
      await reportJobUpdate(
        opts,
        job.id,
        {
          status: ok ? "completed" : "failed",
          log: logBuf.slice(-30_000),
          error: ok ? "" : `${invocation.bin} exited with code ${code ?? -1}`,
        },
        fetchFn,
      );
      resolvePromise({ ok, code });
    });
  });
}

function runIdleShutdownAction(opts, spawnFn = spawn) {
  const command = opts.idleShutdownCmd || (opts.selfShutdown ? "sudo -n poweroff || sudo -n shutdown -h now" : "");
  if (!command) return Promise.resolve({ ran: false });
  console.log(`[render-worker] Executing idle shutdown command: ${command}`);
  return new Promise((resolvePromise) => {
    const child = spawnFn("sh", ["-c", command], { stdio: "inherit" });
    child.once("error", (err) => {
      console.error(`[render-worker] Shutdown command failed: ${err.message}`);
      resolvePromise({ ran: true, ok: false, error: err.message });
    });
    child.once("exit", (code) => {
      resolvePromise({ ran: true, ok: code === 0, code });
    });
  });
}

export async function runRenderWorker(rawArgv = process.argv.slice(2), deps = {}) {
  const opts = parseRenderWorkerArgs(rawArgv);
  const fetchFn = deps.fetchFn || fetch;
  const nowFn = deps.nowFn || (() => Date.now());
  const sleepFn = deps.sleepFn || sleep;
  const onIdleShutdown = deps.onIdleShutdown || (() => runIdleShutdownAction(opts));

  if (opts.help) {
    console.log(`Usage: node scripts/render-worker.mjs [options]
  --origin <url>           Build Robots site origin (default: https://buildrobots.us)
  --token <secret>         Worker token sent as X-Render-Token (or env RENDER_AGENT_TOKEN)
  --agents <list>          Comma-separated allowed CLIs: claude,codex (default: claude,codex)
  --workdir <path>         Working directory containing Blender project files
  --worker-id <name>       Worker identifier shown in job logs (default: hostname)
  --poll-ms <ms>           Poll interval when queue is empty (default: 3000)
  --idle-shutdown-sec <s>  Shut down after this many idle seconds (default: 120)
  --idle-shutdown-ms <ms>  Shut down after this many idle milliseconds (default: 120000)
  --no-idle-shutdown       Disable automatic idle shutdown
  --self-shutdown          Power off the VM cleanly on idle shutdown (sudo -n poweroff)
  --idle-shutdown-cmd <c>  Custom command to run on idle shutdown (e.g. gcloud stop / poweroff)
  --once                   Claim & execute at most one job, then exit
  --dry-run                Claim a job and mark completed without invoking claude/codex`);
    return { reason: "help", jobsExecuted: 0 };
  }

  if (!opts.token && !opts.cookie && opts.email && !deps.fetchFn) {
    console.log(`[render-worker] Acquiring session cookie for ${opts.email} at ${opts.origin}...`);
    opts.cookie = await acquireBuildrobotsSessionCookie(opts.origin, opts.email);
  }

  const idleLabel = opts.idleShutdownMs > 0 ? `${Math.round(opts.idleShutdownMs / 1000)}s idle auto-shutdown` : "no idle shutdown";
  console.log(
    `[render-worker] Isolated pull-worker "${opts.workerId}" polling ${opts.origin} (agents=${opts.agents.join(",")}, ${idleLabel}, no Dialtone mesh)`,
  );

  let stopping = false;
  const onSignal = () => { stopping = true; };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  let lastActivityAt = nowFn();
  let jobsExecuted = 0;

  try {
    while (!stopping) {
      try {
        const job = await claimNextJob(opts, fetchFn);
        if (job) {
          lastActivityAt = nowFn();
          await executeJob(opts, job, fetchFn);
          jobsExecuted += 1;
          lastActivityAt = nowFn();
          if (opts.once) return { reason: "once", jobsExecuted };
          continue;
        }
        if (opts.once) return { reason: "once-empty", jobsExecuted };
      } catch (err) {
        console.error(`[render-worker] Poll error: ${err instanceof Error ? err.message : String(err)}`);
        if (opts.once) throw err;
      }

      if (opts.idleShutdownMs > 0 && nowFn() - lastActivityAt >= opts.idleShutdownMs) {
        const idleSec = Math.round((nowFn() - lastActivityAt) / 1000);
        console.log(`[render-worker] No jobs arrived for ${idleSec}s (limit ${Math.round(opts.idleShutdownMs / 1000)}s) — closing node cleanly.`);
        await onIdleShutdown({ workerId: opts.workerId, idleMs: nowFn() - lastActivityAt, jobsExecuted });
        return { reason: "idle-shutdown", jobsExecuted };
      }

      await sleepFn(opts.pollMs);
    }
    return { reason: "signal", jobsExecuted };
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runRenderWorker().catch((err) => {
    console.error("render-worker FAILED:", err?.stack || err);
    process.exit(1);
  });
}
