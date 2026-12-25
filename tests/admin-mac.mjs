// Run explicitly on a Mac. This extra Swift build and fixture site stay out of
// the Pages verify budget. All HTTP, including the GitHub App, ends locally.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { linkNodeModules } from '../scripts/link-node-modules.mjs';
import { build, callback, invoke } from '../scripts/admin/broker.mjs';
import { execute } from '../scripts/admin/commands.mjs';
import { repository, site } from '../src/config.ts';
import { createHandler } from '../supabase/functions/console-publish/handler.ts';
import { createConsoleDatabase, createGitHubStandIn } from './console-stand-ins.mjs';

const root = resolve(import.meta.dirname, '..');
const response = (value, status = 200) => Response.json(value, { status });
const key = 'sb_publishable_fixture';
const profile = {
  tagline: { zh: '例子', en: 'Example' }, description: { zh: '简介', en: 'Description' },
  welcome: { zh: '欢迎', en: 'Welcome' }, intro: { zh: ['第一段'], en: ['First paragraph'] },
  motto: 'Fixture', personalLine: { zh: '一句话', en: 'One line' }, birth: '2001-01',
  experience: [], avatar: { jpg: '/images/avatar.jpg', size: 400 },
};

function githubFixture() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  const appId = '123456';
  const github = createGitHubStandIn({ repository, appId, publicKey, files: {
    'src/data/list100.json': '[]', 'src/data/videos.json': '[]', 'src/data/curiosities.json': '[]',
    'src/data/profile.json': JSON.stringify(profile), 'src/data/tags.json': '{}',
  } });
  return { github, appId, privateKey };
}

function mockService(t, origin, state) {
  const { github, appId, privateKey } = githubFixture();
  const db = createConsoleDatabase();
  const ideas = new Map();
  const localFetch = globalThis.fetch;
  const config = {
    SUPABASE_URL: origin, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: key }),
    CONSOLE_GITHUB_APP_ID: appId, CONSOLE_GITHUB_PRIVATE_KEY: privateKey,
  };
  const handler = createHandler({
    env: name => config[name], githubApi: 'https://github.test', log: () => {},
    fetch: (url, init) => new URL(url).origin === 'https://github.test'
      ? github.fetch(url, init) : route(new URL(url), init),
  });

  async function route(url, init) {
    assert.equal(url.origin, origin);
    const path = url.pathname;
    const headers = new Headers(init.headers);
    if (path === '/ideas/admin/index.html') {
      return new Response('<div class="console" data-ideas-editor data-url="' + origin + '" data-key="' + key + '"></div>');
    }
    if (path === '/auth/v1/authorize') {
      assert.equal(url.searchParams.get('provider'), 'github');
      assert.equal(url.searchParams.get('redirect_to'), callback.href);
      assert.equal(url.searchParams.get('code_challenge_method'), 's256');
      state.challenge = url.searchParams.get('code_challenge');
      state.code = randomUUID();
      const result = await localFetch(callback.href + '?code=' + state.code);
      assert.equal(result.status, 200);
      return response({});
    }
    assert.equal(headers.get('apikey'), key);
    const upload = path.startsWith('/storage/v1/') && init.method === 'POST';
    const body = init.body && !upload ? JSON.parse(init.body) : {};
    if (path === '/auth/v1/token') {
      const refresh = url.searchParams.get('grant_type') === 'refresh_token';
      if (refresh) {
        state.rotations++;
        assert.equal(body.refresh_token, state.refresh);
      } else {
        assert.equal(body.auth_code, state.code);
        assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), state.challenge);
      }
      state.access = randomUUID();
      state.refresh = randomUUID();
      return response({ access_token: state.access, refresh_token: state.refresh,
        provider_token: 'discard-me', expires_in: refresh ? 3600 : 90 });
    }
    if (path === '/rest/v1/ideas') {
      if (!url.searchParams.has('id')) {
        assert.equal(headers.get('authorization'), 'Bearer ' + state.access);
        return response([...ideas.values()]);
      }
      const item = ideas.get(url.searchParams.get('id').slice(3));
      if (!headers.has('authorization')) state.publicReads++;
      return response(item && (item.published_at || headers.has('authorization')) ? [item] : []);
    }
    assert.equal(headers.get('authorization'), 'Bearer ' + state.access);
    if (path === '/auth/v1/logout') {
      assert.equal(url.searchParams.get('scope'), 'local');
      if (state.logoutFailure) return response({}, state.logoutFailure);
      state.revokes++;
      return new Response(null, { status: 204 });
    }
    if (path === '/auth/v1/user') {
      if (state.redirect) return Response.redirect(origin + '/forbidden');
      if (state.revoked) return response({}, 403);
      return response({ id: 'owner' });
    }
    if (path === '/rest/v1/rpc/is_site_owner') return response(state.owner);
    if (path === '/functions/v1/console-publish') {
      assert.equal(headers.get('origin'), site.url);
      assert.ok(['status', 'article', 'publish', 'settle'].includes(body.action));
      const answer = await handler(new Request(url, init));
      if (body.action === 'publish' && state.dropAnswer) {
        state.dropAnswer = false;
        return response({}, 502);
      }
      return answer;
    }
    if (path.startsWith('/storage/v1/')) {
      const result = db.storage(init.method ?? 'GET', path, { owner: true, type: headers.get('content-type'),
        body: upload ? init.body : body });
      if (result.bytes) return new Response(result.bytes);
      return result.status === 204 ? new Response(null, { status: 204 }) : response(result.body, result.status);
    }
    if (path === '/rest/v1/rpc/write_idea' || path === '/rest/v1/rpc/translate_idea') {
      const before = ideas.get(body.p_id);
      if (path.endsWith('write_idea')) {
        assert.equal(body.p_publish, true);
        assert.equal(body.p_revision, before?.revision ?? null);
      }
      const item = { id: body.p_id, body: body.p_body ?? before.body, body_en: body.p_body_en,
        revision: (before?.revision ?? 0) + 1, published_at: new Date().toISOString() };
      ideas.set(item.id, item);
      return response(item);
    }
    const result = path.startsWith('/rest/v1/rpc/') ? db.rpc(path.split('/').at(-1), body)
      : db.select(path.slice('/rest/v1/'.length), url.searchParams);
    assert.ok(result, 'unexpected path ' + path);
    return response(result.body, result.status);
  }
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.origin === site.url) {
      if (!state.dist) return new Response('', { status: 404 });
      return new Response(readFileSync(join(state.dist, url.pathname, url.pathname.endsWith('/') ? 'index.html' : '')));
    }
    if (url.hostname === 'api.github.com') {
      if (url.pathname.includes('/compare/')) {
        return response({ status: 'ahead', merge_base_commit: { sha: url.pathname.split('/').at(-1).split('...')[0] } });
      }
      return response({ workflow_runs: [] });
    }
    assert.equal(url.hostname, 'raw.githubusercontent.com');
    const [, , , sha, ...path] = url.pathname.split('/');
    assert.equal(sha, github.head().oid);
    return new Response(github.head().tree.get(path.join('/')));
  });
  return { route, github, db };
}

