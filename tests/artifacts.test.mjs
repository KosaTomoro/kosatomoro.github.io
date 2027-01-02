import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { builtPages, checkLinks } from './links.mjs';
import { inlineHashes } from '../scripts/csp.mjs';
import { site } from '../src/config.ts';
// What each page should show comes from the content itself (tests/content.mjs), so editing content never means
// editing a test; scripts/test-content.mjs runs these same tests on its fixture site to keep it that way.
import { curiosities, englishTagSlug, escapeHtml, experience, hasNow, hidden, lifeList, monthLabel, pageText, plainLines, posts, profile, proseOf, shanghaiMidnight, tagNames, translations, videos, withoutArticle, withoutWords, works } from './content.mjs';
import { escapeAttribute, normalizeUri, renderMarkdown } from '../src/lib/article-markdown.ts';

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
// The article pages the build made, for comparing with the published sources.
const articles = (prefix) => readdirSync(join(dist, prefix, 'blog'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== 'category').map((entry) => entry.name);
const count = (text, needle) => text.split(needle).length - 1;
const pattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Every article page in both languages, with what its source says it should show.
const articlePages = () => [
  ...posts.map((post) => ({ file: `blog/${post.slug}/index.html`, entry: post, source: post, prefix: '' })),
  ...translations.map((entry) => ({ file: `en/blog/${entry.slug}/index.html`, entry, source: entry.source, prefix: '/en' })),
];
// The owner's own words about articles, which any page listing them may show: titles, descriptions and tags (with their
// English names). A check for text that must not be on a page (retired text, an old or local address) looks at the page
// without them, so an article that happens to say "localhost:" or "感谢阅读。" never fails the build.
const englishTagName = (tag) => tagNames[tag]?.name ?? tag;
const ownerWords = () => [...posts, ...translations].flatMap((entry) => [entry.data.title, entry.data.description, ...(entry.source ?? entry).data.tags.flatMap((tag) => [tag, englishTagName(tag)])]);
// Retired content stays gone, unless an article published now carries it (the owner may write about it again).
const retired = (pattern) => ![...posts, ...translations].some((entry) => pattern.test(`${entry.slug}\n${entry.data.title}\n${entry.data.description}\n${entry.body}`));

test('all internal links, in-page anchors, local assets and alternates resolve', () => checkLinks(dist));

// Each published article is checked against its own Markdown file: the page shows that article's title,
// description, date, links and text, in its own language, with the furniture the layout promises.
test('every published article shows its own title, date, links and text', () => {
  const blogs = { '': read('blog/index.html'), '/en': read('en/blog/index.html') };
  assert.equal(count(blogs[''], 'class="post-row"'), posts.length, 'the blog lists every published article once');
  assert.equal(count(blogs['/en'], 'class="post-row"'), translations.length, 'the English blog lists every published translation once');
  if (!posts.length) assert.match(blogs[''], /class="empty-state"/, 'with no article the blog says so');
  if (!translations.length) assert.match(blogs['/en'], /class="empty-state"/, 'with no translation the English blog says so');
  for (const { file, entry, source, prefix } of articlePages()) {
    const html = read(file);
    assert.ok(html.includes(`<h1 data-pagefind-meta="title">${escapeHtml(entry.data.title)}</h1>`), `${file}: its own title`);
    assert.ok(html.includes(`data-pagefind-meta="description">${escapeHtml(entry.data.description)}</p>`), `${file}: its own description`);
    assert.ok(html.includes(`datetime="${source.data.date}"`), `${file}: its date`);
    // Its web links, written as Markdown writes an address (characters outside an address percent-encoded); one in code
    // is no link, which the console's own reading of the body (src/lib/article-markdown.ts) tells.
    const links = new Set(renderMarkdown(entry.body).links.map((link) => link.href));
    for (const [, url] of entry.body.matchAll(/\]\((https?:\/\/[^)\s]+)/g)) {
      if (links.has(url)) assert.ok(html.includes(`href="${escapeAttribute(normalizeUri(url))}"`), `${file}: a link to ${url}`);
    }
    const text = pageText(proseOf(html));
    const lines = plainLines(entry.body);
    for (const line of new Set([lines[0], lines.at(-1)].filter(Boolean))) assert.ok(text.includes(line.replace(/\s+/g, ' ')), `${file}: the text “${line.slice(0, 40)}…”`);
    // The contents appear exactly when the body has h2 or h3 headings (the footnotes' hidden one aside).
    const headings = /<h[23] id="(?!footnote-label")/.test(proseOf(html));
    assert.match(html, headings ? /class="article-content has-toc"/ : /class="article-content"/, `${file}: contents exactly when the article has headings`);
    assert.match(html, /<body class="article-page">/);
    if (headings) assert.ok(html.indexOf('class="article-toc"') < html.indexOf('class="article-reading"'), `${file}: the contents precede the reading column`);
    const chrome = withoutArticle(html, entry, (source.data.tags ?? []).flatMap((tag) => [tag, englishTagName(tag)]));
    assert.doesNotMatch(chrome, prefix ? /class="article-end"|class="post-navigation"|Thank you for reading.|Subscribe via RSS/ : /class="article-end"|class="post-navigation"|感谢阅读。|订阅后续文章/);
    assert.equal(count(chrome, prefix ? 'Back to all posts' : '返回文章列表'), 1, `${file}: one way back to the list`);
    assert.ok(blogs[prefix].includes(`href="${prefix}/blog/${entry.slug}/"`), `${file}: listed on the blog`);
    assert.ok(read(`${prefix.slice(1)}${prefix ? '/' : ''}rss.xml`).includes(`https://kosatomoro.space${prefix}/blog/${entry.slug}/`), `${file}: in its feed`);
  }
});

