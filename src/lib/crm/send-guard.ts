/**
 * Send guard: the rules that stop one person getting the same email twice, or
 * several emails on top of each other. The engine applies them on every send,
 * and the preflight route runs the same rules forward in time (simulate) so a
 * sequence can be checked against what people have ACTUALLY received before
 * it is activated, back-filled or resumed.
 *
 * Why (learned from a real double send): once_per_lead matched only the template
 * id. Moving a campaign to a new send time saved its email again as a second,
 * word-for-word identical template, so the check looked for the wrong copy and
 * 60 people got the same email twice. Three hours later the next email went
 * out, and three late sign-ups got two emails in the same minute.
 *
 * The rules:
 *  1. Identity. An email is "the same" if it is the same template OR has the
 *     same subject (normalised; either A/B subject). Copies of a template, and
 *     sends made outside workflows, are caught by the subject.
 *  2. Spacing. A marketing send waits until at least `min_gap_minutes` after
 *     the person's last email (default 120 for sequences and campaigns). It is
 *     deferred, not dropped, and a deferred email whose send_before passes is
 *     skipped as late — so catch-ups never stack.
 *  3. Unknown is not "not sent": a failed history lookup throws and retries.
 *
 * Pure: no database access, so the engine, the preflight route and the tests
 * share it.
 */
import { sendExpired, waitRelease } from "./step-timing.ts";

/** Default spacing for sequence and campaign sends, in minutes. */
export const DEFAULT_MIN_GAP_MINUTES = 120;

/** A past email to one person, as far as the guard cares. */
export type PriorSend = { at: string; subject: string | null; template_id: string | null };

