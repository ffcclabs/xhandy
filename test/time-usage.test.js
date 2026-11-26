const { test } = require("node:test");
const assert = require("node:assert/strict");
const timing = require("../src/lib/time-usage.js");

const day = "2026-11-25";
const start = +new Date(2026, 10, 25, 14);

function log(usage, from, to, kind) {
  return timing.record(usage, { start: start + from, end: start + to, kind }, start + 100000);
}

test("reply editing takes precedence over the page route", () => {
  assert.equal(timing.category("/home", "", true), "reply");
  assert.equal(timing.category("/compose/post", "?in_reply_to=23"), "reply");
  assert.equal(timing.category("/compose/post", ""), "other");
  assert.equal(timing.category("/home"), "home");
  assert.equal(timing.category("/author/status/23/photo/1"), "post");
  assert.equal(timing.category("/i/web/status/23"), "post");
  assert.equal(timing.category("/notifications/mentions"), "notifications");
  assert.equal(timing.category("/explore"), "other");
});

test("overlapping and out-of-order samples count each instant once", () => {
  const usage = {};
  assert.equal(log(usage, 1000, 6000, "home"), true);
  log(usage, 0, 3000, "reply");
  log(usage, 5000, 7500, "post");
  log(usage, 7000, 8700, "notifications");
  log(usage, 8700, 9100, "other");
  log(usage, 500, 850, "other");
  const summary = timing.summary(usage, day, 1339);
  assert.deepEqual(summary, { reply: 1, home: 5, post: 2, notifications: 1, other: 0, legacy: 1339, total: 1348 });
  assert.equal(timing.format(summary.total), "00:22:28");
  assert.deepEqual(timing.clean(usage).days, usage.days);
});

test("samples split at local midnight", () => {
  const midnight = +new Date(2026, 10, 26);
  const usage = {};
  timing.record(usage, { start: midnight - 2400, end: midnight + 3100, kind: "home" }, midnight + 3200);
  assert.equal(timing.summary(usage, day).home, 2);
  assert.equal(timing.summary(usage, "2026-11-26").home, 3);
  assert.equal(usage.days[day][0][1], midnight);
  assert.equal(usage.days["2026-11-26"][0][0], midnight);
});

test("pause and resume clip samples and long gaps are discarded", () => {
  const usage = { paused: true, changedAt: start + 2000 };
  assert.equal(log(usage, 1000, 4000, "home"), true);
  assert.equal(log(usage, 3000, 4000, "home"), false);
  Object.assign(usage, { paused: false, changedAt: start + 6000 });
  assert.equal(log(usage, 5000, 8000, "home"), true);
  assert.equal(log(usage, 9000, 91000, "home"), false);
  assert.equal(timing.summary(usage, day).home, 3);
});
