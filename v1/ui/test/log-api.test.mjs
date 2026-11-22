import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createServer, loadConfigFromFile } from "vite";

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("logs stay attached to their execution ID across reruns and stream live output", async (context) => {
  const fixture = await mkdtemp(resolve(tmpdir(), "buildrobots-v1-log-api-"));
  const logsDir = resolve(fixture, "logs");
  const testlistPath = resolve(fixture, "test.json");
  await mkdir(logsDir);
  const firstId = "a".repeat(32), secondId = "b".repeat(32);
  for (const [id, status, log] of [[firstId, "pass", "first execution output\n"], [secondId, "running", "second execution output\n"]]) {
    await writeFile(resolve(logsDir, `${id}.json`), JSON.stringify({ "test-id": id, title: "01. Fixture", command: "fixture --verbose", group: "Integration", description: "A saved description for this run", notes: "Recorded notes", artifact: `logs/${id}.log`, status, elapsed: "0", timestamp: "none" }));
    await writeFile(resolve(logsDir, `${id}.log`), log);
  }
  await writeFile(
    testlistPath,
    `${JSON.stringify([{ title: "01. Fixture", status: "running", elapsed: "0", timestamp: "none", "test-id": secondId }])}\n`,
    "utf8",
  );

  const previousPath = process.env.BUILDROBOTS_V1_TESTLIST_PATH;
  process.env.BUILDROBOTS_V1_TESTLIST_PATH = testlistPath;
  const loaded = await loadConfigFromFile({ command: "serve", mode: "test" }, resolve(uiDir, "vite.config.ts"));
  if (previousPath === undefined) {
    delete process.env.BUILDROBOTS_V1_TESTLIST_PATH;
  } else {
    process.env.BUILDROBOTS_V1_TESTLIST_PATH = previousPath;
  }
  assert.ok(loaded, "vite config should load");

  const server = await createServer({
    ...loaded.config,
    configFile: false,
    root: uiDir,
    logLevel: "silent",
    server: { ...loaded.config.server, host: "127.0.0.1", port: 0, strictPort: false },
  });
  context.after(async () => {
    await server.close();
    await rm(fixture, { recursive: true, force: true });
  });
  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address === "object");

  const base = `http://127.0.0.1:${address.port}`;
  const readRun = async id => {
    const response = await fetch(`${base}/api/test-runs/${id}`);
    assert.equal(response.status, 200);
    return (await response.json()).run;
  };
  assert.equal((await readRun(firstId)).log, "first execution output\n");
  const details = await readRun(firstId);
  assert.equal(details.command, "fixture --verbose");
  assert.equal(details.description, "A saved description for this run");
  assert.equal(details.group, "Integration");
  assert.equal(details.notes, "Recorded notes");
  assert.equal((await readRun(secondId)).status, "running");
  await writeFile(resolve(logsDir, `${secondId}.log`), "second execution output\nmore live output\n");
  assert.match((await readRun(secondId)).log, /more live output/);
  assert.equal((await readRun(firstId))["test-id"], firstId);
  const raw = await fetch(`${base}/api/test-runs/${firstId}/log`);
  assert.equal(raw.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await raw.text(), "first execution output\n");
  assert.equal((await fetch(`${base}/api/test-runs/${"c".repeat(32)}`)).status, 404);
  assert.equal((await fetch(`${base}/api/test-runs/not-a-run`)).status, 400);
  assert.equal((await fetch(`${base}/api/test-runs/..%2Ftest.json`)).status, 400);
  const page = await fetch(`${base}/buildrobots/v1/logs/?test-id=${firstId}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
});
