import { test } from "node:test";
import assert from "node:assert/strict";
import { isTemplateId, movedWaits, sendExpired, timingProblem, waitRelease } from "./step-timing.ts";

const now = new Date("2026-12-09T06:00:00Z");

test("wait until a future time holds until exactly then", () => {
  assert.equal(waitRelease({ until: "2026-12-10T11:00:00Z" }, now)?.toISOString(), "2026-12-10T11:00:00.000Z");
});

test("wait until a past time carries straight on", () => {
  assert.equal(waitRelease({ until: "2026-12-08T11:00:00Z" }, now), null);
  assert.equal(waitRelease({ until: "2026-12-09T06:00:00Z" }, now), null);
});

test("until wins over relative units", () => {
  assert.equal(waitRelease({ until: "2026-12-10T11:00:00Z", days: 5 }, now)?.toISOString(), "2026-12-10T11:00:00.000Z");
});

test("relative waits behave as before, with a one-minute floor", () => {
  assert.equal(waitRelease({ days: 1, hours: 2 }, now)?.toISOString(), "2026-12-10T08:00:00.000Z");
  assert.equal(waitRelease({}, now)?.toISOString(), "2026-12-09T06:01:00.000Z");
});

test("a broken until throws rather than sending early", () => {
  assert.throws(() => waitRelease({ until: "next tuesday" }, now));
});

test("send_before skips once the moment has passed", () => {
  assert.equal(sendExpired({}, now), false);
  assert.equal(sendExpired({ send_before: "2026-12-14T20:45:00Z" }, now), false);
  assert.equal(sendExpired({ send_before: "2026-12-09T06:00:00Z" }, now), true);
  assert.equal(sendExpired({ send_before: "2026-12-08T00:00:00Z" }, now), true);
  assert.throws(() => sendExpired({ send_before: "soon" }, now));
});

test("validation names bad timing fields", () => {
  assert.equal(timingProblem("wait", { until: "2026-12-10T11:00:00Z" }), null);
  assert.match(String(timingProblem("wait", { until: "x" })), /until/);
  assert.match(String(timingProblem("send_email", { send_before: "x", template_id: "t" })), /send_before/);
  assert.match(String(timingProblem("send_email", { once_per_lead: true, subject: "s", body_md: "b" })), /template/);
  assert.equal(timingProblem("send_email", { once_per_lead: true, template_id: "55555555-5555-4555-8555-555555555555" }), null);
});

test("template ids must be uuids before they reach a query filter", () => {
  assert.equal(isTemplateId("55555555-5555-4555-8555-555555555555"), true);
  assert.equal(isTemplateId("x,status.eq.sent"), false);
  assert.match(String(timingProblem("send_email", { once_per_lead: true, template_id: "t" })), /template/);
});

const seq = (a4: unknown, extra: object[] = []) => [
  { type: "wait", config: { hours: 3 } },
  { type: "send_email", config: { template_id: "a1" } },
  { type: "wait", config: { until: a4 } },
  { type: "send_email", config: { template_id: "a4" } },
  { type: "wait", config: { until: "2026-12-14T20:00:00Z" } },
  { type: "send_email", config: { template_id: "a5" } },
  ...extra,
];

test("moving a wait's time moves the people parked at the next step", () => {
  const moved = movedWaits(seq("2026-12-13T11:00:00Z"), seq("2026-12-13T20:00:00Z"), now);
  assert.equal(moved.length, 1);
  assert.equal(moved[0].parkedStep, 3);
  assert.equal(moved[0].runAt.toISOString(), "2026-12-13T20:00:00.000Z");
});

test("the same moment written differently is not a move", () => {
  assert.deepEqual(movedWaits(seq("2026-12-13T11:00:00Z"), seq("2026-12-13T11:00:00.000+00:00"), now), []);
  assert.deepEqual(movedWaits(seq("2026-12-13T11:00:00Z"), seq("2026-12-13T11:00:00Z"), now), []);
});

test("a wait moved into the past releases people now, not in the past", () => {
  const moved = movedWaits(seq("2026-12-13T11:00:00Z"), seq("2026-12-08T11:00:00Z"), now);
  assert.equal(moved[0].runAt.toISOString(), now.toISOString());
});

test("nobody is moved when steps were added or removed, or the wait changed kind", () => {
  assert.deepEqual(movedWaits(seq("2026-12-13T11:00:00Z"), seq("2026-12-13T20:00:00Z", [{ type: "add_tag", config: { tag: "x" } }]), now), []);
  const relative = seq("2026-12-13T11:00:00Z");
  relative[2] = { type: "wait", config: { hours: 5 } };
  assert.deepEqual(movedWaits(seq("2026-12-13T11:00:00Z"), relative, now), []);
  assert.deepEqual(movedWaits(relative, seq("2026-12-13T20:00:00Z"), now), []);
});

test("relative waits and other steps are ignored; a trailing wait has nobody to move", () => {
  const a = seq("2026-12-13T11:00:00Z");
  const b = seq("2026-12-13T11:00:00Z");
  b[0] = { type: "wait", config: { hours: 6 } };
  b[1] = { type: "send_email", config: { template_id: "other" } };
  assert.deepEqual(movedWaits(a, b, now), []);
  const tail = [{ type: "send_email", config: {} }, { type: "wait", config: { until: "2026-12-13T11:00:00Z" } }];
  const tail2 = [{ type: "send_email", config: {} }, { type: "wait", config: { until: "2026-12-13T20:00:00Z" } }];
  assert.deepEqual(movedWaits(tail, tail2, now), []);
});
