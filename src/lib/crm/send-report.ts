/**
 * A report for one email sent outside a workflow: a one-off send to many
 * leads, such as a promo that went out
 * as 1,500 separate lead emails with no workflow or campaign record. Every
 * recipient's send shares a subject, so the subject is what ties them together.
 *
 * Pure: the route fetches rows, this tallies them.
 */

export type ReportSend = {
  id: string;
  lead_id: string;
  status: string;
  sent_at: string | null;
  opened_at: string | null;
  clicked_at: string | null;
};

export type ReportEvent = {
  send_id: string;
  event_type: string;
  event_data: unknown;
  created_at: string;
};

export type LinkStat = { link: string; clicks: number; unique_leads: number };

export type SendReport = {
  sends: number;
  delivered: number;
  bounced: number;
  other_status: Record<string, number>;
  opened: number;
  open_rate: number;
  /** Opens within 60 seconds of delivery: usually a mail client or scanner opening it automatically. */
  opened_within_60s: number;
  clicked: number;
  click_rate: number;
  /** Recipients who clicked the unsubscribe link (counted apart from interest). */
  unsubscribe_clicks: number;
  complained: number;
  first_sent_at: string | null;
  last_sent_at: string | null;
  links: LinkStat[];
  daily: { date: string; sent: number; opened: number; clicked: number }[];
};

/** The URL a click event recorded (Resend's event_data.click.link). */
export function clickedLink(eventData: unknown): string | null {
  const link = (eventData as { click?: { link?: unknown } } | null)?.click?.link;
  return typeof link === "string" && link ? link : null;
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);
const ms = (iso: string) => new Date(iso).getTime();

export function buildSendReport(sends: ReportSend[], events: ReportEvent[]): SendReport {
  const sendById = new Map(sends.map((s) => [s.id, s]));
  const otherStatus: Record<string, number> = {};
  let delivered = 0;
  let bounced = 0;
  let opened = 0;
  let openedFast = 0;
  let clicked = 0;
  let first: string | null = null;
  let last: string | null = null;
  const daily = new Map<string, { sent: number; opened: number; clicked: number }>();
  const day = (iso: string) => {
    const key = iso.slice(0, 10);
    let row = daily.get(key);
    if (!row) daily.set(key, (row = { sent: 0, opened: 0, clicked: 0 }));
    return row;
  };

  for (const s of sends) {
    if (s.status === "sent") delivered++;
    else if (s.status === "bounced") bounced++;
    else otherStatus[s.status] = (otherStatus[s.status] || 0) + 1;
    if (s.sent_at) {
      if (!first || s.sent_at < first) first = s.sent_at;
      if (!last || s.sent_at > last) last = s.sent_at;
      day(s.sent_at).sent++;
    }
    if (s.opened_at) {
      opened++;
      day(s.opened_at).opened++;
      if (s.sent_at && ms(s.opened_at) - ms(s.sent_at) < 60_000) openedFast++;
    }
    if (s.clicked_at) {
      clicked++;
      day(s.clicked_at).clicked++;
    }
  }

  const links = new Map<string, { clicks: number; leads: Set<string> }>();
  const unsubscribers = new Set<string>();
  const complainers = new Set<string>();
  for (const e of events) {
    const send = sendById.get(e.send_id);
    if (!send) continue;
    if (e.event_type === "complained") complainers.add(send.lead_id);
    if (e.event_type !== "clicked") continue;
    const link = clickedLink(e.event_data);
    if (!link) continue;
    if (/unsubscribe/i.test(link)) {
      unsubscribers.add(send.lead_id);
      continue;
    }
    let row = links.get(link);
    if (!row) links.set(link, (row = { clicks: 0, leads: new Set() }));
    row.clicks++;
    row.leads.add(send.lead_id);
  }

  // Bounced mail was never delivered, so rates are over all attempted sends:
  // the same base the workflow reports use.
  const total = sends.length;
  return {
    sends: total,
    delivered,
    bounced,
    other_status: otherStatus,
    opened,
    open_rate: pct(opened, total),
    opened_within_60s: openedFast,
    clicked,
    click_rate: pct(clicked, total),
    unsubscribe_clicks: unsubscribers.size,
    complained: complainers.size,
    first_sent_at: first,
    last_sent_at: last,
    links: [...links.entries()]
      .map(([link, r]) => ({ link, clicks: r.clicks, unique_leads: r.leads.size }))
      .sort((a, b) => b.unique_leads - a.unique_leads || b.clicks - a.clicks || a.link.localeCompare(b.link)),
    daily: [...daily.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, r]) => ({ date, ...r })),
  };
}

/**
 * Plain text from a rendered CRM email: the body without the footer, one
 * paragraph per block, links kept as markdown, the recipient's first name
 * turned back into {{first_name}}. Used to save an email that only exists as
 * sent HTML as a template.
 */
export function htmlEmailToText(html: string, firstName?: string | null): string {
  let body = html
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<span[^>]*display:none[^>]*>[\s\S]*?<\/span>/gi, "");
  // The footer (sender address, unsubscribe) is added again on every send.
  const footer = body.search(/<div style="margin-top:40px;padding-top:20px;border-top/);
  if (footer > 0) body = body.slice(0, footer);
  return body
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, text: string) => `[${text.replace(/<[^>]+>/g, "")}](${href.replace(/&amp;/g, "&")})`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h[1-6]|li|blockquote|div)>/gi, "\n\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&#8217;/g, "\u2019")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    // The sample went to one person: put the merge tag back for their name.
    .replace(firstName ? new RegExp(`\\b${firstName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g") : /$^/, "{{first_name}}");
}
