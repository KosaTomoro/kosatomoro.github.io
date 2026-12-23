// Drive the site's browser scripts in headless Chrome.
//
// First the scripts every visitor runs: the theme and shortcut setting of a page restored
// from the back/forward cache, the search Retry button, the copy buttons on an article, and
// the video covers on the Curiosities page.
// Then the Ideas pages, against a local stand-in for Supabase.
//
// The real service sits behind GitHub, so the stand-in plays both parts: /authorize sends
// the browser straight back the way GitHub and Supabase would, /token checks the PKCE
// verifier, and the REST endpoints keep a small in-memory table of ideas. The public
// timeline only reads: a failed read, and a database without the English column yet. The
// editor is where the author signs in: the path from "Sign in with GitHub" to the owner
// panel, reopening it while signed in, sign-out, a sign-in cancelled on GitHub or failing
// at the code exchange, an account without editing access, a failed load, and saving,
// switching and deleting drafts, with the question asked before unsaved text is dropped.
// Pages restored from the back/forward cache are checked where Chrome restores them.
// Whether the real Supabase project allows the production addresses is checked by
// check-ideas-auth.mjs.
//
// Uses an isolated copy of the project, like test-content.mjs, and no extra packages:
// Chrome is driven over the DevTools protocol with Node's built-in WebSocket.
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, extname, normalize, delimiter, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { linkNodeModules } from './link-node-modules.mjs';

const chrome = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ...['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
    .flatMap((name) => (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, name))),
].find((path) => path && existsSync(path));
if (!chrome) {
  if (process.env.CI) throw new Error('The browser test needs Chrome or Chromium in CI; set CHROME_PATH.');
  console.log('Browser test skipped: no Chrome or Chromium found (set CHROME_PATH to run it).');
  process.exit(0);
}

