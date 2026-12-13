-- Drafts can be deleted without publishing them first, and a deleted idea can
-- no longer be changed.
begin;

-- A draft was never public, so deleting it removes the row outright, unlike
-- delete_published_idea, which keeps a published idea hidden in the table.
create or replace function public.delete_draft_idea(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_ideas_owner() then
    raise exception 'Ideas owner access required' using errcode = '42501';
  end if;

  delete from public.ideas
  where id = p_id and published_at is null and deleted_at is null;

  if not found and exists (
    select 1 from public.ideas where id = p_id and deleted_at is null
  ) then
    -- Published from another device in the meantime: it is no longer a draft.
    raise exception 'The idea is no longer a draft' using errcode = '40001';
  end if;
end;
$$;

revoke all on function public.delete_draft_idea(uuid) from public, anon, authenticated;
grant execute on function public.delete_draft_idea(uuid) to authenticated;

-- Same as in 20261209000000_ideas_english.sql, except that a deleted idea is
-- neither updated nor returned as a successful retry.
create or replace function public.translate_idea(p_id uuid, p_body_en text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.ideas;
begin
  if not public.is_ideas_owner() then
    raise exception 'Ideas owner access required' using errcode = '42501';
  end if;

  if p_body_en is null or p_body_en !~ '[^[:space:]]' then
    raise exception 'The English version is required' using errcode = '22023';
  end if;

  update public.ideas
  set body_en = p_body_en, revision = revision + 1, updated_at = now()
  where id = p_id and published_at is not null and deleted_at is null
  returning * into saved;

  if not found then
    -- A repeated request can succeed after the first response was lost.
    select * into saved from public.ideas
    where id = p_id and published_at is not null and deleted_at is null and body_en = p_body_en;
    if not found then
      raise exception 'The published idea could not be found' using errcode = '40001';
    end if;
  end if;

  return to_jsonb(saved);
end;
$$;

revoke all on function public.translate_idea(uuid, text) from public, anon, authenticated;
grant execute on function public.translate_idea(uuid, text) to authenticated;

commit;
