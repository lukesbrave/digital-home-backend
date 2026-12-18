/**
 * Timing rules for workflow steps that are tied to the calendar rather than
 * to when a lead joined: event sequences (a live call on a fixed date), where
 * "wait 2 days" is wrong for anyone who signs up late.
 *
 *   wait       { until: ISO }        hold until that moment; if it has already
 *                                    passed, carry straight on (no delay).
 *   send_email { send_before: ISO }  skip this email (advance without sending)
 *                                    once that moment has passed — e.g. "1 hour
 *                                    to go" must not reach someone who joined
 *                                    after the call started.
 *   send_email { once_per_lead: true } skip when this lead has already been
 *                                    sent the same template by ANY workflow or
 *                                    campaign — so backfilling a sequence, or a
 *                                    lead who arrives by two routes, never gets
 *                                    a double.
 *
 *   Moving a wait's `until` (the workflow PATCH route) also moves everyone who
 *   has already passed that wait and is parked in front of the next step: their
 *   own run time was stamped when they passed it, so without this they would
 *   still go at the old time (movedWaits below).
 *
 * Pure: no database access, so the engine and the tests share it.
 */

function parseTime(v: unknown): Date | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Minimum pause for a relative wait (matches the engine's old behaviour). */
const MIN_WAIT_MS = 60_000;

/**
 * When a wait step should release the enrollment, or null to continue now.
 * A fixed `until` wins over days/hours/minutes.
 */
export function waitRelease(cfg: Record<string, unknown>, now: Date): Date | null {
  const until = parseTime(cfg.until);
  if (cfg.until !== undefined && cfg.until !== null && cfg.until !== "") {
    // An unreadable date must not silently send everything early.
    if (!until) throw new Error(`wait: "until" is not a valid date (${String(cfg.until)})`);
    return until.getTime() > now.getTime() ? until : null;
  }
  const ms =
    Number(cfg.days || 0) * 86_400_000 + Number(cfg.hours || 0) * 3_600_000 + Number(cfg.minutes || 0) * 60_000;
  return new Date(now.getTime() + Math.max(ms, MIN_WAIT_MS));
}

/** True when a send_email step's `send_before` has passed, so it is skipped. */
export function sendExpired(cfg: Record<string, unknown>, now: Date): boolean {
  if (cfg.send_before === undefined || cfg.send_before === null || cfg.send_before === "") return false;
  const before = parseTime(cfg.send_before);
  if (!before) throw new Error(`send_email: "send_before" is not a valid date (${String(cfg.send_before)})`);
  return now.getTime() >= before.getTime();
}

/** Send statuses that count as "this lead already has it" for once_per_lead. */
export const ALREADY_SENT_STATUSES = ["pending", "sent", "bounced", "simulated"] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A template id safe to put in a query filter. */
export function isTemplateId(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

/** Validation for the timing fields; null when fine. Used by the workflow PATCH route. */
export function timingProblem(type: string, cfg: Record<string, unknown>): string | null {
  if (type === "wait" && cfg.until !== undefined && cfg.until !== null && cfg.until !== "" && !parseTime(cfg.until)) {
    return 'wait: "until" must be a date and time';
  }
  if (type === "send_email") {
    if (cfg.send_before !== undefined && cfg.send_before !== null && cfg.send_before !== "" && !parseTime(cfg.send_before)) {
      return 'send_email: "send_before" must be a date and time';
    }
    if (cfg.once_per_lead && !isTemplateId(cfg.template_id)) return "send_email: once_per_lead needs a saved template";
  }
  return null;
}

type StepLike = { type?: string; config?: Record<string, unknown> | null };

/** One wait whose fixed time changed: who to move, and to when. */
export type MovedWait = {
  /** Index of the step people are parked at (the step right after the wait). */
  parkedStep: number;
  /** When those people should now run: the new time, or now if it has passed. */
  runAt: Date;
};

/**
 * Which fixed-time waits changed between two versions of a workflow's steps.
 *
 * Only a wait that stays a fixed-time wait at the same position counts, and only
 * when the list has the same length: if steps were added or removed the indexes
 * no longer line up with where people are parked, so nobody is moved.
 */
export function movedWaits(before: StepLike[], after: StepLike[], now: Date): MovedWait[] {
  if (before.length !== after.length) return [];
  const moved: MovedWait[] = [];
  for (let i = 0; i < after.length - 1; i++) {
    if (before[i]?.type !== "wait" || after[i]?.type !== "wait") continue;
    const was = parseTime(before[i].config?.until);
    const is = parseTime(after[i].config?.until);
    if (!was || !is || was.getTime() === is.getTime()) continue;
    moved.push({ parkedStep: i + 1, runAt: is.getTime() > now.getTime() ? is : now });
  }
  return moved;
}
