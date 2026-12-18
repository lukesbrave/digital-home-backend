import assert from "node:assert/strict";
import test from "node:test";
import {
  describeRules,
  EMPTY_RULES,
  evaluateAudience,
  isEveryone,
  normalizeRules,
  type AudienceLead,
  type EngagementIndex,
} from "./audience-rules.ts";

const WF = "11111111-1111-4111-8111-111111111111";
const lead = (id: string, over: Partial<AudienceLead> = {}): AudienceLead => ({
  id, email: `${id}@example.com`, first_name: null, last_name: null, tags: [], status: "new",
  email_status: "subscribed", created_at: "2026-06-01T00:00:00.000Z", ...over,
});
const index = (sent: string[] = [], opened: string[] = [], clicked: string[] = []): EngagementIndex => ({
  sent: new Map([[WF, new Set(sent)]]), opened: new Map([[WF, new Set(opened)]]), clicked: new Map([[WF, new Set(clicked)]]),
});
const ids = (r: { leads: AudienceLead[] }) => r.leads.map((l) => l.id);

test("empty rules are everyone who can be emailed", () => {
  assert.equal(isEveryone(EMPTY_RULES), true);
  const r = evaluateAudience(
    [lead("a"), lead("b", { email_status: "unsubscribed" }), lead("c", { email_status: "bounced" }), lead("d", { tags: ["dead"] })],
    EMPTY_RULES, index(), ["dead"]
  );
  assert.deepEqual(ids(r), ["a"]);
  assert.deepEqual([r.matched, r.excluded_unsubscribed, r.excluded_suppressed], [4, 2, 1]);
});

test("tag rules: any, all and none combine", () => {
  const leads = [
    lead("a", { tags: ["launch", "vip"] }), lead("b", { tags: ["launch"] }),
    lead("c", { tags: ["vip"] }), lead("d", { tags: ["launch", "vip", "paid"] }),
  ];
  const rules = normalizeRules({ tags_any: ["launch", "nope"], tags_all: ["vip"], tags_none: ["paid"] });
  assert.deepEqual(ids(evaluateAudience(leads, rules, index(), [])), ["a"]);
});

test("engagement: opened, not opened and never sent are three different groups", () => {
  const leads = [lead("opened"), lead("ignored"), lead("never")];
  const idx = index(["opened", "ignored"], ["opened"]);
  const run = (kind: string) => ids(evaluateAudience(leads, normalizeRules({ engagement: [{ kind, workflow_id: WF }] }), idx, []));
  assert.deepEqual(run("opened"), ["opened"]);
  assert.deepEqual(run("not_opened"), ["ignored"]);
  assert.deepEqual(run("not_sent"), ["never"]);
  assert.deepEqual(run("sent"), ["opened", "ignored"]);
  assert.deepEqual(run("clicked"), []);
});

test("status and join date narrow the list", () => {
  const leads = [
    lead("a", { status: "engaged", created_at: "2026-09-01T00:00:00.000Z" }),
    lead("b", { status: "engaged", created_at: "2026-01-01T00:00:00.000Z" }),
    lead("c", { status: "lost", created_at: "2026-09-01T00:00:00.000Z" }),
  ];
  const rules = normalizeRules({ statuses: ["engaged"], created_after: "2026-06-01" });
  assert.deepEqual(ids(evaluateAudience(leads, rules, index(), [])), ["a"]);
});

test("normalizeRules drops what it does not understand", () => {
  const rules = normalizeRules({
    tags_any: ["a", "a", " ", 4], statuses: ["engaged", "royalty"], created_after: "not a date",
    engagement: [{ kind: "opened", workflow_id: "nope" }, { kind: "licked", workflow_id: WF }, { kind: "clicked", workflow_id: WF }],
  });
  assert.deepEqual(rules, { ...EMPTY_RULES, tags_any: ["a"], statuses: ["engaged"], engagement: [{ kind: "clicked", workflow_id: WF }] });
  assert.deepEqual(normalizeRules(null), EMPTY_RULES);
});

test("describeRules reads like a sentence", () => {
  assert.equal(describeRules(EMPTY_RULES), "Every subscribed lead");
  const rules = normalizeRules({ tags_any: ["launch"], tags_none: ["paid"], engagement: [{ kind: "opened", workflow_id: WF }] });
  assert.equal(describeRules(rules, { [WF]: "Launch invite" }), 'tagged launch · not tagged paid · opened "Launch invite"');
});
