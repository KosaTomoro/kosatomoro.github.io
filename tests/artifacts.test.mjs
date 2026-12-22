import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { builtPages, checkLinks } from './links.mjs';

const dist = resolve('dist');
const read = (path) => readFileSync(join(dist, path), 'utf8');
const pages = builtPages(dist);
const root = join(dist, 'index.html');
// The site root serves the English home, so it is checked as an English page.
const isEnglish = (file) => file === root || file.startsWith(join(dist, 'en') + sep);
// The address a built file is canonical for: dist/blog/x/index.html is /blog/x/, dist/404.html stays
// /404.html, and the root repeats the English home, whose address is /en/.
const canonicalPath = (file) => file === root ? '/en/' : '/' + relative(dist, file).split(sep).join('/').replace(/(^|\/)index\.html$/, '$1');
const primaryNav = (html) => html.match(/<nav class="primary-nav"[^>]*>([^]*?)<\/nav>/)?.[1];
// Published articles, counted from the build so new posts never need a test edit.
const articles = (prefix) => readdirSync(join(dist, prefix, 'blog'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== 'category').map((entry) => entry.name);

test('all internal links, in-page anchors, local assets and alternates resolve', () => checkLinks(dist));

test('reflection essay is published with its source link and closing line', () => {
  const html = read('blog/what-i-learned-under-pressure/index.html');
  assert.match(html, /工作这段时间，我在高压里想明白的几件事/);
  assert.match(html, /datetime="2026-09-10"/);
  assert.match(html, /href="https:\/\/www\.anthropic\.com\/claude-opus-5-5"/);
  assert.match(html, /内寻思考，放肆表达/);
  assert.match(html, /class="article-content has-toc"/);
  assert.match(html, /<body class="article-page">/);
  assert.ok(html.indexOf('class="article-toc"') < html.indexOf('class="article-reading"'), 'Table of contents should precede the reading column');
  assert.doesNotMatch(html, /class="article-end"|class="post-navigation"|感谢阅读。|订阅后续文章/);
  assert.equal((html.match(/返回文章列表/g) ?? []).length, 1);
  assert.match(read('blog/index.html'), /href="\/blog\/what-i-learned-under-pressure\/"/);
  assert.match(read('rss.xml'), /https:\/\/kosatomoro\.space\/blog\/what-i-learned-under-pressure\//);
});

test('primary navigation keeps the same order across pages and languages', () => {
  const ideasEnabled = primaryNav(read('zh/index.html'))?.includes('href="/ideas/"');
  for (const file of pages) {
    const nav = primaryNav(readFileSync(file, 'utf8'));
    assert.ok(nav, `${file}: missing primary navigation`);
    const english = isEnglish(file);
    const prefix = english ? '/en' : '';
    const hrefs = [...nav.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
    const paths = [english ? '/en/' : '/zh/', ...(ideasEnabled ? [`${prefix}/ideas/`] : []), `${prefix}/blog/`, `${prefix}/archive/`, `${prefix}/list-100/`, `${prefix}/curiosities/`];
    assert.deepEqual(hrefs.slice(0, -1), paths, file);
  }
});

// The navigation link, the configuration rendered into both Ideas pages and their indexing all follow
// src/lib/ideas-config.ts. A page that lost its configuration would offer a sign-in that cannot work.
test('Ideas navigation, page configuration and indexing agree', () => {
  const noindex = /<meta name="robots" content="noindex/;
  for (const prefix of ['', 'en/']) {
    const home = prefix ? 'en/index.html' : 'zh/index.html';
    const enabled = primaryNav(read(home))?.includes(`href="/${prefix}ideas/"`) ?? false;
    // One editor, at /ideas/admin/, writes both languages.
    for (const page of [`${prefix}ideas/index.html`, ...(prefix ? [] : ['ideas/admin/index.html'])]) {
      const html = read(page);
      // The key prefix keeps the header's single-letter data-key shortcuts from matching.
      const configured = /\sdata-url="https?:\/\/[^"]+"/.test(html) && /\sdata-key="sb_publishable_[^"]+"/.test(html);
      assert.equal(configured, enabled, `${page}: the Supabase configuration must be rendered exactly when ${home} links to Ideas`);
    }
    const timeline = read(`${prefix}ideas/index.html`);
    if (enabled) assert.doesNotMatch(timeline, /name="robots"/, `${prefix}ideas/ must be indexable when Ideas is configured`);
    else assert.match(timeline, noindex, `${prefix}ideas/ must not be indexed without Ideas`);
    // The sitemap leaves out every noindex page, which the structured data test below checks.
  }
  assert.match(read('ideas/admin/index.html'), noindex, 'ideas/admin/ must never be indexed');
  // The editor has no English twin, so it offers no language switch and no alternate address.
  assert.equal(existsSync(join(dist, 'en/ideas/admin')), false, 'the editor has one address, /ideas/admin/');
  assert.doesNotMatch(read('ideas/admin/index.html'), /hreflang="en"|class="language-switch" href=/);
});

// CI hands the Supabase variables to every step of `npm run verify`, and the deploy workflow sets
// IDEAS_EXPECTED on main. A missing repository variable, or a value that ideas-config.ts rejects (a legacy
// anon key, a URL with a path), would otherwise drop Ideas without failing a check. ideas-config.ts also
// accepts a local origin for tests, which a deployed site must never point at. The messages never print
// the values.
test('Ideas is built whenever it is configured or deployed', {
  skip: process.env.IDEAS_EXPECTED !== 'true' && !process.env.PUBLIC_SUPABASE_URL && !process.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY
    && 'Supabase variables are not set and this is not a production build',
}, () => {
  for (const [home, prefix] of [['zh/index.html', ''], ['en/index.html', '/en']]) {
    assert.ok(primaryNav(read(home))?.includes(`href="${prefix}/ideas/"`),
      `${home}: no Ideas link. Set the PUBLIC_SUPABASE_URL and PUBLIC_SUPABASE_PUBLISHABLE_KEY repository variables to values that src/lib/ideas-config.ts accepts.`);
  }
  if (process.env.IDEAS_EXPECTED !== 'true') return;
  for (const page of ['ideas/index.html', 'ideas/admin/index.html', 'en/ideas/index.html']) {
    const url = new URL(read(page).match(/\sdata-url="([^"]+)"/)?.[1] ?? 'about:blank');
    assert.ok(url.protocol === 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname),
      `${page}: a deployed site must reach Supabase over https at a public host. Check the PUBLIC_SUPABASE_URL repository variable.`);
  }
});

test('site metadata and feeds use the production origin', () => {
  for (const file of pages) {
    const html = readFileSync(file, 'utf8');
    const lang = isEnglish(file) ? 'en' : 'zh-CN';
    assert.ok(html.includes(`<html lang="${lang}" data-theme="dark">`), `${file}: language and default theme`);
    const [beforeStyles] = html.split(/<link rel="stylesheet"|<style>|<\/head>/, 1);
    assert.ok(beforeStyles.includes('<meta name="color-scheme" content="dark">'), `${file}: dark initial canvas`);
    assert.ok(beforeStyles.includes("localStorage.getItem('theme')"), `${file}: read the saved theme before styles load`);
    const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
    assert.ok(canonical, `${file}: missing canonical`);
    const url = new URL(canonical);
    assert.equal(url.origin, 'https://kosatomoro.space', `${file}: canonical origin`);
    assert.equal(decodeURIComponent(url.pathname), canonicalPath(file), `${file}: canonical must point at the page itself`);
    assert.match(html, /property="og:title"/);
    assert.match(html, /name="description"/);
    // The Ideas pages carry the Supabase origin from the environment, and ideas-config.ts accepts a local one
    // for tests; the deployed build's origin is checked above.
    assert.doesNotMatch(html.replace(/\sdata-url="[^"]*"/, ''), /zhihuijie1\.github\.io|localhost:|127\.0\.0\.1:/, `${file}: old or local origin`);
  }
  assert.doesNotMatch(read('rss.xml'), /short-link-sharding|短链接分库分表技术方案/);
  assert.match(read('rss.xml'), /Wed, 09 Sep 2026 16:00:00 GMT/);
  assert.match(read('rss.xml'), /<link>https:\/\/kosatomoro\.space\/zh\/<\/link>/);
  assert.match(read('en/rss.xml'), /<link>https:\/\/kosatomoro\.space\/en\/<\/link>/);
  assert.doesNotMatch(read('sitemap-0.xml'), /short-link-sharding/);
  assert.match(read('robots.txt'), /https:\/\/kosatomoro\.space\/sitemap-index.xml/);
});

test('home is an about page with the requested minimal navigation', () => {
  const html = read('zh/index.html');
  for (const label of ['关于', '文章', '归档', 'List100', 'GitHub']) assert.match(html, new RegExp(`>${label}(?: |<)`));
  assert.match(html, /你好，欢迎来到我的个人博客/);
  assert.match(html, /src="\/images\/avatar\.jpg"[^>]+alt="Kosa Tomoro 的头像"/);
  assert.match(html, /datetime="2002-12">2002\.12/);
  assert.match(html, /2024\.5 — 2025\.9/);
  assert.match(html, /2024\.10 — 2025\.4/);
  assert.match(html, /2025\.6 — 2026\.12/);
  const periods = [...html.matchAll(/class="experience-period">([^<]+)</g)].map((match) => match[1]);
  assert.deepEqual(periods, ['2025.6 — 2026.12', '2024.10 — 2025.4', '2024.5 — 2025.9'], 'work experience runs newest first');
  assert.equal((html.match(/\(AI4SE\)/g) ?? []).length, 2);
  assert.doesNotMatch(html, /AI4SE-Agent|profile-role|AI4SE · Agent/);
  const profile = html.match(/<aside class="about-profile"[\s\S]*?<\/aside>/)?.[0] ?? '';
  assert.doesNotMatch(profile, /github\.com/i);
  const jobs = [...profile.matchAll(/<strong class="experience-job">([^<]+) \(([^<]+)\)<\/strong><span class="experience-role">\(([^<]+)\)<\/span>/g)].map((match) => match.slice(1).join(' | '));
  assert.deepEqual(jobs, ['ByteDance | Full-time | AI4SE', 'ByteDance | Intern | AI4SE', 'HikVision | Intern | Software Engineer (Backend)']);
  assert.match(html, /<p class="intro-line">内寻思考，放肆表达。<\/p>/);
  assert.doesNotMatch(html, /在技术与生活之间，保持好奇。|class="personal-line"|class="signature"|— Kosa/);
  assert.doesNotMatch(html, /class="about-links"/);
  assert.doesNotMatch(html, /\/projects\/|fku-raft-kv|fku-balancer|把想法写成代码/);
  assert.ok(!existsSync(join(dist, 'projects/index.html')));
});

test('the site root serves the English home directly and the Chinese home lives at /zh/', () => {
  const root = read('index.html');
  // A redirect stub paints a blank page before the home appears, so the root must be the home itself.
  // Match the stub's markup rather than a word, so a post about redirects cannot trip this.
  assert.doesNotMatch(root, /<meta http-equiv="refresh"|<title>Redirecting to:/i);
  assert.doesNotMatch(root, /name="robots"/);
  assert.match(root, /<link rel="canonical" href="https:\/\/kosatomoro\.space\/en\/">/);
  assert.match(root, /<html lang="en" data-theme="dark">/);
  // The two routes bundle different stylesheets; everything else, head metadata included
  // (og:url, hreflang, x-default), must be identical. The ideas style contains '<', hence [^]*?.
  const withoutStyles = (html) => html.replace(/<link rel="stylesheet"[^>]*>/g, '').replace(/<style>[^]*?<\/style>/g, '');
  assert.equal(withoutStyles(root), withoutStyles(read('en/index.html')), 'The root should be the same page as /en/');
  assert.match(read('zh/index.html'), /<html lang="zh-CN" data-theme="dark">/);
  assert.match(read('en/index.html'), /<html lang="en" data-theme="dark">/);
  assert.match(read('zh/index.html'), /rel="alternate" hreflang="x-default" href="https:\/\/kosatomoro\.space\/en\/"/);
  assert.match(read('en/index.html'), /rel="alternate" hreflang="x-default" href="https:\/\/kosatomoro\.space\/en\/"/);
  assert.match(read('en/index.html'), /rel="alternate" hreflang="zh-CN" href="https:\/\/kosatomoro\.space\/zh\/"/);
});

test('empty categories have a helpful state and search has an index', () => {
  for (const category of ['tech', 'life', 'book-notes']) {
    const html = read(`blog/category/${category}/index.html`);
    if (html.includes('class="post-row"')) assert.doesNotMatch(html, /这里的故事，还在路上/);
    else assert.match(html, /这里的故事，还在路上/);
  }
  assert.ok(existsSync(join(dist, 'pagefind/pagefind.js')));
  assert.ok(existsSync(join(dist, 'pagefind/pagefind-entry.json')));
  assert.match(read('search/index.html'), /role="search"/);
  assert.match(read('404.html'), /页面未找到/);
});

test('trivia collection and book-review category publish in both languages', () => {
  for (const prefix of ['', 'en/']) {
    const html = read(`${prefix}curiosities/index.html`);
    assert.match(html, /class="[^"]*curiosities-page/);
    assert.match(html, prefix ? /Curiosities/ : /没用的小玩意/);
    assert.match(html, prefix ? /hreflang="zh-CN"/ : /hreflang="en"/);
    assert.match(html, new RegExp(`href="/${prefix}curiosities/"`));
    // The facts are a section of the page, under their own h2, so each fact's title is an h3.
    assert.match(html, prefix ? /<h2 id="facts-title">Small facts<\/h2>/ : /<h2 id="facts-title">小知识<\/h2>/);
    const items = [...html.matchAll(/<li class="curiosity-item">[\s\S]*?<span class="curiosity-number" aria-hidden="true">(\d+)<\/span>[\s\S]*?<h3>([^<]+)<\/h3>/g)];
    // The collection may be empty; then the page says so instead of listing nothing.
    if (items.length === 0) assert.match(html, /class="empty-state"/);
    assert.deepEqual(items.map(([, number]) => number), items.map((_, index) => String(index + 1).padStart(2, '0')));
    assert.match(read(`${prefix}blog/index.html`), new RegExp(`href="/${prefix}blog/category/book-notes/"`));
  }
  assert.ok(existsSync(join(dist, 'blog/category/book-notes/index.html')));
  assert.ok(existsSync(join(dist, 'en/blog/category/book-notes/index.html')));
});

// Videos from src/data/videos.ts: a cover served by the site, a button the script shows, and a link to YouTube.
// The page loads nothing from YouTube; the script builds the player from data-embed only after a click.
test('Curiosities videos show their own covers and contact YouTube only after a click', () => {
  for (const prefix of ['', 'en/']) {
    const html = read(`${prefix}curiosities/index.html`);
    const cards = [...html.matchAll(/<li class="video-card">([\s\S]*?)<\/li>/g)].map(([, card]) => card);
    if (!cards.length) { assert.doesNotMatch(html, /class="video-list"/); continue; }
    assert.match(html, prefix ? /<h2 id="videos-title">Videos<\/h2><p>(\d+) videos?<\/p>/ : /<h2 id="videos-title">影像<\/h2><p>(\d+) 支视频<\/p>/);
    assert.equal(Number(html.match(prefix ? /(\d+) videos?</ : /(\d+) 支视频</)[1]), cards.length, 'the count matches the cards');
    assert.ok(html.indexOf('id="videos-title"') < html.indexOf('id="facts-title"'), 'the videos come before the small facts');
    const dates = cards.map((card) => card.match(/<time datetime="(\d{4}-\d{2}-\d{2})">/)?.[1]);
    assert.deepEqual(dates, dates.toSorted().reverse(), 'videos run newest first');
    for (const card of cards) {
      const id = card.match(/data-embed="https:\/\/www\.youtube-nocookie\.com\/embed\/([\w-]{11})\?autoplay=1&amp;playsinline=1&amp;rel=0&amp;hl=(?:zh-CN|en)"/)?.[1];
      assert.ok(id, `${prefix}curiosities: each video names its youtube-nocookie player`);
      assert.match(card, new RegExp(`hl=${prefix ? 'en' : 'zh-CN'}"`), 'the player speaks the page language');
      assert.match(card, /data-title="[^"]+"/);
      assert.match(card, /<img src="\/images\/[^"]+" alt="" width="\d+" height="\d+"/, 'the cover is served by the site and sized by the build');
      assert.match(card, /<time class="video-duration" datetime="PT(?:\d+H)?(?:\d+M)?\d+S">/);
      assert.match(card, /<button class="video-cover" type="button" hidden>/, 'the cover becomes a button only when the script runs');
      assert.match(card, new RegExp(`<a class="text-link video-link" href="https://www\\.youtube\\.com/watch\\?v=${id}" target="_blank" rel="noopener noreferrer">`));
    }
    // Nothing on the page loads from YouTube or Google: no player, picture, script or preconnect.
    assert.doesNotMatch(html, /<iframe|\s(?:src|srcset)="[^"]*(?:youtube|ytimg|googlevideo|ggpht|google)/);
    assert.doesNotMatch(html, /<link\b[^>]*(?:youtube|ytimg|googlevideo|ggpht|google)/);
  }
});

test('bilingual pages, alternates, RSS and search indexes are complete', () => {
  const translated = articles('en/');
  assert.ok(translated.includes('what-i-learned-under-pressure'));
  for (const slug of translated) {
    assert.ok(articles('').includes(slug), `${slug} has an English page but no Chinese source`);
    const zh = read(`blog/${slug}/index.html`);
    const en = read(`en/blog/${slug}/index.html`);
    assert.match(zh, new RegExp(`hreflang="en" href="https://kosatomoro.space/en/blog/${slug}/"`));
    assert.match(en, new RegExp(`hreflang="zh-CN" href="https://kosatomoro.space/blog/${slug}/"`));
    assert.match(en, /data-pagefind-body/);
    assert.equal((en.match(/<h[23]\b/g) ?? []).length, (zh.match(/<h[23]\b/g) ?? []).length);
    assert.match(read('en/rss.xml'), new RegExp(`https://kosatomoro.space/en/blog/${slug}/`));
  }
  const english = read('en/blog/what-i-learned-under-pressure/index.html');
  assert.match(english, /Build a public body of work/);
  assert.match(english, /Think inward. Express freely./);
  assert.match(english, /datetime="2026-09-10"/);
  assert.doesNotMatch(english, /class="article-end"|class="post-navigation"|Thank you for reading.|Subscribe via RSS/);
  assert.equal((english.match(/Back to all posts/g) ?? []).length, 1);
  for (const prefix of ['', 'en/']) {
    assert.ok(!existsSync(join(dist, `${prefix}blog/short-link-sharding/index.html`)));
    for (const path of [`${prefix}blog/index.html`, `${prefix}archive/index.html`, `${prefix}tags/index.html`, `${prefix}rss.xml`]) {
      assert.doesNotMatch(read(path), /short-link-sharding|短链接分库分表技术方案|Sharding a URL Shortener/);
    }
  }
  const index = JSON.parse(read('pagefind/pagefind-entry.json'));
  assert.equal(index.languages['zh-cn'].page_count, articles('').length);
  assert.equal(index.languages.en.page_count, translated.length);
  const sitemap = read('sitemap-0.xml');
  assert.match(sitemap, /<loc>https:\/\/kosatomoro\.space\/zh\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/kosatomoro\.space\/en\/<\/loc>/);
  assert.doesNotMatch(sitemap, /<loc>https:\/\/kosatomoro\.space\/<\/loc>/, 'The root repeats /en/, so it should stay out of the sitemap');
  assert.doesNotMatch(sitemap, /hreflang=/, 'Locale prefixes are mixed, so the sitemap carries no hreflang pairs');
});

test('List100 publishes all confirmed entries in both languages', () => {
  for(const prefix of ['', 'en/']) {
    const html = read(`${prefix}list-100/index.html`);
    assert.equal((html.match(/class="life-item"/g) ?? []).length,16);
    assert.equal((html.match(/data-status="done"/g) ?? []).length,2);
    assert.equal((html.match(/data-status="todo"/g) ?? []).length,14);
    assert.equal((html.match(/class="status-mark"/g) ?? []).length,16);
    assert.match(html,/class="status-mark" aria-hidden="true">✓/);
    assert.match(html,/class="status-mark" aria-hidden="true">×/);
    assert.match(html, prefix ? /Release an app of my own/ : /发布一款自己的 App/);
    assert.match(html, prefix ? /Travel to Europe/ : /去欧洲旅行/);
    assert.match(html, prefix ? /Walk the Camino de Santiago in Spain/ : /走完西班牙朝圣之路/);
    assert.match(html, prefix ? /Live in another country\/region/ : /居住在其他国家\/地区/);
    assert.match(html, prefix ? /Propose to my partner and get married/ : /跟我爱人求婚并结婚/);
    assert.doesNotMatch(html,/示例条目|Illustrative entry|用 AI 做出一个|Build an AI product/);
    assert.doesNotMatch(html,/life-toolbar|data-life-filter|class="status-text"|从这里开始，留下思考与生活的记录|A place to leave a record of thoughts and everyday life/);
    assert.doesNotMatch(html,/Chip Huyen|灵感来自|Inspired by/);
    assert.doesNotMatch(html,/class="page-heading"|class="list-closing"|给未来留一点期待|THINGS TO LOOK FORWARD TO|剩下的空白|The blank lines/);
    assert.match(read(prefix ? 'en/index.html' : 'zh/index.html'),new RegExp(`href="/${prefix}list-100/"`));
  }
});

test('List100 lists finished entries first and numbers rows by position', () => {
  const rank = { done: 0, doing: 1, todo: 2 };
  for (const prefix of ['', 'en/']) {
    const html = read(`${prefix}list-100/index.html`);
    const rows = [...html.matchAll(/<li class="life-item" data-status="(done|doing|todo)">\s*<span class="life-number">(\d+)<\/span>[\s\S]*?<h2>([^<]+)</g)]
      .map(([, status, number, title]) => ({ status, number, title }));
    assert.equal(rows.length, (html.match(/class="life-item"/g) ?? []).length, 'Every row should carry a status, a number and a title');
    assert.deepEqual(rows.map(row => row.number), rows.map((_, index) => String(index + 1).padStart(2, '0')), 'Row numbers should run 01, 02, 03… without gaps');
    const statuses = rows.map(row => row.status);
    assert.deepEqual(statuses, statuses.toSorted((a, b) => rank[a] - rank[b]), 'Rows should run done, doing, todo');
    // Row 02 is ID 14: it is finished, so it moves ahead of the unfinished IDs 2–13.
    assert.deepEqual(rows.slice(0, 3).map(row => row.title), prefix
      ? ['Build a personal blog of my own', 'Find the love of my life', 'Release an app of my own']
      : ['拥有自己的个人博客', '找到人生伴侣', '发布一款自己的 App']);
    const grid = html.match(/<span class="list-progress numbered"[^>]*>((?:<span(?: class="\w+")?>\d*<\/span>){100})<\/span>/);
    assert.ok(grid, 'The numbered grid should hold exactly 100 cells');
    const cells = [...grid[1].matchAll(/<span(?: class="(\w+)")?>(\d*)<\/span>/g)].map(([, status = '', number]) => ({ status, number }));
    assert.deepEqual(cells.slice(0, rows.length), rows.map((row, index) => ({ status: row.status, number: String(index + 1) })), 'Cell N should match row N');
    assert.ok(cells.slice(rows.length).every(cell => !cell.status && !cell.number), 'Slots without an entry should stay empty');
  }
});

test('primary listing pages open directly on their controls or content', () => {
  for (const prefix of ['', 'en/']) {
    const blog = read(`${prefix}blog/index.html`);
    const archive = read(`${prefix}archive/index.html`);
    assert.doesNotMatch(blog, /class="page-heading"|文字与思考|WRITING &amp; REFLECTIONS|关于技术的探索|Notes on building things/);
    assert.doesNotMatch(archive, /class="page-heading"|按时间整理|OVER THE YEARS|慢慢记录，留下走过的路|A small record of thoughts/);
  }
});

test('pages stay light: byte budgets, scripts only where needed, sized images', () => {
  const gzip = (path) => gzipSync(readFileSync(join(dist, path))).length;
  const weight = (page) => {
    const html = read(page);
    const assets = [...html.matchAll(/<(?:link rel="stylesheet" href|script type="module" src)="(\/[^"]+)"/g)].map(([, href]) => href.slice(1));
    return gzip(page) + assets.reduce((sum, asset) => sum + gzip(asset), 0);
  };
  // Gzip bytes of the HTML plus its own stylesheets and scripts, images excluded, with headroom.
  const budgets = { 'index.html': 14_000, 'zh/index.html': 14_000, 'en/blog/index.html': 14_000, 'en/list-100/index.html': 14_000, 'blog/what-i-learned-under-pressure/index.html': 26_000, 'en/blog/what-i-learned-under-pressure/index.html': 26_000 };
  for (const [page, budget] of Object.entries(budgets)) assert.ok(weight(page) <= budget, `${page} weighs ${weight(page)} B gzip, over its ${budget} B budget`);
  for (const file of pages) {
    const html = readFileSync(file, 'utf8');
    const page = file.slice(dist.length);
    if (!/\/(blog\/[^/]+|search|ideas(\/admin)?)\/index\.html$/.test(page) || page.includes('/category/')) {
      assert.doesNotMatch(html, /<script type="module" src=/, `${page} should not load a script file`);
    }
    // Quote-aware, so a '>' inside alt text neither ends the tag early nor hides a broken one.
    for (const [img] of html.matchAll(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
      const attributes = Object.fromEntries([...img.matchAll(/\s([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
      assert.ok(/^\d+$/.test(attributes.width ?? '') && /^\d+$/.test(attributes.height ?? ''), `${page}: ${img} has no size`);
    }
  }
});

test('English tag pages have English addresses', () => {
  for (const file of pages.filter(isEnglish)) {
    for (const [, href] of readFileSync(file, 'utf8').matchAll(/href="(\/en\/tags\/[^"]*)"/g)) assert.match(href, /^\/en\/tags\/([a-z0-9-]+\/)?$/, `${file}: ${href}`);
  }
  assert.ok(existsSync(join(dist, 'en/tags/career/index.html')));
  assert.match(read('tags/职业思考/index.html'), /hreflang="en" href="https:\/\/kosatomoro\.space\/en\/tags\/career\/"/);
  assert.match(read('en/tags/career/index.html'), /hreflang="zh-CN" href="https:\/\/kosatomoro\.space\/tags\/%E8%81%8C%E4%B8%9A%E6%80%9D%E8%80%83\/"/);
});

test('structured data, sitemap and feeds describe the content', () => {
  const ld = (page) => [...read(page).matchAll(/<script type="application\/ld\+json">([^<]*)<\/script>/g)].map(([, json]) => JSON.parse(json));
  for (const page of ['index.html', 'en/index.html', 'zh/index.html']) {
    const [data] = ld(page);
    assert.deepEqual(data['@graph'].map((node) => node['@type']), ['WebSite', 'Person'], page);
  }
  for (const page of ['blog/what-i-learned-under-pressure/index.html', 'en/blog/what-i-learned-under-pressure/index.html']) {
    const [post] = ld(page);
    assert.equal(post['@type'], 'BlogPosting');
    assert.equal(post.datePublished, '2026-09-10T00:00:00+08:00');
    assert.match(post.url, /^https:\/\/kosatomoro\.space\//);
  }
  assert.equal(ld('blog/index.html').length, 0);
  assert.match(read('en/index.html'), /<title>Kosa Tomoro · Notes and reflections<\/title>/);
  assert.match(read('zh/index.html'), /<title>Kosa Tomoro · 记录与思考<\/title>/);
  const sitemap = read('sitemap-0.xml');
  for (const path of ['search/', 'en/search/', 'en/not-found/', 'ideas/admin/']) assert.doesNotMatch(sitemap, new RegExp(`<loc>https://kosatomoro\\.space/${path}</loc>`), path);
  for (const file of pages) {
    const html = readFileSync(file, 'utf8');
    if (!/<meta name="robots" content="noindex/.test(html)) continue;
    const canonical = html.match(/rel="canonical" href="([^"]+)"/)?.[1];
    assert.ok(!sitemap.includes(`<loc>${canonical}</loc>`), `${canonical} is noindex but listed in the sitemap`);
  }
  // Midnight on 10 September in Shanghai, which the sitemap library writes in UTC.
  assert.match(sitemap, /<loc>https:\/\/kosatomoro\.space\/blog\/what-i-learned-under-pressure\/<\/loc><lastmod>2026-09-09T16:00:00\.000Z<\/lastmod>/);
  for (const [feed, self] of [['rss.xml', 'https://kosatomoro.space/rss.xml'], ['en/rss.xml', 'https://kosatomoro.space/en/rss.xml']]) {
    const xml = read(feed);
    assert.match(xml, new RegExp(`<atom:link href="${self.replaceAll('.', '\\.')}" rel="self" type="application/rss\\+xml"/>`));
    assert.match(xml, /<content:encoded>/, `${feed} should carry the full text`);
    // The library escapes the post HTML, so an attribute reads href=&quot;… inside the feed.
    assert.doesNotMatch(xml, /(?:href|src)=(?:"|'|&quot;|&apos;|&#39;)(?:\/(?!\/)|#)/, `${feed} should only use absolute links`);
  }
});

test('a missing English address keeps its URL and never shows the Chinese page first', () => {
  const notFound = read('404.html');
  const head = notFound.slice(0, notFound.indexOf('</head>'));
  assert.match(head, /location\.replace\('\/en\/not-found\/\?from='/, 'The redirect runs from the head, before the body is painted');
  // The retired English editor address goes to the one editor, keeping a sign-in callback's query.
  assert.match(head, /p==='\/en\/ideas\/admin\/'[^}]*location\.replace\('\/ideas\/admin\/'\+location\.search\+location\.hash\)/);
  assert.doesNotMatch(notFound.slice(notFound.indexOf('</head>')), /location\.replace/);
  // The restored address is normalised first, so /en/../blog/… cannot make a real page's address show the 404.
  assert.match(read('en/not-found/index.html'), /u\.origin===location\.origin&&u\.pathname\.startsWith\('\/en\/'\)[^<]*history\.replaceState\(null,'',u\.pathname\+u\.search\+u\.hash\)/);
});
