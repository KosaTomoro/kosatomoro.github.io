// Run explicitly on a Mac: node --test tests/admin-mac.mjs (about a minute). It
// needs the Xcode command line tools, so it is not part of npm run verify.
// All HTTP, including the GitHub App, ends locally. The signed program is built
// with the real keychain code on a keychain file made in a temporary folder:
// the login keychain, the default keychain and the search list are not touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import sharp from 'sharp';
import { linkNodeModules } from '../scripts/link-node-modules.mjs';
import { build, callback, installedBinary, invoke } from '../scripts/admin/broker.mjs';
import { execute } from '../scripts/admin/commands.mjs';
import { install } from '../scripts/admin/install.mjs';
import { repository, site } from '../src/config.ts';
import { createHandler } from '../supabase/functions/console-publish/handler.ts';
import { fixtureBody } from './article-fixture.mjs';
import { createConsoleDatabase, createGitHubStandIn } from './console-stand-ins.mjs';

const root = resolve(import.meta.dirname, '..');
const fixture = join(root, 'tests/admin-fixture.swift');
const response = (value, status = 200) => Response.json(value, { status });
const refused = (status, code) => response({ code: status, error_code: code, msg: code }, status);
const blocked = status => new Response('<html>blocked</html>', { status, headers: { 'content-type': 'text/html' } });
const key = 'sb_publishable_fixture';
const profile = {
  tagline: { zh: '例子', en: 'Example' }, description: { zh: '简介', en: 'Description' },
  welcome: { zh: '欢迎', en: 'Welcome' }, intro: { zh: ['第一段'], en: ['First paragraph'] },
  motto: 'Fixture', personalLine: { zh: '一句话', en: 'One line' }, birth: '2001-01',
  experience: [], avatar: { jpg: '/images/avatar.jpg', size: 400 },
};
const jobs = [
  { company: 'A & B <Co>', status: '实习', role: '开发 "一组"', start: '2025-06', end: '2026-12' },
  { company: '早先公司', status: '实习', role: '测试', start: '2024-01', end: '2024-03' },
];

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