test('primary navigation keeps the same order across pages and languages', () => {
  const ideasEnabled = primaryNav(read('zh/index.html'))?.includes('href="/ideas/"');
  // Every page but the owner's console, which brings its own navigation (checked with the console below).
  for (const file of pages.filter((page) => page !== join(dist, 'ideas/admin/index.html'))) {
    const nav = primaryNav(readFileSync(file, 'utf8'));
    assert.ok(nav, `${file}: missing primary navigation`);
    const english = isEnglish(file);
    const prefix = english ? '/en' : '';
    const hrefs = [...nav.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
    const paths = [english ? '/en/' : '/zh/', ...(ideasEnabled ? [`${prefix}/ideas/`] : []), `${prefix}/blog/`, `${prefix}/archive/`, `${prefix}/list-100/`, `${prefix}/curiosities/`, ...(hasNow ? [`${prefix}/now/`] : [])];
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

// The owner's console replaced the editor at /ideas/admin/. It is the only page with a Content-Security-Policy: scripts
// and styles from the site itself plus exactly its own inline ones (by hash), requests only to the Supabase project,
// GitHub's API, this page on the live site (which names the live commit) and the two YouTube addresses a video's title
// and cover are fetched from (never a script, a player or a frame). Its markup keeps every hook the Ideas editor and
// scripts/test-browser.mjs use.
test('the console keeps one address, its policy and the editor hooks', () => {
  const html = read('ideas/admin/index.html');
  const policies = pages.filter((file) => /http-equiv="Content-Security-Policy"/.test(readFileSync(file, 'utf8')));
  assert.deepEqual(policies.map((file) => file.slice(dist.length + 1)), ['ideas/admin/index.html'], 'only the console sets a policy');
  assert.match(html, /^<!DOCTYPE html><html lang="zh-CN" data-theme="dark"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="/i,
    'the policy comes first, so it covers everything after it');
  const directives = new Map(html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1].split(';')
    .map((directive) => directive.trim().split(/\s+/)).map(([name, ...sources]) => [name, sources]));
  const { scripts, styles } = inlineHashes(html);
  assert.ok(scripts.length >= 1, 'the theme check before the styles is an inline script');
  assert.deepEqual(directives.get('script-src'), ["'self'", ...scripts], 'scripts: the site and exactly the page\'s own inline ones');
  assert.deepEqual(directives.get('style-src'), ["'self'", ...styles], 'styles: the site and exactly the page\'s own inline ones');
  const supabase = html.match(/\sdata-url="([^"]+)"/)?.[1];
  const live = `${site.url}/ideas/admin/index.html`;
  assert.deepEqual(directives.get('connect-src'), [...(supabase ? [supabase] : []), 'https://api.github.com', live, 'https://www.youtube.com/oembed', 'https://i.ytimg.com/vi/'],
    'requests go to Supabase, GitHub, exactly this page on the live site, and exactly YouTube\'s oEmbed answer and its thumbnails');
  assert.ok(html.includes(` data-live="${live}"`), 'the script reads the live commit from the address the policy allows');
  for (const [name, sources] of [['default-src', "'none'"], ['frame-src', "'none'"], ['object-src', "'none'"], ['base-uri', "'none'"], ['img-src', "'self' data:"]]) {
    assert.deepEqual(directives.get(name), sources.split(' '), `${name} ${sources}`);
  }
  assert.doesNotMatch(html, /'unsafe-(?:inline|eval|hashes)'|\son[a-z]+="|\sstyle="/, 'no inline handlers, inline styles or unsafe sources');
  // The console brings its own navigation, so the site header and footer stay out.
  assert.doesNotMatch(html, /class="primary-nav"|class="site-footer/);
  // Signed out it shows only the sign-in state: the sections, the sidebar and the tab bar start hidden.
  assert.match(html, /<p class="ideas-status console-status" data-auth-status role="status">/);
  for (const hidden of ['data-owner-panel', 'data-login', 'data-logout']) {
    assert.match(html, new RegExp(`<[^>]*\\s${hidden}(?:\\s[^>]*)?\\shidden[\\s>]|<[^>]*\\shidden\\s[^>]*${hidden}`), `${hidden} starts hidden`);
  }
  assert.equal(count(html, ' data-owner-only hidden'), 2, 'the sidebar and the tab bar start hidden');
  for (const hook of ['data-ideas-editor', 'data-login', 'data-logout', 'data-auth-status', 'data-owner-panel', 'data-drafts', 'data-feed',
    'data-draft-status', 'data-delete-status', 'data-new', 'data-save', 'data-publish', 'data-save-translation', 'data-feedback',
    'data-confirm-dialog', 'data-confirm-question', 'data-confirm-action', 'data-confirm-cancel', 'data-compose-label',
    'data-empty-drafts', 'data-empty-feed', 'id="ideas-body"', 'id="ideas-body-en"', 'data-logout-all', 'data-gate']) {
    assert.ok(html.includes(hook), `the console keeps ${hook}`);
  }
  for (const section of ['overview', 'articles', 'ideas', 'curiosities', 'list100', 'about', 'more']) {
    assert.match(html, new RegExp(`<section class="[^"]*" id="${section}" data-section="${section}"`), `the ${section} section`);
  }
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
    // for tests; the deployed build's origin is checked above. The console's policy names the same origin.
    // An article's own words (its body, title, description, tags) may name such an address; the page around them may not.
    const own = withoutWords(html.replace(/(<div class="prose"[^>]*>)[\s\S]*(<div class="article-bottom")/, '$1$2'), ownerWords());
    assert.doesNotMatch(own.replace(/\sdata-url="[^"]*"/, '').replace(/connect-src [^;"]*/, ''), /zhihuijie1\.github\.io|localhost:|127\.0\.0\.1:/, `${file}: old or local origin`);
  }
  if (retired(/short-link-sharding|短链接分库分表技术方案/)) assert.doesNotMatch(read('rss.xml'), /short-link-sharding|短链接分库分表技术方案/);
  // One item per published article, dated midnight of its day in Shanghai.
  for (const [feed, entries] of [['rss.xml', posts], ['en/rss.xml', translations]]) {
    const xml = read(feed);
    assert.equal(count(xml, '<item>'), entries.length, `${feed}: one item per published article`);
    for (const entry of entries) {
      const item = xml.split('<item>').find((part) => part.includes(`/blog/${entry.slug}/</link>`));
      const date = (entry.source ?? entry).data.date;
      assert.ok(item?.includes(`<pubDate>${shanghaiMidnight(date).toUTCString()}</pubDate>`), `${feed}: ${entry.slug} dated ${date}`);
    }
  }
  assert.match(read('rss.xml'), /<link>https:\/\/kosatomoro\.space\/zh\/<\/link>/);
  assert.match(read('en/rss.xml'), /<link>https:\/\/kosatomoro\.space\/en\/<\/link>/);
  if (retired(/short-link-sharding/)) assert.doesNotMatch(read('sitemap-0.xml'), /short-link-sharding/);
  assert.match(read('robots.txt'), /https:\/\/kosatomoro\.space\/sitemap-index.xml/);
});

