-- Each idea keeps its Chinese original and, once translated, an English
-- version beside it. The English timeline shows body_en when it exists and
-- falls back to the Chinese text otherwise.
begin;

alter table public.ideas
  add column if not exists body_en text
  check (body_en is null or (char_length(body_en) between 1 and 500 and body_en ~ '[^[:space:]]'));

-- Replace the old signature rather than overload it: PostgREST cannot choose
-- between two same-named functions, and a page cached before this migration
-- still calls write_idea with four arguments, which the new default covers.
drop function if exists public.write_idea(uuid, text, boolean, integer);
drop function if exists public.write_idea(uuid, text, boolean, integer, text);

create function public.write_idea(
  p_id uuid, p_body text, p_publish boolean, p_revision integer, p_body_en text default null
)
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

  if p_publish is null then
    raise exception 'Publish intent is required' using errcode = '22023';
  end if;

  if p_body_en is not null and p_body_en !~ '[^[:space:]]' then
    raise exception 'The English version cannot be blank' using errcode = '22023';
  end if;

  if p_revision is null then
    insert into public.ideas (id, body, body_en, published_at)
    values (p_id, p_body, p_body_en, case when p_publish then now() end)
    on conflict (id) do nothing
    returning * into saved;
  else
    update public.ideas
    set body = p_body, body_en = p_body_en, revision = revision + 1, updated_at = now(),
        published_at = case when p_publish then now() end
    where id = p_id and revision = p_revision and published_at is null
    returning * into saved;
  end if;

  if not found then
    -- A repeated request can succeed after the first response was lost.
    select * into saved from public.ideas
    where id = p_id and revision = coalesce(p_revision, 0) + 1
      and body = p_body and body_en is not distinct from p_body_en
      and (published_at is not null) = p_publish;
    if not found then
      raise exception 'The draft changed or was published' using errcode = '40001';
    end if;
  end if;

  return to_jsonb(saved);
end;
$$;

revoke all on function public.write_idea(uuid, text, boolean, integer, text) from public, anon, authenticated;
grant execute on function public.write_idea(uuid, text, boolean, integer, text) to authenticated;

-- Published text is never rewritten by write_idea, so an English version added
-- later gets its own entry point. It leaves the Chinese original untouched.
create function public.translate_idea(p_id uuid, p_body_en text)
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
  where id = p_id and published_at is not null
  returning * into saved;

  if not found then
    -- A repeated request can succeed after the first response was lost.
    select * into saved from public.ideas
    where id = p_id and published_at is not null and body_en = p_body_en;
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
