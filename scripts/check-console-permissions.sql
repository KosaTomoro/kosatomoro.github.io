-- Run against a disposable database after applying every migration in supabase/migrations/, in filename order, as
-- with scripts/check-ideas-permissions.sql. It checks the console's drafts (goals, videos, facts, the profile and
-- articles), its publish records and its private uploads (covers, avatars and article images) for the owner, a
-- visitor and a signed-in account that is not the owner, then rolls back.
begin;

insert into auth.users (id, email) values
  ('10000000-0000-4000-8000-000000000001', 'console-owner@example.invalid'),
  ('10000000-0000-4000-8000-000000000002', 'console-visitor@example.invalid');
insert into ideas_private.owner (user_id) values ('10000000-0000-4000-8000-000000000001');

-- The owner: drafts with revisions, one publish at a time, repeated requests answered once, undo and one rerun.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$
declare
  goal constant uuid := '30000000-0000-4000-8000-000000000001';
  other_goal constant uuid := '30000000-0000-4000-8000-000000000002';
  first_publish constant uuid := '40000000-0000-4000-8000-000000000001';
  second_publish constant uuid := '40000000-0000-4000-8000-000000000002';
  third_publish constant uuid := '40000000-0000-4000-8000-000000000003';
  goal_data constant jsonb := '{"id": 17, "status": "todo", "title": {"zh": "新目标", "en": "A new goal"}}';
  saved jsonb;
  record jsonb;
