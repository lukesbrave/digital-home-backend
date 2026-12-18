-- Instagram collab posts: up to 3 Instagram usernames invited as
-- collaborators on a post (reel, feed photo or carousel). The publisher
-- passes them on the Instagram media container; each invitee accepts the
-- invite in their Instagram app, after which the post shows on both
-- profiles. Facebook and YouTube targets ignore the list.
--
-- New column only, empty by default. Re-running is a no-op.

alter table public.social_posts
  add column if not exists collaborators text[] not null default '{}';
