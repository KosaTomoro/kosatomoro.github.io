-- Run against a disposable database after applying every migration in supabase/migrations/, in filename order.
begin;

insert into auth.users (id, email) values
  ('10000000-0000-4000-8000-000000000001', 'ideas-owner@example.invalid'),
  ('10000000-0000-4000-8000-000000000002', 'ideas-visitor@example.invalid');
insert into ideas_private.owner (user_id) values ('10000000-0000-4000-8000-000000000001');

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$
declare
  idea_id constant uuid := '20000000-0000-4000-8000-000000000001';
  saved jsonb;
begin
  assert public.is_ideas_owner(), 'Owner access was denied';
  saved := public.write_idea(idea_id, 'Private idea', false, null);
  assert (saved->>'revision')::integer = 1;
  assert saved->>'published_at' is null;
  assert public.write_idea(idea_id, 'Private idea', false, null) = saved, 'Save retry duplicated the idea';
  assert (select count(*) from public.ideas where id = idea_id) = 1, 'Owner cannot read draft';

  perform public.write_idea(idea_id, 'Edited private idea', false, 1);
  begin
    perform public.write_idea(idea_id, 'Stale edit', true, 1);
    raise exception 'Stale revision was published';
  exception when serialization_failure then
    null;
  end;
end;
$$;

set local role anon;
do $$
begin
  assert (select count(*) from public.ideas) = 0, 'Anonymous visitor can read drafts';
  begin
    perform public.write_idea('20000000-0000-4000-8000-000000000001', 'Anonymous edit', true, 2);
    raise exception 'Anonymous write was allowed';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
do $$
begin
  assert not public.is_ideas_owner();
  assert (select count(*) from public.ideas) = 0, 'Other account can read drafts';
  begin
    perform public.write_idea('20000000-0000-4000-8000-000000000001', 'Visitor edit', true, 2);
    raise exception 'Non-owner write was allowed';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;

select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$
declare
  idea_id constant uuid := '20000000-0000-4000-8000-000000000001';
  saved jsonb;
begin
  saved := public.write_idea(idea_id, 'Published idea', true, 2);
  assert saved->>'published_at' is not null;
  assert public.write_idea(idea_id, 'Published idea', true, 2) = saved, 'Publish retry changed the row';
  begin
    perform public.write_idea(idea_id, 'Back to draft', false, 3);
    raise exception 'A published row was changed by the draft editor';
  exception when serialization_failure then
    null;
  end;
end;
$$;

set local role anon;
do $$
begin
  assert (select count(*) from public.ideas where body = 'Published idea') = 1;
  assert (select count(*) from public.ideas where published_at is null) = 0;
end;
$$;

-- English text survives edits, and only the owner can translate or delete.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$
declare
  draft_id constant uuid := '20000000-0000-4000-8000-000000000002';
  public_id constant uuid := '20000000-0000-4000-8000-000000000003';
  saved jsonb;
  statement text;
begin
  begin
    perform public.write_idea(draft_id, 'Draft with English', false, null, '  ');
    raise exception 'Blank English was accepted';
  exception when invalid_parameter_value then
    null;
  end;
  saved := public.write_idea(draft_id, 'Draft with English', false, null, 'English draft');
  assert saved->>'body_en' = 'English draft', 'The English version of a draft was not saved';
  saved := public.write_idea(draft_id, 'Edited draft with English', false, 1, 'English draft');
  assert saved->>'body_en' = 'English draft', 'Editing a draft lost its English text';

  perform public.write_idea(public_id, 'Idea to translate', false, null, 'First English');
  saved := public.write_idea(public_id, 'Idea to translate', true, 1, 'First English');
  assert saved->>'body_en' = 'First English', 'Publishing lost the English text';
  saved := public.translate_idea(public_id, 'Revised English');
  assert saved->>'body_en' = 'Revised English', 'Translation was not saved';
  assert saved->>'body' = 'Idea to translate', 'Translation changed the original';

  begin
    perform public.delete_draft_idea(public_id);
    raise exception 'A published idea was deleted as a draft';
  exception when serialization_failure then
    null;
  end;

  -- The owner, too, works only through the functions.
  foreach statement in array array[
    $q$insert into public.ideas (id, body) values ('20000000-0000-4000-8000-000000000009', 'Direct insert')$q$,
    $q$update public.ideas set body = 'Direct update'$q$,
    $q$delete from public.ideas$q$,
    $q$select * from ideas_private.owner$q$
  ] loop
    begin
      execute statement;
      raise exception 'Owner was allowed: %', statement;
    exception when insufficient_privilege then
      null;
    end;
  end loop;