begin
  assert public.is_site_owner(), 'Owner access was denied';

  saved := public.save_console_draft(goal, 'list100', '17', goal_data, null, null);
  assert (saved->>'revision')::integer = 1;
  assert public.save_console_draft(goal, 'list100', '17', goal_data, null, null) = saved, 'A repeated save duplicated the draft';
  begin
    perform public.save_console_draft(other_goal, 'list100', '17', goal_data, null, null);
    raise exception 'A second draft of the same goal was created';
  exception when serialization_failure then
    null;
  end;
  saved := public.save_console_draft(goal, 'list100', '17', jsonb_set(goal_data, '{status}', '"doing"'), null, 1);
  assert (saved->>'revision')::integer = 2;
  begin
    perform public.save_console_draft(goal, 'list100', '17', goal_data, null, 1);
    raise exception 'A stale revision overwrote the draft';
  exception when serialization_failure then
    null;
  end;
  begin
    -- Articles are a kind since 20261227000000_console_articles.sql; a page is not one.
    perform public.save_console_draft(other_goal, 'page', 'abc', goal_data, null, null);
    raise exception 'A draft of a kind the console does not edit was saved';
  exception when check_violation then
    null;
  end;
  begin
    perform public.save_console_draft(other_goal, 'list100', '101', goal_data, null, null);
    raise exception 'A List100 draft outside 1 to 100 was saved';
  exception when check_violation then
    null;
  end;

  -- Deleting keeps the draft for 30 days; it comes back unless its goal has a draft again.
  perform public.delete_console_draft(goal);
  assert (select deleted_at is not null from public.console_drafts where id = goal), 'The draft was not deleted';
  perform public.save_console_draft(other_goal, 'list100', '17', goal_data, null, null);
  begin
    perform public.restore_console_draft(goal);
    raise exception 'A deleted draft came back over a newer one';
  exception when serialization_failure then
    null;
  end;
  perform public.delete_console_draft(other_goal);
  saved := public.restore_console_draft(goal);
  assert saved->>'deleted_at' is null and (saved->>'revision')::integer = 3, 'The deleted draft did not come back';

  -- One publish at a time. The same request again is answered with its record and started false, so the function
  -- never commits twice.
  record := public.begin_console_publish(first_publish, jsonb_build_array(jsonb_build_object('id', goal, 'revision', 3)));
  assert record->>'status' = 'publishing' and (record->>'started')::boolean, 'The publish did not start';
  record := public.begin_console_publish(first_publish, '[]');
  assert not (record->>'started')::boolean and record->'drafts' = jsonb_build_array(jsonb_build_object('id', goal, 'revision', 3)),
    'A repeated publish request started a second one';
  begin
    perform public.begin_console_publish(second_publish, '[]');
    raise exception 'Two publishes ran at once';
  exception when lock_not_available then
    null;
  end;
  begin
    perform public.begin_console_publish(second_publish, '{}');
    raise exception 'A publish started without a list of drafts';
  exception when invalid_parameter_value then
    null;
  end;

  -- Another tab saves the draft while the publish runs: it stays, based on what was just published.
  perform public.save_console_draft(goal, 'list100', '17', jsonb_set(goal_data, '{status}', '"done"'), null, 3);
  record := public.stage_console_publish(first_publish, repeat('a', 40),
    jsonb_build_array(jsonb_build_object('kind', 'list100', 'key', '17', 'change', 'add', 'before', null, 'after', goal_data)));
  assert record->>'status' = 'publishing' and record->>'base_sha' = repeat('a', 40), 'The publish was not staged';
  record := public.finish_console_publish(first_publish, repeat('b', 40));
  assert record->>'status' = 'committed' and record->>'commit_sha' = repeat('b', 40) and jsonb_array_length(record->'items') = 1;
  assert (select revision = 4 and base = goal_data from public.console_drafts where id = goal and deleted_at is null),
    'A draft saved during the publish was dropped, or kept its old base';
  begin
    perform public.finish_console_publish(first_publish, repeat('b', 40));
    raise exception 'A publish was finished twice';
  exception when serialization_failure then
    null;
  end;
  record := public.begin_console_publish(first_publish, '[]');
  assert not (record->>'started')::boolean and record->>'status' = 'committed', 'A committed publish started again';

  -- Undo: one at a time, a repeated request answered once. An undo that stops leaves the publish committed, with its
  -- reason; a finished one brings the change back as a draft, based on what main had before.
  perform public.delete_console_draft(goal);
  record := public.begin_console_undo(first_publish);
  assert record->>'status' = 'reverting' and (record->>'started')::boolean, 'The undo did not start';
  assert not (public.begin_console_undo(first_publish)->>'started')::boolean, 'A repeated undo request started a second one';
  begin
    perform public.begin_console_publish(second_publish, '[]');
    raise exception 'A publish started during an undo';
  exception when lock_not_available then
    null;
  end;
  record := public.cancel_console_undo(first_publish, 'undo_conflict');
  assert record->>'status' = 'committed' and record->>'reason' = 'undo_conflict', 'A stopped undo changed the publish';
  perform public.begin_console_undo(first_publish);
  record := public.revert_console_publish(first_publish, repeat('c', 40));
  assert record->>'status' = 'reverted' and record->>'revert_sha' = repeat('c', 40) and record->>'reason' is null;
  assert (select data = goal_data and base is null and revision = 1
    from public.console_drafts where item_key = '17' and deleted_at is null), 'Undo did not bring the draft back';
  begin
    perform public.revert_console_publish(first_publish, repeat('c', 40));
    raise exception 'A publish was undone twice';
  exception when serialization_failure then
    null;
  end;
  assert not (public.begin_console_undo(first_publish)->>'started')::boolean, 'An undone publish was undone again';
  begin
    perform public.set_console_rerun(first_publish, true);
    raise exception 'An undone publish was run again';
  exception when serialization_failure then
    null;
  end;

  -- A failed publish may be tried again; a committed one runs its checks again once, unless GitHub did not start it.
  perform public.begin_console_publish(second_publish, '[]');
  record := public.fail_console_publish(second_publish, 'github_unavailable');
  assert record->>'status' = 'failed' and record->>'reason' = 'github_unavailable';
  record := public.begin_console_publish(second_publish, '[]');
  assert record->>'status' = 'publishing' and record->>'reason' is null and (record->>'started')::boolean,
    'A failed publish could not be tried again';
  begin
    perform public.stage_console_publish(first_publish, repeat('b', 40), '[]');
    raise exception 'A finished publish was staged again';
  exception when serialization_failure then
    null;
  end;
  perform public.finish_console_publish(second_publish, repeat('d', 40));
  record := public.set_console_rerun(second_publish, true);
  assert record->>'rerun_at' is not null;
  begin
    perform public.set_console_rerun(second_publish, true);
    raise exception 'A publish ran its checks again twice';
  exception when serialization_failure then
    null;
  end;
  record := public.set_console_rerun(second_publish, false);
  assert record->>'rerun_at' is null, 'A rerun GitHub did not start was not given back';

  -- A third publish is left unfinished, as if the function had stopped.
  record := public.begin_console_publish(third_publish, '[]');
  assert (record->>'started')::boolean;

  -- Writes go through the functions only.
  begin
    insert into public.console_drafts (id, kind, item_key, data) values (gen_random_uuid(), 'list100', '18', goal_data);
    raise exception 'The owner wrote a draft directly';
  exception when insufficient_privilege then
    null;
  end;
  begin
    update public.console_publishes set status = 'committed';
    raise exception 'The owner changed a publish record directly';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;

