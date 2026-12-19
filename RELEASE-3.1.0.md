# Starter 3.1.0 — email campaigns, send safety and a publishing employee

Pair backend and frontend `v3.1.0`. Verify both GitHub releases are published
before selecting them; a preparation branch is not a release. The immutable
3.0.x releases remain available.

## What is new

**Email**

- Campaigns and audiences. A campaign is a one-off email, or a short series,
  sent by hand to an audience. An audience is a saved rule (tags, status, join
  date, what a lead did with an earlier email), counted fresh each time.
  Unsubscribed, bounced and complained leads are always left out. Pages:
  `/crm/workflows` (now sorted into Campaigns, Automations, Drafts and
  Audiences) and `/crm/campaigns/new`.
- Fixed times. A wait step can hold until a date and time; an email step can
  carry `send_before` so it is skipped rather than sent late, and
  `once_per_lead` so nobody gets it twice. Moving a fixed-time wait moves the
  people already waiting at it.
- Send guard. Campaign sends and `once_per_lead` steps are checked against
  everything the person has already been sent (same template or same subject)
  and held until 120 minutes after their last email. Change the gap per step
  with `min_gap_minutes`.
- Preflight. `GET /api/crm/workflows/:id/preflight` dry-runs a workflow or
  campaign against real send history and lists anyone who would get a repeat
  or two emails too close together. It sends nothing.
- Reports and link tags. Send reports list clicks per link. Links to the Home's
  own site in CRM emails gain `utm_source=crm&utm_medium=email&utm_campaign=…`.

**Social**

- Instagram collab posts (up to 3 invited accounts), reel cover images, and
  video slides in Instagram carousels, all in the composer at `/social`.

**Agent access**

- A scoped key can now work the social calendar: `content:read` reads accounts
  and posts, `social:write` drafts, edits, uploads media and schedules.
  `leads:read` reads email reports and the preflight. Publishing now, deleting a
  post, the worker tick, connecting accounts, campaigns, launches and workflow
  edits are not granted to minted keys. `/api/home/guide` lists every new route.

**Update notice**

- The dashboard sidebar shows a small "Update available" card when a newer
  starter release is published than the one the Home was built from, with a
  link to the notes and a request the owner can paste to their agent. The Home
  asks GitHub's public release page which release is latest. It sends no key
  and nothing about the owner or the Home, and never downloads or installs
  anything. `HOME_UPDATE_CHECK=off` switches it off. Agents with
  `settings:read` can read the same answer at `GET /api/home/update`. 3.1.0 is
  the first release that carries it, so the first card a member sees will be
  for the release after this one.

## Database

Two additive backend migrations, applied and recorded by the upgrade tools:
`009_crm_audiences.sql` creates one table; `010_social_post_collaborators.sql`
adds one column that is empty by default. The pair now has 21 migration files.
No frontend migration. No new secret or dependency; one optional setting,
`HOME_UPDATE_CHECK`.

## What could clash with a member's own changes

The upgrade never replaces a file the member changed; it lists it for a by-hand
merge. Most likely to be listed: `src/components/sidebar.tsx`, the two
workflow pages under `src/app/crm/workflows/`, `src/app/social/page.tsx`,
`src/lib/crm/engine.ts`, `src/lib/crm/email.ts` and `src/types/database.ts`.

Behaviour that changes without any setting: own-site links in CRM emails gain
source tags (a link that already has a `utm_` parameter is left alone), and a
subject sent one lead at a time to 10 or more leads is filed as a paused
campaign so it has a report. Existing workflows send as before. The send guard
acts only on campaigns and on steps that set `once_per_lead` or
`min_gap_minutes`.

Existing master and env keys keep everything they had. Minted keys gain only
the routes listed above, and only where the owner granted the scope.

## Not in this release

Keyword replies and DMs, the content library, several brands in one Home,
YouTube direct upload, and the traffic-source split on the funnel report.

## Validation

See STARTER-3-STATUS.md for what was run for this candidate and what was not.
