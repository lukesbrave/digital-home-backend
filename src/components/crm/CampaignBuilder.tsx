'use client';

/**
 * The campaign screen: one page, top to bottom, for sending an email (or a
 * short sequence) to an audience. Who gets it, what they get, when it goes,
 * then a review rail that stays in view and holds the only button that sends.
 *
 * A campaign is saved as a draft workflow (POST/PATCH /api/crm/campaigns), so
 * nothing here emails anyone until Launch is confirmed. Launching enrols the
 * audience in batches and the normal engine does the sending, inside the daily
 * budget and the send window.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { EMPTY_RULES, describeRules, type AudienceRules } from '@/lib/crm/audience-rules';
import { MAX_CAMPAIGN_EMAILS, daysToSend, emptyEmail, launchProblem, type CampaignEmail } from '@/lib/crm/campaigns';
import {
  api,
  Field,
  fmtDate,
  GhostBtn,
  Loading,
  Modal,
  PrimaryBtn,
  Select,
  TextInput,
  useToast,
} from '@/components/crm/kit';
import { AudienceBuilder, type AudiencePreview, type TagOption, type WorkflowOption } from '@/components/crm/AudienceBuilder';

type Sending = {
  safe_mode: boolean;
  budget_enabled: boolean;
  daily_limit: number;
  per_tick_limit: number;
  used_today: number;
  send_window: { enabled: boolean; start_hour: number; end_hour: number; timezone: string; days: number[] };
};

type Overview = {
  sending: Sending;
  items: { id: string; name: string; stats: { sent: number } }[];
};

type SavedAudience = { id: string; name: string; rules: AudienceRules; last_count: number | null };

type Campaign = {
  id: string;
  name: string;
  status: 'draft' | 'active' | 'paused' | 'archived';
  audience_id: string | null;
  rules: AudienceRules;
  scheduled_at: string | null;
  launched_at: string | null;
  audience_count: number | null;
  adopted_subject?: string | null;
  emails: CampaignEmail[] | null;
};

type LinkStat = { link: string; clicks: number; unique_leads: number };

type Progress = {
  active: number;
  completed: number;
  exited: number;
  failed: number;
  sent: number;
  opened: number;
  clicked: number;
  bounced: number;
};

const MERGE_TAGS = ['{{first_name|there}}', '{{full_name}}', '{{company}}'];

/** datetime-local wants local wall time; the API wants ISO. */
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—';
}

