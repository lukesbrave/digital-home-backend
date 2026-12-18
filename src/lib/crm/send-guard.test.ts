import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alreadyReceived,
  guardProblem,
  identityOf,
  minGapMinutes,
  normalizeSubject,
  simulate,
  spacingRelease,
  timelineProblems,
  type PriorSend,
  type SimStep,
} from "./send-guard.ts";

const T1 = "11111111-1111-4111-8111-111111111111";
const T1_COPY = "22222222-2222-4222-8222-222222222222";
const T2 = "33333333-3333-4333-8333-333333333333";
const T3 = "44444444-4444-4444-8444-444444444444";

test("subjects compare without case or spacing noise", () => {
  assert.equal(normalizeSubject("  Ask an  Expert anything "), "ask an expert anything");
  assert.equal(normalizeSubject(null), "");
});

test("a word-for-word copy of a template counts as the same email (the 10 Dec double)", () => {
  // Tuesday's A1 went out from T1_COPY; the sequence pointed at T1.
  const prior: PriorSend[] = [{ at: "2026-12-08T11:12:00Z", subject: "ask an expert anything", template_id: T1_COPY }];
  assert.equal(alreadyReceived(identityOf(T1, ["ask an expert anything"]), prior), true);
  assert.equal(alreadyReceived(identityOf(T2, ["what past guests said"]), prior), false);
});

test("either A/B subject counts", () => {
  const prior: PriorSend[] = [{ at: "2026-12-08T11:00:00Z", subject: "Subject B", template_id: null }];
  assert.equal(alreadyReceived(identityOf(T1, ["subject a", "subject b"]), prior), true);
});

test("gap defaults on for sequences and campaigns, off for one-offs, explicit wins", () => {
  assert.equal(minGapMinutes({ once_per_lead: true }, false), 120);
  assert.equal(minGapMinutes({}, true), 120);
  assert.equal(minGapMinutes({}, false), 0);
  assert.equal(minGapMinutes({ once_per_lead: true, min_gap_minutes: 0 }, false), 0);
  assert.equal(minGapMinutes({ min_gap_minutes: 30 }, false), 30);
  assert.equal(guardProblem("send_email", { min_gap_minutes: -1 }) !== null, true);
  assert.equal(guardProblem("send_email", { min_gap_minutes: 60 }), null);
});

test("spacing holds until the gap has passed", () => {
  const now = new Date("2026-12-10T11:00:00Z");
  assert.equal(spacingRelease("2026-12-10T10:00:00Z", 120, now)?.toISOString(), "2026-12-10T12:00:00.000Z");
  assert.equal(spacingRelease("2026-12-10T08:00:00Z", 120, now), null);
  assert.equal(spacingRelease(null, 120, now), null);
});

// An event sequence caught mid-run, with fixed send times.
const templates = {
  [T1]: { subject: "ask an expert anything" },
  [T2]: { subject: "what past guests said" },
  [T3]: { subject: "last chance to join" },
};
const steps: SimStep[] = [
  { id: "wait-a1", type: "wait", config: { hours: 3 } },
  { id: "send-a1", type: "send_email", config: { template_id: T1, once_per_lead: true, send_before: "2026-12-11T00:00:00Z" } },
  { id: "wait-a2", type: "wait", config: { until: "2026-12-10T11:00:00Z" } },
  { id: "send-a2", type: "send_email", config: { template_id: T2, once_per_lead: true, send_before: "2026-12-11T00:00:00Z" } },
  { id: "wait-a3", type: "wait", config: { until: "2026-12-12T11:00:00Z" } },
  { id: "send-a3", type: "send_email", config: { template_id: T3, once_per_lead: true, send_before: "2026-12-13T08:00:00Z" } },
];

