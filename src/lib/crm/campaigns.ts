/**
 * Campaigns: a one-off send (or a short sequence) to an audience.
 *
 * A campaign is not a new kind of object. It is a manual workflow whose
 * trigger_config carries `campaign` (the audience rules and the schedule), and
 * whose steps are send_email and wait only. The engine, budget, send window,
 * suppression and breaker treat it like any other workflow; the campaign
 * screens are a simpler way to build and launch one. Anything a campaign
 * screen cannot express is still editable in the workflow editor.
 *
 * Pure: no database access here, so the routes and the tests share it.
 */
import { EMPTY_RULES, normalizeRules, type AudienceRules } from "./audience-rules";

export interface CampaignEmail {
  /** Set once the email has been saved as a template. */
  template_id: string | null;
  subject: string;
  preheader: string;
  body_md: string;
  /** Days to wait after the previous email. Ignored on the first. */
  wait_days: number;
}

export interface CampaignMeta {
  audience_id: string | null;
  rules: AudienceRules;
  /** ISO time the first email may go; null means as soon as it is launched. */
  scheduled_at: string | null;
  launched_at: string | null;
  /** Sendable leads when it was launched. */
  audience_count: number | null;
  /** Set when one-off sends were saved as this campaign afterwards (campaigns/adopt). */
  adopted_subject?: string | null;
}

interface Step {
  id: string;
  type: string;
  config: Record<string, unknown>;
}

export const MAX_CAMPAIGN_EMAILS = 6;

export function emptyEmail(): CampaignEmail {
  return { template_id: null, subject: "", preheader: "", body_md: "", wait_days: 2 };
}

/** The campaign block on a workflow's trigger_config, or null for any other workflow. */
export function campaignMeta(triggerConfig: unknown): CampaignMeta | null {
  const cfg = (triggerConfig && typeof triggerConfig === "object" ? triggerConfig : {}) as Record<string, unknown>;
  const raw = cfg.campaign;
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  const iso = (v: unknown) => (typeof v === "string" && !Number.isNaN(new Date(v).getTime()) ? v : null);
  return {
    audience_id: typeof c.audience_id === "string" ? c.audience_id : null,
    rules: normalizeRules(c.rules),
    scheduled_at: iso(c.scheduled_at),
    launched_at: iso(c.launched_at),
    audience_count: typeof c.audience_count === "number" ? c.audience_count : null,
    adopted_subject: typeof c.adopted_subject === "string" ? c.adopted_subject : null,
  };
}

export function newCampaignMeta(): CampaignMeta {
  return { audience_id: null, rules: { ...EMPTY_RULES }, scheduled_at: null, launched_at: null, audience_count: null };
}

/** Coerces a request body's emails; drops nothing, so validation can name the gap. */
export function normalizeEmails(raw: unknown): CampaignEmail[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_CAMPAIGN_EMAILS).map((e) => {
    const r = (e && typeof e === "object" ? e : {}) as Record<string, unknown>;
    const wait = Math.round(Number(r.wait_days));
    return {
      template_id: typeof r.template_id === "string" && r.template_id ? r.template_id : null,
      subject: typeof r.subject === "string" ? r.subject.trim() : "",
      preheader: typeof r.preheader === "string" ? r.preheader.trim() : "",
      body_md: typeof r.body_md === "string" ? r.body_md : "",
      wait_days: Number.isFinite(wait) ? Math.min(Math.max(wait, 1), 60) : 2,
    };
  });
}

/** What stops this campaign going out, in the owner's words; null when it can. */
export function launchProblem(emails: CampaignEmail[]): string | null {
  if (!emails.length) return "Write at least one email first";
  for (let i = 0; i < emails.length; i++) {
    if (!emails[i].subject) return `Email ${i + 1} needs a subject line`;
    if (!emails[i].body_md.trim()) return `Email ${i + 1} has no body`;
  }
  return null;
}

/** send_email, then (wait, send_email) for each follow-up. Every email must have a template. */
export function buildSteps(emails: CampaignEmail[]): Step[] {
  const steps: Step[] = [];
  emails.forEach((email, i) => {
    if (i > 0) steps.push({ id: `w${i + 1}`, type: "wait", config: { days: email.wait_days, hours: 0, minutes: 0 } });
    steps.push({ id: `e${i + 1}`, type: "send_email", config: { template_id: email.template_id } });
  });
  return steps;
}

/**
 * The emails a workflow's steps describe, or null when the steps hold
 * something the campaign screen cannot show (a tag step, an inline email, a
 * wait in hours). The caller sends those to the workflow editor instead.
 */
export function emailsFromSteps(
  rawSteps: unknown,
  templates: Record<string, { subject: string; preheader: string | null; body_md: string }>
): CampaignEmail[] | null {
  const steps = (Array.isArray(rawSteps) ? rawSteps : []) as Step[];
  const emails: CampaignEmail[] = [];
  let pendingWait: number | null = null;
  for (const step of steps) {
    const cfg = step?.config || {};
    if (step?.type === "wait") {
      if (pendingWait !== null || !emails.length) return null;
      if (Number(cfg.hours) || Number(cfg.minutes) || !Number(cfg.days)) return null;
      pendingWait = Number(cfg.days);
    } else if (step?.type === "send_email") {
      const id = typeof cfg.template_id === "string" ? cfg.template_id : "";
      const tpl = templates[id];
      if (!tpl) return null;
      if (emails.length && pendingWait === null) return null;
      emails.push({
        template_id: id,
        subject: tpl.subject,
        preheader: tpl.preheader || "",
        body_md: tpl.body_md,
        wait_days: pendingWait ?? 2,
      });
      pendingWait = null;
    } else {
      return null;
    }
  }
  return pendingWait === null ? emails : null;
}

/** Days the daily send budget needs for `emails` emails to `audience` people. */
export function daysToSend(audience: number, dailyLimit: number): number {
  if (audience <= 0 || dailyLimit <= 0) return 0;
  return Math.ceil(audience / dailyLimit);
}
