import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker, { signup, type Env } from "../worker/index.ts";
import { JOIN_REQUEST, retryJoinEmails, type JoinEmail } from "../worker/join-email.ts";

function fixture(success = true) {
  const sqlite = new DatabaseSync(":memory:");
  const queries = new WeakMap<object, () => unknown>();
  const env: Env = {
    SIGNUPS: {
      prepare(sql) {
        const statement = (values: unknown[] = []) => {
          const query = {
            run: async () =>
              sqlite.prepare(sql).run(...(values as (string | number)[])),
            first: async <T>() => (sqlite.prepare(sql).get(...(values as (string | number)[])) || null) as T | null,
            all: async <T>() => ({ results: sqlite.prepare(sql).all(...(values as (string | number)[])) as T[] }),
            bind(...values: unknown[]) {
              return statement(values);
            },
          };
          queries.set(query, () =>
            sqlite.prepare(sql).run(...(values as (string | number)[])),
          );
          return query;
        };
        return statement();
      },
      async batch(statements) {
        sqlite.exec("BEGIN");
        try {
          const results = statements.map((statement) => queries.get(statement)!());
          sqlite.exec("COMMIT");
          return results;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    },
    SIGNUP_LIMIT: { limit: async () => ({ success }) },
    ASSETS: { fetch: async () => new Response("asset") },
  };
  return { env, sqlite };
}
// What the homepage join form sends: no consent flag.
const valid = {
  email: "Builder@Example.com",
  component: "servo motors",
  roles: ["builder", "venture"],
  message: "I build motors.",
  website: "",
};
const legacyTable = `CREATE TABLE signups (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
  component TEXT NOT NULL, roles TEXT NOT NULL, message TEXT NOT NULL,
  consent_version TEXT NOT NULL, source TEXT NOT NULL
)`;
function request(
  value: unknown,
  origin = "https://buildrobots.us",
  body?: string,
) {
  return new Request("https://buildrobots.us/api/signup", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: body ?? JSON.stringify(value),
  });
}
const homepage = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("persists a join request without asking for consent, normalizes email, and handles retries once", async () => {
  const { env, sqlite } = fixture();
  assert.equal((await signup(request(valid), env)).status, 202);
  assert.equal((await signup(request(valid), env)).status, 202);
  const rows = sqlite.prepare("SELECT * FROM signups").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, "builder@example.com");
  assert.equal(rows[0].roles, "builder,venture");
  // The legacy column records a join request, never email-updates consent, for new contacts.
  assert.equal(rows[0].consent_version, JOIN_REQUEST);
  assert.match(JOIN_REQUEST, /^join-request-/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM messages").get()!.n, 1);
  sqlite.close();
});

test("a consent value from an old cached page is ignored, not recorded, and absence is not an error", async () => {
  const { env, sqlite } = fixture();
  for (const consent of [true, false, undefined]) {
    const email = `visitor-${String(consent)}@example.com`;
    assert.equal((await signup(request({ ...valid, email, consent }), env)).status, 202);
    assert.equal(sqlite.prepare("SELECT consent_version FROM signups WHERE email=?").get(email)!.consent_version, JOIN_REQUEST);
  }
  sqlite.close();
});

test("accepts an email-only join request without inventing other details", async () => {
  const { env, sqlite } = fixture();
  // FormData yields null and [] for fields a form does not have.
  const minimal = { email: "Reader@Example.com", component: null, message: null, roles: [], website: "" };
  assert.equal((await signup(request(minimal), env)).status, 202);
  const row = sqlite.prepare("SELECT email,component,roles,message,consent_version FROM signups").get()!;
  assert.deepEqual({ ...row }, { email: "reader@example.com", component: "", roles: "", message: "", consent_version: JOIN_REQUEST });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM messages").get()!.n, 0);
  sqlite.close();
});

test("keeps one contact and stores follow-up messages without duplicating retries", async () => {
  const { env, sqlite } = fixture();
  await signup(request(valid), env);
  const first = sqlite.prepare("SELECT id,created_at FROM signups").get()!;
  const followup = { ...valid, message: "I can also supply gears.", component: "gears" };
  assert.equal((await signup(request(followup), env)).status, 202);
  assert.equal((await signup(request({ ...followup, roles: [...valid.roles].reverse() }), env)).status, 202);
  const contacts = sqlite.prepare("SELECT * FROM signups").all();
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].id, first.id);
  assert.equal(contacts[0].created_at, first.created_at);
  assert.equal(contacts[0].component, "gears");
  assert.deepEqual(sqlite.prepare("SELECT message FROM messages ORDER BY rowid").all().map(row => row.message), [valid.message, followup.message]);
  sqlite.close();
});

