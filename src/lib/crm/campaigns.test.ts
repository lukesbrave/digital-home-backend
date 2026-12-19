import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as rules from "./audience-rules.ts";

// campaigns.ts imports "./audience-rules" without an extension (the Next way),
// so load it the way fulfilment.test.ts loads the engine.
function load<T>(file: string, deps: Record<string, unknown>): T {
  const js = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", js)((id: string) => deps[id], loaded, loaded.exports);
  return loaded.exports as T;
}
const c = load<typeof import("./campaigns.ts")>("./campaigns.ts", { "./audience-rules": rules });

const email = (over = {}) => ({ template_id: "t1", subject: "Hi", preheader: "", body_md: "Body", wait_days: 2, ...over });

test("steps are email, then wait and email per follow-up, and read back the same", () => {
  const emails = [email(), email({ template_id: "t2", subject: "Two", wait_days: 3 })];
  const steps = c.buildSteps(emails);
  assert.deepEqual(steps.map((s) => s.type), ["send_email", "wait", "send_email"]);
  assert.deepEqual(steps[1].config, { days: 3, hours: 0, minutes: 0 });
  const back = c.emailsFromSteps(steps, {
    t1: { subject: "Hi", preheader: null, body_md: "Body" },
    t2: { subject: "Two", preheader: null, body_md: "Body" },
  });
  assert.deepEqual(back?.map((e) => [e.template_id, e.subject, e.wait_days]), [["t1", "Hi", 2], ["t2", "Two", 3]]);
});

test("a workflow the campaign screen cannot show reads as null", () => {
  const tpl = { t1: { subject: "Hi", preheader: null, body_md: "Body" } };
  const send = { id: "e1", type: "send_email", config: { template_id: "t1" } };
  assert.equal(c.emailsFromSteps([send, { id: "t", type: "add_tag", config: { tag: "x" } }], tpl), null);
  assert.equal(c.emailsFromSteps([send, send], tpl), null);
  assert.equal(c.emailsFromSteps([send, { id: "w", type: "wait", config: { hours: 4 } }, send], tpl), null);
  assert.equal(c.emailsFromSteps([{ id: "e", type: "send_email", config: { subject: "inline", body_md: "x" } }], tpl), null);
  assert.deepEqual(c.emailsFromSteps([], tpl), []);
});

test("launchProblem names the gap", () => {
  assert.equal(c.launchProblem([]), "Write at least one email first");
  assert.equal(c.launchProblem([email({ subject: "" })]), "Email 1 needs a subject line");
  assert.equal(c.launchProblem([email(), email({ body_md: "  " })]), "Email 2 has no body");
  assert.equal(c.launchProblem([email()]), null);
});

test("campaignMeta only reads a campaign block", () => {
  assert.equal(c.campaignMeta({ tag: "x" }), null);
  assert.equal(c.campaignMeta(null), null);
  const meta = c.campaignMeta({ campaign: { rules: { tags_any: ["launch"] }, scheduled_at: "nonsense", audience_count: 12 } });
  assert.deepEqual(meta?.rules.tags_any, ["launch"]);
  assert.equal(meta?.scheduled_at, null);
  assert.equal(meta?.audience_count, 12);
});

test("normalizeEmails clamps the wait and caps the count", () => {
  const out = c.normalizeEmails(Array.from({ length: 9 }, () => ({ subject: " S ", body_md: "B", wait_days: 400 })));
  assert.equal(out.length, c.MAX_CAMPAIGN_EMAILS);
  assert.deepEqual([out[0].subject, out[0].wait_days, out[0].template_id], ["S", 60, null]);
  assert.equal(c.daysToSend(3951, 700), 6);
  assert.equal(c.daysToSend(0, 700), 0);
});
