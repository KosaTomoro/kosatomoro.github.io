import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { execute } from '../scripts/admin/commands.mjs';
import { changedFields, editable, prepare } from '../scripts/admin/content.mjs';
import { exitCode, Failure } from '../scripts/admin/result.mjs';
import { tracker } from '../scripts/admin/track.mjs';
import { repository, site } from '../src/config.ts';

const id = randomUUID();
const goal = { id: 5, status: 'doing', title: { zh: '目标', en: 'Goal' } };
const status = { ready: true, head: 'c'.repeat(40), version: 5, database: 5, kinds: ['list100', 'article', 'video', 'fact'],
  list100: [], videos: [], facts: [], covers: [], articles: [], tags: {} };
const context = { base: null, status, images: [] };
const item = { slug: 'fixture', zh: { title: '文章', description: '简介', date: '2026-12-25',
  category: '技术', tags: ['CLI'], body: '## 标题\n\n正文' } };
const input = { item: goal };
const post = data => prepare('article', { item: data }, context);
const sha = 'a'.repeat(40);
const change = { kind: 'list100', key: '5', after: goal, before: null };
const receipt = { id, status: 'committed', commit_sha: sha, items: [change] };

test('single-item input, optimistic edits, bilingual rules and line errors', async () => {
  await assert.rejects(prepare('list100', { item: { ...goal, hidden: true } }, context), { code: 'invalid_item' });
  await assert.rejects(prepare('list100', { item: { ...goal, title: { zh: '目标' } } }, context), { code: 'invalid_content' });
  await assert.rejects(prepare('list100', input, { status, base: goal }), { code: 'version_required' });
  await assert.rejects(prepare('list100', { ...input, version: 'stale' }, { status, base: goal }), { code: 'base_conflict' });
  await assert.rejects(prepare('fact', { item: { id: 1, date: '2026-12-20', zh: {} } }, context), { code: 'invalid_content' });
  await assert.rejects(post({ ...item, en: { title: 'Only title' } }));
  await assert.rejects(post({ ...item, zh: { ...item.zh, draft: true } }));
  await assert.rejects(post({ slug: item.slug, en: {} }));
  await assert.rejects(post({ ...item, zh: { ...item.zh, body: '正文\n\n<script>text</script>' } }),
    error => error.code === 'invalid_article' && error.detail[0].line === 3);
  await assert.rejects(post({ ...item, en: { title: 'Article', description: 'Summary', body: 'No heading' } }),
    error => error.detail[0].code === 'headings');
  const chinese = await post(item);
  assert.equal(chinese.data.en, null);
  const english = { title: 'Article', description: 'Summary', body: '## Heading\n\nText' };
  const { data } = await post({ ...item, en: english });
  const edit = editable('article', data);
  const patch = { version: edit.version, item: { slug: item.slug, zh: { title: '新标题' } } };
  const modified = await prepare('article', patch, { ...context, base: data });
  assert.equal(modified.data.en, data.en);
  assert.equal(modified.data.zh, data.zh.replace('文章', '新标题'));
});

test('refuses privileged operations, unsupported backends and conflicting drafts before publishing', async () => {
  const forbidden = () => assert.fail('no request expected');
  for (const command of ['delete', 'undo', 'hide', 'rerun']) {
    const result = await execute([command, 'list100', id], forbidden, forbidden);
    assert.equal(exitCode(result), 2);
  }
  for (const expected of ['unsupported_version', 'draft_conflict', 'login_required']) {
    const result = await execute(['publish', 'list100', id], () => input, async request => {
      if (request.op === 'receipt') return null;
      if (request.op === 'status') return expected === 'unsupported_version' ? { ...status, database: 1 } : status;
      assert.equal(request.op, 'checkDraft');
      if (expected === 'draft_conflict') return { available: false, updated: '2026-12-25T20:55:00+00:00', data: goal };
      throw new Failure(expected);
    });
    assert.equal(result.error, expected);
    assert.equal(exitCode(result), { unsupported_version: 2, draft_conflict: 4, login_required: 3 }[expected]);
  }
});

test('lost reply settles under the original request, without a second submit or leaking the document', async () => {
  const operations = [];
  const result = await execute(['publish', 'list100', id, '--wait', '0'], () => input, async request => {
    operations.push(request.op);
    if (request.op === 'status') return status;
    if (request.op === 'checkDraft') return { available: true };
    assert.equal(request.id, id);
    if (request.op === 'receipt') return operations.includes('submit') ? { status: 'unknown' } : null;
    if (request.op === 'submit') throw new Failure('network');
    if (request.op === 'settle') return { status: 'unknown' };
  });
  assert.deepEqual(operations, ['receipt', 'status', 'checkDraft', 'submit', 'receipt', 'settle']);
  assert.equal(exitCode(result), 5);
  assert.ok(!JSON.stringify(result).includes(goal.title.zh));
  const retry = await execute(['publish', 'list100', id], () => ({ item: { ...goal, status: 'done' } }),
    async request => request.op === 'receipt' ? receipt : status);
  assert.equal(retry.error, 'request_conflict');
});

test('ideas use public readback, observe revision conflicts and keep published originals', async () => {
  const row = { id, body: '灵感', body_en: null, revision: 1, published_at: '2026-12-20' };
  const run = (input, call) => execute(['publish', 'idea', id, '--wait', '0'], () => input, call);
  const result = await run({ item: { body: row.body } }, async ({ op }) => {
    if (op === 'idea') return null;
    if (op === 'writeIdea') throw new Failure('network');
    assert.equal(op, 'publicIdea');
    return row;
  });
  assert.equal(result.state, 'live');
  assert.equal((await run({ item: { body: '改' }, version: 1 }, async () => row)).error, 'published_original_locked');
  assert.equal((await run({ item: { body: row.body, body_en: 'Idea' }, version: 2 }, async () => row)).error, 'base_conflict');
});

test('get idea list includes a normalized 80-character preview and has_en flag', async () => {
  const longBody = '第一行\n\n   ' + '字'.repeat(90) + '🌟';
  const rows = [
    { id, body: longBody, body_en: 'English version', revision: 2, published_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T01:00:00Z' },
    { id: randomUUID(), body: '  短灵感\n第二行  ', body_en: '   ', revision: 1, published_at: null, updated_at: '2026-12-19T00:00:00Z' },
    { id: randomUUID(), body: '没有英文', body_en: null, revision: 1, published_at: '2026-12-18T00:00:00Z', updated_at: '2026-12-18T00:00:00Z' },
  ];
  const result = await execute(['get', 'idea'], null, async request => {
    assert.deepEqual(request, { op: 'ideas' });
    return rows;
  });
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[0].has_en, true);
  assert.equal(Array.from(result.items[0].preview).length, 81, '80 chars plus ellipsis');
  assert.ok(result.items[0].preview.startsWith('第一行 字字字'));
  assert.ok(result.items[0].preview.endsWith('…'));
  assert.deepEqual([result.items[1].preview, result.items[1].has_en, result.items[1].published], ['短灵感 第二行', false, false]);
  assert.deepEqual([result.items[2].preview, result.items[2].has_en, result.items[2].published], ['没有英文', false, true]);
});

