declare const WebSocketPair: {
  new (): { 0: WebSocket; 1: WebSocket };
};

export interface CodeRevisionRow {
  rev: number;
  sha: string;
  parentSha: string;
  authorEmail: string;
  message: string;
  bundleKey: string;
  manifestKey: string;
  createdAt: string;
}

export interface CodeStatePayload {
  activeRev: number;
  headRev: number;
  headSha: string;
  bundleKey: string;
  manifestKey: string;
  previewActive: boolean;
  previewRev: number;
  previewSha: string;
  previewManifestKey: string;
  previewMessage: string;
  previewAuthor: string;
  previewUpdatedAt: string;
  updatedAt: string;
  history: CodeRevisionRow[];
}

interface SqlCursorLike {
  toArray(): Array<Record<string, unknown>>;
}

interface SqlStorageLike {
  exec(query: string, ...bindings: unknown[]): SqlCursorLike;
}

interface DurableObjectStateLike {
  storage: {
    sql: SqlStorageLike;
  };
  acceptWebSocket?(ws: WebSocket): void;
  getWebSockets?(): WebSocket[];
}

function jsonResp(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

/**
 * SQLite-backed Durable Object storing Build Robots' R2 code revision history,
 * isolated TEST preview pointer vs MAIN active revision pointer, test run
 * snapshots/logs, TEST email sink, and Hibernated WebSocket broadcast clients.
 */
export class SiteCatalog {
  private readonly ctx: DurableObjectStateLike;
  private initialized = false;

  constructor(ctx: DurableObjectStateLike) {
    this.ctx = ctx;
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS kv_state (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS code_revisions (
      rev INTEGER PRIMARY KEY AUTOINCREMENT,
      sha TEXT NOT NULL,
      parent_sha TEXT NOT NULL DEFAULT '',
      author_email TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      bundle_key TEXT NOT NULL DEFAULT '',
      manifest_key TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS test_logs (
      id TEXT PRIMARY KEY,
      mode TEXT NOT NULL DEFAULT 'test',
      created_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS test_mail_sink (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL,
      sender TEXT NOT NULL,
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      preview TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`);
    this.initialized = true;
  }

  private getKV(key: string): string {
    const rows = this.ctx.storage.sql.exec("SELECT v FROM kv_state WHERE k = ? LIMIT 1", key).toArray();
    return rows.length > 0 ? String(rows[0]!.v ?? "") : "";
  }

  private setKV(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO kv_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      key,
      value,
    );
  }

  private deleteKV(key: string): void {
    this.ctx.storage.sql.exec("DELETE FROM kv_state WHERE k = ?", key);
  }

  private broadcast(event: Record<string, unknown>): void {
    if (!this.ctx.getWebSockets) return;
    const msg = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(msg);
      } catch {
        // Ignore stale sockets
      }
    }
  }

  private readCodeState(): CodeStatePayload {
    const rows = this.ctx.storage.sql
      .exec("SELECT * FROM code_revisions ORDER BY rev DESC LIMIT 50")
      .toArray();
    const history: CodeRevisionRow[] = rows.map((r) => ({
      rev: Number(r.rev ?? 0),
      sha: String(r.sha ?? ""),
      parentSha: String(r.parent_sha ?? ""),
      authorEmail: String(r.author_email ?? ""),
      message: String(r.message ?? ""),
      bundleKey: String(r.bundle_key ?? ""),
      manifestKey: String(r.manifest_key ?? ""),
      createdAt: String(r.created_at ?? ""),
    }));

    const head = history[0];
    const activeRevRaw = Number(this.getKV("active_main_rev") || "0");
    const activeRow = history.find((h) => h.rev === activeRevRaw) ?? head;

    const previewManifestKey = this.getKV("preview_manifest_key");
    const previewRev = Number(this.getKV("preview_rev") || "0");

    return {
      activeRev: activeRow?.rev ?? 0,
      headRev: head?.rev ?? 0,
      headSha: activeRow?.sha ?? "",
      bundleKey: activeRow?.bundleKey ?? "",
      manifestKey: activeRow?.manifestKey ?? "",
      previewActive: Boolean(previewManifestKey),
      previewRev,
      previewSha: this.getKV("preview_sha"),
      previewManifestKey,
      previewMessage: this.getKV("preview_message"),
      previewAuthor: this.getKV("preview_author"),
      previewUpdatedAt: this.getKV("preview_updated_at"),
      updatedAt: this.getKV("code_updated_at") || activeRow?.createdAt || "",
      history,
    };
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    const path = url.pathname;

    // WebSocket live workbench notifications
    if (path === "/ws" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      if (this.ctx.acceptWebSocket) {
        this.ctx.acceptWebSocket(server);
      } else {
        (server as WebSocket & { accept(): void }).accept();
      }
      return new Response(null, { status: 101, webSocket: client } as ResponseInit);
    }

    if (path === "/code/state" && request.method === "GET") {
      return jsonResp({ ok: true, ...this.readCodeState() });
    }

    if (path === "/code/preview" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        manifestKey?: string;
        sha?: string;
        authorEmail?: string;
        message?: string;
      };
      const manifestKey = (body.manifestKey ?? "").trim();
      if (!manifestKey) return jsonResp({ ok: false, error: "manifestKey required." }, 400);
      const nextPreviewRev = Number(this.getKV("preview_rev") || "0") + 1;
      const now = new Date().toISOString();
      this.setKV("preview_manifest_key", manifestKey);
      this.setKV("preview_rev", String(nextPreviewRev));
      this.setKV("preview_sha", (body.sha ?? "test-live").trim() || "test-live");
      this.setKV("preview_message", (body.message ?? "TEST preview update").trim().slice(0, 200));
      this.setKV("preview_author", (body.authorEmail ?? "").trim());
      this.setKV("preview_updated_at", now);
      this.setKV("code_updated_at", now);
      // Invalidating the previous pass gate whenever new TEST code arrives forces tests to re-pass before MAIN deploy
      const snapRaw = this.getKV("test_snapshot_json");
      if (snapRaw) {
        try {
          const snap = JSON.parse(snapRaw) as { pipeline?: Record<string, unknown> };
          if (snap.pipeline) {
            snap.pipeline.gateUnlocked = false;
            snap.pipeline.stage = "preview-updated";
            snap.pipeline.message = "New TEST preview uploaded. Run tests to unlock MAIN deploy.";
            this.setKV("test_snapshot_json", JSON.stringify(snap));
          }
        } catch {
          // Ignore malformed snapshot
        }
      }
      const state = this.readCodeState();
      this.broadcast({ type: "preview-updated", previewRev: nextPreviewRev, sha: state.previewSha, at: now });
      return jsonResp({ ok: true, previewRev: nextPreviewRev, state });
    }

    if (path === "/code/preview" && request.method === "DELETE") {
      this.deleteKV("preview_manifest_key");
      this.deleteKV("preview_sha");
      this.deleteKV("preview_message");
      this.deleteKV("preview_author");
      this.deleteKV("preview_updated_at");
      const now = new Date().toISOString();
      this.setKV("code_updated_at", now);
      const state = this.readCodeState();
      this.broadcast({ type: "preview-discarded", at: now });
      return jsonResp({ ok: true, discarded: true, state });
    }

    if (path === "/code/promote" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        sha?: string;
        bundleKey?: string;
        manifestKey?: string;
        authorEmail?: string;
        message?: string;
      };
      const prevState = this.readCodeState();
      const manifestKey = (body.manifestKey ?? "").trim() || prevState.previewManifestKey || prevState.manifestKey;
      const bundleKey = (body.bundleKey ?? "").trim() || prevState.bundleKey;
      const sha = (body.sha ?? "").trim() || prevState.previewSha || prevState.headSha || `rev-${prevState.headRev + 1}`;
      const message = (body.message ?? "").trim() || prevState.previewMessage || "Promote TEST to MAIN";
      const author = (body.authorEmail ?? "").trim() || prevState.previewAuthor || "timcash@gmail.com";
      const now = new Date().toISOString();

      this.ctx.storage.sql.exec(
        `INSERT INTO code_revisions (sha, parent_sha, author_email, message, bundle_key, manifest_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        sha,
        prevState.headSha,
        author,
        message,
        bundleKey,
        manifestKey,
        now,
      );
      const latest = this.ctx.storage.sql
        .exec("SELECT rev FROM code_revisions ORDER BY rev DESC LIMIT 1")
        .toArray();
      const newRev = Number(latest[0]?.rev ?? 1);
      this.setKV("active_main_rev", String(newRev));
      this.deleteKV("preview_manifest_key");
      this.deleteKV("preview_sha");
      this.deleteKV("preview_message");
      this.deleteKV("preview_author");
      this.deleteKV("preview_updated_at");
      this.setKV("code_updated_at", now);
      const state = this.readCodeState();
      this.broadcast({ type: "main-promoted", rev: newRev, sha, at: now });
      return jsonResp({ ok: true, rev: newRev, state });
    }

    if (path === "/code/rollback" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as { rev?: number; by?: string };
      const targetRev = Number(body.rev ?? 0);
      const rows = this.ctx.storage.sql
        .exec("SELECT rev, sha FROM code_revisions WHERE rev = ? LIMIT 1", targetRev)
        .toArray();
      if (rows.length === 0) {
        return jsonResp({ ok: false, error: `Revision ${targetRev} not found.` }, 404);
      }
      const now = new Date().toISOString();
      this.setKV("active_main_rev", String(targetRev));
      this.setKV("code_updated_at", now);
      const state = this.readCodeState();
      this.broadcast({ type: "main-rolled-back", rev: targetRev, by: body.by ?? "", at: now });
      return jsonResp({ ok: true, rev: targetRev, state });
    }

    if (path === "/code/record-bundle" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        sha?: string;
        bundleKey?: string;
        authorEmail?: string;
        message?: string;
      };
      const prevState = this.readCodeState();
      const sha = (body.sha ?? "").trim() || `bundle-${Date.now()}`;
      const bundleKey = (body.bundleKey ?? "").trim();
      const author = (body.authorEmail ?? "").trim() || "timcash@gmail.com";
      const message = (body.message ?? "").trim() || "Code bundle push";
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        `INSERT INTO code_revisions (sha, parent_sha, author_email, message, bundle_key, manifest_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        sha,
        prevState.headSha,
        author,
        message,
        bundleKey,
        prevState.manifestKey,
        now,
      );
      const latest = this.ctx.storage.sql
        .exec("SELECT rev FROM code_revisions ORDER BY rev DESC LIMIT 1")
        .toArray();
      const newRev = Number(latest[0]?.rev ?? 1);
      if (prevState.activeRev === 0) {
        this.setKV("active_main_rev", String(newRev));
      }
      this.setKV("code_updated_at", now);
      return jsonResp({ ok: true, rev: newRev, state: this.readCodeState() });
    }

    if (path === "/test-control/snapshot" && request.method === "GET") {
      const raw = this.getKV("test_snapshot_json");
      let snapshot: unknown = null;
      if (raw) {
        try {
          snapshot = JSON.parse(raw);
        } catch {
          snapshot = null;
        }
      }
      return jsonResp({ ok: true, snapshot });
    }

    if (path === "/test-control/snapshot" && request.method === "PUT") {
      const payload = await request.json().catch(() => null);
      if (!payload) return jsonResp({ ok: false, error: "Invalid snapshot." }, 400);
      this.setKV("test_snapshot_json", JSON.stringify(payload));
      this.broadcast({ type: "test-snapshot", snapshot: payload });
      return jsonResp({ ok: true, snapshot: payload });
    }

    if (path === "/test-control/logs" && request.method === "GET") {
      const rows = this.ctx.storage.sql
        .exec("SELECT id, mode, created_at, payload_json FROM test_logs ORDER BY created_at DESC LIMIT 40")
        .toArray();
      const logs = rows.map((r) => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(String(r.payload_json ?? "{}")) as Record<string, unknown>;
        } catch {
          parsed = {};
        }
        return { id: String(r.id), mode: String(r.mode), createdAt: String(r.created_at), ...parsed };
      });
      return jsonResp({ ok: true, logs });
    }

    if (path === "/test-control/logs" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { id?: string; mode?: string } | null;
      if (!body || !body.id) return jsonResp({ ok: false, error: "id required." }, 400);
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO test_logs (id, mode, created_at, payload_json) VALUES (?, ?, ?, ?)",
        body.id,
        body.mode ?? "test",
        now,
        JSON.stringify(body),
      );
      return jsonResp({ ok: true, id: body.id }, 201);
    }

    const logMatch = path.match(/^\/test-control\/logs\/([a-zA-Z0-9_-]{6,64})$/);
    if (logMatch && request.method === "GET") {
      const rows = this.ctx.storage.sql
        .exec("SELECT payload_json FROM test_logs WHERE id = ? LIMIT 1", logMatch[1])
        .toArray();
      if (rows.length === 0) return jsonResp({ ok: false, error: "Log not found." }, 404);
      return new Response(String(rows[0]!.payload_json), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }

    if (path === "/test-mail-sink" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        channel?: string;
        from?: string;
        to?: string;
        subject?: string;
        preview?: string;
        ts?: string;
      };
      this.ctx.storage.sql.exec(
        "INSERT INTO test_mail_sink (channel, sender, recipient, subject, preview, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        String(body.channel ?? "auth"),
        String(body.from ?? ""),
        String(body.to ?? ""),
        String(body.subject ?? ""),
        String(body.preview ?? "").slice(0, 1000),
        String(body.ts ?? new Date().toISOString()),
      );
      return jsonResp({ ok: true }, 201);
    }

    if (path === "/test-mail-sink" && request.method === "GET") {
      const rows = this.ctx.storage.sql
        .exec("SELECT * FROM test_mail_sink ORDER BY id DESC LIMIT 50")
        .toArray();
      return jsonResp({ ok: true, messages: rows });
    }

    if (path === "/test-mail-sink" && request.method === "DELETE") {
      this.ctx.storage.sql.exec("DELETE FROM test_mail_sink");
      return jsonResp({ ok: true, cleared: true });
    }

    return jsonResp({ ok: false, error: "Not found." }, 404);
  }

  webSocketMessage(): void {}
  webSocketClose(): void {}
}
