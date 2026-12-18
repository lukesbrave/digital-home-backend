/**
 * Audiences: a saved set of rules that resolves to the leads a campaign may
 * email. The rules are plain JSON (stored on crm_audiences.rules and copied
 * onto a campaign when it is built), and `evaluateAudience` is pure so the
 * count on screen and the list that gets enrolled come from the same code.
 *
 * Two things are never a choice: a lead whose email_status is not
 * "subscribed" and a lead carrying a suppress tag are dropped from every
 * audience, and the caller is told how many, so the number shown is the
 * number that can actually be emailed.
 *
 * This file imports nothing, so the screens and the tests can use it as is.
 * The database read lives in audience.ts.
 */

export const ENGAGEMENT_KINDS = ["opened", "clicked", "sent", "not_opened", "not_sent"] as const;
export type EngagementKind = (typeof ENGAGEMENT_KINDS)[number];

export const LEAD_STATUSES = ["new", "engaged", "qualified", "converted", "lost"] as const;

export interface EngagementRule {
  kind: EngagementKind;
  workflow_id: string;
}

export interface AudienceRules {
  /** Lead has at least one of these tags (ignored when empty). */
  tags_any: string[];
  /** Lead has every one of these tags. */
  tags_all: string[];
  /** Lead has none of these tags. */
  tags_none: string[];
  /** Lead status is one of these (ignored when empty). */
  statuses: string[];
  /** Every rule must hold. */
  engagement: EngagementRule[];
  created_after: string | null;
  created_before: string | null;
}

export interface AudienceLead {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  tags: string[];
  status: string;
  email_status: string;
  created_at: string;
}

/** lead ids per workflow, by what happened to the emails that workflow sent them. */
export interface EngagementIndex {
  sent: Map<string, Set<string>>;
  opened: Map<string, Set<string>>;
  clicked: Map<string, Set<string>>;
}

export interface AudienceResult {
  leads: AudienceLead[];
  /** Matched the rules, before the two automatic exclusions. */
  matched: number;
  /** Matched but unsubscribed, bounced or complained. */
  excluded_unsubscribed: number;
  /** Matched and subscribed but carrying a suppress tag. */
  excluded_suppressed: number;
}

export const EMPTY_RULES: AudienceRules = {
  tags_any: [],
  tags_all: [],
  tags_none: [],
  statuses: [],
  engagement: [],
  created_after: null,
  created_before: null,
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function stringList(raw: unknown, max = 50): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const t = v.trim();
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

function isoOrNull(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Coerces anything (a request body, a stored row) into well-formed rules. */
export function normalizeRules(raw: unknown): AudienceRules {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const engagement: EngagementRule[] = [];
  if (Array.isArray(r.engagement)) {
    for (const e of r.engagement) {
      if (!e || typeof e !== "object") continue;
      const { kind, workflow_id } = e as Record<string, unknown>;
      if (!ENGAGEMENT_KINDS.includes(kind as EngagementKind)) continue;
      if (typeof workflow_id !== "string" || !UUID_RE.test(workflow_id)) continue;
      engagement.push({ kind: kind as EngagementKind, workflow_id });
      if (engagement.length >= 10) break;
    }
  }
  return {
    tags_any: stringList(r.tags_any),
    tags_all: stringList(r.tags_all),
    tags_none: stringList(r.tags_none),
    statuses: stringList(r.statuses).filter((s) => (LEAD_STATUSES as readonly string[]).includes(s)),
    engagement,
    created_after: isoOrNull(r.created_after),
    created_before: isoOrNull(r.created_before),
  };
}

/** True when the rules narrow nothing: the audience is every sendable lead. */
export function isEveryone(rules: AudienceRules): boolean {
  return (
    !rules.tags_any.length &&
    !rules.tags_all.length &&
    !rules.tags_none.length &&
    !rules.statuses.length &&
    !rules.engagement.length &&
    !rules.created_after &&
    !rules.created_before
  );
}

function matchesEngagement(leadId: string, rule: EngagementRule, index: EngagementIndex): boolean {
  const has = (m: Map<string, Set<string>>) => m.get(rule.workflow_id)?.has(leadId) === true;
  switch (rule.kind) {
    case "sent":
      return has(index.sent);
    case "opened":
      return has(index.opened);
    case "clicked":
      return has(index.clicked);
    case "not_opened":
      // Was emailed and did not open. Someone never emailed is "not_sent".
      return has(index.sent) && !has(index.opened);
    case "not_sent":
      return !has(index.sent);
  }
}

export function matchesRules(lead: AudienceLead, rules: AudienceRules, index: EngagementIndex): boolean {
  const tags = lead.tags || [];
  if (rules.tags_any.length && !rules.tags_any.some((t) => tags.includes(t))) return false;
  if (!rules.tags_all.every((t) => tags.includes(t))) return false;
  if (rules.tags_none.some((t) => tags.includes(t))) return false;
  if (rules.statuses.length && !rules.statuses.includes(lead.status)) return false;
  if (rules.created_after && lead.created_at < rules.created_after) return false;
  if (rules.created_before && lead.created_at > rules.created_before) return false;
  return rules.engagement.every((rule) => matchesEngagement(lead.id, rule, index));
}

export function evaluateAudience(
  leads: AudienceLead[],
  rules: AudienceRules,
  index: EngagementIndex,
  suppressTags: string[]
): AudienceResult {
  const result: AudienceResult = { leads: [], matched: 0, excluded_unsubscribed: 0, excluded_suppressed: 0 };
  for (const lead of leads) {
    if (!matchesRules(lead, rules, index)) continue;
    result.matched++;
    if (lead.email_status !== "subscribed") {
      result.excluded_unsubscribed++;
      continue;
    }
    if (suppressTags.length && (lead.tags || []).some((t) => suppressTags.includes(t))) {
      result.excluded_suppressed++;
      continue;
    }
    result.leads.push(lead);
  }
  return result;
}

/** A one-line description of the rules for lists and the review step. */
export function describeRules(rules: AudienceRules, workflowNames: Record<string, string> = {}): string {
  if (isEveryone(rules)) return "Every subscribed lead";
  const parts: string[] = [];
  if (rules.tags_any.length) parts.push(`tagged ${rules.tags_any.join(" or ")}`);
  if (rules.tags_all.length) parts.push(`has all of ${rules.tags_all.join(", ")}`);
  if (rules.tags_none.length) parts.push(`not tagged ${rules.tags_none.join(", ")}`);
  if (rules.statuses.length) parts.push(`status ${rules.statuses.join(" or ")}`);
  const verbs: Record<EngagementKind, string> = {
    opened: "opened",
    clicked: "clicked",
    sent: "was sent",
    not_opened: "did not open",
    not_sent: "was never sent",
  };
  for (const e of rules.engagement) {
    parts.push(`${verbs[e.kind]} "${workflowNames[e.workflow_id] || "a deleted email"}"`);
  }
  if (rules.created_after) parts.push(`joined after ${rules.created_after.slice(0, 10)}`);
  if (rules.created_before) parts.push(`joined before ${rules.created_before.slice(0, 10)}`);
  return parts.join(" · ");
}