-- The unfinished publish is three minutes old: it no longer blocks, and the same request starts it again.
reset role;
update public.console_publishes set updated_at = now() - interval '4 minutes' where id = '40000000-0000-4000-8000-000000000003';
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$
declare
  record jsonb;
begin
  record := public.begin_console_publish('40000000-0000-4000-8000-000000000003', '[]');
  assert (record->>'started')::boolean and record->>'status' = 'publishing', 'An abandoned publish could not start again';
  perform public.fail_console_publish('40000000-0000-4000-8000-000000000003', 'github_unavailable');
  record := public.begin_console_publish('40000000-0000-4000-8000-000000000004', '[]');
  assert (record->>'started')::boolean, 'A failed publish kept blocking the next one';
end;
$$;

-- An answer lost after a commit: the record is unknown, never failed, until main's history tells. It keeps the main its
-- attempt started from, does not hold other publishes up, and settles either way; the same holds for an undo.
do $$
declare
  lost constant uuid := '40000000-0000-4000-8000-000000000005';
  other constant uuid := '40000000-0000-4000-8000-000000000006';
  record jsonb;
begin
  perform public.fail_console_publish('40000000-0000-4000-8000-000000000004', 'conflict');
  perform public.begin_console_publish(lost, '[]');
  perform public.stage_console_publish(lost, repeat('1', 40), '[]');
  record := public.mark_console_unknown(lost);
  assert record->>'status' = 'unknown' and record->>'base_sha' = repeat('1', 40), 'A lost answer did not make the publish unknown';
  record := public.begin_console_publish(other, '[]');
  assert (record->>'started')::boolean, 'An unknown publish held the next one up';
  perform public.fail_console_publish(other, 'conflict');
  record := public.begin_console_publish(lost, '[]');
  assert (record->>'started')::boolean and record->>'status' = 'publishing' and record->>'base_sha' = repeat('1', 40),
    'An unknown publish did not start again with the main its attempt started from';
  perform public.mark_console_unknown(lost);
  record := public.finish_console_publish(lost, repeat('2', 40));
  assert record->>'status' = 'committed' and record->>'commit_sha' = repeat('2', 40), 'An unknown publish found on main was not recorded';

  -- The undo of it: staged, its answer lost, then not found on main after its base.
  perform public.begin_console_undo(lost);
  record := public.stage_console_undo(lost, repeat('3', 40));
  assert record->>'undo_base_sha' = repeat('3', 40), 'The undo was not staged';
  record := public.mark_console_unknown(lost);
  assert record->>'status' = 'undo_unknown', 'A lost answer did not make the undo unknown';
  begin
    perform public.set_console_rerun(lost, true);
    raise exception 'An undo of unknown outcome was run again';
  exception when serialization_failure then
    null;
  end;
  record := public.cancel_console_undo(lost, 'stopped');
  assert record->>'status' = 'committed' and record->>'reason' = 'stopped', 'An undo known not to have committed did not leave the publish committed';
  -- Again, and this time found on main.
  record := public.begin_console_undo(lost);
  assert (record->>'started')::boolean and record->>'undo_base_sha' = repeat('3', 40);
  perform public.mark_console_unknown(lost);
  record := public.begin_console_undo(lost);
  assert (record->>'started')::boolean and record->>'status' = 'reverting', 'An undo of unknown outcome did not start again';
  perform public.mark_console_unknown(lost);
  record := public.revert_console_publish(lost, repeat('4', 40));
  assert record->>'status' = 'reverted' and record->>'revert_sha' = repeat('4', 40), 'An undo found on main was not recorded';
  begin
    perform public.mark_console_unknown(lost);
    raise exception 'A finished undo was made unknown';
  exception when serialization_failure then
    null;
  end;
