// The console's publish function (supabase/functions/console-publish), run in Node against local stand-ins for
// Supabase and GitHub (tests/console-stand-ins.mjs): who may call it, what it says before the owner's setup, and
// publishing, undoing and running checks again, with the refusals along the way, for List100 goals, videos with their
// covers, small facts and the home page's profile with its avatar, alone or mixed. The App's key is made here for each
// run and never written anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHandler } from '../supabase/functions/console-publish/handler.ts';
import { avatars as avatarRule, covers as coverRule, repository as functionRepository, siteOrigin, version } from '../supabase/functions/console-publish/config.ts';
import { checkAvatar, checkCover, imageSize as coverSize, imageType } from '../supabase/functions/console-publish/images.ts';
import { imageSize as buildSize } from '../scripts/image-size.mjs';
import { repository, site } from '../src/config.ts';
import { avatarName, coverName, createConsoleDatabase, createGitHubStandIn, jpeg, webp } from './console-stand-ins.mjs';
import { copiesOf, copyText, ruleFiles } from '../scripts/sync-function-rules.mjs';


const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const appId = '123456';
const list = 'src/data/list100.json';
const goals = [
  { id: 1, status: 'done', title: { zh: '第一个目标', en: 'The first goal' }, completed: '2026-01-02' },
  { id: 2, status: 'todo', title: { zh: '第二个目标', en: 'The second goal' } },
  { id: 3, status: 'doing', title: { zh: '下线的目标', en: 'A goal taken offline' }, hidden: true },
];
const listText = (value) => `${JSON.stringify(value, null, 2)}\n`;
const endpoint = 'https://supabase.test/functions/v1/console-publish';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const videosFile = 'src/data/videos.json';
const factsFile = 'src/data/curiosities.json';
const oldCover = webp(1280, 720, { length: 400 });
const videos = [
  { youtube: 'Vid000000A1', date: '2026-05-01', duration: '2:35', cover: '/images/videos/Vid000000A1.webp', zh: { tag: '旅行', title: '第一支视频' }, en: { tag: 'Travel', title: 'The first video' } },
  { youtube: 'Vid000000B2', date: '2026-02-01', duration: '1:05', cover: '/images/videos/Vid000000B2.webp', zh: { tag: '旅行', title: '下线的视频' }, en: { tag: 'Travel', title: 'A video taken offline' }, hidden: true },
];
const facts = [
  { id: 2, date: '2026-12-09', zh: { topic: '海洋', title: '第二条', body: '第二条的正文。' }, en: { topic: 'Ocean', title: 'The second fact', body: 'The second body.' } },
  { id: 1, date: '2026-12-01', zh: { topic: '植物', title: '第一条', body: '第一条的正文。' }, en: { topic: 'Botany', title: 'The first fact', body: 'The first body.' } },
];
// A stand-in profile (never the site's own), its avatar in the three formats the site started with.
const profileFile = 'src/data/profile.json';
const profile = {
  tagline: { zh: '替身标题', en: 'Stand-in title' },
  description: { zh: '替身网站的简介。', en: 'A stand-in site description.' },
  motto: 'A stand-in motto.',
  personalLine: { zh: '替身的短句。', en: 'A stand-in line.' },
  welcome: { zh: '你好，这是替身。', en: 'Hello from a stand-in.' },
  intro: { zh: ['替身简介的第一段。', '第二段。'], en: ['The first stand-in paragraph.', 'The second.'] },
  avatar: { jpg: '/images/avatar.jpg', webp: '/images/avatar.webp', avif: '/images/avatar.avif', size: 400 },
  birth: '2001-02',
  experience: [
    { start: '2025-03', end: '2026-12', company: 'Stand-in Co', status: 'Full-time', role: 'Engineer' },
    { start: '2024-01', end: '2025-02', company: 'Stand-in Lab', status: 'Intern', role: 'Researcher' },
  ],
};
const oldAvatar = { jpg: jpeg(400, 400, 900), webp: webp(400, 400, { length: 700 }), avif: Buffer.from('stand-in avif bytes') };

function world({ env = {}, allowedPaths, phase = 5 } = {}) {
  // One clock for the database, the function and GitHub, so a test can let minutes pass.
  const clock = { offset: 0 };
  const now = () => Date.now() + clock.offset;
  const db = createConsoleDatabase({ now, phase });
  // failing: database functions that fail once each time they are listed, as if Supabase did not answer.
  const supabase = { migration: true, down: false, requests: [], failing: [] };
  const github = createGitHubStandIn({
    repository, appId, publicKey, now,
    files: {
      [list]: listText(goals),
      [videosFile]: listText(videos),
      [factsFile]: listText(facts),
      [profileFile]: listText(profile),
      'public/images/videos/Vid000000A1.webp': oldCover,
      'public/images/videos/Vid000000B2.webp': oldCover,
      'public/images/avatar.jpg': oldAvatar.jpg,
      'public/images/avatar.webp': oldAvatar.webp,
      'public/images/avatar.avif': oldAvatar.avif,
      'public/images/posts/first-post/figure.png': Buffer.from('a post image'),
      'src/content/blog/first-post.md': '---\ntitle: "First"\ndescription: "First"\ndate: "2026-01-01"\ncategory: 技术\ntags: []\ndraft: false\n---\n\nText\n',
      'src/content/blog/unpublished-post.md': '---\ntitle: "Later"\ndescription: "Later"\ndate: "2026-01-01"\ncategory: 技术\ntags: []\ndraft: true\n---\n\nText\n',
      'src/data/tags.json': '{\n  "职业思考": {\n    "name": "Career",\n    "slug": "career"\n  }\n}\n',
      'README.md': 'Readme\n',
    },
  });
  const people = { 'owner-token': 'owner', 'stranger-token': 'stranger' };
  async function supabaseFetch(url, init = {}) {
    const headers = new Headers(init.headers);
    supabase.requests.push(`${init.method ?? 'GET'} ${url.pathname}`);
    if (supabase.down) throw new TypeError('fetch failed');
    assert.equal(headers.get('apikey'), 'sb_publishable_standin', 'the function uses the publishable key');
    const who = people[headers.get('authorization')?.replace(/^Bearer /, '')];
    if (url.pathname === '/auth/v1/user') return who ? json(200, { id: who }) : json(403, { code: 403, error_code: 'bad_jwt', msg: 'invalid JWT: token is expired' });
    if (url.pathname.startsWith('/storage/v1/')) {
      const answer = db.storage(init.method ?? 'GET', url.pathname, { owner: who === 'owner', body: init.body ? JSON.parse(init.body) : undefined });
      return answer.bytes ? new Response(answer.bytes, { status: 200, headers: { 'content-type': answer.type } }) : json(answer.status, answer.body);
    }
    if (!who) return json(401, { code: 'PGRST301', message: 'JWT expired' });
    if (url.pathname === '/rest/v1/rpc/is_ideas_owner') return json(200, who === 'owner');
    const missing = { code: 'PGRST202', message: 'Could not find the function in the schema cache' };
    if (!supabase.migration) return json(404, url.pathname.startsWith('/rest/v1/rpc/') ? missing : { code: 'PGRST205', message: 'Could not find the table' });
    if (url.pathname === '/rest/v1/rpc/is_site_owner') return json(200, who === 'owner');
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      if (who !== 'owner') return json(403, { code: '42501', message: 'Console owner access required' });
      const failing = supabase.failing.indexOf(url.pathname.slice('/rest/v1/rpc/'.length));
      if (failing >= 0) {
        supabase.failing.splice(failing, 1);
        throw new TypeError('fetch failed');
      }
      const answer = db.rpc(url.pathname.slice('/rest/v1/rpc/'.length), JSON.parse(init.body ?? '{}'));
      return answer ? new Response(answer.body === null ? null : JSON.stringify(answer.body), { status: answer.status }) : json(404, missing);
    }
    const answer = db.select(url.pathname.slice('/rest/v1/'.length), url.searchParams);
    if (!answer) return json(404, { code: 'PGRST205', message: 'Could not find the table' });
    return json(200, who === 'owner' ? answer.body : []);
  }
  const logs = [];
  const variables = {
    SUPABASE_URL: 'https://supabase.test', SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_standin' }),
    CONSOLE_GITHUB_APP_ID: appId, CONSOLE_GITHUB_PRIVATE_KEY: privateKey, ...env,
  };
  const handler = createHandler({
    env: (name) => variables[name],
    fetch: (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      return url.origin === 'https://github.test' ? github.fetch(url.href, init) : supabaseFetch(url, init);
    },
    githubApi: 'https://github.test',
    allowedPaths,
    now,
    log: (entry) => logs.push(entry),
  });
  async function call(body, { token = 'owner-token', origin = siteOrigin } = {}) {
    const response = await handler(new Request(endpoint, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', apikey: 'sb_publishable_standin', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }));
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, text, headers: response.headers };
  }
  function draft(goal, base) {
    return db.rpc('save_console_draft', { p_id: crypto.randomUUID(), p_kind: 'list100', p_key: String(goal.id), p_data: goal, p_base: base ?? null, p_revision: null }).body;
  }
  /** A draft of a video (keyed by its YouTube ID) or a fact (by its id). */
  function draftOf(kind, item, base) {
    const key = kind === 'video' ? item.youtube : String(item.id);
    return db.rpc('save_console_draft', { p_id: crypto.randomUUID(), p_kind: kind, p_key: key, p_data: item, p_base: base ?? null, p_revision: null }).body;
  }
  /** A cover the console uploaded, as Storage keeps it; returns the path the video names. */
  function upload(name, bytes, type = name.endsWith('.jpg') ? 'image/jpeg' : 'image/webp') {
    db.uploads.set(`covers/${name}`, { bytes: Buffer.from(bytes), type });
    return `/images/videos/${name}`;
  }
  /** An avatar file the console uploaded, named by its bytes unless a name is given; returns the path the profile names. */
  function uploadAvatar(bytes, extension = 'jpg', name = avatarName(bytes, extension)) {
    db.uploads.set(`avatars/${name}`, { bytes: Buffer.from(bytes), type: extension === 'jpg' ? 'image/jpeg' : 'image/webp' });
    return `/images/${name}`;
  }
  /** The profile's draft, keyed "profile", begun from base (main's profile, unless another is given). */
  function draftProfile(data, base = profile) {
    return db.rpc('save_console_draft', { p_id: crypto.randomUUID(), p_kind: 'profile', p_key: 'profile', p_data: data, p_base: base, p_revision: null }).body;
  }
  const publish = (drafts, publishId = crypto.randomUUID()) =>
    call({ action: 'publish', publishId, drafts: drafts.map((item) => ({ id: item.id, revision: item.revision })) }).then((answer) => ({ ...answer, publishId }));
  const mainList = () => JSON.parse(github.head().tree.get(list));
  const mainFile = (path) => JSON.parse(github.head().tree.get(path));
  const consoleCommits = () => github.commits.filter((commit) => commit.author === 'console-app[bot]');
  const pass = (ms) => { clock.offset += ms; };
  return { db, github, supabase, call, logs, draft, draftOf, draftProfile, upload, uploadAvatar, publish, mainList, mainFile, consoleCommits, handler, pass };
}

