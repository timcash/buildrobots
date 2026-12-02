import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { applySiteContentToHtml, handleRenderApi, handleSiteContentApi, verifyCloudflareAccessJwt, type Env } from "../worker/index.ts";
import { RENDER_MODELS, resolveRenderModelRoute } from "../worker/render-models.ts";
import type { Database, Statement } from "../worker/join-email.ts";

function sqliteDatabase(): Database {
  const sqlite = new DatabaseSync(":memory:");
  const statement = (sql: string, values: unknown[] = []): Statement => ({
    bind: (...next) => statement(sql, next),
    run: async () => sqlite.prepare(sql).run(...(values as never[])),
    first: async <T>() => (sqlite.prepare(sql).get(...(values as never[])) as T | undefined) ?? null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...(values as never[])) as T[] }),
  });
  return {
    prepare: (sql) => statement(sql),
    batch: async (statements) => Promise.all(statements.map((s) => s.run())),
  };
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: {
      fetch: async (req: Request) => {
        const path = new URL(req.url).pathname;
        if (path === "/render/blender-index.json") {
          const raw = readFileSync(new URL("../public/render/blender-index.json", import.meta.url), "utf8");
          return new Response(raw, { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response("ok");
      },
    },
    SIGNUPS: sqliteDatabase(),
    SIGNUP_LIMIT: { limit: async () => ({ success: true }) },
    ...overrides,
  };
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

test("/api/render/prompt enforces Cloudflare Access JWT when configured, rejects cross-origin, and checks rate limit", async () => {
  const accessEnv = makeEnv({
    LEGION_RENDER_ORIGIN: "https://legion.example.test",
    CF_ACCESS_TEAM_DOMAIN: "amr-test.cloudflareaccess.com",
    CF_ACCESS_AUD: "test-aud-tag",
  });

  // Missing Cloudflare Access JWT -> 401
  const missingJwt = await worker.fetch(
    new Request("https://buildrobots.us/api/render/prompt", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
      body: JSON.stringify({ agent: "antigravity", model: "neon", mode: "full-access", prompt: "test" }),
    }),
    accessEnv,
  );
  assert.equal(missingJwt.status, 401);

  // Cross-origin POST -> 403
  const foreignOrigin = await worker.fetch(
    new Request("https://buildrobots.us/api/render/prompt", {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "test" }),
    }),
    accessEnv,
  );
  assert.equal(foreignOrigin.status, 403);

  // Rate-limited POST -> 429
  const limitedEnv = makeEnv({
    LEGION_RENDER_ORIGIN: "https://legion.example.test",
    SIGNUP_LIMIT: { limit: async () => ({ success: false }) },
  });
  const limited = await worker.fetch(
    new Request("https://buildrobots.us/api/render/prompt", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "test" }),
    }),
    limitedEnv,
  );
  assert.equal(limited.status, 429);

  // Wrong method -> 405
  const wrongMethod = await worker.fetch(
    new Request("https://buildrobots.us/api/render/prompt", { method: "GET" }),
    accessEnv,
  );
  assert.equal(wrongMethod.status, 405);
});

test("verifyCloudflareAccessJwt validates RS256 signature, audience, and expiry", async () => {
  const keyPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pubJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey & { kid?: string };
  pubJwk.kid = "test-kid-1";

  const makeJwt = async (payloadObj: Record<string, unknown>) => {
    const hdr = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid: "test-kid-1" })));
    const pay = toBase64Url(new TextEncoder().encode(JSON.stringify(payloadObj)));
    const sig = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(`${hdr}.${pay}`)),
    );
    return `${hdr}.${pay}.${toBase64Url(sig)}`;
  };

  const mockFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200, headers: { "Content-Type": "application/json" } });

  const validJwt = await makeJwt({
    aud: ["amr-aud-123"],
    exp: Math.floor(Date.now() / 1000) + 300,
    email: "tim@advancedmetalresearch.com",
  });
  const ok = await verifyCloudflareAccessJwt(validJwt, "amr.cloudflareaccess.com", "amr-aud-123", mockFetch);
  assert.equal(ok.ok, true);
  assert.equal(ok.email, "tim@advancedmetalresearch.com");

  const wrongAud = await verifyCloudflareAccessJwt(validJwt, "amr.cloudflareaccess.com", "wrong-aud", mockFetch);
  assert.equal(wrongAud.ok, false);

  const expiredJwt = await makeJwt({ aud: ["amr-aud-123"], exp: Math.floor(Date.now() / 1000) - 10 });
  const expired = await verifyCloudflareAccessJwt(expiredJwt, "amr.cloudflareaccess.com", "amr-aud-123", mockFetch);
  assert.equal(expired.ok, false);
});

test("/api/render/catalog returns all 58 indexed .blend scenes with preview_url and animated loop video_url where available", async () => {
  const env = makeEnv();
  const res = await worker.fetch(new Request("https://buildrobots.us/api/render/catalog"), env);
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    count: number;
    files: Array<{ name: string; preview_url?: string; video_url?: string; preview_video_url?: string }>;
  };
  assert.equal(body.count, 58);
  assert.ok(body.files.every((f) => typeof f.preview_url === "string" && f.preview_url.length > 0), "every scene has a preview_url");
  const animated = body.files.filter((f) => typeof f.video_url === "string" && f.video_url.endsWith(".mp4"));
  assert.ok(animated.length >= 45, `expected >= 45 animated scenes, got ${animated.length}`);
  assert.ok(animated.every((f) => typeof f.preview_video_url === "string" && f.preview_video_url.endsWith(".mp4")));
});

test("/render UI loops animated videos in gallery and stage, supports frame thumbnail selection, uses flat square styling, has no token/code input box, and includes all 4 timcash/agent options", () => {
  const html = readFileSync(new URL("../render/index.html", import.meta.url), "utf8");
  const src = readFileSync(new URL("../src/render.ts", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/render.css", import.meta.url), "utf8");
  assert.doesNotMatch(src, /token-field|RENDER_AGENT_TOKEN|Operator access token/i);
  assert.match(src, /class="scene-tile-video"[^>]*muted loop playsinline/);
  assert.match(src, /addEventListener\("mouseenter"/);
  assert.match(src, /autoplay loop muted playsinline/);
  assert.match(src, /id="thumb-scrubber"/);
  assert.match(src, /\/api\/render\/thumbnails/);
  assert.match(src, /\/api\/render\/hidden/);
  assert.match(src, /View hidden items/);
  assert.match(src, /scene-hide-btn/);
  assert.doesNotMatch(css, /backdrop-filter|box-shadow|linear-gradient|border-radius:\s*[1-9]/i);
  assert.doesNotMatch(css, /border(?:-(?:top|right|bottom|left))?\s*:\s*[1-9]/i, "render UI should not use visible borders");
  assert.doesNotMatch(css, /border-color\s*:/i, "render UI should not set border-color");
  assert.match(html, /data-site-menu/);
  assert.match(src, /setupSiteMenu\(\)/);
  assert.doesNotMatch(src, /stage-topbar|gallery-toolbar/, "all buttons and fields belong on the bottom, leaving only video and top-right menu");
  assert.match(src, /RENDER_MODELS/);
  assert.match(src, /id="hud-model"/);
  assert.match(src, /id="hud-effort"/);
  assert.match(src, /id="chat-toggle"/);
  assert.match(src, /id="hud-chat-send"/);
  assert.match(src, /\/api\/render\/chats/);
  assert.match(src, /\/api\/render\/queue/);
  assert.doesNotMatch(src, /id="hud-agent"|id="hud-mode"/, "UI should only expose Model and Effort controls");
});

test("render model catalog lists newest model per series only, auto-routes to timcash/agent providers with full-access, and rejects superseded models", async () => {
  const seenSeries = new Set<string>();
  const seenProviders = new Set<string>();
  assert.ok(RENDER_MODELS.length >= 16, `expected expanded newest-per-series model list, got ${RENDER_MODELS.length}`);
  for (const model of RENDER_MODELS) {
    assert.ok(model.series.length > 0, `${model.id} declares a series`);
    assert.ok(!seenSeries.has(model.series), `duplicate series ${model.series}`);
    seenSeries.add(model.series);
    seenProviders.add(model.provider);
    assert.ok(model.efforts.includes(model.defaultEffort), `${model.id} defaultEffort is in efforts`);
    for (const effort of model.efforts) {
      const route = resolveRenderModelRoute(model.id, effort);
      assert.equal(route.ok, true, `expected ${model.id}/${effort} to route cleanly`);
      if (route.ok) {
        assert.equal(route.agent, model.provider);
        assert.equal(route.effort, effort);
        assert.equal(route.mode, "full-access");
      }
    }
  }
  for (const provider of ["antigravity", "claude", "codex", "grok-build"]) {
    assert.ok(seenProviders.has(provider), `missing backend route for provider ${provider}`);
  }

  // Automatic backend provider routing + effort suffixing.
  assert.deepEqual(resolveRenderModelRoute("opus", "max"), {
    ok: true,
    agent: "claude",
    modelId: "opus",
    providerModel: "opus",
    effort: "max",
    mode: "full-access",
  });
  assert.deepEqual(resolveRenderModelRoute("gpt-6.2-sol", "ultra"), {
    ok: true,
    agent: "codex",
    modelId: "gpt-6.2-sol",
    providerModel: "gpt-6.2-sol",
    effort: "ultra",
    mode: "full-access",
  });
  assert.deepEqual(resolveRenderModelRoute("grok-4.7", "medium"), {
    ok: true,
    agent: "grok-build",
    modelId: "grok-4.7",
    providerModel: "grok-4.7",
    effort: "medium",
    mode: "full-access",
  });
  assert.deepEqual(resolveRenderModelRoute("gemini-4-neon", "xhigh"), {
    ok: true,
    agent: "antigravity",
    modelId: "gemini-4-neon",
    providerModel: "gemini-4-neon-xhigh",
    effort: "xhigh",
    mode: "full-access",
  });
  assert.deepEqual(resolveRenderModelRoute("neon", ""), {
    ok: true,
    agent: "antigravity",
    modelId: "gemini-4-neon",
    providerModel: "gemini-4-neon-high",
    effort: "high",
    mode: "full-access",
  });

  // Unsupported effort for a model is rejected.
  assert.equal(resolveRenderModelRoute("grok-4.7", "ultra").ok, false);

  // Superseded models from older versions of each series are rejected both directly and via /api/render/prompt.
  const env = makeEnv({ LEGION_RENDER_ORIGIN: "https://legion.example.test" });
  for (const oldModel of [
    "claude-opus-4-6",
    "claude-sonnet-4-6",
    "claude-haiku-4-5",
    "gpt-5.4",
    "gpt-6.1-sol",
    "gpt-6-astra",
    "gpt-5.6-terra",
    "gemini-2.5-pro",
    "gemini-2.5-flash",
    "grok-4",
    "grok-code-fast-1",
  ]) {
    assert.equal(resolveRenderModelRoute(oldModel, "high").ok, false, `expected ${oldModel} rejected`);
    const res = await handleRenderApi(
      new Request("https://buildrobots.us/api/render/prompt", {
        method: "POST",
        headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
        body: JSON.stringify({ model: oldModel, effort: "high", prompt: "Render test" }),
      }),
      env,
    );
    assert.equal(res.status, 400, `expected 400 for superseded ${oldModel}`);
  }
});

test("/api/render/thumbnails persists, returns, and resets custom video frame thumbnails in D1", async () => {
  const env = makeEnv();
  const sampleJpeg = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

  // Initial GET is empty.
  const empty = await worker.fetch(new Request("https://buildrobots.us/api/render/thumbnails"), env);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { thumbnails: {} });

  // Save a chosen frame thumbnail.
  const save = await worker.fetch(
    new Request("https://buildrobots.us/api/render/thumbnails", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
      body: JSON.stringify({ scene_id: "servomotor.blend", frame_time: 2.5, image_data: sampleJpeg }),
    }),
    env,
  );
  assert.equal(save.status, 200);

  // GET returns the saved thumbnail.
  const loaded = await worker.fetch(new Request("https://buildrobots.us/api/render/thumbnails"), env);
  const body = (await loaded.json()) as { thumbnails: Record<string, { frame_time: number; image_data: string }> };
  assert.equal(body.thumbnails["servomotor.blend"].frame_time, 2.5);
  assert.equal(body.thumbnails["servomotor.blend"].image_data, sampleJpeg);

  // Invalid image data is rejected.
  const bad = await worker.fetch(
    new Request("https://buildrobots.us/api/render/thumbnails", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
      body: JSON.stringify({ scene_id: "servomotor.blend", frame_time: 1, image_data: "javascript:alert(1)" }),
    }),
    env,
  );
  assert.equal(bad.status, 400);

  // Reset clears the custom thumbnail.
  const reset = await worker.fetch(
    new Request("https://buildrobots.us/api/render/thumbnails", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
      body: JSON.stringify({ scene_id: "servomotor.blend", reset: true }),
    }),
    env,
  );
  assert.equal(reset.status, 200);
  const afterReset = await worker.fetch(new Request("https://buildrobots.us/api/render/thumbnails"), env);
  assert.deepEqual(await afterReset.json(), { thumbnails: {} });
});