end;
$$;

-- 没用的小玩意 (20261225000000_console_curiosities.sql): drafts of videos and facts, each kind with its own keys, the
-- capabilities the console and the function read, and the private bucket where a new cover waits until it is
-- published. Storage's own server (uploads over HTTP, its size and type limits) is not part of a local run; its
-- tables and these policies are.
reset role;
do $$
begin
  -- 20261227000000_console_articles.sql adds GIF, for article images kept as they are.
  assert (select not public and file_size_limit = 512000 and allowed_mime_types = array['image/webp', 'image/jpeg', 'image/gif']
    from storage.buckets where id = 'console-uploads'), 'The uploads bucket is not private and limited';
end;
$$;
insert into storage.buckets (id, name) values ('elsewhere', 'elsewhere');
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$
declare
  video_data constant jsonb := '{"youtube": "aB3_dE5-gH7", "date": "2026-12-24", "duration": "1:05", "cover": "/images/videos/aB3_dE5-gH7-0123456789ab.webp", "zh": {"tag": "旅行", "title": "新视频"}, "en": {"tag": "Travel", "title": "A new video"}}';
  fact_data constant jsonb := '{"id": 4, "date": "2026-12-24", "zh": {"topic": "海洋", "title": "新知识", "body": "正文"}, "en": {"topic": "Ocean", "title": "A new fact", "body": "Body"}}';
  saved jsonb;
  capabilities jsonb;
  changed integer;
begin
  saved := public.save_console_draft('50000000-0000-4000-8000-000000000001', 'video', 'aB3_dE5-gH7', video_data, null, null);
  assert saved->>'kind' = 'video' and saved->>'item_key' = 'aB3_dE5-gH7', 'A video draft was not saved';
  saved := public.save_console_draft('50000000-0000-4000-8000-000000000002', 'fact', '4', fact_data, null, null);
  assert saved->>'kind' = 'fact' and saved->>'item_key' = '4', 'A fact draft was not saved';
  begin
    perform public.save_console_draft(gen_random_uuid(), 'video', 'not-an-id', video_data, null, null);
    raise exception 'A video draft without a YouTube ID was saved';
  exception when check_violation then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'fact', '0', fact_data, null, null);
    raise exception 'A fact draft without a positive id was saved';
  exception when check_violation then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'video', 'aB3_dE5-gH7', video_data, null, null);
    raise exception 'A second draft of the same video was created';
  exception when serialization_failure then
    null;
  end;
  capabilities := public.console_capabilities();
  assert capabilities->'kinds' ? 'list100' and capabilities->'kinds' ? 'video' and capabilities->'kinds' ? 'fact'
    and capabilities->>'uploads' = 'console-uploads', 'The capabilities do not name the new kinds';

  -- The owner adds, reads and deletes covers named as on the site, and nothing else, anywhere else.
  insert into storage.objects (bucket_id, name) values ('console-uploads', 'covers/aB3_dE5-gH7-0123456789ab.webp');
  insert into storage.objects (bucket_id, name) values ('console-uploads', 'covers/aB3_dE5-gH7-ba9876543210.jpg');
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads') = 2, 'The owner cannot read the uploads';
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'avatar.webp');
    raise exception 'An upload outside covers/ was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'covers/aB3_dE5-gH7-0123456789ab.png');
    raise exception 'An upload of another type was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('elsewhere', 'covers/aB3_dE5-gH7-0123456789ab.webp');
    raise exception 'The owner wrote to another bucket';
  exception when insufficient_privilege then
    null;
  end;
  -- No update policy: the same name always holds the same bytes, so an upload is never replaced.
  update storage.objects set name = 'covers/aB3_dE5-gH7-ffffffffffff.webp' where bucket_id = 'console-uploads';
  get diagnostics changed = row_count;
  assert changed = 0, 'An upload was replaced';
  delete from storage.objects where bucket_id = 'console-uploads' and name like '%.jpg';
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads') = 1, 'The owner cannot delete an upload';
end;
$$;

