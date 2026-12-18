'use client';

/**
 * The audience builder: pick who gets an email in plain rules and watch the
 * count move. Controlled (rules in, rules out) so the campaign screen and the
 * saved-audience editor share it. The count comes from the same code that
 * enrols at launch (POST /api/crm/audiences/preview), so it is the number that
 * will actually be emailed: unsubscribed, bounced and suppressed leads are
 * already taken out and shown as such.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ENGAGEMENT_KINDS,
  LEAD_STATUSES,
  isEveryone,
  type AudienceRules,
  type EngagementKind,
} from '@/lib/crm/audience-rules';
import { api, leadName, Select, TagChip, TextInput } from '@/components/crm/kit';

export type TagOption = { name: string; count: number };
export type WorkflowOption = { id: string; name: string; sent: number };

export type AudiencePreview = {
  count: number;
  matched: number;
  excluded_unsubscribed: number;
  excluded_suppressed: number;
  sample: { id: string; email: string; first_name: string | null; last_name: string | null }[];
};

const ENGAGEMENT_LABELS: Record<EngagementKind, string> = {
  opened: 'Opened',
  clicked: 'Clicked a link in',
  sent: 'Was sent',
  not_opened: 'Was sent but did not open',
  not_sent: 'Was never sent',
};

function TagPicker({
  value,
  onChange,
  tags,
  placeholder,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  tags: TagOption[];
  placeholder: string;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const options = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tags.filter((t) => !value.includes(t.name) && (!q || t.name.toLowerCase().includes(q))).slice(0, 8);
  }, [query, tags, value]);

  const add = (name: string) => {
    const t = name.trim();
    if (t && !value.includes(t)) onChange([...value, t]);
    setQuery('');
    // Close the list so it does not sit over the next rule; typing reopens it.
    setOpen(false);
  };

  return (
    <div className="relative">
      <div className="flex flex-wrap items-center gap-1.5">
        {value.map((t) => (
          <TagChip key={t} tag={t} onRemove={() => onChange(value.filter((x) => x !== t))} />
        ))}
        <TextInput
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && query.trim()) {
              e.preventDefault();
              add(options[0]?.name || query);
            }
          }}
          placeholder={value.length ? 'Add another…' : placeholder}
          className="!w-48 !py-1.5 !text-[13px]"
        />
      </div>
      {open && options.length > 0 && (
        <div className="absolute z-20 mt-1 w-72 border border-minimal-border bg-minimal-bg rounded-lg shadow-xl py-1 max-h-64 overflow-y-auto">
          {options.map((t) => (
            <button
              key={t.name}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => add(t.name)}
              className="w-full flex items-center justify-between gap-4 px-3 py-1.5 text-left text-[13px] text-zinc-300 hover:bg-minimal-row"
            >
              <span className="truncate">{t.name}</span>
              <span className="text-xs text-zinc-600 shrink-0">{t.count.toLocaleString()}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[150px_1fr] gap-4 py-3 border-b border-minimal-border last:border-b-0">
      <div>
        <p className="text-[13px] font-medium text-zinc-300">{label}</p>
        {hint && <p className="text-xs text-zinc-600 mt-0.5 leading-snug">{hint}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function AudienceBuilder({
  rules,
  onChange,
  tags,
  workflows,
  onPreview,
}: {
  rules: AudienceRules;
  onChange: (next: AudienceRules) => void;
  tags: TagOption[];
  workflows: WorkflowOption[];
  /** Told the latest count so the page around it can use the number. */
  onPreview?: (preview: AudiencePreview | null) => void;
}) {
  const [preview, setPreview] = useState<AudiencePreview | null>(null);
  const [counting, setCounting] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const hasMore = !!(rules.tags_all.length || rules.statuses.length || rules.created_after || rules.created_before);
  const [more, setMore] = useState(hasMore);
  const seq = useRef(0);
  const onPreviewRef = useRef(onPreview);
  useEffect(() => {
    onPreviewRef.current = onPreview;
  }, [onPreview]);

  const key = JSON.stringify(rules);
  useEffect(() => {
    const mine = ++seq.current;
    setCounting(true);
    const timer = setTimeout(async () => {
      try {
        const res = await api<AudiencePreview>('/api/crm/audiences/preview', {
          method: 'POST',
          body: JSON.stringify({ rules: JSON.parse(key) }),
        });
        if (mine !== seq.current) return;
        setPreview(res);
        setError(null);
        onPreviewRef.current?.(res);
      } catch (e) {
        if (mine !== seq.current) return;
        setError(e instanceof Error ? e.message : 'Count failed');
        setPreview(null);
        onPreviewRef.current?.(null);
      } finally {
        if (mine === seq.current) setCounting(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [key]);

  const set = (patch: Partial<AudienceRules>) => onChange({ ...rules, ...patch });
  const sentWorkflows = workflows.filter((w) => w.sent > 0);

  return (
    <div className="grid grid-cols-[1fr_260px] gap-6">
      <div className="border border-minimal-border rounded-lg px-5">
        <Row label="Tagged" hint="Anyone with at least one of these.">
          <TagPicker value={rules.tags_any} onChange={(v) => set({ tags_any: v })} tags={tags} placeholder="Any tag (everyone)" />
        </Row>
        <Row label="But not tagged" hint="Leave these people out.">
          <TagPicker value={rules.tags_none} onChange={(v) => set({ tags_none: v })} tags={tags} placeholder="Nobody left out" />
        </Row>
        <Row label="Earlier emails" hint="What they did with something you already sent.">
          <div className="flex flex-col gap-2">
            {rules.engagement.map((rule, i) => (
              <div key={i} className="grid grid-cols-[1fr_auto] items-center gap-2">
                <Select
                  value={rule.kind}
                  onChange={(e) =>
                    set({
                      engagement: rules.engagement.map((r, j) => (j === i ? { ...r, kind: e.target.value as EngagementKind } : r)),
                    })
                  }
                  className="!py-1.5 !text-[13px]"
                >
                  {ENGAGEMENT_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {ENGAGEMENT_LABELS[k]}
                    </option>
                  ))}
                </Select>
                <button
                  type="button"
                  title="Remove this rule"
                  onClick={() => set({ engagement: rules.engagement.filter((_, j) => j !== i) })}
                  className="text-zinc-600 hover:text-red-400 text-lg leading-none px-1"
                >
                  ×
                </button>
                <Select
                  value={rule.workflow_id}
                  onChange={(e) =>
                    set({ engagement: rules.engagement.map((r, j) => (j === i ? { ...r, workflow_id: e.target.value } : r)) })
                  }
                  className="col-span-2 !py-1.5 !text-[13px]"
                >
                  {!workflows.some((w) => w.id === rule.workflow_id) && <option value={rule.workflow_id}>An archived email</option>}
                  {sentWorkflows.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.sent.toLocaleString()} sent)
                    </option>
                  ))}
                </Select>
              </div>
            ))}
            {sentWorkflows.length > 0 ? (
              <button
                type="button"
                onClick={() => set({ engagement: [...rules.engagement, { kind: 'opened', workflow_id: sentWorkflows[0].id }] })}
                className="self-start text-[13px] text-minimal-muted hover:text-white"
              >
                + Add a rule
              </button>
            ) : (
              <p className="text-[13px] text-zinc-600">Nothing has been sent yet.</p>
            )}
          </div>
        </Row>
        {more ? (
          <>
            <Row label="Has all of" hint="Must carry every one of these tags.">
              <TagPicker value={rules.tags_all} onChange={(v) => set({ tags_all: v })} tags={tags} placeholder="No extra tags required" />
            </Row>
            <Row label="Lead status">
              <div className="flex flex-wrap gap-1.5">
                {LEAD_STATUSES.map((s) => {
                  const on = rules.statuses.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => set({ statuses: on ? rules.statuses.filter((x) => x !== s) : [...rules.statuses, s] })}
                      className={`text-xs font-medium capitalize px-2.5 py-1 rounded-full border transition-colors ${
                        on ? 'border-white text-white' : 'border-minimal-border text-minimal-muted hover:text-white'
                      }`}
                    >
                      {s}
                    </button>
                  );
                })}
              </div>
            </Row>
            <Row label="Joined" hint="When they became a lead.">
              <div className="flex items-center gap-2 text-[13px] text-zinc-500">
                <span>after</span>
                <TextInput
                  type="date"
                  value={rules.created_after?.slice(0, 10) || ''}
                  onChange={(e) => set({ created_after: e.target.value ? new Date(e.target.value).toISOString() : null })}
                  className="!w-40 !py-1.5 !text-[13px]"
                />
                <span>before</span>
                <TextInput
                  type="date"
                  value={rules.created_before?.slice(0, 10) || ''}
                  onChange={(e) => set({ created_before: e.target.value ? new Date(e.target.value).toISOString() : null })}
                  className="!w-40 !py-1.5 !text-[13px]"
                />
              </div>
            </Row>
          </>
        ) : (
          <div className="py-3">
            <button type="button" onClick={() => setMore(true)} className="text-[13px] text-minimal-muted hover:text-white">
              More rules: required tags, lead status, join date
            </button>
          </div>
        )}
      </div>

      <div className="border border-minimal-border rounded-lg p-5 self-start">
        <p className="text-xs font-medium text-minimal-muted">This audience</p>
        {error ? (
          <p className="text-[13px] text-red-400 mt-3 leading-relaxed">{error}</p>
        ) : (
          <>
            <p className={`text-4xl font-semibold text-white mt-2 tabular-nums ${counting ? 'opacity-40' : ''}`}>
              {preview ? preview.count.toLocaleString() : '…'}
            </p>
            <p className="text-[13px] text-zinc-400 mt-1">
              {isEveryone(rules) ? 'people: everyone you can email' : preview?.count === 1 ? 'person' : 'people'}
            </p>
            {preview && (preview.excluded_unsubscribed > 0 || preview.excluded_suppressed > 0) && (
              <p className="text-xs text-zinc-600 mt-3 leading-relaxed">
                {preview.matched.toLocaleString()} match. Left out automatically:{' '}
                {[
                  preview.excluded_unsubscribed > 0 && `${preview.excluded_unsubscribed.toLocaleString()} unsubscribed or bounced`,
                  preview.excluded_suppressed > 0 && `${preview.excluded_suppressed.toLocaleString()} on a suppressed list`,
                ]
                  .filter(Boolean)
                  .join(', ')}
                .
              </p>
            )}
            {preview && preview.sample.length > 0 && (
              <div className="mt-4 pt-4 border-t border-minimal-border">
                <p className="text-xs font-medium text-minimal-muted mb-2">Including</p>
                {preview.sample.map((l) => (
                  <p key={l.id} className="text-[13px] text-zinc-400 truncate leading-relaxed" title={l.email}>
                    {leadName(l)}
                  </p>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
