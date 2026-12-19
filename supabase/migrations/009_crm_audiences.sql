-- Saved audiences for email campaigns (see CRM.md, "Campaigns and audiences").
--
-- Before this, the only way to say "everyone who opened the launch invite, minus
-- the people who bought" was a hand-written query and a list of lead ids. An
-- audience is that sentence saved as rules: tags to include and exclude, lead
-- status, what a lead did with an earlier workflow's emails, and join dates.
-- The rules are evaluated in src/lib/crm/audience-rules.ts each time they are
-- counted or launched, so an audience is always current, never a stale list.
--
-- One new table. Nothing existing is altered: workflows, enrollments,
-- templates and sends keep their shape, and a campaign is an ordinary manual
-- workflow whose trigger_config carries the rules it was launched with.
--
-- last_count is a convenience for the list screen (the count the last time
-- someone looked), not a source of truth.

create table if not exists public.crm_audiences (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (length(name) between 1 and 200),
  description     text,
  rules           jsonb not null default '{}'::jsonb check (jsonb_typeof(rules) = 'object'),
  last_count      integer check (last_count is null or last_count >= 0),
  last_counted_at timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.crm_audiences is
  'Saved audience rules for email campaigns. Evaluated on read; unsubscribed, bounced and suppress-tagged leads are always excluded by the code, not by the rules.';
comment on column public.crm_audiences.rules is
  '{tags_any, tags_all, tags_none, statuses, engagement:[{kind, workflow_id}], created_after, created_before}';

-- update_updated_at() comes from 001_backend_core.sql.
drop trigger if exists crm_audiences_updated_at on public.crm_audiences;
create trigger crm_audiences_updated_at
  before update on public.crm_audiences
  for each row execute function update_updated_at();

-- Service-role only, the same posture as productions and home_events: the
-- routes read and write with the service key; nothing reads this from a browser.
alter table public.crm_audiences enable row level security;
revoke all on public.crm_audiences from anon, authenticated;
grant all on public.crm_audiences to service_role;
