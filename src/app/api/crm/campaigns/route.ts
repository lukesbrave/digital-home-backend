/**
 * GET  /api/crm/campaigns — the Email room: every workflow with its numbers,
 *      split into campaigns (sent by hand to an audience) and automations
 *      (started by a trigger), plus the account's sending state.
 * POST /api/crm/campaigns — { name, emails, rules, audience_id?, scheduled_at? }
 *      save a campaign as a DRAFT. Sends nothing; launching is a separate call.
 */
import { NextRequest, NextResponse } from "next/server";
import { adoptBulkOneOffs } from "@/lib/crm/adopt-sends";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { parseSteps } from "@/lib/crm/types";
import { fetchAllRows } from "@/lib/crm/pagination";
import { getCrmSettings } from "@/lib/crm/settings";
import { normalizeRules } from "@/lib/crm/audience-rules";
import { buildSteps, campaignMeta, newCampaignMeta, normalizeEmails } from "@/lib/crm/campaigns";
import { saveCampaignEmails } from "@/lib/crm/campaign-store";
import type { Json } from "@/types/database";

type Stats = { sent: number; opened: number; clicked: number; bounced: number };
const zero = (): Stats => ({ sent: 0, opened: 0, clicked: 0, bounced: 0 });

export async function GET(request: NextRequest) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const supabase = createAdminClient();
  const includeArchived = request.nextUrl.searchParams.get("archived") === "true";

  // Emails sent to many leads one at a time are campaigns too: file them
  // before listing (adopt-sends.ts). A failure here must not hide the list.
  try {
    await adoptBulkOneOffs(supabase);
  } catch (e) {
    console.error("adoptBulkOneOffs", e);
  }

  let query = supabase.from("workflows").select("*").order("updated_at", { ascending: false });
  if (!includeArchived) query = query.neq("status", "archived");
  const { data: workflows, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const settings = await getCrmSettings(supabase);
  const now = Date.now();
  const day = 86_400_000;
  const active = new Map<string, number>();
  const stats = new Map<string, Stats>();
  const lastSent = new Map<string, string>();
  // Distinct people each workflow has reached. workflows.enrolled_count is
  // not used for this: bulk enrolment has under-counted it.
  const reached = new Map<string, Set<string>>();
  const last7 = zero();
  const last30 = zero();
  let usedToday = 0;

  try {
    const [enrollments, sends] = await Promise.all([
      fetchAllRows(
        (from, to) =>
          supabase.from("workflow_enrollments").select("workflow_id").eq("status", "active").order("id").range(from, to),
        "active enrollments"
      ),
      // Real deliveries only. A bounce reached the provider, so it counts as
      // sent and as bounced; simulated, suppressed and failed sends do not.
      fetchAllRows(
        (from, to) =>
          supabase
            .from("email_sends")
            .select("workflow_id, lead_id, status, opened_at, clicked_at, sent_at, created_at")
            .in("status", ["sent", "bounced"])
            .order("id")
            .range(from, to),
        "email sends"
      ),
    ]);
    for (const e of enrollments) active.set(e.workflow_id, (active.get(e.workflow_id) || 0) + 1);

    const startOfUtcDay = new Date().toISOString().slice(0, 10) + "T00:00:00Z";
    for (const s of sends) {
      const when = s.sent_at || s.created_at || "";
      const age = now - new Date(when).getTime();
      const bump = (t: Stats) => {
        t.sent++;
        if (s.opened_at) t.opened++;
        if (s.clicked_at) t.clicked++;
        if (s.status === "bounced") t.bounced++;
      };
      if (age <= 7 * day) bump(last7);
      if (age <= 30 * day) bump(last30);
      if ((s.created_at || "") >= startOfUtcDay) usedToday++;
      if (!s.workflow_id) continue;
      let stat = stats.get(s.workflow_id);
      if (!stat) stats.set(s.workflow_id, (stat = zero()));
      bump(stat);
      let people = reached.get(s.workflow_id);
      if (!people) reached.set(s.workflow_id, (people = new Set()));
      people.add(s.lead_id);
      if (!lastSent.has(s.workflow_id) || when > (lastSent.get(s.workflow_id) as string)) lastSent.set(s.workflow_id, when);
    }
  } catch (e) {
    // A partial tally reads as a real number, so fail the request instead.
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  return NextResponse.json({
    sending: {
      safe_mode: settings.safe_mode,
      budget_enabled: settings.send_budget.enabled,
      daily_limit: settings.send_budget.daily_limit,
      per_tick_limit: settings.send_budget.per_tick_limit,
      used_today: usedToday,
      send_window: settings.send_window,
    },
    totals: { last_7_days: last7, last_30_days: last30 },
    items: (workflows || []).map((w) => {
      const steps = parseSteps(w.steps);
      const meta = campaignMeta(w.trigger_config);
      return {
        id: w.id,
        name: w.name,
        description: w.description,
        status: w.status,
        // Sent by hand to a chosen audience, or started by something a lead does.
        kind: w.trigger_type === "manual" ? "campaign" : "automation",
        // Built on the campaign screen, so it opens there rather than in the editor.
        is_campaign: meta !== null,
        trigger_type: w.trigger_type,
        trigger_config: w.trigger_config,
        step_count: steps.length,
        email_count: steps.filter((s) => s.type === "send_email").length,
        ai: w.ai_brief != null,
        active_enrollments: active.get(w.id) || 0,
        enrolled_count: w.enrolled_count,
        completed_count: w.completed_count,
        stats: stats.get(w.id) || zero(),
        people_reached: reached.get(w.id)?.size || 0,
        last_sent_at: lastSent.get(w.id) || null,
        scheduled_at: meta?.scheduled_at || null,
        launched_at: meta?.launched_at || null,
        audience_count: meta?.audience_count ?? null,
        updated_at: w.updated_at,
      };
    }),
  });
}

export async function POST(request: NextRequest) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const body = await request.json().catch(() => ({}));
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : "Untitled campaign";
  const supabase = createAdminClient();

  let emails;
  try {
    emails = await saveCampaignEmails(supabase, name, normalizeEmails(body.emails), []);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  const scheduled = typeof body.scheduled_at === "string" && !Number.isNaN(new Date(body.scheduled_at).getTime());
  const campaign = {
    ...newCampaignMeta(),
    audience_id: typeof body.audience_id === "string" && body.audience_id ? body.audience_id : null,
    rules: normalizeRules(body.rules),
    scheduled_at: scheduled ? new Date(body.scheduled_at).toISOString() : null,
  };

  const { data, error } = await supabase
    .from("workflows")
    .insert({
      name,
      description: null,
      trigger_type: "manual",
      trigger_config: { campaign } as unknown as Json,
      steps: buildSteps(emails) as unknown as Json,
      allow_reenrollment: false,
      status: "draft",
    })
    .select("id")
    .single();
  if (error || !data) return NextResponse.json({ error: error?.message || "Create failed" }, { status: 500 });
  return NextResponse.json({ campaign: { id: data.id, name, status: "draft", emails, ...campaign } }, { status: 201 });
}
