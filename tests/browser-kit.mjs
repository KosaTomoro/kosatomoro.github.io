// What a browser test group needs to drive the owner's console in headless Chrome, so that the group can run in a
// process of its own beside the others (scripts/browser-tests.mjs runs every scripts/test-browser*.mjs at once): Chrome
// over the DevTools protocol, a copy of the site built with fixture content and served on a port of its own, and a
// stand-in for Supabase serving sign-in, the owner check, the console's tables and private uploads, and the real
// publish function. Nothing here contacts a real service. scripts/test-browser.mjs predates this kit and keeps its own
// copies of these pieces.
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, extname, join, normalize, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { linkNodeModules } from '../scripts/link-node-modules.mjs';

export const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}`)));
const readBody = (request) => new Promise((done) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => done(Buffer.concat(chunks)));
});

export const chromePath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ...['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
    .flatMap((name) => (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, name))),
].find((path) => path && existsSync(path));

// --- Fixture content ------------------------------------------------------------------------------------------------
// The same stand-ins scripts/test-browser.mjs uses, never the site's real content.
export const goalsText = (value) => `${JSON.stringify(value, null, 2)}\n`;
export const fixtureCover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
export const fixtureGoals = [
  { id: 1, status: 'done', title: { zh: '第一个目标', en: 'The first goal' }, completed: '2026-01-02' },
  { id: 2, status: 'todo', title: { zh: '第二个目标', en: 'The second goal' } },
  { id: 3, status: 'doing', title: { zh: '第三个目标', en: 'The third goal' } },
  { id: 4, status: 'todo', title: { zh: '下线的目标', en: 'A goal taken offline' }, hidden: true },
];
export const fixtureVideos = ['browserVid1', 'browserVid2'].map((youtube, index) => ({
  youtube, date: `2026-02-0${index + 1}`, duration: '1:00', cover: `/images/videos/${youtube}.png`,
  zh: { tag: '夹具', title: `浏览器视频 ${index + 1}` }, en: { tag: 'Fixture', title: `Browser video ${index + 1}` },
}));
export const fixtureFacts = [2, 1].map((id) => ({
  id, date: `2026-02-0${id}`,
  zh: { topic: '夹具', title: `浏览器小知识 ${id}`, body: `第 ${id} 条的正文。` }, en: { topic: 'Fixture', title: `Browser fact ${id}`, body: `Body of fact ${id}.` },
}));
export const fixtureProfile = {
  tagline: { zh: '浏览器夹具', en: 'Browser fixture' },
  description: { zh: '夹具网站的简介。', en: 'A fixture site for the browser test.' },
  motto: 'Fixture motto.',
  personalLine: { zh: '夹具短句。', en: 'Fixture line.' },
  welcome: { zh: '欢迎来到夹具。', en: 'Welcome to the fixture.' },
  intro: { zh: ['第一段夹具简介。', '第二段。'], en: ['The first fixture paragraph.', 'The second.'] },
  avatar: { jpg: '/images/avatar.jpg', webp: '/images/avatar.webp', avif: '/images/avatar.avif', size: 400 },
  birth: '2001-02',
  experience: [
    { start: '2025-03', end: '2026-12', company: 'Fixture Co', status: 'Full-time', role: 'Engineer' },
    { start: '2024-01', end: '2025-02', company: 'Fixture Lab', status: 'Intern', role: 'Researcher' },
  ],
};
/** main's files as the App's GitHub stand-in starts with them. */
export const fixtureMain = {
  'src/data/list100.json': goalsText(fixtureGoals),
  'src/data/videos.json': goalsText(fixtureVideos),
  'src/data/curiosities.json': goalsText(fixtureFacts),
  'public/images/videos/browserVid1.png': fixtureCover,
  'public/images/videos/browserVid2.png': fixtureCover,
  'src/data/profile.json': goalsText(fixtureProfile),
  'public/images/avatar.jpg': fixtureCover,
  'public/images/avatar.webp': fixtureCover,
  'public/images/avatar.avif': fixtureCover,
  'src/content/blog/browser-fixture.md': '---\ntitle: "Browser fixture"\ndraft: false\n---\n',
};

// --- The built site -------------------------------------------------------------------------------------------------
/**
 * A copy of the project in a new temporary folder (`work`), with fixture content instead of the real posts, videos and
 * profile, built with `env` and served on a port of its own. close() stops the server and removes the copy.
 */
export async function buildSite(root, env) {
  const work = mkdtempSync(join(tmpdir(), 'kosa-browser-'));
  const dist = join(work, 'dist');
  for (const file of ['src', 'public', 'scripts', 'package.json', 'astro.config.mjs', 'tsconfig.json']) cpSync(join(root, file), join(work, file), { recursive: true });
  linkNodeModules(root, work);
  for (const folder of ['blog', 'en']) {
    rmSync(join(work, 'src/content', folder), { recursive: true, force: true });
    mkdirSync(join(work, 'src/content', folder), { recursive: true });
  }
  for (const video of fixtureVideos) writeFileSync(join(work, `public${video.cover}`), fixtureCover);
  writeFileSync(join(work, 'src/data/profile.json'), goalsText(fixtureProfile));
  for (const path of Object.values(fixtureProfile.avatar).filter((value) => typeof value === 'string')) writeFileSync(join(work, `public${path}`), fixtureCover);
  writeFileSync(join(work, 'src/data/videos.json'), goalsText(fixtureVideos));
  writeFileSync(join(work, 'src/content/blog/browser-fixture.md'), '---\ntitle: "Browser fixture"\ndescription: "Browser test fixture"\ndate: "2026-02-01"\ncategory: 技术\ntags: [fixture-tag]\ndraft: false\n---\n\n## Code\n\n```js\nconsole.log("copied");\n```\n');
  const build = spawnSync(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build'], { cwd: work, encoding: 'utf8', env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', ...env } });
  if (build.status !== 0) throw new Error(`The fixture site did not build:\n${build.stdout}${build.stderr}`);
  const types = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
    '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.xml': 'application/xml', '.xsl': 'application/xml',
  };
  const server = createServer((request, response) => {
    let file = normalize(join(dist, decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)));
    if (file !== dist && !file.startsWith(dist + sep)) return response.writeHead(403).end();
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) return response.writeHead(404, { 'Content-Type': types['.html'] }).end(readFileSync(join(dist, '404.html')));
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  const url = await listen(server);
  return {
    url, work,
    close() {
      server.close();
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

// --- Supabase -------------------------------------------------------------------------------------------------------
const consoleRpcs = new Set(['save_console_draft', 'delete_console_draft', 'restore_console_draft', 'begin_console_publish', 'stage_console_publish',
  'finish_console_publish', 'fail_console_publish', 'mark_console_unknown', 'begin_console_undo', 'stage_console_undo', 'revert_console_publish',
  'cancel_console_undo', 'set_console_rerun', 'console_capabilities']);

/**
 * Supabase as the console sees it once the owner has set publishing up: GitHub sign-in (sent straight back, with the PKCE
 * check), the owner, an empty ideas table, the console's tables, functions and private uploads from `database`
 * (tests/console-stand-ins.mjs), and the publish function (`publish()` returns its handler, set once the site's address
 * is known). signedInHoursAgo says how long ago the owner signed in (a session's amr), which a deletion needs.
 * requests lists what reached it.
 */
export async function startSupabase({ database, publish, signedInHoursAgo = () => 0 }) {
  const requests = [];
  const user = {
    id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'author@example.com',
    app_metadata: { provider: 'github' }, user_metadata: { user_name: 'fixture-owner' }, created_at: '2026-01-01T00:00:00Z',
  };
  const base64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const session = () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { sub: user.id, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600, session_id: 'test', amr: [{ method: 'oauth', timestamp: now - signedInHoursAgo() * 3600 }] };
    return { access_token: `${base64({ alg: 'HS256', typ: 'JWT' })}.${base64(claims)}.signature`, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'test-refresh-token', user };
  };
  let challenge = '';
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const raw = await readBody(request);
    const body = raw.toString('utf8');
    requests.push({ method: request.method, path: url.pathname, body });
    if (url.pathname === '/functions/v1/console-publish') {
      const headers = new Headers(Object.entries(request.headers).filter(([, value]) => typeof value === 'string'));
      const answer = await publish()(new Request(`http://127.0.0.1${request.url}`, { method: request.method, headers, body: request.method === 'POST' ? body : undefined }));
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      return response.end(Buffer.from(await answer.arrayBuffer()));
    }
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PATCH, DELETE, OPTIONS');
    response.setHeader('Access-Control-Expose-Headers', 'Content-Range');
    response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] ?? '*');
    if (request.method === 'OPTIONS') return response.writeHead(204).end();
    const json = (status, value) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    switch (url.pathname) {
      case '/auth/v1/authorize': {
        challenge = url.searchParams.get('code_challenge') ?? '';
        const back = new URL(url.searchParams.get('redirect_to') ?? 'about:blank');
        back.searchParams.set('code', 'kit-auth-code');
        return response.writeHead(302, { Location: back.href }).end();
      }
      case '/auth/v1/token': {
        const grant = JSON.parse(body || '{}');
        if (url.searchParams.get('grant_type') === 'pkce' && createHash('sha256').update(grant.code_verifier ?? '').digest('base64url') !== challenge) {
          return json(400, { code: 400, error_code: 'bad_code_verifier', msg: 'code challenge does not match previously saved code verifier' });
        }
        return json(200, session());
      }
      case '/auth/v1/logout': return response.writeHead(204).end();
      case '/auth/v1/user': return json(200, user);
      case '/rest/v1/rpc/is_ideas_owner': case '/rest/v1/rpc/is_site_owner': return json(200, true);
      case '/rest/v1/ideas':
        if (request.method === 'HEAD') return response.writeHead(200, { 'Content-Range': '*/0' }).end();
        return json(200, []);
      default: {
        if (url.pathname.startsWith('/storage/v1/object/')) {
          const answer = database.storage(request.method, url.pathname, {
            owner: true, type: request.headers['content-type'],
            body: request.method === 'POST' ? raw : request.method === 'DELETE' && body ? JSON.parse(body) : undefined,
          });
          if (answer.bytes) return response.writeHead(200, { 'Content-Type': answer.type }).end(answer.bytes);
          return json(answer.status, answer.body);
        }
        const call = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1];
        const table = url.pathname.match(/^\/rest\/v1\/(console_drafts|console_publishes)$/)?.[1];
        if ((call && consoleRpcs.has(call)) || table) {
          const answer = call ? database.rpc(call, JSON.parse(body || '{}')) : database.select(table, url.searchParams);
          if (!answer) return json(404, { code: 'PGRST202', message: `Could not find the function public.${call} in the schema cache` });
          return answer.body === null ? response.writeHead(answer.status).end() : json(answer.status, answer.body);
        }
        return json(404, { message: `Unexpected request ${request.method} ${url.pathname}` });
      }
    }
  });
  const url = await listen(server);
  return { url, requests, close: () => server.close() };
}

