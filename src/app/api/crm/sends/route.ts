/**
 * GET /api/crm/sends — emails sent outside a workflow (one-off lead emails),
 * grouped by subject.
 *
 *   ?days=30&min=1               list each one-off subject with its send,
 *                                delivered, bounced, opened and clicked counts
 *                                and first/last send (default 30 days, max 365;
 *                                min = fewest sends to list, default 1)
 *   ?subject=<exact subject>     one report for that email: delivery, opens,
 *                                clicks per link, unsubscribes and complaints
 *   ?workflow_id=<uuid>          the same report over every send of a workflow
 *                                or campaign (all time)
 *
 * A message sent to many leads one at a time (for example a promo
 * to 1,500 people) has no workflow or campaign record; its
 * subject is what ties the sends together. The subject is matched exactly as
 * sent, after merge tags, so a personalised subject reports per variation.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/crm/pagination";
import { buildSendReport, type ReportEvent, type ReportSend } from "@/lib/crm/send-report";

const IN_BATCH = 150;

function windowStart(daysParam: string | null): string {
  const days = Math.min(Math.max(Number(daysParam) || 30, 1), 365);
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

export async function GET(request: NextRequest) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const search = request.nextUrl.searchParams;
  const subject = search.get("subject")?.trim() || "";
  const workflowId = search.get("workflow_id")?.trim() || "";
  const since = windowStart(search.get("days"));
  const supabase = createAdminClient();

  try {
    if (!subject && !workflowId) {
      const rows = await fetchAllRows(
        (from, to) =>
          supabase
            .from("email_sends")
            .select("id, subject, status, sent_at, opened_at, clicked_at")
            .is("workflow_id", null)
            .gte("created_at", since)
            .order("id")
            .range(from, to),
        "one-off sends"
      );
      type Row = { sends: number; delivered: number; bounced: number; opened: number; clicked: number; first_sent_at: string | null; last_sent_at: string | null };
      const bySubject = new Map<string, Row>();
      for (const r of rows) {
        const key = r.subject || "(no subject)";
        const row = bySubject.get(key) || { sends: 0, delivered: 0, bounced: 0, opened: 0, clicked: 0, first_sent_at: null, last_sent_at: null };
        row.sends++;
        if (r.status === "sent") row.delivered++;
        if (r.status === "bounced") row.bounced++;
        if (r.opened_at) row.opened++;
        if (r.clicked_at) row.clicked++;
        if (r.sent_at && (!row.first_sent_at || r.sent_at < row.first_sent_at)) row.first_sent_at = r.sent_at;
        if (r.sent_at && (!row.last_sent_at || r.sent_at > row.last_sent_at)) row.last_sent_at = r.sent_at;
        bySubject.set(key, row);
      }
      // ?min= hides personal one-offs: the Email page asks for min=10.
      const min = Math.max(Number(search.get("min")) || 1, 1);
      const subjects = [...bySubject.entries()]
        .filter(([, r]) => r.sends >= min)
        .map(([s, r]) => ({ subject: s, ...r }))
        .sort((a, b) => b.sends - a.sends || (b.last_sent_at || "").localeCompare(a.last_sent_at || ""));
      return NextResponse.json({ since, subjects });
    }

    const sends = await fetchAllRows<ReportSend>(
      (from, to) => {
        const q = supabase.from("email_sends").select("id, lead_id, status, sent_at, opened_at, clicked_at");
        // ?workflow_id= reports every send of a workflow (a campaign); otherwise
        // the one-off sends with this subject inside the window.
        const scoped = workflowId ? q.eq("workflow_id", workflowId) : q.is("workflow_id", null).eq("subject", subject).gte("created_at", since);
        return scoped.order("id").range(from, to);
      },
      "one-off sends for subject"
    );
    if (sends.length === 0) {
      return NextResponse.json({ error: workflowId ? "That workflow has sent nothing" : "No one-off sends with that subject in the window" }, { status: 404 });
    }

    // Only click and complaint events: clicks carry the link. Opens come from
    // opened_at on the send itself.
    const ids = sends.map((s) => s.id);
    const events: ReportEvent[] = [];
    for (let i = 0; i < ids.length; i += IN_BATCH) {
      const batch = ids.slice(i, i + IN_BATCH);
      const rows = await fetchAllRows<ReportEvent>(
        (from, to) =>
          supabase
            .from("email_events")
            .select("send_id, event_type, event_data, created_at")
            .in("send_id", batch)
            .in("event_type", ["clicked", "complained"])
            .order("id")
            .range(from, to),
        "one-off send events"
      );
      events.push(...rows);
    }

    return NextResponse.json({ subject: subject || null, workflow_id: workflowId || null, since, report: buildSendReport(sends, events) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Report failed" }, { status: 500 });
  }
}
