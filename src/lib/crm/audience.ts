/**
 * Resolves audience rules against the database. The rules themselves, and the
 * pure evaluation, live in audience-rules.ts.
 */
import type { AdminClient } from "./types";
import { fetchAllRows } from "./pagination";
import { getCrmSettings } from "./settings";
import {
  evaluateAudience,
  normalizeRules,
  type AudienceLead,
  type AudienceResult,
  type EngagementIndex,
} from "./audience-rules";

const emptyIndex = (): EngagementIndex => ({ sent: new Map(), opened: new Map(), clicked: new Map() });

function add(map: Map<string, Set<string>>, workflowId: string, leadId: string) {
  let set = map.get(workflowId);
  if (!set) map.set(workflowId, (set = new Set()));
  set.add(leadId);
}

/**
 * Reads every lead and the sends of the workflows the rules mention, then
 * evaluates. Leads come back ordered by id, which is what lets a launch page
 * through the same audience with a cursor.
 */
export async function resolveAudience(supabase: AdminClient, rawRules: unknown): Promise<AudienceResult> {
  const rules = normalizeRules(rawRules);
  const settings = await getCrmSettings(supabase);

  const leads = await fetchAllRows<AudienceLead>(
    (from, to) =>
      supabase
        .from("leads")
        .select("id, email, first_name, last_name, tags, status, email_status, created_at")
        .order("id")
        .range(from, to),
    "audience leads"
  );

  const index = emptyIndex();
  const workflowIds = [...new Set(rules.engagement.map((e) => e.workflow_id))];
  if (workflowIds.length) {
    // Real deliveries only: a simulated or suppressed send was never in an
    // inbox, so it cannot count as "was sent" or "did not open".
    const sends = await fetchAllRows(
      (from, to) =>
        supabase
          .from("email_sends")
          .select("lead_id, workflow_id, opened_at, clicked_at")
          .in("workflow_id", workflowIds)
          .in("status", ["sent", "bounced"])
          .order("id")
          .range(from, to),
      "audience email sends"
    );
    for (const s of sends) {
      if (!s.workflow_id) continue;
      add(index.sent, s.workflow_id, s.lead_id);
      if (s.opened_at) add(index.opened, s.workflow_id, s.lead_id);
      if (s.clicked_at) add(index.clicked, s.workflow_id, s.lead_id);
    }
  }

  return evaluateAudience(leads, rules, index, settings.send_budget.suppress_tags || []);
}
