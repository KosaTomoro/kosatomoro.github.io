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

test('a goal marked done gets its date, and loses it when it moves back, as in the console', async () => {
  const base = { id: 5, status: 'doing', title: { zh: '目标', en: 'Goal' } };
  let held = base;
  let sent;
  const service = draft => async request => {
    if (request.op === 'status') return { ...status, list100: [held] };
    if (request.op === 'checkDraft') return { available: true };
    if (request.op === 'draftState') return draft;
    if (request.op === 'submit') { sent = request.data; throw staged('network', 'request'); }
    if (request.op === 'settle') return null;
    return null;
  };
  const ask = (item, draft = null) => execute(['publish', 'list100', id, '--wait', '0'],
    () => ({ version: editable('list100', held).version, item }), service(draft));
  await ask({ id: 5, status: 'done' });
  assert.match(sent.completed, /^\d{4}-\d{2}-\d{2}$/);
  // A retry on a later day asks for the same date, the one the draft holds.
  await ask({ id: 5, status: 'done' }, { kind: 'list100', revision: 1, data: { ...sent, completed: '2026-01-02' } });
  assert.equal(sent.completed, '2026-01-02');
  held = { ...base, status: 'done', completed: '2026-02-03' };
  await ask({ id: 5, status: 'todo' });
  assert.equal(sent.completed, undefined);
  await ask({ id: 5, title: { zh: '改名', en: 'Renamed' } });
  assert.equal(sent.completed, '2026-02-03');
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
