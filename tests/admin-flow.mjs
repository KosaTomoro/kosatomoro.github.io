// Run by hand after a change under scripts/admin/ or to page markup the command line reads, on macOS, Linux or
// Windows: node --test tests/admin-flow.mjs (a few minutes: it builds the site twice). CI runs it on all three.
// The command line runs in this process against the stand-ins in admin-stand-ins.mjs: the real publish handler on the
// console's database and GitHub stand-ins, and the site built from what was published. Nothing leaves this machine.
// On macOS the session goes into a keychain file made in a temporary folder, through the real store code and Apple's
// own `security`; the login keychain, the default keychain and the search list are not touched. Elsewhere it stays
// in memory (tests/admin-package.mjs covers the real stores there).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Writable } from 'node:stream';
import { setTimeout as pause } from 'node:timers/promises';
import sharp from 'sharp';
import { linkNodeModules } from '../scripts/link-node-modules.mjs';
import { device, invoke } from '../scripts/admin/broker.mjs';
import { execute } from '../scripts/admin/commands.mjs';
import { obtainCode } from '../scripts/admin/login.mjs';
import { Failure } from '../scripts/admin/result.mjs';
import { site } from '../src/config.ts';
import { fixtureBody } from './article-fixture.mjs';
import { createAdminService, serviceState, realKeychainItem, throwawayKeychain } from './admin-stand-ins.mjs';

const root = resolve(import.meta.dirname, '..');
const mac = process.platform === 'darwin';
const jobs = [
  { company: 'A & B <Co>', status: '实习', role: '开发 "一组"', start: '2025-06', end: '2026-12' },
  { company: '早先公司', status: '实习', role: '测试', start: '2024-01', end: '2024-03' },
];
const quiet = new Writable({ write(chunk, encoding, done) { done(); } });

export function memoryStore(name = 'memory') {
  let value = null;
  return { name, async read() { return value; }, async probe() {}, async write(text) { value = text; }, async remove() { value = null; } };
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
  const result = spawnSync(process.execPath, [join(root, 'node_modules', 'astro', 'bin', 'astro.mjs'), 'build'], { cwd: work, encoding: 'utf8',
    env: { ...process.env, GITHUB_SHA: head.oid, ASTRO_TELEMETRY_DISABLED: '1' } });
  assert.equal(result.status, 0, result.stderr);
  for (const step of ['check-article-html.mjs', 'size-images.mjs', 'build-search.mjs', 'prune-pagefind.mjs']) {
    const ran = spawnSync(process.execPath, [join('scripts', step), 'dist'], { cwd: work, encoding: 'utf8', env: process.env });
    assert.equal(ran.status, 0, step + ': ' + ran.stderr);
  }
  return join(work, 'dist');
}

/** A phone's photo, stored sideways with its orientation and a place; red is at the top once upright. HEIC where this
 * machine can read one (macOS's sips, or heif-convert), else the same as a JPEG. */
async function phonePhoto(directory) {
  const red = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#ff0000' } }).png().toBuffer();
  const jpeg = join(directory, 'sideways.jpg');
  await sharp({ create: { width: 120, height: 80, channels: 3, background: '#0000ff' } })
    .composite([{ input: red, left: 0, top: 0 }]).withMetadata({ orientation: 6 })
    .withExifMerge({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '31/1 0/1 0/1' } }).jpeg({ quality: 100 }).toFile(jpeg);
  if (mac) {
    const heic = join(directory, 'IMG_0001.HEIC');
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', jpeg, '--out', heic], { stdio: 'ignore' });
    return heic;
  }
  if (process.platform === 'linux' && spawnSync('heif-convert', ['--version']).error === undefined) {
    const heic = join(directory, 'IMG_0001.HEIC');
    cpSync(join(root, 'tests', 'fixtures', 'sideways.heic'), heic);
    return heic;
  }
  return jpeg;
}

