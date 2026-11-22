export interface Statement {
  bind(...values: unknown[]): Statement;
  run(): Promise<unknown>;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}
export interface Database {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown[]>;
}
export interface JoinEmail {
  from: { email: string; name: string };
  to: string;
  replyTo: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
}
interface EmailEnv {
  SIGNUPS: Database;
  JOIN_EMAIL?: { send(message: JoinEmail): Promise<unknown> };
}
/** Recorded for join requests from the homepage form, which asks for no consent to email updates. */
export const JOIN_REQUEST = "join-request-2026-11";
export interface Submission {
  email: string;
  component: string;
  // Absent from outbox payloads queued before the building question existed.
  building?: string;
  roles: string;
  message: string;
  /** Join requests: the request version. */
  request?: string;
  /** Only on outbox payloads queued by the earlier newsletter forms, whose visitors agreed to updates. */
  consent_version?: string;
  source: string;
  submitted_at: string;
}
export const joinEmailSchema = `CREATE TABLE IF NOT EXISTS signup_email_outbox (
  id TEXT PRIMARY KEY, payload TEXT NOT NULL, created_at TEXT NOT NULL,
  sent_at TEXT, attempts INTEGER NOT NULL DEFAULT 0, lease_until TEXT NOT NULL DEFAULT ''
)`;

export async function notificationID(submission: Submission): Promise<string> {
  // Normalize retries to one notification without discarding changed details.
  const { submitted_at: _, ...details } = submission;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(details)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function deliverJoinEmail(id: string, env: EmailEnv): Promise<void> {
  if (!env.JOIN_EMAIL) return;
  const now = new Date().toISOString();
  // Claim atomically: concurrent form retries and the cron must not both send.
  const row = await env.SIGNUPS.prepare(`UPDATE signup_email_outbox SET lease_until=?,attempts=attempts+1
    WHERE id=? AND sent_at IS NULL AND lease_until < ? RETURNING id,payload`)
    .bind(new Date(Date.now() + 120000).toISOString(), id, now)
    .first<{ id: string; payload: string }>();
  if (!row) return;
  const data = JSON.parse(row.payload) as Submission;
  try {
    await env.JOIN_EMAIL.send({
      from: { email: "join@buildrobots.us", name: "Build Robots" },
      to: "timcash@gmail.com",
      replyTo: data.email,
      subject: "Build Robots — new join request",
      text: [
        "New Build Robots join request", "",
        `Email: ${data.email}`,
        `Component or specialty: ${data.component || "(not provided)"}`,
        `What are you building? ${data.building || "(not provided)"}`,
        `Roles: ${data.roles || "(not selected)"}`,
        `Submitted: ${data.submitted_at}`,
        `Website: ${data.source}`,
        // Payloads queued by the earlier newsletter forms carry the consent their visitors gave.
        data.consent_version
          ? `Consent: agreed to email updates (${data.consent_version})`
          : `Request: join request (${data.request ?? JOIN_REQUEST}). The visitor did not agree to receive email updates.`,
        "",
        "How can you help build robots in the U.S.?", data.message || "(no message)",
      ].join("\n"),
      headers: { "X-BuildRobots-Submission-ID": id },
    });
    await env.SIGNUPS.prepare("UPDATE signup_email_outbox SET sent_at=?,lease_until='' WHERE id=?")
      .bind(new Date().toISOString(), id).run();
  } catch {
    await env.SIGNUPS.prepare("UPDATE signup_email_outbox SET lease_until='' WHERE id=?")
      .bind(id).run();
    console.warn("Join form email queued for retry", id);
  }
}

export async function retryJoinEmails(env: EmailEnv): Promise<void> {
  if (!env.JOIN_EMAIL) return;
  await env.SIGNUPS.prepare(joinEmailSchema).run();
  const pending = await env.SIGNUPS.prepare(`SELECT id FROM signup_email_outbox
    WHERE sent_at IS NULL AND lease_until < ? ORDER BY created_at LIMIT 25`)
    .bind(new Date().toISOString()).all<{ id: string }>();
  for (const row of pending.results) await deliverJoinEmail(row.id, env);
}
