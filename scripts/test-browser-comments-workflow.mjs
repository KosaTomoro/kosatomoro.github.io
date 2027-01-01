// Browser test group: Console creation workflow upgrades (article editor shortcuts Cmd/Ctrl+B/I/K/S,
// clipboard paste & drag-drop image upload, 1440/2560 wide-screen split bilingual & live-preview modes,
// 390px mobile fallback, Ideas Cmd/Ctrl+Enter quick submit) + Article detail page reader comments
// (populated bilingual shared thread, submission, validation, honeypot, cooldown, empty state, error/retry,
// graceful fallback when post_comments table does not exist yet, and console owner comment moderation).
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { linkNodeModules } from './link-node-modules.mjs';
import { createConsoleDatabase, createGitHubStandIn } from '../tests/console-stand-ins.mjs';
import { createActionsStandIn } from '../tests/console-actions-stand-in.mjs';
import { createHandler } from '../supabase/functions/console-publish/handler.ts';
import {
  chromePath, fixtureCover, fixtureMain, fixtureProfile, fixtureVideos, goalsText,
  open as openPage, shown, signIn, startChrome, text,
} from '../tests/browser-kit.mjs';

if (!chromePath) {
  if (process.env.CI) throw new Error('The browser test needs Chrome or Chromium in CI; set CHROME_PATH.');
  console.log('Browser test (comments & workflow) skipped: no Chrome or Chromium found (set CHROME_PATH to run it).');
  process.exit(0);
}

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}`)));
const readBody = (request) => new Promise((done) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => done(Buffer.concat(chunks)));
});

const repository = 'KosaTomoro/kosatomoro.github.io';
const appKey = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const consoleDatabase = createConsoleDatabase();
const zhPost = '---\ntitle: "双语测试文章"\ndescription: "测试文章简介"\ndate: "2026-02-01"\ncategory: 技术\ntags: [fixture-tag]\ndraft: false\n---\n\n## 第一节\n\n这里是一段测试文字。\n';
const enPost = '---\ntitle: "Bilingual Test Article"\ndescription: "A bilingual fixture post"\ndraft: false\n---\n\n## First Section\n\nHere is some test prose.\n';
const emptyPost = '---\ntitle: "暂无评论文章"\ndescription: "用于测试空态"\ndate: "2026-01-15"\ncategory: 生活\ntags: []\ndraft: false\n---\n\n## 序\n\n空评论测试。\n';

const appGitHub = createGitHubStandIn({
  repository, appId: '424242', publicKey: appKey.publicKey, first: 'Init fixture (#1)',
  files: {
    ...fixtureMain,
    'src/content/blog/browser-fixture.md': zhPost,
    'src/content/en/browser-fixture.md': enPost,
    'src/content/blog/empty-comments.md': emptyPost,
    'src/data/tags.json': '{}\n',
  },
});
const actions = createActionsStandIn({ repository, commits: () => appGitHub.commits });

// Stand-in Supabase serving Auth, Ideas, Console Publishing, and Post Comments (switchable mode).
const ideas = [];
const comments = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    post_slug: 'browser-fixture',
    author_name: '林深',
    author_url: 'https://example.com',
    body: '写得很清晰，特别是排版和思路！',
    locale: 'zh',
    created_at: '2026-12-20T08:30:00Z',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    post_slug: 'browser-fixture',
    author_name: 'Alex',
    author_url: null,
    body: 'Loved this note — <img src=x onerror=alert(1)> should stay plain text.',
    locale: 'en',
    created_at: '2026-12-21T10:15:00Z',
  },
];
const commentMode = { state: 'ok' }; // 'ok' | 'missing' | 'error'
let commentPostRequests = 0;
let consoleFunction = null;

const user = {
  id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'author@example.com',
  app_metadata: { provider: 'github' }, user_metadata: { user_name: 'fixture-owner' }, created_at: '2026-01-01T00:00:00Z',
};
const base64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const makeSession = () => {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: user.id, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600, session_id: 'test', amr: [{ method: 'oauth', timestamp: now }] };
  return { access_token: `${base64({ alg: 'HS256', typ: 'JWT' })}.${base64(claims)}.sig`, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'refresh', user };
};
const consoleRpcs = new Set(['save_console_draft', 'delete_console_draft', 'restore_console_draft', 'begin_console_publish', 'stage_console_publish',
  'finish_console_publish', 'fail_console_publish', 'mark_console_unknown', 'begin_console_undo', 'stage_console_undo', 'revert_console_publish',
  'cancel_console_undo', 'set_console_rerun', 'console_capabilities']);

let challenge = '';
const supabaseServer = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const raw = await readBody(request);
  const body = raw.toString('utf8');
  if (url.pathname === '/functions/v1/console-publish') {
    const headers = new Headers(Object.entries(request.headers).filter(([, value]) => typeof value === 'string'));
    const answer = await consoleFunction(new Request(`http://127.0.0.1${request.url}`, { method: request.method, headers, body: request.method === 'POST' ? body : undefined }));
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
      back.searchParams.set('code', 'workflow-code');
      return response.writeHead(302, { Location: back.href }).end();
    }
    case '/auth/v1/token': {
      const grant = JSON.parse(body || '{}');
      if (url.searchParams.get('grant_type') === 'pkce' && createHash('sha256').update(grant.code_verifier ?? '').digest('base64url') !== challenge) {
        return json(400, { code: 400, error_code: 'bad_code_verifier' });
      }
      return json(200, makeSession());
    }
    case '/auth/v1/logout': return response.writeHead(204).end();
    case '/auth/v1/user': return json(200, user);
    case '/rest/v1/rpc/is_ideas_owner':
    case '/rest/v1/rpc/is_site_owner':
      return json(200, true);
    case '/rest/v1/ideas': {
      const publishedOnly = url.searchParams.get('published_at') === 'not.is.null';
      const filtered = ideas.filter((item) => (publishedOnly ? item.published_at !== null : item.published_at === null));
      if (request.method === 'HEAD') return response.writeHead(200, { 'Content-Range': `*/${filtered.length}` }).end();
      return json(200, filtered);
    }
    case '/rest/v1/rpc/write_idea': {
      const p = JSON.parse(body || '{}');
      const now = new Date().toISOString();
      const row = { id: p.p_id, body: p.p_body, body_en: p.p_body_en ?? null, revision: (p.p_revision ?? 0) + 1, updated_at: now, published_at: p.p_publish ? now : null };
      const idx = ideas.findIndex((item) => item.id === row.id);
      if (idx >= 0) ideas[idx] = row; else ideas.unshift(row);
      return json(200, row);
    }
    case '/rest/v1/post_comments': {
      if (commentMode.state === 'missing') {
        return json(404, { code: 'PGRST205', message: "Could not find the table 'public.post_comments' in the schema cache" });
      }
      if (commentMode.state === 'error') {
        return json(500, { code: 'XX000', message: 'simulated failure' });
      }
      if (request.method === 'GET') {
        const slugFilter = url.searchParams.get('post_slug')?.replace(/^eq\./, '');
        const order = url.searchParams.get('order') ?? '';
        let out = slugFilter ? comments.filter((item) => item.post_slug === slugFilter) : [...comments];
        if (order.startsWith('created_at.desc')) out = out.toSorted((a, b) => b.created_at.localeCompare(a.created_at));
        else out = out.toSorted((a, b) => a.created_at.localeCompare(b.created_at));
        return json(200, out);
      }
      if (request.method === 'POST') {
        commentPostRequests += 1;
        const p = JSON.parse(body || '{}');
        const created = {
          id: randomUUID(),
          post_slug: p.post_slug,
          author_name: String(p.author_name ?? '').trim(),
          author_url: p.author_url ? String(p.author_url).trim() : null,
          body: String(p.body ?? '').trim(),
          locale: p.locale === 'en' ? 'en' : 'zh',
          created_at: new Date().toISOString(),
        };
        comments.push(created);
        return json(201, [created]);
      }
      if (request.method === 'DELETE') {
        if (!request.headers.authorization?.startsWith('Bearer ')) return json(403, { message: 'forbidden' });
        const targetId = url.searchParams.get('id')?.replace(/^eq\./, '');
        const index = comments.findIndex((item) => item.id === targetId);
        if (index >= 0) comments.splice(index, 1);
        return response.writeHead(204).end();
      }
      return json(405, { message: 'Method not allowed' });
    }
    default: {
      if (url.pathname.startsWith('/storage/v1/object/')) {
        const answer = consoleDatabase.storage(request.method, url.pathname, {
          owner: true, type: request.headers['content-type'],
          body: request.method === 'POST' ? raw : request.method === 'DELETE' && body ? JSON.parse(body) : undefined,
        });
        if (answer.bytes) return response.writeHead(200, { 'Content-Type': answer.type }).end(answer.bytes);
        return json(answer.status, answer.body);
      }
      const call = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1];
      const table = url.pathname.match(/^\/rest\/v1\/(console_drafts|console_publishes)$/)?.[1];
      if ((call && consoleRpcs.has(call)) || table) {
        const answer = call ? consoleDatabase.rpc(call, JSON.parse(body || '{}')) : consoleDatabase.select(table, url.searchParams);
        return answer.body === null ? response.writeHead(answer.status).end() : json(answer.status, answer.body);
      }
      return json(404, { message: `Unexpected ${request.method} ${url.pathname}` });
    }
  }
});