end;
$$;

set local role anon;
do $$
declare
  statement text;
begin
  assert (select body_en from public.ideas where id = '20000000-0000-4000-8000-000000000003') = 'Revised English';
  assert (select count(*) from public.ideas where published_at is null) = 0, 'Anonymous visitor can read drafts';
  foreach statement in array array[
    $q$select public.delete_draft_idea('20000000-0000-4000-8000-000000000002')$q$,
    $q$select public.delete_published_idea('20000000-0000-4000-8000-000000000003')$q$,
    $q$select public.translate_idea('20000000-0000-4000-8000-000000000003', 'Anonymous English')$q$,
    $q$insert into public.ideas (id, body) values ('20000000-0000-4000-8000-000000000009', 'Direct insert')$q$,
    $q$update public.ideas set body = 'Direct update'$q$,
    $q$delete from public.ideas$q$,
    $q$select * from ideas_private.owner$q$
  ] loop
    begin
      execute statement;
      raise exception 'Anonymous visitor was allowed: %', statement;
    exception when insufficient_privilege then
      null;
    end;
  end loop;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
do $$
declare
  statement text;
begin
  assert (select count(*) from public.ideas where published_at is null) = 0, 'Other account can read drafts';
  foreach statement in array array[
    $q$select public.delete_draft_idea('20000000-0000-4000-8000-000000000002')$q$,
    $q$select public.delete_published_idea('20000000-0000-4000-8000-000000000003')$q$,
    $q$select public.translate_idea('20000000-0000-4000-8000-000000000003', 'Visitor English')$q$,
    $q$insert into public.ideas (id, body) values ('20000000-0000-4000-8000-000000000009', 'Direct insert')$q$,
    $q$update public.ideas set body = 'Direct update'$q$,
    $q$delete from public.ideas$q$,
    $q$select * from ideas_private.owner$q$
  ] loop
    begin
      execute statement;
      raise exception 'Non-owner was allowed: %', statement;
    exception when insufficient_privilege then
      null;
    end;
  end loop;
end;
$$;

-- A deleted draft is gone; a deleted published idea is hidden and frozen.
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$
declare
  draft_id constant uuid := '20000000-0000-4000-8000-000000000002';
  public_id constant uuid := '20000000-0000-4000-8000-000000000003';
begin
  perform public.delete_draft_idea(draft_id);
  assert (select count(*) from public.ideas where id = draft_id) = 0, 'Owner still sees the deleted draft';
  perform public.delete_draft_idea(draft_id);

  perform public.delete_published_idea(public_id);
  assert (select count(*) from public.ideas where id = public_id) = 0, 'Owner still sees the deleted idea';
  perform public.delete_draft_idea(public_id);
  -- The text it already has takes the retry path, which must not find the deleted idea either.
  begin
    perform public.translate_idea(public_id, 'Revised English');
    raise exception 'A deleted idea was reported as translated';
  exception when serialization_failure then
    null;
  end;
  begin
    perform public.translate_idea(public_id, 'English after deletion');
    raise exception 'A deleted idea was translated';
  exception when serialization_failure then
    null;
  end;
end;
$$;

set local role anon;
do $$
begin
  assert (select count(*) from public.ideas where id = '20000000-0000-4000-8000-000000000003') = 0,
    'Anonymous visitor can read a deleted idea';
end;
$$;

reset role;
do $$
begin
  assert not exists (select 1 from public.ideas where id = '20000000-0000-4000-8000-000000000002'),
    'The deleted draft is still stored';
  assert (select deleted_at is not null and body_en = 'Revised English' from public.ideas
    where id = '20000000-0000-4000-8000-000000000003'), 'The deleted idea was changed';
end;
$$;

rollback;