// The home page shows src/data/profile.json in each language: the text in order, the avatar in every format the
// profile names, the birth month and the work history newest first.
test('home is an about page with the requested minimal navigation', () => {
  for (const label of ['关于', '文章', '归档', 'List100', 'GitHub']) assert.match(read('zh/index.html'), new RegExp(`>${label}(?: |<)`));
  for (const [file, locale, avatarLabel] of [['zh/index.html', 'zh', 'Kosa Tomoro 的头像'], ['en/index.html', 'en', 'Kosa Tomoro’s avatar']]) {
    const html = read(file);
    assert.ok(html.includes(`<p class="home-motto">${escapeHtml(profile.motto)}</p>`), `${file}: the motto`);
    assert.ok(html.includes(`<p class="intro-line">${escapeHtml(profile.personalLine[locale])}</p>`), `${file}: the personal line`);
    assert.equal(html.match(/<div class="about-body">([\s\S]*?)<\/div>/)?.[1],
      `<p class="about-welcome">${escapeHtml(profile.welcome[locale])}</p>${profile.intro[locale].map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}`,
      `${file}: the welcome line and every intro paragraph, in order`);
    assert.match(html, new RegExp(`<img src="${pattern(profile.avatar.jpg)}" width="${profile.avatar.size}" height="${profile.avatar.size}" alt="${pattern(avatarLabel)}"`), `${file}: the avatar`);
    for (const format of ['avif', 'webp']) {
      assert.equal(html.includes(`<source srcset="${profile.avatar[format] ?? '-'}" type="image/${format}">`), Boolean(profile.avatar[format]), `${file}: the ${format} avatar exactly when the profile has one`);
    }
    assert.ok(html.includes(`datetime="${profile.birth}">${monthLabel(profile.birth)}</time>`), `${file}: the birth month`);
    const periods = [...html.matchAll(/class="experience-period">([^<]+)</g)].map((match) => match[1]);
    assert.deepEqual(periods, experience.map((job) => job.period), `${file}: work experience runs newest first`);
    const aside = html.match(/<aside class="about-profile"[\s\S]*?<\/aside>/)?.[0] ?? '';
    assert.doesNotMatch(aside, /github\.com/i);
    const jobs = [...aside.matchAll(/<strong class="experience-job">([^<]*)<\/strong><span class="experience-role">([^<]*)<\/span>/g)].map((match) => match.slice(1));
    assert.deepEqual(jobs, experience.map(({ company, status, role }) => [escapeHtml(`${company} (${status})`), escapeHtml(`(${role})`)]), `${file}: each job's company, status and role`);
    // Retired content stays gone. The owner's own words are the console's to change, so they are taken out first.
    const own = [profile.motto, profile.personalLine[locale], profile.welcome[locale], profile.tagline[locale], profile.description[locale],
      ...profile.intro[locale], ...experience.flatMap((job) => [job.company, job.status, job.role])];
    const template = own.sort((a, b) => b.length - a.length).reduce((text, words) => text.replaceAll(escapeHtml(words), '').replaceAll(words, ''), html);
    assert.doesNotMatch(template, /AI4SE-Agent|profile-role|AI4SE · Agent/);
    assert.doesNotMatch(template, /在技术与生活之间，保持好奇。|class="personal-line"|class="signature"|— Kosa/);
    assert.doesNotMatch(template, /class="about-links"/);
    assert.doesNotMatch(template, /\/projects\/|fku-raft-kv|fku-balancer|把想法写成代码/);
  }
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
    const items = [...html.matchAll(/<li class="curiosity-item" id="fact-\d+" tabindex="-1">[\s\S]*?<span class="curiosity-number" aria-hidden="true">(\d+)<\/span>[\s\S]*?<h3>([^<]+)<\/h3>/g)];
    // The collection may be empty; then the page says so instead of listing nothing.
    if (items.length === 0) assert.match(html, /class="empty-state"/);
    assert.deepEqual(items.map(([, number]) => number), items.map((_, index) => String(index + 1).padStart(2, '0')));
    // Every visible fact from src/data/curiosities.json, newest first, with its count, topic and paragraphs.
    const locale = prefix ? 'en' : 'zh';
    assert.deepEqual(items.map(([, , title]) => title), curiosities.map((entry) => escapeHtml(entry[locale].title)), `${prefix}curiosities: the facts, in order`);
    const n = curiosities.length;
    assert.ok(html.includes(`<h2 id="facts-title">${prefix ? 'Small facts' : '小知识'}</h2><p>${prefix ? `${n} ${n === 1 ? 'entry' : 'entries'}` : `${n} 条收藏`}</p>`), `${prefix}curiosities: the count`);
    for (const entry of curiosities) {
      assert.ok(html.includes(`id="fact-${entry.id}"`), 'each fact keeps its own anchor');
      assert.ok(html.includes(`<span class="curiosity-topic">${escapeHtml(entry[locale].topic)}</span><time data-pagefind-ignore datetime="${entry.date}">`), `${prefix}curiosities: fact ${entry.id}'s topic and date`);
      for (const paragraph of entry[locale].body.split(/\n{2,}/)) assert.ok(html.includes(`<p>${escapeHtml(paragraph)}</p>`), `${prefix}curiosities: fact ${entry.id}'s text`);
    }
    for (const entry of hidden.curiosities) assert.ok(!html.includes(escapeHtml(entry[locale].title)), `${prefix}curiosities: hidden fact ${entry.id} is left out`);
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
    // The cards are the visible videos of src/data/videos.json, newest first, each with its own title and tag.
    const locale = prefix ? 'en' : 'zh';
    assert.deepEqual(cards.map((card) => card.match(/\/embed\/([\w-]{11})\?/)?.[1]), videos.map((video) => video.youtube), `${prefix}curiosities: the videos, in order`);
    cards.forEach((card, index) => {
      const video = videos[index];
      assert.ok(card.includes(`<h3>${escapeHtml(video[locale].title)}</h3>`) && card.includes(`<span class="curiosity-topic">${escapeHtml(video[locale].tag)}</span>`), `${prefix}curiosities: video ${video.youtube}'s title and tag`);
      assert.ok(card.includes(`<img src="${video.cover}" alt=""`) && card.includes(`>${video.duration}</time>`), `${prefix}curiosities: video ${video.youtube}'s cover and duration`);
    });
    for (const video of hidden.videos) assert.ok(!html.includes(video.youtube) && !html.includes(escapeHtml(video[locale].title)), `${prefix}curiosities: hidden video ${video.youtube} is left out`);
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
  // The build made a page for exactly the published articles and translations, drafts and orphans left out.
  assert.deepEqual(articles('').toSorted(), posts.map((post) => post.slug).toSorted(), 'one Chinese page per published article');
  assert.deepEqual(translated.toSorted(), translations.map((entry) => entry.slug).toSorted(), 'one English page per published translation');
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
  for (const prefix of ['', 'en/']) {
    if (!retired(/short-link-sharding|短链接分库分表技术方案|Sharding a URL Shortener/)) break;
    assert.ok(!existsSync(join(dist, `${prefix}blog/short-link-sharding/index.html`)));
    for (const path of [`${prefix}blog/index.html`, `${prefix}archive/index.html`, `${prefix}tags/index.html`, `${prefix}rss.xml`]) {
      assert.doesNotMatch(read(path), /short-link-sharding|短链接分库分表技术方案|Sharding a URL Shortener/);
    }
  }
  // One search index per language, holding exactly its article pages and visible facts.
  const index = JSON.parse(read('pagefind/pagefind-entry.json'));
  assert.equal(index.languages['zh-cn']?.page_count ?? 0, articles('').length + curiosities.length);
  assert.equal(index.languages.en?.page_count ?? 0, translated.length + curiosities.length);
  assert.deepEqual(Object.keys(index.languages).filter((language) => !['zh-cn', 'en'].includes(language)), [], 'no other language is indexed');
  const sitemap = read('sitemap-0.xml');
  assert.match(sitemap, /<loc>https:\/\/kosatomoro\.space\/zh\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/kosatomoro\.space\/en\/<\/loc>/);
  assert.doesNotMatch(sitemap, /<loc>https:\/\/kosatomoro\.space\/<\/loc>/, 'The root repeats /en/, so it should stay out of the sitemap');
  assert.doesNotMatch(sitemap, /hreflang=/, 'Locale prefixes are mixed, so the sitemap carries no hreflang pairs');
});

