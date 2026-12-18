/**
 * Update notice. A Home is the member's own copy, so nothing can be pushed to
 * it. Instead the Home asks GitHub which starter release is the latest and
 * compares that with the version it was built from.
 *
 * The check follows the public "latest release" redirect. It sends no key, no
 * address and nothing about the member or the Home, and it never downloads or
 * installs anything. Any failure means "no notice". Set HOME_UPDATE_CHECK=off
 * to switch it off.
 */
export const RELEASES_URL = 'https://github.com/lukesbrave/digital-home-backend/releases';

export type UpdateKind = 'fix' | 'feature' | 'major';
export type UpdateStatus = {
  format: 'home_update_v1';
  /** False when the check is off, the build has no version, or GitHub could not be reached. */
  checked: boolean;
  current: string | null;
  latest: string | null;
  update_available: boolean;
  kind: UpdateKind | null;
  notes_url: string | null;
  /** A line the member can hand to their agent. */
  agent_request: string | null;
};

type Parts = [number, number, number];

/** Published releases only: `3.1.0` or `v3.1.0`. Anything else is not a version. */
export function parseVersion(value: string | null | undefined): Parts | null {
  const m = /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec((value ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** The release tag from GitHub's redirect, and only for this repository's release pages. */
export function tagFromLocation(location: string | null | undefined): string | null {
  if (!location) return null;
  let url: URL;
  try { url = new URL(location, RELEASES_URL); } catch { return null; }
  if (url.origin !== new URL(RELEASES_URL).origin) return null;
  const prefix = `${new URL(RELEASES_URL).pathname}/tag/`;
  if (!url.pathname.startsWith(prefix)) return null;
  const tag = url.pathname.slice(prefix.length);
  return parseVersion(tag) ? tag : null;
}

export function updateStatus(current: string | null, latestTag: string | null): UpdateStatus {
  const now = parseVersion(current);
  const next = parseVersion(latestTag);
  const base: UpdateStatus = {
    format: 'home_update_v1', checked: !!(now && next), current: now ? now.join('.') : null,
    latest: next ? next.join('.') : null, update_available: false, kind: null, notes_url: null, agent_request: null,
  };
  if (!now || !next) return base;
  const at = next.findIndex((n, i) => n !== now[i]);
  if (at === -1 || next[at] < now[at]) return base;
  const latest = next.join('.');
  return {
    ...base,
    update_available: true,
    kind: (['major', 'feature', 'fix'] as const)[at],
    notes_url: `${RELEASES_URL}/tag/v${latest}`,
    agent_request:
      `Digital Home starter ${latest} is out and my backend is on ${base.current}. ` +
      `Read the release notes and UPGRADE.md for v${latest}, tell me in plain words what changes for me, ` +
      'then prepare the upgrade on a separate branch and show me before anything goes live.',
  };
}

/** Ask GitHub for the latest published release tag. Null on any failure. */
export async function fetchLatestTag(fetchImpl: typeof fetch = fetch, timeoutMs = 4000): Promise<string | null> {
  try {
    const res = await fetchImpl(`${RELEASES_URL}/latest`, {
      method: 'GET', redirect: 'manual', headers: { 'User-Agent': 'digital-home-backend' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status < 300 || res.status > 399) return null;
    return tagFromLocation(res.headers.get('location'));
  } catch {
    return null;
  }
}

export function updateCheckEnabled(setting: string | undefined): boolean {
  return !['off', 'false', '0', 'no'].includes((setting ?? '').trim().toLowerCase());
}

export async function checkForUpdate(current: string | null, setting: string | undefined, fetchImpl: typeof fetch = fetch): Promise<UpdateStatus> {
  if (!updateCheckEnabled(setting) || !parseVersion(current)) return updateStatus(current, null);
  return updateStatus(current, await fetchLatestTag(fetchImpl));
}
