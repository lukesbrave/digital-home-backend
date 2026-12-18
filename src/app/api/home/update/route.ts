/**
 * GET /api/home/update — is a newer starter release published?
 * Compares the version this Home was built from with the latest public
 * release. Read-only: it never downloads or installs anything. See
 * src/lib/home/update.ts for what the check does and does not send.
 */
import { NextRequest, NextResponse } from 'next/server';
import { authenticateSessionOrApiKey, unauthorizedResponse } from '@/lib/api/auth';
import type { BuildManifest } from '@/lib/home/contract';
import { checkForUpdate } from '@/lib/home/update';

export async function GET(request: NextRequest) {
  const auth = await authenticateSessionOrApiKey(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);
  let manifest: BuildManifest | null = null;
  try { manifest = JSON.parse(process.env.HOME_BUILD_MANIFEST || 'null'); } catch {}
  const status = await checkForUpdate(manifest?.version ?? null, process.env.HOME_UPDATE_CHECK);
  return NextResponse.json(status, { headers: { 'Cache-Control': 'no-store' } });
}
