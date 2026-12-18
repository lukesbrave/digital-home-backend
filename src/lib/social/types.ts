import type { Tables } from "@/types/database";

export type SocialAccount = Tables<"social_accounts">;
export type SocialPost = Tables<"social_posts">;
export type SocialTarget = Tables<"social_post_targets">;
export type SocialMetric = Tables<"social_metrics">;
export type SocialMedia = Tables<"social_post_media">;

/** Image posts: 1 slide = a single feed photo, 2–10 = a carousel (IG's cap).
 *  Both shapes share the 'carousel' post_type — the slide count decides. */
export const CAROUSEL_MIN_SLIDES = 1;
export const CAROUSEL_MAX_SLIDES = 10;
/** Platforms that can take a carousel — YouTube has no analogue and gets skipped. */
export const CAROUSEL_PLATFORMS: SocialPlatform[] = ["instagram", "facebook"];

export type SocialPlatform = SocialAccount["platform"];

/** Instagram collab posts: Meta takes up to 3 usernames per post
 *  (feed photos, Reels and carousels; never Stories). */
export const IG_MAX_COLLABORATORS = 3;
const IG_USERNAME = /^[a-z0-9._]{1,30}$/;

/** Clean a collaborators list from a request: accepts an array or a
 *  comma/space separated string, strips "@" and instagram.com/ prefixes,
 *  lowercases and de-duplicates. Returns an error message for anything that
 *  isn't a plausible Instagram username or exceeds Meta's cap. */
export function parseCollaborators(
  input: unknown
): { ok: true; value: string[] } | { ok: false; error: string } {
  if (input === null || input === undefined || input === "") return { ok: true, value: [] };
  const raw = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[\s,]+/)
      : null;
  if (!raw) return { ok: false, error: "collaborators must be a list of Instagram usernames" };
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return { ok: false, error: "collaborators must be a list of Instagram usernames" };
    }
    const name = item
      .trim()
      .replace(/^https?:\/\/(www\.)?instagram\.com\//i, "")
      .replace(/^@/, "")
      .replace(/\/+$/, "")
      .toLowerCase();
    if (!name) continue;
    if (!IG_USERNAME.test(name)) {
      return { ok: false, error: `"${item}" isn't a valid Instagram username` };
    }
    if (!out.includes(name)) out.push(name);
  }
  if (out.length > IG_MAX_COLLABORATORS) {
    return { ok: false, error: `Instagram allows at most ${IG_MAX_COLLABORATORS} collaborators per post` };
  }
  return { ok: true, value: out };
}

/** A Reel's custom cover (social_posts.thumbnail_url): a public https image
 *  URL Instagram pulls as `cover_url`. Empty means no cover: Instagram uses
 *  the video's own frame, as before. */
export function parseCoverUrl(
  input: unknown
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (input === null || input === undefined) return { ok: true, value: null };
  if (typeof input !== "string") return { ok: false, error: "thumbnail_url must be an image URL" };
  const value = input.trim();
  if (!value) return { ok: true, value: null };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: "thumbnail_url must be a full https URL" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, error: "thumbnail_url must be a public https URL (Instagram fetches it)" };
  }
  return { ok: true, value };
}

/** What a platform publish step reports back to the publisher engine. */
export type PublishStep =
  | { state: "processing"; ref: Record<string, unknown> } // platform still ingesting; carry ref to next tick
  | { state: "published"; externalId: string; externalUrl: string | null }
  | { state: "failed"; error: string; retryable?: boolean };

/** Normalized per-video performance numbers; raw platform payload kept alongside. */
export interface MetricSnapshot {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  reach: number;
  raw: Record<string, unknown>;
}

export const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  instagram: "Instagram Reels",
  facebook: "Facebook Reels",
  youtube: "YouTube Shorts",
};
