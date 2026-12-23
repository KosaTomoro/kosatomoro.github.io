-- The owner's console publishes content through a Supabase Edge Function (supabase/functions/console-publish), which
-- commits to the GitHub repository as the console's GitHub App for the signed-in owner. This migration keeps the
-- owner's unpublished work, one private draft per content item, and a record of every publish. It follows Ideas: row
-- level security, no direct write grants, owner-checked functions, and a revision against overwriting. It adds and
-- changes nothing of Ideas.
begin;

-- The console's owner is the Ideas owner.
create function public.is_site_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_ideas_owner();
$$;

revoke all on function public.is_site_owner() from public, anon, authenticated;
grant execute on function public.is_site_owner() to authenticated;

-- One draft per content item: the whole item as it will be published (data), and the item as it was on main when the
-- editing began (base; null for a new item), against which the publish function detects a change made elsewhere. A
-- deleted draft is kept for 30 days (deleted_at), so it can be restored. Only List100 is edited in the console so far;
-- another kind needs a new migration.
create table public.console_drafts (
  id uuid primary key,
  kind text not null check (kind in ('list100')),
  item_key text not null check (kind <> 'list100' or item_key ~ '^(100|[1-9][0-9]?)$'),
  data jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 16384),
  base jsonb check (base is null or jsonb_typeof(base) = 'object'),
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create unique index console_drafts_one_per_item
  on public.console_drafts (kind, item_key) where deleted_at is null;

alter table public.console_drafts enable row level security;
revoke all on table public.console_drafts from public, anon, authenticated;
grant select on table public.console_drafts to authenticated;

create policy "The owner reads the console drafts"
  on public.console_drafts for select to authenticated
  using ((select public.is_site_owner()));