test('only the site may call the function, and only with a live session of the owner', async () => {
  const w = world();
  const preflight = await w.handler(new Request(endpoint, { method: 'OPTIONS', headers: { origin: siteOrigin, 'access-control-request-method': 'POST' } }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), siteOrigin);
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization.*apikey.*content-type.*x-client-info/);
  const foreign = await w.handler(new Request(endpoint, { method: 'OPTIONS', headers: { origin: 'https://example.com' } }));
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get('access-control-allow-origin'), null);
  assert.deepEqual((await w.call({ action: 'status' }, { origin: 'https://example.com' })).body, { ok: false, error: 'origin_refused' });

  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  const asks = { action: 'publish', publishId: crypto.randomUUID(), drafts: [{ id: goal.id, revision: 1 }] };
  assert.deepEqual((await w.call(asks, { token: null })).body, { ok: false, error: 'not_signed_in' });
  const expired = await w.call(asks, { token: 'expired-token' });
  assert.deepEqual([expired.status, expired.body], [401, { ok: false, error: 'session_expired' }], 'an expired session is refused');
  const stranger = await w.call(asks, { token: 'stranger-token' });
  assert.deepEqual([stranger.status, stranger.body], [403, { ok: false, error: 'not_owner' }], 'another account is refused');
  assert.deepEqual(w.github.state.requests, [], 'nothing reaches GitHub for anyone but the owner');
  assert.equal(w.db.publishes.length, 0);

  assert.equal((await w.call('{"action":')).body.error, 'bad_request');
  assert.equal((await w.call({ action: 'delete' })).body.error, 'bad_request');
  assert.equal((await w.call({ action: 'status', padding: 'x'.repeat(20_000) })).status, 413);
  assert.equal((await w.call({ action: 'publish', publishId: 'not-an-id', drafts: [] })).body.error, 'bad_request');
});

test('before the owner\'s setup, status says what is missing and nothing is published', async () => {
  let w = world({ env: { CONSOLE_GITHUB_APP_ID: undefined, CONSOLE_GITHUB_PRIVATE_KEY: undefined } });
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: false, ready: false, problem: 'not_configured', missing: ['app_id', 'private_key'], version: 5 });
  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  const refused = await w.publish([goal]);
  assert.deepEqual([refused.status, refused.body], [503, { ok: false, error: 'not_configured' }]);
  assert.equal(w.db.publishes.length, 0);

  w = world();
  w.supabase.migration = false;
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: true, ready: false, problem: 'not_set_up', version: 5 }, 'the migration has not run');
  assert.equal((await w.call({ action: 'status' }, { token: 'stranger-token' })).body.error, 'not_owner', 'that is the owner\'s to know');

  w = world();
  w.github.state.installed = false;
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: true, ready: false, problem: 'not_installed', version: 5 });
  w = world({ env: { CONSOLE_GITHUB_PRIVATE_KEY: 'not a private key' } });
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: true, ready: false, problem: 'key_invalid', version: 5 });
  w = world({ env: { CONSOLE_GITHUB_APP_ID: '999999' } });
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: true, ready: false, problem: 'app_refused', version: 5 }, 'a JWT for another App');
  w = world();
  w.github.state.down = true;
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: true, ready: false, problem: 'github_unavailable', version: 5 });
});

test('status reads every item on main, hidden ones included, the covers there, both versions, and whether the App may bypass', async () => {
  for (const pasted of [privateKey, privateKey.replace(/\n/g, '\\n'), privateKey.replace(/\n/g, ' '), privateKey.replace(/\n/g, '')]) {
    const w = world({ env: { CONSOLE_GITHUB_PRIVATE_KEY: pasted } });
    const answer = await w.call({ action: 'status' });
    assert.deepEqual(answer.body, {
      ok: true, configured: true, ready: true, head: w.github.head().oid, bypass: 'always', list100: goals,
      version: 5, database: 5, kinds: ['list100', 'video', 'fact', 'profile', 'article'], covers: ['Vid000000A1.webp', 'Vid000000B2.webp'], videos, facts,
      avatars: ['avatar.avif', 'avatar.jpg', 'avatar.webp'], profile,
      // Every article's state and fields, never its text, and the English tag names.
      articles: answer.body.articles, tags: { 职业思考: { name: 'Career', slug: 'career' } },
    }, 'a key pasted with or without its line breaks');
    assert.deepEqual(answer.body.articles.map((article) => [article.slug, article.zh?.title, article.zh?.draft, article.en]), [
      ['first-post', 'First', false, null], ['unpublished-post', 'Later', true, null],
    ]);
    assert.ok(answer.body.articles.every((article) => /^[0-9a-f]{40}$/.test(article.zh.oid) && !('text' in article.zh)), 'an article is named by its blob, never sent whole');
    assert.deepEqual(w.github.state.tokensIssued, [{ contents: 'read' }], 'status asks for read access only');
  }
  const w = world();
  w.github.state.bypass = 'never';
  assert.equal((await w.call({ action: 'status' })).body.bypass, 'never');

  // The Phase 2 database (no 20261225000000_console_curiosities.sql): List100 only, and the console says what is missing.
  const older = world({ phase: 2 });
  const answer = (await older.call({ action: 'status' })).body;
  assert.deepEqual([answer.ready, answer.database, answer.kinds, answer.list100], [true, 2, ['list100'], goals]);
  // A videos file the rules refuse keeps 没用的小玩意 read-only and List100 going.
  const broken = world();
  broken.github.addCommit('Break the videos (#5)', { [videosFile]: '[{"youtube": "short"}]\n' });
  const told = (await broken.call({ action: 'status' })).body;
  assert.deepEqual([told.ready, told.curiositiesProblem, told.videos, told.list100], [true, 'main_invalid', undefined, goals]);
  // The Phase 4 database (no 20261227000000_console_articles.sql): everything but articles.
  const fourth = (await world({ phase: 4 }).call({ action: 'status' })).body;
  assert.deepEqual([fourth.database, fourth.kinds], [4, ['list100', 'video', 'fact', 'profile']]);
  // A tags file the rules refuse keeps 文章 read-only and the rest going.
  const tagless = world();
  tagless.github.addCommit('Break the tags (#6)', { 'src/data/tags.json': '{"中文": {"name": "", "slug": "x"}}\n' });
  const noted = (await tagless.call({ action: 'status' })).body;
  assert.deepEqual([noted.ready, noted.articlesProblem, noted.articles, noted.list100], [true, 'main_invalid', undefined, goals]);
  assert.equal(version, 5);
});

test('a publish makes one commit to the allowed file, records it and drops the drafts', async () => {
  const w = world();
  const added = { id: 4, status: 'todo', title: { zh: '新加的目标', en: 'A goal added' }, post: 'first-post' };
  const started = { ...goals[1], status: 'doing' };
  const drafts = [w.draft(added, null), w.draft(started, goals[1])];
  const answer = await w.publish(drafts);
  assert.equal(answer.status, 200, answer.text);
  const commit = w.github.head();
  assert.deepEqual(answer.body, { ok: true, publish: { ...answer.body.publish, status: 'committed', commit_sha: commit.oid } });
  assert.equal(w.consoleCommits().length, 1);
  assert.deepEqual(commit.paths, [list], 'one file, and only the allowed one');
  assert.equal(commit.message, `Publish from console: 2 changes\n\n- List100 #2: status todo → doing\n- List100 #4: add\n\nConsole-Publish: ${answer.publishId}`);
  assert.equal(commit.tree.get(list), listText([goals[0], started, goals[2], added]), 'written as the site writes it, the other goals untouched');
  assert.deepEqual(w.db.drafts, [], 'the published drafts are gone');
  const [record] = w.db.publishes;
  assert.deepEqual([record.status, record.base_sha, record.items.map((item) => `${item.key} ${item.change}`)], ['committed', w.github.commits.at(-2).oid, ['2 status', '4 add']]);
  assert.deepEqual(w.github.state.tokensIssued, [{ contents: 'write' }], 'a token for this repository\'s contents only');
  assert.ok(w.logs.every((entry) => Object.keys(entry).join() === 'action,outcome'), 'logs carry the action and its outcome only');
  assert.doesNotMatch(JSON.stringify(w.logs) + answer.text, /新加的目标|A goal added|owner-token|installation-token|PRIVATE KEY/, 'no draft text, token or key in the answer or the logs');
});