function buildFixture(directory, head) {
  const work = join(directory, 'blog');
  mkdirSync(work);
  for (const name of ['src', 'public', 'scripts', 'package.json', 'astro.config.mjs', 'tsconfig.json']) {
    cpSync(join(root, name), join(work, name), { recursive: true, filter: path => path !== join(root, 'src/content') });
  }
  linkNodeModules(root, work);
  for (const [path, content] of head.tree) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), content);
  }
  execFileSync('npm', ['run', 'build'], { cwd: work, stdio: ['ignore', 'ignore', 'inherit'],
    env: { PATH: process.env.PATH, GITHUB_SHA: head.oid, ASTRO_TELEMETRY_DISABLED: '1' } });
  return join(work, 'dist');
}

test('Mac broker, loopback login, real publishing handler and isolated Pages build', { timeout: 180_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'admin-fixture-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  build(directory, join(root, 'tests/admin-fixture.swift'));
  const binary = join(directory, 'kosa-admin');
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const state = { rotations: 0, revokes: 0, owner: false, publicReads: 0 };
  const { route, github, db } = mockService(t, origin, state);
  server.on('request', async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const reply = await route(new URL(req.url, origin), {
      method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    res.writeHead(reply.status, Object.fromEntries(reply.headers)).end(Buffer.from(await reply.arrayBuffer()));
  });
  const env = { FIXTURE_ORIGIN: origin, FIXTURE_DIRECTORY: directory };
  const call = request => invoke(request, binary, env);
  const run = (args, input) => execute(args, () => input, call);
  await assert.rejects(call({ op: 'login' }), { code: 'not_owner' });
  assert.equal(state.revokes, 1);
  state.owner = true;
  assert.deepEqual(await call({ op: 'login' }), { state: 'signed_in' });
  assert.ok(!readFileSync(join(directory, 'fixture.json'), 'utf8').includes('discard-me'));
  const sessions = await Promise.all(Array.from({ length: 5 }, () => call({ op: 'whoami' })));
  assert.ok(sessions.every(item => item.state === 'owner'));
  assert.equal(state.rotations, 1);
  await assert.rejects(invoke({ op: 'whoami' }, binary, { ...env, FIXTURE_LOCKED: '1' }), { code: 'keychain_locked_or_denied' });
  await assert.rejects(call({ op: 'undo', id: randomUUID() }), { code: 'invalid_operation' });
  await assert.rejects(call({ op: 'submit', id: randomUUID(), kind: 'article', key: 'a', base: null,
    data: { slug: 'a', zh: null, en: null } }), { code: 'invalid_article' });
  state.redirect = true;
  await assert.rejects(call({ op: 'whoami' }), { code: 'request_refused' });
  state.redirect = false;

  const ideaId = randomUUID();
  const idea = { item: { body: '测试' } };
  const publish = (kind, id, input) => run(['publish', kind, id, '--wait', '0'], input);
  assert.equal((await publish('idea', ideaId, idea)).state, 'live');
  assert.equal((await publish('idea', ideaId, idea)).revision, 1);
  const translation = { item: { body: '测试', body_en: 'Test' }, version: 1 };
  const checked = await run(['check', 'idea', ideaId], translation);
  const track = ['status', 'idea', ideaId, '--target', checked.target];
  assert.equal((await run(track)).error, 'idea_conflict');
  assert.equal((await publish('idea', ideaId, translation)).revision, 2);
  assert.equal((await run(track)).state, 'live');
  const listed = await run(['get', 'idea']);
  assert.equal(listed.items[0].key, ideaId);
  assert.equal(listed.items[0].version, 2);
  assert.equal(state.publicReads, 4);
  assert.equal(github.commits.length, 1);

  const image = join(directory, 'test.png');
  await sharp({ create: { width: 80, height: 60, channels: 3, background: 'white' } }).png().toFile(image);
  const ids = new Map();
  const about = await run(['get', 'profile']);
  const samples = {
    list100: { item: { id: 5, status: 'doing', title: { zh: '目标', en: 'Goal' } } },
    fact: { item: { id: 1, date: '2026-12-20', zh: { topic: '小知识', title: '标题', body: '甲' },
      en: { topic: 'Topic', title: 'Title', body: 'One' } } },
    video: { image, item: { youtube: 'Fixture0001', date: '2026-12-21', duration: '1:55',
      zh: { tag: '随拍', title: '影像' }, en: { tag: 'Walk', title: 'Film' } } },
    profile: { version: about.version, image, item: { motto: 'A new motto.' } },
    article: { images: { a: image }, item: { slug: 'notice',
      zh: { title: '文章', description: '描述', category: '技术', date: '2026-12-22', tags: ['测试'],
        body: '## 开始\n\n中文正文\n\n![示意](upload:a)\n' },
      en: { title: 'Post', description: 'Summary', body: '## Begin\n\nEnglish body\n\n![Diagram](upload:a)\n' },
      tags: { '测试': { name: 'Test', slug: 'test' } } } },
  };
  const other = randomUUID();
  db.rpc('save_console_draft', { p_id: other, p_kind: 'list100', p_key: '4', p_data: {}, p_base: null, p_revision: null });
  state.dropAnswer = true;
  for (const [kind, input] of Object.entries(samples)) {
    const id = randomUUID();
    ids.set(kind, id);
    const result = await publish(kind, id, input);
    assert.equal(result.pending, true, JSON.stringify(result));
    assert.equal(result.commit, github.head().oid);
    assert.equal((await publish(kind, id, input)).commit, result.commit, kind);
    assert.deepEqual(db.drafts.filter(row => !row.deleted_at).map(row => row.id), [other]);
  }
  assert.equal(github.commits.length, 6);
  assert.equal(db.uploads.size, 0);
  const conflict = await publish('list100', randomUUID(), { item: { ...samples.list100.item, id: 4 } });
  assert.equal(conflict.error, 'draft_conflict');
  const edit = await run(['get', 'list100', '5']);
  const updated = randomUUID();
  assert.ok((await publish('list100', updated, { version: edit.version, item: { id: 5, status: 'done' } })).commit);
  assert.equal((await publish('list100', randomUUID(), { version: edit.version, item: { id: 5, status: 'todo' } })).error, 'base_conflict');
  ids.set('list100', updated);
  state.dist = buildFixture(directory, github.head());
  for (const [kind, id] of ids) {
    const result = await run(['status', kind, id]);
    assert.equal(result.state, 'live', kind + ' ' + JSON.stringify(result));
    assert.equal(result.urls.length, kind === 'profile' ? 3 : 2);
  }
  state.logoutFailure = 503;
  await assert.rejects(call({ op: 'logout' }), { code: 'revocation_pending' });
  await assert.rejects(call({ op: 'whoami' }), { code: 'revocation_pending' });
  state.logoutFailure = null;
  assert.deepEqual(await call({ op: 'logout' }), { state: 'signed_out' });
  assert.equal(state.revokes, 2);
  await assert.rejects(call({ op: 'whoami' }), { code: 'login_required' });
  await call({ op: 'login' });
  state.revoked = true;
  await assert.rejects(call({ op: 'whoami' }), { code: 'login_required' });
  await assert.rejects(call({ op: 'whoami' }), { code: 'login_required' });
  state.revoked = false;
  await call({ op: 'login' });
  state.logoutFailure = 401;
  await assert.rejects(call({ op: 'logout' }), { code: 'revocation_unconfirmed', detail: 'local_session_removed' });
  await assert.rejects(call({ op: 'whoami' }), { code: 'login_required' });
});
