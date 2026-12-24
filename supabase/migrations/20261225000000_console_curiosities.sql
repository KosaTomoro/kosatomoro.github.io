-- 没用的小玩意 (videos and small facts) are edited and published from the owner's console too, a video with its
-- cover. This migration follows 20261224000000_console_publishing.sql, which must have run first: it lets drafts be
-- videos and facts, keeps a new cover private in a Storage bucket until it is published, and tells the console and
-- the publish function that the database has it, so a page, function or database one step behind keeps List100
-- working and says what is missing for the rest. It changes nothing of Ideas, and none of List100's drafts or records.
begin;

-- Drafts may now be videos (keyed by the YouTube ID) and facts (keyed by their id) as well as List100 goals.
alter table public.console_drafts drop constraint if exists console_drafts_kind_check;
alter table public.console_drafts
  add constraint console_drafts_kind_check check (kind in ('list100', 'video', 'fact')),
  add constraint console_drafts_video_key_check check (kind <> 'video' or item_key ~ '^[A-Za-z0-9_-]{11}$'),
  add constraint console_drafts_fact_key_check check (kind <> 'fact' or item_key ~ '^[1-9][0-9]{0,8}$');

-- A new cover waits here until it is published, named as the file will be on the site:
-- covers/<YouTube ID>-<the first 12 hex digits of its SHA-256>.webp or .jpg. Only the owner reads, adds or deletes
-- these; the same name always holds the same bytes, so nothing is ever replaced. Storage refuses anything but WebP and
-- JPEG and anything over 500 KB, and the publish function checks every file's bytes again before it commits one.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('console-uploads', 'console-uploads', false, 512000, array['image/webp', 'image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = 512000, allowed_mime_types = array['image/webp', 'image/jpeg'];

create policy "The owner reads console uploads"
  on storage.objects for select to authenticated
  using (bucket_id = 'console-uploads' and (select public.is_site_owner()));

create policy "The owner adds console uploads"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'console-uploads' and (select public.is_site_owner())
    and name ~ '^covers/[A-Za-z0-9_-]{11}-[0-9a-f]{12}\.(webp|jpg)$'
  );

create policy "The owner deletes console uploads"
  on storage.objects for delete to authenticated
  using (bucket_id = 'console-uploads' and (select public.is_site_owner()));

-- Whether the database has this migration, and what the console may edit. The console and the publish function ask,
-- so a database without it keeps 没用的小玩意 read-only while List100 works as before.
create function public.console_capabilities()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  return jsonb_build_object('version', 3, 'kinds', jsonb_build_array('list100', 'video', 'fact'), 'uploads', 'console-uploads');
end;
$$;

revoke all on function public.console_capabilities() from public, anon, authenticated;
grant execute on function public.console_capabilities() to authenticated;

commit;