/** Lower-cased, trimmed, inner whitespace collapsed: "Hi  There " == "hi there". */
export function normalizeSubject(subject: string | null | undefined): string {
  return String(subject ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** What identifies one email: its template and every subject it can go out with. */
export type MessageIdentity = { template_id: string | null; subjects: string[] };

export function identityOf(templateId: string | null, subjects: (string | null | undefined)[]): MessageIdentity {
  const set = new Set(subjects.map(normalizeSubject).filter(Boolean));
  return { template_id: templateId, subjects: [...set] };
}

/** True when this person already has this email (same template or same subject). */
export function alreadyReceived(identity: MessageIdentity, prior: PriorSend[]): boolean {
  return prior.some(
    (p) =>
      (identity.template_id && p.template_id === identity.template_id) ||
      (p.subject && identity.subjects.includes(normalizeSubject(p.subject)))
  );
}

/**
 * The gap rule for one send step. Explicit `min_gap_minutes` wins (0 turns it
 * off); otherwise sequences (once_per_lead) and campaigns get the default and
 * everything else (one-off transactional mail) none.
 */
export function minGapMinutes(cfg: Record<string, unknown>, isCampaign: boolean): number {
  const raw = cfg.min_gap_minutes;
  if (raw !== undefined && raw !== null && raw !== "") {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return Math.min(n, 7 * 24 * 60);
  }
  return cfg.once_per_lead || isCampaign ? DEFAULT_MIN_GAP_MINUTES : 0;
}

/** The earliest moment the gap rule allows, or null when it allows `now`. */
export function spacingRelease(lastSentAt: string | null, gapMinutes: number, now: Date): Date | null {
  if (!lastSentAt || gapMinutes <= 0) return null;
  const last = new Date(lastSentAt);
  if (Number.isNaN(last.getTime())) return null;
  const release = new Date(last.getTime() + gapMinutes * 60_000);
  return release.getTime() > now.getTime() ? release : null;
}

export function latestSend(prior: PriorSend[]): string | null {
  let best: string | null = null;
  for (const p of prior) if (!best || p.at > best) best = p.at;
  return best;
}

/** Validation for the guard fields; null when fine. */
export function guardProblem(type: string, cfg: Record<string, unknown>): string | null {
  if (type !== "send_email") return null;
  const raw = cfg.min_gap_minutes;
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return "send_email: min_gap_minutes must be 0 or more";
  return null;
}

// ── Simulation ───────────────────────────────────────────────────────────────

export type SimStep = { id: string; type: string; config: Record<string, unknown> };
export type SimEvent = {
  step: number; // 1-based, like email_sends.step_number
  step_id: string;
  outcome: "send" | "skip_duplicate" | "skip_expired" | "stop";
  at: string;
  subject: string | null;
  deferred_for_gap?: boolean;
  /** The spacing this send was held to (its own min_gap_minutes or the default). */
  gap_minutes?: number;
};

/**
 * Walk an enrollment forward through the steps with the engine's rules and the
 * person's real history: when each email would go, and which would be skipped
 * and why. Ignores the send window and the daily budget (they only delay).
 * Non-email steps (tags, status...) pass straight through.
 */
export function simulate(opts: {
  steps: SimStep[];
  fromStep: number; // 0-based index the enrollment will execute next
  at: Date; // when that step is due
  now: Date;
  prior: PriorSend[];
  templates: Record<string, { subject: string; subject_b?: string | null }>;
  isCampaign: boolean;
}): SimEvent[] {
  const events: SimEvent[] = [];
  const prior = [...opts.prior];
  let t = new Date(Math.max(opts.at.getTime(), opts.now.getTime()));
  for (let i = opts.fromStep; i < opts.steps.length; i++) {
    const step = opts.steps[i];
    const cfg = step.config || {};
    if (step.type === "wait") {
      const release = waitRelease(cfg, t);
      if (release) t = release;
      continue;
    }
    if (step.type !== "send_email") continue;

    const tplId = typeof cfg.template_id === "string" ? cfg.template_id : null;
    const tpl = tplId ? opts.templates[tplId] : undefined;
    const subject = tpl?.subject ?? (typeof cfg.subject === "string" ? cfg.subject : null);
    const base = { step: i + 1, step_id: step.id, subject };
    if (sendExpired(cfg, t)) {
      events.push({ ...base, outcome: "skip_expired", at: t.toISOString() });
      continue;
    }
    if (cfg.once_per_lead || opts.isCampaign) {
      const identity = identityOf(tplId, [subject, tpl?.subject_b]);
      if (alreadyReceived(identity, prior)) {
        events.push({ ...base, outcome: "skip_duplicate", at: t.toISOString() });
        continue;
      }
    }
    const gap = minGapMinutes(cfg, opts.isCampaign);
    const release = spacingRelease(latestSend(prior), gap, t);
    let deferred = false;
    if (release) {
      t = release;
      deferred = true;
      // The engine re-checks the cutoff when the deferred step comes round.
      if (sendExpired(cfg, t)) {
        events.push({ ...base, outcome: "skip_expired", at: t.toISOString(), deferred_for_gap: true });
        continue;
      }
    }
    events.push({ ...base, outcome: "send", at: t.toISOString(), gap_minutes: gap, ...(deferred ? { deferred_for_gap: true } : {}) });
    prior.push({ at: t.toISOString(), subject, template_id: tplId });
  }
  return events;
}

/**
 * Problems a simulated timeline must never have; empty when watertight. A send
 * may land closer than the default only when its step deliberately sets a
 * smaller min_gap_minutes (e.g. "we're live" an hour after "1 hour to go").
 */
export function timelineProblems(events: SimEvent[], prior: PriorSend[], gapFloorMinutes = DEFAULT_MIN_GAP_MINUTES): string[] {
  const problems: string[] = [];
  const sends = events.filter((e) => e.outcome === "send");
  const seen = new Set(prior.map((p) => normalizeSubject(p.subject)).filter(Boolean));
  let last = latestSend(prior);
  for (const e of sends) {
    const key = normalizeSubject(e.subject);
    if (key && seen.has(key)) problems.push(`step ${e.step} repeats "${e.subject}"`);
    if (key) seen.add(key);
    const floor = e.gap_minutes !== undefined ? Math.min(e.gap_minutes, gapFloorMinutes) : gapFloorMinutes;
    if (last && new Date(e.at).getTime() - new Date(last).getTime() < floor * 60_000) {
      problems.push(`step ${e.step} lands within ${floor} min of the previous email`);
    }
    last = e.at;
  }
  return problems;
}
