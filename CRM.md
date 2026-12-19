# The CRM

An AI-native CRM built into this backend, replacing GoHighLevel. Humans set
strategy in the dashboard; agents (and the built-in AI composer) do the heavy
lifting through the API.

**Dashboard:** `/crm` (same login as the content dashboard)
**Data:** shared Supabase project — migration `supabase/migrations/002_crm_core.sql`.

---

## Architecture

```
Site forms (www.yourdomain.com)          GHL webhooks / Zapier / agents
        │ /api/newsletter, /api/lead              │
        ▼ (server-side proxy)                     ▼
        POST backend /api/crm/capture  (x-capture-key)
                          │
                 upsert lead → log activity → fire triggers
                          │
                workflow_enrollments (next_run_at)
                          │
        POST /api/crm/tick  ← Cloudflare cron every 5 min (HMAC-signed),
                          │    admin "Run engine now", or any agent
                          ▼
        step executor: send_email · wait · add_tag · remove_tag ·
        set_status · move_stage · update_field · webhook · create_task
                          │
                  Resend (or SAFE MODE: simulated sends)
                          │
        POST /api/crm/webhooks/resend  ← opens/clicks/bounces/complaints
```

- **Safe mode** (default ON, `crm_safe_mode` setting): workflows run fully but
  emails are recorded as `simulated` in `email_sends` instead of sending.
- **Suppression:** any lead whose `email_status` ≠ `subscribed` is never
  emailed. Bounces/complaints (via Resend webhook) and unsubscribes (site
  `/unsubscribe?t=<token>`, List-Unsubscribe one-click) flip it automatically.
- **Send window** (`crm_send_window` setting): optionally hold workflow emails
  to business hours in a timezone.
- **Auto-pipeline** (default ON, `crm_auto_pipeline` setting): every real inbound
  lead opens an opportunity in the first stage (**New**) on capture, and the
  moment it enters an email sequence the deal advances to **Nurturing**
  (forward-only — never drags a later-stage deal back).
  `ensureLeadOpportunity()` in `engine.ts` is the single shared path
  (capture front door + enrollment engine).

## Tables (migration 002)

`leads` (extended: phone, company, custom jsonb, email_status,
unsubscribe_token, last_activity_at) · `lead_activities` (timeline) ·
`crm_custom_fields` · `crm_tags` · `pipelines` / `pipeline_stages` /
`opportunities` · `workflows` / `workflow_enrollments` · `email_templates` ·
`email_sends` (extended) / `email_events` · `crm_tasks` · `appointments`.
Settings live in `backend_settings` under `crm_*` keys.

## API (for agents)

Auth: `x-api-key` + HMAC headers (`x-timestamp`, `x-signature` over
`METHOD:pathname:timestamp:body` with `API_SECRET_KEY`) — same scheme as the
content API. **Sign the pathname only — never include the query string**
(`GET /api/crm/leads?q=x` signs `GET:/api/crm/leads:<ts>:`). The capture endpoint alternatively accepts the simpler
`x-capture-key` header (value = `crm_capture_key` setting) for webhook senders.

### Capture lifecycle and critical events

Application/request tags must be distinct from tags that prove payment or
activation. A safe generic model is:

- application: `offer-example-applied`, `offer-example-vip-requested`
- paid: `offer-example-paid`, `offer-example-vip`

Trigger confirmation or fulfillment on the dedicated `-paid` tag, never on a
generic interest/application tag. `upsertLead()` unions tags and only fires
`tag_added` for new tags, so replaying the same provider event will not
re-enroll a non-reenrolling workflow.

Payments, memberships and entitlement webhooks must not use a direct database
fallback when this endpoint is unavailable or rejects authentication. Return a
non-2xx response so the provider retries. The frontend starter implements this
with `captureLeadServerSide(payload, {allowFallback:false})`; see its
`CRM_CAPTURE.md`. Keep the provider event/session/payment ID and provider time
in `custom` so a replay produces stable state.

