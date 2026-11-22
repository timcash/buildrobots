import { test } from "node:test";
import assert from "node:assert/strict";
import { comparisons } from "../src/comparison-data.ts";

test("robot comparison uses reported annual installations and excludes ambiguous early zeros", () => {
  const rows = comparisons.china.series;
  assert.equal(rows[0].year, 1999);
  assert.equal(rows.length, 26);
  assert.deepEqual([rows.at(-1)!.year, rows.at(-1)!.china, rows.at(-1)!.us], [2024, 295045, 34168]);
  assert.equal((rows.at(-1)!.china / rows.at(-1)!.us).toFixed(1), "8.6");
  assert.ok(rows.at(-1)!.us < rows.at(-2)!.us, "annual installations retain declines rather than accumulating totals");
  assert.match(comparisons.china.note, /installations.*country of use.*imported/);
});

test("electricity comparison preserves annual generation, units, dates, and source attribution", () => {
  const data = comparisons.power, rows = data.series;
  assert.equal(data.unit, "TWh");
  assert.equal(rows[0].year, 2000);
  assert.equal(rows.length, 26);
  assert.deepEqual([rows.at(-1)!.year, rows.at(-1)!.china, rows.at(-1)!.us], [2025, 10577.71, 4519.79]);
  assert.equal((rows.at(-1)!.china / rows.at(-1)!.us).toFixed(1), "2.3");
  assert.match(data.source, /Ember.*CC BY 4.0/);
  for (const comparison of Object.values(comparisons)) {
    comparison.series.forEach((row, i, series) => {
      assert.ok(row.china > 0 && row.us > 0);
      if (i) assert.equal(row.year, series[i - 1].year + 1);
    });
  }
});
