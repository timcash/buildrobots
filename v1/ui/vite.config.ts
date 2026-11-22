import { spawn, type ChildProcess } from "node:child_process";
import type { ServerResponse } from "node:http";
import { readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

import { defineConfig, type Plugin } from "vite";

const uiDir = dirname(fileURLToPath(import.meta.url));
const commandRoot = resolve(uiDir, "..");
const testlistPath = resolve(process.env.BUILDROBOTS_V1_TESTLIST_PATH || resolve(commandRoot, "test.json"));
let activeRun: ChildProcess | null = null;

type TestRecord = Record<string, unknown> & {
  title: string;
  status: string;
  elapsed: string;
  timestamp: string;
};

function testApiPlugin(): Plugin {
  return {
    name: "buildrobots-v1-test-api",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = new URL(request.url || "/", "http://local").pathname;
        if (pathname === "/api/tests" && request.method === "GET") {
          readTests()
            .then((tests) => sendJson(response, { tests }))
            .catch((error: unknown) => sendError(response, error));
          return;
        }
        if (pathname === "/api/tests/run" && request.method === "POST") {
          startTests(response).catch((error: unknown) => sendError(response, error));
          return;
        }
        if (pathname.startsWith("/api/test-runs/") && request.method === "GET") {
          const match = /^\/api\/test-runs\/([a-f0-9]{32})(\/log)?$/.exec(pathname);
          if (!match) {
            sendJson(response, { error: "Invalid test-id" }, 400);
            return;
          }
          readTestRun(match[1]).then((run) => {
            if (match[2]) {
              response.setHeader("Content-Type", "text/plain; charset=utf-8");
              response.setHeader("Cache-Control", "no-store");
              response.end(run.log);
            } else sendJson(response, { run });
          }).catch((error: unknown) => {
            const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
            sendJson(response, { error: missing ? "Test run not found" : "Could not read test run" }, missing ? 404 : 500);
          });
          return;
        }
        next();
      });
      server.httpServer?.once("close", () => {
        if (activeRun?.exitCode === null) {
          activeRun.kill("SIGTERM");
        }
      });
    },
  };
}

async function startTests(response: ServerResponse): Promise<void> {
  if (activeRun?.exitCode === null) {
    sendJson(response, { error: "tests are already running" }, 409);
    return;
  }

  const tests = await readTests();
  for (const test of tests) {
    test.status = "pending";
    test.timestamp = "none";
    test.elapsed = "0";
    test.output = "";
    test["test-id"] = "";
  }
  await writeTests(tests);

  activeRun = spawn("go", ["run", ".", "test"], {
    cwd: commandRoot,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeRun.stdout?.pipe(process.stdout, { end: false });
  activeRun.stderr?.pipe(process.stdout, { end: false });
  activeRun.once("error", (error) => {
    console.error("[buildrobots-v1-ui] test process failed to start", error);
  });
  activeRun.once("exit", () => {
    activeRun = null;
  });
  sendJson(response, { started: true, pid: activeRun.pid ?? null }, 202);
}

async function readTests(): Promise<TestRecord[]> {
  const parsed = JSON.parse(await readFile(testlistPath, "utf8")) as unknown;
  const values = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.tests)
      ? parsed.tests
      : [];
  return values.filter(isRecord).map((value) => ({
    ...value,
    title: text(value.title),
    status: normalizeStatus(value.status),
    elapsed: text(value.elapsed, "0"),
    timestamp: text(value.timestamp, "none"),
  }));
}

async function readTestRun(testId: string): Promise<Record<string, unknown> & { log: string }> {
  // Only server-validated opaque IDs select files; paths from testlist are never used.
  const runRoot = resolve(dirname(testlistPath), "logs");
  const [metadata, log] = await Promise.all([
    readFile(resolve(runRoot, `${testId}.json`), "utf8"),
    readFile(resolve(runRoot, `${testId}.log`), "utf8"),
  ]);
  const run: unknown = JSON.parse(metadata);
  if (!isRecord(run) || run["test-id"] !== testId) throw new Error("Invalid run metadata");
  return { ...run, log };
}

async function writeTests(tests: TestRecord[]): Promise<void> {
  const temporary = `${testlistPath}.ui.tmp`;
  await writeFile(temporary, `${JSON.stringify(tests, null, 2)}\n`, "utf8");
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temporary, testlistPath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES") || attempt >= 19) {
        throw error;
      }
      await delay(25);
    }
  }
}

function normalizeStatus(value: unknown): string {
  const status = text(value);
  return status === "running" || status === "pass" || status === "fail" ? status : "pending";
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sendJson(response: ServerResponse, payload: unknown, status = 200): void {
  response.statusCode = status;
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(JSON.stringify(payload));
}

function sendError(response: ServerResponse, error: unknown): void {
  sendJson(response, { error: error instanceof Error ? error.message : String(error) }, 500);
}

export default defineConfig({
  base: "/buildrobots/v1/",
  plugins: [testApiPlugin()],
  server: {
    host: "127.0.0.1",
    port: 5192,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
