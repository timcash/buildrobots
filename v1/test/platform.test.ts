import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  SUPERUSER_ACCOUNT,
  canUserAccessToolViaAccounts,
  createTopLevelAccount,
  ensureAccountTables,
  hasTestWorkbenchAccess,
  isAccountAdmin,
  isSiteSuperuser,
  listAccounts,
  listUserAccountMemberships,
  removeAccountMember,
  setAccountMemberToolPermission,
  upsertAccountMember,
} from "../worker/accounts.ts";
import { handleCliAuthRoute, sha256Hex } from "../worker/cli-auth.ts";
import { handleAgentAuthRoute } from "../worker/agent-login.ts";
import { handleAccountRoute } from "../worker/account-pages.ts";
import { handleLiveCodeRoute, tryServeLaneAsset, type R2BucketLike } from "../worker/live-code.ts";
import {
  MODE_COOKIE_NAME,
  createModeToken,
  resolveRuntimeMode,
} from "../worker/runtime-mode.ts";
import { SiteCatalog } from "../worker/site-catalog.ts";
import { handleTestControlRoute } from "../worker/test-control.ts";
import workerHandler, { type Env } from "../worker/index.ts";
import type { Database } from "../worker/join-email.ts";

function createMemoryD1(): Database {
  const sqlite = new DatabaseSync(":memory:");
  const wrap = (sql: string, bindings: unknown[] = []) => ({
    bind(...params: unknown[]) {
      return wrap(sql, params);
    },
    async run() {
      sqlite.prepare(sql).run(...(bindings as never[]));
      return { success: true };
    },
    async first<T = Record<string, unknown>>() {
      const row = sqlite.prepare(sql).get(...(bindings as never[]));
      return (row as T | undefined) ?? null;
    },
    async all<T = Record<string, unknown>>() {
      const results = sqlite.prepare(sql).all(...(bindings as never[])) as T[];
      return { results };
    },
  });
  return {
    prepare(sql: string) {
      return wrap(sql);
    },
    async batch(stmts: Array<{ run(): Promise<unknown> }>) {
      const out: unknown[] = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as Database;
}

function createMemoryR2(): R2BucketLike {
  const store = new Map<string, { data: Uint8Array; contentType: string }>();
  return {
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(item.data);
            controller.close();
          },
        }),
        httpMetadata: { contentType: item.contentType },
        size: item.data.byteLength,
        async text() {
          return new TextDecoder().decode(item.data);
        },
        async arrayBuffer() {
          return item.data.slice().buffer;
        },
      };
    },
    async head(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return { size: item.data.byteLength, httpMetadata: { contentType: item.contentType } };
    },
    async put(key, value, opts) {
      let bytes: Uint8Array;
      if (typeof value === "string") {
        bytes = new TextEncoder().encode(value);
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value);
      } else if (ArrayBuffer.isView(value)) {
        bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      } else {
        bytes = new Uint8Array(await new Response(value).arrayBuffer());
      }
      store.set(key, { data: bytes, contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream" });
      return { key };
    },
  };
}

function createMemoryCatalogNamespace() {
  const instances = new Map<string, SiteCatalog>();
  return {
    idFromName(name: string) {
      return name;
    },
    get(id: unknown) {
      const key = String(id);
      let inst = instances.get(key);
      if (!inst) {
        const sqlite = new DatabaseSync(":memory:");
        const ctx = {
          storage: {
            sql: {
              exec(query: string, ...bindings: unknown[]) {
                const trimmed = query.trim().toUpperCase();
                const stmt = sqlite.prepare(query);
                if (trimmed.startsWith("SELECT")) {
                  const rows = stmt.all(...(bindings as never[])) as Array<Record<string, unknown>>;
                  return { toArray: () => rows };
                }
                stmt.run(...(bindings as never[]));
                return { toArray: () => [] };
              },
            },
          },
        };
        inst = new SiteCatalog(ctx);
        instances.set(key, inst);
      }
      return {
        fetch(input: string | Request, init?: RequestInit) {
          const req = typeof input === "string" ? new Request(input, init) : input;
          return inst!.fetch(req);
        },
      };
    },
  };
}