| Endpoint | What it does |
|---|---|
| `POST /api/crm/capture` | Trusted lead intake: upsert by email, activities, triggers. Body: `{email, name?, phone?, company?, source?, page?, form?, message?, tags?, interested_offers?, custom?, workflow_id?}`. `interested_offers` accepts UUIDs only. Honeypot: include a `website` field to get silently dropped. Public website forms must pass through the frontend `/api/leads` allowlist rather than exposing this trusted payload surface. |
| `GET/POST /api/crm/leads`, `GET/PATCH/DELETE /api/crm/leads/:id` | CRUD + search (`?q=&status=&tag=&page=`). PATCH diffs fire tag/status triggers. DELETE is the GDPR hard-delete. |
| `POST /api/crm/leads/:id/notes` · `POST /api/crm/leads/:id/enroll` | Timeline note · enroll into a workflow. |
| `POST /api/crm/leads/import` | Bulk upsert (≤500 rows/call). `fire_triggers` defaults FALSE so imports don't get welcome emails. |
| `GET/POST/PATCH/DELETE /api/crm/tags` · `/api/crm/fields` | Tag registry + custom field definitions. |
| `GET/POST/PATCH /api/crm/pipelines` · `POST/PATCH/DELETE /api/crm/pipelines/stages` | Pipelines + stages. |
| `GET/POST /api/crm/opportunities` · `PATCH/DELETE /api/crm/opportunities/:id` | Board data; PATCH moves stage (fires trigger) or sets won/lost (won → lead converted). |
| `GET/POST /api/crm/workflows` · `GET/PATCH/DELETE /api/crm/workflows/:id` | Workflow CRUD; PATCH `{status:"active"}` validates steps; DELETE archives + exits enrollees. |
| `POST /api/crm/workflows/:id/enroll` | Bulk enroll `{lead_ids:[…]}` or `{filter:{tag,status}}`. |
| `GET/POST /api/crm/templates` · `GET/PATCH/DELETE /api/crm/templates/:id` · `POST …/:id/test` | Email templates (markdown + merge tags); GET returns rendered preview; test send. |
| `POST /api/crm/ai/draft-sequence` | **The composer.** `{brief, num_emails?, offer_slug?, trigger_type?}` → Claude drafts the full sequence grounded in `brand_context` + `offers`, creates templates + a DRAFT workflow. `create:false` returns JSON only. |
| `POST /api/crm/ai/rewrite-email` | `{template_id?, subject?, body_md?, instruction}` → brand-voice revision (applies to template unless `apply:false`). |
| `GET/POST /api/crm/tasks` · `PATCH/DELETE /api/crm/tasks/:id` | Tasks for humans/agents. |
| `POST /api/crm/tick` | Run the engine over due enrollments. Idempotent. |
| `GET /api/crm/dashboard` | Overview counts + recent activity. |
| `POST /api/crm/webhooks/resend` | Resend event webhook (svix-verified via `RESEND_WEBHOOK_SECRET`). |
| `POST /api/crm/funnel/ingest` | Funnel analytics intake (batched events → `funnel_events`). Auth: `x-funnel-secret` header = `crm_funnel_secret` setting. Body: `{funnel?, events:[{session_id, event_type, event_data?, page_url?, referrer?}]}`. |
| `GET /api/crm/funnel` | Drop-off stats (`?funnel=my-funnel&days=30`, `days=0` = all time): distinct sessions per step, opt-ins, CTA clicks, daily volume. |

### Workflow steps (JSON on `workflows.steps`)

```json
[
  {"id":"w1","type":"wait","config":{"days":2,"hours":0,"minutes":0}},
  {"id":"e1","type":"send_email","config":{"template_id":"<uuid>"}},
  {"id":"e2","type":"send_email","config":{"subject":"…","body_md":"…"}},
  {"id":"t1","type":"add_tag","config":{"tag":"nurtured"}},
  {"id":"s1","type":"set_status","config":{"status":"engaged"}},
  {"id":"m1","type":"move_stage","config":{"stage_id":"<uuid>"}},
  {"id":"f1","type":"update_field","config":{"key":"custom.warmth","value":"hot"}},
  {"id":"h1","type":"webhook","config":{"url":"https://…"}},
  {"id":"k1","type":"create_task","config":{"title":"Call {{first_name}}","due_in_days":1}}
]
```

Triggers (`trigger_type` + `trigger_config`): `manual`,
`lead_created {source?}`, `form_submitted {form?}`, `tag_added {tag?}`,
`status_changed {status?}`, `stage_changed {stage_id?}` — blank config matches any.

Merge tags in subjects/bodies: `{{first_name|there}}`, `{{last_name}}`,
`{{full_name}}`, `{{email}}`, `{{phone}}`, `{{company}}`, `{{custom.<key>}}`,
`{{unsubscribe_url}}`. A markdown paragraph containing only a link renders as a
button. Unsubscribe footer is appended automatically — don't write your own.