-- 关于 (20261226000000_console_about.sql): the profile's one draft, keyed "profile", the avatars a new profile names
-- waiting in the same private bucket, and the database's version 4.
do $$
declare
  profile_data constant jsonb := '{"tagline": {"zh": "记录", "en": "Notes"}, "description": {"zh": "简介", "en": "About"}, "motto": "Read.", "personalLine": {"zh": "短句", "en": "A line"}, "welcome": {"zh": "你好", "en": "Hello"}, "intro": {"zh": ["一段"], "en": ["One paragraph"]}, "avatar": {"jpg": "/images/avatar-0123456789ab.jpg", "webp": "/images/avatar-ba9876543210.webp", "size": 400}, "birth": "2002-12", "experience": []}';
  saved jsonb;
  capabilities jsonb;
  changed integer;
begin
  saved := public.save_console_draft('60000000-0000-4000-8000-000000000001', 'profile', 'profile', profile_data, profile_data, null);
  assert saved->>'kind' = 'profile' and saved->>'item_key' = 'profile', 'The profile draft was not saved';
  saved := public.save_console_draft('60000000-0000-4000-8000-000000000001', 'profile', 'profile', jsonb_set(profile_data, '{motto}', '"Read more."'), null, 1);
  assert (saved->>'revision')::integer = 2, 'The profile draft could not be saved again';
  begin
    perform public.save_console_draft(gen_random_uuid(), 'profile', 'about', profile_data, null, null);
    raise exception 'A profile draft under another key was saved';
  exception when check_violation then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'profile', 'profile', profile_data, null, null);
    raise exception 'A second profile draft was created';
  exception when serialization_failure then
    null;
  end;
  capabilities := public.console_capabilities();
  assert (capabilities->>'version')::integer >= 4 and capabilities->'kinds' ? 'profile' and capabilities->'kinds' ? 'list100'
    and capabilities->'kinds' ? 'video' and capabilities->'kinds' ? 'fact' and capabilities->>'uploads' = 'console-uploads',
    'The capabilities do not say version 4 with the profile';

  -- The owner adds avatars named as on the site, next to the covers, and nothing else under avatars/.
  insert into storage.objects (bucket_id, name) values ('console-uploads', 'avatars/avatar-0123456789ab.jpg');
  insert into storage.objects (bucket_id, name) values ('console-uploads', 'avatars/avatar-ba9876543210.webp');
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads' and name like 'avatars/%') = 2, 'The owner cannot read the avatar uploads';
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'avatars/avatar.jpg');
    raise exception 'An avatar not named by its hash was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'avatars/avatar-0123456789ab.png');
    raise exception 'An avatar of another type was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'avatars/more/avatar-0123456789ab.jpg');
    raise exception 'An avatar in a folder below was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'avatar-0123456789ab.jpg');
    raise exception 'An avatar outside avatars/ was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'avatars/aB3_dE5-gH7-0123456789ab.webp');
    raise exception 'A cover name under avatars/ was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('elsewhere', 'avatars/avatar-0123456789ab.jpg');
    raise exception 'The owner wrote an avatar to another bucket';
  exception when insufficient_privilege then
    null;
  end;
  update storage.objects set name = 'avatars/avatar-ffffffffffff.jpg' where bucket_id = 'console-uploads' and name like 'avatars/%';
  get diagnostics changed = row_count;
  assert changed = 0, 'An avatar upload was replaced';
  delete from storage.objects where bucket_id = 'console-uploads' and name = 'avatars/avatar-ba9876543210.webp';
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads' and name like 'avatars/%') = 1, 'The owner cannot delete an avatar upload';
end;
$$;

-- 文章 (20261227000000_console_articles.sql): an article's draft keyed by its address, holding both files whole (up to
-- 1 MB, while other drafts stay within 16 KB), its new images waiting in the same private bucket under
-- posts/<address>/, and the database's version 5.
do $$
declare
  article_data constant jsonb := '{"slug": "new-post", "zh": "---\ntitle: 新文章\n---\n\n正文\n", "en": null}';
  long_data jsonb;
  saved jsonb;
  capabilities jsonb;
  changed integer;
