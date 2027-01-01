-- Reader comments for blog articles (public.post_comments).
-- Visitors can read visible comments and submit new comments without signing in.
-- Optional email addresses are never readable by anonymous visitors or non-owner accounts
-- (enforced via column-level SELECT grants). Only the site owner (public.is_ideas_owner())
-- can delete comments.
-- Idempotent: safe to re-run in the Supabase SQL Editor.
begin;

create table if not exists public.post_comments (
  id uuid primary key default gen_random_uuid(),
  post_slug text not null check (
    post_slug ~ '^[a-z][a-z0-9-]{0,59}$'
    and post_slug not in ('category', 'page')
  ),
  author_name text not null check (
    char_length(btrim(author_name)) between 1 and 40
  ),
  author_url text check (
    author_url is null
    or (char_length(author_url) <= 200 and author_url ~ '^https?://[^[:space:]]+$')
  ),
  author_email text check (
    author_email is null
    or (char_length(author_email) <= 120 and author_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
  ),
  body text not null check (
    char_length(btrim(body)) between 1 and 2000
  ),
  locale text not null default 'zh' check (locale in ('zh', 'en')),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists post_comments_by_slug
  on public.post_comments (post_slug, created_at asc, id asc)
  where deleted_at is null;

create index if not exists post_comments_recent
  on public.post_comments (created_at desc, id desc)
  where deleted_at is null;

create or replace function public.normalize_post_comment()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.author_name := btrim(new.author_name);
  new.body := btrim(new.body);
  new.author_url := nullif(btrim(coalesce(new.author_url, '')), '');
  new.author_email := nullif(btrim(coalesce(new.author_email, '')), '');
  return new;
end;
$$;

drop trigger if exists post_comments_normalize on public.post_comments;
create trigger post_comments_normalize
  before insert on public.post_comments
  for each row execute function public.normalize_post_comment();

alter table public.post_comments enable row level security;

revoke all on table public.post_comments from public, anon, authenticated;

-- Column-level SELECT keeps author_email private from visitors and non-owner accounts.
grant select (id, post_slug, author_name, author_url, body, locale, created_at)
  on table public.post_comments to anon, authenticated;

grant insert (post_slug, author_name, author_url, author_email, body, locale)
  on table public.post_comments to anon, authenticated;

grant delete on table public.post_comments to authenticated;

drop policy if exists "Anyone can read visible comments" on public.post_comments;
create policy "Anyone can read visible comments"
  on public.post_comments for select to anon, authenticated
  using (deleted_at is null);

drop policy if exists "Anyone can post a comment" on public.post_comments;
create policy "Anyone can post a comment"
  on public.post_comments for insert to anon, authenticated
  with check (deleted_at is null);

drop policy if exists "The owner can delete comments" on public.post_comments;
create policy "The owner can delete comments"
  on public.post_comments for delete to authenticated
  using ((select public.is_ideas_owner()));

commit;