function buildTestEnv(overrides: Partial<Env> = {}): Env {
  const db = createMemoryD1();
  const r2 = createMemoryR2();
  const doNs = createMemoryCatalogNamespace();
  return {
    SIGNUPS: db,
    REGISTRY: r2,
    SITE_CATALOG: doNs,
    OWNER_EMAIL: "timcash@gmail.com",
    LIVE_ORIGIN: "https://buildrobots.us",
    SESSION_SIGNING_KEY: "test-session-signing-key-256-bit-minimum-length",
    MAGIC_LINK_ALLOWLIST: JSON.stringify({ "buildrobots.us": ["timcash@gmail.com"] }),
    MAGIC_LINK_FROM: "login@buildrobots.us",
    SIGNUP_LIMIT: { limit: async () => ({ success: true }) },
    ASSETS: {
      async fetch(req: Request) {
        const p = new URL(req.url).pathname;
        if (p === "/" || p === "/index.html") {
          return new Response("<!doctype html><html><body><h1>Build Robots</h1></body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        }
        if (p === "/utah/" || p === "/utah/index.html") {
          return new Response("<!doctype html><html><body>" + "x".repeat(600) + "</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        }
        if (p === "/components/servomotor/") {
          return new Response("<!doctype html><html><body>Servomotor</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    },
    ...overrides,
  };
}

test("superuser account pins timcash@gmail.com and blocks lockout", async () => {
  const env = buildTestEnv();
  await ensureAccountTables(env.SIGNUPS, env);

  assert.equal(await isSiteSuperuser(env.SIGNUPS, "timcash@gmail.com", env), true);
  assert.equal(await hasTestWorkbenchAccess(env.SIGNUPS, "timcash@gmail.com", env), true);

  const accounts = await listAccounts(env.SIGNUPS, env);
  assert.ok(accounts.some((a) => a.slug === SUPERUSER_ACCOUNT && a.is_superuser));

  const demote = await upsertAccountMember(
    env.SIGNUPS,
    SUPERUSER_ACCOUNT,
    "timcash@gmail.com",
    { email: "timcash@gmail.com", role: "viewer", test_access: false },
    env,
  );
  assert.equal(demote.ok, false);

  const remove = await removeAccountMember(env.SIGNUPS, SUPERUSER_ACCOUNT, "timcash@gmail.com", "timcash@gmail.com", env);
  assert.equal(remove.ok, false);
});

test("only site superuser can create top-level accounts; account admins control their own tools", async () => {
  const env = buildTestEnv();
  await ensureAccountTables(env.SIGNUPS, env);

  // Non-superuser cannot create top-level account
  const denied = await createTopLevelAccount(
    env.SIGNUPS,
    "founder@acme.com",
    { slug: "acme", label: "Acme Robotics", admin_email: "founder@acme.com" },
    env,
  );
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);

  // Superuser creates top-level account & grants initial admin
  const created = await createTopLevelAccount(
    env.SIGNUPS,
    "timcash@gmail.com",
    { slug: "acme", label: "Acme Robotics", admin_email: "founder@acme.com", default_tools: ["render"] },
    env,
  );
  assert.equal(created.ok, true);
  assert.equal(await isAccountAdmin(env.SIGNUPS, "acme", "founder@acme.com", env), true);
  assert.equal(await isSiteSuperuser(env.SIGNUPS, "founder@acme.com", env), false);

  // Account admin invites an engineer and grants only "video"
  const added = await upsertAccountMember(
    env.SIGNUPS,
    "acme",
    "founder@acme.com",
    { email: "eng@acme.com", role: "editor", tools: ["video"] },
    env,
  );
  assert.equal(added.ok, true);

  // Account admin CANNOT promote another member to top-level admin
  const escalate = await upsertAccountMember(
    env.SIGNUPS,
    "acme",
    "founder@acme.com",
    { email: "eng@acme.com", role: "admin" },
    env,
  );
  assert.equal(escalate.ok, false);
  assert.equal(escalate.status, 403);

  // Tool checks reflect exact per-tool grants
  assert.equal(await canUserAccessToolViaAccounts(env.SIGNUPS, "eng@acme.com", "video", env), true);
  assert.equal(await canUserAccessToolViaAccounts(env.SIGNUPS, "eng@acme.com", "render", env), false);

  // Account admin toggles "render" on for eng@acme.com
  const toggled = await setAccountMemberToolPermission(
    env.SIGNUPS,
    "acme",
    "founder@acme.com",
    "eng@acme.com",
    "render",
    true,
    env,
  );
  assert.equal(toggled.ok, true);
  assert.equal(await canUserAccessToolViaAccounts(env.SIGNUPS, "eng@acme.com", "render", env), true);

  const memberships = await listUserAccountMemberships(env.SIGNUPS, "eng@acme.com", env);
  assert.equal(memberships.length, 1);
  assert.equal(memberships[0]!.slug, "acme");
  assert.ok(memberships[0]!.tools.includes("render"));
  assert.ok(memberships[0]!.tools.includes("video"));
});

test("PKCE CLI auth issues hashed device token, enforces account boundaries, and supports logout", async () => {
  const sentEmails: Array<unknown> = [];
  const env = buildTestEnv({
    SEND_EMAIL: {
      async send(msg) {
        sentEmails.push(msg);
      },
    },
  });
  await ensureAccountTables(env.SIGNUPS, env);
  await createTopLevelAccount(
    env.SIGNUPS,
    "timcash@gmail.com",
    { slug: "acme", label: "Acme", admin_email: "founder@acme.com" },
    env,
  );

  // Start PKCE login for Acme admin
  const verifier = "a".repeat(64);
  const challengeHash = await sha256Hex(verifier);
  const startRes = await handleCliAuthRoute(
    new Request("https://buildrobots.us/api/auth/cli/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "founder@acme.com",
        account: "acme",
        challengeHash,
        hostname: "legion",
        osName: "windows",
      }),
    }),
    env,
    { runtimeMode: "test" },
  );
  assert.equal(startRes?.status, 201);
  const startData = (await startRes!.json()) as { requestId: string; userCode: string; approveUrl: string };
  assert.ok(startData.userCode.startsWith("BR-"));
  assert.equal(sentEmails.length, 1);

  // Approve via link
  const approveUrl = new URL(startData.approveUrl);
  const approveRes = await handleCliAuthRoute(
    new Request("https://buildrobots.us/auth/cli/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        req: approveUrl.searchParams.get("req"),
        sig: approveUrl.searchParams.get("sig"),
      }),
    }),
    env,
  );
  assert.equal(approveRes?.status, 200);

  // Wrong verifier is rejected
  const badClaim = await handleCliAuthRoute(
    new Request("https://buildrobots.us/api/auth/cli/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: startData.requestId, verifier: "b".repeat(64) }),
    }),
    env,
  );
  assert.equal(badClaim?.status, 403);

  // Valid verifier claims token once
  const claimRes = await handleCliAuthRoute(
    new Request("https://buildrobots.us/api/auth/cli/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: startData.requestId, verifier }),
    }),
    env,
  );
  assert.equal(claimRes?.status, 201);
  const claimData = (await claimRes!.json()) as { token: string; email: string; isSuperuser: boolean };
  assert.ok(claimData.token.startsWith("br_cli_"));
  assert.equal(claimData.isSuperuser, false);

  // Acme admin can read /api/accounts/acme, gets 403 on /api/accounts/buildrobots and POST /api/accounts
  const acmeOk = await handleAccountRoute(
    new Request("https://buildrobots.us/api/accounts/acme", {
      headers: { Authorization: `Bearer ${claimData.token}` },
    }),
    env,
  );
  assert.equal(acmeOk?.status, 200);

  const superBlocked = await handleAccountRoute(
    new Request("https://buildrobots.us/api/accounts/buildrobots", {
      headers: { Authorization: `Bearer ${claimData.token}` },
    }),
    env,
  );
  assert.equal(superBlocked?.status, 403);

  const createBlocked = await handleAccountRoute(
    new Request("https://buildrobots.us/api/accounts", {
      method: "POST",
      headers: { Authorization: `Bearer ${claimData.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ slug: "rogue", admin_email: "founder@acme.com" }),
    }),
    env,
  );
  assert.equal(createBlocked?.status, 403);

  // Logout revokes token immediately
  const logoutRes = await handleCliAuthRoute(
    new Request("https://buildrobots.us/api/auth/cli/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${claimData.token}` },
    }),
    env,
  );
  assert.equal(logoutRes?.status, 200);

  const whoamiAfter = await handleCliAuthRoute(
    new Request("https://buildrobots.us/api/auth/cli/whoami", {
      headers: { Authorization: `Bearer ${claimData.token}` },
    }),
    env,
  );
  assert.equal(whoamiAfter?.status, 401);
});