// --- Chrome ---------------------------------------------------------------------------------------------------------
/**
 * Headless Chrome on one page, over the DevTools protocol. on(method, handler) hears its events; evaluate runs an
 * expression in the page and returns its value; until waits for one to be true, in real time.
 */
export async function startChrome(profile) {
  const browser = spawn(chromePath, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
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
  const socket = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('Could not connect to Chrome')); });
  let nextId = 0;
  const pending = new Map();
  const listeners = new Map();
  const pageErrors = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails;
      pageErrors.push(details.exception?.description?.split('\n')[0] ?? details.text);
    }
    for (const handler of listeners.get(message.method) ?? []) handler(message.params);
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
    const page = await evaluate(`JSON.stringify({ url: location.href, dialog: document.querySelector('dialog[open]')?.innerText.slice(0, 400) })`).catch((error) => error.message);
    throw new Error(`Timed out waiting for ${label}. Last value: ${JSON.stringify(last)}. Page: ${page}. Page errors: ${JSON.stringify(pageErrors.slice(-5))}`);
  }
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  return {
    send, evaluate, until, pageErrors,
    on(method, handler) {
      if (!listeners.has(method)) listeners.set(method, new Set());
      listeners.get(method).add(handler);
    },
    async close() {
      socket.close();
      if (browser.exitCode === null && browser.signalCode === null) {
        const exited = new Promise((done) => browser.once('exit', done));
        browser.kill();
        await Promise.race([exited, wait(5_000)]);
      }
      // Chrome's helpers (its crash handler, on macOS Google's updater too) inherit its stderr and can outlive it by minutes:
      // the pipe is dropped, or this process would wait for them before it ends.
      browser.stderr.destroy();
    },
  };
}

