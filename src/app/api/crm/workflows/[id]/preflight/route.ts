/**
 * GET /api/crm/workflows/[id]/preflight — dry run of what this workflow will
 * send, person by person, against what each person has ACTUALLY received.
 * Sends nothing and changes nothing.
 *
 * Who is checked:
 *   default        everyone with an active enrollment, from where they are now
 *   ?lead_ids=a,b  these people as if enrolled now (before a back-fill)
 *   ?audience=1    a campaign's audience as if launched now (before launch)
 *
 * The answer is per step (how many get it, how many are skipped as duplicates
 * or as late, first and last send time) plus `problems`: anyone who would get
 * an email they already have, or two emails closer than the minimum gap. It
 * also lists other workflows that have the same people scheduled. Run it
 * before activating, resuming, back-filling or launching; `ok: false` means
 * do not go ahead. Rules: src/lib/crm/send-guard.ts (the engine uses the same).
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/crm/pagination";
import { resolveAudience } from "@/lib/crm/audience";
import { campaignMeta } from "@/lib/crm/campaigns";
import { ALREADY_SENT_STATUSES } from "@/lib/crm/step-timing";
import { simulate, timelineProblems, type PriorSend, type SimEvent, type SimStep } from "@/lib/crm/send-guard";

const IN_BATCH = 150;
const MAX_PEOPLE = 3000;
const MAX_PROBLEMS = 200;

function batches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

type Start = { lead_id: string; from_step: number; at: string };

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const { id } = await params;
  const url = new URL(request.url);
  const supabase = createAdminClient();
  const now = new Date();

  const { data: workflow } = await supabase.from("workflows").select("*").eq("id", id).maybeSingle();
  if (!workflow) return NextResponse.json({ error: "Workflow not found" }, { status: 404 });
  const steps = (Array.isArray(workflow.steps) ? workflow.steps : []) as unknown as SimStep[];
  const isCampaign = Boolean((workflow.trigger_config as Record<string, unknown> | null)?.campaign);

  // Who, and from where.
  let mode: "enrolled" | "lead_ids" | "audience" = "enrolled";
  let starts: Start[] = [];
  const leadIdsParam = url.searchParams.get("lead_ids");
  try {
    if (leadIdsParam) {
      mode = "lead_ids";
      starts = leadIdsParam.split(",").map((s) => s.trim()).filter(Boolean).slice(0, MAX_PEOPLE)
        .map((lead_id) => ({ lead_id, from_step: 0, at: now.toISOString() }));
    } else if (url.searchParams.get("audience") === "1") {
      mode = "audience";
      const meta = campaignMeta(workflow.trigger_config);
      if (!meta) return NextResponse.json({ error: "audience=1 is for campaigns" }, { status: 400 });
      const audience = await resolveAudience(supabase, meta.rules);
      const at = meta.scheduled_at && new Date(meta.scheduled_at) > now ? meta.scheduled_at : now.toISOString();
      starts = audience.leads.slice(0, MAX_PEOPLE).map((l) => ({ lead_id: l.id, from_step: 0, at }));
    } else {
      const rows = await fetchAllRows<{ lead_id: string; current_step: number; next_run_at: string | null }>(
        (from, to) =>
          supabase.from("workflow_enrollments").select("lead_id, current_step, next_run_at").eq("workflow_id", id)
            .eq("status", "active").order("id").range(from, to),
        "enrollments"
      );
      starts = rows.slice(0, MAX_PEOPLE).map((r) => ({ lead_id: r.lead_id, from_step: r.current_step, at: r.next_run_at || now.toISOString() }));
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  // Templates the steps use.
  const templateIds = steps.map((s) => s.config?.template_id).filter((t): t is string => typeof t === "string");
  const templates: Record<string, { subject: string; subject_b?: string | null }> = {};
  if (templateIds.length) {
    const { data, error } = await supabase.from("email_templates").select("id, subject, subject_b").in("id", templateIds);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    for (const t of data || []) templates[t.id] = { subject: t.subject, subject_b: (t as { subject_b?: string | null }).subject_b ?? null };
  }

  // Every person's real history, and what other workflows have them queued for.
  const leadIds = [...new Set(starts.map((s) => s.lead_id))];
  const history = new Map<string, PriorSend[]>();
  const elsewhere = new Map<string, { workflow_id: string; next_run_at: string | null }[]>();
  try {
    for (const batch of batches(leadIds, IN_BATCH)) {
      const sends = await fetchAllRows<{ lead_id: string; subject: string | null; email_template_id: string | null; template_id: string | null; sent_at: string | null; created_at: string }>(
        (from, to) =>
          supabase.from("email_sends").select("lead_id, subject, email_template_id, template_id, sent_at, created_at")
            .in("lead_id", batch).in("status", [...ALREADY_SENT_STATUSES]).order("id").range(from, to),
        "email_sends"
      );
      for (const s of sends) {
        const list = history.get(s.lead_id) || [];
        list.push({ at: String(s.sent_at || s.created_at), subject: s.subject, template_id: s.email_template_id || s.template_id || null });
        history.set(s.lead_id, list);
      }
      const others = await fetchAllRows<{ lead_id: string; workflow_id: string; next_run_at: string | null }>(
        (from, to) =>
          supabase.from("workflow_enrollments").select("lead_id, workflow_id, next_run_at").in("lead_id", batch)
            .eq("status", "active").neq("workflow_id", id).order("id").range(from, to),
        "other enrollments"
      );
      for (const o of others) {
        const list = elsewhere.get(o.lead_id) || [];
        list.push({ workflow_id: o.workflow_id, next_run_at: o.next_run_at });
        elsewhere.set(o.lead_id, list);
      }
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }

  // Run everyone forward.
  type StepTally = { step: number; step_id: string; subject: string | null; send: number; skip_duplicate: number; skip_expired: number; deferred_for_gap: number; first_at: string | null; last_at: string | null };
  const tally = new Map<string, StepTally>();
  const problems: { lead_id: string; problem: string }[] = [];
  const otherWorkflows = new Map<string, number>();
  for (const start of starts) {
    const prior = history.get(start.lead_id) || [];
    let events: SimEvent[];
    try {
      events = simulate({ steps, fromStep: start.from_step, at: new Date(start.at), now, prior, templates, isCampaign });
    } catch (e) {
      problems.push({ lead_id: start.lead_id, problem: (e as Error).message });
      continue;
    }
    for (const e of events) {
      const t = tally.get(e.step_id) || { step: e.step, step_id: e.step_id, subject: e.subject, send: 0, skip_duplicate: 0, skip_expired: 0, deferred_for_gap: 0, first_at: null, last_at: null };
      if (e.outcome === "send") {
        t.send++;
        if (!t.first_at || e.at < t.first_at) t.first_at = e.at;
        if (!t.last_at || e.at > t.last_at) t.last_at = e.at;
      } else if (e.outcome === "skip_duplicate") t.skip_duplicate++;
      else if (e.outcome === "skip_expired") t.skip_expired++;
      if (e.deferred_for_gap) t.deferred_for_gap++;
      tally.set(e.step_id, t);
    }
    for (const p of timelineProblems(events, prior)) {
      if (problems.length < MAX_PROBLEMS) problems.push({ lead_id: start.lead_id, problem: p });
    }
    for (const o of elsewhere.get(start.lead_id) || []) otherWorkflows.set(o.workflow_id, (otherWorkflows.get(o.workflow_id) || 0) + 1);
  }

  let otherNames: Record<string, string> = {};
  if (otherWorkflows.size) {
    const { data } = await supabase.from("workflows").select("id, name").in("id", [...otherWorkflows.keys()]);
    otherNames = Object.fromEntries((data || []).map((w) => [w.id, w.name]));
  }

  return NextResponse.json({
    ok: problems.length === 0,
    workflow: { id: workflow.id, name: workflow.name, status: workflow.status, is_campaign: isCampaign },
    mode,
    people: starts.length,
    truncated: starts.length >= MAX_PEOPLE,
    checked_at: now.toISOString(),
    steps: [...tally.values()].sort((a, b) => a.step - b.step),
    problems,
    also_scheduled_in: [...otherWorkflows.entries()].map(([workflow_id, people]) => ({ workflow_id, name: otherNames[workflow_id] || null, people })),
    note: "Times ignore the send window and daily budget, which can only delay. Problems must be empty before going ahead.",
  });
}
