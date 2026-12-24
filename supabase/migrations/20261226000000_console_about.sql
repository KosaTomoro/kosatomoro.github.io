-- 关于 (the home page's profile and avatar) is edited and published from the owner's console too. This migration
-- follows 20261225000000_console_curiosities.sql, which must have run first (it stops, changing nothing, if it has not):
-- it lets a draft be the profile, lets a new avatar wait in the private uploads bucket until it is published, and tells
-- the console and the publish function that the database has it, so a page, function or database a step behind keeps
-- List100, videos and facts working and says what is missing for 关于. It changes nothing of Ideas, and none of the
-- existing drafts, publish records, uploads or policies.
begin;

do $$
begin
  if to_regprocedure('public.console_capabilities()') is null
    or not exists (select 1 from storage.buckets where id = 'console-uploads') then
    raise exception 'Run 20261225000000_console_curiosities.sql first, then this migration.' using errcode = '55000';
  end if;
end;
$$;

-- Drafts may now be the profile, of which there is one, keyed "profile".
alter table public.console_drafts drop constraint if exists console_drafts_kind_check;
alter table public.console_drafts
  add constraint console_drafts_kind_check check (kind in ('list100', 'video', 'fact', 'profile')),
  add constraint console_drafts_profile_key_check check (kind <> 'profile' or item_key = 'profile');

-- A new avatar waits in the uploads bucket until it is published, named as the file will be on the site:
-- avatars/avatar-<the first 12 hex digits of its SHA-256>.jpg (the social card) and .webp (the page). Only the owner
-- adds them; the existing policies already let only the owner read and delete in this bucket, and nothing updates.
create policy "The owner adds console avatar uploads"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'console-uploads' and (select public.is_site_owner())
    and name ~ '^avatars/avatar-[0-9a-f]{12}\.(webp|jpg)$'
  );

-- The database's version for the console and the publish function: 4 has the profile and its avatars.
create or replace function public.console_capabilities()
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
  return jsonb_build_object('version', 4, 'kinds', jsonb_build_array('list100', 'video', 'fact', 'profile'), 'uploads', 'console-uploads');
end;
$$;

revoke all on function public.console_capabilities() from public, anon, authenticated;
grant execute on function public.console_capabilities() to authenticated;

commit;