test("/api/render/prompt logs chats to Cloudflare D1 with user_id, ip_address, geolocation, and updates job responses", async () => {
  const keyPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pubJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey & { kid?: string };
  pubJwk.kid = "chat-kid-1";

  const makeJwt = async (payloadObj: Record<string, unknown>) => {
    const hdr = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid: "chat-kid-1" })));
    const pay = toBase64Url(new TextEncoder().encode(JSON.stringify(payloadObj)));
    const sig = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(`${hdr}.${pay}`)),
    );
    return `${hdr}.${pay}.${toBase64Url(sig)}`;
  };

  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/cdn-cgi/access/certs")) {
      return new Response(JSON.stringify({ keys: [pubJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/api/render/prompt")) {
      return new Response(JSON.stringify({ job: { id: "job-abc-123", status: "running", logTail: "Starting render…" } }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/api/render/jobs/job-abc-123")) {
      return new Response(
        JSON.stringify({ job: { id: "job-abc-123", status: "completed", log: "Rendered servomotor cleanly." } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    throw new Error(`Unexpected upstream URL: ${url}`);
  };

  const env = makeEnv({
    LEGION_RENDER_ORIGIN: "https://legion.example.test",
    CF_ACCESS_TEAM_DOMAIN: "amr-chat-test.cloudflareaccess.com",
    CF_ACCESS_AUD: "chat-aud-123",
  });

  const jwt = await makeJwt({
    aud: ["chat-aud-123"],
    exp: Math.floor(Date.now() / 1000) + 300,
    sub: "user-uuid-42",
    email: "timcash@gmail.com",
  });

  // Unauthenticated GET /api/render/chats is rejected.
  const unauthChats = await handleRenderApi(new Request("https://buildrobots.us/api/render/chats"), env, mockFetch);
  assert.equal(unauthChats.status, 401);

  // Submit a render chat prompt with IP + Cloudflare request.cf geolocation.
  const promptReq = new Request("https://buildrobots.us/api/render/prompt", {
    method: "POST",
    headers: {
      Origin: "https://buildrobots.us",
      "Content-Type": "application/json",
      Cookie: `CF_Authorization=${jwt}`,
      "CF-Connecting-IP": "198.51.100.24",
      "User-Agent": "BuildRobots-Test/1.0",
    },
    body: JSON.stringify({
      scene_id: "servomotor-1",
      blend: "servomotor.blend",
      model: "gemini-4-neon",
      effort: "xhigh",
      prompt: "Make the stator housing matte black",
    }),
  });
  Object.defineProperty(promptReq, "cf", {
    value: {
      country: "US",
      region: "Utah",
      regionCode: "UT",
      city: "Salt Lake City",
      postalCode: "84101",
      latitude: "40.7608",
      longitude: "-111.8910",
      timezone: "America/Denver",
      continent: "NA",
      colo: "SLC",
      asn: 13335,
      asOrganization: "Cloudflare, Inc.",
    },
  });

  const promptRes = await handleRenderApi(promptReq, env, mockFetch);
  assert.equal(promptRes.status, 202);

  // Poll the job so the D1 log records the completed agent response.
  const pollReq = new Request("https://buildrobots.us/api/render/jobs/job-abc-123", {
    headers: { Cookie: `CF_Authorization=${jwt}` },
  });
  const pollRes = await handleRenderApi(pollReq, env, mockFetch);
  assert.equal(pollRes.status, 200);

  // Read back the persisted chat log from D1 via GET /api/render/chats.
  const listRes = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/chats?scene_id=servomotor-1", {
      headers: { Cookie: `CF_Authorization=${jwt}` },
    }),
    env,
    mockFetch,
  );
  assert.equal(listRes.status, 200);
  const { chats } = (await listRes.json()) as {
    chats: Array<{
      user_id: string;
      user_email: string;
      ip_address: string;
      country: string;
      region: string;
      region_code: string;
      city: string;
      postal_code: string;
      latitude: string;
      longitude: string;
      timezone: string;
      continent: string;
      colo: string;
      asn: string;
      as_organization: string;
      geo: Record<string, string>;
      user_agent: string;
      scene_id: string;
      blend: string;
      agent: string;
      model: string;
      effort: string;
      mode: string;
      prompt: string;
      job_id: string;
      status: string;
      upstream_status: number;
      response_text: string;
    }>;
  };
  assert.equal(chats.length, 1);
  const row = chats[0];
  assert.equal(row.user_id, "user-uuid-42");
  assert.equal(row.user_email, "timcash@gmail.com");
  assert.equal(row.ip_address, "198.51.100.24");
  assert.equal(row.country, "US");
  assert.equal(row.region, "Utah");
  assert.equal(row.region_code, "UT");
  assert.equal(row.city, "Salt Lake City");
  assert.equal(row.postal_code, "84101");
  assert.equal(row.latitude, "40.7608");
  assert.equal(row.longitude, "-111.8910");
  assert.equal(row.timezone, "America/Denver");
  assert.equal(row.continent, "NA");
  assert.equal(row.colo, "SLC");
  assert.equal(row.asn, "13335");
  assert.equal(row.as_organization, "Cloudflare, Inc.");
  assert.equal(row.geo.city, "Salt Lake City");
  assert.equal(row.user_agent, "BuildRobots-Test/1.0");
  assert.equal(row.scene_id, "servomotor-1");
  assert.equal(row.blend, "servomotor.blend");
  assert.equal(row.agent, "antigravity");
  assert.equal(row.model, "gemini-4-neon-xhigh");
  assert.equal(row.effort, "xhigh");
  assert.equal(row.mode, "full-access");
  assert.equal(row.prompt, "Make the stator housing matte black");
  assert.equal(row.job_id, "job-abc-123");
  assert.equal(row.status, "completed");
  assert.equal(row.upstream_status, 202);
  assert.equal(row.response_text, "Rendered servomotor cleanly.");

  // Without LEGION_RENDER_ORIGIN, /api/render/prompt queues directly in Cloudflare D1 (no Legion needed),
  // /api/render/health reports healthy cloudflare-d1 mode, and /api/render/jobs/:id reads & updates the D1 job.
  const d1OnlyEnv = makeEnv({
    LEGION_RENDER_ORIGIN: "",
    CF_ACCESS_TEAM_DOMAIN: "amr-chat-test.cloudflareaccess.com",
    CF_ACCESS_AUD: "chat-aud-123",
  });
  const d1Health = await handleRenderApi(new Request("https://buildrobots.us/api/render/health"), d1OnlyEnv, mockFetch);
  assert.equal(d1Health.status, 200);
  assert.deepEqual(await d1Health.json(), {
    ok: true,
    mode: "cloudflare-d1",
    queued: 0,
    autoscale: { configured: false, idle_shutdown_seconds: 120 },
  });

  const d1PromptReq = new Request("https://buildrobots.us/api/render/prompt", {
    method: "POST",
    headers: {
      Origin: "https://buildrobots.us",
      "Content-Type": "application/json",
      Cookie: `CF_Authorization=${jwt}`,
      "CF-Connecting-IP": "203.0.113.9",
      "CF-IPCountry": "CA",
    },
    body: JSON.stringify({ scene_id: "reducer-1", blend: "reducer.blend", model: "haiku", effort: "low", prompt: "Increase contrast" }),
  });
  const d1PromptRes = await handleRenderApi(d1PromptReq, d1OnlyEnv, mockFetch);
  assert.equal(d1PromptRes.status, 202);
  const d1PromptBody = (await d1PromptRes.json()) as { ok: boolean; mode: string; job: { id: string; status: string } };
  assert.equal(d1PromptBody.ok, true);
  assert.equal(d1PromptBody.mode, "cloudflare-d1");
  assert.equal(d1PromptBody.job.status, "queued");
  assert.ok(d1PromptBody.job.id.length > 0);

  const d1JobGet = await handleRenderApi(
    new Request(`https://buildrobots.us/api/render/jobs/${d1PromptBody.job.id}`, { headers: { Cookie: `CF_Authorization=${jwt}` } }),
    d1OnlyEnv,
    mockFetch,
  );
  assert.equal(d1JobGet.status, 200);
  assert.equal(((await d1JobGet.json()) as { job: { status: string } }).job.status, "queued");

  const d1JobUpdate = await handleRenderApi(
    new Request(`https://buildrobots.us/api/render/jobs/${d1PromptBody.job.id}`, {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: `CF_Authorization=${jwt}` },
      body: JSON.stringify({ status: "completed", log: "Rendered via remote worker without Legion." }),
    }),
    d1OnlyEnv,
    mockFetch,
  );
  assert.equal(d1JobUpdate.status, 200);
  assert.equal(((await d1JobUpdate.json()) as { job: { status: string } }).job.status, "completed");

  const d1List = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/chats", { headers: { Cookie: `CF_Authorization=${jwt}` } }),
    d1OnlyEnv,
    mockFetch,
  );
  const d1Data = (await d1List.json()) as {
    chats: Array<{ user_id: string; ip_address: string; country: string; status: string; response_text: string; prompt: string }>;
  };
  assert.equal(d1Data.chats.length, 1);
  assert.equal(d1Data.chats[0].user_id, "user-uuid-42");
  assert.equal(d1Data.chats[0].ip_address, "203.0.113.9");
  assert.equal(d1Data.chats[0].country, "CA");
  assert.equal(d1Data.chats[0].status, "completed");
  assert.match(d1Data.chats[0].response_text, /without Legion/i);
  assert.equal(d1Data.chats[0].prompt, "Increase contrast");

  // If an optional external origin returns non-JSON (e.g. Cloudflare 530 "error code: 1016"),
  // the Worker MUST return valid JSON instead of forwarding plain text that breaks res.json().
  const brokenUpstreamEnv = makeEnv({ LEGION_RENDER_ORIGIN: "https://dead-tunnel.trycloudflare.com" });
  const cf530Fetch: typeof fetch = async () =>
    new Response("error code: 1016", { status: 530, headers: { "Content-Type": "text/plain; charset=UTF-8" } });
  const badHealth = await handleRenderApi(new Request("https://buildrobots.us/api/render/health"), brokenUpstreamEnv, cf530Fetch);
  assert.equal(badHealth.status, 503);
  assert.match(badHealth.headers.get("Content-Type") || "", /application\/json/);
  assert.match(((await badHealth.json()) as { error: string }).error, /1016/);

  const badPrompt = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/prompt", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
      body: JSON.stringify({ scene_id: "reducer-1", blend: "reducer.blend", model: "haiku", effort: "low", prompt: "Test" }),
    }),
    brokenUpstreamEnv,
    cf530Fetch,
  );
  assert.equal(badPrompt.status, 503);
  assert.match(badPrompt.headers.get("Content-Type") || "", /application\/json/);
  assert.match(((await badPrompt.json()) as { error: string }).error, /1016/);
});

