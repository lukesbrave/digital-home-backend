import { test } from "node:test";
import assert from "node:assert/strict";
import { campaignSlug, siteDomain, tagEmailLinks, tagLink } from "./email-links.ts";
import { buildSendReport, htmlEmailToText } from "./send-report.ts";

test("campaignSlug drops merge tags and punctuation", () => {
  assert.equal(campaignSlug("Hey {{first_name}}, the opportunity of a lifetime!"), "hey-the-opportunity-of-a-lifetime");
  assert.equal(campaignSlug("{{first_name}}"), "email");
  assert.equal(campaignSlug("Café — Q&A"), "cafe-q-a");
});

test("siteDomain strips www and tolerates junk", () => {
  assert.equal(siteDomain("https://www.example.com"), "example.com");
  assert.equal(siteDomain(undefined), null);
  assert.equal(siteDomain("not a url"), null);
});

test("tagLink tags own-site links only", () => {
  const d = "example.com";
  assert.equal(
    tagLink("https://www.example.com/webinar", d, "promo"),
    "https://www.example.com/webinar?utm_source=crm&utm_medium=email&utm_campaign=promo"
  );
  assert.match(tagLink("https://wealth.example.com/x?a=1", d, "p"), /\?a=1&utm_source=crm&utm_medium=email&utm_campaign=p$/);
  assert.equal(tagLink("https://zoom.us/j/1", d, "p"), "https://zoom.us/j/1");
  assert.equal(tagLink("https://notexample.com/", d, "p"), "https://notexample.com/");
  assert.equal(tagLink("mailto:sam@example.com", d, "p"), "mailto:sam@example.com");
  assert.equal(tagLink("https://www.example.com/?utm_source=ig", d, "p"), "https://www.example.com/?utm_source=ig");
  const unsub = "https://backend.example.com/api/crm/unsubscribe?t=abc";
  assert.equal(tagLink(unsub, d, "p"), unsub);
  assert.equal(tagLink("https://backend.example.com/api/track", d, "p"), "https://backend.example.com/api/track");
});

test("tagEmailLinks rewrites escaped hrefs and is deterministic", () => {
  const html = '<a href="https://www.example.com/qa?x=1&amp;y=2">Join</a> <a href="https://zoom.us/j/1">Zoom</a>';
  const out = tagEmailLinks(html, { domain: "example.com", campaign: "promo" });
  assert.equal(
    out,
    '<a href="https://www.example.com/qa?x=1&amp;y=2&amp;utm_source=crm&amp;utm_medium=email&amp;utm_campaign=promo">Join</a> <a href="https://zoom.us/j/1">Zoom</a>'
  );
  assert.equal(tagEmailLinks(html, { domain: "example.com", campaign: "promo" }), out);
  assert.equal(tagEmailLinks(html, { domain: null, campaign: "promo" }), html);
});

test("buildSendReport tallies delivery, opens and clicks per link", () => {
  const sends = [
    { id: "s1", lead_id: "l1", status: "sent", sent_at: "2026-12-04T09:00:00Z", opened_at: "2026-12-04T09:00:20Z", clicked_at: "2026-12-04T09:05:00Z" },
    { id: "s2", lead_id: "l2", status: "sent", sent_at: "2026-12-04T09:01:00Z", opened_at: "2026-12-05T10:00:00Z", clicked_at: "2026-12-05T10:01:00Z" },
    { id: "s3", lead_id: "l3", status: "bounced", sent_at: "2026-12-04T09:02:00Z", opened_at: null, clicked_at: null },
    { id: "s4", lead_id: "l4", status: "sent", sent_at: "2026-12-04T09:03:00Z", opened_at: null, clicked_at: null },
  ];
  const click = (send_id: string, link: string) => ({ send_id, event_type: "clicked", event_data: { click: { link } }, created_at: "2026-12-04T09:05:00Z" });
  const events = [
    click("s1", "https://www.example.com/qa"),
    click("s1", "https://www.example.com/qa"),
    click("s2", "https://www.example.com/qa"),
    click("s2", "https://backend.example.com/api/crm/unsubscribe?t=1"),
    click("s1", "https://zoom.us/j/1"),
    { send_id: "s4", event_type: "complained", event_data: {}, created_at: "2026-12-04T10:00:00Z" },
    click("other", "https://ignored.example"),
  ];
  const r = buildSendReport(sends, events);
  assert.equal(r.sends, 4);
  assert.equal(r.delivered, 3);
  assert.equal(r.bounced, 1);
  assert.equal(r.opened, 2);
  assert.equal(r.open_rate, 50);
  assert.equal(r.opened_within_60s, 1);
  assert.equal(r.clicked, 2);
  assert.equal(r.unsubscribe_clicks, 1);
  assert.equal(r.complained, 1);
  assert.deepEqual(r.links, [
    { link: "https://www.example.com/qa", clicks: 3, unique_leads: 2 },
    { link: "https://zoom.us/j/1", clicks: 1, unique_leads: 1 },
  ]);
  assert.deepEqual(r.daily, [
    { date: "2026-12-04", sent: 4, opened: 1, clicked: 1 },
    { date: "2026-12-05", sent: 0, opened: 1, clicked: 1 },
  ]);
  assert.equal(r.first_sent_at, "2026-12-04T09:00:00Z");
});

test("htmlEmailToText keeps the body, drops the footer, restores the name tag", () => {
  const html = `<html><head><meta charset="utf-8"></head><body><span style="display:none;">pre</span><div><style>p{}</style>
<p>Hey Marian,</p>
<p>Join us &amp; ask Sam.</p>
<p><a style="x" href="https://www.example.com/qa?a=1&amp;b=2">Register</a></p>
<div style="margin-top:40px;padding-top:20px;border-top:1px solid #eaeaea;">Sam from Example Co <a href="https://x/unsubscribe">Unsubscribe</a></div></div></body></html>`;
  assert.equal(
    htmlEmailToText(html, "Marian"),
    "Hey {{first_name}},\n\nJoin us & ask Sam.\n\n[Register](https://www.example.com/qa?a=1&b=2)"
  );
  assert.equal(htmlEmailToText("<p>Hi Marianne</p>", "Marian"), "Hi Marianne");
});