// Every visible goal of src/data/list100.json, in each language; hidden ones nowhere, their slots left empty.
test('List100 publishes all confirmed entries in both languages', () => {
  const marks = { done: '✓', doing: '–', todo: '×' };
  const done = lifeList.filter((item) => item.status === 'done').length;
  for(const prefix of ['', 'en/']) {
    const locale = prefix ? 'en' : 'zh';
    const html = read(`${prefix}list-100/index.html`);
    assert.equal(count(html, 'class="life-item"'), lifeList.length, `${prefix}list-100: one row per visible goal`);
    for (const status of ['done', 'doing', 'todo']) assert.equal(count(html, `data-status="${status}"`), lifeList.filter((item) => item.status === status).length, `${prefix}list-100: ${status} rows`);
    assert.equal(count(html, 'class="status-mark"'), lifeList.length);
    for (const status of new Set(lifeList.map((item) => item.status))) assert.ok(html.includes(`class="status-mark" aria-hidden="true">${marks[status]}`), `${prefix}list-100: the ${status} mark`);
    assert.ok(html.includes(`<p class="progress-count"><strong>${done}</strong>`), `${prefix}list-100: the finished count`);
    assert.ok(read(prefix ? 'en/index.html' : 'zh/index.html').includes(`home-progress-value"><strong>${String(done).padStart(2, '0')}</strong>`), `the ${locale} home page's List100 count`);
    for (const item of lifeList) {
      if (item.description) assert.ok(html.includes(`<p>${escapeHtml(item.description[locale])}</p>`), `${prefix}list-100: #${item.id}'s description`);
      if (item.completed) assert.ok(html.includes(`<time datetime="${item.completed}">${item.completed}</time>`), `${prefix}list-100: #${item.id}'s completion date`);
    }
    for (const item of hidden.list100) assert.ok(!html.includes(escapeHtml(item.title[locale])), `${prefix}list-100: hidden #${item.id} is left out`);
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
    // The rows are the visible goals in that order: finished ones move ahead of unfinished lower IDs.
    assert.deepEqual(rows.map((row) => `${row.status} ${row.title}`), lifeList.map((item) => `${item.status} ${escapeHtml(item.title[prefix ? 'en' : 'zh'])}`), 'Rows should be the visible goals, in display order');
    const grid = html.match(/<span class="list-progress numbered"[^>]*>((?:<span(?: class="\w+")?>\d*<\/span>){100})<\/span>/);
    assert.ok(grid, 'The numbered grid should hold exactly 100 cells');
    const cells = [...grid[1].matchAll(/<span(?: class="(\w+)")?>(\d*)<\/span>/g)].map(([, status = '', number]) => ({ status, number }));
    assert.deepEqual(cells.slice(0, rows.length), rows.map((row, index) => ({ status: row.status, number: String(index + 1) })), 'Cell N should match row N');
    assert.ok(cells.slice(rows.length).every(cell => !cell.status && !cell.number), 'Slots without an entry should stay empty');
  }
});