test("POST /api/render/chats saves multi-user component chats in D1 and GET /api/render/queue shows active jobs globally and per component", async () => {
  const keyPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pubJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey & { kid?: string };
  pubJwk.kid = "team-kid-1";

  const makeJwt = async (sub: string, email: string) => {
    const hdr = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid: "team-kid-1" })));
    const pay = toBase64Url(
      new TextEncoder().encode(JSON.stringify({ aud: ["team-aud"], exp: Math.floor(Date.now() / 1000) + 300, sub, email })),
    );
    const sig = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(`${hdr}.${pay}`)),
    );
    return `${hdr}.${pay}.${toBase64Url(sig)}`;
  };

  let legionJobStatus = "running";
  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/cdn-cgi/access/certs")) {
      return new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url.endsWith("/api/render/prompt")) {
      return new Response(JSON.stringify({ job: { id: "job-queue-1", status: "running" } }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/api/render/jobs")) {
      return new Response(
        JSON.stringify({
          jobs: [
            { id: "job-queue-1", status: legionJobStatus, blend: "servomotor.blend", model: "opus", effort: "high", log: "Done!" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const env = makeEnv({
    LEGION_RENDER_ORIGIN: "https://legion.example.test",
    CF_ACCESS_TEAM_DOMAIN: "amr-team-test.cloudflareaccess.com",
    CF_ACCESS_AUD: "team-aud",
  });

  const timJwt = await makeJwt("uid-tim", "timcash@gmail.com");
  const alexJwt = await makeJwt("uid-alex", "alex@advancedmetalresearch.com");

  // User 1 posts a team chat on servomotor.
  const chat1 = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/chats", {
      method: "POST",
      headers: {
        Origin: "https://buildrobots.us",
        "Content-Type": "application/json",
        Cookie: `CF_Authorization=${timJwt}`,
        "CF-Connecting-IP": "198.51.100.10",
        "CF-IPCountry": "US",
      },
      body: JSON.stringify({ scene_id: "servomotor-1", blend: "servomotor.blend", message: "Let's try matte black housing" }),
    }),
    env,
    mockFetch,
  );
  assert.equal(chat1.status, 201);

  // User 2 replies on the same component.
  const chat2 = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/chats", {
      method: "POST",
      headers: {
        Origin: "https://buildrobots.us",
        "Content-Type": "application/json",
        Cookie: `CF_Authorization=${alexJwt}`,
        "CF-Connecting-IP": "203.0.113.55",
        "CF-IPCountry": "US",
      },
      body: JSON.stringify({ scene_id: "servomotor-1", blend: "servomotor.blend", message: "Agreed, running opus now" }),
    }),
    env,
    mockFetch,
  );
  assert.equal(chat2.status, 201);

  // User 2 submits a render job on servomotor-1.
  const renderRes = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/prompt", {
      method: "POST",
      headers: {
        Origin: "https://buildrobots.us",
        "Content-Type": "application/json",
        Cookie: `CF_Authorization=${alexJwt}`,
        "CF-Connecting-IP": "203.0.113.55",
      },
      body: JSON.stringify({ scene_id: "servomotor-1", blend: "servomotor.blend", model: "opus", effort: "high", prompt: "Matte black housing" }),
    }),
    env,
    mockFetch,
  );
  assert.equal(renderRes.status, 202);

  // Component chat thread contains both teammates' chats and the render run.
  const threadRes = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/chats?scene_id=servomotor-1", {
      headers: { Cookie: `CF_Authorization=${timJwt}` },
    }),
    env,
    mockFetch,
  );
  assert.equal(threadRes.status, 200);
  const { chats } = (await threadRes.json()) as {
    chats: Array<{ kind: string; user_email: string; ip_address: string; prompt: string }>;
  };
  assert.equal(chats.length, 3);
  assert.equal(chats.filter((c) => c.kind === "chat").length, 2);
  assert.equal(chats.filter((c) => c.kind === "render").length, 1);

  // Global queue shows the running item.
  const globalQueue = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/queue", { headers: { Cookie: `CF_Authorization=${timJwt}` } }),
    env,
    mockFetch,
  );
  assert.equal(globalQueue.status, 200);
  const globalData = (await globalQueue.json()) as { queue: Array<{ job_id: string; scene_id: string; status: string }> };
  assert.equal(globalData.queue.length, 1);
  assert.equal(globalData.queue[0].job_id, "job-queue-1");
  assert.equal(globalData.queue[0].status, "running");

  // Component queue shows it on servomotor-1 and is empty on another component.
  const servoQueue = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/queue?scene_id=servomotor-1", {
      headers: { Cookie: `CF_Authorization=${timJwt}` },
    }),
    env,
    mockFetch,
  );
  assert.equal(((await servoQueue.json()) as { queue: unknown[] }).queue.length, 1);

  const otherQueue = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/queue?scene_id=reducer-1", {
      headers: { Cookie: `CF_Authorization=${timJwt}` },
    }),
    env,
    mockFetch,
  );
  assert.equal(((await otherQueue.json()) as { queue: unknown[] }).queue.length, 0);

  // Once Legion marks the job completed, /api/render/queue reconciles it out of the active queue.
  legionJobStatus = "completed";
  const afterDone = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/queue", { headers: { Cookie: `CF_Authorization=${timJwt}` } }),
    env,
    mockFetch,
  );
  assert.equal(((await afterDone.json()) as { queue: unknown[] }).queue.length, 0);
});