-- Saves a draft: a new one without a revision, an existing one with the revision it was loaded with. Another tab or
-- device that saved in between makes the revision stale (40001), so nothing is overwritten.
create function public.save_console_draft(
  p_id uuid, p_kind text, p_key text, p_data jsonb, p_base jsonb, p_revision integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_drafts;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;

  if p_revision is null then
    insert into public.console_drafts (id, kind, item_key, data, base)
    values (p_id, p_kind, p_key, p_data, p_base)
    on conflict do nothing
    returning * into saved;
  else
    update public.console_drafts
    set data = p_data, revision = revision + 1, updated_at = now()
    where id = p_id and revision = p_revision and deleted_at is null
    returning * into saved;
  end if;

  if not found then
    -- A repeated request can succeed after the first response was lost.
    select * into saved from public.console_drafts
    where id = p_id and deleted_at is null and revision = coalesce(p_revision, 0) + 1 and data = p_data;
    if not found then
      raise exception 'The draft changed elsewhere' using errcode = '40001';
    end if;
  end if;

  return to_jsonb(saved);
end;
$$;

-- Deleting a draft keeps it for 30 days; drafts deleted longer ago are removed for good.
create function public.delete_console_draft(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  delete from public.console_drafts where deleted_at < now() - interval '30 days';
  update public.console_drafts set deleted_at = now(), updated_at = now()
  where id = p_id and deleted_at is null;
end;
$$;

-- A deleted draft comes back unless its item has a draft again.
create function public.restore_console_draft(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_drafts;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  update public.console_drafts d
  set deleted_at = null, revision = d.revision + 1, updated_at = now()
  where d.id = p_id and d.deleted_at > now() - interval '30 days'
    and not exists (
      select 1 from public.console_drafts other
      where other.kind = d.kind and other.item_key = d.item_key and other.deleted_at is null
    )
  returning * into saved;
  if not found then
    raise exception 'The draft cannot be restored' using errcode = '40001';
  end if;
  return to_jsonb(saved);
end;
$$;

-- One record per publish, its id chosen by the console, so a repeated request finds the publish it already made.
-- items holds what each change did ({ kind, key, change, before, after }), drafts the drafts it published
-- ({ id, revision }), and reason a short code when the last attempt stopped (a conflict, invalid content, GitHub
-- unavailable; for an undo that stopped, the record stays committed and keeps the reason).
-- A commit's answer can be lost after GitHub made it. base_sha and undo_base_sha are the main each last attempt
-- started from, so whether its commit landed can be told from main's history after them (by the commit's
-- Console-Publish or Console-Undo trailer); until then the record is unknown or undo_unknown, never failed.
create table public.console_publishes (
  id uuid primary key,
  status text not null default 'publishing'
    check (status in ('publishing', 'unknown', 'committed', 'failed', 'reverting', 'undo_unknown', 'reverted')),
  items jsonb not null default '[]' check (jsonb_typeof(items) = 'array'),
  drafts jsonb not null default '[]' check (jsonb_typeof(drafts) = 'array'),
  base_sha text check (base_sha ~ '^[0-9a-f]{40}$'),
  commit_sha text check (commit_sha ~ '^[0-9a-f]{40}$'),
  revert_sha text check (revert_sha ~ '^[0-9a-f]{40}$'),
  undo_base_sha text check (undo_base_sha ~ '^[0-9a-f]{40}$'),
  reason text check (reason ~ '^[a-z_]{1,40}$'),
  rerun_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index console_publishes_newest on public.console_publishes (created_at desc);

alter table public.console_publishes enable row level security;
revoke all on table public.console_publishes from public, anon, authenticated;
grant select on table public.console_publishes to authenticated;

create policy "The owner reads the console publishes"
  on public.console_publishes for select to authenticated
  using ((select public.is_site_owner()));

-- Starts a publish, one at a time. The same id again (a double click, a retry after a lost answer) returns the record
-- with started false while it is under way, so the function never commits twice; a failed or unknown publish, or one
-- abandoned for three minutes (an Edge Function stops after 150 seconds), starts again, keeping the main its last
-- attempt started from, so the function can first look for that attempt's commit. Another publish or undo under way
-- refuses with 55P03.
create function public.begin_console_publish(p_id uuid, p_drafts jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_publishes;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_drafts) is distinct from 'array' then
    raise exception 'The drafts must be a list' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('console_publish'));

  select * into saved from public.console_publishes where id = p_id;
  if found and not (saved.status in ('failed', 'unknown')
    or (saved.status = 'publishing' and saved.updated_at < now() - interval '3 minutes')) then
    return to_jsonb(saved) || jsonb_build_object('started', false);
  end if;

  if exists (
    select 1 from public.console_publishes
    where id <> p_id and status in ('publishing', 'reverting') and updated_at > now() - interval '3 minutes'
  ) then
    raise exception 'Another publish is under way' using errcode = '55P03';
  end if;

  if found then
    update public.console_publishes
    set status = 'publishing', reason = null, drafts = p_drafts, updated_at = now()
    where id = p_id
    returning * into saved;
  else
    insert into public.console_publishes (id, drafts) values (p_id, p_drafts)
    returning * into saved;
  end if;
  return to_jsonb(saved) || jsonb_build_object('started', true);
end;
$$;

-- Before each commit attempt the function records what the commit will change and the main it starts from, so a
-- commit whose answer was lost can still be recorded: a repeated request finds it on main by its Console-Publish
-- trailer and finishes the record.
create function public.stage_console_publish(p_id uuid, p_base_sha text, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_publishes;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  update public.console_publishes
  set base_sha = p_base_sha, items = p_items, updated_at = now()
  where id = p_id and status = 'publishing'
  returning * into saved;
  if not found then
    raise exception 'No publish under way with this id' using errcode = '40001';
  end if;
  return to_jsonb(saved);
end;
$$;

-- The commit is on main: record it, and drop the drafts it published. A draft changed meanwhile (in another tab)
-- stays, its base moved to what was just published.
create function public.finish_console_publish(p_id uuid, p_commit_sha text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_publishes;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;

  update public.console_publishes
  set status = 'committed', commit_sha = p_commit_sha, reason = null, updated_at = now()
  where id = p_id and status in ('publishing', 'unknown')
  returning * into saved;
  if not found then
    raise exception 'No publish under way with this id' using errcode = '40001';
  end if;

  delete from public.console_drafts d
  using jsonb_to_recordset(saved.drafts) as published (id uuid, revision integer)
  where d.id = published.id and d.revision = published.revision and d.deleted_at is null;

  update public.console_drafts d
  set base = nullif(item->'after', 'null'::jsonb), updated_at = now()
  from jsonb_array_elements(saved.items) as item
  where d.deleted_at is null and d.kind = item->>'kind' and d.item_key = item->>'key';

  return to_jsonb(saved);
end;
$$;

-- Nothing was committed, and that is known (a conflict, invalid content, GitHub refusing or unreachable before the
-- commit, or main's history after base_sha without the commit): the drafts stay.
create function public.fail_console_publish(p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_publishes;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  update public.console_publishes
  set status = 'failed', reason = p_reason, updated_at = now()
  where id = p_id and status in ('publishing', 'unknown')
  returning * into saved;
  if not found then
    raise exception 'No publish under way with this id' using errcode = '40001';
  end if;
  return to_jsonb(saved);
end;
$$;

-- The function stopped without knowing whether its commit landed (GitHub's answer was lost and main could not be read
-- after it): a publish becomes unknown, an undo undo_unknown, until main's history tells.
create function public.mark_console_unknown(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_publishes;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  update public.console_publishes
  set status = case status when 'publishing' then 'unknown' else 'undo_unknown' end, updated_at = now()
  where id = p_id and status in ('publishing', 'reverting')
  returning * into saved;
  if not found then
    raise exception 'No publish or undo under way with this id' using errcode = '40001';
  end if;
  return to_jsonb(saved);
end;
$$;

-- Starts undoing a committed publish, with the same rules as starting one: a repeated request gets started false, an
-- undo whose outcome is unknown or that was abandoned for three minutes starts again (keeping the main its last attempt
-- started from), and nothing else may be under way.
create function public.begin_console_undo(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_publishes;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('console_publish'));

  select * into saved from public.console_publishes where id = p_id;
  if not found then
    raise exception 'No publish with this id' using errcode = '40001';
  end if;
  if saved.status = 'reverted' or (saved.status = 'reverting' and saved.updated_at >= now() - interval '3 minutes') then
    return to_jsonb(saved) || jsonb_build_object('started', false);
  end if;
  if saved.status not in ('committed', 'reverting', 'undo_unknown') then
    raise exception 'Only a committed publish can be undone' using errcode = '40001';
  end if;
  if exists (
    select 1 from public.console_publishes
    where id <> p_id and status in ('publishing', 'reverting') and updated_at > now() - interval '3 minutes'
  ) then
    raise exception 'Another publish is under way' using errcode = '55P03';
  end if;

  update public.console_publishes
  set status = 'reverting', reason = null, updated_at = now()
  where id = p_id
  returning * into saved;
  return to_jsonb(saved) || jsonb_build_object('started', true);
end;
$$;

-- Before each undo commit attempt: the main it starts from, after which its commit would be found.
create function public.stage_console_undo(p_id uuid, p_base_sha text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_publishes;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  update public.console_publishes
  set undo_base_sha = p_base_sha, updated_at = now()
  where id = p_id and status = 'reverting'
  returning * into saved;
  if not found then
    raise exception 'No undo under way with this id' using errcode = '40001';
  end if;
  return to_jsonb(saved);
end;
$$;

-- The undo's commit is on main: record it, and bring the publish's changes back as drafts, so they can be corrected
-- and published again. An item that has a draft again keeps that one.
create function public.revert_console_publish(p_id uuid, p_revert_sha text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_publishes;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;

  update public.console_publishes
  set status = 'reverted', revert_sha = p_revert_sha, reason = null, updated_at = now()
  where id = p_id and status in ('reverting', 'undo_unknown')
  returning * into saved;
  if not found then
    raise exception 'No undo under way with this id' using errcode = '40001';
  end if;

  insert into public.console_drafts (id, kind, item_key, data, base)
  select gen_random_uuid(), item->>'kind', item->>'key', item->'after', nullif(item->'before', 'null'::jsonb)
  from jsonb_array_elements(saved.items) as item
  where jsonb_typeof(item->'after') = 'object'
  on conflict do nothing;

  return to_jsonb(saved);
end;
$$;

-- The undo committed nothing, and that is known (main changed those items since, GitHub refusing or unreachable before
-- the commit, or main's history after undo_base_sha without the commit): the publish stays.
create function public.cancel_console_undo(p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_publishes;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  update public.console_publishes
  set status = 'committed', reason = p_reason, updated_at = now()
  where id = p_id and status in ('reverting', 'undo_unknown')
  returning * into saved;
  if not found then
    raise exception 'No undo under way with this id' using errcode = '40001';
  end if;
  return to_jsonb(saved);
end;
$$;

-- A failed check may be run again once per publish: taking the chance refuses a second time (40001), and giving it
-- back is for a rerun GitHub did not start.
create function public.set_console_rerun(p_id uuid, p_taken boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved public.console_publishes;
begin
  if not public.is_site_owner() then
    raise exception 'Console owner access required' using errcode = '42501';
  end if;
  if p_taken then
    update public.console_publishes
    set rerun_at = now(), updated_at = now()
    where id = p_id and status = 'committed' and rerun_at is null
    returning * into saved;
    if not found then
      raise exception 'This publish was already run again' using errcode = '40001';
    end if;
  else
    update public.console_publishes
    set rerun_at = null, updated_at = now()
    where id = p_id
    returning * into saved;
  end if;
  return to_jsonb(saved);
end;
$$;

revoke all on function public.save_console_draft(uuid, text, text, jsonb, jsonb, integer) from public, anon, authenticated;
revoke all on function public.delete_console_draft(uuid) from public, anon, authenticated;
revoke all on function public.restore_console_draft(uuid) from public, anon, authenticated;
revoke all on function public.begin_console_publish(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.stage_console_publish(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.finish_console_publish(uuid, text) from public, anon, authenticated;
revoke all on function public.fail_console_publish(uuid, text) from public, anon, authenticated;
revoke all on function public.mark_console_unknown(uuid) from public, anon, authenticated;
revoke all on function public.begin_console_undo(uuid) from public, anon, authenticated;
revoke all on function public.stage_console_undo(uuid, text) from public, anon, authenticated;
revoke all on function public.revert_console_publish(uuid, text) from public, anon, authenticated;
revoke all on function public.cancel_console_undo(uuid, text) from public, anon, authenticated;
revoke all on function public.set_console_rerun(uuid, boolean) from public, anon, authenticated;
grant execute on function public.save_console_draft(uuid, text, text, jsonb, jsonb, integer) to authenticated;
grant execute on function public.delete_console_draft(uuid) to authenticated;
grant execute on function public.restore_console_draft(uuid) to authenticated;
grant execute on function public.begin_console_publish(uuid, jsonb) to authenticated;
grant execute on function public.stage_console_publish(uuid, text, jsonb) to authenticated;
grant execute on function public.finish_console_publish(uuid, text) to authenticated;
grant execute on function public.fail_console_publish(uuid, text) to authenticated;
grant execute on function public.mark_console_unknown(uuid) to authenticated;
grant execute on function public.begin_console_undo(uuid) to authenticated;
grant execute on function public.stage_console_undo(uuid, text) to authenticated;
grant execute on function public.revert_console_publish(uuid, text) to authenticated;
grant execute on function public.cancel_console_undo(uuid, text) to authenticated;
grant execute on function public.set_console_rerun(uuid, boolean) to authenticated;

commit;