## Funnel analytics (any funnel → /crm/funnel)

Any funnel site can stream anonymous funnel events into the CRM: the funnel
client beacons to its own `/api/track`, which forwards server-to-server to
`POST /api/crm/funnel/ingest` with `x-funnel-secret`. Events (`start`, `view`
per screen, `complete` = opt-in, `cta_click`) are deduped client-side per
session, so distinct sessions per `screen_index` = the drop-off table shown at
**`/crm/funnel`**. Leads captured at the funnel's email gate can carry
`custom.funnel_session_id`, tying each CRM lead to its `funnel_events` session.

### Wiring a funnel

1. **Seed the ingest secret** (any random hex; keeps existing if already set):
   ```sql
   insert into backend_settings (key, value)
   values ('crm_funnel_secret', to_jsonb('<openssl rand -hex 24>'::text))
   on conflict (key) do nothing;
   ```
2. **Deploy this worker:** `npm run deploy`.
3. **Funnel worker secrets:** give your funnel the same secret
   (`FUNNEL_ANALYTICS_SECRET` = the `crm_funnel_secret` value) and a capture
   key (`CRM_CAPTURE_KEY` = the `crm_capture_key` setting).
4. **Smoke:** open the funnel in a fresh tab → a `start` row lands in
   `funnel_events` and `/crm/funnel` shows the session; submit the email gate
   with a test address → the lead appears in `/crm/leads` with the funnel's
   form tag and answers under custom fields.

## Email timing: fixed times, cutoffs and once per person

Three optional settings on workflow steps make a sequence safe to run around a
date, such as a webinar or a launch. A workflow that uses none of them behaves
exactly as before.

```json
[
  {"id":"w1","type":"wait","config":{"until":"2027-03-10T09:00:00Z"}},
  {"id":"e1","type":"send_email","config":{"template_id":"<uuid>","once_per_lead":true,"send_before":"2027-03-11T00:00:00Z"}}
]
```

- `wait { until }` holds everyone until a fixed moment. Someone who joins after
  it has passed carries straight on.
- `send_email { send_before }` skips the email once that moment has passed, so
  a late joiner never gets "one hour to go" a day late.
- `send_email { once_per_lead }` never sends a person an email they already have.

The step editor at `/crm/workflows/<id>` has fields for all three.

### Moving a scheduled email

`PATCH /api/crm/workflows/:id` with `steps` compares the old and new steps. For
each fixed-time wait whose `until` changed (same position, same number of
steps), the people already waiting at the next step move to the new time, or to
now if it has passed. The response lists what moved:
`rescheduled: [{ step, run_at, enrollments }]`. Nobody moves when steps were
added or removed, or when the wait is relative. To skip a step mid-sequence set
its `send_before` in the past; deleting it shifts every later step for the
people already inside.

### Send guard: no repeats, no pile-ups

Rules in `src/lib/crm/send-guard.ts`, applied by the engine to every campaign
send and every `once_per_lead` step:

- **Same email** means the same template or the same subject (case and spacing
  ignored, either A/B subject), checked against everything the person has been
  sent by any workflow, campaign or one-off. A copy of a template is caught.
- **Spacing**: the send waits until at least `min_gap_minutes` after the
  person's last email (default 120; set 0 on the step to turn it off). It is
  held, not dropped. If `send_before` passes while it is held, it is skipped.
  Workflows listed in `send_budget.exempt_workflow_ids` skip the spacing rule.
- A failed history lookup retries. It never counts as "not sent".

**Preflight**: `GET /api/crm/workflows/:id/preflight` runs the same rules
forward against real send history and sends nothing. It covers everyone
actively enrolled, or `?lead_ids=a,b` as if enrolled now, or `?audience=1` for a
campaign before launch. It returns per-step send and skip counts with first and
last send time, and `problems`: anyone who would get a repeat or two emails
inside the gap. Run it before activating, resuming, back-filling or launching.
`ok: false` means stop.

## Campaigns and audiences

The Email page (`/crm/workflows`) sorts workflows into **Campaigns** (sent by
hand to an audience), **Automations** (any other trigger), **Drafts** and
**Audiences**, above today's sending state. Needs migration
`009_crm_audiences.sql` for saved audiences; until it is applied the audience
routes answer `ready: false` and rules still work unsaved inside a campaign.

