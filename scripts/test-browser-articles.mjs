// Browser test group: 文章, the owner's console writing, editing, publishing, taking offline and deleting articles, and
// last, publishing right after typing in List100, 没用的小玩意 and 关于 (tests/editor-flush-checks.mjs) and List100's
// completion date (tests/list100-date-checks.mjs), which need the same stand-ins. It runs in a process of its own,
// beside the other groups (scripts/browser-tests.mjs runs every one at once), with its own stand-ins, built site and
// Chrome (tests/browser-kit.mjs). main is the App's GitHub stand-in, with a live article that has two commits and an
// offline one with an image; a commit is live on the site at once.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createHash, generateKeyPairSync } from 'node:crypto';
import assert from 'node:assert/strict';
import { createConsoleDatabase, createGitHubStandIn } from '../tests/console-stand-ins.mjs';
import { createActionsStandIn } from '../tests/console-actions-stand-in.mjs';
import {
  buildSite, chromePath, fixtureCover, fixtureMain, open as openPage, press as pressed, shown, signIn, startChrome, startSupabase, text, wait,
} from '../tests/browser-kit.mjs';
import { createHandler } from '../supabase/functions/console-publish/handler.ts';
import { freshPage, lossChecks } from '../tests/article-loss-checks.mjs';
import { clockScript } from '../tests/browser-clock.mjs';
import { discardChecks } from '../tests/editor-discard-checks.mjs';
import { flushChecks } from '../tests/editor-flush-checks.mjs';
import { dateChecks } from '../tests/list100-date-checks.mjs';

if (!chromePath) {
  if (process.env.CI) throw new Error('The browser test needs Chrome or Chromium in CI; set CHROME_PATH.');
  console.log('Browser test (articles) skipped: no Chrome or Chromium found (set CHROME_PATH to run it).');
  process.exit(0);
}

const repository = 'KosaTomoro/kosatomoro.github.io';
const appKey = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const consoleDatabase = createConsoleDatabase();
const appGitHub = createGitHubStandIn({
  repository, appId: '424242', publicKey: appKey.publicKey, first: 'Start the fixture site (#1)',
  files: {
    ...fixtureMain,
    'src/content/blog/browser-fixture.md': '---\ntitle: "Browser fixture"\ndescription: "Browser test fixture"\ndate: "2026-02-01"\ncategory: 技术\ntags: [fixture-tag]\ndraft: false\n---\n\n## Code\n\n```js\nconsole.log("copied");\n```\n',
    'src/content/blog/offline-fixture.md': '---\ntitle: "Offline fixture"\ndescription: "An article taken offline"\ndate: "2026-01-20"\ncategory: 生活\ntags: []\ndraft: true\n---\n\nText of an article taken offline.\n',
    'public/images/posts/offline-fixture/figure.png': fixtureCover,
    'src/data/tags.json': '{}\n',
  },
});
// An earlier version of the fixture article, so its history has two commits.
appGitHub.addCommit('Edit the browser fixture (#2)', { 'src/content/blog/browser-fixture.md': appGitHub.head().tree.get('src/content/blog/browser-fixture.md').replace('Browser test fixture', 'The browser test fixture') });

// GitHub's anonymous API, the runs long finished, and the live site, which serves main's head: as Chrome hands both to
// this script.
const github = { reads: [] };
const actions = createActionsStandIn({ repository, commits: () => appGitHub.commits });
const restCommit = (commit) => ({
  sha: commit.oid, commit: { message: commit.message, committer: { date: commit.date }, author: { date: commit.date }, verification: { verified: commit.committer === 'web-flow' } },
  author: { login: commit.author, type: commit.author.endsWith('[bot]') ? 'Bot' : 'User' }, committer: { login: commit.committer },
});
function githubAnswer(url) {
  const headers = {
    'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset',
    'X-RateLimit-Limit': '60', 'X-RateLimit-Remaining': '52', 'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 1800), 'Content-Type': 'application/json; charset=utf-8',
  };
  const path = url.pathname.replace(`/repos/${repository}`, '');
  const later = Date.now() + 3_600_000;
  if (path === '/actions/workflows/deploy.yml/runs') {
    const runs = actions.list(later);
    return { status: 200, headers, body: { total_count: runs.length, workflow_runs: runs } };
  }
  const jobs = path.match(/^\/actions\/runs\/(\d+)\/jobs$/);
  if (jobs) return { status: 200, headers, body: { total_count: 3, jobs: actions.jobs(jobs[1], later) } };
  // An article's history: the commits that changed a file, newest first; and a file as a commit has it, raw.
  if (path === '/commits') {
    const file = url.searchParams.get('path');
    const commits = [...appGitHub.commits].reverse().filter((commit) => !file || commit.paths.includes(file));
    return { status: 200, headers, body: commits.slice(0, Number(url.searchParams.get('per_page') ?? 30)).map(restCommit) };
  }
  const contents = path.match(/^\/contents\/(.+)$/);
  if (contents) {
    const commit = appGitHub.commits.find((item) => item.oid === url.searchParams.get('ref'));
    const file = contents[1].split('/').map(decodeURIComponent).join('/');
    if (!commit?.tree.has(file)) return { status: 404, headers, body: { message: 'Not Found' } };
    return { status: 200, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }, body: String(commit.tree.get(file)) };
  }
  return { status: 404, headers, body: { message: `Unexpected request ${url.pathname}` } };
}
const siteAnswer = () => ({
  status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
  body: `<!DOCTYPE html><html lang="zh-CN" data-theme="dark"><head><meta charset="utf-8"><title>控制台（替身）</title></head><body><div class="console" data-ideas-editor data-repo="${repository}" data-commit="${appGitHub.head().oid}" data-view="gate">stand-in</div></body></html>`,
});