begin
  saved := public.save_console_draft('70000000-0000-4000-8000-000000000001', 'article', 'new-post', article_data, null, null);
  assert saved->>'kind' = 'article' and saved->>'item_key' = 'new-post', 'The article draft was not saved';
  -- An article as long as the rules allow: 60,000 Chinese characters and 120,000 more for its English version.
  long_data := jsonb_build_object('slug', 'new-post', 'zh', repeat('字', 60000), 'en', repeat('word ', 24000));
  saved := public.save_console_draft('70000000-0000-4000-8000-000000000001', 'article', 'new-post', long_data, null, 1);
  assert (saved->>'revision')::integer = 2, 'A long article draft could not be saved';
  begin
    perform public.save_console_draft(gen_random_uuid(), 'article', 'too-long', jsonb_build_object('slug', 'too-long', 'zh', repeat('字', 400000)), null, null);
    raise exception 'An article draft over 1 MB was saved';
  exception when check_violation then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'fact', '77', jsonb_build_object('pad', repeat('x', 20000)), null, null);
    raise exception 'A fact draft over 16 KB was saved';
  exception when check_violation then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'article', 'page', article_data, null, null);
    raise exception 'An article draft at a reserved address was saved';
  exception when check_violation then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'article', 'Bad_Slug', article_data, null, null);
    raise exception 'An article draft at an address that cannot be one was saved';
  exception when check_violation then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'article', 'a' || repeat('b', 60), article_data, null, null);
    raise exception 'An article draft with an address over 60 characters was saved';
  exception when check_violation then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'article', 'new-post', article_data, null, null);
    raise exception 'A second draft of one article was created';
  exception when serialization_failure then
    null;
  end;
  capabilities := public.console_capabilities();
  assert (capabilities->>'version')::integer = 5 and capabilities->'kinds' ? 'article' and capabilities->'kinds' ? 'profile'
    and capabilities->'kinds' ? 'list100' and capabilities->'kinds' ? 'video' and capabilities->'kinds' ? 'fact',
    'The capabilities do not say version 5 with articles';

  -- The owner adds an article's images named as on the site, in its own folder, and nothing else under posts/.
  insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/new-post/0123456789ab.webp');
  insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/new-post/ba9876543210.jpg');
  insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/new-post/abcdefabcdef.gif');
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads' and name like 'posts/%') = 3, 'The owner cannot read the article images';
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/new-post/photo.webp');
    raise exception 'An article image not named by its hash was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/new-post/0123456789ab.png');
    raise exception 'An article image of another type was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/new-post/more/0123456789ab.webp');
    raise exception 'An article image in a folder below was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/page/0123456789ab.webp');
    raise exception 'An article image for a reserved address was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/Bad_Slug/0123456789ab.webp');
    raise exception 'An article image for an address that cannot be one was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/0123456789ab.webp');
    raise exception 'An article image outside an article folder was accepted';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('elsewhere', 'posts/new-post/0123456789ab.webp');
    raise exception 'The owner wrote an article image to another bucket';
  exception when insufficient_privilege then
    null;
  end;
  update storage.objects set name = 'posts/new-post/ffffffffffff.webp' where bucket_id = 'console-uploads' and name like 'posts/%';
  get diagnostics changed = row_count;
  assert changed = 0, 'An article image upload was replaced';
  delete from storage.objects where bucket_id = 'console-uploads' and name = 'posts/new-post/abcdefabcdef.gif';
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads' and name like 'posts/%') = 2, 'The owner cannot delete an article image upload';
end;
$$;

