// Stand-ins for everything kosa-admin talks to: Supabase Auth, the database, Storage and the publish function (the
// real handler, on the console's database and GitHub stand-ins), the public site and GitHub's public API. The command
// line runs unchanged against them: its requests to https://kosatomoro.space, https://fixture.supabase.co and GitHub
// reach `route` (in-process, or through serve() and admin-route-fetch.mjs for an installed copy). Each sign-in is its
// own session, so signing one device out leaves another signed in, as Supabase does with scope=local.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { repository, site } from '../src/config.ts';
import { createHandler } from '../supabase/functions/console-publish/handler.ts';
import { createConsoleDatabase, createGitHubStandIn } from './console-stand-ins.mjs';

export const projectOrigin = 'https://fixture.supabase.co';
export const projectKey = 'sb_publishable_fixture';
export const callback = 'http://127.0.0.1:53682/callback';
export const profile = {
  tagline: { zh: '例子', en: 'Example' }, description: { zh: '简介', en: 'Description' },
  welcome: { zh: '欢迎', en: 'Welcome' }, intro: { zh: ['第一段'], en: ['First paragraph'] },
  motto: 'Fixture', personalLine: { zh: '一句话', en: 'One line' }, birth: '2001-01',
  experience: [], avatar: { jpg: '/images/avatar.jpg', size: 400 },
};

const response = (value, status = 200) => Response.json(value, { status });
const refused = (status, code) => response({ code: status, error_code: code, msg: code }, status);
const blocked = status => new Response('<html>blocked</html>', { status, headers: { 'content-type': 'text/html' } });
const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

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

/** What the stand-ins count, and the faults a test switches on. */
export function serviceState() {
  return { rotations: 0, revokes: 0, owner: false, publicReads: 0, redirect: false, revoked: false,
    refuseReadAfter: null, refuseReceipt: false, browser: 'callback', localFetch: globalThis.fetch };
}

/**
 * The pages the command line reads to tell that a publish is live, as small as its checks allow: the console page
 * with the live commit, List100 and Curiosities in both languages, and the images. `sitePages(github)` serves what
 * main holds now.
 */