let consoleFunction = null;
// How long ago the owner signed in, as the next session says it.
const session = { signedInHoursAgo: 0 };
const supabase = await startSupabase({ database: consoleDatabase, publish: () => consoleFunction, signedInHoursAgo: () => session.signedInHoursAgo });
const root = resolve('.');
let site;
let chrome;
try {
  site = await buildSite(root, { PUBLIC_SUPABASE_URL: supabase.url, PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', GITHUB_SHA: appGitHub.commits[0].oid });
  const env = (name) => ({ SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_test' }), CONSOLE_GITHUB_APP_ID: '424242', CONSOLE_GITHUB_PRIVATE_KEY: appKey.privateKey })[name];
  // A publish function, this one or an older one, on the same stand-ins.
  const create = (make) => make({
    env, origins: [site.url], githubApi: 'https://github.test', log: () => {},
    fetch: (input, init) => (new URL(typeof input === 'string' ? input : input.url).origin === 'https://github.test' ? appGitHub.fetch(input, init) : fetch(input, init)),
  });
  const currentFunction = create(createHandler);
  consoleFunction = currentFunction;
  const oldFunction = create;
  chrome = await startChrome(join(site.work, 'chrome-profile'));
  const { send, evaluate, until } = chrome;
  // What the checks of lost writing hold back or fail of the console's requests to Supabase.
  const holds = [];
  chrome.on('Fetch.requestPaused', ({ requestId, request }) => {
    const url = new URL(request.url);
    if (request.url.startsWith(supabase.url)) {
      const hold = request.method !== 'OPTIONS' && holds.find((item) => item.match(url.pathname, request.postData ?? ''));
      if (hold?.fail) return void setTimeout(() => void send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' }), hold.ms ?? 0);
      return void setTimeout(() => void send('Fetch.continueRequest', { requestId }), hold ? hold.ms : 0);
    }
    if (url.hostname === 'api.github.com') github.reads.push(url.pathname + url.search);
    const answer = url.hostname === 'kosatomoro.space' ? siteAnswer() : githubAnswer(url);
    void send('Fetch.fulfillRequest', {
      requestId, responseCode: answer.status, responseHeaders: Object.entries(answer.headers).map(([name, value]) => ({ name, value })),
      body: Buffer.from(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body)).toString('base64'),
    });
  });
  await send('Fetch.enable', { patterns: ['https://api.github.com/*', 'https://kosatomoro.space/*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
  // A native dialog (a page left with unsaved text raises one) would hold every later command: it is answered, and
  // open() fails on it.
  const dialogs = [];
  chrome.on('Page.javascriptDialogOpening', ({ type, message }) => {
    dialogs.push(`${type}: ${message}`);
    void send('Page.handleJavaScriptDialog', { accept: true });
  });
  async function open(path) {
    const asked = dialogs.length;
    await openPage(chrome, site.url, path);
    assert.deepEqual(dialogs.slice(asked), [], `leaving the page for ${path} asked first: it held text not saved yet`);
  }

  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const press = (scope, label) => evaluate(pressed(scope, label));
  const type = (selector, value) => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const value = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
  async function waitFor(check, label, timeout = 15_000) {
    const deadline = Date.now() + timeout;
    while (!check()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label);
      await wait(100);
    }
  }
  const dialogOpen = "document.querySelector('[data-confirm-dialog]').open";
  async function answer(choice, label) {
    await until(dialogOpen, `the question before ${label}`);
    // The page gets the answer with the dialog's close event, a moment after it closes: a question asked at once, as
    // only a test can, would be answered by that event.
    await evaluate("(() => { window.answered = false; document.querySelector('[data-confirm-dialog]').addEventListener('close', () => { window.answered = true; }, { once: true }); })()");
    await click(choice === 'yes' ? '[data-confirm-action]' : '[data-confirm-cancel]');
    await until(`window.answered && !${dialogOpen}`, `the answer to the question before ${label}`);
  }
  async function undoNewest(label) {
    await open('/ideas/admin/#history');
    await until(text('[data-history-list] li:first-child button.console-danger') + " === '撤回'", 'the undo button in 发布记录');
    await press('[data-history-list] li:first-child', '撤回');
    await answer('yes', label);
  }
  const publishSheetOpen = "document.querySelector('[data-publish-sheet]').open";
  const publishTitle = text('[data-publish-title]');
  // Each change's own label (an article's 更新于 box has a label of its own, below it).
  const checklist = "[...document.querySelectorAll('[data-publish-items] li > label')].map((label) => label.firstChild.textContent)";
  const leavingAsks = "(() => { const event = new Event('beforeunload', { cancelable: true }); dispatchEvent(event); return event.defaultPrevented; })()";
  const sql = (file) => `在 Supabase 的 SQL Editor 执行 ${file}`;
  const redeploy = '用原来的部署命令重新部署一次发布函数 console-publish';
  const hoursAgo = (hours) => new Date(Date.now() - hours * 60 * 60_000).toISOString();
  /** A picture drawn in the page and encoded by Chrome, so it is a real image: its bytes as base64. */
  const picture = (width, height, type, label = 'stand-in') => evaluate(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = ${width};
    canvas.height = ${height};
    const context = canvas.getContext('2d');
    const gradient = context.createLinearGradient(0, 0, ${width}, ${height});
    gradient.addColorStop(0, '#b8562f');
    gradient.addColorStop(1, '#e7c76a');
    context.fillStyle = gradient;
    context.fillRect(0, 0, ${width}, ${height});
    context.fillStyle = '#2b2620';
    context.font = '64px sans-serif';
    context.fillText(${JSON.stringify(label)}, 48, 120);
    const blob = await new Promise((done) => canvas.toBlob(done, '${type}', 0.9));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  })()`);

  await open('/ideas/admin/#articles');
  await signIn(chrome);

  // 1. 文章 waits for its updates and says which: the Phase 4 function and the Phase 4 database, alone and together;
  //     with each, List100 and 关于 work as far as the mix allows.
  const articlesNotice = text('[data-articles-notice]');
  const articlesTail = '下面是网站上现在的文章，只能查看；其他分区照常。';
  const articlesSql = sql('20261227000000_console_articles.sql');
  const phase4Commit = spawnSync('git', ['log', '--diff-filter=A', '--format=%H', '--', 'supabase/migrations/20261226000000_console_about.sql'], { cwd: root, encoding: 'utf8' }).stdout.trim().split('\n').at(-1);
  assert.match(phase4Commit, /^[0-9a-f]{40}$/, 'the commit that brought the Phase 4 function is in the history');
  for (const file of ['console-publish/handler.ts', 'console-publish/content.ts', 'console-publish/github.ts', 'console-publish/config.ts', 'console-publish/images.ts', '_shared/content-schema.ts', '_shared/dates.ts']) {
    const shown = spawnSync('git', ['show', `${phase4Commit}:supabase/functions/${file}`], { cwd: root, encoding: 'utf8' });
    assert.equal(shown.status, 0, shown.stderr);
    mkdirSync(join(site.work, 'phase4', file, '..'), { recursive: true });
    writeFileSync(join(site.work, 'phase4', file), shown.stdout);
  }
  const { createHandler: createPhase4Handler } = await import(pathToFileURL(join(site.work, 'phase4/console-publish/handler.ts')).href);
  const articleVersions = [
    ['this function, the Phase 4 database', currentFunction, 4, `文章还不能编辑，还差一步：${articlesSql}。${articlesTail}`],
    ['the Phase 4 function, the new database', oldFunction(createPhase4Handler), 5, `文章还不能编辑，还差一步：${redeploy}。${articlesTail}`],
    ['the Phase 4 function, the Phase 4 database', oldFunction(createPhase4Handler), 4, `文章还不能编辑，还差两步：① ${articlesSql}；② ${redeploy}。${articlesTail}`],
  ];
  for (const [label, handler, phase, says] of articleVersions) {
    consoleFunction = handler;
    consoleDatabase.setPhase(phase);
    await open('/ideas/admin/#articles');
    await until(shown('[data-articles-static]') + ' && ' + articlesNotice + ' === ' + JSON.stringify(says), '文章 with ' + label);
    assert.ok(!(await evaluate(shown('[data-articles-editor]'))), label + ': nothing to edit');
    await open('/ideas/admin/#about');
    await until(shown('[data-about-editor]'), '关于 with ' + label);
    await open('/ideas/admin/#list100');
    await until(shown('[data-list100-editor]'), 'List100 with ' + label);
  }
  consoleFunction = currentFunction;
  consoleDatabase.setPhase(5);
  consoleDatabase.drafts.length = 0;

  // 2. Writing a new article: the address first, then the text, saved two seconds after typing stops as a draft of the
  //     whole files; raw HTML is refused with its line; the tools insert Markdown; a new Chinese tag on a translated
  //     article asks for its English name; the headings must match across the languages.
  const articleState = text('[data-article-state]');
  const articleSheetOpen = "document.querySelector('[data-article-sheet]').open";
  const articleDraft = (slug) => consoleDatabase.drafts.find((draft) => draft.kind === 'article' && draft.item_key === slug && !draft.deleted_at);
  const articleSaved = articleState + "?.includes('已自动保存')";
  const problems = (language) => `[...document.querySelectorAll('[data-article-problems="${language}"] li')].map((item) => item.textContent)`;
  const articlePublishable = "!document.querySelector('[data-article-publish]').disabled";
  await open('/ideas/admin/#articles');
  await until(shown('[data-articles-editor]') + ' && ' + articlesNotice + " === '改动会自动存成私人草稿，只有你能看到。新图片先放在私有的存储里，发布时和文章一起提交。'", 'the 文章 editor');
  assert.equal(await evaluate("[...document.querySelectorAll('[data-article-list] li')].map((row) => `${row.dataset.articleKey}:${row.dataset.articleStatus}`).join()"), 'browser-fixture:live,offline-fixture:offline');
  await click('[data-article-add]');
  await until(articleSheetOpen + " && document.activeElement === document.querySelector('#article-slug')", 'the new article, its address first');
  await type('#article-slug', 'Bad Slug');
  await until(text('[data-article-error="slug"]') + " === '地址要小写字母开头，只用小写字母、数字和连字符，最多 60 个字符，也不能是 category 或 page。'", 'an address that cannot be one');
  await type('#article-slug', 'browser-fixture');
  await until(text('[data-article-error="slug"]') + " === '这个地址已经有文章或草稿在用了，换一个。'", 'an address taken');
  await type('#article-slug', 'console-new');
  await click('[data-article-tabs] [value="zh"]');
  await type('#article-title-zh', '控制台新文章');
  await type('#article-description-zh', '从控制台写的文章，<i>不是</i>标签。');
  await type('#article-body-zh', '第一段，有 <b>HTML</b>。\n\n## 小标题\n\n正文。');
  await wait(800);
  assert.equal(articleDraft('console-new'), undefined, 'nothing is saved while typing');
  await until(articleSaved, 'the autosave', 8_000);
  assert.deepEqual([articleDraft('console-new').base, articleDraft('console-new').data.en], [null, null], 'a new article: no base, no English');
  assert.match(articleDraft('console-new').data.zh, /^---\ntitle: "控制台新文章"\ndescription: "从控制台写的文章，<i>不是<\/i>标签。"\ndate: "\d{4}-\d{2}-\d{2}"\ncategory: 技术\ntags: \[\]\ndraft: false\n---\n\n第一段，有 <b>HTML<\/b>。/, 'written as the site\'s template writes an article');
  await until(problems('zh') + ".join('|') === '第 1 行：不能写 HTML 标签（<b>），请用 Markdown。|第 1 行：不能写 HTML 标签（</b>），请用 Markdown。' && document.querySelector('[data-article-publish]').disabled", 'raw HTML refused, with its line in the box');
  // A problem's line is a button that selects that line.
  await evaluate("document.querySelector('[data-article-problems=\"zh\"] button').click()");
  assert.equal(await evaluate("document.activeElement.id + ':' + document.activeElement.value.slice(document.activeElement.selectionStart, document.activeElement.selectionEnd)"), 'article-body-zh:第一段，有 <b>HTML</b>。');
  await evaluate("(() => { const area = document.querySelector('#article-body-zh'); area.setSelectionRange(6, 17); document.querySelector('[data-article-toolbar=\"zh\"] [data-md=\"bold\"]').click(); })()");
  assert.equal(await value('#article-body-zh'), '第一段，有 **<b>HTML</b>**。\n\n## 小标题\n\n正文。', 'the bold tool wraps the selection');
  await type('#article-body-zh', '第一段，有**粗体**。\n\n## 小标题\n\n正文。');
  await until(problems('zh') + '.length === 0 && ' + articlePublishable, 'publishable once the HTML is gone');
  // A tag with completion from main's tags, and a new Chinese one.
  await click('[data-article-tabs] [value="settings"]');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-article-tag-list] option')].map((option) => option.value)"), ['fixture-tag'], 'main\'s tags complete');
  await type('#article-tags', 'fixture-tag,新标签,');
  await until("[...document.querySelectorAll('[data-article-tag-chips] [data-tag]')].map((chip) => chip.dataset.tag).join() === 'fixture-tag,新标签'", 'two tags');
  assert.ok(!(await evaluate(shown('[data-article-tag-names]'))), 'no English names asked for an article without English');
  // English: the same headings, and English names for the tags that need one.
  await click('[data-article-tabs] [value="en"]');
  await click('[data-article-english-toggle]');
  await until(shown('#article-title-en'), 'the English fields');
  await type('#article-title-en', 'A new article');
  await type('#article-description-en', 'Written in the console.');
  await type('#article-body-en', 'A first paragraph with **bold**.');
  await until(text('[data-article-error="body.en"]') + "?.includes('中文有 1 个二三级标题，英文有 0 个')", 'the headings must match');
  await type('#article-body-en', 'A first paragraph with **bold**.\n\n## A heading\n\nText.');
  await click('[data-article-tabs] [value="settings"]');
  await until(shown('[data-article-tag-names]') + " && [...document.querySelectorAll('[data-article-tag-names] [data-tag-name]')].map((row) => row.dataset.tagName).join() === '新标签'", 'the new tag asks for its English name');
  await type('[data-tag-name="新标签"] [data-tag-input="name"]', 'New tag');
  await type('[data-tag-name="新标签"] [data-tag-input="slug"]', 'new-tag');
  await until(articlePublishable + ' && ' + articleSaved, 'publishable and saved', 8_000);
  await waitFor(() => articleDraft('console-new')?.data.tags?.新标签?.slug === 'new-tag' && articleDraft('console-new').data.en?.includes('## A heading'), 'the draft with the English version and the tag name');

  // 3. A new image: a picture of the owner's own encoded here, named by its hash and kept in the private bucket, its
  //     Markdown inserted at the caret; a save refused because another device saved first keeps the upload.
  await click('[data-article-tabs] [value="zh"]');
  await evaluate("(() => { const area = document.querySelector('#article-body-zh'); area.focus(); area.setSelectionRange(area.value.length, area.value.length); })()");
  await evaluate("document.querySelector('[data-article-toolbar=\"zh\"] [data-md=\"image\"]').click()");
  await evaluate(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(await picture(2400, 1600, 'image/png'))}), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'photo.png', { type: 'image/png' }));
    const input = document.querySelector('[data-article-image-file]');
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await until(text('[data-article-image-status]') + "?.startsWith('图片已保存（约 ')", 'the picture encoded and saved', 15_000);
  const imageUpload = () => [...consoleDatabase.uploads.keys()].find((name) => name.startsWith('posts/console-new/'));
  await waitFor(() => !!imageUpload(), 'the upload in the bucket');
  assert.match(imageUpload(), /^posts\/console-new\/[0-9a-f]{12}\.webp$/, 'named by its hash, WebP from Chrome');
  const uploadedImage = consoleDatabase.uploads.get(imageUpload());
  assert.ok(uploadedImage.bytes.length <= 512_000, 'within 500 KB');
  assert.equal(createHash('sha256').update(uploadedImage.bytes).digest('hex').slice(0, 12), imageUpload().split('/').pop().slice(0, 12));
  const imageName = imageUpload().split('/').pop();
  assert.match(await value('#article-body-zh'), new RegExp(`\\n\\n!\\[图片的内容\\]\\(/images/posts/console-new/${imageName}\\)\\n$`), 'its Markdown at the caret, the alternative text selected to type over');
  await until(articleSaved, 'saved with the image', 8_000);
  await waitFor(() => articleDraft('console-new')?.data.zh.includes(imageName), 'the draft names the image');
  const otherDevice = articleDraft('console-new');
  Object.assign(otherDevice, { revision: otherDevice.revision + 1, data: { ...otherDevice.data, zh: otherDevice.data.zh.replace('正文。', '另一台设备写的正文。') } });
  // This device's edit takes the image out as well: the upload must stay, since the draft in the database still shows it.
  await type('#article-body-zh', (await value('#article-body-zh')).replace('正文。', '这台设备写的正文。').replace(/\n\n!\[图片的内容\]\([^)]*\)/, ''));
  await until(text('[data-article-alert-text]') + " === '这份草稿在别处更新过（另一个标签页或设备）。' && " + shown('[data-article-load]'), 'the stale revision refused', 8_000);
  assert.ok(consoleDatabase.uploads.has(imageUpload()), 'the upload stays: the draft in the database still names it');
  assert.equal(await evaluate(leavingAsks), true, 'the text this save could not keep makes leaving the page ask');
  await click('[data-article-load]');
  await until("document.querySelector('[data-article-sheet]').open && document.querySelector('#article-body-zh').value.includes('另一台设备写的正文。')", 'the other device\'s version loaded', 10_000);
  assert.equal(await evaluate(leavingAsks), false, 'the other device\'s version in its place, leaving asks nothing');

  // 4. The preview: the article page's own component and styles in a frame that runs no script, filled with the
  //     screen's article: the title, the contents, the body with the new image shown from the bucket, the tags; in
  //     both languages and at each width; nothing the page's policy refuses.
  await evaluate("window.violations = []; document.addEventListener('securitypolicyviolation', (event) => window.violations.push(event.violatedDirective + ' ' + event.blockedURI), true)");
  // Opened with a click Chrome counts as the owner's own: a dialog opened without one shares the sheet's close request,
  // and one Escape would close both.
  const box = await evaluate("(() => { const button = document.querySelector('[data-article-preview]'); button.scrollIntoView({ block: 'center' }); const rect = button.getBoundingClientRect(); return [rect.x + rect.width / 2, rect.y + rect.height / 2]; })()");
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: box[0], y: box[1], button: 'left', clickCount: 1 });
  const articleFrame = "document.querySelector('[data-article-preview-frame]')?.contentDocument";
  const inArticleFrame = (expression) => evaluate(`(() => { const doc = ${articleFrame}; return ${expression}; })()`);
  await until(`(() => { const doc = ${articleFrame}; return !!doc?.querySelector('.prose img')?.src?.startsWith('data:image/webp'); })()`, 'the preview with the new image', 15_000);
  assert.deepEqual(await inArticleFrame("[doc.querySelector('h1').textContent, doc.querySelector('.article-description').textContent, doc.querySelectorAll('.article-description *').length, doc.querySelector('.article-toc a')?.textContent, doc.querySelector('.article-content').classList.contains('has-toc'), [...doc.querySelectorAll('.post-tags a')].map((tag) => tag.textContent).join(), doc.querySelectorAll('script').length, doc.documentElement.lang]"),
    ['控制台新文章', '从控制台写的文章，<i>不是</i>标签。', 0, '小标题', true, '#fixture-tag,#新标签', 0, 'zh-CN'], 'the owner\'s text shown as text');
  assert.equal(await evaluate("document.querySelector('[data-article-preview-frame]').getAttribute('sandbox')"), 'allow-same-origin', 'the frame runs no script');
  assert.deepEqual(await inArticleFrame("[doc.querySelector('.article-toc').open, doc.defaultView.getComputedStyle(doc.querySelector('.article-sidebar')).position]"), [true, 'static'], 'the contents open beside the text, not pushed down by the page\'s sticky rail');
  await click('[data-article-preview-locale] [value="en"]');
  await until(`(() => { const doc = ${articleFrame}; return doc?.querySelector('h1')?.textContent === 'A new article' && doc.documentElement.lang === 'en'; })()`, 'the English preview');
  assert.equal(await inArticleFrame("[...doc.querySelectorAll('.post-tags a')].map((tag) => tag.textContent).join()"), '#fixture-tag,#New tag', 'the tags\' English names');
  await click('[data-article-preview-width] [value="390"]');
  await until(`document.querySelector('[data-article-preview-frame]')?.style.width === '390px' && ${articleFrame}?.querySelector('.article-toc')?.open === false`, 'the phone width, the contents closed as on the page');
  for (const phase of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: phase, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until("!document.querySelector('[data-article-preview-sheet]').open && document.querySelector('[data-article-sheet]').open && document.activeElement === document.querySelector('[data-article-preview]')", 'Escape closes the preview alone, the focus back on 预览');
  assert.deepEqual(await evaluate('window.violations'), [], 'nothing refused by the page\'s policy');

  // 5. History and restore: an article's commits read anonymously from GitHub, one read for each file; a version
  //     shown, then restored as a draft whose base stays main's file, so the publish still checks main; only the line
  //     the version changes differs.
  await click('[data-article-close]');
  await evaluate("(() => { const row = document.querySelector('[data-article-key=\\\"browser-fixture\\\"] .console-item-open'); row.focus(); row.click(); })()");
  await until(articleSheetOpen + " && document.querySelector('#article-title-zh').value === 'Browser fixture'", 'a live article open');
  for (const phase of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: phase, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until(`!${articleSheetOpen} && document.activeElement?.closest('[data-article-key]')?.dataset.articleKey === 'browser-fixture'`, 'Escape closes the sheet, the focus back on its article');
  await click('[data-article-key="browser-fixture"] .console-item-open');
  await until(articleSheetOpen + ' && ' + shown('[data-article-history]') + " && document.querySelector('#article-title-zh').value === 'Browser fixture'", 'a live article with its history');
  const historyReads = github.reads.length;
  const historyRequests = () => github.reads.slice(historyReads).filter((read) => read.includes('/commits?') && read.includes('path='));
  await click('[data-article-history]');
  await until("document.querySelector('[data-article-history-sheet]').open && document.querySelectorAll('[data-article-history-list] li').length === 2", 'its two commits');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-article-history-list] li h3')].map((item) => item.textContent)"), ['Edit the browser fixture (#2)', 'Start the fixture site (#1)']);
  assert.deepEqual(historyRequests().map((read) => decodeURIComponent(read.split('path=')[1])), ['src/content/blog/browser-fixture.md', 'src/content/en/browser-fixture.md'], 'one anonymous read for each file');
  await evaluate("document.querySelectorAll('[data-article-history-list] li')[1].querySelector('button').click()");
  await until(shown('[data-article-version]') + " && document.querySelector('[data-article-version-files] pre')?.textContent.includes('description: \"Browser test fixture\"')", 'the older version shown');
  await click('[data-article-restore]');
  await until("!document.querySelector('[data-article-history-sheet]').open && " + text('[data-article-alert-text]') + " === '已经恢复成这个版本，存成了草稿；看过没问题再发布。'", 'restored as a draft');
  await waitFor(() => articleDraft('browser-fixture')?.data.zh.includes('description: "Browser test fixture"'), 'the draft holds the older version');
  const fixtureBefore = appGitHub.head().tree.get('src/content/blog/browser-fixture.md');
  assert.equal(articleDraft('browser-fixture').base.zh, fixtureBefore, 'its base is main\'s file');
  // Lines a draft has that a file lacks, and the other way round.
  const linesAdded = (draft, file) => draft.split('\n').filter((line) => !file.split('\n').includes(line));
  assert.deepEqual([linesAdded(articleDraft('browser-fixture').data.zh, fixtureBefore), linesAdded(fixtureBefore, articleDraft('browser-fixture').data.zh)], [['description: "Browser test fixture"'], ['description: "The browser test fixture"']], 'the one line the version changes');
  await click('[data-article-close]');

  // 6. Deleting an article taken offline, in one publish with the new article and the restored version: the question
  //     says what goes; the deletion needs a sign-in within twelve hours (a stale one is refused before any commit and
  //     the sheet offers 重新登录); ticking 更新于 for the live article adds today's date and nothing else; one commit
  //     carries the new article's files, its image and its tag's English name, the edited file, and the other article
  //     deleted with its whole image folder; followed to live; the upload leaves the bucket.
  await click('[data-article-key="offline-fixture"] .console-item-open');
  await until(articleSheetOpen + ' && ' + shown('[data-article-delete]') + ' && ' + shown('[data-article-visibility]'), 'delete offered for an article offline');
  assert.equal(await evaluate(text('[data-article-visibility]')), '重新上线');
  await click('[data-article-delete]');
  await until("document.querySelector('[data-confirm-dialog]').open && document.querySelector('[data-confirm-question]').textContent.includes('删除《Offline fixture》？会从仓库删掉它的中文文件，以及它的 1 张图片')", 'the question says what goes');
  await answer('yes', 'the deletion');
  await waitFor(() => { const draft = articleDraft('offline-fixture'); return !!draft && draft.data.zh === null && draft.data.en === null; }, 'the deletion as a draft');
  await click('[data-article-close]');
  session.signedInHoursAgo = 13;
  await evaluate("localStorage.clear(), true");
  await open('/ideas/admin/#articles');
  await until(shown('[data-login]'), 'signed out');
  await click('[data-login]');
  await until(shown('[data-articles-editor]'), 'signed in thirteen hours ago, as far as the session says', 15_000);
  await click('[data-publish-open]');
  await until(publishSheetOpen + ' && ' + checklist + '.length === 3', 'the three changes in the checklist');
  assert.deepEqual(await evaluate(checklist), ['修改文章《Browser fixture》', '新文章《控制台新文章》', '删除文章《Offline fixture》'], 'by address');
  const smallOf = (label) => evaluate(`[...document.querySelectorAll('[data-publish-items] li')].find((item) => item.textContent.includes(${JSON.stringify(label)})).querySelector('small').textContent`);
  assert.equal(await smallOf('新文章'), '✓ 中文和英文都已写好 · 新图片随这次发布一起提交 · 新标签的英文名写进 tags.json');
  assert.match(await smallOf('删除文章'), /删除需要最近 12 小时内登录过/);
  assert.equal(await evaluate("document.querySelector('[data-publish-updated=\"browser-fixture\"]')?.checked"), false, 'the 更新于 box for a live article published again, off by default');
  assert.equal(await evaluate("document.querySelector('[data-publish-updated=\"console-new\"]')"), null, 'none for an article not live yet');
  await click('[data-publish-updated="browser-fixture"]');
  await waitFor(() => /^updated: "\d{4}-\d{2}-\d{2}"$/m.test(articleDraft('browser-fixture')?.data.zh ?? ''), 'today\'s date in the draft');
  const fixtureAdded = linesAdded(articleDraft('browser-fixture').data.zh, fixtureBefore);
  assert.equal(fixtureAdded.length, 2, 'the date line added, besides the restored line');
  assert.equal(articleDraft('browser-fixture').data.zh.split('\n').indexOf(fixtureAdded.find((line) => line.startsWith('updated:'))), fixtureBefore.split('\n').findIndex((line) => line.startsWith('date:')) + 1, 'right after the date');
  await until(publishSheetOpen + " && document.querySelector('[data-publish-updated=\"browser-fixture\"]')?.checked", 'the box ticked');
  const commitsBeforeDelete = appGitHub.commits.length;
  await press('[data-publish-actions]', '发布 3 项');
  await until(text('[data-publish-alert]') + " === '删除文章需要最近 12 小时内登录过：请点「重新登录」，回来后再发布。没有提交。'", 'refused for a stale sign-in', 15_000);
  assert.equal(appGitHub.commits.length, commitsBeforeDelete, 'nothing committed');
  assert.equal(await evaluate("document.querySelectorAll('[data-publish-items] .console-check-flag').length"), 0, 'said once, above the list');
  session.signedInHoursAgo = 0;
  // The page leaves for GitHub and comes back: wait for the new one, or the next click could land on the old one.
  await evaluate('window.leaving = true');
  await press('[data-publish-actions]', '重新登录');
  await until(`window.leaving !== true && location.hash === '#articles' && ${shown('[data-articles-editor]')}`, 'back in 文章 after signing in again', 15_000);
  await click('[data-publish-open]');
  await until(publishSheetOpen + ' && ' + checklist + ".length === 3 && document.querySelector('[data-publish-updated=\"browser-fixture\"]')?.checked", 'the three changes still waiting, the box still ticked');
  const publishedZh = articleDraft('console-new').data.zh;
  const publishedFixture = articleDraft('browser-fixture').data.zh;
  const figureBefore = Buffer.from(appGitHub.head().tree.get('public/images/posts/offline-fixture/figure.png'));
  const askedBefore = github.reads.length;
  await press('[data-publish-actions]', '发布 3 项');
  await until(publishTitle + " === '已上线'", 'the publish live', 30_000);
  assert.equal(github.reads.length - askedBefore, 0, 'the site already served the commit, so GitHub was asked nothing');
  const articleCommit = appGitHub.head();
  assert.deepEqual(articleCommit.paths.toSorted(), [
    'public/images/posts/console-new/' + imageName, 'public/images/posts/offline-fixture/figure.png', 'src/content/blog/browser-fixture.md',
    'src/content/blog/console-new.md', 'src/content/blog/offline-fixture.md', 'src/content/en/console-new.md', 'src/data/tags.json',
  ].toSorted());
  assert.match(articleCommit.message, /^Publish from console: 3 changes\n\n- Article browser-fixture: edit\n- Article console-new: add\n- Article offline-fixture: delete\n\nConsole-Publish: /);
  assert.equal(articleCommit.tree.get('src/content/blog/console-new.md'), publishedZh, 'the new file as the draft held it');
  assert.equal(articleCommit.tree.get('src/content/blog/browser-fixture.md'), publishedFixture, 'the edited file as the draft held it');
  assert.deepEqual(JSON.parse(articleCommit.tree.get('src/data/tags.json')), { 新标签: { name: 'New tag', slug: 'new-tag' } });
  assert.ok(![...articleCommit.tree.keys()].some((path) => path.includes('offline-fixture')), 'the deleted article and its whole folder are gone');
  assert.ok(!imageUpload(), 'the upload left the bucket once on main');
  assert.match(await evaluate("document.querySelector('[data-publish-actions] a.btn-prominent').getAttribute('href')"), /^\/blog\/(browser-fixture|console-new)\/\?v=[0-9a-f]{7}$/, 'the page offered is an article\'s own');
  await click('[data-publish-close]');

  // 7. Editing a live article: one word changed rewrites only that line; 放弃修改 drops the draft.
  await open('/ideas/admin/#articles');
  await until(shown('[data-articles-editor]') + " && !!document.querySelector('[data-article-key=\"console-new\"][data-article-status=\"live\"]')", 'the new article live in the list');
  await click('[data-article-key="console-new"] .console-item-open');
  await until(articleSheetOpen + " && document.querySelector('#article-title-zh').value === '控制台新文章' && document.querySelector('#article-slug').readOnly", 'the live article, its address locked');
  assert.match(await evaluate(articleState), /^已上线 · 和网站上一致/);
  await type('#article-body-zh', (await value('#article-body-zh')).replace('第一段', '改过的第一段'));
  await until(articleSaved, 'the edit saved', 8_000);
  assert.deepEqual([linesAdded(articleDraft('console-new').data.zh, publishedZh), linesAdded(publishedZh, articleDraft('console-new').data.zh)], [['改过的第一段，有**粗体**。'], ['第一段，有**粗体**。']], 'one word, one line');
  await click('[data-article-discard]');
  await answer('yes', 'dropping the edit');
  await waitFor(() => !articleDraft('console-new'), 'the draft dropped');
  await click('[data-article-close]');

  // 8. Undo of the publish, from 发布记录: the edited file back byte for byte, the new article gone with its image
  //     folder, the deleted one back, offline as it was, its image byte for byte; the edit and the new article come back
  //     as drafts, the deletion does not.
  await undoNewest('the article publish\'s undo');
  await until(publishTitle + " === '已撤回，网站已更新'", 'the undo live', 30_000);
  const undone = appGitHub.head();
  assert.equal(undone.tree.get('src/content/blog/browser-fixture.md'), fixtureBefore, 'the file before the edit, byte for byte');
  assert.ok(![...undone.tree.keys()].some((path) => path.includes('console-new')), 'the new article and its image folder gone');
  assert.ok(Buffer.from(undone.tree.get('public/images/posts/offline-fixture/figure.png')).equals(figureBefore), 'the deleted article\'s image back, the same bytes');
  assert.match(undone.tree.get('src/content/blog/offline-fixture.md'), /^draft: true$/m, 'offline as it was');
  await waitFor(() => articleDraft('browser-fixture')?.data.zh === publishedFixture && articleDraft('console-new')?.data.zh === publishedZh, 'the edit and the new article back as drafts');
  assert.equal(articleDraft('offline-fixture'), undefined, 'a deletion does not come back as a draft');
  await click('[data-publish-close]');
  await open('/ideas/admin/#articles');
  await until("!!document.querySelector('[data-article-key=\"browser-fixture\"][data-article-status=\"changed\"]') && !!document.querySelector('[data-article-key=\"console-new\"][data-article-status=\"draft\"]')", 'the article marked as changed, the new one as a draft');
  for (const key of ['browser-fixture', 'console-new']) {
    await click(`[data-article-key="${key}"] .console-item-open`);
    await until(articleSheetOpen + ' && ' + shown('[data-article-discard]'), `the draft of ${key}`);
    await click('[data-article-discard]');
    await answer('yes', `dropping the draft of ${key}`);
    await waitFor(() => !articleDraft(key), `the draft of ${key} dropped`);
    await click('[data-article-close]');
  }

  // 9. Article images of no article with a draft leave the private bucket once they are an hour old; a recent one stays.
  const orphanPost = (name, age) => consoleDatabase.uploads.set(name, { bytes: Buffer.from(fixtureCover), type: 'image/webp', id: crypto.randomUUID(), created: hoursAgo(age) });
  orphanPost('posts/no-draft-post/aaaaaaaaaaaa.webp', 2);
  orphanPost('posts/no-draft-post/bbbbbbbbbbbb.webp', 0.1);
  await open('/ideas/admin/#articles');
  await until(shown('[data-articles-editor]'), '文章');
  await waitFor(() => !consoleDatabase.uploads.has('posts/no-draft-post/aaaaaaaaaaaa.webp'), 'the old one swept');
  assert.ok(consoleDatabase.uploads.has('posts/no-draft-post/bbbbbbbbbbbb.webp'), 'a recent one stays');

  // 10. What could lose the owner's writing or pictures (tests/article-loss-checks.mjs), each on a fresh page.
  await send('Fetch.enable', { patterns: ['https://api.github.com/*', 'https://kosatomoro.space/*', `${supabase.url}/*`].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
  const context = {
    open, evaluate, until, click, type, value, waitFor, answer, undoNewest, picture, shown, text, consoleDatabase, appGitHub, holds,
  };
  for (const [label, check] of lossChecks) {
    await freshPage(context);
    await check(context).catch((error) => { error.message = `${label}: ${error.message}`; throw error; });
  }

  // 11. Publishing right after typing in List100, 没用的小玩意 and 关于 (tests/editor-flush-checks.mjs), each on a
  //     fresh page.
  for (const [label, check] of flushChecks) {
    await check(context).catch((error) => { error.message = `${label}: ${error.message}`; throw error; });
  }

  // 12. List100's completion date: none of its own for a goal marked done, in its row or its sheet; one picked is kept
  //     until the goal leaves done (tests/list100-date-checks.mjs).
  for (const [label, check] of dateChecks) {
    await check(context).catch((error) => { error.message = `${label}: ${error.message}`; throw error; });
  }

  // 13. 放弃修改 and the console's own clean-up, in every editor (tests/editor-discard-checks.mjs), each on a fresh page.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: clockScript(Date.now()) });
  for (const [label, check] of discardChecks) {
    await check(context).catch((error) => { error.message = `${label}: ${error.message}`; throw error; });
  }

  console.log('Browser test (articles) passed: which update 文章 waits for with each function and database; a new article written with autosave, raw HTML refused with its line, the Markdown tools, tags and an English name for a new one, headings matched across the languages; a new image kept in the private bucket through a refused save; the preview in both languages and on a phone, running no script; Escape giving the focus back to the article; the history read anonymously and a version restored as a draft; one publish carrying a new article with its image and tag name, a live article marked as updated and an offline one deleted with its images once a stale sign-in was refused; an edit of one line dropped; the publish undone; orphaned article images swept; and nothing lost: an undone new article\'s pictures previewed and published again, pictures kept while a draft or an undo can want them and through a cut and paste, English dropped only once confirmed, unsaved text kept when another article is opened and never published as an older version, a new article without an address found again, a late load dropped, the publish list\'s checks following main, and the newest text published right after typing; and in List100, 没用的小玩意 and 关于 as well, the newest text published right after typing during a slow save (and a List100 status switched in its row just before), and a save that failed never published as an older version; a List100 goal marked done given no date of its own, in its row or its sheet, and one picked kept until it leaves done; and in every editor a draft gone when the console says so: a discard or an automatic clean-up that failed said, a draft whose save was never answered removed with the discard, another device\'s shown rather than left behind, and a discarded one never saved again.');
} finally {
  await chrome?.close();
  supabase.close();
  site?.close();
}
