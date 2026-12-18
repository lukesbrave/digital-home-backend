/**
 * POST /api/crm/campaigns/[id]/launch — { cursor? } send a campaign.
 *
 * THIS EMAILS REAL PEOPLE (unless safe mode is on, when the engine records
 * simulated sends instead). The first call checks the campaign, makes its
 * workflow active and stamps the launch; every call then enrols the next
 * BATCH leads of the audience and returns a cursor. The caller repeats until
 * `done`. Batching keeps one request inside the Worker's subrequest limit,
 * and it is safe to repeat or resume: a lead already enrolled is skipped.
 *
 * The audience is resolved from the campaign's own rules on every call, so
 * someone who unsubscribes mid-launch is left out of the batches still to come.
 * The emails themselves go out through the normal engine tick, inside the
 * daily send budget and the send window.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { enrollLead } from "@/lib/crm/engine";
import { resolveAudience } from "@/lib/crm/audience";
import { campaignMeta, launchProblem } from "@/lib/crm/campaigns";
import { loadCampaignEmails } from "@/lib/crm/campaign-store";
import type { Json } from "@/types/database";
import type { Lead } from "@/lib/crm/types";

const BATCH = 50;

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const cursor = typeof body.cursor === "string" ? body.cursor : "";
  const supabase = createAdminClient();

  const { data: workflow } = await supabase.from("workflows").select("*").eq("id", id).maybeSingle();
  if (!workflow) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  const meta = campaignMeta(workflow.trigger_config);
  if (!meta) return NextResponse.json({ error: "This workflow was not built as a campaign" }, { status: 404 });
  if (workflow.status !== "draft" && workflow.status !== "active") {
    return NextResponse.json({ error: `This campaign is ${workflow.status}. Resume it before launching.` }, { status: 409 });
  }

  let audience;
  try {
    const emails = await loadCampaignEmails(supabase, workflow.steps);
    if (emails === null) {
      return NextResponse.json({ error: "These steps were changed in the workflow editor. Enrol from there." }, { status: 409 });
    }
    const problem = launchProblem(emails);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    audience = await resolveAudience(supabase, meta.rules);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
  const total = audience.leads.length;

  if (workflow.status === "draft") {
    if (!total) return NextResponse.json({ error: "This audience has nobody in it" }, { status: 400 });
    const launched = { ...meta, launched_at: new Date().toISOString(), audience_count: total };
    const { error } = await supabase
      .from("workflows")
      .update({
        status: "active",
        trigger_config: {
          ...((workflow.trigger_config || {}) as Record<string, Json>),
          campaign: launched as unknown as Json,
        },
      })
      .eq("id", id)
      .eq("status", "draft");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    workflow.status = "active";
  }

  // A send time in the past means now.
  const scheduled = meta.scheduled_at ? new Date(meta.scheduled_at) : null;
  const runAt = scheduled && scheduled.getTime() > Date.now() ? scheduled : new Date();

  // Leads arrive ordered by id, so "after the cursor" is a stable page.
  const batchIds = audience.leads
    .filter((l) => !cursor || l.id > cursor)
    .slice(0, BATCH)
    .map((l) => l.id);

  let enrolled = 0;
  let skipped = 0;
  if (batchIds.length) {
    const { data: leads, error } = await supabase.from("leads").select("*").in("id", batchIds);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const source = auth.mode === "session" ? "campaign" : `campaign:agent:${auth.agent}`;
    for (const lead of (leads || []) as Lead[]) {
      const result = await enrollLead(supabase, workflow, lead, source, {}, runAt);
      if (result.enrolled) {
        enrolled++;
        // enrollLead writes enrolled_count from the object it was handed.
        workflow.enrolled_count = (workflow.enrolled_count || 0) + 1;
      } else {
        skipped++;
      }
    }
  }

  const last = batchIds[batchIds.length - 1] || cursor;
  const remaining = audience.leads.filter((l) => l.id > last).length;
  return NextResponse.json({
    enrolled,
    skipped,
    total,
    remaining,
    done: remaining === 0,
    cursor: last,
    first_send_at: runAt.toISOString(),
  });
}
