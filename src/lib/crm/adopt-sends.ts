/**
 * Bulk one-off sends become campaigns on their own.
 *
 * An email sent to many leads one call at a time (POST /api/crm/leads/:id/email)
 * has no workflow. A promo sent that way to 1,500 people is still a campaign
 * and should be listed as one without anyone filing it by hand. So whenever the campaign list is read,
 * every subject sent outside a workflow to BULK_MIN or more leads is saved as
 * a campaign and its sends are pointed at it; later sends with the same
 * subject join the campaign already made.
 *
 * Saving sends nothing and enrols nobody. The campaign is a PAUSED manual
 * workflow, so a mistaken enrolment cannot send the email a second time.
 */
import { fetchAllRows } from "./pagination";
import { campaignMeta, newCampaignMeta } from "./campaigns";
import { htmlEmailToText } from "./send-report";
import type { AdminClient } from "./types";
import type { Json } from "@/types/database";

/** Fewest one-off sends of one subject that make it a campaign, not a personal email. */
export const BULK_MIN = 10;
const WINDOW_DAYS = 365;
const UPDATE_BATCH = 200;

type OneOffSend = { id: string; lead_id: string; subject: string | null; sent_at: string | null; created_at: string };

async function createCampaignFor(supabase: AdminClient, subject: string, sends: OneOffSend[]): Promise<string> {
  const [{ data: sample }, { data: sampleLead }] = await Promise.all([
    supabase.from("email_sends").select("body_html").eq("id", sends[0].id).maybeSingle(),
    supabase.from("leads").select("first_name").eq("id", sends[0].lead_id).maybeSingle(),
  ]);
  const { data: template, error: tErr } = await supabase
    .from("email_templates")
    .insert({
      name: subject,
      subject,
      preheader: null,
      body_md: htmlEmailToText(sample?.body_html || "", sampleLead?.first_name) || subject,
      category: "campaign",
    })
    .select("id")
    .single();
  if (tErr || !template) throw new Error(tErr?.message || "Could not save the email as a template");

  const times = sends.map((s) => s.sent_at || s.created_at).sort();
  const campaign = {
    ...newCampaignMeta(),
    launched_at: times[0],
    audience_count: new Set(sends.map((s) => s.lead_id)).size,
    adopted_subject: subject,
  };
  const { data: wf, error: wErr } = await supabase
    .from("workflows")
    .insert({
      name: subject,
      description: "Sent as one-off emails, filed as a campaign automatically.",
      trigger_type: "manual",
      trigger_config: { campaign } as unknown as Json,
      steps: [{ id: "step-1", type: "send_email", config: { template_id: template.id } }] as unknown as Json,
      allow_reenrollment: false,
      status: "paused",
    })
    .select("id")
    .single();
  if (wErr || !wf) throw new Error(wErr?.message || "Could not create the campaign");
  return wf.id;
}

async function linkSends(supabase: AdminClient, workflowId: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += UPDATE_BATCH) {
    const { error } = await supabase
      .from("email_sends")
      .update({ workflow_id: workflowId, step_number: 1 })
      .in("id", ids.slice(i, i + UPDATE_BATCH))
      .is("workflow_id", null);
    if (error) throw new Error(`Linking sends: ${error.message}`);
  }
}

/**
 * Files every bulk one-off subject as a campaign. Returns how many campaigns
 * were made and how many sends were moved. Safe to call on every read.
 */
export async function adoptBulkOneOffs(supabase: AdminClient): Promise<{ created: number; moved: number }> {
  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString();
  const sends = await fetchAllRows<OneOffSend>(
    (from, to) =>
      supabase
        .from("email_sends")
        .select("id, lead_id, subject, sent_at, created_at")
        .is("workflow_id", null)
        .in("status", ["sent", "bounced", "pending"])
        .gte("created_at", since)
        .order("id")
        .range(from, to),
    "one-off sends"
  );
  const bySubject = new Map<string, OneOffSend[]>();
  for (const s of sends) {
    if (!s.subject) continue;
    const list = bySubject.get(s.subject) || [];
    list.push(s);
    bySubject.set(s.subject, list);
  }
  if (bySubject.size === 0) return { created: 0, moved: 0 };

  const { data: manual, error } = await supabase.from("workflows").select("id, trigger_config").eq("trigger_type", "manual");
  if (error) throw new Error(error.message);
  const adopted = new Map<string, string>();
  for (const w of manual || []) {
    const subject = campaignMeta(w.trigger_config)?.adopted_subject;
    if (subject) adopted.set(subject, w.id);
  }

  let created = 0;
  let moved = 0;
  for (const [subject, list] of bySubject) {
    let id = adopted.get(subject);
    if (!id) {
      if (new Set(list.map((s) => s.lead_id)).size < BULK_MIN) continue;
      id = await createCampaignFor(supabase, subject, list);
      created++;
    }
    await linkSends(supabase, id, list.map((s) => s.id));
    moved += list.length;
  }
  return { created, moved };
}
