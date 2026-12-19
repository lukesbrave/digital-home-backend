/**
 * POST /api/crm/audiences/preview — { rules } → who these rules reach right now.
 *
 * Reads only. Returns the sendable count, how many matched but were dropped
 * (unsubscribed or bounced; suppress-tagged), and a few names to sanity-check.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { resolveAudience } from "@/lib/crm/audience";

const SAMPLE = 8;

export async function POST(request: NextRequest) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const body = await request.json().catch(() => ({}));
  const supabase = createAdminClient();
  try {
    const result = await resolveAudience(supabase, body.rules);
    // Spread the sample across the list so it is not just the oldest ids.
    const stride = Math.max(1, Math.floor(result.leads.length / SAMPLE));
    const sample = result.leads
      .filter((_, i) => i % stride === 0)
      .slice(0, SAMPLE)
      .map((l) => ({ id: l.id, email: l.email, first_name: l.first_name, last_name: l.last_name }));
    return NextResponse.json({
      count: result.leads.length,
      matched: result.matched,
      excluded_unsubscribed: result.excluded_unsubscribed,
      excluded_suppressed: result.excluded_suppressed,
      sample,
    });
  } catch (e) {
    // A partial count reads as a real number, so fail the request instead.
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
