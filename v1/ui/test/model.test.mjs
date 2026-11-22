import assert from "node:assert/strict";
import test from "node:test";

import { elapsedSeconds, normalizeStatus, statusLabel } from "../src/model.js";

test("unknown status starts pending", () => {
  assert.equal(normalizeStatus("unknown"), "pending");
  assert.equal(statusLabel("pass"), "passed");
  assert.equal(statusLabel("fail"), "failed");
});

test("running elapsed time advances from its timestamp", () => {
  const row = { status: "running", timestamp: "2026-01-01T00:00:00.000Z", elapsed: "0" };
  assert.equal(elapsedSeconds(row, Date.parse("2026-01-01T00:00:01.250Z")), 1.25);
});

test("completed elapsed time uses the recorded value", () => {
  assert.equal(elapsedSeconds({ status: "pass", timestamp: "none", elapsed: "0.375" }), 0.375);
});
