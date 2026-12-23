// The console's publish function (supabase/functions/console-publish), run in Node against local stand-ins for
// Supabase and GitHub (tests/console-stand-ins.mjs): who may call it, what it says before the owner's setup, and
// publishing, undoing and running checks again, with the refusals along the way. The App's key is made here for each
// run and never written anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHandler } from '../supabase/functions/console-publish/handler.ts';
import { repository as functionRepository, siteOrigin } from '../supabase/functions/console-publish/config.ts';
import { repository, site } from '../src/config.ts';
import { createConsoleDatabase, createGitHubStandIn } from './console-stand-ins.mjs';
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

function world({ env = {}, allowedPaths } = {}) {
  const db = createConsoleDatabase();
  // failing: database functions that fail once each time they are listed, as if Supabase did not answer.
  const supabase = { migration: true, down: false, requests: [], failing: [] };
  const github = createGitHubStandIn({
    repository, appId, publicKey,
    files: {
      [list]: listText(goals),
      'src/content/blog/first-post.md': '---\ntitle: "First"\ndescription: "First"\ndate: "2026-01-01"\ncategory: 技术\ntags: []\ndraft: false\n---\n\nText\n',
      'src/content/blog/unpublished-post.md': '---\ntitle: "Later"\ndescription: "Later"\ndate: "2026-01-01"\ncategory: 技术\ntags: []\ndraft: true\n---\n\nText\n',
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
  const publish = (drafts, publishId = crypto.randomUUID()) =>
    call({ action: 'publish', publishId, drafts: drafts.map((item) => ({ id: item.id, revision: item.revision })) }).then((answer) => ({ ...answer, publishId }));
  const mainList = () => JSON.parse(github.head().tree.get(list));
  const consoleCommits = () => github.commits.filter((commit) => commit.author === 'console-app[bot]');
  return { db, github, supabase, call, logs, draft, publish, mainList, consoleCommits, handler };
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
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: false, ready: false, problem: 'not_configured', missing: ['app_id', 'private_key'] });
  const goal = w.draft({ ...goals[1], status: 'doing' }, goals[1]);
  const refused = await w.publish([goal]);
  assert.deepEqual([refused.status, refused.body], [503, { ok: false, error: 'not_configured' }]);
  assert.equal(w.db.publishes.length, 0);

  w = world();
  w.supabase.migration = false;
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: true, ready: false, problem: 'not_set_up' }, 'the migration has not run');
  assert.equal((await w.call({ action: 'status' }, { token: 'stranger-token' })).body.error, 'not_owner', 'that is the owner\'s to know');

  w = world();
  w.github.state.installed = false;
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: true, ready: false, problem: 'not_installed' });
  w = world({ env: { CONSOLE_GITHUB_PRIVATE_KEY: 'not a private key' } });
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: true, ready: false, problem: 'key_invalid' });
  w = world({ env: { CONSOLE_GITHUB_APP_ID: '999999' } });
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: true, ready: false, problem: 'app_refused' }, 'a JWT for another App');
  w = world();
  w.github.state.down = true;
  assert.deepEqual((await w.call({ action: 'status' })).body, { ok: true, configured: true, ready: false, problem: 'github_unavailable' });
});

test('status reads every goal on main, hidden ones included, and whether the App may bypass the ruleset', async () => {
  for (const pasted of [privateKey, privateKey.replace(/\n/g, '\\n'), privateKey.replace(/\n/g, ' '), privateKey.replace(/\n/g, '')]) {
    const w = world({ env: { CONSOLE_GITHUB_PRIVATE_KEY: pasted } });
    const answer = await w.call({ action: 'status' });
    assert.deepEqual(answer.body, { ok: true, configured: true, ready: true, head: w.github.head().oid, bypass: 'always', list100: goals }, 'a key pasted with or without its line breaks');
    assert.deepEqual(w.github.state.tokensIssued, [{ contents: 'read' }], 'status asks for read access only');
  }
  const w = world();
  w.github.state.bypass = 'never';
  assert.equal((await w.call({ action: 'status' })).body.bypass, 'never');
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

  // No commit was made (the request never reached GitHub): main's history after the base shows it, so it is known.
  const none = world();
  const other = none.draft({ ...goals[1], status: 'doing' }, goals[1]);
  Object.assign(none.github.state, { dropCommit: true, downAfterCommit: true });
  const dropped = await none.publish([other]);
  assert.deepEqual([dropped.status, dropped.body.error, none.db.publishes[0].status], [502, 'outcome_unknown', 'unknown']);
  none.github.state.down = false;
  const known = await none.call({ action: 'settle', publishId: dropped.publishId });
  assert.deepEqual([known.body.publish.status, known.body.publish.reason], ['failed', 'unanswered']);
  assert.equal(none.db.drafts.length, 1, 'the draft stays');
  assert.equal(none.consoleCommits().length, 0);
  // The same request again publishes it, once.
  const retried = await none.publish([other], dropped.publishId);
  assert.deepEqual([retried.status, retried.body.publish.status], [200, 'committed']);
  assert.equal(none.consoleCommits().length, 1);

  // Dropped, but GitHub answers the check: nothing was committed, and that is known at once.
  const quick = world();
  const third = quick.draft({ ...goals[1], status: 'doing' }, goals[1]);
  quick.github.state.dropCommit = true;
  const refused = await quick.publish([third]);
  assert.deepEqual([refused.status, refused.body, quick.db.publishes[0].status], [502, { ok: false, error: 'github_unavailable' }, 'failed']);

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
      assert.deepEqual([settled.body.publish.status, settled.body.publish.reason], ['committed', 'unanswered']);
      assert.equal(w.consoleCommits().length, before, 'nothing was undone');
      const again = await w.call({ action: 'undo', publishId: published.publishId });
      assert.deepEqual([again.status, again.body.publish.status], [200, 'reverted'], 'and it can be undone after all');
    }
  }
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
