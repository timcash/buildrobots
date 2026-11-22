import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { applySiteContentToHtml, handleSiteContentApi, verifyCloudflareAccessJwt, type Env } from "../worker/index.ts";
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
  for (const agent of ['"antigravity"', '"claude"', '"codex"', '"grok-build"']) {
    assert.ok(src.includes(agent), `missing agent option ${agent}`);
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

test("homepage top-right menu lists all 8 pages in order with Coming soon labels", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/home.css", import.meta.url), "utf8");
  assert.match(css, /\.site-menu \{[^}]*position: fixed;[^}]*top: var\(--edge-top, 20px\);[^}]*right: var\(--edge-right, 20px\);/);
  const menuStart = html.indexOf("data-site-menu");
  assert.ok(menuStart > 0, "missing data-site-menu on homepage");
  const menuHtml = html.slice(menuStart);
  const links = [...menuHtml.matchAll(/<a href="([^"]+)"><span>([^<]+)<\/span>/g)].map(([, href, label]) => [label, href]);
  assert.deepEqual(links, [
    ["Supply Chain", "/supply-chain/"],
    ["Render", "/render/"],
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