export function sitePages(github) {
  return path => {
    const { oid, tree } = github.head();
    const json = file => JSON.parse(tree.get(file) ?? '[]');
    if (path === '/ideas/admin/index.html') return new Response(`<div class="console" data-commit="${oid}"></div>`);
    if (path.startsWith('/images/')) {
      const bytes = tree.get('public' + path);
      return bytes ? new Response(bytes) : new Response('', { status: 404 });
    }
    const lang = path.startsWith('/en/') ? 'en' : 'zh';
    const page = path.replace(/^\/en\//, '/');
    if (page === '/list-100/') {
      const rows = json('src/data/list100.json').filter(item => !item.hidden).map(item => `<li class="life-item" data-status="${item.status}">`
        + `<h2>${escape(item.title[lang])}</h2>` + (item.description ? `<p>${escape(item.description[lang])}</p>` : '')
        + (item.completed ? `<time datetime="${item.completed}">${item.completed}</time>` : '')
        + (item.post ? `<a href="${lang === 'en' ? '/en' : ''}/blog/${item.post}/">post</a>` : '') + '</li>');
      return new Response('<ol>' + rows.join('') + '</ol>');
    }
    if (page === '/curiosities/') {
      const videos = json('src/data/videos.json').filter(item => !item.hidden).map(item => `<li class="video-card">`
        + `<div class="video-media" data-embed="https://www.youtube-nocookie.com/embed/${item.youtube}?autoplay=1"><img src="${item.cover}" alt="">`
        + `<time class="video-duration" datetime="PT1M"><span class="visually-hidden">x</span>${item.duration}</time></div>`
        + `<span class="curiosity-topic">${escape(item[lang].tag)}</span><time datetime="${item.date}">${item.date}</time>`
        + `<h3>${escape(item[lang].title)}</h3></li>`);
      const facts = json('src/data/curiosities.json').filter(item => !item.hidden).map(item => `<li class="curiosity-item">`
        + `<span class="curiosity-topic">${escape(item[lang].topic)}</span><time datetime="${item.date}">${item.date}</time>`
        + `<h3>${escape(item[lang].title)}</h3>` + item[lang].body.split(/\n{2,}/).map(part => `<p>${escape(part)}</p>`).join('') + '</li>');
      return new Response('<ul>' + videos.join('') + '</ul><ol>' + facts.join('') + '</ol>');
    }
    return new Response('', { status: 404 });
  };
}

/**
 * Supabase (Auth, database, Storage, the publish function), the site and GitHub's public reads. `pages(path)` answers
 * for the site; GitHub's runs list is empty, so a publish is taken as live from the site alone.
 */
export function createAdminService(state, { pages } = {}) {
  const { github, appId, privateKey } = githubFixture();
  const db = createConsoleDatabase();
  const ideas = new Map();
  const sessions = new Map();
  const tokens = new Map();
  const config = {
    SUPABASE_URL: projectOrigin, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: projectKey }),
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
  const issue = (session, expires) => {
    const access = randomUUID();
    tokens.set(access, session);
    state.access = access;
    return response({ access_token: access, refresh_token: session.refresh, provider_token: 'discard-me', expires_in: expires });
  };
  const sessionOf = headers => {
    const session = tokens.get(headers.get('authorization')?.slice('Bearer '.length));
    return session && !session.revoked ? session : null;
  };
  const site_ = pages ?? (() => new Response('', { status: 404 }));

  async function route(url, init = {}) {
    if (url.origin === site.url) {
      // The console's page names the project to sign in with (read at sign-in) and the commit that is live (read while
      // following a publish), as the real one does once built with the project's settings.
      if (url.pathname === '/ideas/admin/index.html') {
        const page = await site_(url.pathname);
        const commit = page.ok ? (await page.text()).match(/\sdata-commit="([0-9a-f]{40})"/)?.[1] : undefined;
        return new Response(`<div class="console" data-ideas-editor data-url="${projectOrigin}" data-key="${projectKey}"`
          + (commit ? ` data-commit="${commit}"` : '') + '></div>');
      }
      return site_(url.pathname);
    }
    if (url.hostname === 'api.github.com') {
      if (url.pathname === `/repos/${repository}/releases`) return response(state.releases ?? []);
      if (url.pathname.includes('/compare/')) {
        return response({ status: 'ahead', merge_base_commit: { sha: url.pathname.split('/').at(-1).split('...')[0] } });
      }
      return response({ workflow_runs: [] });
    }
    if (url.hostname === 'raw.githubusercontent.com') {
      const [, , , sha, ...path] = url.pathname.split('/');
      assert.equal(sha, github.head().oid);
      return new Response(github.head().tree.get(path.join('/')));
    }
    assert.equal(url.origin, projectOrigin, 'a request to ' + url.origin);
    const path = url.pathname;
    const headers = new Headers(init.headers);
    if (path === '/auth/v1/authorize') {
      assert.equal(url.searchParams.get('provider'), 'github');
      assert.equal(url.searchParams.get('redirect_to'), callback);
      assert.equal(url.searchParams.get('code_challenge_method'), 's256');
      state.challenge = url.searchParams.get('code_challenge');
      state.code = randomUUID();
      const back = callback + '?code=' + state.code;
      // GitHub said yes; Supabase sends the browser back to the loopback address, which answers on this machine.
      if (state.browser === 'redirect') return new Response(null, { status: 302, headers: { location: back } });
      const result = await state.localFetch(back);
      assert.equal(result.status, 200);
      return response({});
    }
    assert.equal(headers.get('apikey'), projectKey);
    const upload = path.startsWith('/storage/v1/') && init.method === 'POST';
    const body = init.body && !upload ? JSON.parse(Buffer.from(init.body).toString('utf8')) : {};
    if (path === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') !== 'refresh_token') {
        assert.equal(body.auth_code, state.code);
        assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), state.challenge);
        state.code = null;
        const session = { id: randomUUID(), refresh: randomUUID(), previous: null, revoked: false };
        sessions.set(session.id, session);
        return issue(session, state.lifetime ?? 90);
      }
      const failure = state.refreshFailure;
      state.refreshFailure = null;
      if (failure === 429) return response({ code: 429, error_code: 'over_request_rate_limit' }, 429);
      if (failure === 'firewall') return blocked(403);
      if (failure === 'used') return refused(400, 'refresh_token_already_used');
      const session = [...sessions.values()].find(item => !item.revoked
        && (item.refresh === body.refresh_token || item.previous === body.refresh_token));
      if (!session) return refused(400, 'refresh_token_already_used');
      // Supabase Auth gives the current token again to the holder of the one just before it: a client that never saved
      // the answer (tokens/service.go).
      if (body.refresh_token === session.refresh) {
        session.previous = session.refresh;
        session.refresh = randomUUID();
        state.rotations++;
      }
      // A gateway's 502 after the server rotated.
      if (failure === 'answer lost') return response({}, 502);
      return issue(session, state.lifetime ?? 3600);
    }
    if (path === '/rest/v1/ideas') {
      if (!url.searchParams.has('id')) return response([...ideas.values()]);
      const item = ideas.get(url.searchParams.get('id').slice(3));
      if (!headers.has('authorization')) state.publicReads++;
      return response(item && (item.published_at || headers.has('authorization')) ? [item] : []);
    }
    const session = sessionOf(headers);
    if (path === '/auth/v1/user' && !session && tokens.has(headers.get('authorization')?.slice('Bearer '.length))) {
      return refused(403, 'session_not_found');
    }
    assert.ok(session, 'an issued token on ' + path);
    if (path === '/auth/v1/logout') {
      assert.equal(url.searchParams.get('scope'), 'local');
      if (state.logoutFailure) return refused(state.logoutFailure, 'session_not_found');
      session.revoked = true;
      state.revokes++;
      return new Response(null, { status: 204 });
    }
    if (path === '/auth/v1/user') {
      if (state.redirect) return Response.redirect(projectOrigin + '/forbidden');
      if (state.userFailure === 'firewall') return blocked(403);
      if (state.revoked) return refused(403, 'session_not_found');
      return response({ id: 'owner' });
    }
    if (path === '/rest/v1/rpc/is_site_owner') return response(state.owner);
    if (path === '/functions/v1/console-publish') {
      assert.equal(headers.get('origin'), site.url);
      assert.ok(['status', 'article', 'publish', 'settle'].includes(body.action));
      const answer = await handler(new Request(url, { method: 'POST', headers, body: init.body }));
      if (body.action === 'publish' && state.dropAnswer) {
        state.dropAnswer = false;
        return response({}, 502);
      }
      if (body.action === 'publish' && answer.ok && body.publishId === state.refuseReadAfter) state.refuseReceipt = true;
      return answer;
    }
    if (path === '/rest/v1/console_publishes' && state.refuseReceipt) {
      state.refuseReceipt = false;
      return refused(401, 'session_expired');
    }
    if (path.startsWith('/storage/v1/')) {
      const result = db.storage(init.method ?? 'GET', path, { owner: true, type: headers.get('content-type'),
        body: upload ? Buffer.from(init.body) : body });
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
  return { route, github, db, ideas, sessions };
}