test('the recovery command checks the requested idea translation even after a lost answer', async () => {
  const before = { id, body: '灵感', body_en: 'Old', revision: 1, published_at: '2026-12-20' };
  const edit = { version: 1, item: { body: before.body, body_en: 'New' } };
  const result = await execute(['publish', 'idea', id, '--wait', '0'], () => edit, async ({ op }) => {
    if (op === 'writeIdea') throw new Failure('network');
    return before;
  });
  assert.equal(result.state, 'idea_unconfirmed');
  const resume = row => execute(result.next.split(' ').slice(1), null, async () => row);
  const stale = await resume(before);
  assert.deepEqual([stale.error, stale.target, exitCode(stale)], ['idea_conflict', result.target, 4]);
  assert.equal((await resume({ ...before, ...edit.item, revision: 2 })).state, 'live');
  const incomplete = await execute(['status', 'idea', id], null,
    async ({ op }) => op === 'publicIdea' ? { ...before, revision: undefined } : before);
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.next, 'kosa-admin status idea ' + id + ' --target ' + incomplete.target + ' --wait 90');
});

test('an idea without English stays valid and says what the English page will show', async () => {
  const note = /没有英文，英文页会显示中文原文。/;
  const row = { id, body: '灵感', body_en: null, revision: 1, published_at: '2026-12-20' };
  const ask = (command, item, current = null, written = row) => execute([command, 'idea', id, ...command === 'publish' ? ['--wait', '0'] : []],
    () => ({ item, ...current ? { version: current.revision } : {} }), async ({ op }) => {
      if (op === 'idea') return current;
      if (op === 'writeIdea') return { written: true };
      return written;
    });
  for (const [result, state] of [
    [await ask('check', { body: row.body }), 'valid'],
    [await ask('publish', { body: row.body }), 'live'],
    [await ask('check', { body: row.body }, row), 'already_published'],
    [await ask('publish', { body: row.body }, row), 'live'],
  ]) {
    assert.deepEqual([result.ok, result.state, exitCode(result), result.note], [true, state, 0, undefined]);
    assert.match(result.message, note);
  }
  const english = { ...row, body_en: 'Idea' };
  for (const result of [
    await ask('check', { body: row.body, body_en: 'Idea' }),
    await ask('publish', { body: row.body, body_en: 'Idea' }, null, english),
    // English added to a published idea, and an idea that already has it sent again without.
    await ask('publish', { body: row.body, body_en: 'Idea' }, row, { ...english, revision: 2 }),
    await ask('check', { body: row.body }, english),
    // A refusal has its own message only.
    await ask('publish', { body: '别的' }, { ...row, published_at: null }),
  ]) assert.doesNotMatch(result.message, note);
});

test('an idea draft open in the console is never written over or published', async () => {
  const draft = { id, body: '草稿', body_en: null, revision: 3, published_at: null, updated_at: '2026-12-25T20:55:00Z' };
  for (const input of [{ item: { body: '别的' } }, { item: { body: '别的' }, version: 3 }, { item: { body: draft.body }, version: 3 }]) {
    const result = await execute(['publish', 'idea', id], () => input, async ({ op }) => {
      assert.equal(op, 'idea', 'nothing is written');
      return draft;
    });
    assert.deepEqual([result.error, result.detail, exitCode(result)], ['draft_conflict', { updated: draft.updated_at }, 4]);
    assert.match(result.message, /最后改于北京时间 2026-12-26 04:55:00/);
  }
});

test('distinguishes failed verify, stale Pages, changed content, sign-in check, and live user-facing pages', async t => {
  let live = sha;
  let target = goal;
  let stale = true;
  let job = 'build';
  t.mock.method(globalThis, 'fetch', async raw => {
    const url = new URL(raw);
    if (url.pathname.endsWith('/runs')) {
      return Response.json({ workflow_runs: [{ id: 41, head_sha: sha, status: 'completed', conclusion: 'failure' }] });
    }
    if (url.pathname.endsWith('/jobs')) {
      return Response.json({ jobs: [
        { name: job, status: 'completed', conclusion: 'failure', steps: [{ name: 'Run npm run verify', conclusion: 'failure' }] },
        { name: 'deploy', status: 'completed', conclusion: job === 'build' ? 'skipped' : 'success' },
      ] });
    }
    if (url.pathname.includes('/compare/')) return Response.json({ status: 'ahead', merge_base_commit: { sha } });
    if (url.hostname === 'raw.githubusercontent.com') {
      assert.equal(url.pathname, '/' + repository + '/' + live + '/src/data/list100.json');
      return Response.json([target]);
    }
    assert.equal(url.origin, site.url);
    if (url.pathname === '/ideas/admin/index.html') return new Response('<div data-commit="' + live + '">');
    const title = url.pathname.startsWith('/en/') ? 'Goal' : '目标';
    return new Response('<li class="life-item" data-status="doing"><h2>' + (stale ? 'old' : title) + '</h2></li>');
  });
  assert.equal((await tracker(receipt)()).step, 'Run npm run verify');
  job = 'sign-in-check';
  assert.equal((await tracker(receipt)()).state, 'content_unconfirmed');
  stale = false;
  live = 'b'.repeat(40);
  const result = await tracker(receipt)();
  assert.equal(result.state, 'live');
  assert.equal(result.signInCheck.job, 'sign-in-check');
  assert.equal(result.urls.length, 2);
  target = { ...goal, status: 'todo' };
  assert.equal((await tracker(receipt)()).error, 'superseded');
});

/** A publish of the goal with `submit` failing as given; what comes back and what was asked. */
async function failingSubmit(failure, { after = {}, draft = null } = {}) {
  const operations = [];
  const result = await execute(['publish', 'list100', id, '--wait', '0'], () => input, async request => {
    operations.push(request.op);
    if (request.op === 'status') return status;
    if (request.op === 'checkDraft') return { available: true };
    if (request.op === 'submit') throw failure;
    if (request.op === 'draftState') return draft;
    if (request.op === 'receipt' && operations.includes('submit')) {
      if (after.error) throw after.error;
      return after.record ?? null;
    }
    return null;
  });
  return { result, operations };
}
const staged = (code, stage) => Object.assign(new Failure(code), { stage });