test('primary listing pages open directly on their controls or content', () => {
  for (const prefix of ['', 'en/']) {
    const blog = withoutWords(read(`${prefix}blog/index.html`), ownerWords());
    const archive = withoutWords(read(`${prefix}archive/index.html`), ownerWords());
    assert.doesNotMatch(blog, /class="page-heading"|文字与思考|WRITING &amp; REFLECTIONS|关于技术的探索|Notes on building things/);
    assert.doesNotMatch(archive, /class="page-heading"|按时间整理|OVER THE YEARS|慢慢记录，留下走过的路|A small record of thoughts/);
  }
});

test('pages stay light: byte budgets, scripts only where needed, sized images', () => {
  const gzip = (path) => gzipSync(readFileSync(join(dist, path))).length;
  const weight = (page, without = []) => {
    const html = read(page);
    const assets = [...html.matchAll(/<(?:link rel="stylesheet" href|script type="module" src)="(\/[^"]+)"/g)].map(([, href]) => href.slice(1));
    const own = withoutWords(html, without);
    return gzipSync(own).length + assets.reduce((sum, asset) => sum + gzip(asset), 0);
  };
  // Gzip bytes of the HTML plus its own stylesheets and scripts, images excluded, with headroom. Every page that shows
  // words the owner writes in the console is held twice: its template to a budget without those words (so the page
  // around them stays light), and the whole page to a ceiling that the longest content the rules allow fits under
  // (content-schema.ts's limits, measured by scripts/test-content.mjs on its largest fixtures), so ordinary content can
  // never stop its own publish. A list grows with its entries, so its budget and ceiling do too.
  const goalWords = lifeList.flatMap((goal) => [goal.title.zh, goal.title.en, goal.description?.zh, goal.description?.en]);
  const rowWords = ownerWords();
  // The English blog: every published translation is a row.
  const blog = 'en/blog/index.html';
  assert.ok(weight(blog, rowWords) <= 12_500 + 150 * translations.length, `${blog} weighs ${weight(blog, rowWords)} B gzip without the articles' words, over its ${12_500 + 150 * translations.length} B budget`);
  assert.ok(weight(blog) <= 14_000 + 2_000 * translations.length, `${blog} weighs ${weight(blog)} B gzip, over its ${14_000 + 2_000 * translations.length} B ceiling`);
  // The English List100: every visible goal is a row, with a title and an optional description.
  const list = 'en/list-100/index.html';
  assert.ok(weight(list, goalWords) <= 11_500 + 60 * lifeList.length, `${list} weighs ${weight(list, goalWords)} B gzip without the goals' words, over its ${11_500 + 60 * lifeList.length} B budget`);
  assert.ok(weight(list) <= 14_000 + 1_800 * lifeList.length, `${list} weighs ${weight(list)} B gzip, over its ${14_000 + 1_800 * lifeList.length} B ceiling`);
  // Each article page: without the article's words (its body, contents, title, description and tags) within the budget;
  // whole, within a ceiling an article of the longest allowed body (60,000 characters in Chinese, 120,000 in English)
  // fits under.
  for (const { file, entry, source, prefix } of articlePages()) {
    const html = read(file);
    const bare = withoutArticle(html, entry, (source.data.tags ?? []).flatMap((tag) => [tag, englishTagName(tag)]));
    const assets = [...html.matchAll(/<(?:link rel="stylesheet" href|script type="module" src)="(\/[^"]+)"/g)].map(([, href]) => href.slice(1));
    const template = gzipSync(bare).length + assets.reduce((sum, asset) => sum + gzip(asset), 0);
    assert.ok(template <= 23_000, `${file} weighs ${template} B gzip without the article's words, over its 23000 B budget`);
    const ceiling = prefix ? 400_000 : 200_000;
    assert.ok(weight(file) <= ceiling, `${file} weighs ${weight(file)} B gzip, over its ${ceiling} B ceiling`);
  }
  // The home pages: the words the owner edits from the console are bounded by the content rules (content-schema.ts),
  // so the template is held to its budget without them (the profile's, the three recent articles' and the works'), and the
  // whole page to a ceiling the largest profile, three of the longest articles and five of the longest works fit under.
  // Otherwise a longer introduction would stop its own publish.
  for (const [page, locale] of [['index.html', 'en'], ['zh/index.html', 'zh']]) {
    const words = [profile.motto, profile.personalLine[locale], profile.welcome[locale], profile.tagline[locale], profile.description[locale],
      ...profile.intro[locale], ...experience.flatMap((job) => [job.company, job.status, job.role]), ...rowWords,
      ...works.flatMap((work) => [work.title[locale], work.summary[locale], ...(work.parts ?? []).map((part) => part[locale])])];
    assert.ok(weight(page, words) <= 15_900, `${page} weighs ${weight(page, words)} B gzip without the profile's, the articles' and the works' words, over its 15900 B budget`);
    assert.ok(weight(page) <= 31_000, `${page} weighs ${weight(page)} B gzip, over its 31000 B ceiling`);
  }
  for (const file of pages) {
    const html = readFileSync(file, 'utf8');
    const page = file.slice(dist.length);
    // The home pages load one only with Ideas on, for the two latest ideas (tests/home.test.mjs).
    if ((!/\/(blog\/[^/]+|search|ideas(\/admin)?)\/index\.html$/.test(page) || page.includes('/category/')) && !html.includes(' data-home-ideas')) {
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
  // Each tag of a published translation has an English page at its English slug, paired with its Chinese page.
  for (const tag of new Set(translations.flatMap((entry) => entry.source.data.tags ?? []))) {
    const slug = englishTagSlug(tag);
    assert.ok(existsSync(join(dist, `en/tags/${slug}/index.html`)), `en/tags/${slug}/ for the tag ${tag}`);
    assert.ok(read(`tags/${tag}/index.html`).includes(`hreflang="en" href="https://kosatomoro.space/en/tags/${slug}/"`), `tags/${tag}/ points at its English page`);
    assert.ok(read(`en/tags/${slug}/index.html`).includes(`hreflang="zh-CN" href="https://kosatomoro.space/tags/${encodeURIComponent(tag)}/"`), `en/tags/${slug}/ points back at tags/${tag}/`);
  }
});

test('structured data, sitemap and feeds describe the content', () => {
  const ld = (page) => [...read(page).matchAll(/<script type="application\/ld\+json">([^<]*)<\/script>/g)].map(([, json]) => JSON.parse(json));
  for (const page of ['index.html', 'en/index.html', 'zh/index.html']) {
    const [data] = ld(page);
    assert.deepEqual(data['@graph'].map((node) => node['@type']), ['WebSite', 'Person'], page);
  }
  for (const { file, entry, source } of articlePages()) {
    const [post] = ld(file);
    assert.equal(post['@type'], 'BlogPosting', file);
    assert.equal(post.headline, entry.data.title, `${file}: headline`);
    assert.equal(post.datePublished, `${source.data.date}T00:00:00+08:00`, `${file}: datePublished`);
    assert.match(post.url, /^https:\/\/kosatomoro\.space\//);
  }
  assert.equal(ld('blog/index.html').length, 0);
  // The home page is titled by the name and the profile's tagline in its language.
  assert.ok(read('en/index.html').includes(`<title>${escapeHtml(`${site.name} · ${profile.tagline.en}`)}</title>`));
  assert.ok(read('zh/index.html').includes(`<title>${escapeHtml(`${site.name} · ${profile.tagline.zh}`)}</title>`));
  const sitemap = read('sitemap-0.xml');
  for (const path of ['search/', 'en/search/', 'en/not-found/', 'ideas/admin/']) assert.doesNotMatch(sitemap, new RegExp(`<loc>https://kosatomoro\\.space/${path}</loc>`), path);
  for (const file of pages) {
    const html = readFileSync(file, 'utf8');
    if (!/<meta name="robots" content="noindex/.test(html)) continue;
    const canonical = html.match(/rel="canonical" href="([^"]+)"/)?.[1];
    assert.ok(!sitemap.includes(`<loc>${canonical}</loc>`), `${canonical} is noindex but listed in the sitemap`);
  }
  // Each article is listed with its last change, midnight in Shanghai written in UTC by the sitemap library.
  for (const { entry, source, prefix } of articlePages()) {
    const changed = shanghaiMidnight(source.data.updated ?? source.data.date).toISOString();
    assert.ok(sitemap.includes(`<loc>https://kosatomoro.space${prefix}/blog/${entry.slug}/</loc><lastmod>${changed}</lastmod>`), `the sitemap lists ${prefix}/blog/${entry.slug}/ changed ${changed}`);
  }
  for (const [feed, self] of [['rss.xml', 'https://kosatomoro.space/rss.xml'], ['en/rss.xml', 'https://kosatomoro.space/en/rss.xml']]) {
    const xml = read(feed);
    assert.match(xml, new RegExp(`<atom:link href="${self.replaceAll('.', '\\.')}" rel="self" type="application/rss\\+xml"/>`));
    assert.equal(count(xml, '<content:encoded>'), count(xml, '<item>'), `${feed} should carry the full text of every item`);
    // The library escapes the post HTML, so an attribute reads href=&quot;… inside the feed.
    // The instructions that style the feed in a browser only work from the same origin, so those stay root-relative.
    assert.doesNotMatch(xml.replace(/<\?xml-stylesheet [^>]*\?>/g, ''), /(?:href|src)=(?:"|'|&quot;|&apos;|&#39;)(?:\/(?!\/)|#)/, `${feed} should only use absolute links`);
  }
});

// The console edits the profile, so every place that uses it follows src/data/profile.json: the social card of each page
// without one of its own (tests/sharing.test.mjs checks those), the structured data's picture, and the home pages' titles, descriptions and feeds, written as text, never as markup.
test('the profile reaches the social cards, structured data, titles, descriptions and feeds, as text', () => {
  const image = new URL(profile.avatar.jpg, site.url).href;
  for (const file of pages) {
    const html = readFileSync(file, 'utf8');
    if (html.includes('<meta property="og:image" content="https://kosatomoro.space/og/')) continue;
    for (const tag of [`<meta property="og:image" content="${image}">`, '<meta property="og:image:type" content="image/jpeg">',
      `<meta property="og:image:width" content="${profile.avatar.size}">`, `<meta property="og:image:height" content="${profile.avatar.size}">`]) {
      assert.ok(html.includes(tag), `${file}: ${tag}`);
    }
  }
  // An attribute's value as the browser reads it; `<` may stand as it is inside quotes.
  const decode = (value) => value.replace(/&(amp|lt|gt|quot|#39|#34|#38);/g, (_, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#34': '"', '#38': '&' })[name]);
  const meta = (html, key) => decode(html.match(new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)">`))?.[1] ?? '');
  for (const [page, locale] of [['index.html', 'en'], ['en/index.html', 'en'], ['zh/index.html', 'zh']]) {
    const html = read(page);
    const title = `${site.name} · ${profile.tagline[locale]}`;
    assert.ok(html.includes(`<title>${escapeHtml(title)}</title>`), `${page}: its title, escaped`);
    assert.equal(meta(html, 'og:title'), title, page);
    for (const key of ['description', 'og:description']) assert.equal(meta(html, key), profile.description[locale], `${page}: ${key}`);
    const scripts = [...html.matchAll(/<script type="application\/ld\+json">([^<]*)<\/script>/g)];
    assert.equal(scripts.length, 1, `${page}: one structured-data block, closed only by its own tag`);
    const person = JSON.parse(scripts[0][1])['@graph'].find((node) => node['@type'] === 'Person');
    assert.equal(person.image, image, `${page}: the structured data's picture`);
  }
  // The feed library writes text as XML.
  const xml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
  for (const [feed, locale] of [['rss.xml', 'zh'], ['en/rss.xml', 'en']]) {
    assert.ok(read(feed).includes(`<description>${xml(profile.description[locale])}</description>`), `${feed}: the site's description`);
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