-- A visitor reads nothing and calls nothing.
set local role anon;
do $$
begin
  begin
    perform count(*) from public.console_drafts;
    raise exception 'A visitor can read drafts';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform count(*) from public.console_publishes;
    raise exception 'A visitor can read publish records';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.is_site_owner();
    raise exception 'A visitor can ask who owns the console';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'list100', '20', '{}', null, null);
    raise exception 'A visitor saved a draft';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.begin_console_publish(gen_random_uuid(), '[]');
    raise exception 'A visitor started a publish';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.mark_console_unknown(gen_random_uuid());
    raise exception 'A visitor changed a publish record';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.console_capabilities();
    raise exception 'A visitor can read the console capabilities';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'video', 'aB3_dE5-gH7', '{}', null, null);
    raise exception 'A visitor saved a video draft';
  exception when insufficient_privilege then
    null;
  end;
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads') = 0, 'A visitor can see the uploads';
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'covers/aB3_dE5-gH7-aaaaaaaaaaaa.webp');
    raise exception 'A visitor added an upload';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'profile', 'profile', '{}', null, null);
    raise exception 'A visitor saved a profile draft';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'avatars/avatar-aaaaaaaaaaaa.jpg');
    raise exception 'A visitor added an avatar upload';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'article', 'visitor-post', '{"slug": "visitor-post", "zh": null, "en": null}', null, null);
    raise exception 'A visitor saved an article draft';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/new-post/aaaaaaaaaaaa.webp');
    raise exception 'A visitor added an article image';
  exception when insufficient_privilege then
    null;
  end;
  delete from storage.objects where bucket_id = 'console-uploads';
end;
$$;

-- A signed-in account that is not the owner sees no drafts or records and cannot write.
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
do $$
begin
  assert not public.is_site_owner();
  assert (select count(*) from public.console_drafts) = 0, 'Another account can read drafts';
  assert (select count(*) from public.console_publishes) = 0, 'Another account can read publish records';
  begin
    perform public.save_console_draft(gen_random_uuid(), 'list100', '20', '{}', null, null);
    raise exception 'Another account saved a draft';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.delete_console_draft('30000000-0000-4000-8000-000000000001');
    raise exception 'Another account deleted a draft';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.begin_console_publish(gen_random_uuid(), '[]');
    raise exception 'Another account started a publish';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.stage_console_undo('40000000-0000-4000-8000-000000000002', repeat('5', 40));
    raise exception 'Another account staged an undo';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.mark_console_unknown('40000000-0000-4000-8000-000000000002');
    raise exception 'Another account changed a publish record';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.begin_console_undo('40000000-0000-4000-8000-000000000002');
    raise exception 'Another account undid a publish';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.console_capabilities();
    raise exception 'Another account can read the console capabilities';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'fact', '9', '{}', null, null);
    raise exception 'Another account saved a fact draft';
  exception when insufficient_privilege then
    null;
  end;
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads') = 0, 'Another account can see the uploads';
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'covers/aB3_dE5-gH7-bbbbbbbbbbbb.webp');
    raise exception 'Another account added an upload';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'profile', 'profile', '{}', null, null);
    raise exception 'Another account saved a profile draft';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'avatars/avatar-bbbbbbbbbbbb.webp');
    raise exception 'Another account added an avatar upload';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.save_console_draft(gen_random_uuid(), 'article', 'other-post', '{"slug": "other-post", "zh": null, "en": null}', null, null);
    raise exception 'Another account saved an article draft';
  exception when insufficient_privilege then
    null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('console-uploads', 'posts/new-post/bbbbbbbbbbbb.webp');
    raise exception 'Another account added an article image';
  exception when insufficient_privilege then
    null;
  end;
  delete from storage.objects where bucket_id = 'console-uploads';
end;
$$;

-- The owner's upload is still there: neither the visitor nor the other account could delete it.
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
do $$
begin
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads' and name = 'covers/aB3_dE5-gH7-0123456789ab.webp') = 1,
    'A visitor or another account deleted the owner''s upload';
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads' and name = 'avatars/avatar-0123456789ab.jpg') = 1,
    'A visitor or another account deleted the owner''s avatar upload';
  assert (select count(*) from public.console_drafts where kind = 'profile' and deleted_at is null) = 1,
    'A visitor or another account changed the owner''s profile draft';
  assert (select count(*) from storage.objects where bucket_id = 'console-uploads' and name like 'posts/new-post/%') = 2,
    'A visitor or another account deleted the owner''s article images';
  assert (select count(*) from public.console_drafts where kind = 'article' and deleted_at is null) = 1,
    'A visitor or another account changed the owner''s article draft';
end;
$$;

rollback;