test("TEST preview deploys live in TEST mode only; MAIN requires passing tests (HTTP 409 gate) and supports rollback", async () => {
  const env = buildTestEnv({ LIVE_CONTROL_TOKEN: "ctrl-test-secret" });
  const authHeaders = { Authorization: "Bearer ctrl-test-secret", "Content-Type": "application/json" };

  // 1. Public traffic always resolves to MAIN mode
  assert.equal(await resolveRuntimeMode(new Request("https://buildrobots.us/"), env), "main");
  const testTok = await createModeToken("test", env.SESSION_SIGNING_KEY!);
  assert.equal(
    await resolveRuntimeMode(
      new Request("https://buildrobots.us/", { headers: { Cookie: `${MODE_COOKIE_NAME}=${testTok}` } }),
      env,
    ),
    "test",
  );

  // 2. Upload a changed HTML blob and publish to TEST preview lane
  const htmlV1 = "<!doctype html><html><body><h1>Build Robots TEST PREVIEW</h1></body></html>";
  const shaV1 = await sha256Hex(htmlV1);
  const blobPut = await handleLiveCodeRoute(
    new Request(`https://buildrobots.us/api/code/blobs/${shaV1}`, {
      method: "PUT",
      headers: { Authorization: "Bearer ctrl-test-secret", "Content-Type": "text/html" },
      body: htmlV1,
    }),
    env,
  );
  assert.equal(blobPut?.status, 201);

  const previewRes = await handleLiveCodeRoute(
    new Request("https://buildrobots.us/api/code/preview", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        sha: "abc1234",
        message: "Live TEST edit",
        files: { "/index.html": { sha256: shaV1, contentType: "text/html" } },
      }),
    }),
    env,
  );
  assert.equal(previewRes?.status, 200);

  // TEST lane serves the new preview; MAIN lane is untouched!
  const testAsset = await tryServeLaneAsset(new Request("https://buildrobots.us/"), env, "test");
  assert.ok(testAsset);
  assert.match(await testAsset!.text(), /TEST PREVIEW/);
  const mainBefore = await tryServeLaneAsset(new Request("https://buildrobots.us/"), env, "main");
  assert.equal(mainBefore, null);

  // 3. Promoting to MAIN before tests pass MUST return HTTP 409
  const blockedPromote = await handleLiveCodeRoute(
    new Request("https://buildrobots.us/api/code/promote", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ message: "Try early promote" }),
    }),
    env,
  );
  assert.equal(blockedPromote?.status, 409);

  // 4. Run live test suite on test.buildrobots.us
  const runRes = await handleTestControlRoute(
    new Request("https://test.buildrobots.us/api/test-control/run", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ runner: "http" }),
    }),
    env,
    (req) => workerHandler.fetch(req, env),
  );
  assert.equal(runRes?.status, 200);
  const runData = (await runRes!.json()) as {
    ok: boolean;
    snapshot: { pipeline: { gateUnlocked: boolean; passed: number; failed: number } };
  };
  assert.equal(runData.ok, true);
  assert.equal(runData.snapshot.pipeline.failed, 0);
  assert.equal(runData.snapshot.pipeline.gateUnlocked, true);

  // 5. Now Deploy/Promote to MAIN succeeds and MAIN serves the promoted revision
  const deployRes = await handleTestControlRoute(
    new Request("https://test.buildrobots.us/api/test-control/deploy", {
      method: "POST",
      headers: authHeaders,
    }),
    env,
    (req) => workerHandler.fetch(req, env),
  );
  assert.equal(deployRes?.status, 200);
  const deployData = (await deployRes!.json()) as { ok: boolean; promotedRev: number };
  assert.equal(deployData.promotedRev, 1);

  const mainAfter = await tryServeLaneAsset(new Request("https://buildrobots.us/"), env, "main");
  assert.ok(mainAfter);
  assert.match(await mainAfter!.text(), /TEST PREVIEW/);
});