// Supabase Auth, the database, Storage, the publish function (the real handler)
// and the public site, as far as the CLI and its program ask them.
function mockService(t, origin, state) {
  const { github, appId, privateKey } = githubFixture();
  const db = createConsoleDatabase();
  const ideas = new Map();
  const tokens = new Set();
  const localFetch = globalThis.fetch;
  const config = {
    SUPABASE_URL: origin, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: key }),
    CONSOLE_GITHUB_APP_ID: appId, CONSOLE_GITHUB_PRIVATE_KEY: privateKey,
  };
  const handler = createHandler({
    env: name => config[name], githubApi: 'https://github.test', log: () => {},
    fetch: async (url, init) => {
      if (new URL(url).origin !== 'https://github.test') return route(new URL(url), init);
      if (state.slowCommit && String(init?.body).includes('createCommitOnBranch')) {
        const wait = state.slowCommit;
        state.slowCommit = 0;
        state.committing = true;
        await pause(wait);
      }
      return github.fetch(url, init);
    },
  });
  const issue = expires => {
    state.access = randomUUID();
    tokens.add(state.access);
    return response({ access_token: state.access, refresh_token: state.refresh,
      provider_token: 'discard-me', expires_in: expires });
  };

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
      if (url.searchParams.get('grant_type') !== 'refresh_token') {
        assert.equal(body.auth_code, state.code);
        assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), state.challenge);
        state.refresh = randomUUID();
        state.previous = null;
        return issue(state.lifetime ?? 90);
      }
      const failure = state.refreshFailure;
      state.refreshFailure = null;
      if (failure === 429) return response({ code: 429, error_code: 'over_request_rate_limit' }, 429);
      if (failure === 'firewall') return blocked(403);
      if (failure === 'used') return refused(400, 'refresh_token_already_used');
      // Supabase Auth gives the current token again to the holder of the one just
      // before it: a client that never saved the answer (tokens/service.go).
      if (body.refresh_token === state.refresh) {
        state.previous = state.refresh;
        state.refresh = randomUUID();
        state.rotations++;
      } else if (body.refresh_token !== state.previous) return refused(400, 'refresh_token_already_used');
      // A gateway's 502 after the server rotated. (A cut connection would be retried by URLSession itself.)
      if (failure === 'answer lost') return response({}, 502);
      return issue(state.lifetime ?? 3600);
    }
    if (path === '/rest/v1/ideas') {
      if (!url.searchParams.has('id')) return response([...ideas.values()]);
      const item = ideas.get(url.searchParams.get('id').slice(3));
      if (!headers.has('authorization')) state.publicReads++;
      return response(item && (item.published_at || headers.has('authorization')) ? [item] : []);
    }
    assert.ok(tokens.has(headers.get('authorization')?.slice('Bearer '.length)), 'an issued token on ' + path);
    if (path === '/auth/v1/logout') {
      assert.equal(url.searchParams.get('scope'), 'local');
      if (state.logoutFailure) return refused(state.logoutFailure, 'session_not_found');
      state.revokes++;
      return new Response(null, { status: 204 });
    }
    if (path === '/auth/v1/user') {
      if (state.redirect) return Response.redirect(origin + '/forbidden');
      if (state.userFailure === 'firewall') return blocked(403);
      if (state.revoked) return refused(403, 'session_not_found');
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
      if (body.action === 'publish' && answer.ok && body.publishId === state.refuseReadAfter) {
        state.refuseReceipt = true;
      }
      return answer;
    }
    if (path === '/rest/v1/console_publishes' && state.refuseReceipt) {
      state.refuseReceipt = false;
      return refused(401, 'session_expired');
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
        assert.equal(body.p_revision, null, 'only a new idea is written whole');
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
  const page = (dist, path) => new Response(readFileSync(join(dist, path, path.endsWith('/') ? 'index.html' : '')));
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.origin === site.url) {
      if (!state.dist) return new Response('', { status: 404 });
      // A cache may still hold the home page of an older deploy.
      const home = ['/', '/en/', '/zh/'].includes(url.pathname);
      return page(home && state.staleHome ? state.staleHome : state.dist, url.pathname);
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
  return { route, github, db, ideas };
}

