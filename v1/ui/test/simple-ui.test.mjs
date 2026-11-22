import assert from "node:assert/strict";
import test from "node:test";
import { testLogHref } from "../src/model.js";

test("log links open a separate page for a specific test execution", () => {
  const id = "0123456789abcdef0123456789abcdef";
  const url = new URL(testLogHref(id), "http://localhost:5192");
  assert.equal(url.pathname, "/buildrobots/v1/logs/");
  assert.equal(url.searchParams.get("test-id"), id);
  assert.notEqual(testLogHref(id), testLogHref("f".repeat(32)));
  assert.equal(testLogHref(id, "/copied/v1/"), `/copied/v1/logs/?test-id=${id}`);
});

test("unstarted tests and invalid identifiers do not get log links", () => {
  for (const id of [undefined, "", "pending", "../test.json", "<script>", "a".repeat(33)]) {
    assert.equal(testLogHref(id), null);
  }
});