test("/api/render/hidden hides and unhides scenes in D1", async () => {
  const env = makeEnv();

  const initial = await worker.fetch(new Request("https://buildrobots.us/api/render/hidden"), env);
  assert.equal(initial.status, 200);
  assert.deepEqual(await initial.json(), { hidden: [] });

  const hide = await worker.fetch(
    new Request("https://buildrobots.us/api/render/hidden", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
      body: JSON.stringify({ scene_id: "welding_cell.blend", hidden: true }),
    }),
    env,
  );
  assert.equal(hide.status, 200);
  assert.deepEqual(await hide.json(), { ok: true, hidden: ["welding_cell.blend"] });

  const listed = await worker.fetch(new Request("https://buildrobots.us/api/render/hidden"), env);
  assert.deepEqual(await listed.json(), { hidden: ["welding_cell.blend"] });

  const unhide = await worker.fetch(
    new Request("https://buildrobots.us/api/render/hidden", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
      body: JSON.stringify({ scene_id: "welding_cell.blend", hidden: false }),
    }),
    env,
  );
  assert.equal(unhide.status, 200);
  assert.deepEqual(await unhide.json(), { ok: true, hidden: [] });
});

test("main page stays open to the public while all 8 extra menu pages and /api/auth/session require login when Cloudflare Access is enabled", async () => {
  const accessEnv = makeEnv({
    CF_ACCESS_TEAM_DOMAIN: "amr-test.cloudflareaccess.com",
    CF_ACCESS_AUD: "test-aud-tag",
  });

  // Main page remains public (200) without Cloudflare Access headers.
  const home = await worker.fetch(new Request("https://buildrobots.us/"), accessEnv);
  assert.equal(home.status, 200);

  // All 8 extra pages + /api/auth/session fail closed with 401 when unauthenticated.
  for (const path of [
    "/supply-chain/",
    "/render/",
    "/video/",
    "/assembler/",
    "/map/",
    "/contracts/",
    "/policy/",
    "/workforce/",
    "/mesh/",
    "/api/auth/session",
  ]) {
    const res = await worker.fetch(new Request(`https://buildrobots.us${path}`), accessEnv);
    assert.equal(res.status, 401, `expected 401 for protected path ${path}`);
  }
});

test("homepage bottom-right dock holds slideshow controls and menu with all 9 pages in order", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/home.css", import.meta.url), "utf8");
  assert.match(css, /\.deck-hud-bottom \{[^}]*position: fixed;[^}]*bottom: var\(--edge-bottom\);/);
  assert.match(css, /\.slide-dock \{[^}]*display: flex;/);
  assert.match(css, /\.site-menu \{[^}]*flex-direction: column-reverse;/);
  assert.match(html, /data-slideshow/);
  assert.match(html, /data-slide-prev/);
  assert.match(html, /data-slide-next/);
  assert.match(html, /data-slide-index-toggle/);
  const menuStart = html.indexOf("data-site-menu");
  assert.ok(menuStart > 0, "missing data-site-menu on homepage");
  const menuHtml = html.slice(menuStart);
  const links = [...menuHtml.matchAll(/<a href="([^"]+)"><span>([^<]+)<\/span>/g)].map(([, href, label]) => [label, href]);
  assert.deepEqual(links, [
    ["Supply Chain", "/supply-chain/"],
    ["Render", "/render/"],
    ["Video", "/video/"],
    ["Assembler", "/assembler/"],
    ["Map", "/map/"],
    ["Contracts", "/contracts/"],
    ["Policy", "/policy/"],
    ["Workforce", "/workforce/"],
    ["Mesh", "/mesh/"],
  ]);
});

test("/api/site-content only lets timcash@gmail.com edit and serves live D1 updates to visitors", async () => {
  const keyPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pubJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey & { kid?: string };
  pubJwk.kid = "editor-kid-1";
  const mockFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200, headers: { "Content-Type": "application/json" } });

  const makeJwt = async (email: string) => {
    const hdr = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RSASSA-PKCS1-v1_5".startsWith("RS") ? "RS256" : "RS256", kid: "editor-kid-1" })));
    const pay = toBase64Url(
      new TextEncoder().encode(
        JSON.stringify({ aud: ["site-aud"], exp: Math.floor(Date.now() / 1000) + 300, email }),
      ),
    );
    const sig = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(`${hdr}.${pay}`)),
    );
    return `${hdr}.${pay}.${toBase64Url(sig)}`;
  };

  const env = makeEnv({
    CF_ACCESS_TEAM_DOMAIN: "amr-site-test.cloudflareaccess.com",
    CF_ACCESS_AUD: "site-aud",
  });

  // Public visitor sees canEdit: false and cannot POST.
  const anonGet = await handleSiteContentApi(new Request("https://buildrobots.us/api/site-content"), env, mockFetch);
  assert.equal(anonGet.status, 200);
  assert.deepEqual(await anonGet.json(), { content: {}, canEdit: false });

  const anonPost = await handleSiteContentApi(
    new Request("https://buildrobots.us/api/site-content", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
      body: JSON.stringify({ updates: { "plan.title": "Hacked" } }),
    }),
    env,
    mockFetch,
  );
  assert.equal(anonPost.status, 401);

  // Another authenticated email sees canEdit: false and gets 403 on POST.
  const otherJwt = await makeJwt("someoneelse@advancedmetalresearch.com");
  const otherGet = await handleSiteContentApi(
    new Request("https://buildrobots.us/api/site-content", {
      headers: { Cookie: `CF_Authorization=${otherJwt}` },
    }),
    env,
    mockFetch,
  );
  assert.deepEqual(await otherGet.json(), { content: {}, canEdit: false });

  const otherPost = await handleSiteContentApi(
    new Request("https://buildrobots.us/api/site-content", {
      method: "POST",
      headers: {
        Origin: "https://buildrobots.us",
        "Content-Type": "application/json",
        Cookie: `CF_Authorization=${otherJwt}`,
      },
      body: JSON.stringify({ updates: { "plan.title": "Not allowed" } }),
    }),
    env,
    mockFetch,
  );
  assert.equal(otherPost.status, 403);

  // timcash@gmail.com sees canEdit: true and can save updates to D1.
  const timJwt = await makeJwt("timcash@gmail.com");
  const timGet = await handleSiteContentApi(
    new Request("https://buildrobots.us/api/site-content", {
      headers: { Cookie: `CF_Authorization=${timJwt}` },
    }),
    env,
    mockFetch,
  );
  assert.deepEqual(await timGet.json(), { content: {}, canEdit: true, email: "timcash@gmail.com" });

  const timSave = await handleSiteContentApi(
    new Request("https://buildrobots.us/api/site-content", {
      method: "POST",
      headers: {
        Origin: "https://buildrobots.us",
        "Content-Type": "application/json",
        Cookie: `CF_Authorization=${timJwt}`,
      },
      body: JSON.stringify({ updates: { "membership.lead": "Live <updated> $1,000 fee." } }),
    }),
    env,
    mockFetch,
  );
  assert.equal(timSave.status, 200);
  const savedBody = (await timSave.json()) as { ok: boolean; content: Record<string, string> };
  assert.equal(savedBody.ok, true);
  assert.equal(savedBody.content["membership.lead"], "Live <updated> $1,000 fee.");

  // SSR HTML rewriting escapes HTML and serves the live D1 copy immediately.
  const rewritten = applySiteContentToHtml(
    `<p class="plan-lead" data-content-key="membership.lead">Old text</p>`,
    savedBody.content,
  );
  assert.equal(rewritten, `<p class="plan-lead" data-content-key="membership.lead">Live &lt;updated&gt; $1,000 fee.</p>`);

  // Resetting keys clears the D1 override.
  const resetRes = await handleSiteContentApi(
    new Request("https://buildrobots.us/api/site-content", {
      method: "POST",
      headers: {
        Origin: "https://buildrobots.us",
        "Content-Type": "application/json",
        Cookie: `CF_Authorization=${timJwt}`,
      },
      body: JSON.stringify({ reset_keys: ["membership.lead"] }),
    }),
    env,
    mockFetch,
  );
  assert.equal(resetRes.status, 200);
  assert.deepEqual(await resetRes.json(), { ok: true, content: {} });
});

