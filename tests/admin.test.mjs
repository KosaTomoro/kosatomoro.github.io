import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { execute } from '../scripts/admin/commands.mjs';
import { editable, prepare } from '../scripts/admin/content.mjs';
import { exitCode, Failure } from '../scripts/admin/result.mjs';
import { tracker } from '../scripts/admin/track.mjs';
import { repository, site } from '../src/config.ts';

const id = randomUUID();
const goal = { id: 5, status: 'doing', title: { zh: '目标', en: 'Goal' } };
const status = { ready: true, version: 5, database: 5, kinds: ['list100', 'article'], list100: [], articles: [], tags: {} };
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
  assert.equal((await run({ item: { body: row.body, body_en: 'Idea' }, version: 2 }, async () => row)).error, 'draft_conflict');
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