const readBody = (request) => new Promise((done) => {
  let data = '';
  request.on('data', (chunk) => { data += chunk; });
  request.on('end', () => done(data));
});
const listen = (server) => new Promise((done) => {
  server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}`));
});
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// --- Stand-in for Supabase -------------------------------------------------------------
const requests = [];
// stay: show a page on /authorize instead of redirecting, like GitHub waiting for the user.
// failTokens counts error responses for the next code exchanges.
const auth = { owner: true, cancel: false, stay: false, challenge: '', failTokens: 0 };
// english: false is a database the English migration has not reached, where PostgREST
// rejects body_en as an undefined column. The failure queues answer the next reads of
// published ideas and of drafts with an error.
const database = { english: true };
const readFailures = { published: [], drafts: [] };
const ideas = [];
const code = 'test-auth-code';
const user = {
  id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated',
  email: 'author@example.com', app_metadata: { provider: 'github' }, user_metadata: {},
  created_at: '2026-01-01T00:00:00Z',
};
const base64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function session() {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: user.id, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600, session_id: 'test' };
  return {
    access_token: `${base64({ alg: 'HS256', typ: 'JWT' })}.${base64(claims)}.signature`,
    token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'test-refresh-token', user,
  };
}

// The ideas table as PostgREST serves it: the published timeline or the owner's drafts. A
// later page of the timeline continues after the last idea it showed, with the `or` filter
// ideas-timeline.ts writes; anything else there is answered as a bad request.
const newestPublished = (a, b) => b.published_at.localeCompare(a.published_at) || b.id.localeCompare(a.id);
function selectIdeas(params) {
  const columns = params.get('select').split(',');
  const published = params.get('published_at') === 'not.is.null';
  const newest = published ? newestPublished : (a, b) => b.updated_at.localeCompare(a.updated_at);
  let rows = ideas.filter((idea) => !idea.deleted_at && (idea.published_at !== null) === published);
  if (params.has('or')) {
    const after = params.get('or').match(/^\(published_at\.lt\.([^,()]+),and\(published_at\.eq\.\1,id\.lt\.([^,()]+)\)\)$/);
    if (!after) return null;
    const [, at, id] = after;
    rows = rows.filter((idea) => idea.published_at < at || (idea.published_at === at && idea.id < id));
  }
  return rows.sort(newest).slice(0, Number(params.get('limit') ?? Infinity))
    .map((idea) => Object.fromEntries(columns.map((column) => [column, idea[column]])));
}

// Mirrors write_idea in supabase/migrations: a new id inserts, a matching revision of a
// draft updates, anything else is a conflict. A call without p_body_en clears the English
// version, as the deployed function does.
function writeIdea({ p_id, p_body, p_publish, p_revision, p_body_en }) {
  let idea = ideas.find((item) => item.id === p_id);
  if (p_revision === null ? idea : !idea || idea.revision !== p_revision || idea.published_at) return null;
  if (!idea) ideas.push(idea = { id: p_id, revision: 0, deleted_at: null });
  const now = new Date().toISOString();
  return Object.assign(idea, {
    body: p_body, body_en: p_body_en ?? null, revision: idea.revision + 1, updated_at: now, published_at: p_publish ? now : null,
  });
}

const supabase = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const body = await readBody(request);
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] ?? '*');
  if (request.method === 'OPTIONS') return response.writeHead(204).end();
  requests.push({
    method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body,
    apikey: request.headers.apikey, authorization: request.headers.authorization,
  });
  const json = (status, value) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  switch (url.pathname) {
    case '/auth/v1/authorize': {
      auth.challenge = url.searchParams.get('code_challenge') ?? '';
      if (auth.stay) return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Authorize</title><p>Authorize the Ideas editor</p>');
      const back = new URL(url.searchParams.get('redirect_to') ?? 'about:blank');
      if (auth.cancel) {
        back.searchParams.set('error', 'access_denied');
        back.searchParams.set('error_description', 'The user cancelled the sign-in');
      } else back.searchParams.set('code', code);
      return response.writeHead(302, { Location: back.href }).end();
    }
    case '/auth/v1/token': {
      const grant = JSON.parse(body || '{}');
      if (url.searchParams.get('grant_type') === 'pkce') {
        if (auth.failTokens > 0) {
          auth.failTokens -= 1;
          return json(400, { code: 400, error_code: 'flow_state_expired', msg: 'invalid flow state, flow state has expired' });
        }
        const challenge = createHash('sha256').update(grant.code_verifier ?? '').digest('base64url');
        if (grant.auth_code !== code || challenge !== auth.challenge) {
          return json(400, { code: 400, error_code: 'bad_code_verifier', msg: 'code challenge does not match previously saved code verifier' });
        }
      }
      return json(200, session());
    }
    case '/auth/v1/logout': return response.writeHead(204).end();
    case '/auth/v1/user': return json(200, user);
    case '/rest/v1/rpc/is_ideas_owner': return json(200, auth.owner);
    case '/rest/v1/rpc/write_idea': {
      const saved = writeIdea(JSON.parse(body));
      return saved ? json(200, saved) : json(409, { code: '40001', message: 'The draft changed or was published' });
    }
    // Mirrors delete_draft_idea: a draft is removed for good, a published idea is no longer a draft.
    case '/rest/v1/rpc/delete_draft_idea': {
      const { p_id } = JSON.parse(body);
      const index = ideas.findIndex((idea) => idea.id === p_id && !idea.deleted_at);
      if (index >= 0 && ideas[index].published_at) return json(409, { code: '40001', message: 'The idea is no longer a draft' });
      if (index >= 0) ideas.splice(index, 1);
      return response.writeHead(204).end();
    }
    case '/rest/v1/ideas': {
      const failure = readFailures[url.searchParams.get('published_at') === 'not.is.null' ? 'published' : 'drafts'].shift();
      if (failure) return json(...failure);
      if (!database.english && url.searchParams.get('select').split(',').includes('body_en')) {
        return json(400, { code: '42703', details: null, hint: null, message: 'column ideas.body_en does not exist' });
      }
      const rows = selectIdeas(url.searchParams);
      return rows ? json(200, rows) : json(400, { code: 'PGRST100', message: `Unexpected filter ${url.searchParams.get('or')}` });
    }
    default: return json(404, { message: `Unexpected request ${request.method} ${url.pathname}` });
  }
});
const supabaseUrl = await listen(supabase);

// --- Build an isolated copy against the stand-in ---------------------------------------
const root = resolve('.');
const work = mkdtempSync(join(tmpdir(), 'kosa-ideas-test-'));
const dist = join(work, 'dist');
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.xml': 'application/xml',
};
const pages = createServer((request, response) => {
  let file = normalize(join(dist, decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)));
  if (file !== dist && !file.startsWith(dist + sep)) return response.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) return response.writeHead(404, { 'Content-Type': types['.html'] }).end(readFileSync(join(dist, '404.html')));
  response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});

let browser;
let socket;
try {
  for (const file of ['src', 'public', 'package.json', 'astro.config.mjs', 'tsconfig.json']) cpSync(join(root, file), join(work, file), { recursive: true });
  // The packages, but not the checkout's Astro cache (see link-node-modules.mjs).
  linkNodeModules(root, work);
  // Fixture content only, so these checks never depend on the real posts or videos: one article with a code block
  // for the copy buttons, and two videos, with covers of their own, for the Curiosities players.
  for (const folder of ['blog', 'en']) {
    rmSync(join(work, 'src/content', folder), { recursive: true, force: true });
    mkdirSync(join(work, 'src/content', folder), { recursive: true });
  }
  const cover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const videos = ['browserVid1', 'browserVid2'].map((youtube, index) => {
    writeFileSync(join(work, `public/images/videos/${youtube}.png`), cover);
    return { youtube, date: `2026-02-0${index + 1}`, duration: '1:00', cover: `/images/videos/${youtube}.png`, zh: { tag: '夹具', title: `浏览器视频 ${index + 1}` }, en: { tag: 'Fixture', title: `Browser video ${index + 1}` } };
  });
  writeFileSync(join(work, 'src/data/videos.json'), `${JSON.stringify(videos, null, 2)}\n`);
  writeFileSync(join(work, 'src/content/blog/browser-fixture.md'), '---\ntitle: "Browser fixture"\ndescription: "Browser test fixture"\ndate: "2026-02-01"\ncategory: 技术\ntags: [fixture-tag]\ndraft: false\n---\n\n## Code\n\n```js\nconsole.log("copied");\n```\n');
  const build = spawnSync(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build'], {
    cwd: work, encoding: 'utf8',
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', PUBLIC_SUPABASE_URL: supabaseUrl, PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' },
  });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const site = await listen(pages);

  // --- Chrome over the DevTools protocol -----------------------------------------------
  browser = spawn(chrome, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(work, 'chrome-profile')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions',
    '--disable-background-networking', '--use-mock-keychain', '--password-store=basic',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const endpoint = await new Promise((done, fail) => {
    let log = '';
    const timer = setTimeout(() => fail(new Error(`Chrome did not start:\n${log}`)), 30_000);
    browser.stderr.on('data', (chunk) => {
      log += chunk;
      const match = log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timer); done(match[1]); }
    });
    browser.on('exit', (status) => { clearTimeout(timer); fail(new Error(`Chrome exited with ${status}:\n${log}`)); });
  });
  const targets = await (await fetch(`http://${new URL(endpoint).host}/json/list`)).json();
  socket = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('Could not connect to Chrome')); });
  let nextId = 0;
  const pending = new Map();
  const notCached = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Page.backForwardCacheNotUsed') {
      notCached.push(message.params.notRestoredExplanations.map((reason) => reason.reason).join(', '));
    }
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    if (message.error) call.fail(new Error(message.error.message));
    else call.done(message.result);
  };
  const send = (method, params = {}) => new Promise((done, fail) => {
    const id = ++nextId;
    pending.set(id, { done, fail });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  async function evaluate(expression) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  async function until(expression, label, timeout = 15_000) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      try {
        last = await evaluate(expression);
        if (last) return last;
      } catch (error) { last = error.message; } // The page may be between documents.
      await wait(100);
    }
    const page = await evaluate(`JSON.stringify({ url: location.href, main: document.querySelector('main')?.innerText.slice(0, 300) })`).catch((error) => error.message);
    throw new Error(`Timed out waiting for ${label}. Last value: ${JSON.stringify(last)}. Page: ${page}`);
  }
  // Waits until the new document has replaced the old one, so a check never reads the page being left.
  async function open(path) {
    await evaluate('window.leaving = true').catch(() => {});
    await send('Page.navigate', { url: site + path });
    await until('window.leaving !== true', `${path} to replace the previous page`);
  }
  const shown = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && !el.closest('[hidden]'); })()`;
  const text = (selector) => `document.querySelector(${JSON.stringify(selector)})?.textContent.trim()`;
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const type = (selector, value) => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const value = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
  const count = (path) => requests.filter((entry) => entry.path === path).length;
  const last = (path) => requests.findLast((entry) => entry.path === path);
  async function arrived(path, times, label) {
    const deadline = Date.now() + 5_000;
    while (count(path) < times) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
      await wait(50);
    }
  }
  // Records whether the next pageshow restores the page from the back/forward cache.
  const watchRestore = () => evaluate(`addEventListener('pageshow', (event) => { window.restoredFromCache = event.persisted; }), true`);
  const skipped = [];
  async function restoredFromCache(label) {
    if (await evaluate('window.restoredFromCache === true')) return true;
    skipped.push(`${label} (not restored from the back/forward cache${notCached.length ? `: ${notCached.at(-1)}` : ''})`);
    return false;
  }

  // --- Site scripts ----------------------------------------------------------------------
  const themeIs = (mode) => `document.documentElement.dataset.theme === '${mode}'
    && document.querySelector('meta[name="color-scheme"]').content === '${mode}'
    && getComputedStyle(document.documentElement).colorScheme === '${mode}'`;

  // A. The root opens in English and dark. A saved light theme survives reload and Back,
  //    and a restored page's toggles agree with the choices made on the page after it.
  const shortcutsPressed = `document.querySelector('.shortcut-toggle').getAttribute('aria-pressed')`;
  await open('/');
  await until(`!document.querySelector('.theme-toggle').hidden && ${shortcutsPressed} === 'true'`, 'the home page controls');
  assert.deepEqual(await evaluate(`[location.pathname, document.documentElement.lang, ${themeIs('dark')}, localStorage.getItem('theme')]`),
    ['/', 'en', true, null], 'the English home opens in dark mode without saving a preference');
  await watchRestore();
  await evaluate(`setTimeout(() => location.assign('/en/archive/')), true`);
  await until(`location.pathname === '/en/archive/' && document.readyState === 'complete'`, 'the archive');
  await click('.theme-toggle');
  await click('.shortcut-toggle');
  await until(`${themeIs('light')} && localStorage.getItem('theme') === 'light' && localStorage.getItem('shortcuts') === 'off'`, 'the light theme and no shortcuts after the toggles');
  await evaluate('window.leaving = true');
  await send('Page.reload');
  await until(`!window.leaving && document.readyState === 'complete'`, 'the reloaded archive');
  assert.ok(await evaluate(themeIs('light')), 'the reloaded page should use the saved light theme');
  await evaluate('history.back()');
  await until(`location.pathname === '/' && document.readyState === 'complete'`, 'the home page after going back');
  if (await restoredFromCache('the theme and shortcut setting of a page restored with Back')) {
    assert.ok(await evaluate(themeIs('light')), 'a restored page should follow the saved theme');
    assert.equal(await evaluate(`(() => { const toggle = document.querySelector('.theme-toggle'); return toggle.getAttribute('aria-label') === toggle.dataset.dark; })()`), true,
      'the restored toggle should offer the dark theme');
    assert.equal(await evaluate(shortcutsPressed), 'false', 'a restored page should follow the saved shortcut setting');
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true })), true`);
    await wait(300);
    assert.equal(await evaluate('location.pathname'), '/', 'a restored page should not run shortcuts that were switched off');
    await click('.theme-toggle');
    await until(`${themeIs('dark')} && localStorage.getItem('theme') === 'dark'`, 'the restored toggle switching to dark');
  }
  await evaluate(`localStorage.removeItem('theme'), localStorage.removeItem('shortcuts'), true`);

  // B. Search Retry keeps keyboard focus in the search form. This build has no Pagefind index, so every search fails.
  await open('/en/search/?q=essay');
  await until(`!!document.querySelector('#search-results button')`, 'the search Retry button');
  await evaluate(`(() => { const retry = document.querySelector('#search-results button'); retry.focus(); retry.click(); })()`);
  await until(`!!document.querySelector('#search-results button')`, 'the Retry button after the second failure');
  assert.equal(await evaluate(`document.activeElement === document.querySelector('#search-form button[type="submit"]')`), true,
    'Retry removes itself, so it should move focus to the search button instead of dropping it');

  // C. Clicking a copy button again restarts its confirmation instead of letting the first click's timer cut it short.
  await open('/blog/browser-fixture/');
  await until(`!!document.querySelector('.copy-code') && !!document.querySelector('.share-copy')`, 'the copy buttons');
  await evaluate(`Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: () => Promise.resolve() }), true`);
  const copyLabels = `[...document.querySelectorAll('.share-copy, .copy-code')].map((button) => button.textContent)`;
  const clickCopies = `document.querySelectorAll('.share-copy, .copy-code').forEach((button) => button.click())`;
  // Each button announces the copy in the role="status" element that follows it (the share
  // button) or closes its code block, and clears it with the label.
  const copyStatuses = `[document.querySelector('.share-copy').nextElementSibling, document.querySelector('.code-block > [role="status"]')].map((status) => status.textContent)`;
  const labels = await evaluate(copyLabels);
  assert.equal(labels.length, 2);
  assert.deepEqual(await evaluate(copyStatuses), ['', '']);
  await evaluate(clickCopies);
  const copied = await until(`(() => { const now = ${copyLabels}; return now.every((label, i) => label !== ${JSON.stringify(labels)}[i]) && now; })()`, 'the copy confirmations');
  const announced = await evaluate(copyStatuses);
  assert.ok(announced.every(Boolean), 'both copies should be announced');
  await wait(1_500);
  await evaluate(clickCopies);
  await wait(1_300); // 2.8 seconds after the first click, 1.3 seconds after the second
  assert.deepEqual(await evaluate(copyLabels), copied, 'a second click should keep the confirmation for 2.4 seconds');
  assert.deepEqual(await evaluate(copyStatuses), announced, 'a second click should keep the announcement as long as the label');
  await until(`JSON.stringify(${copyLabels}) === ${JSON.stringify(JSON.stringify(labels))} && ${copyStatuses}.every((status) => status === '')`, 'the copy labels after the confirmation', 3_000);

  // D. A Curiosities cover plays its video in place: the player takes the cover's box and the focus, a key
  //    meant for the player is no site shortcut, and starting another video puts the first cover back. The
  //    players are pointed at about:blank here, so the test never contacts YouTube; tests/artifacts.test.mjs
  //    checks the real addresses. The copy holds two fixture videos of its own.
  await open('/curiosities/');
  await until(`document.readyState === 'complete'`, 'the Curiosities page');
  assert.equal(await evaluate(`document.querySelectorAll('.video-media').length`), 2, 'the Curiosities page should show the two fixture videos');
  {
    await until(`document.querySelectorAll('.video-cover:not([hidden])').length >= 2`, 'the cover buttons the script shows');
    // On a desktop width the video row keeps to the column: the same edges as the header, the section headings and the facts card.
    // Chrome answers clearDeviceMetricsOverride before the page has its own width back, so a box measured straight
    // after it can still belong to the 1280px layout. Each switch waits until the page reports the new width.
    const ownWidth = await evaluate('innerWidth');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await until('innerWidth === 1280', 'the desktop width');
    const edges = await evaluate(`[...document.querySelectorAll('.site-header, .curiosities-section-heading, .video-list, .curiosity-list')]
      .map((block) => { const box = block.getBoundingClientRect(); return box.left + ',' + box.right; })`);
    await send('Emulation.clearDeviceMetricsOverride');
    await until(`innerWidth === ${ownWidth}`, 'the window\'s own width again');
    assert.equal(new Set(edges).size, 1, `the video row should line up with the header, the headings and the facts card: ${edges.join(' | ')}`);
    await evaluate(`document.querySelectorAll('.video-media').forEach((media) => { media.dataset.embed = 'about:blank'; }), true`);
    const rect = (selector) => `JSON.stringify((({ x, y, width, height }) => ({ x, y, width, height }))(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()))`;
    const coverBox = await evaluate(rect('.video-card:nth-child(1) .video-media'));
    await click('.video-card:nth-child(1) .video-cover');
    await until(`!!document.querySelector('.video-card:nth-child(1) iframe')`, 'the first player');
    assert.deepEqual(await evaluate(`(() => {
      const player = document.querySelector('.video-card:nth-child(1) iframe');
      return [player.title === player.parentElement.dataset.title, player.referrerPolicy, player.allow.includes('autoplay'), player.allowFullscreen,
        document.activeElement === player, player.parentElement.querySelector('.video-cover').hidden];
    })()`), [true, 'strict-origin-when-cross-origin', true, true, true, true], 'the player should be titled, send a referrer, allow autoplay and fullscreen, and take the focus from the hidden cover');
    assert.equal(await evaluate(rect('.video-card:nth-child(1) iframe')), coverBox, 'the player should fill the cover\'s box exactly');
    assert.equal(await evaluate(rect('.video-card:nth-child(1) .video-media')), coverBox, 'the box should not move or resize');
    await evaluate(`document.querySelector('.video-card:nth-child(1) iframe').dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true })), true`);
    await wait(300);
    assert.equal(await evaluate('location.pathname'), '/curiosities/', 'L meant for the player should not open List100');
    await click('.video-card:nth-child(2) .video-cover');
    await until(`!!document.querySelector('.video-card:nth-child(2) iframe')`, 'the second player');
    assert.deepEqual(await evaluate(`[document.querySelectorAll('iframe').length, ...[...document.querySelectorAll('.video-card:nth-child(1) :is(.video-cover, .video-duration)')].map((part) => part.hidden)]`),
      [1, false, false], 'one video plays at a time, and the first cover and its duration come back');
  }

  // --- Ideas ---------------------------------------------------------------------------
  // The editor asks in a dialog before it drops unsaved text or deletes an idea.
  const dialogOpen = `document.querySelector('[data-confirm-dialog]').open`;
  async function answer(choice, label) {
    await until(dialogOpen, `the question before ${label}`);
    const question = await evaluate(text('[data-confirm-question]'));
    await click(choice === 'yes' ? '[data-confirm-action]' : '[data-confirm-cancel]');
    await until(`!${dialogOpen}`, `the answer to the question before ${label}`);
    return question;
  }

  // 1. Signed out in the editor: the button signs in and comes back to the editor, which has one
  //    address for both languages and both text fields.
  await open('/ideas/admin/');
  await until(`${shown('[data-login]')} && ${text('[data-auth-status]')} === '请用作者账号登录。'`, 'the sign-in prompt');
  await click('[data-login]');
  await until(`location.pathname === '/ideas/admin/' && ${shown('[data-owner-panel]')}`, 'the owner panel after signing in');
  const signIn = last('/auth/v1/authorize');
  assert.equal(signIn.query.provider, 'github');
  assert.equal(signIn.query.redirect_to, `${site}/ideas/admin/`, 'sign-in must return to the editor');
  assert.equal(await evaluate(`${shown('#ideas-body')} && ${shown('#ideas-body-en')}`), true, 'one form holds both languages');
  assert.equal(signIn.query.code_challenge_method, 's256');
  assert.equal(last('/auth/v1/token').query.grant_type, 'pkce');
  assert.equal(await evaluate('location.search'), '', 'the one-time code should leave the address bar');
  assert.equal(await evaluate(text('[data-auth-status]')), '');
  assert.equal(await evaluate(shown('[data-logout]')), true);
  assert.equal(await evaluate(shown('[data-login]')), false);

  // 2. Already signed in: the retired English editor address (an old bookmark) is forwarded by 404.html
  //    to the one editor, with its query, and opens without signing in again.
  const signIns = count('/auth/v1/authorize');
  await open('/en/ideas/admin/?from=bookmark');
  await until(`location.pathname === '/ideas/admin/' && ${shown('[data-owner-panel]')} && ${text('[data-auth-status]')} === ''`, 'the editor for a signed-in author');
  assert.equal(await evaluate('location.search'), '?from=bookmark', 'the forward keeps the query, which a sign-in callback needs');
  assert.equal(count('/auth/v1/authorize'), signIns, 'a signed-in author should not be sent to GitHub again');
  assert.equal(await evaluate(shown('[data-login]')), false);

  // 3. Signing out over unsaved text asks first, and keeping the text stays signed in. Saying
  //    yes puts the editor back in its signed-out state.
  const logouts = count('/auth/v1/logout');
  await type('#ideas-body', '还没保存的文字');
  await click('[data-logout]');
  assert.equal(await answer('no', 'signing out'), '当前文字还没有保存，要放弃吗？');
  await wait(300);
  assert.equal(count('/auth/v1/logout'), logouts, 'keeping the text should not sign out');
  assert.equal(await evaluate(shown('[data-owner-panel]')), true);
  assert.equal(await value('#ideas-body'), '还没保存的文字');
  await click('[data-logout]');
  await answer('yes', 'signing out');
  await until(`${shown('[data-login]')} && !${shown('[data-owner-panel]')} && ${text('[data-auth-status]')} === '请用作者账号登录。'`, 'the signed-out editor');
  // supabase-js clears the local session first and then asks the server to revoke it.
  await arrived('/auth/v1/logout', logouts + 1, 'the sign-out request');
  assert.equal(last('/auth/v1/logout').query.scope, 'local');
  assert.equal(await evaluate(shown('[data-logout]')), false);
  assert.equal(await value('#ideas-body'), '', 'signing out should empty the fields');

  // 4. Cancelled on GitHub from the Chinese editor: back in the Chinese editor with a message and a working button.
  auth.cancel = true;
  await open('/ideas/admin/');
  await until(`location.pathname === '/ideas/admin/' && ${shown('[data-login]')}`, 'the Chinese sign-in button');
  await click('[data-login]');
  await until(`location.search.includes('error=') && ${text('[data-auth-status]')} === '登录暂时未完成，请重试。'`, 'the cancelled sign-in message');
  assert.equal(last('/auth/v1/authorize').query.redirect_to, `${site}/ideas/admin/`);
  assert.equal(await evaluate(`${shown('[data-login]')} && !document.querySelector('[data-login]').disabled`), true);
  assert.equal(await evaluate(shown('[data-owner-panel]')), false);

  // 5. The code exchange fails (an expired or reused code): the editor says so instead of the neutral prompt.
  auth.cancel = false;
  auth.failTokens = 1;
  await open('/ideas/admin/');
  await until(`location.search === '' && ${shown('[data-login]')}`, 'the Chinese sign-in button');
  await click('[data-login]');
  await until(`location.search.includes('code=') && ${text('[data-auth-status]')} === '登录暂时未完成，请重试。'`, 'the failed code exchange message');
  assert.equal(auth.failTokens, 0, 'the code exchange should have been attempted');
  assert.equal(await evaluate(`${shown('[data-login]')} && !document.querySelector('[data-login]').disabled`), true);
  assert.equal(await evaluate(shown('[data-owner-panel]')), false);

  // 6. Back from GitHub without signing in: the editor, restored from the back/forward cache,
  //    has a working sign-in button. (The public timeline has no sign-in to restore.)
  auth.stay = true;
  await open('/ideas/admin/');
  await until(`location.search === '' && ${text('[data-auth-status]')} === '请用作者账号登录。'`, 'the Chinese sign-in prompt');
  await watchRestore();
  await click('[data-login]');
  await until(`location.pathname === '/auth/v1/authorize'`, 'the authorize page');
  await evaluate('history.back()');
  await until(`location.pathname === '/ideas/admin/' && document.readyState === 'complete'`, 'the editor after going back');
  if (await restoredFromCache('the editor sign-in button after going back')) {
    assert.equal(await evaluate(`document.querySelector('[data-login]').disabled`), false, 'the restored editor sign-in button should work');
    await click('[data-login]');
    await until(`location.pathname === '/auth/v1/authorize'`, 'the authorize page again');
  }
  auth.stay = false;

  // 7. A GitHub account that is not the owner signs in from the Chinese editor and gets no editor.
  auth.owner = false;
  await open('/ideas/admin/');
  await until(`location.search === '' && ${shown('[data-login]')}`, 'the Chinese sign-in button');
  await click('[data-login]');
  await until(`location.pathname === '/ideas/admin/' && ${text('[data-auth-status]')} === '这个账号没有编辑权限。'`, 'the no-access message');
  assert.equal(last('/auth/v1/authorize').query.redirect_to, `${site}/ideas/admin/`, 'sign-in must return to the Chinese editor');
  assert.equal(await evaluate(shown('[data-owner-panel]')), false);
  assert.equal(await evaluate(shown('[data-logout]')), true);

  // The same account becomes the owner, with one draft and one published idea.
  auth.owner = true;
  ideas.push(
    { id: '20000000-0000-4000-8000-000000000001', body: '较早的草稿', body_en: 'An older draft', revision: 1, updated_at: '2020-01-01T00:00:00.000Z', published_at: null, deleted_at: null },
    { id: '20000000-0000-4000-8000-000000000002', body: '公开的想法', body_en: 'A public idea', revision: 1, updated_at: '2020-01-02T00:00:00.000Z', published_at: '2020-01-02T00:00:00.000Z', deleted_at: null },
  );
  const serverError = [500, { code: 'XX000', message: 'upstream request failed' }];
  const englishColumns = 'id,body,body_en,revision,updated_at,published_at';
  const originalColumns = 'id,body,revision,updated_at,published_at';
  const reads = (from) => requests.slice(from).filter((entry) => entry.path === '/rest/v1/ideas');
  const feedTexts = `[...document.querySelectorAll('[data-feed] li > p')].map((paragraph) => paragraph.textContent)`;

  // 8. The public timeline only reads, with the publishable key and no session. A failed read
  //    is a load error with a retry, never a lasting fall-back to the Chinese text.
  const timelineStart = requests.length;
  readFailures.published.push(serverError);
  await open('/en/ideas/');
  await until(`${text('[data-status]')} === 'Could not load ideas. Please try again.' && ${shown('[data-more]')} && ${text('[data-more]')} === 'Try again'`, 'the timeline load error');
  await click('[data-more]');
  await until(`${text('[data-feed] li p')} === 'A public idea' && ${text('[data-status]')} === ''`, 'the English text after retrying');
  assert.equal(await evaluate(`document.querySelector('[data-feed] .ideas-original')`), null);
  assert.equal(await evaluate(shown('[data-more]')), false);
  assert.deepEqual(reads(timelineStart).map((entry) => entry.query.select), [englishColumns, englishColumns],
    'retrying should ask for the English text again');
  for (const read of reads(timelineStart)) {
    assert.equal(read.apikey, 'sb_publishable_test', 'the timeline sends the publishable key as apikey');
    assert.equal(read.authorization, undefined, 'a publishable key is not a JWT, so it must not be sent as a bearer token');
  }
  // The Chinese timeline shows the original.
  await open('/ideas/');
  await until(`${text('[data-feed] li p')} === '公开的想法' && ${text('[data-status]')} === ''`, 'the Chinese timeline');
  assert.equal(await evaluate(`document.querySelector('[data-feed] .ideas-original')`), null);

  // A database without the English column yet: the timeline asks once more without it, shows
  // every idea as its original, and later pages leave the column out from the start. The
  // older ideas come in pairs published at the same moment, so the second page has to
  // continue inside a pair, by id.
  const older = Array.from({ length: 31 }, (_, i) => {
    const at = new Date(Date.UTC(2019, 0, 31 - Math.floor(i / 2))).toISOString();
    return { id: `30000000-0000-4000-8000-${String(i).padStart(12, '0')}`, body: `更早的想法 ${i + 1}`, body_en: null, revision: 1, updated_at: at, published_at: at, deleted_at: null };
  });
  ideas.push(...older);
  database.english = false;
  const fallbackStart = requests.length;
  await open('/en/ideas/');
  await until(`document.querySelectorAll('[data-feed] li').length === 30 && ${shown('[data-more]')} && ${text('[data-more]')} === 'Older ideas'`, 'the first page without the English column');
  assert.equal(await evaluate(text('[data-feed] li p')), '公开的想法');
  assert.equal(await evaluate(text('[data-feed] .ideas-original')), 'Chinese original');
  assert.equal(await evaluate(text('[data-status]')), '');
  await click('[data-more]');
  await until(`document.querySelectorAll('[data-feed] li').length === 32 && !${shown('[data-more]')}`, 'the second page without the English column');
  assert.deepEqual(await evaluate(feedTexts), ['公开的想法', ...older.toSorted(newestPublished).map((idea) => idea.body)],
    'the second page should continue exactly where the first ended');
  assert.equal(await evaluate(`document.querySelectorAll('[data-feed] .ideas-original').length`), 32, 'every idea should be labelled as the original');
  assert.deepEqual(reads(fallbackStart).map((entry) => [entry.query.select, 'or' in entry.query]),
    [[englishColumns, false], [originalColumns, false], [originalColumns, true]],
    'only the first read should ask for the English column');
  database.english = true;
  ideas.splice(ideas.length - older.length);
  assert.deepEqual(requests.slice(timelineStart).filter((entry) => entry.path !== '/rest/v1/ideas').map((entry) => entry.path), [],
    'the timeline should neither sign in nor call the owner functions');

  // 9. In the editor, a failed load keeps the owner panel hidden, so nothing can be saved
  //    without its English text: a failed read of the drafts, and a database without the
  //    English column, which the editor always reads and saves.
  const writes = count('/rest/v1/rpc/write_idea');
  for (const [label, prepare] of [
    ['a failed read of the drafts', () => readFailures.drafts.push(serverError)],
    ['a database without the English column', () => { database.english = false; }],
  ]) {
    prepare();
    await open('/ideas/admin/');
    await until(`${text('[data-auth-status]')} === '暂时无法加载，请稍后重试。'`, `the editor load error after ${label}`);
    assert.equal(await evaluate(shown('[data-owner-panel]')), false, `${label} should keep the owner panel hidden`);
    await type('#ideas-body', '不该保存的文字');
    await click('[data-save]');
    await wait(300);
    assert.equal(count('/rest/v1/rpc/write_idea'), writes, `no draft may be saved after ${label}`);
  }
  database.english = true;

  // 10. A saved draft stays listed, first and marked as the one being edited, and saving it
  //     again does not conflict. Switching drafts or starting a new idea over unsaved text
  //     asks first, and a draft can be deleted.
  const drafts = `[...document.querySelectorAll('[data-drafts] li')].map((row) => row.querySelector('p').textContent)`;
  const draftsAre = (expected) => `JSON.stringify(${drafts}) === ${JSON.stringify(JSON.stringify(expected))}`;
  const marked = `[...document.querySelectorAll('[data-drafts] li')].map((row) => row.getAttribute('aria-current') === 'true' ? row.querySelector('.ideas-current')?.textContent ?? '' : null)`;
  // Clicks the button labelled `label` in the row of the draft `body`.
  const draftButton = (body, label) => evaluate(`(() => {
    const row = [...document.querySelectorAll('[data-drafts] li')].find((item) => item.querySelector('p').textContent === ${JSON.stringify(body)});
    const button = [...(row?.querySelectorAll('button') ?? [])].find((item) => item.textContent === ${JSON.stringify(label)});
    if (!button) throw new Error(${JSON.stringify(`No ${label} button for the draft ${body}`)});
    button.click();
  })()`);
  const saveDraft = async (expected) => {
    const before = count('/rest/v1/rpc/write_idea');
    await click('[data-save]');
    await arrived('/rest/v1/rpc/write_idea', before + 1, 'the draft to be saved');
    await until(`${text('[data-feedback]')} === '已暂存，仅自己可见。' && ${draftsAre(expected)}`, `the drafts ${expected.join(' / ')} after saving`);
    return JSON.parse(last('/rest/v1/rpc/write_idea').body);
  };
  await open('/ideas/admin/');
  await until(`${shown('[data-owner-panel]')} && ${draftsAre(['较早的草稿'])}`, 'the drafts list');
  await type('#ideas-body', '新的草稿');
  let write = await saveDraft(['新的草稿', '较早的草稿']);
  assert.equal(write.p_revision, null);
  assert.equal(write.p_body_en, null, 'every save should state the English text it keeps');
  assert.deepEqual(await evaluate(marked), ['正在编辑', null], 'the saved draft should be marked as the one being edited');
  assert.equal(await evaluate(`[...document.querySelector('[data-drafts] li').querySelectorAll('button')].map((button) => button.textContent).join()`), '删除',
    'the draft being edited should offer no edit button');
  write = await saveDraft(['新的草稿', '较早的草稿']);
  assert.equal(write.p_revision, 1, 'a saved draft should carry its new revision');

  // Saved text needs no question before a new idea, and the saved draft stays listed.
  await click('[data-new]');
  await until(`document.querySelector('#ideas-body').value === ''`, 'empty fields for a new idea');
  assert.equal(await evaluate(dialogOpen), false, 'saved text should need no question');
  assert.equal(await evaluate(draftsAre(['新的草稿', '较早的草稿'])), true, 'a saved draft must stay listed after starting a new idea');
  assert.deepEqual(await evaluate(marked), [null, null]);
  await draftButton('较早的草稿', '继续编辑');
  await until(`document.querySelector('#ideas-body-en').value === 'An older draft' && ${text('[data-feedback]')} === '正在编辑私人草稿。'`, 'the older draft in the fields');
  assert.deepEqual(await evaluate(marked), [null, '正在编辑']);
  await type('#ideas-body', '较早的草稿，改过');
  // Switching to another draft over unsaved text asks first; keeping the text leaves it alone.
  await draftButton('新的草稿', '继续编辑');
  assert.equal(await answer('no', 'switching drafts'), '当前文字还没有保存，要放弃吗？');
  await wait(100);
  assert.equal(await value('#ideas-body'), '较早的草稿，改过', 'keeping the text should leave the fields alone');
  write = await saveDraft(['较早的草稿，改过', '新的草稿']);
  assert.equal(write.p_revision, 1);
  assert.equal(write.p_body_en, 'An older draft', 'saving a draft keeps its English version');

  // Deleting another draft asks first, removes it for good and leaves the fields alone.
  const fresh = ideas.find((idea) => idea.body === '新的草稿').id;
  await draftButton('新的草稿', '删除');
  assert.equal(await answer('yes', 'deleting a draft'), '删除这条草稿？删除后无法恢复。');
  await until(`${draftsAre(['较早的草稿，改过'])} && ${text('[data-draft-status]')} === '草稿已删除。'`, 'the drafts after deleting one');
  assert.equal(JSON.parse(last('/rest/v1/rpc/delete_draft_idea').body).p_id, fresh);
  assert.equal(ideas.some((idea) => idea.id === fresh), false, 'the deleted draft should be gone from the table');
  assert.equal(await value('#ideas-body'), '较早的草稿，改过');

  // A new idea over unsaved text asks too; discarding empties the fields. The listed draft
  // still carries the revision it was saved with.
  await type('#ideas-body', '不要了的文字');
  await click('[data-new]');
  assert.equal(await answer('yes', 'starting a new idea'), '当前文字还没有保存，要放弃吗？');
  await until(`document.querySelector('#ideas-body').value === '' && document.querySelector('#ideas-body-en').value === ''`, 'empty fields after discarding');
  await draftButton('较早的草稿，改过', '继续编辑');
  await until(`document.querySelector('#ideas-body').value === '较早的草稿，改过'`, 'the edited draft in the fields');
  write = await saveDraft(['较早的草稿，改过']);
  assert.equal(write.p_revision, 2, 'a listed draft should carry the revision it was saved with');

  console.log('Browser scripts passed: search Retry focus and copy confirmations; Curiosities videos playing in place, one at a time, with the focus and keys in the player; the Ideas timeline reading with the publishable key, retrying a failed read, and falling back to originals across pages without the English column; editor sign-in with the PKCE code exchange, the old English editor address forwarding to the one editor while signed in, sign-out with its question over unsaved text, cancelled and failed sign-in, an account without access, failed loads, and saving, switching and deleting drafts.');
  if (skipped.length) {
    console.log(`Not checked here: ${skipped.join('; ')}.`);
    // Chrome decides for itself whether to keep a page in the back/forward cache. Make a skip
    // visible in the Actions summary rather than letting these checks pass unnoticed.
    if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Back/forward cache not checked::${skipped.join('; ')}`);
  } else console.log('Back/forward cache restores checked: the theme and shortcut setting, and the Ideas editor sign-in button.');
} finally {
  socket?.close();
  if (browser && browser.exitCode === null && browser.signalCode === null) {
    const exited = new Promise((done) => browser.once('exit', done));
    browser.kill();
    await Promise.race([exited, wait(5_000)]);
  }
  pages.close();
  supabase.close();
  // Chrome may still be flushing its profile for a moment after it exits.
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