test('a request that never left is not reported as unknown, and a definite refusal names its step', async () => {
  // The session stage: another process holds the lock, or the token could not be refreshed. Nothing was sent.
  for (const code of ['session_busy', 'network', 'service_unavailable', 'login_required']) {
    const { result, operations } = await failingSubmit(staged(code, 'session'));
    assert.deepEqual([result.error, result.step, result.pending], [code, 'sign_in', undefined], code);
    assert.equal(operations.at(-1), 'submit', 'nothing is followed');
  }
  const busy = await failingSubmit(staged('busy', 'request'), { draft: { kind: 'list100', revision: 1 } });
  assert.deepEqual([busy.result.error, busy.result.step, busy.result.draft, exitCode(busy.result)], ['busy', 'publish', 'left_in_console', 5]);
  assert.match(busy.result.message, /没有提交.*同一编号/);
  const refused = await failingSubmit(staged('github_unavailable', 'request'), { draft: { kind: 'list100', revision: 1 } });
  assert.deepEqual([refused.result.error, refused.result.step, refused.result.ok], ['github_unavailable', 'publish', false]);
  const conflict = await failingSubmit(staged('draft_conflict', 'request'));
  assert.deepEqual([conflict.result.error, conflict.result.draft, exitCode(conflict.result)], ['draft_conflict', undefined, 4]);
});

test('once something was sent, a later failure never reads as a failed publish', async () => {
  for (const error of [staged('login_required', 'session'), staged('not_owner', 'request'), new TypeError('boom')]) {
    const { result } = await failingSubmit(staged('network', 'request'), { after: { error } });
    assert.deepEqual([result.ok, result.pending, result.state], [false, true, 'unconfirmed']);
    assert.equal(result.next, 'kosa-admin status list100 ' + id + ' --wait 90');
    assert.match(result.message, /不要说已发布/);
    assert.equal(exitCode(result), error.code === 'login_required' || error.code === 'not_owner' ? 3 : 5);
  }
  // A status query that cannot sign in says so, and that the publish's outcome is not known from it.
  const result = await execute(['status', 'list100', id], null, async ({ op }) => {
    if (op === 'receipt') return { status: 'unknown', items: [] };
    throw staged('login_required', 'session');
  });
  assert.deepEqual([result.state, result.error, exitCode(result)], ['unconfirmed', 'login_required', 3]);
  const saved = await failingSubmit(staged('network', 'request'), { draft: { kind: 'list100', revision: 1 } });
  assert.equal(saved.result.state, 'outcome_unknown');
  assert.equal(saved.result.next, 'kosa-admin status list100 ' + id + ' --wait 90');
});

test('answers that do not have the expected shape are refused, never read as success', async () => {
  const asked = async answers => (await execute(['publish', 'list100', id, '--wait', '0'], () => input,
    async ({ op }) => op === 'checkDraft' ? { available: true } : answers[op]));
  for (const bad of [{ status: 'done' }, [], 'committed', { commit_sha: sha }]) {
    assert.equal((await asked({ receipt: bad })).error, 'bad_response');
  }
  assert.equal((await asked({ receipt: null, status: { ...status, head: undefined } })).error, 'bad_response');
  // A committed record without a commit, or holding another item, is not live.
  const without = await execute(['status', 'list100', id], null, async () => ({ ...receipt, commit_sha: null }));
  assert.deepEqual([without.ok, without.error], [false, 'publish_inactive']);
  const other = await execute(['status', 'list100', id], null, async () => ({ ...receipt, items: [{ ...change, kind: 'fact' }] }));
  assert.deepEqual([other.error, exitCode(other), other.next], ['request_conflict', 4, undefined]);
  const reverted = await execute(['status', 'list100', id], null, async () => ({ ...receipt, status: 'reverted' }));
  assert.deepEqual([reverted.error, exitCode(reverted), reverted.next], ['publish_inactive', 1, undefined]);
  const failed = await execute(['status', 'list100', id], null, async () => ({ id, status: 'failed', reason: 'conflict', items: [] }));
  assert.deepEqual([failed.error, failed.reason, failed.step, exitCode(failed)], ['publish_failed', 'conflict', 'publish', 1]);
});

