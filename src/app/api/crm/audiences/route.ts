/**
 * GET  /api/crm/audiences — saved audiences, newest first
 * POST /api/crm/audiences — { name, description?, rules } save one
 *
 * An audience is rules, not a list: see src/lib/crm/audience-rules.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { normalizeRules } from "@/lib/crm/audience-rules";
import { resolveAudience } from "@/lib/crm/audience";
import type { Json } from "@/types/database";

/** The table arrives with migration 20261110010000; until then, say so plainly. */
function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "42P01" || error.code === "PGRST205" || /crm_audiences/.test(error.message || "");
}

const NOT_READY = "Saved audiences need the crm_audiences table (migration 20261110010000). Rules still work unsaved.";

export async function GET(request: NextRequest) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const supabase = createAdminClient();
  const { data, error } = await supabase.from("crm_audiences").select("*").order("updated_at", { ascending: false });
  if (isMissingTable(error)) return NextResponse.json({ audiences: [], ready: false, note: NOT_READY });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({
    audiences: (data || []).map((a) => ({ ...a, rules: normalizeRules(a.rules) })),
    ready: true,
  });
}

export async function POST(request: NextRequest) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const body = await request.json().catch(() => ({}));
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });

  const supabase = createAdminClient();
  const rules = normalizeRules(body.rules);
  let count: number | null = null;
  try {
    count = (await resolveAudience(supabase, rules)).leads.length;
  } catch {
    // The count is a convenience on the list; saving the rules must not hinge on it.
  }

  const { data, error } = await supabase
    .from("crm_audiences")
    .insert({
      name,
      description: typeof body.description === "string" && body.description.trim() ? body.description.trim() : null,
      rules: rules as unknown as Json,
      last_count: count,
      last_counted_at: count === null ? null : new Date().toISOString(),
    })
    .select("*")
    .single();
  if (isMissingTable(error)) return NextResponse.json({ error: NOT_READY }, { status: 503 });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ audience: { ...data, rules } }, { status: 201 });
}
