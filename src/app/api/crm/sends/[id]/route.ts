/**
 * GET /api/crm/sends/[id] — one email exactly as it went to the lead:
 * the post-merge-tag subject and stored body_html, plus delivery/open/click
 * state (every open and click, with the links clicked) and which workflow
 * step produced it. Fetched on demand so lead
 * pages don't drag full email bodies around.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { clickedLink } from "@/lib/crm/send-report";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const { id } = await context.params;
  const supabase = createAdminClient();
  const { data: send, error } = await supabase
    .from("email_sends")
    .select(
      "id, lead_id, email_address, subject, body_html, status, step_number, variant, workflow_id, sent_at, opened_at, clicked_at, error_message, created_at"
    )
    .eq("id", id)
    .single();
  if (error || !send) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let workflowName: string | null = null;
  if (send.workflow_id) {
    const { data: wf } = await supabase
      .from("workflows")
      .select("name")
      .eq("id", send.workflow_id)
      .maybeSingle();
    workflowName = wf?.name || null;
  }

  // Every open and click Resend reported, not only the first: which links were
  // hit and how often (email_events keeps the clicked URL in event_data.click).
  const { data: events } = await supabase
    .from("email_events")
    .select("event_type, event_data, created_at")
    .eq("send_id", id)
    .in("event_type", ["opened", "clicked"])
    .order("created_at", { ascending: true })
    .limit(500);
  const clicks = (events || [])
    .filter((e) => e.event_type === "clicked")
    .map((e) => ({ link: clickedLink(e.event_data), at: e.created_at }));
  const openCount = (events || []).filter((e) => e.event_type === "opened").length;

  return NextResponse.json({
    send: { ...send, workflow_name: workflowName, open_count: openCount, click_count: clicks.length, clicks },
  });
}