test('a video needs only its link and what YouTube cannot say, and a retry asks for the same content', async t => {
  const picture = await (await import('sharp')).default({ create: { width: 480, height: 360, channels: 3, background: '#336699' } }).jpeg().toBuffer();
  const asked = [];
  t.mock.method(globalThis, 'fetch', async raw => {
    const url = new URL(raw);
    asked.push(url.hostname + url.pathname);
    if (url.hostname === 'www.youtube.com') return Response.json({ title: '散步' });
    return url.pathname.endsWith('/hqdefault.jpg') ? new Response(picture) : new Response('', { status: 404 });
  });
  const video = { item: { youtube: 'https://youtu.be/Fixture0001?si=x', duration: '1:55', zh: { tag: '随拍' }, en: { tag: 'Walk', title: 'Walking' } } };
  const operations = [];
  let submitted;
  let cover;
  const service = draft => async request => {
    operations.push(request.op);
    if (request.op === 'status') return status;
    if (request.op === 'checkDraft') return { available: true };
    if (request.op === 'draftState') return draft;
    if (request.op === 'upload') {
      assert.match(request.path, /^covers\/Fixture0001-[0-9a-f]{12}\.webp$/);
      cover = Buffer.from(request.bytes, 'base64');
    }
    if (request.op === 'submit') { submitted = request.data; return { status: 'unknown', items: [] }; }
    if (request.op === 'settle') return { status: 'unknown', items: [] };
    return null;
  };
  const first = await execute(['publish', 'video', id, '--wait', '0'], () => video, service(null));
  assert.equal(first.state, 'unknown', JSON.stringify(first));
  assert.equal(submitted.youtube, 'Fixture0001');
  assert.equal(submitted.zh.title, '散步');
  assert.match(submitted.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(asked, ['www.youtube.com/oembed', 'i.ytimg.com/vi/Fixture0001/maxresdefault.jpg',
    'i.ytimg.com/vi/Fixture0001/sddefault.jpg', 'i.ytimg.com/vi/Fixture0001/hqdefault.jpg']);
  // The cover is cut to 16:9, as the console crops a 4:3 thumbnail, and never enlarged.
  const size = await (await import('sharp')).default(cover).metadata();
  assert.deepEqual([size.width, size.height], [480, 270]);
  asked.length = 0;
  const earlier = { ...submitted, date: '2026-01-02' };
  const retry = await execute(['publish', 'video', id, '--wait', '0'], () => video, service({ kind: 'video', revision: 1, data: earlier }));
  assert.equal(retry.state, 'unknown');
  assert.deepEqual(submitted, earlier);
  assert.deepEqual(asked, [], 'nothing is asked of YouTube again');
  const short = await execute(['publish', 'video', id], () => ({ item: { ...video.item, duration: undefined } }), service(null));
  assert.equal(short.error, 'missing_duration');
});

test('a goal marked done gets no date of its own, keeps one asked for, and loses it moving back or given null', async () => {
  const base = { id: 5, status: 'doing', title: { zh: '目标', en: 'Goal' } };
  const done = { ...base, status: 'done' };
  let held = base;
  let checked;
  let sent;
  const service = draft => async request => {
    if (request.op === 'status') return { ...status, list100: [held] };
    if (request.op === 'checkDraft') { checked = request.data; return { available: true }; }
    if (request.op === 'draftState') return draft;
    if (request.op === 'submit') { sent = request.data; throw staged('network', 'request'); }
    return null;
  };
  const ask = (item, { command = 'publish', draft = null } = {}) => {
    [checked, sent] = [undefined, undefined];
    return execute([command, 'list100', id, ...command === 'publish' ? ['--wait', '0'] : []],
      () => ({ version: editable('list100', held).version, item }), service(draft));
  };
  await ask({ id: 5, status: 'done' });
  assert.deepEqual(sent, done, 'done, and no date, as the other finished goals');
  // Nor is a date taken from what an earlier attempt under the same id left in its draft.
  await ask({ id: 5, status: 'done' }, { draft: { kind: 'list100', revision: 1, data: { ...done, completed: '2026-01-02' } } });
  assert.deepEqual(sent, done);
  await ask({ id: 5, status: 'done', completed: '2026-01-02' });
  assert.deepEqual(sent, { ...done, completed: '2026-01-02' }, 'a date asked for is kept');
  held = { ...done, completed: '2026-02-03' };
  await ask({ id: 5, title: { zh: '改名', en: 'Renamed' } });
  assert.equal(sent.completed, '2026-02-03', 'and stays while the goal stays done');
  await ask({ id: 5, status: 'todo' });
  assert.deepEqual(sent, { ...base, status: 'todo' }, 'moving back drops it');
  // null takes the date away and leaves the goal done: checked, then published.
  const valid = await ask({ id: 5, completed: null }, { command: 'check' });
  assert.deepEqual([valid.ok, valid.state, checked], [true, 'valid', done]);
  await ask({ id: 5, completed: null });
  assert.deepEqual(sent, done);
  held = done;
  assert.equal((await ask({ id: 5, completed: null }, { command: 'check' })).error, 'no_changes');
  const refused = await ask({ id: 5, completed: '2026-02-30' });
  assert.deepEqual([refused.error, refused.step, sent], ['invalid_content', 'check', undefined], 'a day that does not exist is refused, and nothing sent');
});

test('a finished goal without a date is live once its row has none, and a cached row still showing one is not', async t => {
  const finished = { ...goal, status: 'done' };
  let date = '<time datetime="2026-12-31">2026-12-31</time>';
  t.mock.method(globalThis, 'fetch', async raw => {
    const url = new URL(raw);
    if (url.pathname.endsWith('/runs')) return Response.json({ workflow_runs: [] });
    if (url.hostname === 'raw.githubusercontent.com') return Response.json([finished]);
    if (url.pathname === '/ideas/admin/index.html') return new Response('<div data-commit="' + sha + '">');
    const title = url.pathname.startsWith('/en/') ? 'Goal' : '目标';
    return new Response('<li class="life-item" data-status="done"><h2>' + title + '</h2>' + date + '</li>');
  });
  const record = { ...receipt, items: [{ ...change, after: finished, before: goal }] };
  assert.equal((await tracker(record)()).state, 'content_unconfirmed');
  date = '';
  const result = await tracker(record)();
  assert.deepEqual([result.ok, result.state, result.urls.length], [true, 'live', 2]);
});

test('a source the raw host fails to serve is read through the API, and nothing else is taken for it', async t => {
  const later = 'b'.repeat(40);
  let api = 200;
  t.mock.method(globalThis, 'fetch', async raw => {
    const url = new URL(raw);
    if (url.pathname.endsWith('/runs')) return Response.json({ workflow_runs: [] });
    if (url.pathname.includes('/compare/')) return Response.json({ status: 'ahead', merge_base_commit: { sha } });
    if (url.hostname === 'raw.githubusercontent.com') return new Response('', { status: 503 });
    if (url.hostname === 'api.github.com') {
      assert.equal(url.pathname, '/repos/' + repository + '/contents/src/data/list100.json');
      assert.equal(url.searchParams.get('ref'), later);
      return api === 200 ? Response.json([goal]) : new Response('', { status: api });
    }
    if (url.pathname === '/ideas/admin/index.html') return new Response('<div data-commit="' + later + '">');
    const title = url.pathname.startsWith('/en/') ? 'Goal' : '目标';
    return new Response('<li class="life-item" data-status="doing"><h2>' + title + '</h2></li>');
  });
  assert.equal((await tracker(receipt)()).state, 'live');
  api = 403;
  const refused = await tracker(receipt)();
  assert.deepEqual([refused.ok, refused.state], [false, 'live_unconfirmed']);
});

test('a failed attempt is not mistaken for the answer to a retry that got none', async () => {
  const old = { id, status: 'failed', reason: 'github_unavailable', items: [], updated_at: '2026-12-25T00:00:00Z' };
  const retry = later => execute(['publish', 'list100', id, '--wait', '0'], () => input, async request => {
    if (request.op === 'status') return status;
    if (request.op === 'checkDraft') return { available: true };
    if (request.op === 'receipt') return later.sent ? later.record : old;
    if (request.op === 'submit') { later.sent = true; throw staged('network', 'request'); }
    return null;
  });
  const unheard = await retry({ record: old });
  assert.deepEqual([unheard.ok, unheard.state, exitCode(unheard)], [false, 'outcome_unknown', 5]);
  const again = await retry({ record: { ...old, updated_at: '2026-12-25T00:01:00Z' } });
  assert.deepEqual([again.error, again.reason], ['publish_failed', 'github_unavailable']);
});

test('the failure of whichever run would deploy the commit is reported with its step', async t => {
  const newer = 'b'.repeat(40);
  const cancelled = { id: 1, head_sha: sha, status: 'completed', conclusion: 'cancelled' };
  let runs;
  t.mock.method(globalThis, 'fetch', async raw => {
    const url = new URL(raw);
    if (url.pathname.endsWith('/runs')) return Response.json({ workflow_runs: runs });
    if (url.pathname.endsWith('/jobs')) return Response.json({ jobs: [{ name: 'build', status: 'completed', conclusion: 'failure',
      steps: [{ name: 'Run npm run verify', conclusion: 'failure' }] }] });
    if (url.pathname.includes('/compare/')) return Response.json({ status: 'behind' });
    return new Response('<div data-commit="' + 'c'.repeat(40) + '">');
  });
  // Replaced in the queue by a newer push, whose run then failed.
  runs = [{ id: 2, head_sha: newer, status: 'completed', conclusion: 'failure' }, cancelled];
  const replaced = await tracker(receipt)();
  assert.deepEqual([replaced.error, replaced.job, replaced.step], ['deployment_failed', 'build', 'Run npm run verify']);
  runs = [cancelled];
  const stopped = await tracker(receipt)();
  assert.deepEqual([stopped.error, stopped.job, stopped.step], ['deployment_failed', 'workflow', 'cancelled']);
});

test('text never comes from the command line', async () => {
  const never = () => assert.fail('nothing is read or sent');
  for (const args of [['publish', 'idea', id, '一句话'], ['publish', 'idea', id, '--body', '一句话'], ['get', 'idea', id, '一句话']]) {
    const result = await execute(args, never, never);
    assert.deepEqual([result.error, exitCode(result)], ['usage', 2]);
  }
});

test('a console draft in the way is named by when it changed and which fields it changes, never by its text', async () => {
  const base = { id: 5, status: 'doing', title: { zh: '目标', en: 'Goal' } };
  const secret = '草稿里的私人文字';
  const ask = async (answer, items = [base]) => execute(['check', 'list100', id], () => ({ version: items.length ? editable('list100', base).version : undefined,
    item: { id: 5, status: 'done', ...(items.length ? {} : { title: base.title }) } }), async ({ op }) => {
    if (op === 'receipt' || op === 'draftState') return null;
    if (op === 'status') return { ...status, list100: items };
    assert.equal(op, 'checkDraft');
    return answer;
  });
  const updated = '2026-12-25T20:55:07.5+00:00';
  const changed = await ask({ available: false, updated, data: { ...base, status: 'todo', title: { zh: secret, en: 'Goal' }, description: { zh: secret, en: secret }, [secret]: 1 } });
  assert.deepEqual([changed.error, changed.step, exitCode(changed)], ['draft_conflict', 'check', 4]);
  assert.deepEqual(changed.detail, { updated, fields: ['status', 'title.zh', 'description'] });
  assert.match(changed.message, /最后改于北京时间 2026-12-26 04:55:07，和网站上不同的字段：status、title\.zh、description）/);
  assert.ok(!JSON.stringify(changed).includes(secret));
  assert.match((await ask({ available: false, updated, data: base })).message, /内容和网站上一样/);
  assert.match((await ask({ available: false, updated, data: base }, [])).message, /网站上还没有这一项/);
  // Anything but a plain yes or no is not taken as a yes.
  assert.equal((await ask({})).error, 'bad_response');
});

test('an article draft is named by the fields of each language', () => {
  const zh = (title, body) => '---\ntitle: "' + title + '"\ndescription: "简介"\ndate: "2026-12-25"\ncategory: 技术\ntags: [AI]\ndraft: false\n---\n\n' + body + '\n';
  const main = { slug: 'a', zh: zh('文章', '正文'), en: null };
  const draft = { slug: 'a', zh: zh('改过', '改过的正文'), en: '---\ntitle: "Post"\ndescription: "Summary"\ndraft: false\n---\n\nBody\n' };
  assert.deepEqual(changedFields('article', draft, main), ['zh.title', 'zh.body', 'en']);
  assert.deepEqual(changedFields('article', { slug: 'a', zh: null, en: null }, main), ['zh']);
  assert.equal(changedFields('article', draft, null), null);
});

test('a draft saved between the check and the submit is named too', async () => {
  const operations = [];
  const result = await execute(['publish', 'list100', id, '--wait', '0'], () => input, async request => {
    operations.push(request.op);
    if (request.op === 'status') return status;
    if (request.op === 'submit') throw staged('draft_conflict', 'request');
    if (request.op === 'checkDraft') return operations.includes('submit') ? { available: false, updated: '2026-12-25T20:55:00Z', data: goal } : { available: true };
    return null;
  });
  assert.deepEqual([result.error, result.step, result.detail], ['draft_conflict', 'publish', { updated: '2026-12-25T20:55:00Z', fields: null }]);
});

// The portable command line: what decides how it runs on each system, without signing in or touching a real store.
const { supported, refusal } = await import('../scripts/admin/node-version.mjs');
const { opener, pastedCode } = await import('../scripts/admin/login.mjs');
const { fileStore, keyringStore, macKeychain } = await import('../scripts/admin/store.mjs');
const { locked } = await import('../scripts/admin/lock.mjs');
const { oldInstall, removeSkill, skillFolders, skillText, writeSkill } = await import('../scripts/admin/setup.mjs');
const { installPrefix, latestRelease, update } = await import('../scripts/admin/update.mjs');
const { checkPackage, packageFiles, sourceFiles, transform } = await import('../scripts/admin/pack.mjs');
const { invoke } = await import('../scripts/admin/broker.mjs');
const fs = await import('node:fs');
const os = await import('node:os');
const path = await import('node:path');
const { setTimeout: wait } = await import('node:timers/promises');

const scratch = t => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'admin-unit-')));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
};