- **Audience** = rules, not a list (`src/lib/crm/audience-rules.ts`): tags any /
  all / none, lead status, join dates, and what a lead did with an earlier
  workflow's emails (`opened`, `clicked`, `sent`, `not_opened`, `not_sent`).
  Unsubscribed, bounced, complained and suppress-tagged leads are always
  dropped, and the preview says how many. `POST /api/crm/audiences/preview`
  counts without saving.
- **Campaign** = a manual workflow whose `trigger_config.campaign` holds
  `{audience_id, rules, scheduled_at, launched_at, audience_count}` and whose
  steps are `send_email` (template) and `wait` only. Built at
  `/crm/campaigns/new`; a draft reopens there, a launched one opens as a
  report. `POST /api/crm/campaigns` and `PATCH /api/crm/campaigns/:id` save a
  draft and send nothing. `POST /api/crm/campaigns/preview` renders the email;
  with `send_to` it sends one real test email.
- **Launch** (`POST /api/crm/campaigns/:id/launch`) activates the workflow and
  enrols the audience 50 leads per call behind a cursor; the screen loops until
  `done`. Repeating it is safe. A scheduled campaign enrols with the send time
  as each person's run time. Sending is the ordinary engine tick: safe mode,
  budget, window, suppression and the send guard all apply.

## Email reports and link source tags

- Every link in a CRM email that points at your own site (the
  `DIGITAL_HOME_URL` domain and its subdomains) gets
  `utm_source=crm&utm_medium=email&utm_campaign=<slug of the subject>`, unless
  it already carries a `utm_` parameter. Unsubscribe and `/api/` links, other
  sites and `mailto:` are left alone (`src/lib/crm/email-links.ts`). This
  applies to every CRM email from 3.1.0 on.
- `GET /api/crm/sends?workflow_id=<uuid>` reports a workflow or campaign:
  delivered, bounced, opens (and opens within 60 seconds of delivery, usually
  automatic), clicks, clicks per link with unique leads, unsubscribe clicks,
  complaints and a daily breakdown. `?subject=<exact subject>` does the same
  for an email sent outside a workflow; `?days=30` lists those subjects.
- `GET /api/crm/sends/:id` lists every open and click with the link clicked.
- A subject sent outside a workflow to 10 or more leads (one
  `POST /api/crm/leads/:id/email` each) is filed as a paused campaign the next
  time the Email page is read, so it shows in the list with its report
  (`src/lib/crm/adopt-sends.ts`). Nothing is sent or enrolled by this.

## Go-live checklist

1. **Migration:** run `supabase/migrations/002_crm_core.sql` against the
   Supabase project.
2. **Deploy both workers** (`npm run deploy` here; OpenNext build+deploy in the
   frontend repo).
3. **Site worker secret:** `wrangler secret put CRM_CAPTURE_KEY --name <your-frontend-worker>`
   (value = `crm_capture_key` in backend_settings / site `.env.local`).
4. **Scheduler:** the Cloudflare cron in `wrangler.jsonc` runs the tick every
   5 minutes once this worker is deployed (needs the `API_SECRET_KEY` secret).
5. **Real sending (when ready):**
   - Create a Resend account, verify your sending domain (SPF + DKIM records),
     then `wrangler secret put RESEND_API_KEY --name digital-home-backend`.
   - Add the Resend webhook → `https://<backend>/api/crm/webhooks/resend`,
     then `wrangler secret put RESEND_WEBHOOK_SECRET --name digital-home-backend`.
   - Flip off safe mode in `/crm/settings` once a test send looks right.
6. **GHL migration:** export contacts → CSV import at `/crm/leads`
   (leave "fire triggers" OFF). During transition, point a GHL workflow
   webhook at `POST /api/crm/capture` with header `x-capture-key` so new GHL
   leads mirror into the CRM. Appointments booked in the GHL calendar can be
   posted to the capture endpoint too (they land on the lead timeline).

## Conventions for this repo

- Engine code: `src/lib/crm/*` (pure logic is import-safe outside Next).
- New tables must be added to `src/types/database.ts` **in both repos** (keep
  byte-identical) or Cloudflare builds fail.
- AI calls follow the house pattern (`claude-sonnet-4-6`, `ANTHROPIC_API_KEY`),
  log to `agent_logs` as `email_agent`.