test("email magic-link login protects workspace routes, enforces single-use scanner-safe links, supports domain allowlists, and issues HttpOnly session cookies", async () => {
  const sentEmails: Array<{ from: unknown; to: string | string[]; subject: string; text: string; html?: string }> = [];
  const env = makeEnv({
    SESSION_SIGNING_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    MAGIC_LINK_ALLOWLIST: JSON.stringify({
      "buildrobots.us": ["timcash@gmail.com", "@advancedmetalresearch.com", "@gradient-robotics.com"],
    }),
    MAGIC_LINK_FROM: "login@buildrobots.us",
    SEND_EMAIL: {
      send: async (msg) => {
        sentEmails.push(msg);
      },
    },
  });

  // Public homepage stays open.
  const home = await worker.fetch(new Request("https://buildrobots.us/"), env);
  assert.equal(home.status, 200);

  // Unauthenticated browser navigation to /render/ redirects 303 to branded /login?next=%2Frender%2F.
  const unauthRender = await worker.fetch(
    new Request("https://buildrobots.us/render/", { headers: { Accept: "text/html" } }),
    env,
  );
  assert.equal(unauthRender.status, 303);
  assert.equal(unauthRender.headers.get("Location"), "/login?next=%2Frender%2F");

  // Unauthenticated JSON API request fails closed with 401.
  const unauthApi = await worker.fetch(new Request("https://buildrobots.us/api/auth/session"), env);
  assert.equal(unauthApi.status, 401);

  // Branded /login page renders Build Robots dark UI with zero Cloudflare Access text.
  const loginRes = await worker.fetch(new Request("https://buildrobots.us/login?next=%2Frender%2F"), env);
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.headers.get("X-Frame-Options"), "DENY");
  assert.equal(loginRes.headers.get("X-Content-Type-Options"), "nosniff");
  const loginHtml = await loginRes.text();
  assert.match(loginHtml, /Build Robots/);
  assert.match(loginHtml, /Send sign-in link/);
  assert.doesNotMatch(loginHtml, /cloudflareaccess/i);

  // Non-allowlisted email gets uniform response without sending any email (no enumeration).
  const deniedReq = await worker.fetch(
    new Request("https://buildrobots.us/api/auth/request-link", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "email=outsider@evil.example&next=%2Frender%2F",
    }),
    env,
  );
  assert.equal(deniedReq.status, 303);
  assert.equal(deniedReq.headers.get("Location"), "/login?sent=1&next=%2Frender%2F");
  assert.equal(sentEmails.length, 0);

  // Authorized email receives branded magic link email; unsafe open-redirect next=//evil.com is sanitized to /render/.
  const okReq = await worker.fetch(
    new Request("https://buildrobots.us/api/auth/request-link", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "email=timcash@gmail.com&next=%2F%2Fevil.example",
    }),
    env,
  );
  assert.equal(okReq.status, 303);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, "timcash@gmail.com");
  const tokenMatch = sentEmails[0].text.match(/https:\/\/buildrobots\.us\/auth\/verify\?token=([A-Za-z0-9._~%-]+)/);
  assert.ok(tokenMatch, "expected verify link in magic-link email");
  const token = decodeURIComponent(tokenMatch[1]);

  // Scanner-safe GET /auth/verify does NOT consume the token (can be prefetched twice).
  for (let i = 0; i < 2; i += 1) {
    const getVerify = await worker.fetch(
      new Request(`https://buildrobots.us/auth/verify?token=${encodeURIComponent(token)}`),
      env,
    );
    assert.equal(getVerify.status, 200);
    const verifyHtml = await getVerify.text();
    assert.match(verifyHtml, /timcash@gmail\.com/);
    assert.match(verifyHtml, /Continue to buildrobots\.us/);
  }

  // POST /api/auth/verify consumes token once, sets HttpOnly Secure cookie, and redirects to sanitized /render/.
  const postVerify = await worker.fetch(
    new Request("https://buildrobots.us/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `token=${encodeURIComponent(token)}`,
    }),
    env,
  );
  assert.equal(postVerify.status, 303);
  assert.equal(postVerify.headers.get("Location"), "/render/");
  const setCookie = postVerify.headers.get("Set-Cookie") || "";
  assert.match(setCookie, /^buildrobots_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);
  const cookieHeader = setCookie.split(";")[0];

  // Replay of same magic-link token must fail closed with 401.
  const replay = await worker.fetch(
    new Request("https://buildrobots.us/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: `token=${encodeURIComponent(token)}`,
    }),
    env,
  );
  assert.equal(replay.status, 401);

  // Authenticated session cookie grants access to /render/, /api/auth/session, /api/site-content (canEdit: true), and /api/render/chats.
  const authedRender = await worker.fetch(
    new Request("https://buildrobots.us/render/", { headers: { Cookie: cookieHeader } }),
    env,
  );
  assert.equal(authedRender.status, 200);

  const sessionRes = await worker.fetch(
    new Request("https://buildrobots.us/api/auth/session", { headers: { Cookie: cookieHeader } }),
    env,
  );
  assert.equal(sessionRes.status, 200);
  const sessionBody = (await sessionRes.json()) as { authenticated: boolean; email: string; gateway: string };
  assert.equal(sessionBody.authenticated, true);
  assert.equal(sessionBody.email, "timcash@gmail.com");
  assert.equal(sessionBody.gateway, "buildrobots-magic-link");

  const editorRes = await worker.fetch(
    new Request("https://buildrobots.us/api/site-content", { headers: { Cookie: cookieHeader } }),
    env,
  );
  assert.equal(editorRes.status, 200);
  assert.equal(((await editorRes.json()) as { canEdit: boolean }).canEdit, true);

  // Domain-allowlisted teammate (@advancedmetalresearch.com) can also sign in, with canEdit: false.
  await worker.fetch(
    new Request("https://buildrobots.us/api/auth/request-link", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email: "alice@advancedmetalresearch.com", next: "/supply-chain/" }),
    }),
    env,
  );
  assert.equal(sentEmails.length, 2);
  const aliceToken = decodeURIComponent(
    sentEmails[1].text.match(/\/auth\/verify\?token=([A-Za-z0-9._~%-]+)/)![1],
  );
  const aliceVerify = await worker.fetch(
    new Request("https://buildrobots.us/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ token: aliceToken }),
    }),
    env,
  );
  assert.equal(aliceVerify.status, 200);
  const aliceBody = (await aliceVerify.json()) as { email: string; redirect_to: string };
  assert.equal(aliceBody.email, "alice@advancedmetalresearch.com");
  assert.equal(aliceBody.redirect_to, "/supply-chain/");
  const aliceCookie = (aliceVerify.headers.get("Set-Cookie") || "").split(";")[0];
  const aliceEditor = await worker.fetch(
    new Request("https://buildrobots.us/api/site-content", { headers: { Cookie: aliceCookie } }),
    env,
  );
  assert.equal(((await aliceEditor.json()) as { canEdit: boolean }).canEdit, false);

  // Logout clears session cookie.
  const logout = await worker.fetch(
    new Request("https://buildrobots.us/auth/logout", { headers: { Cookie: cookieHeader } }),
    env,
  );
  assert.equal(logout.status, 303);
  assert.match(logout.headers.get("Set-Cookie") || "", /Max-Age=0/);
});

