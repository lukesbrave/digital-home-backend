/**
 * GET   /api/crm/campaigns/[id] — one campaign: its audience rules, emails,
 *       schedule and, once launched, how far it has got.
 * PATCH /api/crm/campaigns/[id] — { name?, emails?, rules?, audience_id?,
 *       scheduled_at? } edit a DRAFT. A launched campaign is changed in the
 *       workflow editor, where pausing and step edits already live.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { countRows, fetchAllRows } from "@/lib/crm/pagination";
import { normalizeRules } from "@/lib/crm/audience-rules";
import { buildSteps, campaignMeta, normalizeEmails } from "@/lib/crm/campaigns";
import { loadCampaignEmails, saveCampaignEmails, templateIdsOf } from "@/lib/crm/campaign-store";
import type { Json } from "@/types/database";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const { id } = await params;
  const supabase = createAdminClient();
  const { data: workflow, error } = await supabase.from("workflows").select("*").eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!workflow) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  const meta = campaignMeta(workflow.trigger_config);
  if (!meta) return NextResponse.json({ error: "This workflow was not built as a campaign" }, { status: 404 });

  const progress = { active: 0, completed: 0, exited: 0, failed: 0, sent: 0, opened: 0, clicked: 0, bounced: 0 };
  let emails;
  try {
    emails = await loadCampaignEmails(supabase, workflow.steps);
    if (workflow.status !== "draft") {
      await Promise.all(
        (["active", "completed", "exited", "failed"] as const).map(async (status) => {
          progress[status] = await countRows(
            `campaign enrollments ${status}`,
            supabase
              .from("workflow_enrollments")
              .select("id", { count: "exact", head: true })
              .eq("workflow_id", id)
              .eq("status", status)
          );
        })
      );
      const sends = await fetchAllRows(
        (from, to) =>
          supabase
            .from("email_sends")
            .select("status, opened_at, clicked_at")
            .eq("workflow_id", id)
            .in("status", ["sent", "bounced"])
            .order("id")
            .range(from, to),
        "campaign email sends"
      );
      for (const s of sends) {
        progress.sent++;
        if (s.opened_at) progress.opened++;
        if (s.clicked_at) progress.clicked++;
        if (s.status === "bounced") progress.bounced++;
      }
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  return NextResponse.json({
    campaign: {
      id: workflow.id,
      name: workflow.name,
      status: workflow.status,
      ...meta,
      // null: the steps were changed in the workflow editor into something
      // this screen cannot show. The screen links there instead of guessing.
      emails,
      updated_at: workflow.updated_at,
    },
    progress,
  });
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const supabase = createAdminClient();

  const { data: workflow } = await supabase.from("workflows").select("*").eq("id", id).maybeSingle();
  if (!workflow) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  const meta = campaignMeta(workflow.trigger_config);
  if (!meta) return NextResponse.json({ error: "This workflow was not built as a campaign" }, { status: 404 });
  if (workflow.status !== "draft") {
    return NextResponse.json(
      { error: `This campaign is ${workflow.status}. Change it in the workflow editor.` },
      { status: 409 }
    );
  }

  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : workflow.name;
  const updates: { name: string; steps?: Json; trigger_config: Json } = {
    name,
    trigger_config: workflow.trigger_config,
  };

  let emails = null;
  if ("emails" in body) {
    try {
      emails = await saveCampaignEmails(supabase, name, normalizeEmails(body.emails), templateIdsOf(workflow.steps));
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 500 });
    }
    updates.steps = buildSteps(emails) as unknown as Json;
  }

  const next = { ...meta };
  if ("rules" in body) next.rules = normalizeRules(body.rules);
  if ("audience_id" in body) next.audience_id = typeof body.audience_id === "string" && body.audience_id ? body.audience_id : null;
  if ("scheduled_at" in body) {
    const ok = typeof body.scheduled_at === "string" && !Number.isNaN(new Date(body.scheduled_at).getTime());
    next.scheduled_at = ok ? new Date(body.scheduled_at).toISOString() : null;
  }
  // Keep whatever else lives on trigger_config; only the campaign block is ours.
  updates.trigger_config = {
    ...((workflow.trigger_config && typeof workflow.trigger_config === "object" && !Array.isArray(workflow.trigger_config)
      ? workflow.trigger_config
      : {}) as Record<string, Json>),
    campaign: next as unknown as Json,
  };

  const { error } = await supabase.from("workflows").update(updates).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ campaign: { id, name, status: workflow.status, ...next, emails } });
}
