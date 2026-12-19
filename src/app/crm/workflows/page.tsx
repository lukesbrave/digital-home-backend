'use client';

/**
 * /crm/workflows — the Email room.
 *
 * It used to be one flat list of every workflow. Now it answers two questions
 * in order: what is going on (the sending state up top, then what is running
 * right now), and where do I start something (New campaign, New automation).
 * Below that the same workflows are sorted into what they are: campaigns you
 * send by hand to an audience, automations a lead sets off, drafts, and the
 * saved audiences.
 *
 * Nothing about a workflow changed. A campaign is a manual workflow; an
 * automation is any other trigger. The rows still open the workflow editor,
 * except a draft built on the campaign screen, which opens there.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { WritingGlow } from '@/components/ui/writing-glow';
import { describeRules, EMPTY_RULES, type AudienceRules } from '@/lib/crm/audience-rules';
import {
  api,
  EmptyState,
  Field,
  GhostBtn,
  Loading,
  Modal,
  PrimaryBtn,
  Select,
  TextArea,
  TextInput,
  timeAgo,
  useToast,
} from '@/components/crm/kit';
import { AudienceBuilder, type TagOption } from '@/components/crm/AudienceBuilder';

type Stats = { sent: number; opened: number; clicked: number; bounced: number };

type Item = {
  id: string;
  name: string;
  description: string | null;
  status: 'draft' | 'active' | 'paused' | 'archived';
  kind: 'campaign' | 'automation';
  is_campaign: boolean;
  trigger_type: string;
  trigger_config: Record<string, unknown>;
  step_count: number;
  email_count: number;
  ai: boolean;
  active_enrollments: number;
  enrolled_count: number;
  completed_count: number;
  stats: Stats;
  people_reached: number;
  last_sent_at: string | null;
  scheduled_at: string | null;
  launched_at: string | null;
  audience_count: number | null;
  updated_at: string;
};

type Overview = {
  sending: {
    safe_mode: boolean;
    budget_enabled: boolean;
    daily_limit: number;
    used_today: number;
  };
  totals: { last_7_days: Stats; last_30_days: Stats };
  items: Item[];
};

type Audience = {
  id: string;
  name: string;
  description: string | null;
  rules: AudienceRules;
  last_count: number | null;
  updated_at: string;
};

type Tab = 'campaigns' | 'automations' | 'drafts' | 'audiences';

function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—';
}

const STATUS_COLORS: Record<string, string> = {
  draft: 'text-zinc-500 border-minimal-border',
  active: 'text-green-400 border-green-500/30',
  paused: 'text-yellow-500 border-yellow-500/30',
  archived: 'text-zinc-600 border-minimal-border',
};

const TRIGGER_LABELS: Record<string, string> = {
  manual: 'Sent by hand',
  lead_created: 'New lead',
  form_submitted: 'Form submitted',
  tag_added: 'Tag added',
  status_changed: 'Status changed',
  stage_changed: 'Pipeline stage changed',
  engagement_stage_changed: 'Project stage changed',
};

function triggerSummary(w: Item): string {
  const base = TRIGGER_LABELS[w.trigger_type] || w.trigger_type;
  const cfg = w.trigger_config || {};
  const detail = (cfg.tag || cfg.form || cfg.status || cfg.source || cfg.stage) as string | undefined;
  return detail ? `${base}: ${detail}` : base;
}

/** Where a row goes: a campaign-screen draft or report, otherwise the editor. */
function hrefOf(w: Item): string {
  return w.is_campaign ? `/crm/campaigns/${w.id}` : `/crm/workflows/${w.id}`;
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'warn' }) {
  return (
    <div className="border border-minimal-border rounded-lg px-5 py-4">
      <p className="text-xs font-medium text-minimal-muted">{label}</p>
      <p className={`text-2xl font-semibold mt-1.5 tabular-nums ${tone === 'warn' ? 'text-yellow-500' : 'text-white'}`}>{value}</p>
      {sub && <p className="text-xs text-zinc-600 mt-1">{sub}</p>}
    </div>
  );
}