test('the same request again, or a second publish at once, never makes a second commit', async () => {
  const w = world();
  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  const publishId = crypto.randomUUID();
  const [first, second] = await Promise.all([w.publish([goal], publishId), w.publish([goal], publishId)]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  assert.equal([first, second].find((answer) => answer.status === 409).body.error, 'in_progress');
  const again = await w.publish([goal], publishId);
  assert.deepEqual([again.status, again.body.repeated, again.body.publish.status], [200, true, 'committed'], 'a repeated request answers with the publish it made');
  assert.equal(w.consoleCommits().length, 1, 'a double click commits once');

  const other = world();
  const one = other.draft({ ...goals[1], status: 'doing' }, goals[1]);
  const two = other.draft({ ...goals[0], status: 'doing', completed: undefined }, goals[0]);
  const [a, b] = await Promise.all([other.publish([one]), other.publish([two])]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal([a, b].find((answer) => answer.status === 409).body.error, 'busy', 'one publish at a time');
  assert.equal(other.consoleCommits().length, 1);
});

test('a commit whose answer was lost is found on main at once, by its trailer after the main it started from', async () => {
  const w = world();
  const goal = w.draft({ ...goals[1], status: 'done', completed: '2026-12-24' }, goals[1]);
  w.github.state.loseAnswer = true;
  const lost = await w.publish([goal]);
  assert.deepEqual([lost.status, lost.body.publish.status, lost.body.publish.commit_sha], [200, 'committed', w.github.head().oid], 'GitHub could be read again, so the commit is known');
  assert.equal(w.consoleCommits().length, 1, 'one commit');
  assert.deepEqual(w.db.drafts, []);
  const again = await w.publish([goal], lost.publishId);
  assert.deepEqual([again.status, again.body.repeated], [200, true]);
  assert.equal(w.consoleCommits().length, 1, 'still one commit');
});

test('a publish whose answer was lost while GitHub stays unreachable is unknown, never failed, until main tells', async () => {
  // The commit was made: the record is unknown and the draft stays, then a reload (settle) finds it on main.
  const made = world();
  const goal = made.draft({ ...goals[1], status: 'doing' }, goals[1]);
  made.github.state.downAfterCommit = true;
  const lost = await made.publish([goal]);
  assert.deepEqual([lost.status, lost.body], [502, { ok: false, error: 'outcome_unknown' }], 'nothing is claimed either way');
  assert.deepEqual([made.db.publishes[0].status, made.db.drafts.length, made.consoleCommits().length], ['unknown', 1, 1]);
  assert.equal(made.db.publishes[0].base_sha, made.github.commits.at(-2).oid, 'the record keeps the main the attempt started from');
  const unreadable = await made.call({ action: 'settle', publishId: lost.publishId });
  assert.equal(unreadable.body.error, 'github_unavailable', 'while main cannot be read, nothing changes');
  assert.equal(made.db.publishes[0].status, 'unknown');
  made.github.state.down = false;
  const settled = await made.call({ action: 'settle', publishId: lost.publishId });
  assert.deepEqual([settled.body.publish.status, settled.body.publish.commit_sha], ['committed', made.github.head().oid]);
  assert.deepEqual(made.db.drafts, [], 'the published draft is gone');
  assert.equal(made.consoleCommits().length, 1, 'nothing committed again');

  // No commit was made (the request never reached GitHub). Main's history after the base without it is not known to
  // be final at once, since GitHub could still be making the commit: it is, two minutes on.
  const none = world();
  const other = none.draft({ ...goals[1], status: 'doing' }, goals[1]);
  Object.assign(none.github.state, { dropCommit: true, downAfterCommit: true });
  const dropped = await none.publish([other]);
  assert.deepEqual([dropped.status, dropped.body.error, none.db.publishes[0].status], [502, 'outcome_unknown', 'unknown']);
  none.github.state.down = false;
  const soon = await none.call({ action: 'settle', publishId: dropped.publishId });
  assert.equal(soon.body.publish.status, 'unknown', 'not found yet is not known yet');
  const early = await none.publish([other], dropped.publishId);
  assert.deepEqual([early.status, early.body.error], [502, 'outcome_unknown'], 'the same request again waits too, rather than commit twice');
  none.pass(121_000);
  const known = await none.call({ action: 'settle', publishId: dropped.publishId });
  assert.deepEqual([known.body.publish.status, known.body.publish.reason], ['failed', 'unanswered']);
  assert.equal(none.db.drafts.length, 1, 'the draft stays');
  assert.equal(none.consoleCommits().length, 0);
  // The same request again publishes it, once.
  const retried = await none.publish([other], dropped.publishId);
  assert.deepEqual([retried.status, retried.body.publish.status], [200, 'committed']);
  assert.equal(none.consoleCommits().length, 1);

  // Dropped, while GitHub answers the look on main: not found yet, so not known yet, until the wait is over.
  const quick = world();
  const third = quick.draft({ ...goals[1], status: 'doing' }, goals[1]);
  quick.github.state.dropCommit = true;
  const refused = await quick.publish([third]);
  assert.deepEqual([refused.status, refused.body, quick.db.publishes[0].status], [502, { ok: false, error: 'outcome_unknown' }, 'unknown']);
  quick.pass(121_000);
  const later = await quick.call({ action: 'settle', publishId: refused.publishId });
  assert.deepEqual([later.body.publish.status, later.body.publish.reason], ['failed', 'unanswered']);

  // GitHub finishes the commit only after the function's first look: the record stays unknown, and settle records the
  // commit once it is there. Nothing is ever said to be uncommitted.
  const late = world();
  const fifth = late.draft({ ...goals[1], status: 'doing' }, goals[1]);
  late.github.state.lateCommit = true;
  const unanswered = await late.publish([fifth]);
  assert.deepEqual([unanswered.status, unanswered.body.error, late.db.publishes[0].status, late.consoleCommits().length], [502, 'outcome_unknown', 'unknown', 0]);
  const meanwhile = await late.publish([fifth], unanswered.publishId);
  assert.deepEqual([meanwhile.body.error, late.consoleCommits().length], ['outcome_unknown', 0], 'asked again meanwhile, it makes no second attempt');
  const finished = late.github.releaseLateCommit();
  const found = await late.call({ action: 'settle', publishId: unanswered.publishId });
  assert.deepEqual([found.body.publish.status, found.body.publish.commit_sha, late.consoleCommits().length], ['committed', finished.oid, 1]);
  assert.deepEqual(late.db.drafts, [], 'the published draft is gone');

  // The same request again while unknown: it first looks on main, and records the commit it finds.
  const repeat = world();
  const fourth = repeat.draft({ ...goals[1], status: 'doing' }, goals[1]);
  repeat.github.state.downAfterCommit = true;
  const first = await repeat.publish([fourth]);
  repeat.github.state.down = false;
  const second = await repeat.publish([fourth], first.publishId);
  assert.deepEqual([second.status, second.body.publish.status], [200, 'committed']);
  assert.equal(repeat.consoleCommits().length, 1, 'found, not made again');
});

test('an undo whose answer was lost is unknown until main tells, made or not', async () => {
  for (const [label, made] of [['the undo committed', true], ['nothing committed', false]]) {
    const w = world();
    const published = await w.publish([w.draft({ ...goals[1], status: 'doing' }, goals[1])]);
    const before = w.consoleCommits().length;
    Object.assign(w.github.state, { downAfterCommit: true, dropCommit: !made });
    const lost = await w.call({ action: 'undo', publishId: published.publishId });
    assert.deepEqual([lost.status, lost.body.error], [502, 'outcome_unknown'], label);
    const record = w.db.publishes[0];
    assert.equal(record.status, 'undo_unknown', `${label}: not committed, not reverted, but unknown`);
    assert.equal(record.undo_base_sha, published.body.publish.commit_sha, 'the undo started from the publish\'s commit');
    w.github.state.down = false;
    const settled = await w.call({ action: 'settle', publishId: published.publishId });
    if (made) {
      assert.deepEqual([settled.body.publish.status, settled.body.publish.revert_sha], ['reverted', w.github.head().oid]);
      assert.equal(w.db.drafts.length, 1, 'the change is a draft again');
      assert.equal(w.consoleCommits().length, before + 1);
    } else {
      assert.equal(settled.body.publish.status, 'undo_unknown', 'not found yet is not known yet');
      const early = await w.call({ action: 'undo', publishId: published.publishId });
      assert.deepEqual([early.body.error, w.consoleCommits().length], ['outcome_unknown', before], 'asked again meanwhile, it makes no second attempt');
      w.pass(121_000);
      const known = await w.call({ action: 'settle', publishId: published.publishId });
      assert.deepEqual([known.body.publish.status, known.body.publish.reason], ['committed', 'unanswered']);
      assert.equal(w.consoleCommits().length, before, 'nothing was undone');
      const again = await w.call({ action: 'undo', publishId: published.publishId });
      assert.deepEqual([again.status, again.body.publish.status], [200, 'reverted'], 'and it can be undone after all');
    }
  }

  // GitHub finishes the undo's commit only after the function's first look: unknown, then recorded once it is there.
  const w = world();
  const published = await w.publish([w.draft({ ...goals[1], status: 'doing' }, goals[1])]);
  w.github.state.lateCommit = true;
  const unanswered = await w.call({ action: 'undo', publishId: published.publishId });
  assert.deepEqual([unanswered.body.error, w.db.publishes[0].status], ['outcome_unknown', 'undo_unknown']);
  const made = w.github.releaseLateCommit();
  const found = await w.call({ action: 'settle', publishId: published.publishId });
  assert.deepEqual([found.body.publish.status, found.body.publish.revert_sha], ['reverted', made.oid]);
  assert.equal(w.db.drafts.length, 1, 'the change is a draft again');
});

test('a commit whose record could not be written is recorded later, from main', async () => {
  const w = world();
  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  w.supabase.failing.push('finish_console_publish', 'finish_console_publish', 'finish_console_publish');
  const answer = await w.publish([goal]);
  assert.deepEqual([answer.status, answer.body.error, answer.body.commit], [502, 'record_failed', w.github.head().oid]);
  assert.equal(w.db.publishes[0].status, 'unknown', 'left for settle');
  const settled = await w.call({ action: 'settle', publishId: answer.publishId });
  assert.deepEqual([settled.body.publish.status, settled.body.publish.commit_sha], ['committed', w.github.head().oid]);
  assert.deepEqual(w.db.drafts, []);
});

test('invalid content, a missing language and a link to an unpublished article stop before any commit', async () => {
  const w = world();
  const cases = [
    [{ id: 5, status: 'todo', title: { zh: '只写了中文的目标', en: '' } }, undefined],
    [{ id: 6, status: 'todo', title: { zh: '只写了中文的目标二' } }, undefined],
    [{ id: 7, status: 'someday', title: { zh: '状态不对', en: 'Wrong status' } }, undefined],
    [{ id: 8, status: 'todo', title: { zh: '太长'.repeat(26), en: 'Too long' } }, undefined],
    [{ id: 9, status: 'todo', title: { zh: '链接了没发布的文章', en: 'Links an unpublished article' }, post: 'unpublished-post' }, 'post'],
  ];
  for (const [goal, detail] of cases) {
    const answer = await w.publish([w.draft(goal, null)]);
    assert.deepEqual([answer.status, answer.body], [422, { ok: false, error: 'invalid_content', keys: [String(goal.id)], ...(detail ? { detail } : {}) }], JSON.stringify(goal));
    assert.doesNotMatch(answer.text, /目标|Wrong status|Links/, 'the answer names the goal, never its text');
  }
  assert.equal(w.consoleCommits().length, 0);
  assert.equal(w.db.drafts.length, cases.length, 'the drafts stay');
  assert.ok(w.db.publishes.every((record) => record.status === 'failed' && record.reason === 'invalid_content'));
  assert.doesNotMatch(JSON.stringify(w.logs), /目标|Wrong status/);
});

test('a path outside the allowlist is refused before GitHub is asked for anything', async () => {
  const w = world({ allowedPaths: ['src/data/videos.json'] });
  const answer = await w.publish([w.draft({ ...goals[1], status: 'doing' }, goals[1])]);
  assert.deepEqual([answer.status, answer.body], [422, { ok: false, error: 'path_not_allowed' }]);
  assert.deepEqual(w.github.state.tokensIssued, [], 'no token was asked for');
  assert.equal(w.consoleCommits().length, 0);
  assert.equal(w.db.publishes[0].reason, 'path_not_allowed');
});

test('a goal changed on main since its draft began is a conflict; other changes are not', async () => {
  const w = world();
  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  w.github.addCommit('Edit a goal by hand (#20)', { [list]: listText([goals[0], { ...goals[1], title: { zh: '改过的第二个目标', en: 'The second goal, edited' } }, goals[2]]) });
  const answer = await w.publish([goal]);
  assert.deepEqual([answer.status, answer.body], [409, { ok: false, error: 'conflict', keys: ['2'] }]);
  assert.equal(w.consoleCommits().length, 0);
  assert.equal(w.db.drafts.length, 1, 'the draft stays, to be compared with main again');

  const other = world();
  const next = other.draft({ ...goals[1], status: 'doing' }, goals[1]);
  const elsewhere = { ...goals[0], title: { zh: '第一个目标（改）', en: 'The first goal, edited' } };
  other.github.addCommit('Change the README and another goal (#21)', { 'README.md': 'Changed\n', [list]: listText([elsewhere, goals[1], goals[2]]) });
  const done = await other.publish([next]);
  assert.equal(done.status, 200, done.text);
  assert.deepEqual(other.mainList(), [elsewhere, { ...goals[1], status: 'doing' }, goals[2]], 'the other goal keeps its change');
});

test('the drafts the owner confirmed must be the ones published', async () => {
  const w = world();
  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  w.db.rpc('save_console_draft', { p_id: goal.id, p_kind: 'list100', p_key: '2', p_data: { ...goals[1], status: 'done' }, p_base: null, p_revision: 1 });
  const answer = await w.publish([goal]);
  assert.deepEqual([answer.status, answer.body], [409, { ok: false, error: 'drafts_changed', keys: ['2'] }], 'another tab saved the draft since');
  assert.equal(w.consoleCommits().length, 0);
});

test('GitHub unavailable or refusing stops the publish, and the drafts stay for a retry', async () => {
  const w = world();
  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  w.github.state.down = true;
  const down = await w.publish([goal]);
  assert.deepEqual([down.status, down.body], [502, { ok: false, error: 'github_unavailable' }]);
  assert.deepEqual([w.db.publishes[0].status, w.db.publishes[0].reason, w.db.drafts.length], ['failed', 'github_unavailable', 1]);
  w.github.state.down = false;
  w.github.state.refuseRules = true;
  const refused = await w.publish([goal], down.publishId);
  assert.deepEqual([refused.status, refused.body], [403, { ok: false, error: 'rule_refused' }], 'the ruleset refused the App');
  w.github.state.refuseRules = false;
  const retried = await w.publish([goal], down.publishId);
  assert.equal(retried.status, 200, retried.text);
  assert.equal(w.consoleCommits().length, 1);
});

test('undo takes a publish back with one commit, and brings its changes back as drafts', async () => {
  const w = world();
  const added = { id: 4, status: 'todo', title: { zh: '新加的目标', en: 'A goal added' } };
  const hidden = { ...goals[1], hidden: true };
  const published = await w.publish([w.draft(added, null), w.draft(hidden, goals[1])]);
  assert.equal(published.status, 200, published.text);
  const undo = { action: 'undo', publishId: published.publishId };
  const [first, second] = await Promise.all([w.call(undo), w.call(undo)]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409], 'a double click undoes once');
  const answer = first.status === 200 ? first : second;
  const commit = w.github.head();
  assert.deepEqual([answer.body.publish.status, answer.body.publish.revert_sha], ['reverted', commit.oid]);
  assert.equal(commit.tree.get(list), listText(goals), 'main is back to what it was, byte for byte');
  assert.equal(commit.message, `Undo console publish: 2 changes\n\n- List100 #2: take offline\n- List100 #4: add\n\nConsole-Undo: ${published.publishId}`);
  assert.deepEqual(w.db.drafts.map((draft) => [draft.item_key, draft.data, draft.base]).sort(), [['2', hidden, goals[1]], ['4', added, null]], 'the changes are drafts again');
  const again = await w.call(undo);
  assert.deepEqual([again.status, again.body.repeated], [200, true]);
  assert.equal(w.consoleCommits().length, 2, 'one publish, one undo');
});

test('undo after main moved on: other changes stay; a goal changed since cannot be taken back', async () => {
  const w = world();
  const first = await w.publish([w.draft({ ...goals[1], status: 'doing' }, goals[1])]);
  w.github.addCommit('Change the README (#22)', { 'README.md': 'Changed\n' });
  const later = { ...goals[0], title: { zh: '第一个目标（之后改的）', en: 'The first goal, changed later' } };
  const second = await w.publish([w.draft(later, goals[0])]);
  assert.equal(second.status, 200, second.text);
  const undone = await w.call({ action: 'undo', publishId: first.publishId });
  assert.equal(undone.status, 200, undone.text);
  assert.deepEqual(w.mainList(), [later, goals[1], goals[2]], 'the later publish and the README stay');
  assert.equal(w.github.head().tree.get('README.md'), 'Changed\n');

  const v = world();
  const one = await v.publish([v.draft({ ...goals[1], status: 'doing' }, goals[1])]);
  const two = await v.publish([v.draft({ ...goals[1], status: 'done', completed: '2026-12-24' }, { ...goals[1], status: 'doing' })]);
  assert.equal(two.status, 200, two.text);
  const commits = v.github.commits.length;
  const refused = await v.call({ action: 'undo', publishId: one.publishId });
  assert.deepEqual([refused.status, refused.body], [409, { ok: false, error: 'undo_conflict', keys: ['2'] }]);
  assert.equal(v.github.commits.length, commits, 'no commit');
  const record = v.db.publishes.find((item) => item.id === one.publishId);
  assert.deepEqual([record.status, record.reason], ['committed', 'undo_conflict'], 'the publish stays, with the reason');
});

test('a failed check runs again once, only for the latest commit, with the App\'s Actions permission', async () => {
  const w = world();
  const published = await w.publish([w.draft({ ...goals[1], status: 'doing' }, goals[1])]);
  const commit = published.body.publish.commit_sha;
  w.github.runs.set(501, { id: 501, head_sha: commit, status: 'completed', conclusion: 'failure' });
  w.github.runs.set(502, { id: 502, head_sha: commit, status: 'completed', conclusion: 'success' });
  const rerun = (runId) => w.call({ action: 'rerun', publishId: published.publishId, runId });
  assert.deepEqual((await rerun(502)).body, { ok: false, error: 'not_failed' });
  assert.deepEqual((await rerun(501)).body, { ok: true });
  assert.deepEqual(w.github.state.rerunRequests, [501]);
  assert.deepEqual((await rerun(501)).body, { ok: false, error: 'already_rerun' }, 'once per publish');

  const v = world();
  v.github.state.grants = { contents: 'write', metadata: 'read' };
  const other = await v.publish([v.draft({ ...goals[1], status: 'doing' }, goals[1])]);
  v.github.runs.set(601, { id: 601, head_sha: other.body.publish.commit_sha, status: 'completed', conclusion: 'failure' });
  assert.deepEqual((await v.call({ action: 'rerun', publishId: other.publishId, runId: 601 })).body, { ok: false, error: 'not_permitted' }, 'without Actions: write');
  assert.equal(v.db.publishes[0].rerun_at, null, 'the chance is not used up');
  v.github.state.grants.actions = 'write';
  v.github.addCommit('A newer commit (#23)', { 'README.md': 'Newer\n' });
  assert.deepEqual((await v.call({ action: 'rerun', publishId: other.publishId, runId: 601 })).body, { ok: false, error: 'not_latest' }, 'an older commit would put an older site back');
});

test('a publish or undo left unfinished is settled from main, never committed again', async () => {
  const w = world();
  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  // The function stopped after its commit, before the record: the commit is on main, the record still says publishing.
  const publishId = crypto.randomUUID();
  w.db.rpc('begin_console_publish', { p_id: publishId, p_drafts: [{ id: goal.id, revision: 1 }] });
  w.db.rpc('stage_console_publish', { p_id: publishId, p_base_sha: w.github.head().oid, p_items: [] });
  const stalled = w.db.publishes[0];
  w.github.addCommit(`Publish from console: 1 change\n\n- List100 #2: status todo → doing\n\nConsole-Publish: ${publishId}`, { [list]: listText([goals[0], { ...goals[1], status: 'doing' }, goals[2]]) }, 'console-app[bot]');
  const early = await w.call({ action: 'settle', publishId });
  assert.deepEqual([early.status, early.body.publish.status], [200, 'publishing'], 'a publish under way for less than three minutes is left alone');
  stalled.updated_at = new Date(Date.now() - 4 * 60_000).toISOString();
  const settled = await w.call({ action: 'settle', publishId });
  assert.deepEqual([settled.body.publish.status, settled.body.publish.commit_sha], ['committed', w.github.head().oid], 'the commit on main is recorded');
  assert.equal(w.consoleCommits().length, 1, 'nothing new is committed');

  // The function stopped before committing: the record says so, and the drafts stay.
  const other = w.draft({ ...goals[0], status: 'doing', completed: undefined }, goals[0]);
  const second = crypto.randomUUID();
  w.db.rpc('begin_console_publish', { p_id: second, p_drafts: [{ id: other.id, revision: 1 }] });
  w.db.publishes.find((record) => record.id === second).updated_at = new Date(Date.now() - 4 * 60_000).toISOString();
  const stopped = await w.call({ action: 'settle', publishId: second });
  assert.deepEqual([stopped.body.publish.status, stopped.body.publish.reason], ['failed', 'stopped']);
  assert.equal(w.consoleCommits().length, 1);
  assert.ok(w.db.drafts.some((draft) => draft.id === other.id), 'the draft stays');
});

test('a video and a fact publish as goals do: added, changed, taken offline and put back, each change in one commit', async () => {
  const w = world();
  // A new video with its cover: the data and the cover file in one commit, the cover taken from the uploads.
  const bytes = webp(1280, 720, { length: 900 });
  const added = { youtube: 'Vid000000C3', date: '2026-06-01', duration: '3:01', cover: w.upload(coverName('Vid000000C3', bytes), bytes), zh: { tag: '城市', title: '新视频' }, en: { tag: 'City', title: 'A new video' } };
  const fact = { id: 3, date: '2026-12-24', zh: { topic: '天文', title: '第三条', body: '正文。\n\n第二段。' }, en: { topic: 'Space', title: 'The third fact', body: 'Body.\n\nSecond paragraph.' } };
  const first = await w.publish([w.draftOf('video', added), w.draftOf('fact', fact)]);
  assert.equal(first.status, 200, first.text);
  const commit = w.github.head();
  assert.deepEqual(commit.paths, [videosFile, factsFile, `public${added.cover}`], 'the two data files and the new cover, nothing else');
  assert.equal(commit.message, `Publish from console: 2 changes\n\n- Video Vid000000C3: add\n- Fact #3: add\n\nConsole-Publish: ${first.publishId}`);
  assert.deepEqual(w.mainFile(videosFile), [added, ...videos], 'the newest video first, as the file keeps them');
  assert.deepEqual(w.mainFile(factsFile), [fact, ...facts], 'the highest id first');
  assert.ok(Buffer.from(commit.tree.get(`public${added.cover}`)).equals(bytes), 'the cover exactly as uploaded');
  assert.equal(w.db.uploads.size, 0, 'the upload leaves the bucket once it is on main');
  assert.deepEqual(w.db.drafts, []);

  // Changed, taken offline and back online.
  const reworded = { ...facts[0], en: { ...facts[0].en, body: 'The second body, reworded.' } };
  const offline = { ...videos[0], hidden: true };
  const second = await w.publish([w.draftOf('fact', reworded, facts[0]), w.draftOf('video', offline, videos[0])]);
  assert.equal(w.github.head().message, `Publish from console: 2 changes\n\n- Video Vid000000A1: take offline\n- Fact #2: edit\n\nConsole-Publish: ${second.publishId}`);
  assert.deepEqual(w.github.head().paths, [videosFile, factsFile], 'no cover changed, none written');
  const back = await w.publish([w.draftOf('video', videos[0], offline)]);
  assert.match(w.github.head().message, /- Video Vid000000A1: put back online/);
  assert.deepEqual(w.mainFile(videosFile)[1], videos[0], 'back as it was, in its place');
  assert.equal(back.status, 200);

  // Nothing new, and a change made elsewhere meanwhile.
  const taken = await w.publish([w.draftOf('fact', { ...fact, en: { ...fact.en, title: 'Another third fact' } }, null)]);
  assert.deepEqual([taken.status, taken.body.error, taken.body.keys], [409, 'conflict', ['fact:3']], 'a new fact whose id was taken on main since');
  w.db.drafts.length = 0;
  const unchanged = await w.publish([w.draftOf('video', w.mainFile(videosFile)[0], w.mainFile(videosFile)[0])]);
  assert.deepEqual([unchanged.status, unchanged.body.error, unchanged.body.keys], [409, 'no_changes', ['video:Vid000000C3']]);
  w.github.addCommit('Reword a fact (#40)', { [factsFile]: listText(w.mainFile(factsFile).map((item) => (item.id === 1 ? { ...item, zh: { ...item.zh, title: '第一条，改过' } } : item))) });
  const conflict = await w.publish([w.draftOf('fact', { ...facts[1], en: { ...facts[1].en, title: 'Mine' } }, facts[1])]);
  assert.deepEqual([conflict.status, conflict.body.error, conflict.body.keys], [409, 'conflict', ['fact:1']]);
});

test('one publish may mix List100, videos and facts, and lands entirely or not at all', async () => {
  const w = world();
  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  const video = w.draftOf('video', { ...videos[0], en: { ...videos[0].en, title: 'The first video, renamed' } }, videos[0]);
  const fact = { id: 3, date: '2026-12-24', zh: { topic: '天文', title: '第三条', body: '正文。' }, en: { topic: 'Space', title: 'The third fact', body: 'Body.' } };
  const halfDone = w.draftOf('fact', { ...fact, en: { topic: 'Space', title: '', body: 'Body.' } });
  const refused = await w.publish([goal, video, halfDone]);
  assert.deepEqual([refused.status, refused.body.error, refused.body.keys], [422, 'invalid_content', ['fact:3']], 'one item without English stops them all');
  assert.equal(w.consoleCommits().length, 0, 'nothing committed');
  w.db.drafts.splice(w.db.drafts.indexOf(w.db.drafts.find((item) => item.id === halfDone.id)), 1);
  const ready = w.draftOf('fact', fact);
  const answer = await w.publish([goal, video, ready]);
  assert.equal(answer.status, 200, answer.text);
  const commit = w.github.head();
  assert.deepEqual(commit.paths, [list, videosFile, factsFile], 'one commit, three files');
  assert.equal(commit.message, `Publish from console: 3 changes\n\n- List100 #2: status todo → doing\n- Video Vid000000A1: edit\n- Fact #3: add\n\nConsole-Publish: ${answer.publishId}`);
  assert.deepEqual(w.db.publishes.find((record) => record.id === answer.publishId).items.map((item) => `${item.kind}:${item.key} ${item.change}`), ['list100:2 status', 'video:Vid000000A1 edit', 'fact:3 add']);
  // And it is undone in one commit too.
  const undone = await w.call({ action: 'undo', publishId: answer.publishId });
  assert.equal(undone.status, 200, undone.text);
  assert.deepEqual([w.mainList(), w.mainFile(videosFile), w.mainFile(factsFile)], [goals, videos, facts], 'everything back as it was');
  assert.deepEqual(w.db.drafts.map((item) => `${item.kind}:${item.item_key}`).sort(), ['fact:3', 'list100:2', 'video:Vid000000A1'], 'the three changes are drafts again');
});

test('a cover is checked from its own bytes: its type, size, shape and name, and that it was uploaded at all', async () => {
  const good = webp(1280, 720, { length: 600 });
  const bad = {
    cover_type: [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg> not really an image'.padEnd(80, ' ')), 'webp'],
    cover_size: [webp(1280, 720, { length: 512001 }), 'webp'],
    cover_shape: [webp(1000, 1000), 'webp'],
    cover_jpeg_named_webp: [jpeg(1280, 720), 'webp'],
    cover_cut_short: [webp(1280, 720, { length: 600 }).subarray(0, 300), 'webp'],
    cover_jpeg_cut_short: [jpeg(1280, 720, 600).subarray(0, 300), 'jpg'],
  };
  const expected = { cover_type: 'cover_type', cover_size: 'cover_size', cover_shape: 'cover_shape', cover_jpeg_named_webp: 'cover_type', cover_cut_short: 'cover_type', cover_jpeg_cut_short: 'cover_type' };
  for (const [label, [bytes, extension]] of Object.entries(bad)) {
    const w = world();
    const cover = w.upload(coverName('Vid000000A1', bytes, extension), bytes);
    const answer = await w.publish([w.draftOf('video', { ...videos[0], cover }, videos[0])]);
    assert.deepEqual([answer.status, answer.body.error, answer.body.keys, answer.body.detail], [422, 'invalid_content', ['video:Vid000000A1'], expected[label]], label);
    assert.equal(w.consoleCommits().length, 0, `${label}: nothing committed`);
  }
  const names = {
    cover_hash: (w) => w.upload(`Vid000000A1-${'0'.repeat(12)}.webp`, good),
    cover_path: () => `/images/elsewhere/${coverName('Vid000000A1', good)}`,
    another_video: (w) => w.upload(coverName('Vid000000B2', good), good),
    not_named_by_hash: (w) => w.upload('Vid000000A1-new.webp', good),
    cover_missing: () => `/images/videos/${coverName('Vid000000A1', good)}`,
  };
  const outcome = { cover_hash: 'cover_hash', cover_path: 'cover_path', another_video: 'cover_path', not_named_by_hash: 'cover_path', cover_missing: 'cover_missing' };
  for (const [label, path] of Object.entries(names)) {
    const w = world();
    const answer = await w.publish([w.draftOf('video', { ...videos[0], cover: path(w) }, videos[0])]);
    assert.deepEqual([answer.status, answer.body.error, answer.body.detail], [422, 'invalid_content', outcome[label]], label);
    assert.equal(w.consoleCommits().length, 0, `${label}: nothing committed`);
  }
  // A JPEG cover, and a cover already on main used again (no file written for it).
  const w = world();
  const photo = jpeg(1920, 1080, 2000);
  const answer = await w.publish([w.draftOf('video', { ...videos[0], cover: w.upload(coverName('Vid000000A1', photo, 'jpg'), photo) }, videos[0])]);
  assert.equal(answer.status, 200, answer.text);
  assert.deepEqual(w.github.head().paths, [videosFile, `public/images/videos/${coverName('Vid000000A1', photo, 'jpg')}`]);
  const reused = await w.publish([w.draftOf('video', { ...videos[0], cover: '/images/videos/Vid000000B2.webp' }, w.mainFile(videosFile)[0])]);
  assert.equal(reused.status, 200, reused.text);
  assert.deepEqual(w.github.head().paths, [videosFile], 'a cover on main is used as it is');
});

test('undo takes back an added video and a changed cover; the cover files stay in the repository', async () => {
  const w = world();
  const newCover = webp(1280, 720, { length: 700 });
  const addedCover = webp(1920, 1080, { length: 800 });
  const changed = { ...videos[0], cover: w.upload(coverName('Vid000000A1', newCover), newCover) };
  const added = { youtube: 'Vid000000C3', date: '2026-06-01', duration: '0:59', cover: w.upload(coverName('Vid000000C3', addedCover), addedCover), zh: { tag: '城市', title: '新视频' }, en: { tag: 'City', title: 'A new video' } };
  const published = await w.publish([w.draftOf('video', changed, videos[0]), w.draftOf('video', added)]);
  assert.equal(published.status, 200, published.text);
  const files = [`public${changed.cover}`, `public${added.cover}`];
  assert.ok(files.every((path) => w.github.head().tree.has(path)), 'both covers committed');
  const undone = await w.call({ action: 'undo', publishId: published.publishId });
  assert.equal(undone.status, 200, undone.text);
  assert.deepEqual(w.github.head().paths, [videosFile], 'the undo changes the data file only');
  assert.deepEqual(w.mainFile(videosFile), videos, 'the added video is gone and the changed one has its old cover back');
  assert.ok(files.every((path) => w.github.head().tree.has(path)), 'the covers stay: the console never removes a file');
  // Brought back as drafts, they publish again without uploading anything: their covers are on main now.
  assert.equal(w.db.uploads.size, 0);
  const again = await w.publish(w.db.drafts.filter((item) => item.kind === 'video'));
  assert.equal(again.status, 200, again.text);
  assert.deepEqual(w.github.head().paths, [videosFile]);
  // A cover the undo would go back to, removed meanwhile by someone else, makes the undo a conflict.
  w.github.addCommit('Remove a cover (#41)', { 'public/images/videos/Vid000000A1.webp': null });
  const redo = await w.publish([w.draftOf('video', { ...w.mainFile(videosFile).find((item) => item.youtube === 'Vid000000A1'), cover: '/images/videos/Vid000000B2.webp' }, w.mainFile(videosFile).find((item) => item.youtube === 'Vid000000A1'))]);
  assert.equal(redo.status, 200, redo.text);
  w.github.addCommit('Restore nothing (#42)', { 'README.md': 'Readme again\n' });
  const second = await w.call({ action: 'undo', publishId: again.publishId });
  assert.equal(second.status, 409);
  assert.equal(second.body.error, 'undo_conflict', 'the item changed since');
});

test('an undo that would bring back a removed cover is refused, and a lost answer with a cover is settled from main', async () => {
  const w = world();
  const bytes = webp(1280, 720, { length: 500 });
  const published = await w.publish([w.draftOf('video', { ...videos[0], cover: w.upload(coverName('Vid000000A1', bytes), bytes) }, videos[0])]);
  w.github.addCommit('Remove the old cover (#43)', { 'public/images/videos/Vid000000A1.webp': null });
  const refused = await w.call({ action: 'undo', publishId: published.publishId });
  assert.deepEqual([refused.status, refused.body.error, refused.body.keys, refused.body.detail], [409, 'undo_conflict', ['video:Vid000000A1'], 'cover_missing']);

  const lost = world();
  const cover = webp(1280, 720, { length: 520 });
  const draft = lost.draftOf('video', { ...videos[0], cover: lost.upload(coverName('Vid000000A1', cover), cover) }, videos[0]);
  lost.github.state.downAfterCommit = true;
  const unanswered = await lost.publish([draft]);
  assert.deepEqual([unanswered.body.error, lost.db.publishes[0].status], ['outcome_unknown', 'unknown']);
  assert.equal(lost.db.uploads.size, 1, 'the upload stays while the outcome is not known');
  lost.github.state.down = false;
  const settled = await lost.call({ action: 'settle', publishId: unanswered.publishId });
  assert.equal(settled.body.publish.status, 'committed');
  assert.ok(lost.github.head().tree.has(`public/images/videos/${coverName('Vid000000A1', cover)}`));
  assert.equal(lost.db.uploads.size, 0, 'and leaves once the commit is recorded');
});

test('the allowlist covers the kinds: a narrower one refuses a video before GitHub is asked for anything', async () => {
  const w = world({ allowedPaths: [list] });
  const answer = await w.publish([w.draftOf('video', { ...videos[0], en: { ...videos[0].en, title: 'Renamed' } }, videos[0])]);
  assert.deepEqual([answer.status, answer.body.error], [422, 'path_not_allowed']);
  assert.deepEqual(w.github.state.requests, []);
  // The Phase 2 database keeps List100 working with this function.
  const older = world({ phase: 2 });
  const published = await older.publish([older.draft({ ...goals[1], status: 'doing' }, goals[1])]);
  assert.equal(published.status, 200, published.text);
  assert.equal(older.draftOf('video', videos[0]).code, '23514', 'a video draft cannot be saved there');
});

test('status reads the profile and the avatar files; a profile the rules refuse keeps 关于 read-only and the rest going', async () => {
  // The Phase 3 database (no 20261226000000_console_about.sql): no profile among the kinds, so the console waits for it.
  const third = world({ phase: 3 });
  const answer = (await third.call({ action: 'status' })).body;
  assert.deepEqual([answer.database, answer.kinds, answer.profile, answer.avatars], [3, ['list100', 'video', 'fact'], profile, ['avatar.avif', 'avatar.jpg', 'avatar.webp']]);
  assert.equal(third.draftProfile(profile).code, '23514', 'a profile draft cannot be saved there');
  // A profile file the rules refuse: 关于 says so, List100, videos and facts go on.
  const broken = world();
  broken.github.addCommit('Break the profile (#6)', { [profileFile]: listText({ ...profile, motto: '' }) });
  const told = (await broken.call({ action: 'status' })).body;
  assert.deepEqual([told.ready, told.aboutProblem, told.profile, told.list100, told.videos], [true, 'main_invalid', undefined, goals, videos]);
});

test('a profile edit publishes the whole file in one commit, as the site writes it, and drops the draft', async () => {
  const w = world();
  const edited = { ...profile, motto: 'A new motto, said <b>"loudly"</b> & </script>.', intro: { ...profile.intro, en: ['The first stand-in paragraph, reworded.'] } };
  const draft = w.draftProfile(edited);
  const published = await w.publish([draft]);
  assert.equal(published.status, 200, published.text);
  const commit = w.github.head();
  assert.deepEqual(commit.paths, [profileFile], 'the profile file and nothing else');
  assert.equal(commit.message, `Publish from console: 1 change\n\n- Profile: edit\n\nConsole-Publish: ${published.publishId}`);
  assert.equal(commit.tree.get(profileFile), listText(edited), 'written as JSON.stringify(value, null, 2) with a final newline, text as text');
  assert.deepEqual(Object.keys(JSON.parse(commit.tree.get(profileFile))), Object.keys(profile), 'the keys in the order the site writes them');
  assert.deepEqual(w.db.drafts, []);
  assert.deepEqual(w.db.publishes[0].items.map((item) => `${item.kind}:${item.key} ${item.change}`), ['profile:profile edit']);
  // Nothing left to publish, a change made on main meanwhile, and a draft the rules refuse.
  const same = await w.publish([w.draftProfile(edited, edited)]);
  assert.deepEqual([same.status, same.body.error, same.body.keys], [409, 'no_changes', ['profile:profile']]);
  w.db.drafts.length = 0;
  w.github.addCommit('Reword the welcome (#44)', { [profileFile]: listText({ ...edited, welcome: { ...edited.welcome, en: 'Hello again.' } }) });
  const conflict = await w.publish([w.draftProfile({ ...edited, motto: 'Mine.' }, edited)]);
  assert.deepEqual([conflict.status, conflict.body.error, conflict.body.keys], [409, 'conflict', ['profile:profile']]);
  w.db.drafts.length = 0;
  const current = w.mainFile(profileFile);
  for (const refused of [
    { ...current, welcome: { zh: current.welcome.zh, en: '' } },
    { ...current, intro: { zh: ['一', '二', '三', '四'], en: current.intro.en } },
    { ...current, experience: Array.from({ length: 7 }, () => current.experience[0]) },
    { ...current, birth: '2001-13' },
    { ...current, experience: [{ ...current.experience[0], end: '2020-01' }] },
  ]) {
    const answer = await w.publish([w.draftProfile(refused, current)]);
    assert.deepEqual([answer.status, answer.body.error, answer.body.keys], [422, 'invalid_content', ['profile:profile']]);
    w.db.drafts.length = 0;
  }
  assert.equal(w.consoleCommits().length, 1, 'only the first publish committed');
});

test('a new avatar goes into the same commit as the profile, from the uploads, and never over a file that is there', async () => {
  const w = world();
  const jpg = jpeg(400, 400, 1200);
  const page = webp(400, 400, { length: 800 });
  const avatar = { jpg: w.uploadAvatar(jpg), webp: w.uploadAvatar(page, 'webp'), size: 400 };
  const published = await w.publish([w.draftProfile({ ...profile, avatar })]);
  assert.equal(published.status, 200, published.text);
  const commit = w.github.head();
  assert.deepEqual(commit.paths, [profileFile, `public${avatar.jpg}`, `public${avatar.webp}`], 'the profile and the two new files, nothing else');
  assert.ok(Buffer.from(commit.tree.get(`public${avatar.jpg}`)).equals(jpg) && Buffer.from(commit.tree.get(`public${avatar.webp}`)).equals(page), 'each file exactly as uploaded');
  assert.deepEqual(w.mainFile(profileFile).avatar, avatar, 'no AVIF once the avatar is new');
  for (const old of ['jpg', 'webp', 'avif']) assert.ok(Buffer.from(commit.tree.get(`public/images/avatar.${old}`)).equals(oldAvatar[old]), `avatar.${old} is left as it was`);
  assert.equal(w.db.uploads.size, 0, 'the uploads leave the bucket once they are on main');
  // Made in Safari: a JPEG only, which the page then uses too.
  const safari = jpeg(400, 400, 1300);
  const second = await w.publish([w.draftProfile({ ...profile, avatar: { jpg: w.uploadAvatar(safari), size: 400 } }, w.mainFile(profileFile))]);
  assert.equal(second.status, 200, second.text);
  assert.deepEqual(w.github.head().paths, [profileFile, `public/images/${avatarName(safari)}`]);
  // A name main has already is used as it is, never written again, whatever the bucket holds under it.
  const taken = avatarName(jpg);
  w.db.uploads.set(`avatars/${taken}`, { bytes: jpeg(400, 400, 1500), type: 'image/jpeg' });
  const again = await w.publish([w.draftProfile({ ...profile, avatar: { jpg: `/images/${taken}`, size: 400 } }, w.mainFile(profileFile))]);
  assert.equal(again.status, 200, again.text);
  assert.deepEqual(w.github.head().paths, [profileFile], 'no image written: the file on main stays as it was');
  assert.ok(Buffer.from(w.github.head().tree.get(`public/images/${taken}`)).equals(jpg));
  assert.ok(w.consoleCommits().every((item) => item.paths.every((path) => !/^public\/images\/avatar\.(?:jpg|webp|avif)$/.test(path))), 'no console commit touches avatar.jpg, .webp or .avif');
});

test('an avatar is checked from its own bytes and as a whole set: size, type, name, hash, both formats and the old files', async () => {
  const good = jpeg(400, 400, 900);
  const goodWebp = webp(400, 400, { length: 600 });
  const cases = {
    'a picture of another size': [(w) => ({ jpg: w.uploadAvatar(jpeg(401, 400, 900)), size: 400 }), 'avatar_shape'],
    'a picture four times as large': [(w) => ({ jpg: w.uploadAvatar(jpeg(800, 800, 900)), webp: w.uploadAvatar(goodWebp, 'webp'), size: 400 }), 'avatar_shape'],
    'a WebP of another size': [(w) => ({ jpg: w.uploadAvatar(good), webp: w.uploadAvatar(webp(400, 300, { length: 600 }), 'webp'), size: 400 }), 'avatar_shape'],
    'a file that is not really an image': [(w) => ({ jpg: w.uploadAvatar(Buffer.from('<svg onload="alert(1)"></svg>'.padEnd(90, ' '))), size: 400 }), 'avatar_type'],
    'a JPEG named as a WebP': [(w) => ({ jpg: w.uploadAvatar(good), webp: w.uploadAvatar(jpeg(400, 400, 700), 'webp'), size: 400 }), 'avatar_type'],
    'a JPEG cut short': [(w) => ({ jpg: w.uploadAvatar(jpeg(400, 400, 900).subarray(0, 400)), size: 400 }), 'avatar_type'],
    'a WebP cut short': [(w) => ({ jpg: w.uploadAvatar(good), webp: w.uploadAvatar(webp(400, 400, { length: 600 }).subarray(0, 300), 'webp'), size: 400 }), 'avatar_type'],
    'a file over 500 KB': [(w) => ({ jpg: w.uploadAvatar(jpeg(400, 400, 512001)), size: 400 }), 'avatar_size'],
    'a name that is not its hash': [(w) => ({ jpg: w.uploadAvatar(good, 'jpg', `avatar-${'0'.repeat(12)}.jpg`), size: 400 }), 'avatar_hash'],
    'the upload missing': [() => ({ jpg: `/images/${avatarName(good)}`, size: 400 }), 'avatar_missing'],
    'one of the two formats missing': [(w) => ({ jpg: w.uploadAvatar(good), webp: `/images/${avatarName(goodWebp, 'webp')}`, size: 400 }), 'avatar_missing'],
    'a name the console does not give': [(w) => { w.uploadAvatar(good, 'jpg', 'avatar-new.jpg'); return { jpg: '/images/avatar-new.jpg', size: 400 }; }, 'avatar_path'],
    'a file in another folder': [() => ({ jpg: `/images/posts/${avatarName(good)}`, size: 400 }), 'avatar_path'],
    'avatar.jpg replaced, the WebP alone new': [(w) => ({ jpg: '/images/avatar.jpg', webp: w.uploadAvatar(goodWebp, 'webp'), size: 400 }), 'avatar_set'],
    'the old AVIF kept with a new JPEG': [(w) => ({ jpg: w.uploadAvatar(good), avif: '/images/avatar.avif', size: 400 }), 'avatar_set'],
    'the old WebP kept with a new JPEG': [(w) => ({ jpg: w.uploadAvatar(good), webp: '/images/avatar.webp', size: 400 }), 'avatar_set'],
    'another size written down': [(w) => ({ jpg: w.uploadAvatar(good), size: 800 }), 'avatar_set'],
  };
  for (const [label, [make, problem]] of Object.entries(cases)) {
    const w = world();
    const answer = await w.publish([w.draftProfile({ ...profile, avatar: make(w) })]);
    assert.deepEqual([answer.status, answer.body.error, answer.body.keys, answer.body.detail], [422, 'invalid_content', ['profile:profile'], problem], label);
    assert.equal(w.consoleCommits().length, 0, `${label}: nothing committed`);
    assert.equal(w.github.state.requests.filter((request) => /graphql/.test(request)).length >= 1, true);
  }
  // The function checks the files as the build reads them.
  for (const bytes of [jpeg(400, 400), webp(400, 400), webp(400, 400, { kind: 'VP8 ' }), webp(400, 400, { kind: 'VP8L' })]) {
    assert.deepEqual(coverSize(new Uint8Array(bytes)), buildSize(bytes));
  }
  assert.equal(await checkAvatar(avatarName(good), new Uint8Array(good)), null);
  assert.equal(await checkAvatar(avatarName(goodWebp, 'webp'), new Uint8Array(goodWebp)), null);
  assert.deepEqual([avatarRule.side, avatarRule.maxBytes, avatarRule.folder], [400, 512000, 'public/images']);
});

test('undo of an avatar change puts the old avatar back and leaves the new files; it is refused once an old file has gone', async () => {
  const w = world();
  const jpg = jpeg(400, 400, 1000);
  const page = webp(400, 400, { length: 650 });
  const avatar = { jpg: w.uploadAvatar(jpg), webp: w.uploadAvatar(page, 'webp'), size: 400 };
  const published = await w.publish([w.draftProfile({ ...profile, welcome: { ...profile.welcome, zh: '你好，新头像。' }, avatar })]);
  assert.equal(published.status, 200, published.text);
  const undone = await w.call({ action: 'undo', publishId: published.publishId });
  assert.equal(undone.status, 200, undone.text);
  assert.deepEqual(w.github.head().paths, [profileFile], 'the undo changes the profile file only');
  assert.match(w.github.head().message, /^Undo console publish: 1 change\n\n- Profile: edit\n\nConsole-Undo: /);
  assert.deepEqual(w.mainFile(profileFile), profile, 'the old avatar, AVIF included, and the old text are back');
  assert.ok([avatar.jpg, avatar.webp].every((path) => w.github.head().tree.has(`public${path}`)), 'the new files stay: the console never removes a file');
  const back = w.db.drafts.filter((item) => item.kind === 'profile');
  assert.equal(back.length, 1, 'the change is a draft again');
  // Published again, it uses the files main has now: nothing is uploaded, nothing written but the profile.
  const again = await w.publish(back);
  assert.equal(again.status, 200, again.text);
  assert.deepEqual(w.github.head().paths, [profileFile]);
  assert.deepEqual(w.mainFile(profileFile).avatar, avatar);
  // Someone removes the old AVIF from main meanwhile: undoing the second publish would name a file that is not there.
  w.github.addCommit('Remove the AVIF (#45)', { 'public/images/avatar.avif': null });
  const refused = await w.call({ action: 'undo', publishId: again.publishId });
  assert.deepEqual([refused.status, refused.body.error, refused.body.keys, refused.body.detail], [409, 'undo_conflict', ['profile:profile'], 'avatar_missing']);
  // A text-only change never needs the avatar's files.
  const text = await w.publish([w.draftProfile({ ...w.mainFile(profileFile), motto: 'Only the motto.' }, w.mainFile(profileFile))]);
  assert.equal(text.status, 200, text.text);
  w.github.addCommit('Remove the old JPEG too (#46)', { 'public/images/avatar.jpg': null });
  assert.equal((await w.call({ action: 'undo', publishId: text.publishId })).status, 200, 'the avatar is the same before and after');
  // The profile changed on main after a publish (a merged pull request, say): undoing it would undo that too.
  w.db.drafts.length = 0;
  const later = await w.publish([w.draftProfile({ ...w.mainFile(profileFile), motto: 'Later.' }, w.mainFile(profileFile))]);
  assert.equal(later.status, 200, later.text);
  w.github.addCommit('Reword the welcome (#48)', { [profileFile]: listText({ ...w.mainFile(profileFile), welcome: { ...profile.welcome, en: 'Hello, reworded.' } }) });
  const moved = await w.call({ action: 'undo', publishId: later.publishId });
  assert.deepEqual([moved.status, moved.body.error, moved.body.keys], [409, 'undo_conflict', ['profile:profile']]);
  assert.equal(w.mainFile(profileFile).welcome.en, 'Hello, reworded.', 'the change made elsewhere stays');
});

test('one publish may mix List100, videos, facts and the profile, and an unanswered one is settled from main', async () => {
  const w = world();
  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  const coverBytes = webp(1280, 720, { length: 900 });
  const video = w.draftOf('video', { ...videos[0], cover: w.upload(coverName('Vid000000A1', coverBytes), coverBytes) }, videos[0]);
  const fact = w.draftOf('fact', { id: 3, date: '2026-12-24', zh: { topic: '天文', title: '第三条', body: '正文。' }, en: { topic: 'Space', title: 'The third fact', body: 'Body.' } });
  const avatarBytes = jpeg(400, 400, 1100);
  const about = w.draftProfile({ ...profile, avatar: { jpg: w.uploadAvatar(avatarBytes), size: 400 } });
  w.github.state.downAfterCommit = true;
  const unanswered = await w.publish([about, fact, goal, video]);
  assert.deepEqual([unanswered.body.error, w.db.publishes[0].status], ['outcome_unknown', 'unknown'], 'committed, the answer lost');
  assert.equal(w.db.uploads.size, 2, 'the uploads stay while the outcome is not known');
  w.github.state.down = false;
  const settled = await w.call({ action: 'settle', publishId: unanswered.publishId });
  assert.equal(settled.body.publish.status, 'committed');
  const commit = w.github.head();
  assert.deepEqual(commit.paths, [list, videosFile, factsFile, profileFile, `public${w.mainFile(videosFile)[0].cover}`, `public/images/${avatarName(avatarBytes)}`], 'one commit, four data files, the cover and the avatar');
  assert.equal(commit.message, `Publish from console: 4 changes\n\n- List100 #2: status todo → doing\n- Video Vid000000A1: edit\n- Fact #3: add\n- Profile: edit\n\nConsole-Publish: ${unanswered.publishId}`);
  assert.equal(w.db.uploads.size, 0, 'and leave once the commit is recorded');
  const undone = await w.call({ action: 'undo', publishId: unanswered.publishId });
  assert.equal(undone.status, 200, undone.text);
  assert.deepEqual([w.mainList(), w.mainFile(videosFile), w.mainFile(factsFile), w.mainFile(profileFile)], [goals, videos, facts, profile], 'everything back as it was, in one commit');
  assert.deepEqual(w.db.drafts.map((item) => `${item.kind}:${item.item_key}`).sort(), ['fact:3', 'list100:2', 'profile:profile', 'video:Vid000000A1']);
});

test('the profile needs its file on main and the allowlist: a narrower one, or no profile.json, stops before any commit', async () => {
  const narrow = world({ allowedPaths: [list, videosFile, factsFile] });
  const answer = await narrow.publish([narrow.draftProfile({ ...profile, motto: 'Changed.' })]);
  assert.deepEqual([answer.status, answer.body.error], [422, 'path_not_allowed']);
  assert.deepEqual(narrow.github.state.requests, [], 'GitHub is not asked for anything');
  // A commit only ever changes profile.json: without one on main there is nothing to change, and nothing is added.
  const missing = world();
  missing.github.addCommit('Remove the profile (#47)', { [profileFile]: null });
  const refused = await missing.publish([missing.draftProfile({ ...profile, motto: 'Changed.' })]);
  assert.deepEqual([refused.status, refused.body.error], [409, 'main_invalid']);
  assert.equal(missing.consoleCommits().length, 0);
  // With the Phase 3 database, this function still publishes List100, videos and facts.
  const third = world({ phase: 3 });
  const published = await third.publish([third.draftOf('fact', { ...facts[0], en: { ...facts[0].en, title: 'Renamed' } }, facts[0])]);
  assert.equal(published.status, 200, published.text);
});

test('the function reads a cover\'s size as the build does, and checks covers by their bytes', async () => {
  const samples = [webp(1280, 720), webp(1280, 720, { kind: 'VP8 ' }), webp(1280, 720, { kind: 'VP8L' }), webp(640, 360), jpeg(1280, 720), jpeg(3840, 2160)];
  for (const bytes of samples) {
    assert.deepEqual(coverSize(new Uint8Array(bytes)), buildSize(bytes), 'the same width and height as scripts/image-size.mjs');
  }
  assert.equal(imageType(new Uint8Array(webp(16, 9))), 'webp');
  assert.equal(imageType(new Uint8Array(jpeg(16, 9))), 'jpg');
  assert.equal(imageType(new Uint8Array(Buffer.from('GIF89a'.padEnd(64, '\0')))), null, 'only WebP and JPEG');
  const bytes = webp(1280, 720);
  assert.equal(await checkCover(coverName('Vid000000A1', bytes), new Uint8Array(bytes)), null);
  assert.equal(coverRule.maxBytes, 512000, 'the build\'s limit: 500 × 1024 bytes');
});

test('the copies of the content rules, the function\'s and the console\'s, match the originals', () => {
  for (const file of ruleFiles) {
    for (const copy of copiesOf(file)) {
      assert.equal(readFileSync(copy, 'utf8'), copyText(file, readFileSync(file, 'utf8')), `${copy} differs from ${file}: run npm run sync:function-rules`);
    }
  }
});

test('the function publishes to this site\'s repository and answers only its origin, with no secret key', () => {
  assert.equal(functionRepository, repository);
  assert.equal(siteOrigin, site.url);
  const folder = 'supabase/functions';
  const sources = readdirSync(folder, { recursive: true }).filter((file) => file.endsWith('.ts')).map((file) => readFileSync(join(folder, file), 'utf8')).join('\n');
  assert.doesNotMatch(sources, /SUPABASE_SECRET_KEYS|SERVICE_ROLE|service_role|sb_secret_/, 'the function never reads a secret Supabase key');
});