test('an older Node is told what to install, in one JSON line, before anything else loads', () => {
  for (const [version, ok] of [['20.18.1', false], ['22.11.9', false], ['22.12.0', true], ['v22.19.0', true], ['24.0.0', true], ['26.3.1', true]]) {
    assert.equal(supported(version), ok, version);
  }
  const answer = refusal('v20.18.1');
  assert.deepEqual([answer.ok, answer.error, exitCode(answer)], [false, 'node_unsupported', 2]);
  assert.match(answer.message, /22\.12\.0.*v20\.18\.1/);
});

test('login takes --no-browser and --store file, and nothing else', async () => {
  const asked = [];
  const call = async request => { asked.push(request); return { state: 'signed_in', store: 'file' }; };
  const result = await execute(['login', '--no-browser', '--store', 'file'], null, call);
  assert.deepEqual(asked, [{ op: 'login', browser: false, store: 'file' }]);
  assert.match(result.message, /只有本账号能读的文件/);
  for (const args of [['login', '--store', 'keychain'], ['login', '--browser'], ['whoami', '--no-browser'], ['logout', 'x']]) {
    assert.equal((await execute(args, null, call)).error, 'usage', args.join(' '));
  }
  assert.equal(asked.length, 1);
});

test('the address pasted after signing in elsewhere gives the code, and nothing else does', () => {
  const code = randomUUID();
  assert.deepEqual(pastedCode(`  http://127.0.0.1:53682/callback?code=${code}  `), { code });
  assert.deepEqual(pastedCode(code), { code });
  assert.deepEqual(pastedCode('http://127.0.0.1:53682/callback?error=access_denied&error_description=x'), { cancelled: true });
  assert.deepEqual(pastedCode('http://127.0.0.1:53682/callback#error=server_error'), { cancelled: true });
  for (const other of [`http://localhost:53682/callback?code=${code}`, `https://evil.example/callback?code=${code}`,
    `http://127.0.0.1:53682/other?code=${code}`, `http://127.0.0.1:53682/callback?code=${code}&code=${code}`, 'hello', '']) {
    assert.equal(pastedCode(other), null, other);
  }
  assert.deepEqual(opener('https://x.test/a?b=1&c=2', { platform: 'darwin', env: {} }), ['/usr/bin/open', ['https://x.test/a?b=1&c=2']]);
  const windows = opener('https://x.test/a?b=1&c=2', { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } });
  assert.deepEqual(windows[1], ['url.dll,FileProtocolHandler', 'https://x.test/a?b=1&c=2']);
  assert.match(windows[0], /rundll32\.exe$/);
  assert.deepEqual(opener('u', { platform: 'linux', env: {} }), ['xdg-open', ['u']]);
  assert.deepEqual(opener('u', { platform: 'linux', env: { BROWSER: '/usr/bin/firefox' } }), ['/usr/bin/firefox', ['u']]);
});

