'use client';

/**
 * "Update available" notice in the sidebar. Asks this Home's own
 * /api/home/update at most twice a day and shows a small card when a newer
 * starter release is published. Hiding it lasts until the next release.
 */
import { useEffect, useState } from 'react';

type Status = {
  update_available: boolean;
  current: string | null;
  latest: string | null;
  kind: 'fix' | 'feature' | 'major' | null;
  notes_url: string | null;
  agent_request: string | null;
};

const CACHE_KEY = 'dh-update';
const HIDE_KEY = 'dh-update-hidden';
const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;

const KIND_LINE = {
  fix: 'Fixes only. Safe to take.',
  feature: 'New features. Nothing is removed.',
  major: 'A bigger release. Read the notes first.',
} as const;

function read<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) || 'null') as T | null; } catch { return null; }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

export function UpdateNotice({ collapsed }: { collapsed: boolean }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    const show = (s: Status | null) => {
      if (live && s?.update_available && s.latest && read<string>(HIDE_KEY) !== s.latest) setStatus(s);
    };
    const cached = read<{ at: number; status: Status }>(CACHE_KEY);
    if (cached && Date.now() - cached.at < CHECK_EVERY_MS) {
      show(cached.status);
      return;
    }
    fetch('/api/home/update')
      .then((r) => (r.ok ? r.json() : null))
      .then((s: (Status & { checked?: boolean }) | null) => {
        if (!s) return;
        // An unreachable check is not remembered, so the next page load tries again.
        if (s.checked) write(CACHE_KEY, { at: Date.now(), status: s });
        show(s);
      })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  if (!status?.latest) return null;

  const hide = () => {
    write(HIDE_KEY, status.latest);
    setStatus(null);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(status.agent_request ?? '');
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {}
  };

  if (collapsed) {
    return (
      <a
        href={status.notes_url ?? '#'}
        target="_blank"
        rel="noreferrer"
        title={`Update available: version ${status.latest}`}
        className="mx-3 mb-2 flex justify-center rounded-lg px-3 py-2 hover:bg-minimal-row transition-colors"
      >
        <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5 shrink-0 text-emerald-400" viewBox="0 0 256 256" fill="currentColor">
          <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm37.66-93.66a8,8,0,0,1-11.32,11.32L136,115.31V168a8,8,0,0,1-16,0V115.31l-18.34,18.35a8,8,0,0,1-11.32-11.32l32-32a8,8,0,0,1,11.32,0Z" />
        </svg>
      </a>
    );
  }

  return (
    <div className="mx-3 mb-2 rounded-lg border border-minimal-border bg-minimal-row p-3" role="status">
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
        <span className="text-[13px] font-semibold text-white">Update available</span>
      </div>
      <p className="mt-1.5 text-[12px] leading-snug text-minimal-muted">
        Version {status.latest} is out. You&apos;re on {status.current}.
        {status.kind ? ` ${KIND_LINE[status.kind]}` : ''}
      </p>
      <div className="mt-2.5 flex flex-col gap-1.5">
        {status.notes_url && (
          <a
            href={status.notes_url}
            target="_blank"
            rel="noreferrer"
            className="rounded-md bg-white px-2.5 py-1.5 text-center text-[12px] font-medium hover:opacity-90"
          >
            {/* The span carries the colour: the global link colour outranks a class on the link itself. */}
            <span className="text-black">See what&apos;s new</span>
          </a>
        )}
        <button
          onClick={copy}
          title="Copies a message you can paste to your agent"
          className="rounded-md border border-minimal-border px-2.5 py-1.5 text-[12px] font-medium text-white hover:bg-minimal-bg transition-colors"
        >
          {copied ? 'Copied. Paste it to your agent' : 'Copy request for my agent'}
        </button>
        <button onClick={hide} className="text-[11px] text-minimal-muted hover:text-white">
          Hide until the next release
        </button>
      </div>
    </div>
  );
}