test("fullscreen /user/ page and /api/user/* persist settings in D1, track logins, and isolate per-user prompt & chat history", async () => {
  const sentEmails: Array<{ to: string | string[]; text: string }> = [];
  const env = makeEnv({
    SESSION_SIGNING_KEY: "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
    MAGIC_LINK_ALLOWLIST: JSON.stringify({
      "buildrobots.us": ["timcash@gmail.com", "@advancedmetalresearch.com"],
    }),
    SEND_EMAIL: {
      send: async (msg) => {
        sentEmails.push({ to: msg.to, text: msg.text });
      },
    },
  });

  // Static /user/ UI enforces fullscreen borderless shell + top-right site menu.
  const userHtml = readFileSync(new URL("../user/index.html", import.meta.url), "utf8");
  const userCss = readFileSync(new URL("../src/user.css", import.meta.url), "utf8");
  assert.match(userHtml, /data-site-menu/);
  assert.match(userHtml, /id="user-app"/);
  assert.match(userCss, /height:\s*100dvh/);
  assert.doesNotMatch(userCss, /border-color|border-top|border-bottom|border-left|border-right|box-shadow/);

  // Signed-out /user/ redirects 303 to /login?next=%2Fuser%2F, and /api/user/* returns 401.
  const unauthPage = await worker.fetch(
    new Request("https://buildrobots.us/user/", { headers: { Accept: "text/html" } }),
    env,
  );
  assert.equal(unauthPage.status, 303);
  assert.equal(unauthPage.headers.get("Location"), "/login?next=%2Fuser%2F");
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/api/user/profile"), env)).status, 401);
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/api/user/history"), env)).status, 401);

  const signIn = async (email: string) => {
    const idx = sentEmails.length;
    await worker.fetch(
      new Request("https://buildrobots.us/api/auth/request-link", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ email, next: "/user/" }),
      }),
      env,
    );
    const token = decodeURIComponent(
      sentEmails[idx].text.match(/\/auth\/verify\?token=([A-Za-z0-9._~%-]+)/)![1],
    );
    const verify = await worker.fetch(
      new Request("https://buildrobots.us/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ token }),
      }),
      env,
    );
    assert.equal(verify.status, 200);
    return (verify.headers.get("Set-Cookie") || "").split(";")[0];
  };

  const timCookie = await signIn("timcash@gmail.com");
  const aliceCookie = await signIn("alice@advancedmetalresearch.com");

  // Signed-in /user/ returns 200 and profile tracks login_count = 1 and can_edit_site = true.
  const authedPage = await worker.fetch(
    new Request("https://buildrobots.us/user/", { headers: { Cookie: timCookie } }),
    env,
  );
  assert.equal(authedPage.status, 200);

  const initialProfile = (await (
    await worker.fetch(new Request("https://buildrobots.us/api/user/profile", { headers: { Cookie: timCookie } }), env)
  ).json()) as { profile: { email: string; login_count: number; default_model: string }; can_edit_site: boolean };
  assert.equal(initialProfile.profile.email, "timcash@gmail.com");
  assert.equal(initialProfile.profile.login_count, 1);
  assert.equal(initialProfile.profile.default_model, "opus");
  assert.equal(initialProfile.can_edit_site, true);

  // Reject invalid/superseded model in profile update.
  const badUpdate = await worker.fetch(
    new Request("https://buildrobots.us/api/user/profile", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ default_model: "opus-4.5" }),
    }),
    env,
  );
  assert.equal(badUpdate.status, 400);

  // Save valid profile settings and verify persistence.
  const saveRes = await worker.fetch(
    new Request("https://buildrobots.us/api/user/profile", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({
        display_name: "Tim Cash",
        role: "Founder",
        bio: "Building industrial robots",
        default_model: "gpt-6.2-sol",
        default_effort: "ultra",
        gallery_loop_all: true,
      }),
    }),
    env,
  );
  assert.equal(saveRes.status, 200);
  const saved = (await saveRes.json()) as {
    ok: boolean;
    profile: { display_name: string; role: string; bio: string; default_model: string; default_effort: string; gallery_loop_all: boolean };
  };
  assert.equal(saved.ok, true);
  assert.equal(saved.profile.display_name, "Tim Cash");
  assert.equal(saved.profile.role, "Founder");
  assert.equal(saved.profile.default_model, "gpt-6.2-sol");
  assert.equal(saved.profile.default_effort, "ultra");
  assert.equal(saved.profile.gallery_loop_all, true);

  // Record chats for Tim on two components, and one chat for Alice (must NOT appear in Tim's history).
  await worker.fetch(
    new Request("https://buildrobots.us/api/render/chats", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ scene_id: "welding-cell", blend: "welding_cell.blend", message: "Check fixture clearance" }),
    }),
    env,
  );
  await worker.fetch(
    new Request("https://buildrobots.us/api/render/chats", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ scene_id: "elbow-joint", blend: "elbow.blend", message: "Switch housing finish to brushed aluminum" }),
    }),
    env,
  );
  await worker.fetch(
    new Request("https://buildrobots.us/api/render/chats", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: aliceCookie },
      body: JSON.stringify({ scene_id: "welding-cell", blend: "welding_cell.blend", message: "Alice private note" }),
    }),
    env,
  );

  const timHistory = (await (
    await worker.fetch(new Request("https://buildrobots.us/api/user/history", { headers: { Cookie: timCookie } }), env)
  ).json()) as {
    stats: { total_interactions: number; total_chats: number; components_touched: number };
    components: Array<{ scene_id: string; total: number }>;
    interactions: Array<{ prompt: string; scene_id: string }>;
  };
  assert.equal(timHistory.stats.total_interactions, 2);
  assert.equal(timHistory.stats.total_chats, 2);
  assert.equal(timHistory.stats.components_touched, 2);
  assert.equal(timHistory.interactions.some((i) => i.prompt.includes("Alice")), false);

  // Scene & search filtering works accurately.
  const filteredHistory = (await (
    await worker.fetch(
      new Request("https://buildrobots.us/api/user/history?scene=elbow-joint&q=aluminum", { headers: { Cookie: timCookie } }),
      env,
    )
  ).json()) as { interactions: Array<{ prompt: string; scene_id: string }> };
  assert.equal(filteredHistory.interactions.length, 1);
  assert.equal(filteredHistory.interactions[0].scene_id, "elbow-joint");
});

test("live chromedp/CDP teaching tour covers all 10 end-to-end buildrobots.us capabilities", async () => {
  const tourModulePath = "../scripts/live-tour.mjs";
  const { TOUR_CHAPTERS, parseCliArgs } = (await import(tourModulePath)) as {
    TOUR_CHAPTERS: Array<{ id: string; title: string; lesson: string; howToUse: string; route: string }>;
    parseCliArgs: (argv: string[]) => { includeRender: boolean; renderModel: string; renderEffort: string };
  };
  assert.equal(TOUR_CHAPTERS.length, 10);
  const defaults = parseCliArgs([]);
  assert.equal(defaults.includeRender, false, "live render prompt must be opt-in only");
  assert.equal(defaults.renderModel, "haiku");
  assert.equal(defaults.renderEffort, "low");
  const optIn = parseCliArgs(["--include-render"]);
  assert.equal(optIn.includeRender, true);
  assert.deepEqual(
    TOUR_CHAPTERS.map((c) => c.id),
    [
      "landing-story",
      "component-detail",
      "facility-tour-3d",
      "utah-plan",
      "join-membership",
      "magic-link-login",
      "render-gallery-queue",
      "render-component-chat-prompt",
      "user-account-history",
      "site-editor-logout",
    ],
  );
  for (const chapter of TOUR_CHAPTERS) {
    assert.ok(chapter.title.length > 0);
    assert.ok(chapter.lesson.length > 10);
    assert.ok(chapter.howToUse.length > 10);
    assert.ok(chapter.route.startsWith("/"));
  }
});

