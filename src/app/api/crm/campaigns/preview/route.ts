/**
 * POST /api/crm/campaigns/preview — { subject, preheader?, body_md, send_to? }
 *
 * Renders an email exactly as the engine would, over the sample lead, and
 * returns the HTML. With `send_to` it also sends that one address a real test
 * (works even in safe mode, same as the template test). Nothing is saved.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { renderEmailHtml } from "@/lib/crm/markdown";
import { previewLead, renderMergeTags } from "@/lib/crm/merge";
import { getCrmSettings } from "@/lib/crm/settings";
import { sendTestEmail } from "@/lib/crm/email";
import { isValidEmail } from "@/lib/crm/leads";

export async function POST(request: NextRequest) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const body = await request.json().catch(() => ({}));
  const subject = typeof body.subject === "string" ? body.subject : "";
  const bodyMd = typeof body.body_md === "string" ? body.body_md : "";
  const preheader = typeof body.preheader === "string" ? body.preheader : "";
  const sendTo = typeof body.send_to === "string" ? body.send_to.trim() : "";
  if (sendTo && !isValidEmail(sendTo)) return NextResponse.json({ error: "That is not a valid email address" }, { status: 400 });
  if (sendTo && (!subject.trim() || !bodyMd.trim())) {
    return NextResponse.json({ error: "A test needs a subject and a body" }, { status: 400 });
  }

  const supabase = createAdminClient();
  const settings = await getCrmSettings(supabase);
  // Unknown tags stay visible so a typo reads as {{firstname}} in the preview.
  const sample = previewLead();
  const overrides = { ...(sendTo ? { email: sendTo } : {}), unsubscribe_url: "#preview" };
  const keep = { keepUnknownTags: true };
  const renderedSubject = renderMergeTags(subject, sample, overrides, keep);
  const html = renderEmailHtml({
    bodyMd: renderMergeTags(bodyMd, sample, overrides, keep),
    preheader: preheader ? renderMergeTags(preheader, sample, overrides, keep) : null,
    sender: settings.sender,
    unsubscribeUrl: "#preview",
  });

  if (!sendTo) return NextResponse.json({ subject: renderedSubject, html });

  const result = await sendTestEmail(supabase, sendTo, renderedSubject, html);
  if (!result.sent && !result.preview) return NextResponse.json({ error: result.error }, { status: 502 });
  return NextResponse.json({ subject: renderedSubject, html, sent: result.sent, preview_only: !!result.preview, note: result.error });
}