test("preserves existing contacts, their historical consent record, and backfills their original messages", async () => {
  const { env, sqlite } = fixture();
  sqlite.exec(`${legacyTable}; INSERT INTO signups VALUES ('legacy','builder@example.com','2026-10-13','motors','builder','Original message','buildrobots-interest-2026-10','buildrobots.us')`);
  assert.equal((await signup(request(valid), env)).status, 202);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM signups").get()!.n, 1);
  const messages = sqlite.prepare("SELECT signup_id,message FROM messages ORDER BY rowid").all();
  assert.deepEqual(messages.map(row => row.message), ["Original message", valid.message]);
  assert.ok(messages.every(row => row.signup_id === "legacy"));
  // The legacy table gains the building column and the upsert fills it.
  assert.equal((await signup(request({ ...valid, building: "A welding cell" }), env)).status, 202);
  // The consent given on the earlier newsletter form stays as it was: neither erased nor rewritten.
  assert.deepEqual(
    { ...sqlite.prepare("SELECT id,building,created_at,consent_version FROM signups").get()! },
    { id: "legacy", building: "A welding cell", created_at: "2026-10-13", consent_version: "buildrobots-interest-2026-10" },
  );
  sqlite.close();
});

test("the homepage join form has fields and a button, and no newsletter, updates or consent wording", () => {
  const section = homepage.slice(homepage.indexOf('<section id="join"'), homepage.indexOf("</section>", homepage.indexOf('<section id="join"')));
  const form = section.slice(section.indexOf('<form id="join-form"'), section.indexOf("</form>"));
  // A labelled multiline box with the worker's 200-character limit.
  assert.match(form, /<label for="join-building">What are you building\?<\/label>\s*<textarea id="join-building" name="building" rows="3" maxlength="200"[^>]*><\/textarea>/);
  assert.doesNotMatch(form, /<input[^>]*name="building"/);
  assert.match(form, /<fieldset class="role-field">\s*<legend>Your role<\/legend>/);
  const radios = [...form.matchAll(/<input type="radio" name="roles" value="(\w+)" required \/><span>(\w+)<\/span>/g)];
  assert.deepEqual(radios.map(([, value, label]) => [value, label]), [["investor", "Investor"], ["builder", "Builder"], ["policy", "Policy"]]);
  assert.equal(form.match(/type="radio"/g)!.length, 3);
  assert.match(form, /<label for="join-email" class="sr-only">Email address<\/label>/);
  // Join section displays the $1,000/yr membership price, all 9 benefits, and the form fields cleanly.
  const visibleText = section.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.match(visibleText, /Join Build Robots/);
  assert.match(visibleText, /\$1,000\s*\/\s*year/);
  for (const benefit of ["Supply Chain", "Render", "Video", "Assembler", "Map", "Contracts", "Policy", "Workforce", "Mesh"]) {
    assert.ok(visibleText.includes(benefit), `join section missing benefit ${benefit}`);
  }
  assert.match(visibleText, /What are you building\? Your role Investor Builder Policy Email address Join us/);
  // Without its script the form cannot send: Join us ships disabled (join-form.ts enables it), the
  // no-JavaScript hint shows only when scripts cannot run, and POST keeps fields out of any URL.
  assert.match(form, /^<form id="join-form" class="signup-form landing-form" method="post" action="\/api\/signup">/);
  assert.match(form, /<button class="join-submit" id="join-submit" type="submit" disabled>Join us<\/button>/);
  assert.match(section, /<p class="join-nojs">Turn on JavaScript to send this form\.<\/p>/);
  const css = readFileSync(new URL("../src/home.css", import.meta.url), "utf8");
  assert.match(css, /\.join-nojs \{\s*display: none;/);
  assert.match(css, /@media \(scripting: none\) \{[^@]*\.join-nojs \{\s*display: block;\s*\}/);
  assert.match(readFileSync(new URL("../src/join-form.ts", import.meta.url), "utf8"), /button\.disabled = false;/);
  for (const page of [homepage, readFileSync(new URL("../src/join-form.ts", import.meta.url), "utf8")])
    assert.doesNotMatch(page.replace(/<!--[\s\S]*?-->|\/\/.*|\/\*[\s\S]*?\*\//g, ""), /newsletter|on the list|keep you posted|receive[^.]*updates|agree to|you agree|consent/i);
  assert.ok(!homepage.includes(String.fromCharCode(0x2014)), "no em-dashes on the homepage");
});

test("the join form script sends what the visitor typed and chose, and no consent flag", () => {
  const script = readFileSync(new URL("../src/join-form.ts", import.meta.url), "utf8");
  const body = script.slice(script.indexOf("JSON.stringify({"), script.indexOf("}),", script.indexOf("JSON.stringify({")));
  assert.deepEqual([...body.matchAll(/^\s*(\w+):/gm)].map(([, key]) => key), ["email", "building", "roles", "website"]);
});

test("Join us button is white with black text and no text shadow", () => {
  const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  const rule = css.match(/\n\.join-submit \{([^}]*)\}/)![1];
  assert.match(rule, /\bbackground: #fff;/);
  assert.match(rule, /\bcolor: #000;/);
  assert.match(rule, /text-shadow: none;/);
  // On the white join section a black frame keeps the white button visible (#480).
  assert.match(rule, /\bborder: 2px solid #000;/);
  // Join us sits on its own line below the email box at every width.
  assert.match(homepage, /<div class="signup-row">\s*<input id="join-email"[^>]*\/>\s*<button class="join-submit"/);
  const row = css.match(/\n\.signup-row \{([^}]*)\}/)![1];
  assert.match(row, /display: grid;/);
  assert.match(row, /grid-template-columns: minmax\(0, 1fr\);/);
});

test("the opening Join button uses dull red styling and sits next to the $1,000 price tag", () => {
  const css = readFileSync(new URL("../src/home.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const rule = css.match(/\n\.join-cta \{([^}]*)\}/)![1];
  assert.match(rule, /\bbackground: var\(--red\);/);
  assert.match(rule, /\bcolor: #ffffff;/);
  assert.match(rule, /\bheight: 44px;/);

  const states = css.match(/\n\.join-cta:hover,\n\.join-cta:focus-visible \{([^}]*)\}/)![1];
  assert.match(states, /\bbackground: var\(--red-hover\);/);
  assert.match(states, /\bcolor: #ffffff;/);

  const price = css.match(/\n\.join-cta-price \{([^}]*)\}/)![1];
  assert.match(price, /\bcolor: var\(--ink-strong\);/);
  assert.match(price, /\bheight: 44px;/);

  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /class="top-join-cta" href="#join" data-slide-join>Join Trade Group<\/a>/);
});

test("homepage join requests save and email what the visitor is building and each of its three roles", async () => {
  const { env, sqlite } = fixture();
  const emails: JoinEmail[] = [];
  env.JOIN_EMAIL = { send: async message => { emails.push(message); } };
  for (const role of ["investor", "builder", "policy"]) {
    // join-form.ts sends only these fields.
    const join = { email: `${role}@example.com`, building: `Robots for ${role}s`, roles: [role], website: "" };
    assert.equal((await signup(request(join), env)).status, 202);
    assert.deepEqual({ ...sqlite.prepare("SELECT building,roles FROM signups WHERE email=?").get(join.email)! }, { building: join.building, roles: role });
    assert.ok(emails.at(-1)!.text.includes(`What are you building? ${join.building}`));
    assert.ok(emails.at(-1)!.text.includes(`Roles: ${role}`));
  }
  // The homepage box is multiline: a full 200-character answer with line breaks (sent as \n) is kept as typed.
  const multiline = `${"x".repeat(190)}\nabcdefghi`;
  assert.equal((await signup(request({ ...valid, email: "multiline@example.com", building: multiline }), env)).status, 202);
  assert.equal(sqlite.prepare("SELECT building FROM signups WHERE email=?").get("multiline@example.com")!.building, multiline);
  assert.equal((await signup(request({ ...valid, building: "x".repeat(201) }), env)).status, 400);
  assert.equal((await signup(request({ ...valid, building: 42 }), env)).status, 400);
  sqlite.close();
});

test("rolls back the contact when its message cannot be saved", async () => {
  const { env, sqlite } = fixture();
  await signup(request(valid), env);
  sqlite.exec("CREATE TRIGGER fail_message BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'test write failure'); END");
  const response = await signup(request({ ...valid, email: "other@example.com" }), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "Your request could not be saved. Please try again shortly." });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM signups").get()!.n, 1);
  sqlite.close();
});

test("rejects foreign origins, invalid roles, invalid emails, and oversized bodies", async () => {
  const { env, sqlite } = fixture();
  assert.equal((await signup(request(valid, "https://other.example"), env)).status, 403);
  assert.equal((await signup(request(valid, ""), env)).status, 403);
  assert.equal((await signup(request({ ...valid, roles: ["admin"] }), env)).status, 400);
  assert.equal((await signup(request({ ...valid, roles: "builder" }), env)).status, 400);
  assert.equal((await signup(request(null, undefined, " ".repeat(9000)), env)).status, 400);
  assert.equal((await signup(request({ ...valid, email: "not-an-email" }), env)).status, 400);
  assert.equal((await signup(request({ ...valid, message: "x".repeat(601) }), env)).status, 400);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='signups'").get()!.n, 0);
  sqlite.close();
});

test("honeypot and rate limit prevent a database write", async () => {
  const a = fixture();
  assert.equal((await signup(request({ ...valid, website: "spam" }), a.env)).status, 202);
  assert.equal(a.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='signups'").get()!.n, 0);
  a.sqlite.close();
  const b = fixture(false);
  assert.equal((await signup(request(valid), b.env)).status, 429);
  b.sqlite.close();
});

test("does not expose signup records through GET or unknown API routes", async () => {
  const { env, sqlite } = fixture();
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/api/signup"), env)).status, 405);
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/api/signups"), env)).status, 404);
  sqlite.close();
});

test("tailnet preview origin is allowed only when explicitly enabled for local development", async () => {
  const { env, sqlite } = fixture();
  const origin = "https://legion.tail3786ed.ts.net";
  assert.equal((await signup(request(valid, origin), env)).status, 403);
  env.PREVIEW_ORIGINS = origin;
  assert.equal((await signup(request(valid, origin), env)).status, 202);
  sqlite.close();
});

test("emails each join request only to the organizer after saving it, without claiming consent", async () => {
  const { env, sqlite } = fixture();
  const emails: JoinEmail[] = [];
  env.JOIN_EMAIL = { send: async message => {
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM signups").get()!.n, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM signup_email_outbox").get()!.n, 1);
    emails.push(message);
  } };
  const message = "U.S. robot parts\nUnicode: café <script> is plain text.";
  assert.equal((await signup(request({ ...valid, message, consent: true }), env)).status, 202);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, "timcash@gmail.com");
  assert.equal(emails[0].from.email, "join@buildrobots.us");
  assert.equal(emails[0].replyTo, "builder@example.com");
  assert.equal(emails[0].subject, "Build Robots — new join request");
  for (const field of ["builder@example.com", valid.component, "builder,venture", message, "buildrobots.us", "Submitted:",
    `Request: join request (${JOIN_REQUEST}). The visitor did not agree to receive email updates.`])
    assert.ok(emails[0].text.includes(field), `missing forwarded field: ${field}`);
  assert.doesNotMatch(emails[0].text, /Consent: agreed|newsletter|signup/i);
  assert.match(emails[0].headers["X-BuildRobots-Submission-ID"], /^[a-f0-9]{64}$/);
  assert.ok(sqlite.prepare("SELECT sent_at FROM signup_email_outbox").get()!.sent_at);
  // The queued payload records the request, not consent.
  const payload = JSON.parse(sqlite.prepare("SELECT payload FROM signup_email_outbox").get()!.payload as string);
  assert.equal(payload.request, JOIN_REQUEST);
  assert.equal("consent_version" in payload, false);
  sqlite.close();
});

test("notifications queued by the earlier newsletter forms still report the consent those visitors gave", async () => {
  const { env, sqlite } = fixture();
  const emails: JoinEmail[] = [];
  env.JOIN_EMAIL = { send: async message => { emails.push(message); } };
  await signup(request({ ...valid, website: "bot" }), env);
  await signup(request(valid), env);
  const legacy = {
    email: "earlier@example.com", component: "", building: "Motors", roles: "builder", message: "",
    consent_version: "buildrobots-interest-2026-10", source: "buildrobots.us", submitted_at: "2026-11-01T00:00:00.000Z",
  };
  sqlite.prepare("INSERT INTO signup_email_outbox (id,payload,created_at) VALUES (?,?,?)").run("legacy-queued", JSON.stringify(legacy), legacy.submitted_at);
  await retryJoinEmails(env);
  const queued = emails.find(email => email.replyTo === legacy.email)!;
  assert.ok(queued.text.includes("Consent: agreed to email updates (buildrobots-interest-2026-10)"));
  assert.ok(!queued.text.includes("did not agree"));
  sqlite.close();
});

test("HTTP retries do not resend notifications, while changed and message-free submissions do", async () => {
  const { env, sqlite } = fixture();
  const emails: JoinEmail[] = [];
  env.JOIN_EMAIL = { send: async message => { emails.push(message); } };
  await signup(request(valid), env);
  await signup(request({ ...valid, roles: [...valid.roles].reverse() }), env);
  // An old cached page's consent flag does not make an identical request a new notification.
  await signup(request({ ...valid, consent: true }), env);
  assert.equal(emails.length, 1);
  await signup(request({ ...valid, message: "A follow-up about machining." }), env);
  await signup(request({ ...valid, message: "", roles: [], component: "" }), env);
  assert.equal(emails.length, 3);
  assert.ok(emails[1].text.includes("A follow-up about machining."));
  assert.ok(emails[2].text.includes("(no message)"));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM signups").get()!.n, 1);
  sqlite.close();
});

test("temporary email failures preserve the submission and are retried by the cron", async () => {
  const { env, sqlite } = fixture();
  let attempts = 0;
  env.JOIN_EMAIL = { send: async () => { if (++attempts === 1) throw new Error("temporary mail outage"); } };
  assert.equal((await signup(request(valid), env)).status, 202);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM signups").get()!.n, 1);
  assert.equal(sqlite.prepare("SELECT sent_at FROM signup_email_outbox").get()!.sent_at, null);
  let task: Promise<unknown> | undefined;
  worker.scheduled({}, env, { waitUntil: promise => { task = promise; } });
  await task;
  assert.equal(attempts, 2);
  assert.ok(sqlite.prepare("SELECT sent_at FROM signup_email_outbox").get()!.sent_at);
  await retryJoinEmails(env);
  assert.equal(attempts, 2);
  sqlite.close();
});

test("concurrent retries claim one email and rejected submissions never send", async () => {
  const { env, sqlite } = fixture();
  let emails = 0;
  env.JOIN_EMAIL = { send: async () => { emails++; await new Promise(resolve => setTimeout(resolve, 10)); } };
  await signup(request({ ...valid, email: "not-an-email" }), env);
  await signup(request({ ...valid, roles: ["admin"] }), env);
  await signup(request({ ...valid, website: "bot" }), env);
  await signup(request(valid, "https://other.example"), env);
  assert.equal(emails, 0);
  const results = await Promise.all([signup(request(valid), env), signup(request(valid), env)]);
  assert.ok(results.every(response => response.status === 202));
  assert.equal(emails, 1);
  sqlite.close();
});