test('the Mac keychain store passes the session on standard input, reads it back, and names what went wrong', { skip: process.platform === 'win32' && 'a macOS store, with macOS paths' }, async t => {
  const home = scratch(t);
  // Neither a default keychain nor the login keychain's file: nothing else is tried.
  const store = macKeychain({ home, run: async args => args[0] === 'default-keychain' ? { status: 50, stdout: '', stderr: 'none' } : assert.fail('nothing is run without the keychain') });
  await assert.rejects(store.read(), { code: 'keychain_unavailable' });
  fs.mkdirSync(path.join(home, 'Library', 'Keychains'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Library', 'Keychains', 'login.keychain-db'), '');
  let held = null;
  const calls = [];
  const fake = async (args, { input } = {}) => {
    if (args[0] === 'default-keychain') return { status: 0, stdout: '    "' + path.join(home, 'Library', 'Keychains', 'login.keychain-db') + '"\n', stderr: '' };
    calls.push({ args, input });
    if (args[0] === '-i') {
      held = input.match(/ -w (\S+) /)[1];
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'find-generic-password') return held === null ? { status: 44, stdout: '', stderr: 'not found' } : { status: 0, stdout: held + '\n', stderr: '' };
    held = null;
    return { status: 0, stdout: '', stderr: '' };
  };
  const keychain = macKeychain({ home, run: fake });
  assert.equal(await keychain.read(), null);
  const session = JSON.stringify({ origin: 'https://x.supabase.co', key: 'sb_publishable_x', access: 'a'.repeat(1500), refresh: 'r', expires: 1 });
  await keychain.write(session);
  assert.equal(await keychain.read(), session);
  const written = calls.find(call => call.args[0] === '-i');
  assert.ok(!written.args.some(arg => arg.includes('a'.repeat(20))), 'the secret is no argument');
  assert.ok(!written.input.includes('a'.repeat(20)), 'it goes in deflated and encoded');
  assert.ok(written.input.endsWith('"' + path.join(home, 'Library', 'Keychains', 'login.keychain-db') + '"\n'), 'the keychain is named');
  await keychain.remove();
  assert.equal(await keychain.read(), null);
  // A line long enough to be split by `security -i` is never sent.
  const random = (await import('node:crypto')).randomBytes(6000).toString('base64');
  await assert.rejects(keychain.write(JSON.stringify({ access: random })), { code: 'keychain_denied', detail: 'too_long' });
  for (const [answer, code] of [[{ status: 36, stdout: '', stderr: 'User interaction is not allowed.' }, 'keychain_locked'],
    [{ status: null, stdout: '', stderr: '', timedOut: true }, 'keychain_locked'], [{ status: 51, stdout: '', stderr: 'other' }, 'keychain_denied']]) {
    await assert.rejects(macKeychain({ home, run: async args => args[0] === 'default-keychain' ? { status: 1, stdout: '' } : answer }).read(), { code });
  }
  await assert.rejects(macKeychain({ home, run: async args => args[0] === 'default-keychain' ? { status: 1, stdout: '' } : { status: 0, stdout: 'not base64!\n', stderr: '' } }).read(), { code: 'session_unreadable' });
  // `security -i` answering 0 for a line it did not take as meant: only what reads back counts.
  await assert.rejects(macKeychain({ home, run: async args => args[0] === '-i' ? { status: 0 } : { status: 44, stdout: '' } }).write(session),
    { code: 'keychain_denied', detail: 'unverified' });
});

test('Credential Manager and the Secret Service are reached through the keyring library, pinned, with no silent fallback', async () => {
  const made = [];
  let secret = null;
  const module = { AsyncEntry: class {
    constructor(...args) { made.push(args); }
    async getSecret() { return secret === null ? null : Array.from(secret); }
    async setSecret(bytes) { secret = Buffer.from(bytes); }
    async deleteCredential() { secret = null; return true; }
  } };
  const linux = keyringStore({ platform: 'linux', load: async () => module });
  assert.equal(linux.name, 'secret-service');
  assert.equal(await linux.read(), null);
  await linux.write('{"session":true}');
  assert.equal(await linux.read(), '{"session":true}');
  assert.ok(secret.length < 2560);
  assert.deepEqual(made[0], ['space.kosatomoro.kosa-admin', 'owner-session', { linux: { store: 'secret-service' } }]);
  const windows = keyringStore({ platform: 'win32', load: async () => module });
  assert.equal(windows.name, 'windows-credential-manager');
  await windows.read();
  assert.deepEqual(made[1], ['space.kosatomoro.kosa-admin', 'owner-session', undefined]);
  const failing = code => keyringStore({ platform: 'linux', load: async () => ({ AsyncEntry: class {
    constructor() { if (code === 'construct') throw Object.assign(new Error('no D-Bus'), { code: 'PlatformFailure' }); }
    async getSecret() { throw Object.assign(new Error('x'), { code }); }
  } }) });
  for (const [code, expected] of [['NoStorageAccess', 'keychain_locked'], ['PlatformFailure', 'keychain_unavailable'], ['construct', 'keychain_unavailable'],
    ['BadDataFormat', 'session_unreadable'], ['Ambiguous', 'keychain_denied']]) {
    await assert.rejects(failing(code).read(), { code: expected }, code);
  }
  await assert.rejects(keyringStore({ platform: 'linux', load: async () => { throw new Error('missing'); } }).read(), { code: 'keychain_unavailable' });
  // A keyring waiting to be unlocked with nobody to unlock it. The library cancels only a call that has not started,
  // so a started one is given up by the store's own timer: this one never answers, whatever its signal says.
  const signals = [];
  const waiting = keyringStore({ platform: 'linux', timeout: 50, load: async () => ({ AsyncEntry: class {
    getSecret(signal) {
      signals.push(signal);
      return new Promise(() => {});
    }
  } }) });
  const started = performance.now();
  await assert.rejects(waiting.read(), { code: 'keychain_locked', detail: 'timeout' });
  assert.ok(performance.now() - started < 5000);
  assert.ok(signals.length === 1 && signals[0].aborted, 'a call still queued is cancelled as well');
  // A call the library cancelled before it started says so as itself.
  const queued = keyringStore({ platform: 'linux', timeout: 50, load: async () => ({ AsyncEntry: class {
    getSecret(signal) {
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'Cancelled' }))));
    }
  } }) });
  await assert.rejects(queued.read(), { code: 'keychain_locked' });
  secret = Buffer.from('not deflated');
  await assert.rejects(linux.read(), { code: 'session_unreadable' });
});