test('the command line, loopback sign-in, the real store code, the real publishing handler and built pages', { timeout: 600_000 }, async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'admin-flow-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  if (mac) {
    const real = realKeychainItem();
    t.after(() => assert.equal(realKeychainItem(), real, 'the real keychain\'s kosa-admin item is as it was'));
  }
  const state = serviceState();
  const { route, github, db, ideas } = createAdminService(state, {
    pages: path => {
      if (!state.dist) return new Response('', { status: 404 });
      // A cache may still hold the home page of an older deploy.
      const home = ['/', '/en/', '/zh/'].includes(path);
      const dist = home && state.staleHome ? state.staleHome : state.dist;
      const file = join(dist, path, path.endsWith('/') ? 'index.html' : '');
      return existsSync(file) ? new Response(readFileSync(file)) : new Response('', { status: 404 });
    },
  });
  t.mock.method(globalThis, 'fetch', async (input, init) => route(new URL(input), init));
  // Each device has its own home folder, state folder and store.
  const makeDevice = name => {
    const home = join(directory, name);
    mkdirSync(home, { recursive: true });
    if (mac) {
      const keychain = throwawayKeychain(home);
      t.after(() => assert.ok(keychain.unchanged(), 'the search list and default keychain are as they were'));
    }
    const store = mac ? undefined : memoryStore();
    return device({ home, directory: join(home, 'state'), system: store,
      obtain: (url, options) => obtainCode(url, { ...options, output: quiet, open: async address => { await fetch(address); } }) });
  };
  const place = makeDevice('first');
  const call = request => invoke(request, { device: place });
  const run = (args, input) => execute(args, () => input, call);
  const publish = (kind, id, input) => run(['publish', kind, id, '--wait', '0'], input);
  const signedOut = () => assert.rejects(call({ op: 'whoami' }), { code: 'login_required' });

  await t.test('sign in, keep the session in the store and rotate it once for many callers', async () => {
    await assert.rejects(call({ op: 'login' }), { code: 'not_owner' });
    assert.equal(state.revokes, 1);
    await signedOut();
    state.owner = true;
    assert.deepEqual(await call({ op: 'login' }), { state: 'signed_in', store: mac ? 'macos-keychain' : 'memory' });
    const sessions = await Promise.all(Array.from({ length: 5 }, () => call({ op: 'whoami' })));
    assert.ok(sessions.every(item => item.state === 'owner'));
    assert.equal(state.rotations, 1);
    assert.ok(!readdirSync(place.directory).some(name => name.endsWith('.json')), 'no session file');
    await assert.rejects(call({ op: 'forget' }), { code: 'use_logout' });
    await assert.rejects(call({ op: 'undo', id: randomUUID() }), { code: 'invalid_operation' });
    await assert.rejects(call({ op: 'held', id: randomUUID() }), { code: 'invalid_operation' });
    await assert.rejects(call({ op: 'submit', id: randomUUID(), kind: 'article', key: 'a', base: null,
      data: { slug: 'a', zh: null, en: null } }), { code: 'invalid_article' });
    await assert.rejects(call({ op: 'submit', id: randomUUID(), kind: 'list100', key: '1', base: { hidden: true },
      data: { id: 1 } }), { code: 'invalid_item' });
    await assert.rejects(call({ op: 'login' }), { code: 'already_signed_in' });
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
    // A phone's photo: upright, shrunk to the page's formats, its place gone.
    const images = [...github.head().tree].filter(([path]) => path.startsWith('public/images/'));
    const sizes = await Promise.all(images.map(async ([path, bytes]) => {
      const info = await sharp(bytes).metadata();
      assert.equal(info.exif, undefined, path);
      return [path.split('/').slice(2, -1).join('/'), info.format, info.width, info.height];
    }));
    assert.ok(sizes.some(([folder, format, width, height]) => folder === 'posts/notice' && format === 'webp' && width === 80 && height === 120), JSON.stringify(sizes));
    assert.ok(sizes.some(([folder, , width, height]) => folder === 'videos' && width === 80 && height === 45), JSON.stringify(sizes));
    const upright = images.find(([path]) => path.startsWith('public/images/posts/notice/') && path.endsWith('.webp'));
    const pixels = await sharp(upright[1]).raw().toBuffer();
    assert.ok(pixels[0] > 200 && pixels[2] < 60, 'red is on top');

    const conflict = await publish('list100', randomUUID(), { item: { ...goal, id: 4 } });
    assert.deepEqual([conflict.error, conflict.step], ['draft_conflict', 'check']);
    // The draft in the way is named by when it changed and which fields, never by their text.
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
    // The date asked for is taken away with null, and the goal stays done with no date, as the other finished goals.
    const goalOnMain = () => JSON.parse(github.head().tree.get('src/data/list100.json')).find(entry => entry.id === 5);
    const { completed, ...undated } = goal;
    assert.ok((await publish('list100', updated, { version: edit.version, item: { id: 5, completed: null } })).commit);
    assert.deepEqual(goalOnMain(), undated);
    const current = await run(['get', 'list100', '5']);
    const moved = { version: current.version, item: { id: 5, status: 'doing' } };
    assert.ok((await publish('list100', randomUUID(), moved)).commit);
    assert.equal((await publish('list100', randomUUID(), { version: current.version, item: { id: 5, status: 'todo' } })).error, 'base_conflict');
    // Marked done again, it gets no date of its own.
    const finished = randomUUID();
    const again = { version: (await run(['get', 'list100', '5'])).version, item: { id: 5, status: 'done' } };
    assert.ok((await publish('list100', finished, again)).commit);
    assert.deepEqual(goalOnMain(), undated);
    ids.set('list100', finished);

    firstSite = buildSite(directory, 'blog', github.head());
    state.dist = firstSite;
    for (const [kind, id] of ids) {
      const result = await run(['status', kind, id]);
      assert.equal(result.state, 'live', kind + ' ' + JSON.stringify(result));
      assert.equal(result.urls.length, kind === 'profile' ? 3 : 2);
    }
    // The publish that took the date away is live too: main's goal is still what it wrote.
    assert.equal((await run(['status', 'list100', updated])).state, 'live');
  });

  await t.test('a cached List100 page still showing a date that was taken away is not live', async () => {
    const page = join(firstSite, 'list-100/index.html');
    const content = readFileSync(page, 'utf8');
    const stale = content.replace('<a class="text-link chev" href="/blog/notice/"', `<time datetime="${goal.completed}">${goal.completed}</time>$&`);
    assert.ok(stale !== content);
    try {
      writeFileSync(page, stale);
      const result = await run(['status', 'list100', ids.get('list100')]);
      assert.equal(result.state, 'content_unconfirmed', JSON.stringify(result));
    } finally {
      writeFileSync(page, content);
    }
    assert.equal((await run(['status', 'list100', ids.get('list100')])).state, 'live');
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
    for (let waited = 0; !state.committing; waited += 50) {
      assert.ok(waited < 20_000, "the first publish reached its commit");
      await pause(50);
    }
    const started = performance.now();
    assert.deepEqual(await call({ op: 'whoami' }), { state: 'owner', store: mac ? 'macos-keychain' : 'memory' });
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
    assert.equal(state.rotations, before + 1, 'the server has a token this device never got');
    assert.equal((await call({ op: 'whoami' })).state, 'owner');
    for (const [failure, code] of [[429, 'rate_limited'], ['firewall', 'service_unavailable']]) {
      state.refreshFailure = failure;
      await assert.rejects(call({ op: 'whoami' }), { code, stage: 'session' });
      assert.equal((await call({ op: 'whoami' })).state, 'owner', code);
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

  await t.test('each device signs in on its own, and signing one out leaves the other signed in', async () => {
    const second = makeDevice('second');
    const other = request => invoke(request, { device: second });
    await call({ op: 'login' });
    await other({ op: 'login' });
    assert.equal((await other({ op: 'whoami' })).state, 'owner');
    assert.deepEqual(await call({ op: 'logout' }), { state: 'signed_out' });
    await signedOut();
    assert.equal((await other({ op: 'whoami' })).state, 'owner', 'the other device is still signed in');
    const goal = { item: { id: 11, status: 'todo', title: { zh: '另一台', en: 'Another device' } } };
    assert.ok((await execute(['publish', 'list100', randomUUID(), '--wait', '0'], () => goal, other)).commit);
    assert.deepEqual(await other({ op: 'logout' }), { state: 'signed_out' });
  });

  await t.test('a session this device cannot read is never used, and forget removes it', async () => {
    await call({ op: 'login' });
    const store = place.current();
    await store.write('{"not":"a session"}');
    await assert.rejects(call({ op: 'whoami' }), { code: 'session_unreadable', stage: 'session' });
    await assert.rejects(call({ op: 'login' }), { code: 'session_unreadable' });
    const forgotten = await run(['forget']);
    assert.equal(forgotten.state, 'forgotten', JSON.stringify(forgotten));
    assert.match(forgotten.message, /退出所有设备/);
    assert.equal((await run(['forget'])).state, 'nothing_to_forget');
    await signedOut();
  });

  await t.test('the file is used only when the owner asks for it on a machine without a usable store', async () => {
    const missing = { name: 'secret-service', async read() { throw new Failure('keychain_unavailable'); },
      async probe() { throw new Failure('keychain_unavailable'); }, async write() {}, async remove() {} };
    const home = join(directory, 'headless');
    mkdirSync(home);
    const headless = device({ home, directory: join(home, 'state'), system: missing,
      obtain: (url, options) => obtainCode(url, { ...options, output: quiet, open: async address => { await fetch(address); } }) });
    const ask = (args, input) => execute(args, () => input, request => invoke(request, { device: headless }));
    const plain = await ask(['login']);
    assert.deepEqual([plain.error, plain.step], ['keychain_unavailable', 'sign_in'], JSON.stringify(plain));
    const chosen = await ask(['login', '--store', 'file']);
    assert.deepEqual([chosen.ok, chosen.store], [true, 'file'], JSON.stringify(chosen));
    assert.match(chosen.message, /只有本账号能读的文件/);
    const who = await ask(['whoami']);
    assert.deepEqual([who.ok, who.store], [true, 'file']);
    assert.match(who.message, /只有本账号能读的文件/);
    if (process.platform !== 'win32') {
      const { statSync } = await import('node:fs');
      assert.equal(statSync(join(home, 'state', 'session.json')).mode & 0o777, 0o600);
    }
    assert.equal((await ask(['logout'])).state, 'signed_out');
    assert.ok(!existsSync(join(home, 'state', 'session.json')) && !existsSync(join(home, 'state', 'store.json')));
    // Where the system store works, the file is refused.
    const refused = await execute(['login', '--store', 'file'], null, call);
    assert.equal(refused.error, 'file_store_refused', JSON.stringify(refused));
  });
});
