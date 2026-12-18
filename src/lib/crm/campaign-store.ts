/**
 * The database side of campaigns (the pure half is campaigns.ts): saving a
 * campaign's emails as templates and reading them back.
 */
import type { AdminClient } from "./types";
import { parseSteps } from "./types";
import { emailsFromSteps, type CampaignEmail } from "./campaigns";

/** Template ids a workflow's send_email steps already point at. */
export function templateIdsOf(rawSteps: unknown): string[] {
  return parseSteps(rawSteps)
    .filter((s) => s.type === "send_email" && typeof s.config?.template_id === "string")
    .map((s) => s.config.template_id as string);
}

/**
 * Writes each email to email_templates and returns them with their ids.
 * An email updates its template only when that template already belongs to
 * this campaign (`owned`); any other id is ignored and a new template is
 * made, so a campaign can never overwrite an email another workflow sends.
 * Templates a removed email leaves behind are kept, not deleted.
 */
export async function saveCampaignEmails(
  supabase: AdminClient,
  campaignName: string,
  emails: CampaignEmail[],
  owned: string[]
): Promise<CampaignEmail[]> {
  const saved: CampaignEmail[] = [];
  for (let i = 0; i < emails.length; i++) {
    const email = emails[i];
    const fields = {
      name: `${campaignName} · Email ${i + 1}`,
      // A draft may be saved before the subject is written; the column is not null.
      subject: email.subject || "(no subject yet)",
      preheader: email.preheader || null,
      body_md: email.body_md,
    };
    if (email.template_id && owned.includes(email.template_id)) {
      const { error } = await supabase.from("email_templates").update(fields).eq("id", email.template_id);
      if (error) throw new Error(`Saving email ${i + 1}: ${error.message}`);
      saved.push(email);
    } else {
      const { data, error } = await supabase
        .from("email_templates")
        .insert({ ...fields, category: "campaign" })
        .select("id")
        .single();
      if (error || !data) throw new Error(`Saving email ${i + 1}: ${error?.message || "no row returned"}`);
      saved.push({ ...email, template_id: data.id });
    }
  }
  return saved;
}

/** A campaign's emails from its steps; null when the editor must be used instead. */
export async function loadCampaignEmails(supabase: AdminClient, rawSteps: unknown): Promise<CampaignEmail[] | null> {
  const ids = templateIdsOf(rawSteps);
  const templates: Record<string, { subject: string; preheader: string | null; body_md: string }> = {};
  if (ids.length) {
    const { data, error } = await supabase
      .from("email_templates")
      .select("id, subject, preheader, body_md")
      .in("id", ids);
    if (error) throw new Error(error.message);
    for (const t of data || []) {
      templates[t.id] = { subject: t.subject === "(no subject yet)" ? "" : t.subject, preheader: t.preheader, body_md: t.body_md };
    }
  }
  return emailsFromSteps(rawSteps, templates);
}
