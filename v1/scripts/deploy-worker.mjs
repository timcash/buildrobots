// Deploy backend changes using the existing website assets and account bindings.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export function deploymentMetadata(settings) {
  if (!settings.bindings?.some(binding => binding.name === "ASSETS" && binding.type === "assets")) {
    throw new Error("Refusing a backend-only deployment without the existing ASSETS binding");
  }
  const metadata = {
    main_module: "index.js",
    keep_assets: true,
    keep_bindings: ["secret_text"],
    compatibility_date: settings.compatibility_date,
    compatibility_flags: settings.compatibility_flags || [],
    bindings: [
      ...settings.bindings.filter(binding => binding.name !== "JOIN_EMAIL" && binding.type !== "secret_text"),
      { name: "JOIN_EMAIL", type: "send_email", destination_address: "timcash@gmail.com" },
    ],
    annotations: { "workers/message": "Forward Build Robots join forms to timcash@gmail.com" },
  };
  for (const key of ["logpush", "placement", "limits", "tail_consumers", "observability", "cache_options"]) {
    if (settings[key] !== undefined) metadata[key] = settings[key];
  }
  return metadata;
}

export async function deployWorker() {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!/^[a-f0-9]{32}$/.test(account || "") || !token) throw new Error("Cloudflare deployment credentials are missing");
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/buildrobots-v1`;
  async function api(path, method = "GET", body) {
    const response = await fetch(endpoint + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}) },
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(`Cloudflare ${method} ${path || "/script"} failed: ${response.status} ${JSON.stringify(result.errors)}`);
    return result.result;
  }
  async function homepageHash() {
    const response = await fetch("https://buildrobots.us/", { headers: { "Cache-Control": "no-cache" } });
    if (!response.ok) throw new Error(`Homepage check failed: ${response.status}`);
    return createHash("sha256").update(await response.text()).digest("hex");
  }
  const before = await homepageHash();
  const settings = await api("/settings");
  const source = (await readFile(process.argv[2] || ".worker-deploy/index.js", "utf8"))
    .replace(/^\/\/# sourceMappingURL=.*$/m, "");
  const upload = new FormData();
  upload.set("metadata", JSON.stringify(deploymentMetadata(settings)));
  upload.set("index.js", new Blob([source], { type: "application/javascript+module" }), "index.js");
  const deployed = await api("?bindings_inherit=strict", "PUT", upload);
  const existing = await api("/schedules");
  const crons = new Set((Array.isArray(existing) ? existing : existing.schedules || []).map(schedule => schedule.cron));
  crons.add("*/5 * * * *");
  await api("/schedules", "PUT", [...crons].map(cron => ({ cron })));
  const after = await homepageHash();
  if (before !== after) throw new Error("The homepage changed during deployment; review the active assets");
  console.log(JSON.stringify({ deployed: true, version: deployed.version_id, homepage_unchanged: true, notification_recipient: "timcash@gmail.com", crons: [...crons] }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await deployWorker();
