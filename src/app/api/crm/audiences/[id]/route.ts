/**
 * PATCH  /api/crm/audiences/[id] — { name?, description?, rules? }
 * DELETE /api/crm/audiences/[id] — remove the saved rules. Campaigns already
 *        built from it keep their own copy of the rules, so nothing breaks.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateSessionOrApiKey, unauthorizedResponse } from "@/lib/api/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { normalizeRules } from "@/lib/crm/audience-rules";
import { resolveAudience } from "@/lib/crm/audience";
import type { Json } from "@/types/database";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const supabase = createAdminClient();

  const updates: {
    name?: string;
    description?: string | null;
    rules?: Json;
    last_count?: number | null;
    last_counted_at?: string | null;
  } = {};
  if (typeof body.name === "string" && body.name.trim()) updates.name = body.name.trim();
  if ("description" in body) {
    updates.description = typeof body.description === "string" && body.description.trim() ? body.description.trim() : null;
  }
  if ("rules" in body) {
    const rules = normalizeRules(body.rules);
    updates.rules = rules as unknown as Json;
    try {
      updates.last_count = (await resolveAudience(supabase, rules)).leads.length;
      updates.last_counted_at = new Date().toISOString();
    } catch {
      // Keep the rules even when the recount fails; the list shows the old count.
    }
  }
  if (!Object.keys(updates).length) return NextResponse.json({ error: "Nothing to change" }, { status: 400 });

  const { data, error } = await supabase.from("crm_audiences").update(updates).eq("id", id).select("*").maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Audience not found" }, { status: 404 });
  return NextResponse.json({ audience: { ...data, rules: normalizeRules(data.rules) } });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const { id } = await params;
  const supabase = createAdminClient();
  const { error } = await supabase.from("crm_audiences").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ deleted: true });
}