const supabaseUrl = await listen(supabaseServer);

// Build an isolated fixture site with both zh + en articles.
const root = resolve('.');
const work = mkdtempSync(join(tmpdir(), 'kosa-comments-workflow-'));
const dist = join(work, 'dist');
let siteServer;
let chrome;

try {
  for (const file of ['src', 'public', 'scripts', 'package.json', 'astro.config.mjs', 'tsconfig.json']) {
    cpSync(join(root, file), join(work, file), { recursive: true });
  }
  linkNodeModules(root, work);
  for (const folder of ['blog', 'en']) {
    rmSync(join(work, 'src/content', folder), { recursive: true, force: true });
    mkdirSync(join(work, 'src/content', folder), { recursive: true });
  }
  for (const video of fixtureVideos) writeFileSync(join(work, `public${video.cover}`), fixtureCover);
  writeFileSync(join(work, 'src/data/profile.json'), goalsText(fixtureProfile));
  for (const path of Object.values(fixtureProfile.avatar).filter((v) => typeof v === 'string')) {
    writeFileSync(join(work, `public${path}`), fixtureCover);
  }
  writeFileSync(join(work, 'src/data/videos.json'), goalsText(fixtureVideos));
  writeFileSync(join(work, 'src/content/blog/browser-fixture.md'), zhPost);
  writeFileSync(join(work, 'src/content/en/browser-fixture.md'), enPost);
  writeFileSync(join(work, 'src/content/blog/empty-comments.md'), emptyPost);

  const build = spawnSync(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build'], {
    cwd: work, encoding: 'utf8',
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', PUBLIC_SUPABASE_URL: supabaseUrl, PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', GITHUB_SHA: appGitHub.commits[0].oid },
  });
  if (build.status !== 0) throw new Error(`Fixture build failed:\n${build.stdout}${build.stderr}`);

  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json' };
  siteServer = createServer((request, response) => {
    let file = normalize(join(dist, decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)));
    if (file !== dist && !file.startsWith(dist + sep)) return response.writeHead(403).end();
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) return response.writeHead(404, { 'Content-Type': types['.html'] }).end(readFileSync(join(dist, '404.html')));
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  const siteUrl = await listen(siteServer);

  const env = (name) => ({
    SUPABASE_URL: supabaseUrl,
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_test' }),
    CONSOLE_GITHUB_APP_ID: '424242',
    CONSOLE_GITHUB_PRIVATE_KEY: appKey.privateKey,
  })[name];
  consoleFunction = createHandler({
    env, origins: [siteUrl], githubApi: 'https://github.test', log: () => {},
    fetch: (input, init) => (new URL(typeof input === 'string' ? input : input.url).origin === 'https://github.test' ? appGitHub.fetch(input, init) : fetch(input, init)),
  });

  chrome = await startChrome(join(work, 'chrome-profile'));
  const { send, evaluate, until } = chrome;

  // Mock api.github.com and kosatomoro.space for the console overview.
  chrome.on('Fetch.requestPaused', ({ requestId, request }) => {
    const url = new URL(request.url);
    const headers = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json; charset=utf-8' };
    if (url.hostname === 'kosatomoro.space') {
      return void send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
        body: Buffer.from(`<div data-commit="${appGitHub.head().oid}"></div>`).toString('base64'),
      });
    }
    const path = url.pathname.replace(`/repos/${repository}`, '');
    const later = Date.now() + 3_600_000;
    const payload = path === '/actions/workflows/deploy.yml/runs'
      ? { total_count: 1, workflow_runs: actions.list(later) }
      : { total_count: 0, jobs: [] };
    void send('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
      body: Buffer.from(JSON.stringify(payload)).toString('base64'),
    });
  });
  await send('Fetch.enable', { patterns: ['https://api.github.com/*', 'https://kosatomoro.space/*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });

  const setViewport = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 620 });
    await until(`window.innerWidth === ${width}`, `viewport ${width}x${height}`);
  };
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const picture = () => evaluate(`(async () => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 400;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#d9aa4e'; ctx.fillRect(0, 0, 640, 400);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  })()`);

  // --- 1. Article detail page reader comments (ZH & EN populated, submit, validation, honeypot, cooldown) ---
  await setViewport(1440, 900);
  await openPage(chrome, siteUrl, '/blog/browser-fixture/');
  await until("document.querySelector('[data-article-comments]')?.dataset.state === 'ready'", 'ZH comments loaded');
  assert.equal(await evaluate("document.querySelectorAll('[data-comments-list] .comment-item').length"), 2);
  assert.equal(await evaluate(text('[data-comments-count]')), '2 条');
  assert.equal(await evaluate("document.querySelector('.comment-author-link')?.getAttribute('rel')"), 'noopener noreferrer ugc nofollow');
  assert.equal(await evaluate("document.querySelectorAll('.comment-item')[1].querySelector('.comment-locale')?.textContent"), 'EN');
  assert.equal(await evaluate("document.querySelectorAll('.comment-item')[1].querySelectorAll('.comment-body img').length"), 0, 'HTML in comment body is never parsed as markup');

  // Validation rejects invalid URL before sending a request.
  const postsBefore = commentPostRequests;
  await evaluate(`(() => {
    const f = document.querySelector('[data-comments-form]');
    f.querySelector('[data-comment-input="name"]').value = '测试读者';
    f.querySelector('[data-comment-input="url"]').value = 'javascript:alert(1)';
    f.querySelector('[data-comment-input="body"]').value = '第一条新评论';
    f.requestSubmit();
  })()`);
  await until(text('[data-comments-feedback]') + "?.includes('https://')", 'URL validation message');
  assert.equal(commentPostRequests, postsBefore, 'invalid input sends nothing');

  // Honeypot silently discards bot submission without sending a request.
  await evaluate(`(() => {
    const f = document.querySelector('[data-comments-form]');
    f.querySelector('[data-comment-hp]').value = 'spam-bot';
    f.requestSubmit();
  })()`);
  await until(text('[data-comments-feedback]') + "?.includes('评论已发表')", 'honeypot fake confirmation');
  assert.equal(commentPostRequests, postsBefore, 'honeypot sends zero requests');

  // Valid submission posts and appends immediately, then cooldown blocks immediate repeat.
  await evaluate(`(() => {
    const f = document.querySelector('[data-comments-form]');
    f.querySelector('[data-comment-hp]').value = '';
    f.querySelector('[data-comment-input="url"]').value = 'https://reader.example';
    f.querySelector('[data-comment-input="email"]').value = 'reader@example.com';
    f.querySelector('[data-comment-input="body"]').value = '这是新提交的读者评论！';
    f.requestSubmit();
  })()`);
  await until("document.querySelectorAll('[data-comments-list] .comment-item').length === 3", 'new comment appended');
  assert.equal(commentPostRequests, postsBefore + 1);
  assert.equal(await evaluate(text('[data-comments-count]')), '3 条');
  await evaluate(`(() => {
    const f = document.querySelector('[data-comments-form]');
    f.querySelector('[data-comment-input="body"]').value = '立刻重发';
    f.requestSubmit();
  })()`);
  await until(text('[data-comments-feedback]') + "?.includes('秒后再试')", 'cooldown active');

  // English version shares the same thread and labels Chinese comments with 中文.
  await openPage(chrome, siteUrl, '/en/blog/browser-fixture/');
  await until("document.querySelector('[data-article-comments]')?.dataset.state === 'ready'", 'EN comments loaded');
  assert.equal(await evaluate("document.querySelectorAll('[data-comments-list] .comment-item').length"), 3, 'shared thread across locales');
  assert.equal(await evaluate("document.querySelectorAll('.comment-item')[0].querySelector('.comment-locale')?.textContent"), '中文');

  // Empty state on an article with zero comments.
  await openPage(chrome, siteUrl, '/blog/empty-comments/');
  await until("document.querySelector('[data-article-comments]')?.dataset.state === 'ready'", 'empty comments loaded');
  assert.equal(await evaluate(shown('[data-comments-empty]')), true);
  assert.equal(await evaluate(shown('[data-comments-form]')), true);

  // Error + Retry state.
  commentMode.state = 'error';
  await openPage(chrome, siteUrl, '/blog/empty-comments/');
  await until("document.querySelector('[data-article-comments]')?.dataset.state === 'error'", 'error state shown');
  assert.equal(await evaluate(shown('[data-comments-retry]')), true);
  commentMode.state = 'ok';
  await click('[data-comments-retry]');
  await until("document.querySelector('[data-article-comments]')?.dataset.state === 'ready'", 'recovered after retry');

  // Graceful fallback when post_comments table does not exist yet (migration pending).
  commentMode.state = 'missing';
  await openPage(chrome, siteUrl, '/blog/browser-fixture/');
  await until("document.querySelector('[data-article-comments]')?.dataset.state === 'not-ready'", 'graceful not-ready state');
  assert.equal(await evaluate(shown('[data-comments-form]')), false, 'form hidden when table missing');
  assert.equal(await evaluate(shown('[data-comments-retry]')), false, 'no scary retry button when migration pending');
  commentMode.state = 'ok';

  // --- 2. Console workflows: shortcuts, paste & drag-drop image upload, wide-screen split modes, mobile fallback ---
  await setViewport(1440, 900);
  await openPage(chrome, siteUrl, '/ideas/admin/#articles');
  await signIn(chrome);
  await until(shown('[data-articles-editor]'), 'articles editor ready');
  await evaluate("window.violations = []; document.addEventListener('securitypolicyviolation', (e) => window.violations.push(e.violatedDirective + ' ' + e.blockedURI), true)");

  // Console comment moderation renders the 3 comments and deletes one.
  await until("document.querySelectorAll('[data-comments-mod-list] li').length === 3", 'console moderation list loaded');
  await evaluate("document.querySelector('[data-comments-mod-list] li button.console-danger').click()");
  await until("document.querySelector('[data-confirm-dialog]').open", 'delete comment confirm dialog');
  await click('[data-confirm-action]');
  await until("document.querySelectorAll('[data-comments-mod-list] li').length === 2", 'comment deleted from console');

  // Open existing bilingual article and test Cmd/Ctrl+B, I, K, S.
  await click('[data-article-key="browser-fixture"] .console-item-open');
  await until("document.querySelector('[data-article-sheet]').open && document.querySelector('#article-body-zh').value.includes('第一')", 'article sheet open');
  await evaluate(`(() => {
    const area = document.querySelector('#article-body-zh');
    area.focus();
    const pos = area.value.indexOf('测试文字');
    area.setSelectionRange(pos, pos + 4);
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }));
  })()`);
  assert.match(await evaluate("document.querySelector('#article-body-zh').value"), /\*\*测试文字\*\*/, 'Ctrl+B bolds selection');
  await evaluate(`(() => {
    const area = document.querySelector('#article-body-zh');
    const pos = area.value.indexOf('一段');
    area.setSelectionRange(pos, pos + 2);
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', ctrlKey: true, bubbles: true, cancelable: true }));
  })()`);
  assert.match(await evaluate("document.querySelector('#article-body-zh').value"), /\*一段\*/, 'Ctrl+I italicizes selection');
  await evaluate(`(() => {
    const area = document.querySelector('#article-body-zh');
    const pos = area.value.indexOf('这里');
    area.setSelectionRange(pos, pos + 2);
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
  })()`);
  assert.match(await evaluate("document.querySelector('#article-body-zh').value"), /\[这里\]\(https:\/\/\)/, 'Ctrl+K wraps link');

  // Ctrl+S flushes save immediately (well under the 2s debounce) and shows save toast.
  await evaluate("document.querySelector('#article-body-zh').dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }))");
  await until(text('[data-article-save-toast]') + " === '已保存草稿'", 'Ctrl+S flushed save and showed toast', 3_000);
  assert.ok(consoleDatabase.drafts.some((d) => d.kind === 'article' && d.item_key === 'browser-fixture'), 'draft saved immediately by Ctrl+S');

  // Clipboard paste image upload + drag-and-drop image upload on textarea.
  const pngB64 = await picture();
  await evaluate(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(pngB64)}), (c) => c.charCodeAt(0));
    const file = new File([bytes], 'clip.png', { type: 'image/png' });
    const dt = new DataTransfer(); dt.items.add(file);
    const area = document.querySelector('#article-body-zh');
    area.focus(); area.setSelectionRange(area.value.length, area.value.length);
    const ev = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: dt });
    area.dispatchEvent(ev);
  })()`);
  await until("document.querySelector('#article-body-zh').value.includes('/images/posts/browser-fixture/')", 'pasted image inserted', 15_000);
  assert.ok([...consoleDatabase.uploads.keys()].some((k) => k.startsWith('posts/browser-fixture/')), 'pasted image uploaded to bucket');

  await evaluate(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(pngB64)}), (c) => c.charCodeAt(0));
    const file = new File([bytes], 'drop.png', { type: 'image/png' });
    const dt = new DataTransfer(); dt.items.add(file);
    const area = document.querySelector('#article-body-zh');
    const over = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperty(over, 'dataTransfer', { value: dt });
    area.dispatchEvent(over);
    window.dropActiveDuringDrag = document.querySelector('[data-article-dropzone="zh"]').dataset.dropActive;
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: dt });
    area.dispatchEvent(drop);
  })()`);
  assert.equal(await evaluate('window.dropActiveDuringDrag'), 'true', 'drop highlight shown during dragover');
  await until("document.querySelector('[data-article-dropzone=\"zh\"]').dataset.dropActive === undefined && (document.querySelector('#article-body-zh').value.match(/\\/images\\/posts\\/browser-fixture\\//g) || []).length >= 2", 'dropped image uploaded and inserted', 15_000);

  // Wide-screen split views: bilingual side-by-side & live preview.
  await setViewport(2560, 1300);
  await click('[data-article-layout] [value="bilingual"]');
  await until("document.querySelector('[data-article-sheet]').dataset.layout === 'bilingual' && !document.querySelector('[data-article-panel=\"zh\"]').hidden && !document.querySelector('[data-article-panel=\"en\"]').hidden", 'bilingual side-by-side active');
  assert.equal(await evaluate("document.querySelector('[data-article-panel=\"en\"]').getBoundingClientRect().left > document.querySelector('[data-article-panel=\"zh\"]').getBoundingClientRect().left"), true, 'zh left, en right');

  await click('[data-article-layout] [value="preview"]');
  await until("document.querySelector('[data-article-sheet]').dataset.layout === 'preview' && !!document.querySelector('[data-article-live-frame]')?.contentDocument?.querySelector('h1')?.textContent", 'live preview rendered');
  assert.equal(await evaluate("document.querySelector('[data-article-live-frame]').contentDocument.querySelector('h1').textContent"), '双语测试文章');
  await evaluate(`(() => {
    const title = document.querySelector('#article-title-zh');
    title.value = '实时更新后的标题';
    title.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await until("document.querySelector('[data-article-live-frame]')?.contentDocument?.querySelector('h1')?.textContent === '实时更新后的标题'", 'live preview refreshed after edit', 5_000);
  assert.deepEqual(await evaluate('window.violations'), [], 'zero CSP violations in live preview');

  // Narrow / mobile viewport (<1280px & 390px) falls back to single-column tab mode with zero horizontal overflow.
  await setViewport(390, 844);
  await until("document.querySelector('[data-article-sheet]').dataset.layout === 'single' && getComputedStyle(document.querySelector('[data-article-layout]')).display === 'none'", 'mobile fallback to single column');
  assert.equal(await evaluate("document.querySelector('[data-article-panel=\"en\"]').hidden && document.querySelector('[data-article-live-preview]').hidden"), true);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true, 'no horizontal overflow at 390px');
  await click('[data-article-close]');

  // --- 3. Ideas editor Cmd/Ctrl+Enter quick publish ---
  await setViewport(1440, 900);
  await openPage(chrome, siteUrl, '/ideas/admin/#ideas');
  await until(shown('#ideas-body'), 'ideas compose ready');
  await evaluate(`(() => {
    const area = document.querySelector('#ideas-body');
    area.value = '快捷键直接发布的一条灵感';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
  })()`);
  await until("document.querySelector('[data-feed]')?.textContent.includes('快捷键直接发布的一条灵感')", 'Ctrl+Enter published idea');

  assert.deepEqual(chrome.pageErrors, [], 'zero uncaught page errors');
  console.log('Browser test (comments & workflow) passed: article comments (populated, bilingual shared thread, validation, honeypot, cooldown, empty, error/retry, pending-migration fallback), console comment moderation, article editor shortcuts (B/I/K/S), paste & drag-drop image uploads, 2560/1440 wide-screen bilingual & live-preview split modes, 390px fallback, and Ideas Ctrl+Enter quick submit.');
} finally {
  if (chrome) await chrome.close();
  siteServer?.close();
  supabaseServer.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