const TH = 'text-left text-xs font-medium text-minimal-muted px-4 py-2.5 whitespace-nowrap';
const TD = 'px-4 py-3 text-[13px] text-zinc-400 whitespace-nowrap tabular-nums';

export default function EmailPage() {
  const router = useRouter();
  const { show, node: toastNode } = useToast();
  const [data, setData] = useState<Overview | null>(null);
  const [audiences, setAudiences] = useState<Audience[]>([]);
  const [audiencesReady, setAudiencesReady] = useState(true);
  const [tags, setTags] = useState<TagOption[]>([]);
  const [tab, setTab] = useState<Tab>('campaigns');
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [showAi, setShowAi] = useState(false);
  const [newMenu, setNewMenu] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editAudience, setEditAudience] = useState<Audience | 'new' | null>(null);
  // Read once: "is this still scheduled" must not change between renders.
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const [overview, aud] = await Promise.all([
        api<Overview>(`/api/crm/campaigns${archived ? '?archived=true' : ''}`),
        api<{ audiences: Audience[]; ready: boolean }>('/api/crm/audiences'),
      ]);
      setData(overview);
      setAudiences(aud.audiences);
      setAudiencesReady(aud.ready);
    } catch (e) {
      show(e instanceof Error ? e.message : 'Failed to load', 'err');
      setData((d) => d || { sending: { safe_mode: true, budget_enabled: false, daily_limit: 0, used_today: 0 }, totals: { last_7_days: { sent: 0, opened: 0, clicked: 0, bounced: 0 }, last_30_days: { sent: 0, opened: 0, clicked: 0, bounced: 0 } }, items: [] });
    }
  }, [archived, show]);

  useEffect(() => {
    load();
  }, [load]);

  // Tags are only needed once an audience is opened.
  useEffect(() => {
    if (!editAudience || tags.length) return;
    api<{ tags: TagOption[] }>('/api/crm/tags')
      .then((r) => setTags(r.tags.map((t) => ({ name: t.name, count: t.count })).sort((a, b) => b.count - a.count)))
      .catch(() => {});
  }, [editAudience, tags.length]);

  const createBlank = async () => {
    setCreating(true);
    try {
      const res = await api<{ workflow: { id: string } }>('/api/crm/workflows', {
        method: 'POST',
        body: JSON.stringify({ name: 'Untitled workflow', trigger_type: 'tag_added' }),
      });
      router.push(`/crm/workflows/${res.workflow.id}`);
    } catch (e) {
      show(e instanceof Error ? e.message : 'Create failed', 'err');
      setCreating(false);
    }
  };

  const toggleStatus = async (w: Item) => {
    const next = w.status === 'active' ? 'paused' : 'active';
    try {
      await api(`/api/crm/workflows/${w.id}`, { method: 'PATCH', body: JSON.stringify({ status: next }) });
      show(next === 'active' ? `${w.name} is live` : `${w.name} paused`);
      load();
    } catch (e) {
      show(e instanceof Error ? e.message : 'Update failed', 'err');
    }
  };

  const items = useMemo(() => data?.items || [], [data]);
  const groups = useMemo(() => {
    const live = items.filter((w) => w.status !== 'draft');
    const byRecent = (a: Item, b: Item) => (b.last_sent_at || b.updated_at).localeCompare(a.last_sent_at || a.updated_at);
    return {
      campaigns: live.filter((w) => w.kind === 'campaign').sort(byRecent),
      automations: live
        .filter((w) => w.kind === 'automation')
        // What is running sorts above what is parked.
        .sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active') || byRecent(a, b)),
      drafts: items.filter((w) => w.status === 'draft').sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    };
  }, [items]);

  // Running now: anything with people still moving through it, busiest first.
  const running = useMemo(
    () => items.filter((w) => w.status === 'active' && w.active_enrollments > 0).sort((a, b) => b.active_enrollments - a.active_enrollments),
    [items]
  );

  const q = query.trim().toLowerCase();
  const match = (w: Item) => !q || w.name.toLowerCase().includes(q) || triggerSummary(w).toLowerCase().includes(q);
  const workflowNames = useMemo(() => Object.fromEntries(items.map((w) => [w.id, w.name])), [items]);

  const week = data?.totals.last_7_days;
  const sending = data?.sending;

  const statusBtn = (w: Item) => (
    <button
      onClick={() => toggleStatus(w)}
      disabled={w.status === 'archived'}
      title={w.status === 'active' ? 'Pause' : w.status === 'paused' ? 'Resume' : ''}
      className={`text-xs font-medium capitalize border rounded-lg px-2 py-1 transition-colors ${STATUS_COLORS[w.status]} ${
        w.status === 'archived' ? '' : 'hover:border-zinc-400'
      }`}
    >
      {w.status}
    </button>
  );

  const nameCell = (w: Item, sub: string) => (
    <td className="px-4 py-3 max-w-0 w-full">
      <Link href={hrefOf(w)} className="block min-w-0">
        <p className="text-[14px] text-white truncate">
          {w.name}
          {w.ai && <span className="ml-2 text-xs text-emerald-500/80">AI</span>}
        </p>
        <p className="text-xs text-zinc-600 mt-0.5 truncate">{sub}</p>
      </Link>
    </td>
  );

  const numbers = (w: Item) => (
    <>
      <td className={TD}>{w.stats.sent ? w.stats.sent.toLocaleString() : '—'}</td>
      <td className={TD}>{pct(w.stats.opened, w.stats.sent)}</td>
      <td className={TD}>{pct(w.stats.clicked, w.stats.sent)}</td>
      <td className={`${TD} ${w.stats.sent >= 20 && w.stats.bounced / w.stats.sent > 0.05 ? '!text-yellow-500' : ''}`}>
        {pct(w.stats.bounced, w.stats.sent)}
      </td>
      <td className={TD}>{w.last_sent_at ? timeAgo(w.last_sent_at) : '—'}</td>
    </>
  );

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: 'campaigns', label: 'Campaigns', count: groups.campaigns.length },
    { key: 'automations', label: 'Automations', count: groups.automations.length },
    { key: 'drafts', label: 'Drafts', count: groups.drafts.length },
    { key: 'audiences', label: 'Audiences', count: audiences.length },
  ];

  return (
    <div className="flex flex-col h-full">
      {toastNode}
      <header className="h-20 px-12 flex items-center justify-between shrink-0">
        <h1 className="text-lg font-semibold text-white">Email</h1>
        <div className="flex items-center gap-4">
          <div className="relative">
            <GhostBtn onClick={() => setNewMenu((v) => !v)} disabled={creating}>
              {creating ? 'Creating…' : 'New automation'}
            </GhostBtn>
            {newMenu && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setNewMenu(false)} />
                <div className="absolute right-0 z-20 mt-2 w-72 border border-minimal-border bg-minimal-bg rounded-lg shadow-xl py-1">
                  <button
                    onClick={() => {
                      setNewMenu(false);
                      setShowAi(true);
                    }}
                    className="w-full text-left px-4 py-2.5 hover:bg-minimal-row"
                  >
                    <p className="text-[13px] font-medium text-white">✦ Draft with AI</p>
                    <p className="text-xs text-zinc-600 mt-0.5">Brief it; it writes the sequence in your voice.</p>
                  </button>
                  <button
                    onClick={() => {
                      setNewMenu(false);
                      createBlank();
                    }}
                    className="w-full text-left px-4 py-2.5 hover:bg-minimal-row"
                  >
                    <p className="text-[13px] font-medium text-white">Start blank</p>
                    <p className="text-xs text-zinc-600 mt-0.5">Pick a trigger and add the steps yourself.</p>
                  </button>
                </div>
              </>
            )}
          </div>
          <PrimaryBtn onClick={() => router.push('/crm/campaigns/new')}>New campaign</PrimaryBtn>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-12 pb-12">
        {data === null ? (
          <Loading />
        ) : (
          <>
            {sending?.safe_mode && (
              <p className="mb-4 text-[13px] text-yellow-500 border border-yellow-500/30 rounded-lg px-4 py-2.5">
                Safe mode is on. Workflows run, but every email is simulated and none leaves.
              </p>
            )}

            {/* What is going on */}
            <div className="grid grid-cols-4 gap-3">
              <Tile label="Delivered, last 7 days" value={(week?.sent || 0).toLocaleString()} sub={`${(data.totals.last_30_days.sent || 0).toLocaleString()} in the last 30`} />
              <Tile label="Opened" value={pct(week?.opened || 0, week?.sent || 0)} sub={`${pct(data.totals.last_30_days.opened, data.totals.last_30_days.sent)} over 30 days`} />
              <Tile label="Clicked" value={pct(week?.clicked || 0, week?.sent || 0)} sub={`${pct(data.totals.last_30_days.clicked, data.totals.last_30_days.sent)} over 30 days`} />
              {sending?.budget_enabled ? (
                <Tile
                  label="Today's send budget"
                  value={`${sending.used_today.toLocaleString()} / ${sending.daily_limit.toLocaleString()}`}
                  sub={sending.used_today >= sending.daily_limit ? 'Used up. The rest goes tomorrow.' : `${(sending.daily_limit - sending.used_today).toLocaleString()} left today`}
                  tone={sending.used_today >= sending.daily_limit ? 'warn' : undefined}
                />
              ) : (
                <Tile label="Today's send budget" value="No limit" sub="The daily budget is switched off" />
              )}
            </div>

            <div className="mt-8">
              <p className="text-[13px] font-semibold text-white mb-3">Running now</p>
              {running.length === 0 ? (
                <p className="text-[13px] text-zinc-600 border border-dashed border-minimal-border rounded-lg px-5 py-4">
                  Nothing is mid-send. Nobody is part way through a sequence.
                </p>
              ) : (
                <div className="grid grid-cols-3 gap-3">
                  {running.slice(0, 6).map((w) => (
                    <Link
                      key={w.id}
                      href={hrefOf(w)}
                      className="border border-minimal-border rounded-lg px-5 py-4 hover:border-zinc-600 transition-colors min-w-0"
                    >
                      <div className="flex items-center gap-2">
                        <span className="w-1.5 h-1.5 rounded-full bg-green-500 shrink-0" />
                        <p className="text-[14px] text-white truncate">{w.name}</p>
                      </div>
                      <p className="text-[13px] text-zinc-400 mt-2">
                        <span className="text-white font-semibold tabular-nums">{w.active_enrollments.toLocaleString()}</span>{' '}
                        {w.active_enrollments === 1 ? 'person' : 'people'} {w.kind === 'campaign' ? 'still to send' : 'in the sequence'}
                      </p>
                      <p className="text-xs text-zinc-600 mt-1 truncate">
                        {w.scheduled_at && new Date(w.scheduled_at).getTime() > now
                          ? `Goes ${new Date(w.scheduled_at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
                          : w.last_sent_at
                            ? `Last sent ${timeAgo(w.last_sent_at)}`
                            : 'Nothing sent yet'}{' '}
                        · {pct(w.stats.opened, w.stats.sent)} open
                      </p>
                    </Link>
                  ))}
                </div>
              )}
              {running.length > 6 && <p className="text-xs text-zinc-600 mt-2">And {running.length - 6} more, under Automations.</p>}
            </div>

            {/* Everything, sorted into what it is */}
            <div className="mt-10 flex items-center justify-between border-b border-minimal-border">
              <div className="flex items-center gap-6">
                {tabs.map((t) => (
                  <button
                    key={t.key}
                    onClick={() => setTab(t.key)}
                    className={`pb-3 -mb-px text-[13px] font-medium border-b-2 transition-colors ${
                      tab === t.key ? 'border-white text-white' : 'border-transparent text-minimal-muted hover:text-white'
                    }`}
                  >
                    {t.label} <span className="text-zinc-600 tabular-nums">{t.count}</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-4 pb-2">
                {tab !== 'audiences' && (
                  <>
                    <label className="flex items-center gap-2 text-xs text-minimal-muted cursor-pointer">
                      <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} className="accent-white" />
                      Show archived
                    </label>
                    <TextInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="!w-56 !py-1.5 !text-[13px]" />
                  </>
                )}
              </div>
            </div>

            {tab === 'campaigns' &&
              (groups.campaigns.filter(match).length === 0 ? (
                <EmptyState
                  title={q ? 'No campaign matches that' : 'No campaigns sent yet'}
                  hint="A campaign is one email, or a short sequence, sent to an audience you choose. Press New campaign to build one."
                />
              ) : (
                <table className="w-full mt-2">
                  <thead>
                    <tr className="border-b border-minimal-border">
                      <th className={TH}>Campaign</th>
                      <th className={TH}>Status</th>
                      <th className={TH}>People</th>
                      <th className={TH}>Delivered</th>
                      <th className={TH}>Open</th>
                      <th className={TH}>Click</th>
                      <th className={TH}>Bounce</th>
                      <th className={TH}>Last sent</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-minimal-border">
                    {groups.campaigns.filter(match).map((w) => (
                      <tr key={w.id} className="hover:bg-minimal-row transition-colors">
                        {nameCell(w, `${w.email_count === 1 ? 'One email' : `${w.email_count} emails`}${w.description ? ` · ${w.description}` : ''}`)}
                        <td className="px-4 py-3">{statusBtn(w)}</td>
                        <td className={TD}>{(w.audience_count ?? w.people_reached) ? (w.audience_count ?? w.people_reached).toLocaleString() : '—'}</td>
                        {numbers(w)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}

            {tab === 'automations' &&
              (groups.automations.filter(match).length === 0 ? (
                <EmptyState
                  title={q ? 'No automation matches that' : 'No automations yet'}
                  hint="An automation starts on its own when a lead does something: joins, fills a form, gets a tag. Press New automation."
                />
              ) : (
                <table className="w-full mt-2">
                  <thead>
                    <tr className="border-b border-minimal-border">
                      <th className={TH}>Automation</th>
                      <th className={TH}>Status</th>
                      <th className={TH}>In it now</th>
                      <th className={TH}>Delivered</th>
                      <th className={TH}>Open</th>
                      <th className={TH}>Click</th>
                      <th className={TH}>Bounce</th>
                      <th className={TH}>Last sent</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-minimal-border">
                    {groups.automations.filter(match).map((w) => (
                      <tr key={w.id} className="hover:bg-minimal-row transition-colors">
                        {nameCell(w, `${triggerSummary(w)} · ${w.email_count === 1 ? 'one email' : `${w.email_count} emails`}`)}
                        <td className="px-4 py-3">{statusBtn(w)}</td>
                        <td className={TD}>{w.active_enrollments ? w.active_enrollments.toLocaleString() : '—'}</td>
                        {numbers(w)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}

            {tab === 'drafts' &&
              (groups.drafts.filter(match).length === 0 ? (
                <EmptyState title={q ? 'No draft matches that' : 'No drafts'} hint="Anything you start and do not launch waits here." />
              ) : (
                <div className="mt-2 divide-y divide-minimal-border">
                  {groups.drafts.filter(match).map((w) => (
                    <Link key={w.id} href={hrefOf(w)} className="flex items-center gap-6 px-4 py-3 hover:bg-minimal-row transition-colors">
                      <span className="text-xs font-medium text-zinc-500 w-24 shrink-0 capitalize">{w.kind}</span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-[14px] text-white truncate">
                          {w.name}
                          {w.ai && <span className="ml-2 text-xs text-emerald-500/80">AI</span>}
                        </span>
                        <span className="block text-xs text-zinc-600 mt-0.5 truncate">
                          {w.kind === 'campaign' ? (w.email_count === 1 ? 'One email' : `${w.email_count} emails`) : `${triggerSummary(w)} · ${w.step_count} steps`}
                        </span>
                      </span>
                      <span className="text-xs text-zinc-600 shrink-0">Edited {timeAgo(w.updated_at)}</span>
                    </Link>
                  ))}
                </div>
              ))}

            {tab === 'audiences' && (
              <div className="mt-4">
                {!audiencesReady ? (
                  <EmptyState
                    title="Saved audiences are not switched on yet"
                    hint="They need one new database table. Until then you can still build an audience inside a campaign; it just is not saved for reuse."
                  />
                ) : (
                  <>
                    <div className="flex justify-end mb-3">
                      <GhostBtn onClick={() => setEditAudience('new')}>New audience</GhostBtn>
                    </div>
                    {audiences.length === 0 ? (
                      <EmptyState
                        title="No saved audiences"
                        hint='An audience is a rule, not a list: "opened the Launch invite, not tagged paid". Save one and it stays current.'
                      />
                    ) : (
                      <div className="divide-y divide-minimal-border border-t border-minimal-border">
                        {audiences.map((a) => (
                          <button
                            key={a.id}
                            onClick={() => setEditAudience(a)}
                            className="w-full flex items-center gap-6 px-4 py-3 text-left hover:bg-minimal-row transition-colors"
                          >
                            <span className="flex-1 min-w-0">
                              <span className="block text-[14px] text-white truncate">{a.name}</span>
                              <span className="block text-xs text-zinc-600 mt-0.5 truncate">{describeRules(a.rules, workflowNames)}</span>
                            </span>
                            <span className="text-[13px] text-zinc-400 tabular-nums shrink-0">
                              {a.last_count != null ? `${a.last_count.toLocaleString()} people` : '—'}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {showAi && (
        <AiComposerModal
          onClose={() => setShowAi(false)}
          onDone={(id) => router.push(`/crm/workflows/${id}`)}
          onError={(m) => show(m, 'err')}
        />
      )}

      {editAudience && (
        <AudienceModal
          audience={editAudience === 'new' ? null : editAudience}
          tags={tags}
          workflows={items.map((w) => ({ id: w.id, name: w.name, sent: w.stats.sent })).sort((a, b) => b.sent - a.sent)}
          onClose={() => setEditAudience(null)}
          onSaved={(m) => {
            setEditAudience(null);
            show(m);
            load();
          }}
          onError={(m) => show(m, 'err')}
        />
      )}
    </div>
  );
}

function AudienceModal({
  audience,
  tags,
  workflows,
  onClose,
  onSaved,
  onError,
}: {
  audience: Audience | null;
  tags: TagOption[];
  workflows: { id: string; name: string; sent: number }[];
  onClose: () => void;
  onSaved: (message: string) => void;
  onError: (m: string) => void;
}) {
  const [name, setName] = useState(audience?.name || '');
  const [rules, setRules] = useState<AudienceRules>(audience?.rules || { ...EMPTY_RULES });
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await api(audience ? `/api/crm/audiences/${audience.id}` : '/api/crm/audiences', {
        method: audience ? 'PATCH' : 'POST',
        body: JSON.stringify({ name: name.trim(), rules }),
      });
      onSaved(`Saved "${name.trim()}"`);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Save failed');
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!audience) return;
    setBusy(true);
    try {
      await api(`/api/crm/audiences/${audience.id}`, { method: 'DELETE' });
      onSaved(`Deleted "${audience.name}"`);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Delete failed');
      setBusy(false);
    }
  };

  return (
    <Modal title={audience ? 'Edit audience' : 'New audience'} onClose={onClose} wide>
      <div className="flex flex-col gap-5">
        <Field label="Name">
          <TextInput autoFocus={!audience} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Opened the launch email, has not bought" />
        </Field>
        <AudienceBuilder rules={rules} onChange={setRules} tags={tags} workflows={workflows} />
        <div className="flex items-center justify-between mt-2">
          <div>
            {audience &&
              (confirmDelete ? (
                <span className="flex items-center gap-3 text-[13px] text-zinc-400">
                  Delete it? Campaigns already built keep their rules.
                  <GhostBtn danger onClick={remove} disabled={busy}>
                    Delete
                  </GhostBtn>
                  <GhostBtn onClick={() => setConfirmDelete(false)}>Keep</GhostBtn>
                </span>
              ) : (
                <GhostBtn danger onClick={() => setConfirmDelete(true)}>
                  Delete
                </GhostBtn>
              ))}
          </div>
          <div className="flex gap-3">
            <GhostBtn onClick={onClose}>Cancel</GhostBtn>
            <PrimaryBtn onClick={save} disabled={busy || !name.trim()}>
              {busy ? 'Saving…' : 'Save audience'}
            </PrimaryBtn>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function AiComposerModal({
  onClose,
  onDone,
  onError,
}: {
  onClose: () => void;
  onDone: (workflowId: string) => void;
  onError: (m: string) => void;
}) {
  const [brief, setBrief] = useState('');
  const [numEmails, setNumEmails] = useState('5');
  const [offerSlug, setOfferSlug] = useState('');
  const [trigger, setTrigger] = useState('manual');
  const [triggerDetail, setTriggerDetail] = useState('');
  const [drafting, setDrafting] = useState(false);

  const run = async () => {
    setDrafting(true);
    try {
      const trigger_config: Record<string, string> = {};
      if (trigger === 'tag_added' && triggerDetail.trim()) trigger_config.tag = triggerDetail.trim();
      if (trigger === 'form_submitted' && triggerDetail.trim()) trigger_config.form = triggerDetail.trim();

      const res = await api<{ workflow: { id: string } }>('/api/crm/ai/draft-sequence', {
        method: 'POST',
        body: JSON.stringify({
          brief,
          num_emails: Number(numEmails),
          offer_slug: offerSlug.trim() || undefined,
          trigger_type: trigger,
          trigger_config,
        }),
      });
      onDone(res.workflow.id);
    } catch (e) {
      onError(e instanceof Error ? e.message : 'Draft failed');
      setDrafting(false);
    }
  };

  return (
    <Modal title="Brief the AI" onClose={onClose} wide>
      {drafting ? (
        <div className="relative rounded-lg border border-minimal-border">
          <WritingGlow />
          <div className="p-10 text-center">
            <p className="text-sm text-zinc-300">Writing your sequence…</p>
            <p className="text-xs text-zinc-600 mt-2 leading-relaxed">
              Reading your brand brain, studying your offers, drafting every email in your voice.
              <br />
              Usually 30–60 seconds. It lands as a DRAFT for your review.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Field
            label="The brief"
            hint="Talk to it like a senior copywriter. Who is this for, where did they come from, what should they believe by the end, and what's the call to action?"
          >
            <TextArea
              autoFocus
              rows={6}
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              placeholder={
                'e.g. New leads from the newsletter signup on /learn. They\'re founders curious about AI systems but skeptical of hype. Warm them up over ~2 weeks: deliver a quick win with our content, shift them from "AI is a toy" to "AI is leverage", then invite them to book a discovery call. Keep it personal, no corporate voice.'
              }
            />
          </Field>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Emails">
              <Select value={numEmails} onChange={(e) => setNumEmails(e.target.value)}>
                {['3', '4', '5', '6', '7'].map((n) => (
                  <option key={n} value={n}>
                    {n} emails
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Anchor offer (slug)" hint="Optional">
              <TextInput value={offerSlug} onChange={(e) => setOfferSlug(e.target.value)} placeholder="e.g. brave-systems" />
            </Field>
            <Field label="Trigger">
              <Select value={trigger} onChange={(e) => setTrigger(e.target.value)}>
                <option value="manual">Manual (I&apos;ll enroll)</option>
                <option value="lead_created">Every new lead</option>
                <option value="form_submitted">Form submitted</option>
                <option value="tag_added">Tag added</option>
              </Select>
            </Field>
          </div>
          {(trigger === 'tag_added' || trigger === 'form_submitted') && (
            <Field label={trigger === 'tag_added' ? 'Which tag' : 'Which form'} hint="Leave blank to match any">
              <TextInput
                value={triggerDetail}
                onChange={(e) => setTriggerDetail(e.target.value)}
                placeholder={trigger === 'tag_added' ? 'e.g. newsletter' : 'e.g. newsletter'}
              />
            </Field>
          )}
          <div className="flex justify-end gap-3 mt-2">
            <GhostBtn onClick={onClose}>Cancel</GhostBtn>
            <PrimaryBtn onClick={run} disabled={brief.trim().length < 10}>
              Draft sequence
            </PrimaryBtn>
          </div>
        </div>
      )}
    </Modal>
  );
}
