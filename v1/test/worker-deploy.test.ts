import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error The deployment entry point is a plain Node module.
import { deploymentMetadata } from "../scripts/deploy-worker.mjs";

test("backend deployment preserves assets and existing resources while restricting form email", () => {
  const bindings = [
    { name: "ASSETS", type: "assets" },
    { name: "SIGNUPS", type: "d1", id: "existing-database" },
    { name: "SIGNUP_LIMIT", type: "ratelimit", namespace_id: "existing-rate-limit" },
    { name: "PRIVATE_KEY", type: "secret_text", text: "redacted" },
    { name: "JOIN_EMAIL", type: "send_email" },
  ];
  const metadata = deploymentMetadata({ compatibility_date: "2026-10-13", bindings, limits: { cpu_ms: 50 } });
  assert.equal(metadata.keep_assets, true);
  assert.deepEqual(metadata.bindings.slice(0, 3), bindings.slice(0, 3));
  assert.deepEqual(metadata.bindings[3], { name: "JOIN_EMAIL", type: "send_email", destination_address: "timcash@gmail.com" });
  assert.deepEqual(metadata.keep_bindings, ["secret_text"]);
  assert.deepEqual(metadata.limits, { cpu_ms: 50 });
  assert.ok(!JSON.stringify(metadata).includes("redacted"));
  assert.equal(bindings.length, 5, "source configuration must not be mutated");
  assert.throws(() => deploymentMetadata({ bindings: [] }), /ASSETS/);
});
