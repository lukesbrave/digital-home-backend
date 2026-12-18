/**
 * Source tags on CRM email links.
 *
 * Email clients rarely send a referrer, so a click from one of our emails
 * lands on our own pages as "direct". One sign-up page logged 119 of its
 * 132 sessions as direct while a promo email was the main thing pointing at
 * it. Tagging the link is the only reliable way
 * to know the visit came from email.
 *
 * Every link in a CRM email that points at our own site gets
 *   utm_source=crm&utm_medium=email&utm_campaign=<slug of the subject>
 * unless it already carries any utm_ parameter (a hand-tagged link wins).
 * Links to other sites, mailto links and the unsubscribe link are left alone.
 *
 * Pure and deterministic: the same email always renders the same bytes, so a
 * retried send carries an identical payload.
 */

/** "Hey {{first_name}}, the opportunity of a lifetime!" -> "hey-the-opportunity-of-a-lifetime" */
export function campaignSlug(subjectTemplate: string): string {
  const slug = subjectTemplate
    .replace(/\{\{[^}]*\}\}/g, " ")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || "email";
}

/** "https://www.example.com" -> "example.com"; null when unset or unparseable. */
export function siteDomain(siteUrl: string | null | undefined): string | null {
  if (!siteUrl) return null;
  try {
    return new URL(siteUrl).hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

function isOwnHost(host: string, domain: string): boolean {
  const h = host.toLowerCase();
  return h === domain || h.endsWith(`.${domain}`);
}

const unescapeAttr = (value: string) => value.replace(/&amp;/g, "&");
const escapeAttr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** Add the source tags to one URL, or return it unchanged when it should not be tagged. */
export function tagLink(href: string, domain: string, campaign: string): string {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return href;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return href;
  if (!isOwnHost(url.hostname, domain)) return href;
  // Never touch the unsubscribe link or API endpoints (tracking, one-click actions).
  if (/unsubscribe/i.test(href) || url.pathname.startsWith("/api/")) return href;
  for (const key of url.searchParams.keys()) {
    if (key.toLowerCase().startsWith("utm_")) return href;
  }
  url.searchParams.set("utm_source", "crm");
  url.searchParams.set("utm_medium", "email");
  url.searchParams.set("utm_campaign", campaign);
  return url.toString();
}

/** Tag every own-site href="..." in a rendered email. */
export function tagEmailLinks(html: string, opts: { domain: string | null; campaign: string }): string {
  const { domain, campaign } = opts;
  if (!domain) return html;
  return html.replace(/href="([^"]*)"/g, (match, raw: string) => {
    const href = unescapeAttr(raw);
    const tagged = tagLink(href, domain, campaign);
    return tagged === href ? match : `href="${escapeAttr(tagged)}"`;
  });
}