/**
 * The stand-ins over HTTP, for an installed copy whose fetch admin-route-fetch.mjs sends here, naming the real host in
 * x-kosa-test-host. Answers with status 599 and the assertion's text when a stand-in refuses a request.
 */
export async function serve(route) {
  const server = createServer(async (request, reply) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const host = request.headers['x-kosa-test-host'];
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !['host', 'x-kosa-test-host', 'connection', 'content-length'].includes(name)));
    let answer;
    try {
      answer = await route(new URL(request.url, 'https://' + host), {
        method: request.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
    } catch (error) {
      answer = response({ fixture: error.message }, 599);
    }
    const out = Object.fromEntries([...answer.headers].filter(([name]) => !['content-encoding', 'transfer-encoding', 'content-length'].includes(name)));
    reply.writeHead(answer.status, out).end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: 'http://127.0.0.1:' + server.address().port };
}

/**
 * macOS: a keychain for the test's own home folder, made its default keychain, which is where the command line keeps
 * the session; made with `security` under that home, so the real search list and default keychain stay as they are.
 * `unchanged()` says whether they did.
 */
export function throwawayKeychain(home) {
  mkdirSync(join(home, 'Library', 'Preferences'), { recursive: true });
  mkdirSync(join(home, 'Library', 'Keychains'), { recursive: true });
  // Not named login: macOS 26 takes a keychain of that name for the user's own, with the user's own password.
  const named = join(home, 'Library', 'Keychains', 'fixture.keychain');
  const file = named + '-db';
  const security = (...args) => execFileSync('/usr/bin/security', args, { env: { HOME: home }, stdio: 'pipe' });
  const searched = () => execFileSync('/usr/bin/security', ['list-keychains'], { encoding: 'utf8' })
    + execFileSync('/usr/bin/security', ['default-keychain'], { encoding: 'utf8' });
  const before = searched();
  // macOS stores a keychain named x.keychain as x.keychain-db, the login keychain's own name; an older one may not.
  security('create-keychain', '-p', 'fixture', named);
  if (!existsSync(file) && existsSync(named)) renameSync(named, file);
  security('unlock-keychain', '-p', 'fixture', file);
  security('set-keychain-settings', file);
  // The default keychain of the test's home, which is where the command line keeps the session.
  security('default-keychain', '-s', file);
  return { file, unchanged: () => searched() === before };
}

/**
 * macOS: the attributes (never the secret) of the kosa-admin item in the real keychains, or 'absent', read before and
 * after a test to show it wrote nothing there. Its modification time is among them, so a rewrite shows too.
 */
export function realKeychainItem() {
  try {
    return execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'space.kosatomoro.kosa-admin', '-a', 'owner-session'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (error) {
    if (error.status === 44) return 'absent';
    throw error;
  }
}