test("backfill: someone who had Tuesday's copy of A1 is not sent A1 again", () => {
  const prior: PriorSend[] = [
    { at: "2026-12-05T09:00:00Z", subject: "You're in", template_id: null },
    { at: "2026-12-08T11:12:00Z", subject: "ask an expert anything", template_id: T1_COPY },
  ];
  const ev = simulate({ steps, fromStep: 0, at: new Date("2026-12-10T05:46:00Z"), now: new Date("2026-12-10T05:46:00Z"), prior, templates, isCampaign: false });
  assert.deepEqual(ev.map((e) => [e.step_id, e.outcome, e.at]), [
    ["send-a1", "skip_duplicate", "2026-12-10T08:46:00.000Z"],
    ["send-a2", "send", "2026-12-10T11:00:00.000Z"],
    ["send-a3", "send", "2026-12-12T11:00:00.000Z"],
  ]);
  assert.deepEqual(timelineProblems(ev, prior), []);
});

test("a late sign-up never gets two emails in the same minute (the 10 Dec pile-up)", () => {
  // Registered 11:15, after A2 had gone: A1 at 14:15, A2 held two hours, not sent with it.
  const prior: PriorSend[] = [{ at: "2026-12-10T11:15:00Z", subject: "You're in", template_id: null }];
  const ev = simulate({ steps, fromStep: 0, at: new Date("2026-12-10T11:15:00Z"), now: new Date("2026-12-10T11:15:00Z"), prior, templates, isCampaign: false });
  assert.deepEqual(ev.map((e) => [e.step_id, e.outcome, e.at]), [
    ["send-a1", "send", "2026-12-10T14:15:00.000Z"],
    ["send-a2", "send", "2026-12-10T16:15:00.000Z"],
    ["send-a3", "send", "2026-12-12T11:00:00.000Z"],
  ]);
  assert.equal(ev[1].deferred_for_gap, true);
  assert.deepEqual(timelineProblems(ev, prior), []);
});

test("a held email whose cutoff passes is skipped, not sent late", () => {
  const prior: PriorSend[] = [{ at: "2026-12-10T22:30:00Z", subject: "You're in", template_id: null }];
  const ev = simulate({ steps, fromStep: 0, at: new Date("2026-12-10T22:30:00Z"), now: new Date("2026-12-10T22:30:00Z"), prior, templates, isCampaign: false });
  assert.deepEqual(ev.map((e) => [e.step_id, e.outcome]), [
    ["send-a1", "skip_expired"],
    ["send-a2", "skip_expired"],
    ["send-a3", "send"],
  ]);
});

test("timelineProblems flags repeats and pile-ups", () => {
  const prior: PriorSend[] = [{ at: "2026-12-10T08:00:00Z", subject: "A", template_id: null }];
  const problems = timelineProblems(
    [
      { step: 2, step_id: "x", outcome: "send", at: "2026-12-10T09:00:00Z", subject: "a" },
      { step: 4, step_id: "y", outcome: "send", at: "2026-12-10T09:00:00Z", subject: "B" },
    ],
    prior
  );
  assert.equal(problems.length, 3);
});

test("an intended close pair passes when its step sets a smaller gap", () => {
  const pair: SimStep[] = [
    { id: "wait-a5", type: "wait", config: { until: "2026-12-14T20:00:00Z" } },
    { id: "send-a5", type: "send_email", config: { template_id: T1, once_per_lead: true, send_before: "2026-12-14T20:30:00Z" } },
    { id: "wait-a6", type: "wait", config: { until: "2026-12-14T21:02:00Z" } },
    { id: "send-a6", type: "send_email", config: { template_id: T2, once_per_lead: true, send_before: "2026-12-14T21:30:00Z", min_gap_minutes: 45 } },
  ];
  const now = new Date("2026-12-14T12:00:00Z");
  const ev = simulate({ steps: pair, fromStep: 0, at: now, now, prior: [], templates, isCampaign: false });
  assert.deepEqual(ev.map((e) => [e.step_id, e.outcome, e.at]), [
    ["send-a5", "send", "2026-12-14T20:00:00.000Z"],
    ["send-a6", "send", "2026-12-14T21:02:00.000Z"],
  ]);
  assert.deepEqual(timelineProblems(ev, []), []);
  // Without the explicit gap, "we're live" would be held past its cutoff and dropped.
  const strict = pair.map((s) => (s.id === "send-a6" ? { ...s, config: { ...s.config, min_gap_minutes: undefined } } : s));
  assert.equal(simulate({ steps: strict, fromStep: 0, at: now, now, prior: [], templates, isCampaign: false })[1].outcome, "skip_expired");
});
