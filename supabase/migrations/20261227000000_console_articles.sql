-- 文章 (articles) are written, edited, taken offline, put back and deleted from the owner's console too. This migration
-- follows 20261225000000_console_curiosities.sql, which must have run first (it stops, changing nothing, if it has
-- not). It also brings what 20261226000000_console_about.sql adds, when that one has not run, so one paste brings the
-- database up to date whichever of the two came before. It lets a draft be an article (both its files whole), lets an
-- article's new images wait in the private uploads bucket until they are published, and tells the console and the
-- publish function that the database has it, so a page, function or database a step behind keeps everything else
-- working and says what is missing for 文章. It changes nothing of Ideas, and none of the existing drafts, publish
-- records, uploads or policies.
begin;

do $$
begin
  if to_regprocedure('public.console_capabilities()') is null
    or not exists (select 1 from storage.buckets where id = 'console-uploads') then
    raise exception 'Run 20261225000000_console_curiosities.sql first, then this migration.' using errcode = '55000';
  end if;
end;
$$;

-- Drafts may be articles, keyed by their address (the file name), besides goals, videos, facts and the profile (of
-- which there is one, keyed "profile").
alter table public.console_drafts
  drop constraint if exists console_drafts_kind_check,
  drop constraint if exists console_drafts_profile_key_check;
alter table public.console_drafts
  add constraint console_drafts_kind_check check (kind in ('list100', 'video', 'fact', 'profile', 'article')),
  add constraint console_drafts_profile_key_check check (kind <> 'profile' or item_key = 'profile'),
  add constraint console_drafts_article_key_check check (
    kind <> 'article' or (item_key ~ '^[a-z][a-z0-9-]{0,59}$' and item_key not in ('category', 'page'))
  );

-- An article's draft holds both its files whole, so it may take up to 1 MB; every other draft stays within 16 KB.
alter table public.console_drafts drop constraint if exists console_drafts_data_check;
alter table public.console_drafts add constraint console_drafts_data_check check (
  jsonb_typeof(data) = 'object' and octet_length(data::text) <= case when kind = 'article' then 1048576 else 16384 end
);

-- An article's images may be GIFs, kept as they are so they keep moving; WebP and JPEG as before, 500 KB at most.
update storage.buckets
set allowed_mime_types = array['image/webp', 'image/jpeg', 'image/gif']
where id = 'console-uploads';

-- A new avatar waits in the uploads bucket as avatars/avatar-<the first 12 hex digits of its SHA-256>.jpg or .webp, as
-- 20261226000000_console_about.sql lets it; added here only when that migration has not run.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects' and policyname = 'The owner adds console avatar uploads'
  ) then
    execute $policy$
      create policy "The owner adds console avatar uploads"
        on storage.objects for insert to authenticated
        with check (
          bucket_id = 'console-uploads' and (select public.is_site_owner())
          and name ~ '^avatars/avatar-[0-9a-f]{12}\.(webp|jpg)$'
        )
    $policy$;
  end if;
end;
$$;

-- An article's new image waits in the uploads bucket until it is published, named as the file will be on the site:
-- posts/<the article's address>/<the first 12 hex digits of its SHA-256>.webp, .jpg or .gif. Only the owner adds
-- them; the existing policies already let only the owner read and delete in this bucket, and nothing updates.
create policy "The owner adds console article images"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'console-uploads' and (select public.is_site_owner())
    and name ~ '^posts/[a-z][a-z0-9-]{0,59}/[0-9a-f]{12}\.(webp|jpg|gif)$'
    and split_part(name, '/', 2) not in ('category', 'page')
  );

-- The database's version for the console and the publish function: 5 has articles and their images.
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
  return jsonb_build_object(
    'version', 5, 'kinds', jsonb_build_array('list100', 'video', 'fact', 'profile', 'article'), 'uploads', 'console-uploads'
  );
end;
$$;

revoke all on function public.console_capabilities() from public, anon, authenticated;
grant execute on function public.console_capabilities() to authenticated;

commit;