function buildSite(directory, name, head) {
  const work = join(directory, name);
  mkdirSync(work);
  for (const entry of ['src', 'public', 'scripts', 'package.json', 'astro.config.mjs', 'tsconfig.json']) {
    cpSync(join(root, entry), join(work, entry), { recursive: true, filter: path => path !== join(root, 'src/content') });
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

/** A phone's photo: HEIC, stored sideways with its orientation and a place. Red is at the top once upright. */
async function phonePhoto(directory) {
  const red = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#ff0000' } }).png().toBuffer();
  const jpeg = join(directory, 'sideways.jpg');
  const heic = join(directory, 'IMG_0001.HEIC');
  await sharp({ create: { width: 120, height: 80, channels: 3, background: '#0000ff' } })
    .composite([{ input: red, left: 0, top: 0 }]).withMetadata({ orientation: 6 })
    .withExifMerge({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '31/1 0/1 0/1' } }).jpeg({ quality: 100 }).toFile(jpeg);
  execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', jpeg, '--out', heic], { stdio: 'ignore' });
  return heic;
}

function throwawayKeychain(t, directory) {
  const home = join(directory, 'home');
  mkdirSync(join(home, 'Library/Preferences'), { recursive: true });
  const file = join(directory, 'fixture.keychain');
  // `security` keeps the search list under HOME, so these stay out of the real one.
  const security = (...args) => execFileSync('/usr/bin/security', args, { env: { HOME: home }, stdio: 'pipe' });
  const searched = () => execFileSync('/usr/bin/security', ['list-keychains'], { encoding: 'utf8' })
    + execFileSync('/usr/bin/security', ['default-keychain'], { encoding: 'utf8' });
  const before = searched();
  security('create-keychain', '-p', 'fixture', file);
  security('set-keychain-settings', file);
  security('unlock-keychain', '-p', 'fixture', file);
  t.after(() => assert.equal(searched(), before, 'the search list and default keychain are as they were'));
  return { file, home, security };
}

test('Mac program, loopback login, real keychain code, real publishing handler and built pages', { timeout: 300_000 }, async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'admin-fixture-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // Stands for a later version of the program: the fixture with one thing more.
  const changed = join(directory, 'changed.swift');
  writeFileSync(changed, readFileSync(fixture, 'utf8') + '\nlet fixtureRevision = 2\n');
  const keychain = throwawayKeychain(t, directory);
  build(directory, fixture);
  const binary = join(directory, 'kosa-admin');
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  // What the stand-ins count, and the faults a test switches on.
  const state = { rotations: 0, revokes: 0, owner: false, publicReads: 0, redirect: false, revoked: false,
    refuseReadAfter: null, refuseReceipt: false };
  const { route, github, db, ideas } = mockService(t, origin, state);
  server.on('request', async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const reply = await route(new URL(req.url, origin), {
      method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
    }).catch(error => response({ fixture: error.message }, 599));
    res.writeHead(reply.status, Object.fromEntries(reply.headers)).end(Buffer.from(await reply.arrayBuffer()));
  });
  const env = { FIXTURE_ORIGIN: origin, FIXTURE_DIRECTORY: directory, FIXTURE_KEYCHAIN: keychain.file, HOME: keychain.home };
  const call = request => invoke(request, binary, env);
  const run = (args, input) => execute(args, () => input, call, { keychain: keychain.file });
  const publish = (kind, id, input) => run(['publish', kind, id, '--wait', '0'], input);
  const signedOut = () => assert.rejects(call({ op: 'whoami' }), { code: 'login_required' });

  await t.test('sign in, keep the session in the keychain and rotate it once for many callers', async () => {
    await assert.rejects(call({ op: 'login' }), { code: 'not_owner' });
    assert.equal(state.revokes, 1);
    await signedOut();
    state.owner = true;
    assert.deepEqual(await call({ op: 'login' }), { state: 'signed_in' });
    const sessions = await Promise.all(Array.from({ length: 5 }, () => call({ op: 'whoami' })));
    assert.ok(sessions.every(item => item.state === 'owner'));
    assert.equal(state.rotations, 1);
    assert.ok(!readdirSync(directory).some(name => name.endsWith('.json')), 'no session file');
    assert.deepEqual(await call({ op: 'held' }), { state: 'held' });
    await assert.rejects(call({ op: 'undo', id: randomUUID() }), { code: 'invalid_operation' });
    await assert.rejects(call({ op: 'submit', id: randomUUID(), kind: 'article', key: 'a', base: null,
      data: { slug: 'a', zh: null, en: null } }), { code: 'invalid_article' });
    await assert.rejects(call({ op: 'submit', id: randomUUID(), kind: 'list100', key: '1', base: { hidden: true },
      data: { id: 1 } }), { code: 'invalid_item' });
    state.redirect = true;
    await assert.rejects(call({ op: 'whoami' }), { code: 'request_refused' });
    state.redirect = false;
  });

  await t.test('ideas go straight to the table and are confirmed by a public read', async () => {
    const ideaId = randomUUID();
    const idea = { item: { body: '测试\u2028第二行' } };
    assert.equal((await publish('idea', ideaId, idea)).state, 'live');
    assert.equal((await publish('idea', ideaId, idea)).revision, 1);
    const translation = { item: { body: idea.item.body, body_en: 'Test' }, version: 1 };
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
    const open = randomUUID();
    ideas.set(open, { id: open, body: '控制台里的草稿', body_en: null, revision: 1, published_at: null, updated_at: '2026-12-25T20:55:00Z' });
    const refused = await publish('idea', open, { item: { body: '别的' } });
    assert.deepEqual([refused.error, refused.detail], ['draft_conflict', { updated: '2026-12-25T20:55:00Z' }]);
    ideas.delete(open);
  });

  const photo = await phonePhoto(directory);
  const picture = async (name, type) => {
    const file = join(directory, name);
    await sharp({ create: { width: 80, height: 60, channels: 3, background: 'white' } }).toFormat(type).toFile(file);
    return file;
  };
  const body = language => fixtureBody('notice', { webp: 'W', jpg: 'J', gif: 'G' }, language)
    .replaceAll('/images/posts/notice/W', 'upload:photo').replaceAll('/images/posts/notice/J', 'upload:flat')
    .replaceAll('/images/posts/notice/G', 'upload:moving');
  const goal = { id: 5, status: 'done', completed: '2026-12-20', post: 'notice',
    title: { zh: '目标 & <尝试> "引号"', en: 'Goal & <try> "quoted"' },
    description: { zh: '说明里有撇号\'和“引号”', en: "It's a <b> & more" } };
  const ids = new Map();
  let firstSite;

  await t.test('every kind publishes through the real handler and is found on the built pages', async () => {
    const about = await run(['get', 'profile']);
    const samples = {
      article: { images: { photo, flat: await picture('flat.png', 'png'), moving: await picture('moving.gif', 'gif') },
        item: { slug: 'notice',
          zh: { title: '文章 & <标题>', description: '描述“引号”', category: '技术', date: '2026-12-22', tags: ['测试'], body: body('zh') },
          en: { title: 'Post & <title>', description: "It's a summary", body: body('en') },
          tags: { '测试': { name: 'Test', slug: 'test' } } } },
      list100: { item: goal },
      fact: { item: { id: 1, date: '2026-12-20',
        zh: { topic: '小知识', title: '标题 & <一>', body: '第一段“引号”。\n\n第二段 <b> & 结束。' },
        en: { topic: 'Topic', title: "It's <one>", body: 'First "paragraph".\n\nSecond & last.' } } },
      video: { image: photo, item: { youtube: 'https://youtu.be/Fixture0001', date: '2026-12-21', duration: '1:55',
        zh: { tag: '随拍', title: '影像 & <一>' }, en: { tag: 'Walk', title: 'A "walk"' } } },
      profile: { version: about.version, image: photo, item: { motto: 'Read & <think> "more"', experience: jobs,
        intro: { zh: ['第一段 & <一>', '第二段'], en: ['First & <one>', 'Second'] } } },
    };
    const other = randomUUID();
    db.rpc('save_console_draft', { p_id: other, p_kind: 'list100', p_key: '4', p_data: {}, p_base: null, p_revision: null });
    state.dropAnswer = true;
    const before = github.commits.length;
    for (const [kind, input] of Object.entries(samples)) {
      const id = randomUUID();
      ids.set(kind, id);
      // The function succeeded, but reading its receipt with the same session failed.
      if (kind === 'list100') state.refuseReadAfter = id;
      const result = await publish(kind, id, input);
      assert.equal(result.pending, true, JSON.stringify(result));
      assert.equal(result.commit, github.head().oid, JSON.stringify(result));
      assert.equal((await publish(kind, id, input)).commit, result.commit, kind);
      assert.deepEqual(db.drafts.filter(row => !row.deleted_at).map(row => row.id), [other]);
    }
    assert.equal(github.commits.length, before + 5);
    assert.equal(db.uploads.size, 0);
    // A phone's HEIC photo: upright, shrunk to the page's formats, its place gone.
    const images = [...github.head().tree].filter(([path]) => path.startsWith('public/images/'));
    const sizes = await Promise.all(images.map(async ([path, bytes]) => {
      const info = await sharp(bytes).metadata();
      assert.equal(info.exif, undefined, path);
      return [path.split('/').slice(2, -1).join('/'), info.format, info.width, info.height];
    }));
    assert.ok(sizes.some(([folder, format, width, height]) => folder === 'posts/notice' && format === 'webp' && width === 80 && height === 120));
    assert.ok(sizes.some(([folder, , width, height]) => folder === 'videos' && width === 80 && height === 45));
    const upright = images.find(([path]) => path.startsWith('public/images/posts/notice/') && path.endsWith('.webp'));
    const pixels = await sharp(upright[1]).raw().toBuffer();
    assert.ok(pixels[0] > 200 && pixels[2] < 60, 'red is on top');

    const conflict = await publish('list100', randomUUID(), { item: { ...goal, id: 4 } });
    assert.deepEqual([conflict.error, conflict.step], ['draft_conflict', 'check']);
    // The program says which draft is in the way: when it changed and which fields, never their text.
    assert.equal(conflict.detail.fields, null, JSON.stringify(conflict));
    assert.match(conflict.message, /最后改于北京时间 .*网站上还没有这一项/);
    const onMain = JSON.parse(github.head().tree.get('src/data/profile.json'));
    const left = randomUUID();
    db.rpc('save_console_draft', { p_id: left, p_kind: 'profile', p_key: 'profile', p_base: onMain, p_revision: null,
      p_data: { ...onMain, motto: '草稿里的私人文字', intro: { ...onMain.intro, zh: ['也是私人文字'] } } });
    const mine = await run(['get', 'profile']);
    const blocked = await run(['check', 'profile', randomUUID()], { version: mine.version, item: { motto: 'Another one.' } });
    assert.deepEqual([blocked.error, blocked.detail.fields], ['draft_conflict', ['intro.zh', 'motto']], JSON.stringify(blocked));
    assert.equal(blocked.detail.updated, db.drafts.find(row => row.id === left).updated_at);
    assert.ok(!JSON.stringify(blocked).includes('私人文字'));
    db.rpc('delete_console_draft', { p_id: left });
    const edit = await run(['get', 'list100', '5']);
    const updated = randomUUID();
    assert.ok((await publish('list100', updated, { version: edit.version, item: { id: 5, title: goal.title } })).error === 'no_changes');
    const moved = { version: edit.version, item: { id: 5, status: 'doing' } };
    assert.ok((await publish('list100', updated, moved)).commit);
    assert.equal((await publish('list100', randomUUID(), { version: edit.version, item: { id: 5, status: 'todo' } })).error, 'base_conflict');
    ids.set('list100', updated);

    firstSite = buildSite(directory, 'blog', github.head());
    state.dist = firstSite;
    for (const [kind, id] of ids) {
      const result = await run(['status', kind, id]);
      assert.equal(result.state, 'live', kind + ' ' + JSON.stringify(result));
      assert.equal(result.urls.length, kind === 'profile' ? 3 : 2);
    }
  });

  await t.test('a cached article must also match task states, formatting and word breaks', async () => {
    const page = join(firstSite, 'en/blog/notice/index.html');
    const content = readFileSync(page, 'utf8');
    try {
      for (const stale of [
        content.replace(/(<input\b[^>]*?) checked\b/, '$1'),
        content.replace('<strong>bold</strong>', '<del>bold</del>'),
        content.replace('first paragraph', 'firstparagraph'),
      ]) {
        assert.ok(stale !== content);
        writeFileSync(page, stale);
        const result = await run(['status', 'article', ids.get('article')]);
        assert.equal(result.state, 'content_unconfirmed', JSON.stringify(result));
      }
    } finally {
      writeFileSync(page, content);
    }
  });

  await t.test('an old home page still in a cache never passes for an edit that only removes', async () => {
    const about = await run(['get', 'profile']);
    const id = randomUUID();
    const result = await publish('profile', id, { version: about.version,
      item: { experience: jobs.slice(0, 1), intro: { zh: ['第一段 & <一>'], en: ['First & <one>'] } } });
    assert.ok(result.commit, JSON.stringify(result));
    state.dist = buildSite(directory, 'blog-after', github.head());
    state.staleHome = firstSite;
    const stale = await run(['status', 'profile', id]);
    assert.deepEqual([stale.ok, stale.state], [false, 'content_unconfirmed'], JSON.stringify(stale));
    state.staleHome = null;
    assert.equal((await run(['status', 'profile', id])).state, 'live');
  });

  await t.test('while one publish runs, another caller reads at once and is told to retry', async () => {
    const first = randomUUID();
    const second = randomUUID();
    state.slowCommit = 8000;
    state.committing = false;
    const one = publish('list100', first, { item: { id: 7, status: 'todo', title: { zh: '甲', en: 'A' } } });
    while (!state.committing) await pause(50);
    const started = performance.now();
    assert.deepEqual(await call({ op: 'whoami' }), { state: 'owner' });
    const input = { item: { id: 8, status: 'todo', title: { zh: '乙', en: 'B' } } };
    const busy = await publish('list100', second, input);
    assert.deepEqual([busy.error, busy.step, busy.draft], ['busy', 'publish', 'left_in_console'], JSON.stringify(busy));
    assert.ok(performance.now() - started < 6000, 'nothing waited for the first publish');
    assert.ok((await one).commit);
    assert.ok((await publish('list100', second, input)).commit);
  });

  await t.test('a lost or refused token refresh never silently loses the session', async () => {
    // A token that expires within three minutes is refreshed before every request.
    await call({ op: 'logout' });
    state.lifetime = 90;
    await call({ op: 'login' });
    await call({ op: 'whoami' });
    const before = state.rotations;
    state.refreshFailure = 'answer lost';
    await assert.rejects(call({ op: 'whoami' }), { code: 'service_unavailable', stage: 'session' });
    assert.equal(state.rotations, before + 1, 'the server has a token the Mac never got');
    assert.deepEqual(await call({ op: 'whoami' }), { state: 'owner' });
    for (const [failure, code] of [[429, 'rate_limited'], ['firewall', 'service_unavailable']]) {
      state.refreshFailure = failure;
      await assert.rejects(call({ op: 'whoami' }), { code, stage: 'session' });
      assert.deepEqual(await call({ op: 'whoami' }), { state: 'owner' }, code);
    }
    state.userFailure = 'firewall';
    await assert.rejects(call({ op: 'whoami' }), { code: 'service_unavailable' });
    state.userFailure = null;
    // A publish stopped there never left, and says so.
    state.refreshFailure = 'firewall';
    const unsent = await publish('list100', randomUUID(), { item: { id: 9, status: 'todo', title: { zh: '丙', en: 'C' } } });
    assert.deepEqual([unsent.step, unsent.pending], ['sign_in', undefined], JSON.stringify(unsent));
    state.refreshFailure = 'used';
    await assert.rejects(call({ op: 'whoami' }), { code: 'login_required' });
    await signedOut();
    state.lifetime = undefined;
  });

  await t.test('sign-out is finished or said to be unfinished', async () => {
    await call({ op: 'login' });
    state.logoutFailure = 503;
    await assert.rejects(call({ op: 'logout' }), { code: 'revocation_pending' });
    await assert.rejects(call({ op: 'whoami' }), { code: 'revocation_pending' });
    state.logoutFailure = null;
    assert.deepEqual(await call({ op: 'logout' }), { state: 'signed_out' });
    await signedOut();
    await call({ op: 'login' });
    state.revoked = true;
    await assert.rejects(call({ op: 'whoami' }), { code: 'login_required' });
    await signedOut();
    state.revoked = false;
    await call({ op: 'login' });
    state.logoutFailure = 401;
    await assert.rejects(call({ op: 'logout' }), { code: 'revocation_unconfirmed', detail: 'local_session_removed' });
    state.logoutFailure = null;
    await signedOut();
  });

  await t.test('a locked keychain, and a session left by another build', async () => {
    await call({ op: 'login' });
    keychain.security('lock-keychain', keychain.file);
    await assert.rejects(call({ op: 'whoami' }), { code: 'keychain_locked' });
    keychain.security('unlock-keychain', '-p', 'fixture', keychain.file);
    assert.deepEqual(await call({ op: 'whoami' }), { state: 'owner' });
    assert.equal((await run(['forget'])).error, 'use_logout');

    // The same sources build the same program; a changed one is a stranger to the keychain.
    const again = join(directory, 'again');
    build(again, fixture);
    assert.deepEqual(readFileSync(join(again, 'kosa-admin')), readFileSync(binary));
    assert.deepEqual(await invoke({ op: 'whoami' }, join(again, 'kosa-admin'), env), { state: 'owner' });
    const rebuilt = join(directory, 'rebuilt');
    build(rebuilt, changed);
    const next = request => invoke(request, join(rebuilt, 'kosa-admin'), env);
    for (const op of ['held', 'whoami', 'login', 'logout']) {
      await assert.rejects(next({ op }), { code: 'session_other_build' }, op);
    }
    assert.deepEqual(await call({ op: 'whoami' }), { state: 'owner' }, 'the build that signed in still can');
    const forgotten = await execute(['forget'], null, next, { keychain: keychain.file });
    assert.equal(forgotten.state, 'forgotten', JSON.stringify(forgotten));
    assert.match(forgotten.message, /退出所有设备/);
    await signedOut();
    assert.deepEqual(await next({ op: 'login' }), { state: 'signed_in' });
    assert.deepEqual(await next({ op: 'logout' }), { state: 'signed_out' });
  });

  await t.test('install: one command from any folder, rebuilt only when it can be without stranding a session', async () => {
    const home = join(directory, 'installed-home');
    const never = () => assert.fail('the program is not asked');
    const first = await install({ home, held: never, fixture });
    assert.deepEqual([first.state, first.program, first.command], ['installed', 'built', join(home, '.local/bin/kosa-admin')]);
    const app = join(home, 'Library/Application Support/space.kosatomoro.admin/app');
    const links = [];
    const walk = folder => readdirSync(folder, { withFileTypes: true }).forEach(entry => {
      if (entry.isSymbolicLink()) links.push(join(folder, entry.name));
      else if (entry.isDirectory()) walk(join(folder, entry.name));
    });
    walk(app);
    assert.deepEqual(links, [], 'the copy points nowhere else');
    const shell = (...args) => spawnSync(first.command, args, { cwd: '/', encoding: 'utf8',
      env: { HOME: home, PATH: '/usr/bin:/bin', NVM_DIR: process.env.NVM_DIR ?? join(homedir(), '.nvm') } });
    assert.match(shell('help').stdout, /kosa-admin publish KIND UUID/);
    assert.match(shell('id').stdout, /"ok":true,"id":"[0-9a-f-]{36}"/);
    assert.match(shell('install').stdout, /"error":"run_from_checkout"/);
    // It reaches the installed program (the test build, which refuses without its variables).
    assert.match(shell('whoami').stdout, /"error":"fixture"/);
    const converted = spawnSync(process.execPath, ['--input-type=module', '-e',
      'const { imageFile } = await import(process.argv[1]); console.log((await imageFile("video", "Fixture0001", process.argv[2])).path);',
      join(app, 'scripts/admin/images.mjs'), photo], { cwd: '/', encoding: 'utf8' });
    assert.match(converted.stdout, /^covers\/Fixture0001-[0-9a-f]{12}\.webp/, converted.stderr);

    const binaryBytes = () => readFileSync(installedBinary(home));
    const before = binaryBytes();
    assert.equal((await install({ home, held: never, fixture })).program, 'kept');
    await assert.rejects(install({ home, held: async () => ({ state: 'held' }), fixture: changed }), { code: 'logout_first' });
    assert.deepEqual(binaryBytes(), before);
    const fails = code => () => Promise.reject(Object.assign(new Error(code), { code }));
    await assert.rejects(install({ home, held: fails('keychain_locked'), fixture: changed }), { code: 'keychain_locked' });
    const stranded = await install({ home, held: fails('session_other_build'), fixture: changed });
    assert.deepEqual([stranded.program, stranded.stranded], ['built', true]);
    assert.notDeepEqual(binaryBytes(), before);
    assert.equal((await install({ home, held: async () => ({ state: 'none' }), fixture })).program, 'built');
    assert.deepEqual(binaryBytes(), before);

    const taken = join(directory, 'taken-home');
    mkdirSync(join(taken, '.local/bin'), { recursive: true });
    writeFileSync(join(taken, '.local/bin/kosa-admin'), 'someone else\n');
    await assert.rejects(install({ home: taken, held: never, fixture }), { code: 'command_exists' });
    assert.ok(!existsSync(join(taken, 'Library')) && lstatSync(join(taken, '.local/bin/kosa-admin')).isFile());
  });
});
