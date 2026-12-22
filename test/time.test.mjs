import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDate, parseTime, addDays, diffDays, fiscalYearStart, nowJst } from "../src/time.js";

const today = "2026-12-16";
test("parseDate", () => {
  assert.equal(parseDate("今日", today), "2026-12-16");
  assert.equal(parseDate("明日", today), "2026-12-17");
  assert.equal(parseDate("あさって", today), "2026-12-18");
  assert.equal(parseDate("12/20", today), "2026-12-20");
  assert.equal(parseDate("１２／２０", today), "2026-12-20");
  assert.equal(parseDate("1/5", today), "2027-01-05");
  assert.equal(parseDate("1220", today), "2026-12-20");
  assert.equal(parseDate("20", today), "2026-12-20");
  assert.equal(parseDate("3", today), "2027-01-03");
  assert.equal(parseDate("2026-12-31", today), "2026-12-31");
  assert.equal(parseDate("12月24日", today), "2026-12-24");
  assert.equal(parseDate("2/30", today), null);
  assert.equal(parseDate("abc", today), null);
});
test("parseTime", () => {
  assert.equal(parseTime("18:00"), 1080);
  assert.equal(parseTime("1830"), 1110);
  assert.equal(parseTime("730"), 450);
  assert.equal(parseTime("18"), 1080);
  assert.equal(parseTime("18時半"), 1110);
  assert.equal(parseTime("18時15分"), 1095);
  assert.equal(parseTime("１８：４５"), 1125);
  assert.equal(parseTime("25:00"), null);
  assert.equal(parseTime("x"), null);
});
test("date helpers", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(diffDays("2026-12-16", "2026-12-30"), 14);
  assert.equal(fiscalYearStart("2027-03-31", 4), "2026-04-01");
  assert.equal(fiscalYearStart("2027-04-01", 4), "2027-04-01");
  // 2026-12-16 15:00 UTC = JST 12/17 0:00
  assert.deepEqual(nowJst(Date.UTC(2026, 11, 16, 15, 0)).date, "2026-12-17");
  assert.equal(nowJst(Date.UTC(2026, 11, 16, 14, 59)).min, 23 * 60 + 59);
});