function Section({ n, title, hint, children }: { n: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="mb-12">
      <div className="flex items-baseline gap-3 mb-4">
        <span className="text-xs font-semibold text-black bg-white rounded-full w-5 h-5 inline-flex items-center justify-center shrink-0 translate-y-[-1px]">
          {n}
        </span>
        <h2 className="text-base font-semibold text-white">{title}</h2>
        {hint && <p className="text-[13px] text-zinc-600">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function EmailCard({
  email,
  index,
  total,
  onChange,
  onRemove,
  onError,
}: {
  email: CampaignEmail;
  index: number;
  total: number;
  onChange: (patch: Partial<CampaignEmail>) => void;
  onRemove: () => void;
  onError: (m: string) => void;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const insert = (tag: string) => {
    const el = bodyRef.current;
    const at = el ? el.selectionStart : email.body_md.length;
    onChange({ body_md: email.body_md.slice(0, at) + tag + email.body_md.slice(el ? el.selectionEnd : at) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + tag.length, at + tag.length);
    });
  };

  // Re-render the preview a beat after typing stops, only while it is showing.
  const key = `${email.subject}\u0000${email.preheader}\u0000${email.body_md}`;
  useEffect(() => {
    if (!showPreview) return;
    const timer = setTimeout(async () => {
      try {
        const res = await api<{ html: string }>('/api/crm/campaigns/preview', {
          method: 'POST',
          body: JSON.stringify({ subject: email.subject, preheader: email.preheader, body_md: email.body_md }),
        });
        setHtml(res.html);
      } catch (e) {
        onError(e instanceof Error ? e.message : 'Preview failed');
      }
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, showPreview]);

  return (
    <div>
      {index > 0 && (
        <div className="flex items-center gap-2 py-4 pl-5 text-[13px] text-zinc-500">
          <span className="text-zinc-700">│</span>
          <span>then wait</span>
          <TextInput
            type="number"
            min={1}
            max={60}
            value={email.wait_days}
            onChange={(e) => onChange({ wait_days: Math.min(60, Math.max(1, Number(e.target.value) || 1)) })}
            className="!w-16 !py-1 !text-[13px] text-center"
          />
          <span>{email.wait_days === 1 ? 'day' : 'days'}, and send</span>
        </div>
      )}
      <div className="border border-minimal-border rounded-lg">
        <div className="flex items-center justify-between px-5 py-3 border-b border-minimal-border">
          <p className="text-[13px] font-semibold text-white">{total > 1 ? `Email ${index + 1}` : 'The email'}</p>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setShowPreview((v) => !v)}
              className="text-[13px] text-minimal-muted hover:text-white"
            >
              {showPreview ? 'Hide preview' : 'Preview'}
            </button>
            {total > 1 && (
              <button type="button" onClick={onRemove} className="text-[13px] text-zinc-600 hover:text-red-400">
                Remove
              </button>
            )}
          </div>
        </div>
        <div className={`grid ${showPreview ? 'grid-cols-2' : 'grid-cols-1'} gap-0`}>
          <div className="p-5 flex flex-col gap-4">
            <Field label="Subject line">
              <TextInput
                value={email.subject}
                onChange={(e) => onChange({ subject: e.target.value })}
                placeholder="What they see in the inbox"
              />
            </Field>
            <Field label="Preview text" hint="The grey line after the subject. Optional.">
              <TextInput value={email.preheader} onChange={(e) => onChange({ preheader: e.target.value })} />
            </Field>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[13px] font-medium text-zinc-300">Body</span>
                <span className="flex items-center gap-1.5">
                  {MERGE_TAGS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => insert(t)}
                      title={`Insert ${t}`}
                      className="text-[11px] font-mono text-zinc-500 border border-minimal-border rounded px-1.5 py-0.5 hover:text-white hover:border-zinc-500"
                    >
                      {t.replace(/[{}]/g, '').split('|')[0]}
                    </button>
                  ))}
                </span>
              </div>
              <textarea
                ref={bodyRef}
                rows={showPreview ? 18 : 12}
                value={email.body_md}
                onChange={(e) => onChange({ body_md: e.target.value })}
                placeholder={'Hey {{first_name|there}},\n\nWrite it like you would write to one person.\n\n[A link on its own line becomes a button](https://…)'}
                className="w-full bg-minimal-row border border-minimal-border rounded-lg px-3 py-2 text-[13px] font-mono leading-relaxed text-white placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none transition-colors"
              />
              <p className="text-xs text-zinc-600 mt-1">
                Markdown. A link on its own line becomes a button. The unsubscribe footer is added for you.
              </p>
            </div>
          </div>
          {showPreview && (
            <div className="border-l border-minimal-border p-5">
              {html ? (
                <iframe srcDoc={html} className="w-full h-full min-h-[480px] bg-white rounded-lg" title={`Email ${index + 1} preview`} />
              ) : (
                <Loading />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function CampaignBuilder({ campaignId }: { campaignId?: string }) {
  const router = useRouter();
  const { show, node: toastNode } = useToast();
  const [ready, setReady] = useState(false);
  const [id, setId] = useState<string | null>(campaignId || null);
  const [status, setStatus] = useState<Campaign['status']>('draft');
  const [name, setName] = useState('');
  const [rules, setRules] = useState<AudienceRules>({ ...EMPTY_RULES });
  const [audienceId, setAudienceId] = useState<string | null>(null);
  const [emails, setEmails] = useState<CampaignEmail[] | null>([emptyEmail()]);
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [scheduledAt, setScheduledAt] = useState<string | null>(null);
  const [launchedAt, setLaunchedAt] = useState<string | null>(null);
  const [launchCount, setLaunchCount] = useState<number | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [adopted, setAdopted] = useState(false);
  const [links, setLinks] = useState<{ items: LinkStat[]; unsubscribes: number } | null>(null);

  const [sending, setSending] = useState<Sending | null>(null);
  const [workflows, setWorkflows] = useState<WorkflowOption[]>([]);
  const [tags, setTags] = useState<TagOption[]>([]);
  const [audiences, setAudiences] = useState<SavedAudience[]>([]);
  const [audiencesReady, setAudiencesReady] = useState(true);
  const [preview, setPreview] = useState<AudiencePreview | null>(null);

  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [saveAudience, setSaveAudience] = useState(false);
  const [audienceName, setAudienceName] = useState('');
  const [launch, setLaunch] = useState<{ done: number; total: number; finished: boolean; error?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [overview, tagRes, audRes, existing] = await Promise.all([
          api<Overview>('/api/crm/campaigns?archived=true'),
          api<{ tags: TagOption[] }>('/api/crm/tags'),
          api<{ audiences: SavedAudience[]; ready: boolean }>('/api/crm/audiences'),
          campaignId ? api<{ campaign: Campaign; progress: Progress }>(`/api/crm/campaigns/${campaignId}`) : null,
        ]);
        if (cancelled) return;
        setSending(overview.sending);
        setWorkflows(
          overview.items
            .filter((w) => w.id !== campaignId)
            .map((w) => ({ id: w.id, name: w.name, sent: w.stats.sent }))
            .sort((a, b) => b.sent - a.sent)
        );
        setTags(tagRes.tags.map((t) => ({ name: t.name, count: t.count })).sort((a, b) => b.count - a.count));
        setAudiences(audRes.audiences);
        setAudiencesReady(audRes.ready);
        if (existing) {
          const c = existing.campaign;
          setName(c.name);
          setStatus(c.status);
          setRules(c.rules);
          setAudienceId(c.audience_id);
          setEmails(c.emails === null ? null : c.emails.length ? c.emails : [emptyEmail()]);
          setScheduledAt(c.scheduled_at);
          setWhen(c.scheduled_at ? 'later' : 'now');
          setLaunchedAt(c.launched_at);
          setLaunchCount(c.audience_count);
          setProgress(existing.progress);
          setAdopted(Boolean(c.adopted_subject));
          if (c.status !== 'draft' && existing.progress.sent > 0) {
            api<{ report: { links: LinkStat[]; unsubscribe_clicks: number } }>(`/api/crm/sends?workflow_id=${c.id}`)
              .then((r) => !cancelled && setLinks({ items: r.report.links, unsubscribes: r.report.unsubscribe_clicks }))
              .catch(() => {});
          }
        }
        setReady(true);
      } catch (e) {
        if (!cancelled) show(e instanceof Error ? e.message : 'Failed to load', 'err');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [campaignId, show]);

  const touch = () => setDirty(true);
  const list = useMemo(() => emails || [], [emails]);
  const problem = useMemo(() => {
    if (!name.trim()) return 'Give the campaign a name';
    const p = launchProblem(list.map((e) => ({ ...e, subject: e.subject.trim() })));
    if (p) return p;
    if (when === 'later' && (!scheduledAt || new Date(scheduledAt).getTime() < Date.now())) return 'Pick a send time in the future';
    if (preview && preview.count === 0) return 'This audience has nobody in it';
    return null;
  }, [name, list, when, scheduledAt, preview]);

  const save = useCallback(async (): Promise<string | null> => {
    setSaving(true);
    try {
      const body = JSON.stringify({
        name: name.trim() || 'Untitled campaign',
        emails: list,
        rules,
        audience_id: audienceId,
        scheduled_at: when === 'later' ? scheduledAt : null,
      });
      const res = await api<{ campaign: { id: string; emails: CampaignEmail[] | null } }>(
        id ? `/api/crm/campaigns/${id}` : '/api/crm/campaigns',
        { method: id ? 'PATCH' : 'POST', body }
      );
      // Keep the template ids the save handed back, so the next save updates
      // the same templates instead of making new ones.
      if (res.campaign.emails) setEmails(res.campaign.emails);
      setDirty(false);
      if (!id) {
        setId(res.campaign.id);
        window.history.replaceState(null, '', `/crm/campaigns/${res.campaign.id}`);
      }
      return res.campaign.id;
    } catch (e) {
      show(e instanceof Error ? e.message : 'Save failed', 'err');
      return null;
    } finally {
      setSaving(false);
    }
  }, [audienceId, id, list, name, rules, scheduledAt, show, when]);

  const sendTest = async () => {
    setTesting(true);
    try {
      // One test per email in the sequence, in order.
      for (const email of list) {
        const res = await api<{ sent: boolean; preview_only?: boolean; note?: string }>('/api/crm/campaigns/preview', {
          method: 'POST',
          body: JSON.stringify({ ...email, send_to: testTo.trim() }),
        });
        if (!res.sent) throw new Error(res.note || 'The test was not sent');
      }
      show(list.length > 1 ? `${list.length} tests sent to ${testTo.trim()}` : `Test sent to ${testTo.trim()}`);
    } catch (e) {
      show(e instanceof Error ? e.message : 'Test failed', 'err');
    } finally {
      setTesting(false);
    }
  };

  const runLaunch = async () => {
    setConfirm(false);
    const savedId = await save();
    if (!savedId) return;
    let cursor = '';
    let done = 0;
    setLaunch({ done: 0, total: preview?.count || 0, finished: false });
    try {
      for (;;) {
        const res = await api<{ enrolled: number; skipped: number; total: number; remaining: number; done: boolean; cursor: string }>(
          `/api/crm/campaigns/${savedId}/launch`,
          { method: 'POST', body: JSON.stringify({ cursor }) }
        );
        done = res.total - res.remaining;
        cursor = res.cursor;
        setLaunch({ done, total: res.total, finished: res.done });
        if (res.done) break;
      }
      setStatus('active');
    } catch (e) {
      // Safe to press again: leads already queued are skipped.
      setStatus('active');
      setLaunch((l) => ({ done, total: l?.total || 0, finished: false, error: e instanceof Error ? e.message : 'Launch stopped' }));
    }
  };

  const storeAudience = async () => {
    try {
      const res = await api<{ audience: SavedAudience }>('/api/crm/audiences', {
        method: 'POST',
        body: JSON.stringify({ name: audienceName.trim(), rules }),
      });
      setAudiences((a) => [res.audience, ...a]);
      setAudienceId(res.audience.id);
      setSaveAudience(false);
      setAudienceName('');
      touch();
      show(`Saved audience "${res.audience.name}"`);
    } catch (e) {
      show(e instanceof Error ? e.message : 'Save failed', 'err');
    }
  };

  if (!ready) {
    return (
      <div className="flex flex-col h-full">
        {toastNode}
        <Loading />
      </div>
    );
  }

  const workflowNames = Object.fromEntries(workflows.map((w) => [w.id, w.name]));
  const count = preview?.count ?? null;
  const remainingToday = sending && sending.budget_enabled ? Math.max(0, sending.daily_limit - sending.used_today) : null;
  const days = sending && sending.budget_enabled && count ? daysToSend(count, sending.daily_limit) : 0;

  // ── Launched: a report, not a form ─────────────────────────────────────────
  if (status !== 'draft' && !launch) {
    const p = progress;
    const total = launchCount || (p ? p.active + p.completed + p.exited + p.failed : 0);
    return (
      <div className="flex flex-col h-full">
        {toastNode}
        <header className="h-20 px-12 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <Link href="/crm/workflows" className="text-[13px] text-minimal-muted hover:text-white shrink-0">
              Email
            </Link>
            <span className="text-zinc-700">/</span>
            <h1 className="text-lg font-semibold text-white truncate">{name}</h1>
            <span className="text-xs font-medium capitalize border border-minimal-border rounded-lg px-2 py-1 text-zinc-400">{adopted ? 'sent' : status}</span>
          </div>
          <Link href={`/crm/workflows/${id}`} className="text-[13px] font-medium px-3.5 py-2 border border-minimal-border rounded-lg text-minimal-muted hover:text-white">
            Pause, edit or see who is in it
          </Link>
        </header>
        <div className="flex-1 overflow-y-auto px-12 pb-12">
          <p className="text-[13px] text-zinc-500 mb-6">
            {launchedAt ? `Launched ${fmtDate(launchedAt)}` : 'Launched'} to {total.toLocaleString()} people
            {scheduledAt && new Date(scheduledAt).getTime() > Date.now() ? ` · first email goes ${fmtDate(scheduledAt)}` : ''} ·{' '}
            {adopted ? 'sent as one-off emails, saved as a campaign afterwards' : describeRules(rules, workflowNames)}
          </p>
          {p && (
            <div className="grid grid-cols-5 gap-3 max-w-4xl">
              {[
                ['Still to go', p.active.toLocaleString(), 'in the sequence'],
                ['Delivered', p.sent.toLocaleString(), `${list.length > 1 ? 'emails, all steps' : 'emails'}`],
                ['Opened', pct(p.opened, p.sent), `${p.opened.toLocaleString()} opens`],
                ['Clicked', pct(p.clicked, p.sent), `${p.clicked.toLocaleString()} clicks`],
                ['Bounced', pct(p.bounced, p.sent), `${p.bounced.toLocaleString()} bounces`],
              ].map(([label, value, sub]) => (
                <div key={label} className="border border-minimal-border rounded-lg p-4">
                  <p className="text-xs font-medium text-minimal-muted">{label}</p>
                  <p className="text-2xl font-semibold text-white mt-1.5 tabular-nums">{value}</p>
                  <p className="text-xs text-zinc-600 mt-1">{sub}</p>
                </div>
              ))}
            </div>
          )}
          <div className="mt-8 max-w-4xl border border-minimal-border rounded-lg divide-y divide-minimal-border">
            {list.map((e, i) => (
              <div key={i} className="px-5 py-3 flex items-baseline gap-4">
                <span className="text-xs text-zinc-600 w-24 shrink-0">{i === 0 ? 'Email 1' : `+${e.wait_days}d · Email ${i + 1}`}</span>
                <span className="text-[14px] text-white truncate">{e.subject}</span>
              </div>
            ))}
            {emails === null && (
              <p className="px-5 py-3 text-[13px] text-zinc-500">The steps were changed in the workflow editor. Open it to see them.</p>
            )}
          </div>
          {links && (
            <div className="mt-8 max-w-4xl">
              <h2 className="text-sm font-semibold text-white mb-2">Links clicked</h2>
              {links.items.length === 0 ? (
                <p className="text-[13px] text-zinc-500">No link clicks recorded yet.</p>
              ) : (
                <div className="border border-minimal-border rounded-lg divide-y divide-minimal-border">
                  {links.items.map((l) => (
                    <div key={l.link} className="px-5 py-3 flex items-baseline gap-4">
                      <span className="text-[13px] text-white break-all flex-1">{l.link}</span>
                      <span className="text-[13px] text-zinc-400 tabular-nums shrink-0">
                        {l.unique_leads.toLocaleString()} people · {l.clicks.toLocaleString()} clicks
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {links.unsubscribes > 0 && (
                <p className="text-xs text-zinc-600 mt-2">{links.unsubscribes.toLocaleString()} people clicked unsubscribe.</p>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── Draft: the builder ─────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-full">
      {toastNode}
      <header className="h-20 px-12 flex items-center justify-between shrink-0 gap-6">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <Link href="/crm/workflows" className="text-[13px] text-minimal-muted hover:text-white shrink-0">
            Email
          </Link>
          <span className="text-zinc-700">/</span>
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              touch();
            }}
            placeholder="Name this campaign"
            autoFocus={!campaignId}
            className="flex-1 min-w-0 bg-transparent text-lg font-semibold text-white placeholder:text-zinc-600 focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-4 shrink-0">
          <span className="text-xs text-zinc-600">{saving ? 'Saving…' : dirty ? 'Unsaved changes' : id ? 'Draft saved' : 'Not saved yet'}</span>
          <GhostBtn onClick={save} disabled={saving || (!dirty && !!id)}>
            Save draft
          </GhostBtn>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-12 pb-16">
        <div className="grid grid-cols-[minmax(0,1fr)_300px] gap-10 items-start">
          <div className="min-w-0">
            <Section n={1} title="Who gets it" hint="Build the list by rule. The count is who will actually be emailed.">
              {audiences.length > 0 && (
                <div className="flex items-center gap-3 mb-4">
                  <span className="text-[13px] text-zinc-500 shrink-0">Start from</span>
                  <Select
                    value={audienceId || ''}
                    onChange={(e) => {
                      const a = audiences.find((x) => x.id === e.target.value);
                      setAudienceId(a ? a.id : null);
                      if (a) setRules(a.rules);
                      touch();
                    }}
                    className="!w-80 !py-1.5 !text-[13px]"
                  >
                    <option value="">A new audience</option>
                    {audiences.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                        {a.last_count != null ? ` (${a.last_count.toLocaleString()})` : ''}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
              <AudienceBuilder
                rules={rules}
                onChange={(r) => {
                  setRules(r);
                  touch();
                }}
                tags={tags}
                workflows={workflows}
                onPreview={setPreview}
              />
              {audiencesReady && (
                <button
                  type="button"
                  onClick={() => {
                    setAudienceName(name.trim());
                    setSaveAudience(true);
                  }}
                  className="mt-3 text-[13px] text-minimal-muted hover:text-white"
                >
                  Save these rules as an audience to reuse
                </button>
              )}
            </Section>

            <Section n={2} title="What they get" hint="One email, or a short sequence.">
              {emails === null ? (
                <p className="text-[13px] text-zinc-500 border border-minimal-border rounded-lg p-5">
                  This campaign&apos;s steps were changed in the workflow editor into something this screen cannot show.{' '}
                  <Link href={`/crm/workflows/${id}`} className="text-white underline">
                    Open the editor
                  </Link>
                </p>
              ) : (
                <>
                  {list.map((email, i) => (
                    <EmailCard
                      key={i}
                      email={email}
                      index={i}
                      total={list.length}
                      onChange={(patch) => {
                        setEmails(list.map((e, j) => (j === i ? { ...e, ...patch } : e)));
                        touch();
                      }}
                      onRemove={() => {
                        setEmails(list.filter((_, j) => j !== i));
                        touch();
                      }}
                      onError={(m) => show(m, 'err')}
                    />
                  ))}
                  {list.length < MAX_CAMPAIGN_EMAILS && (
                    <button
                      type="button"
                      onClick={() => {
                        setEmails([...list, emptyEmail()]);
                        touch();
                      }}
                      className="mt-4 text-[13px] text-minimal-muted hover:text-white"
                    >
                      + Add a follow-up email
                    </button>
                  )}
                </>
              )}
            </Section>

            <Section n={3} title="When it goes">
              <div className="flex flex-col gap-2 max-w-xl">
                {(
                  [
                    ['now', 'As soon as I launch', 'The first email starts going out within five minutes.'],
                    ['later', 'At a set time', 'Launch now, and the first email waits for the time you pick.'],
                  ] as const
                ).map(([value, title, sub]) => (
                  <label
                    key={value}
                    className={`flex items-start gap-3 border rounded-lg px-4 py-3 cursor-pointer transition-colors ${
                      when === value ? 'border-zinc-500' : 'border-minimal-border hover:border-zinc-700'
                    }`}
                  >
                    <input
                      type="radio"
                      name="when"
                      checked={when === value}
                      onChange={() => {
                        setWhen(value);
                        touch();
                      }}
                      className="mt-1 accent-white"
                    />
                    <span className="flex-1">
                      <span className="block text-[14px] text-white">{title}</span>
                      <span className="block text-xs text-zinc-600 mt-0.5">{sub}</span>
                      {value === 'later' && when === 'later' && (
                        <span className="flex items-center gap-3 mt-3">
                          <TextInput
                            type="datetime-local"
                            value={toLocalInput(scheduledAt)}
                            onChange={(e) => {
                              setScheduledAt(e.target.value ? new Date(e.target.value).toISOString() : null);
                              touch();
                            }}
                            className="!w-60 !py-1.5 !text-[13px]"
                          />
                          <span className="text-xs text-zinc-600">{Intl.DateTimeFormat().resolvedOptions().timeZone} time</span>
                        </span>
                      )}
                    </span>
                  </label>
                ))}
                {sending?.send_window.enabled && (
                  <p className="text-xs text-zinc-600 mt-1">
                    Your send window holds emails to {sending.send_window.start_hour}:00 to {sending.send_window.end_hour}:00,{' '}
                    {sending.send_window.timezone}. Anything outside it waits.
                  </p>
                )}
              </div>
            </Section>
          </div>

          {/* Review rail */}
          <aside className="sticky top-0 border border-minimal-border rounded-lg p-5">
            <p className="text-[13px] font-semibold text-white mb-4">Review</p>
            <dl className="flex flex-col gap-3 text-[13px]">
              <div>
                <dt className="text-xs text-minimal-muted">Audience</dt>
                <dd className="text-white mt-0.5">{count === null ? 'Counting…' : `${count.toLocaleString()} ${count === 1 ? 'person' : 'people'}`}</dd>
                <dd className="text-xs text-zinc-600 mt-0.5 leading-snug">{describeRules(rules, workflowNames)}</dd>
              </div>
              <div>
                <dt className="text-xs text-minimal-muted">Emails</dt>
                <dd className="text-white mt-0.5">
                  {list.length === 1
                    ? 'One email'
                    : `${list.length} emails over ${list.slice(1).reduce((n, e) => n + e.wait_days, 0)} days`}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-minimal-muted">Goes out</dt>
                <dd className="text-white mt-0.5">{when === 'later' && scheduledAt ? fmtDate(scheduledAt) : 'When you launch'}</dd>
              </div>
              {sending && sending.budget_enabled && count !== null && count > 0 && (
                <div>
                  <dt className="text-xs text-minimal-muted">Send budget</dt>
                  <dd className={`mt-0.5 leading-snug ${days > 1 || (remainingToday !== null && count > remainingToday) ? 'text-yellow-500' : 'text-zinc-400'}`}>
                    {days > 1
                      ? `At ${sending.daily_limit.toLocaleString()} a day, the first email takes about ${days} days to reach everyone.`
                      : remainingToday !== null && count > remainingToday
                        ? `${remainingToday.toLocaleString()} of today's ${sending.daily_limit.toLocaleString()} are left, so some go tomorrow.`
                        : `Fits inside today's ${sending.daily_limit.toLocaleString()} (${remainingToday?.toLocaleString()} left).`}
                  </dd>
                </div>
              )}
            </dl>

            {sending?.safe_mode && (
              <p className="mt-4 text-xs text-yellow-500 border border-yellow-500/30 rounded-lg px-3 py-2 leading-snug">
                Safe mode is on. Launching records simulated sends; no email leaves.
              </p>
            )}

            <div className="mt-5 pt-5 border-t border-minimal-border">
              <p className="text-xs text-minimal-muted mb-1.5">Send yourself a test first</p>
              <div className="flex gap-2">
                <TextInput
                  type="email"
                  value={testTo}
                  onChange={(e) => setTestTo(e.target.value)}
                  placeholder="you@example.com"
                  className="!py-1.5 !text-[13px]"
                />
                <GhostBtn onClick={sendTest} disabled={testing || !testTo.trim() || !!launchProblem(list)}>
                  {testing ? '…' : 'Test'}
                </GhostBtn>
              </div>
            </div>

            <div className="mt-5">
              <button
                type="button"
                onClick={() => setConfirm(true)}
                disabled={!!problem || count === null || saving}
                className="w-full text-[14px] font-semibold bg-white text-black px-4 py-2.5 rounded-lg disabled:opacity-40 hover:bg-zinc-200 transition-colors"
              >
                {count ? `Launch to ${count.toLocaleString()} ${count === 1 ? 'person' : 'people'}…` : 'Launch…'}
              </button>
              {problem && <p className="text-xs text-zinc-500 mt-2 text-center">{problem}</p>}
            </div>
          </aside>
        </div>
      </div>

      {confirm && count !== null && (
        <Modal title={`Send "${name.trim()}"?`} onClose={() => setConfirm(false)}>
          <div className="text-[14px] text-zinc-300 leading-relaxed flex flex-col gap-3">
            <p>
              This {sending?.safe_mode ? 'simulates' : 'emails'}{' '}
              <span className="text-white font-semibold">
                {count.toLocaleString()} {count === 1 ? 'person' : 'people'}
              </span>
              {list.length > 1 ? `, ${list.length} emails each` : ''}.
            </p>
            <p className="text-[13px] text-zinc-500">
              {when === 'later' && scheduledAt ? `The first email goes ${fmtDate(scheduledAt)}.` : 'The first email starts going out within five minutes.'}{' '}
              {days > 1 ? `At ${sending?.daily_limit.toLocaleString()} a day it takes about ${days} days to reach everyone. ` : ''}
              You can pause it from the workflow at any point, but an email already sent cannot be recalled.
            </p>
          </div>
          <div className="flex justify-end gap-3 mt-6">
            <GhostBtn onClick={() => setConfirm(false)}>Not yet</GhostBtn>
            <PrimaryBtn onClick={runLaunch}>
              {sending?.safe_mode ? 'Run it in safe mode' : `Send to ${count.toLocaleString()}`}
            </PrimaryBtn>
          </div>
        </Modal>
      )}

      {saveAudience && (
        <Modal title="Save this audience" onClose={() => setSaveAudience(false)} subtitle={describeRules(rules, workflowNames)}>
          <Field label="Name" hint="It stays current: the rules are re-run each time you use it.">
            <TextInput autoFocus value={audienceName} onChange={(e) => setAudienceName(e.target.value)} placeholder="e.g. Opened the launch email, has not bought" />
          </Field>
          <div className="flex justify-end gap-3 mt-6">
            <GhostBtn onClick={() => setSaveAudience(false)}>Cancel</GhostBtn>
            <PrimaryBtn onClick={storeAudience} disabled={!audienceName.trim()}>
              Save audience
            </PrimaryBtn>
          </div>
        </Modal>
      )}

      {launch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
          <div className="absolute inset-0 bg-black/80" />
          <div className="relative w-full max-w-md border border-minimal-border bg-minimal-bg rounded-xl p-8">
            <h2 className="text-base font-semibold text-white">
              {launch.error ? 'Launch stopped part way' : launch.finished ? 'Launched' : 'Launching…'}
            </h2>
            <p className="text-[13px] text-zinc-500 mt-1 leading-relaxed">
              {launch.error
                ? `${launch.error}. The people already queued will still get it. Pressing resume skips them and queues the rest.`
                : launch.finished
                  ? when === 'later' && scheduledAt
                    ? `Everyone is queued. The first email goes ${fmtDate(scheduledAt)}.`
                    : 'Everyone is queued. The engine sends in passes, so the numbers on the Email page fill in over the next while.'
                  : 'Queueing the audience. Keep this tab open until it finishes.'}
            </p>
            <div className="mt-5 h-1.5 rounded-full bg-minimal-row overflow-hidden">
              <div
                className={`h-full transition-all ${launch.error ? 'bg-yellow-500' : 'bg-white'}`}
                style={{ width: `${launch.total ? Math.round((launch.done / launch.total) * 100) : 0}%` }}
              />
            </div>
            <p className="text-xs text-zinc-600 mt-2 tabular-nums">
              {launch.done.toLocaleString()} of {launch.total.toLocaleString()} queued
            </p>
            {(launch.finished || launch.error) && (
              <div className="flex justify-end gap-3 mt-6">
                {launch.error && <GhostBtn onClick={runLaunch}>Resume</GhostBtn>}
                <PrimaryBtn onClick={() => router.push('/crm/workflows')}>Back to Email</PrimaryBtn>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
