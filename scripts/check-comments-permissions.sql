-- Run against a disposable database after applying every migration in supabase/migrations/, in filename order.
begin;

insert into auth.users (id, email) values
  ('10000000-0000-4000-8000-000000000001', 'comments-owner@example.invalid'),
  ('10000000-0000-4000-8000-000000000002', 'comments-visitor@example.invalid');
insert into ideas_private.owner (user_id) values ('10000000-0000-4000-8000-000000000001');

-- Anonymous visitor can submit a valid comment and read public columns only.
set local role anon;
do $$
declare
  inserted_id uuid;
begin
  insert into public.post_comments (post_slug, author_name, author_url, author_email, body, locale)
  values ('hello-world', '  Reader  ', 'https://example.com', 'reader@example.com', '  Great post!  ', 'en')
  returning id into inserted_id;

  assert (select author_name from public.post_comments where id = inserted_id) = 'Reader', 'author_name was not trimmed';
  assert (select body from public.post_comments where id = inserted_id) = 'Great post!', 'body was not trimmed';

  -- Email column must never be selectable by anon.
  begin
    perform author_email from public.post_comments where id = inserted_id;
    raise exception 'Anonymous visitor could read author_email';
  exception when insufficient_privilege then
    null;
  end;

  -- javascript: URLs and invalid slugs must be rejected.
  begin
    insert into public.post_comments (post_slug, author_name, author_url, body, locale)
    values ('hello-world', 'Bad', 'javascript:alert(1)', 'hi', 'en');
    raise exception 'javascript: URL was accepted';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.post_comments (post_slug, author_name, body, locale)
    values ('category', 'Bad', 'hi', 'zh');
    raise exception 'Reserved slug was accepted';
  exception when check_violation then
    null;
  end;

  -- Anonymous visitor cannot update or delete.
  begin
    update public.post_comments set body = 'tampered' where id = inserted_id;
    raise exception 'Anonymous update was allowed';
  exception when insufficient_privilege then
    null;
  end;

  begin
    delete from public.post_comments where id = inserted_id;
    raise exception 'Anonymous delete was allowed';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;

-- Non-owner authenticated user cannot read author_email or delete comments.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
do $$
declare
  deleted_count integer;
begin
  begin
    perform author_email from public.post_comments;
    raise exception 'Non-owner authenticated user could read author_email';
  exception when insufficient_privilege then
    null;
  end;

  delete from public.post_comments;
  get diagnostics deleted_count = row_count;
  assert deleted_count = 0, 'Non-owner authenticated user deleted a comment';
end;
$$;

-- Site owner can delete comments.
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$
declare
  deleted_count integer;
begin
  delete from public.post_comments;
  get diagnostics deleted_count = row_count;
  assert deleted_count = 1, 'Site owner could not delete the comment';
end;
$$;

rollback;