// --- The page -------------------------------------------------------------------------------------------------------
export const shown = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && !el.closest('[hidden]'); })()`;
export const text = (selector) => `document.querySelector(${JSON.stringify(selector)})?.textContent.trim()`;
/** Clicks the button or link labelled `label` inside `scope`. */
export const press = (scope, label) => `(() => { const item = [...document.querySelectorAll(${JSON.stringify(`${scope} button, ${scope} a`)})].find((element) => element.firstChild?.textContent.trim() === ${JSON.stringify(label)}); if (!item) throw new Error(${JSON.stringify(`No ${label} in ${scope}`)}); item.click(); })()`;

/** Opens a page of the site and waits until its document has replaced the previous one. */
export async function open(chrome, site, path) {
  if (path.includes('#')) await chrome.send('Page.navigate', { url: 'about:blank' });
  await chrome.evaluate('window.leaving = true').catch(() => {});
  await chrome.send('Page.navigate', { url: site + path });
  await chrome.until('window.leaving !== true', `${path} to replace the previous page`);
}

/** Signs in on the console's gate, as the stand-in for GitHub sends the owner straight back. */
export async function signIn(chrome) {
  await chrome.until(`${shown('[data-login]')} || ${shown('[data-owner-panel]')}`, 'the console or its sign-in');
  if (await chrome.evaluate(shown('[data-login]'))) await chrome.evaluate(`document.querySelector('[data-login]').click()`);
  await chrome.until(shown('[data-owner-panel]'), 'the owner panel');
}