test('the file a machine without a store may use is readable by its account only', { skip: process.platform === 'win32' && 'Windows has no Unix modes' }, async t => {
  const folder = path.join(scratch(t), 'state');
  const store = fileStore(folder);
  assert.equal(await store.read(), null);
  await store.write('{"a":1}');
  assert.equal(await store.read(), '{"a":1}');
  assert.equal(fs.statSync(store.path).mode & 0o777, 0o600);
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  fs.chmodSync(store.path, 0o644);
  await assert.rejects(store.read(), { code: 'file_store_insecure' });
  fs.chmodSync(store.path, 0o600);
  fs.chmodSync(folder, 0o755);
  await assert.rejects(store.read(), { code: 'file_store_insecure' });
  fs.chmodSync(folder, 0o700);
  await store.remove();
  assert.equal(await store.read(), null);
});

test('one process at a time holds the session, and a lock left by a process that has gone is taken back', async t => {
  const folder = scratch(t);
  const order = [];
  await Promise.all([1, 2, 3].map(n => locked(folder, async () => {
    order.push('in' + n);
    await wait(30);
    order.push('out' + n);
  })));
  for (let i = 0; i < order.length; i += 2) assert.equal(order[i].slice(2), order[i + 1].slice(3), order.join());
  fs.writeFileSync(path.join(folder, 'session.lock'), JSON.stringify({ pid: 2 ** 30, token: 'gone', at: Date.now() }));
  assert.equal(await locked(folder, async () => 'taken'), 'taken');
  assert.ok(!fs.existsSync(path.join(folder, 'session.lock')));
  fs.writeFileSync(path.join(folder, 'session.lock'), JSON.stringify({ pid: process.pid, token: 'mine', at: Date.now() }));
  await assert.rejects(locked(folder, async () => 'never', { wait: 300 }), { code: 'session_busy' });
  fs.writeFileSync(path.join(folder, 'session.lock'), JSON.stringify({ pid: process.pid, token: 'old', at: Date.now() - 3_600_000 }));
  assert.equal(await locked(folder, async () => 'stale'), 'stale');
});

test('requests still pass through JSON, as they did over the pipe to the Mac program', async t => {
  const folder = scratch(t);
  const stored = { origin: 'https://fixture.supabase.co', key: 'sb_publishable_fixture', access: 'token', refresh: 'r', expires: Date.now() / 1000 + 3600 };
  const store = { name: 'memory', async read() { return JSON.stringify(stored); }, async probe() {}, async write() {}, async remove() {} };
  t.mock.method(globalThis, 'fetch', async raw => {
    const url = new URL(raw);
    if (url.pathname === '/auth/v1/user') return Response.json({ id: 'owner' });
    if (url.pathname === '/rest/v1/rpc/is_site_owner') return Response.json(true);
    return assert.fail('nothing else is asked: ' + url.pathname);
  });
  const options = { directory: folder, store };
  // `base: undefined` is dropped on the way, so the item is refused before anything is sent.
  await assert.rejects(invoke({ op: 'submit', id, kind: 'list100', key: '5', data: goal, base: undefined }, options), { code: 'invalid_item', stage: 'request' });
  assert.deepEqual(await invoke({ op: 'whoami' }, options), { state: 'owner', store: 'memory' });
  await assert.rejects(invoke({ op: 'undo', id }, options), { code: 'invalid_operation' });
  await assert.rejects(invoke('whoami', options), { code: 'invalid_request', stage: 'session' });
});

test('setup writes the skill only into its own folders, with this machine\'s paths', async t => {
  const home = scratch(t);
  const env = {};
  assert.deepEqual(skillFolders({ home, env }).map(folder => folder.agents), ['Codex, Antigravity']);
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity'), { recursive: true });
  assert.deepEqual(skillFolders({ home, env }).map(folder => folder.path), [path.join(home, '.agents', 'skills'), path.join(home, '.claude', 'skills'),
    path.join(home, '.gemini', 'antigravity', 'skills')]);
  const custom = path.join(home, 'claude-config');
  fs.mkdirSync(custom);
  assert.equal(skillFolders({ home, env: { CLAUDE_CONFIG_DIR: custom } })[1].path, path.join(custom, 'skills'));
  const text = skillText({ node: '/opt/node/bin/node', command: '/opt/kosa/kosa-admin.mjs', platform: 'linux' });
  assert.match(text, /"\/opt\/node\/bin\/node" "\/opt\/kosa\/kosa-admin\.mjs" whoami/);
  assert.match(skillText({ node: 'C:\\node\\node.exe', command: 'C:\\npm\\kosa-admin.mjs', platform: 'win32' }), /& "C:\\node\\node\.exe" "C:\\npm\\kosa-admin\.mjs" whoami/);
  const folder = path.join(home, '.agents', 'skills');
  assert.equal(writeSkill(folder, text).state, 'installed');
  assert.equal(writeSkill(folder, text + '\n').state, 'updated');
  assert.equal(fs.readFileSync(path.join(folder, 'kosatomoro-website', 'SKILL.md'), 'utf8'), text + '\n');
  assert.deepEqual(fs.readdirSync(folder), ['kosatomoro-website'], 'no half-written folder is left');
  const theirs = path.join(home, 'theirs');
  fs.mkdirSync(path.join(theirs, 'kosatomoro-website'), { recursive: true });
  assert.equal(writeSkill(theirs, text).state, 'left_alone');
  assert.equal(removeSkill(theirs).state, 'left_alone');
  assert.equal(removeSkill(folder).state, 'removed');
  assert.equal(removeSkill(folder).state, 'absent');
});