test("Ed25519 /api/auth/agent-login issues valid session cookie, verifies /api/auth/me, and rejects replay or bad signatures", async () => {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const pubB64 = Buffer.from(rawPub).toString("base64");

  const env = buildTestEnv({
    AGENT_LOGIN_KEYS: JSON.stringify({ legion: pubB64 }),
  });

  // Unauthenticated /api/auth/me returns 200 signed_in=false
  const meBefore = await handleAgentAuthRoute(new Request("https://buildrobots.us/api/auth/me"), env);
  assert.equal(meBefore?.status, 200);
  const meBeforeData = (await meBefore!.json()) as { signed_in: boolean };
  assert.equal(meBeforeData.signed_in, false);

  const nowSec = Math.floor(Date.now() / 1000);
  const nonce = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const host = "test.buildrobots.us";
  const canonical = `agent-login-v1|${host}|legion|${nowSec}|${nonce}`;
  const sigBuf = await crypto.subtle.sign("Ed25519", kp.privateKey, new TextEncoder().encode(canonical));
  const sigB64 = Buffer.from(new Uint8Array(sigBuf)).toString("base64");

  // Unknown node -> 403
  const badNode = await handleAgentAuthRoute(
    new Request(`https://${host}/api/auth/agent-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ node: "rogue", host, ts: nowSec, nonce, sig: sigB64 }),
    }),
    env,
    nowSec,
  );
  assert.equal(badNode?.status, 403);

  // Valid Ed25519 signature -> 200 + Set-Cookie
  const okRes = await handleAgentAuthRoute(
    new Request(`https://${host}/api/auth/agent-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ node: "legion", host, ts: nowSec, nonce, sig: sigB64 }),
    }),
    env,
    nowSec,
  );
  assert.equal(okRes?.status, 200);
  const setCookie = okRes!.headers.get("Set-Cookie") ?? "";
  assert.match(setCookie, /buildrobots_session=/);
  const cookiePair = setCookie.split(";")[0]!;

  // Replay of same nonce -> 401
  const replayRes = await handleAgentAuthRoute(
    new Request(`https://${host}/api/auth/agent-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ node: "legion", host, ts: nowSec, nonce, sig: sigB64 }),
    }),
    env,
    nowSec,
  );
  assert.equal(replayRes?.status, 401);

  // /api/auth/me with minted cookie works across both test.buildrobots.us and buildrobots.us
  const meAfter = await handleAgentAuthRoute(
    new Request("https://buildrobots.us/api/auth/me", { headers: { Cookie: cookiePair } }),
    env,
    nowSec,
  );
  assert.equal(meAfter?.status, 200);
  const meAfterData = (await meAfter!.json()) as { signed_in: boolean; subject: string; is_superuser: boolean };
  assert.equal(meAfterData.signed_in, true);
  assert.equal(meAfterData.subject, "timcash@gmail.com");
  assert.equal(meAfterData.is_superuser, true);
});

test("test.buildrobots.us/?__wb=1 renders the site viewport instead of recursively nesting the workbench", async () => {
  const env = buildTestEnv({
    LIVE_CONTROL_TOKEN: "ctrl-test-secret",
    ASSETS: {
      async fetch() {
        return new Response("<!doctype html><html><body><h1>Build Robots Homepage</h1></body></html>", {
          status: 200,
          headers: {
            "Content-Type": "text/html",
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
            "X-Frame-Options": "DENY",
          },
        });
      },
    },
  });

  // Top-level test.buildrobots.us/ renders the workbench
  const wbRes = await workerHandler.fetch(
    new Request("https://test.buildrobots.us/", {
      headers: { Authorization: "Bearer ctrl-test-secret" },
    }),
    env,
  );
  assert.equal(wbRes.status, 200);
  const wbHtml = await wbRes.text();
  assert.match(wbHtml, /Live Test &amp; Deploy Workbench/);

  // Embedded iframe request /?__wb=1 renders the actual Build Robots homepage & allows same-origin framing
  const frameRes = await workerHandler.fetch(
    new Request("https://test.buildrobots.us/?__wb=1", {
      headers: { Authorization: "Bearer ctrl-test-secret", "Sec-Fetch-Dest": "iframe" },
    }),
    env,
  );
  assert.equal(frameRes.status, 200);
  const frameHtml = await frameRes.text();
  assert.match(frameHtml, /Build Robots Homepage/);
  assert.doesNotMatch(frameHtml, /Live Test &amp; Deploy Workbench/);
  assert.match(frameRes.headers.get("Content-Security-Policy") ?? "", /frame-ancestors 'self'/);
  assert.equal(frameRes.headers.get("X-Frame-Options"), "SAMEORIGIN");

  // Production buildrobots.us/ keeps strict frame-ancestors 'none'
  const prodRes = await workerHandler.fetch(new Request("https://buildrobots.us/"), env);
  assert.match(prodRes.headers.get("Content-Security-Policy") ?? "", /frame-ancestors 'none'/);
});