test("owner-only /admin/ page auto-emails invites into D1 allowlist, enforces prompt/Vast.ai/Higgsfield quotas, and revokes access", async () => {
  // Static check: /admin/ is NOT exposed statically on public/user/render pages, and admin CSS is borderless fullscreen.
  const homeHtml = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const renderHtml = readFileSync(new URL("../render/index.html", import.meta.url), "utf8");
  const userHtml = readFileSync(new URL("../user/index.html", import.meta.url), "utf8");
  const adminHtml = readFileSync(new URL("../admin/index.html", import.meta.url), "utf8");
  const adminCss = readFileSync(new URL("../src/admin.css", import.meta.url), "utf8");
  assert.doesNotMatch(homeHtml, /\/admin\//);
  assert.doesNotMatch(renderHtml, /\/admin\//);
  assert.doesNotMatch(userHtml, /\/admin\//);
  assert.match(adminHtml, /id="admin-app"/);
  assert.match(adminCss, /height:\s*100dvh/);
  assert.doesNotMatch(adminCss, /border-color|border-top|border-bottom|border-left|border-right|box-shadow/);

  const sentEmails: Array<{ to: string | string[]; subject: string; text: string }> = [];
  const env = makeEnv({
    LEGION_RENDER_ORIGIN: "https://legion.example.test",
    SESSION_SIGNING_KEY: "11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff",
    MAGIC_LINK_ALLOWLIST: JSON.stringify({
      "buildrobots.us": ["timcash@gmail.com", "@advancedmetalresearch.com"],
    }),
    SEND_EMAIL: {
      send: async (msg) => {
        sentEmails.push({ to: msg.to, subject: msg.subject, text: msg.text });
      },
    },
  });

  const signInFromEmail = async (email: string) => {
    const idx = sentEmails.length;
    await worker.fetch(
      new Request("https://buildrobots.us/api/auth/request-link", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ email, next: "/render/" }),
      }),
      env,
    );
    assert.ok(sentEmails.length > idx, `expected sign-in email for ${email}`);
    const token = decodeURIComponent(
      sentEmails[idx].text.match(/\/auth\/verify\?token=([A-Za-z0-9._~%-]+)/)![1],
    );
    const verify = await worker.fetch(
      new Request("https://buildrobots.us/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ token }),
      }),
      env,
    );
    assert.equal(verify.status, 200);
    return (verify.headers.get("Set-Cookie") || "").split(";")[0];
  };

  // Signed-out /admin/ redirects to /login?next=%2Fadmin%2F; /api/admin/overview fails closed 401.
  const unauthAdmin = await worker.fetch(
    new Request("https://buildrobots.us/admin/", { headers: { Accept: "text/html" } }),
    env,
  );
  assert.equal(unauthAdmin.status, 303);
  assert.equal(unauthAdmin.headers.get("Location"), "/login?next=%2Fadmin%2F");
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/api/admin/overview"), env)).status, 401);

  const timCookie = await signInFromEmail("timcash@gmail.com");
  const aliceCookie = await signInFromEmail("alice@advancedmetalresearch.com");

  // Non-admin user receives 403 Forbidden on /admin/ and all /api/admin/* endpoints.
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/admin/", { headers: { Cookie: aliceCookie } }), env)).status, 403);
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/api/admin/overview", { headers: { Cookie: aliceCookie } }), env)).status, 403);
  assert.equal(
    (
      await worker.fetch(
        new Request("https://buildrobots.us/api/admin/invites", {
          method: "POST",
          headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: aliceCookie },
          body: JSON.stringify({ emails: "hacker@evil.example" }),
        }),
        env,
      )
    ).status,
    403,
  );

  // Admin owner gets 200 on /admin/ and /api/admin/overview.
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/admin/", { headers: { Cookie: timCookie } }), env)).status, 200);
  const overviewRes = await worker.fetch(new Request("https://buildrobots.us/api/admin/overview", { headers: { Cookie: timCookie } }), env);
  assert.equal(overviewRes.status, 200);

  // Before invite, external email cannot receive a login email.
  const beforeCount = sentEmails.length;
  await worker.fetch(
    new Request("https://buildrobots.us/api/auth/request-link", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email: "guest@partner-robotics.example" }),
    }),
    env,
  );
  assert.equal(sentEmails.length, beforeCount);

  // Admin invites guest@partner-robotics.example with custom quotas -> auto-sends branded invite email!
  const inviteRes = await worker.fetch(
    new Request("https://buildrobots.us/api/admin/invites", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({
        emails: "guest@partner-robotics.example",
        note: "Welcome to Build Robots!",
        max_prompts_per_day: 2,
        max_vast_minutes_per_day: 5,
        max_higgsfield_minutes_per_day: 3,
        send_email: true,
      }),
    }),
    env,
  );
  assert.equal(inviteRes.status, 201);
  const inviteBody = (await inviteRes.json()) as { ok: boolean; invited: Array<{ email: string; emailed: boolean }> };
  assert.equal(inviteBody.ok, true);
  assert.equal(inviteBody.invited[0].email, "guest@partner-robotics.example");
  assert.equal(inviteBody.invited[0].emailed, true);

  // Guest signs in directly using the emailed invite link!
  const inviteMail = sentEmails[sentEmails.length - 1];
  assert.equal(inviteMail.to, "guest@partner-robotics.example");
  assert.match(inviteMail.subject, /invited to Build Robots/i);
  const inviteToken = decodeURIComponent(
    inviteMail.text.match(/\/auth\/verify\?token=([A-Za-z0-9._~%-]+)/)![1],
  );
  const guestVerify = await worker.fetch(
    new Request("https://buildrobots.us/api/auth/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ token: inviteToken }),
    }),
    env,
  );
  assert.equal(guestVerify.status, 200);
  const guestCookie = (guestVerify.headers.get("Set-Cookie") || "").split(";")[0];

  // Mock Legion upstream for prompt quota tests.
  const mockLegionFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ ok: true, job: { id: "abcd1234abcd1234", status: "running" } }), {
      status: 202,
      headers: { "Content-Type": "application/json" },
    });

  const sendPrompt = (cookie: string, prompt: string) =>
    handleRenderApi(
      new Request("https://buildrobots.us/api/render/prompt", {
        method: "POST",
        headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ scene_id: "e2e-machined-block", blend: "e2e-machined-block.blend", model: "haiku", effort: "low", prompt }),
      }),
      env,
      mockLegionFetch,
    );

  // Guest has max 2 prompts/day: 1st & 2nd succeed, 3rd is blocked with 429 quota_type="prompt".
  assert.equal((await sendPrompt(guestCookie, "Check object count")).status, 202);
  assert.equal((await sendPrompt(guestCookie, "Check material list")).status, 202);
  const thirdPrompt = await sendPrompt(guestCookie, "Third prompt should hit daily limit");
  assert.equal(thirdPrompt.status, 429);
  assert.equal(((await thirdPrompt.json()) as { quota_type: string }).quota_type, "prompt");

  // Admin resets guest's daily usage, logs 5m of Vast.ai and 3m of Higgsfield -> cloud prompts blocked with 429!
  await worker.fetch(
    new Request("https://buildrobots.us/api/admin/usage/reset", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ email: "guest@partner-robotics.example" }),
    }),
    env,
  );
  await worker.fetch(
    new Request("https://buildrobots.us/api/admin/usage/log", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ email: "guest@partner-robotics.example", kind: "vast", amount: 5 }),
    }),
    env,
  );
  const vastBlocked = await sendPrompt(guestCookie, "Render this scene on vast.ai RTX 4090");
  assert.equal(vastBlocked.status, 429);
  assert.equal(((await vastBlocked.json()) as { quota_type: string }).quota_type, "vast");

  await worker.fetch(
    new Request("https://buildrobots.us/api/admin/usage/log", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ email: "guest@partner-robotics.example", kind: "higgsfield", amount: 3 }),
    }),
    env,
  );
  const higgsBlocked = await sendPrompt(guestCookie, "Generate video with higgsfield seedance");
  assert.equal(higgsBlocked.status, 429);
  assert.equal(((await higgsBlocked.json()) as { quota_type: string }).quota_type, "higgsfield");

  // Admin updates global settings and revokes guest -> guest session immediately fails with 401.
  const globalSave = await worker.fetch(
    new Request("https://buildrobots.us/api/admin/settings", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({
        default_max_prompts_per_day: 25,
        default_max_vast_minutes_per_day: 20,
        default_max_higgsfield_minutes_per_day: 12,
        exempt_admin: true,
      }),
    }),
    env,
  );
  assert.equal(globalSave.status, 200);

  const revokeRes = await worker.fetch(
    new Request("https://buildrobots.us/api/admin/users", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ email: "guest@partner-robotics.example", status: "revoked" }),
    }),
    env,
  );
  assert.equal(revokeRes.status, 200);

  const revokedSession = await worker.fetch(
    new Request("https://buildrobots.us/api/auth/session", { headers: { Cookie: guestCookie } }),
    env,
  );
  assert.equal(revokedSession.status, 401);

  // Page & Group Permissions DB: create group, assign user, enforce 403 on blocked pages & APIs, toggle ON -> 200!
  const createGroupRes = await worker.fetch(
    new Request("https://buildrobots.us/api/admin/groups", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ id: "supply-only", name: "Supply Only", pages: ["supply-chain"] }),
    }),
    env,
  );
  assert.equal(createGroupRes.status, 200);

  const assignGroupRes = await worker.fetch(
    new Request("https://buildrobots.us/api/admin/groups/members", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ email: "alice@advancedmetalresearch.com", group_id: "supply-only", member: true }),
    }),
    env,
  );
  assert.equal(assignGroupRes.status, 200);

  // Alice now has supply-chain (200), but NOT video or render (403 on pages and APIs).
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/supply-chain/", { headers: { Cookie: aliceCookie } }), env)).status, 200);
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/video/", { headers: { Cookie: aliceCookie } }), env)).status, 403);
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/api/video/project", { headers: { Cookie: aliceCookie } }), env)).status, 403);
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/render/", { headers: { Cookie: aliceCookie } }), env)).status, 403);

  // 1-click user override toggles video ON for Alice -> /video/ & /api/video/project immediately return 200!
  const grantVideoRes = await worker.fetch(
    new Request("https://buildrobots.us/api/admin/permissions/toggle", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ target: "user", email: "alice@advancedmetalresearch.com", page: "video", allowed: true }),
    }),
    env,
  );
  assert.equal(grantVideoRes.status, 200);
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/video/", { headers: { Cookie: aliceCookie } }), env)).status, 200);
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/api/video/project", { headers: { Cookie: aliceCookie } }), env)).status, 200);

  // Toggling render ON at the group level immediately grants Alice /render/ too!
  const groupToggleRes = await worker.fetch(
    new Request("https://buildrobots.us/api/admin/permissions/toggle", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json", Cookie: timCookie },
      body: JSON.stringify({ target: "group", group_id: "supply-only", page: "render", allowed: true }),
    }),
    env,
  );
  assert.equal(groupToggleRes.status, 200);
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/render/", { headers: { Cookie: aliceCookie } }), env)).status, 200);

  // /api/auth/session reports Alice's groups and allowed_pages accurately.
  const aliceSessRes = await worker.fetch(new Request("https://buildrobots.us/api/auth/session", { headers: { Cookie: aliceCookie } }), env);
  assert.equal(aliceSessRes.status, 200);
  const aliceSess = (await aliceSessRes.json()) as { groups: string[]; allowed_pages: string[] };
  assert.deepEqual(aliceSess.groups, ["supply-only"]);
  assert.deepEqual(aliceSess.allowed_pages.sort(), ["render", "supply-chain", "video"]);
});