test('setup notices the Mac-only install it replaces', { skip: process.platform === 'win32' && 'a Mac layout' }, async t => {
  const home = scratch(t);
  assert.equal(oldInstall({ home }), null);
  const app = path.join(home, 'Library', 'Application Support', 'space.kosatomoro.admin', 'app');
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, 'admin'), '');
  fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  fs.symlinkSync(path.join(app, 'admin'), path.join(home, '.local', 'bin', 'kosa-admin'));
  assert.equal(oldInstall({ home }).command, path.join(home, '.local', 'bin', 'kosa-admin'));
});

test('update installs the newest release over this copy with npm, or says what to run', async t => {
  const releases = [
    { tag_name: 'kosa-admin-v1.2.0', draft: false, prerelease: false, assets: [{ name: 'kosa-admin-1.2.0.tgz', browser_download_url: 'https://github.com/KosaTomoro/kosatomoro.github.io/releases/download/kosa-admin-v1.2.0/kosa-admin-1.2.0.tgz' }] },
    { tag_name: 'kosa-admin-v9.0.0', draft: false, prerelease: true, assets: [{ name: 'kosa-admin-9.0.0.tgz', browser_download_url: 'https://github.com/KosaTomoro/kosatomoro.github.io/releases/download/kosa-admin-v9.0.0/kosa-admin-9.0.0.tgz' }] },
    { tag_name: 'kosa-admin-v8.0.0', draft: false, prerelease: false, assets: [{ name: 'kosa-admin-8.0.0.tgz', browser_download_url: 'https://evil.example/kosa-admin-8.0.0.tgz' }] },
    { tag_name: 'v3.0.0', draft: false, prerelease: false, assets: [] },
  ];
  const latest = await latestRelease({ fetchImpl: async () => Response.json(releases) });
  assert.deepEqual([latest.version, latest.url.endsWith('/kosa-admin-1.2.0.tgz')], ['1.2.0', true]);
  await assert.rejects(latestRelease({ fetchImpl: async () => new Response('', { status: 403 }) }), { code: 'update_unavailable' });
  assert.equal(installPrefix(path.join('/opt', 'prefix', 'lib', 'node_modules', 'kosa-admin'), 'linux'), path.join('/opt', 'prefix'));
  assert.equal(installPrefix(path.join('C:', 'npm', 'node_modules', 'kosa-admin'), 'win32'), path.join('C:', 'npm'));
  assert.equal(installPrefix(path.join('/repo', 'scripts', 'admin'), 'linux'), null);
  const folder = scratch(t);
  const log = path.join(folder, 'npm-args.json');
  const npm = path.join(folder, 'npm-cli.js');
  fs.writeFileSync(npm, `require('fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2))); process.exit(Number(process.env.NPM_EXIT || 0));`);
  const ready = { latest: async () => latest, prefix: path.join(folder, 'prefix'), npm };
  // What npm would have put there: the new copy, which writes its own skill.
  const installed = path.join(folder, 'prefix', ...(process.platform === 'win32' ? [] : ['lib']), 'node_modules', 'kosa-admin', 'scripts', 'admin');
  fs.mkdirSync(installed, { recursive: true });
  fs.writeFileSync(path.join(installed, 'kosa-admin.mjs'), 'console.log(JSON.stringify({ ok: true, skills: [{ state: "updated" }], args: process.argv.slice(2) }));');
  const done = await update([], ready);
  assert.deepEqual([done.ok, done.state, done.version, done.skills], [true, 'updated', '1.2.0', [{ state: 'updated' }]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(log, 'utf8')), ['install', '--global', '--prefix', path.join(folder, 'prefix'), '--no-audit', '--no-fund', latest.url]);
  process.env.NPM_EXIT = '1';
  t.after(() => delete process.env.NPM_EXIT);
  const failed = await update([], ready);
  assert.deepEqual([failed.ok, failed.error, failed.command, exitCode(failed)], [false, 'update_failed', 'npm install -g ' + latest.url, 2]);
  assert.equal((await update([], { ...ready, prefix: null })).command, 'npm install -g ' + latest.url);
  assert.equal((await update(['--check'], ready)).state, 'update_available');
  assert.equal((await update([], { ...ready, latest: async () => null })).state, 'up_to_date');
  await assert.rejects(update(['--force'], ready), { code: 'usage' });
});

test('the package holds the command and the rules it loads, as JavaScript, and nothing private', () => {
  const files = packageFiles();
  const names = Object.keys(files);
  assert.ok(names.includes('scripts/admin/kosa-admin.mjs') && names.includes('scripts/admin/SKILL.md') && names.includes('src/lib/content-schema.js'));
  assert.ok(!names.some(name => name.endsWith('.ts') || name.startsWith('tests/') || name.startsWith('src/data/') || name.endsWith('.swift')), names.join());
  assert.deepEqual(checkPackage(files, names), []);
  const manifest = JSON.parse(files['package.json']);
  assert.deepEqual([manifest.name, manifest.bin['kosa-admin'], manifest.engines.node], ['kosa-admin', 'scripts/admin/kosa-admin.mjs', '>=22.12.0']);
  assert.deepEqual(Object.keys(manifest.dependencies), ['@napi-rs/keyring', 'sharp']);
  assert.equal(manifest.scripts, undefined, 'no install scripts');
  // Only Node's own modules and the two dependencies are imported from outside the package.
  for (const [name, text] of Object.entries(files)) {
    if (!/\.m?js$/.test(name)) continue;
    for (const match of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^'".][^'"]*)['"]/g)) {
      assert.ok(match[1].startsWith('node:') || ['sharp', '@napi-rs/keyring'].includes(match[1]), `${name} imports ${match[1]}`);
    }
  }
  assert.match(transform('a.ts', "import { x } from './b.ts';\nimport type { Y } from './c.ts';\nconst z: number = 1;\n"),
    /^import \{ x \} from '\.\/b\.js';\n *\nconst z +=  ?1;\n$/);
  assert.deepEqual(checkPackage({ 'a.js': 'const key = "sb_secret_abc";' }, ['a.js']), ['a.js holds a secret key']);
  assert.deepEqual(checkPackage({ 'a.js': '// someone@example.com' }, ['a.js']), ['a.js holds an email address']);
  assert.deepEqual(checkPackage({ 'a.js': '"/Users/someone/x"' }, ['a.js']), ['a.js holds a path on a computer']);
  assert.match(checkPackage({ 'a.js': '' }, ['a.js', 'b.js'])[0], /files differ/);
  assert.ok(sourceFiles().every(file => !file.startsWith('tests/')));
});