test("live shareable /render/ test automation CLI parses flags cleanly and live-tour uses #toggle-gallery-loops", async () => {
  const liveTourSrc = readFileSync(new URL("../scripts/live-tour.mjs", import.meta.url), "utf8");
  assert.match(liveTourSrc, /#toggle-gallery-loops/);
  assert.doesNotMatch(liveTourSrc, /#loop-toggle/);

  const liveRenderModulePath = "../scripts/render-live-test.mjs";
  const { RENDER_TEST_STEPS, parseRenderLiveArgs } = (await import(liveRenderModulePath)) as {
    RENDER_TEST_STEPS: Array<{ id: string; title: string; description: string }>;
    parseRenderLiveArgs: (argv: string[]) => {
      host: string;
      port: number;
      workerPort: number;
      autoRun: boolean;
      headed: boolean;
      fast: boolean;
      origin: string;
    };
  };

  assert.equal(RENDER_TEST_STEPS.length, 8);
  assert.deepEqual(
    RENDER_TEST_STEPS.map((s) => s.id),
    [
      "gallery-load",
      "gallery-loops",
      "hide-unhide-d1",
      "stage-model-routing",
      "team-chat-d1",
      "thumbnail-scrubber-d1",
      "render-prompt-queue",
      "mobile-layout",
    ],
  );

  const defaults = parseRenderLiveArgs([]);
  assert.equal(defaults.host, "0.0.0.0");
  assert.equal(defaults.port, 5195);
  assert.equal(defaults.workerPort, 5196);
  assert.equal(defaults.autoRun, false);
  assert.equal(defaults.headed, false);

  const parsed = parseRenderLiveArgs([
    "--host",
    "127.0.0.1",
    "--port",
    "5201",
    "--worker-port",
    "5202",
    "--auto-run",
    "--fast",
    "--origin",
    "https://buildrobots.us/",
  ]);
  assert.equal(parsed.host, "127.0.0.1");
  assert.equal(parsed.port, 5201);
  assert.equal(parsed.workerPort, 5202);
  assert.equal(parsed.autoRun, true);
  assert.equal(parsed.fast, true);
  assert.equal(parsed.origin, "https://buildrobots.us");
});

test("isolated render worker claims only claude/codex D1 jobs via X-Render-Token, builds official CLI harnesses, and /generate/ separates Higgsfield", async () => {
  const env = makeEnv({ RENDER_AGENT_TOKEN: "worker-secret-token-123" });

  // Queue a grok job (should be skipped by claude/codex worker) and a claude + codex job.
  for (const [model, effort, prompt] of [
    ["grok-4.7", "high", "Grok edit"],
    ["opus", "high", "Edit bevels and render on Vast.ai"],
    ["gpt-6.2-sol", "medium", "Adjust shader roughness and render on Vast.ai"],
  ]) {
    const res = await handleRenderApi(
      new Request("https://buildrobots.us/api/render/prompt", {
        method: "POST",
        headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
        body: JSON.stringify({ scene_id: "ai-chips-loop", blend: "ai-chips-loop.blend", model, effort, prompt }),
      }),
      env,
    );
    assert.equal(res.status, 202);
  }

  // Missing token is rejected 401 when RENDER_AGENT_TOKEN is configured.
  const noTokenClaim = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/jobs/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agents: ["claude", "codex"], worker_id: "gcp-vm-1" }),
    }),
    env,
  );
  assert.equal(noTokenClaim.status, 401);

  // Worker 1 claims the Claude job atomically.
  const claim1 = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/jobs/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Render-Token": "worker-secret-token-123" },
      body: JSON.stringify({ agents: ["claude", "codex"], worker_id: "gcp-vm-1" }),
    }),
    env,
  );
  assert.equal(claim1.status, 200);
  const body1 = (await claim1.json()) as { job: { id: string; agent: string; model: string; status: string } };
  assert.equal(body1.job.agent, "claude");
  assert.equal(body1.job.status, "running");

  // Worker 2 claims the Codex job (never double-claims Worker 1's job, skips grok).
  const claim2 = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/jobs/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Render-Token": "worker-secret-token-123" },
      body: JSON.stringify({ agents: ["claude", "codex"], worker_id: "gcp-vm-2" }),
    }),
    env,
  );
  const body2 = (await claim2.json()) as { job: { id: string; agent: string; status: string } };
  assert.equal(body2.job.agent, "codex");
  assert.notEqual(body2.job.id, body1.job.id);

  // Third claim returns null because only the grok job remains queued.
  const claim3 = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/jobs/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Render-Token": "worker-secret-token-123" },
      body: JSON.stringify({ agents: ["claude", "codex"], worker_id: "gcp-vm-3" }),
    }),
    env,
  );
  assert.equal(((await claim3.json()) as { job: unknown }).job, null);

  // Verify isolated pull-worker builds official claude and codex CLI invocations and rejects others.
  const workerModulePath = "../scripts/render-worker.mjs";
  const { buildHarnessInvocation } = (await import(workerModulePath)) as {
    buildHarnessInvocation: (job: { id: string; agent: string; model: string; effort: string; blend: string; prompt: string }) => {
      bin: string;
      args: string[];
    };
  };
  const claudeCmd = buildHarnessInvocation({
    id: body1.job.id,
    agent: "claude",
    model: "opus",
    effort: "high",
    blend: "ai-chips-loop.blend",
    prompt: "Edit bevels",
  });
  assert.equal(claudeCmd.bin, "claude");
  assert.ok(claudeCmd.args.includes("-p"));
  assert.ok(claudeCmd.args.includes("--model"));
  assert.ok(claudeCmd.args.includes("opus"));
  assert.ok(claudeCmd.args.includes("--effort"));

  const codexCmd = buildHarnessInvocation({
    id: body2.job.id,
    agent: "codex",
    model: "gpt-6.2-sol",
    effort: "medium",
    blend: "ai-chips-loop.blend",
    prompt: "Adjust roughness",
  });
  assert.equal(codexCmd.bin, "codex");
  assert.equal(codexCmd.args[0], "exec");
  assert.ok(codexCmd.args.includes("--model"));
  assert.ok(codexCmd.args.includes("gpt-6.2-sol"));

  assert.throws(() =>
    buildHarnessInvocation({
      id: "x",
      agent: "grok-build",
      model: "grok-4.7",
      effort: "high",
      blend: "a.blend",
      prompt: "nope",
    }),
  );

  // Separate /generate/ page exists, is protected behind auth, and /admin/ UI no longer exposes Higgsfield.
  const generateHtml = readFileSync(new URL("../generate/index.html", import.meta.url), "utf8");
  const adminSrc = readFileSync(new URL("../src/admin.ts", import.meta.url), "utf8");
  assert.match(generateHtml, /id="generate-app"/);
  assert.doesNotMatch(adminSrc, /Higgsfield Today|invite-max-higgs|global-higgs/);

  const accessEnv = makeEnv({
    CF_ACCESS_TEAM_DOMAIN: "amr-test.cloudflareaccess.com",
    CF_ACCESS_AUD: "test-aud-tag",
  });
  const unauthGen = await worker.fetch(new Request("https://buildrobots.us/generate/"), accessEnv);
  assert.equal(unauthGen.status, 401);
});

test("on-demand scale-to-zero wakes GCP VM on queued claude/codex jobs and worker shuts down after 2 minutes idle", async () => {
  // 1. Worker GCP Compute Engine RS256 wake-up on POST /api/render/prompt.
  const keyPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", keyPair.privateKey)).toString("base64");
  const pem = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;

  const calledUrls: string[] = [];
  const mockGcpFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calledUrls.push(url);
    if (url.includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "ya29.test-token" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/instances/render-vm-1/start")) {
      return new Response(JSON.stringify({ status: "RUNNING" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const gcpEnv = makeEnv({
    GCP_RENDER_PROJECT: "amr-robotics-prod",
    GCP_RENDER_ZONE: "us-central1-a",
    GCP_RENDER_INSTANCE: "render-vm-1",
    GCP_RENDER_SA_JSON: JSON.stringify({
      client_email: "render-waker@amr-robotics-prod.iam.gserviceaccount.com",
      private_key: pem,
    }),
  });

  const healthRes = await handleRenderApi(new Request("https://buildrobots.us/api/render/health"), gcpEnv, mockGcpFetch);
  const healthBody = (await healthRes.json()) as { autoscale: { configured: boolean; idle_shutdown_seconds: number } };
  assert.equal(healthBody.autoscale.configured, true);
  assert.equal(healthBody.autoscale.idle_shutdown_seconds, 120);

  const promptRes = await handleRenderApi(
    new Request("https://buildrobots.us/api/render/prompt", {
      method: "POST",
      headers: { Origin: "https://buildrobots.us", "Content-Type": "application/json" },
      body: JSON.stringify({ scene_id: "ai-chips-loop", blend: "ai-chips-loop.blend", model: "opus", effort: "high", prompt: "Render on Vast.ai" }),
    }),
    gcpEnv,
    mockGcpFetch,
  );
  assert.equal(promptRes.status, 202);
  const promptBody = (await promptRes.json()) as { autoscale_triggered: boolean };
  assert.equal(promptBody.autoscale_triggered, true);
  assert.ok(calledUrls.some((u) => u.includes("oauth2.googleapis.com/token")));
  assert.ok(
    calledUrls.some((u) =>
      u.includes("compute.googleapis.com/compute/v1/projects/amr-robotics-prod/zones/us-central1-a/instances/render-vm-1/start"),
    ),
  );

  // 2. Isolated render-worker defaults to 120s idle auto-shutdown and invokes shutdown hook when > 2 minutes pass with no job.
  const workerModulePath = "../scripts/render-worker.mjs";
  const { DEFAULT_IDLE_SHUTDOWN_MS, parseRenderWorkerArgs, runRenderWorker } = (await import(workerModulePath)) as {
    DEFAULT_IDLE_SHUTDOWN_MS: number;
    parseRenderWorkerArgs: (argv: string[]) => { idleShutdownMs: number; selfShutdown: boolean };
    runRenderWorker: (
      argv: string[],
      deps: {
        fetchFn: typeof fetch;
        nowFn: () => number;
        sleepFn: (ms: number) => Promise<void>;
        onIdleShutdown: (info: { workerId: string; idleMs: number; jobsExecuted: number }) => Promise<void>;
      },
    ) => Promise<{ reason: string; jobsExecuted: number }>;
  };

  assert.equal(DEFAULT_IDLE_SHUTDOWN_MS, 120_000);
  assert.equal(parseRenderWorkerArgs([]).idleShutdownMs, 120_000);
  assert.equal(parseRenderWorkerArgs(["--idle-shutdown-sec", "120", "--self-shutdown"]).selfShutdown, true);

  let fakeNow = 1_000_000;
  let shutdownCalled = false;
  let shutdownIdleMs = 0;
  const result = await runRenderWorker(["--origin", "https://buildrobots.us", "--poll-ms", "30000", "--idle-shutdown-sec", "120"], {
    fetchFn: async () =>
      new Response(JSON.stringify({ ok: true, job: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    nowFn: () => fakeNow,
    sleepFn: async (ms) => {
      fakeNow += ms;
    },
    onIdleShutdown: async (info) => {
      shutdownCalled = true;
      shutdownIdleMs = info.idleMs;
    },
  });

  assert.equal(result.reason, "idle-shutdown");
  assert.equal(result.jobsExecuted, 0);
  assert.equal(shutdownCalled, true);
  assert.ok(shutdownIdleMs >= 120_000, `expected >= 120000ms idle before shutdown, got ${shutdownIdleMs}`);
});
