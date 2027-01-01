// How the site looks where it is not read on the site: the sharing cards drawn by scripts/build-cards.mjs, the feeds
// opened in a browser, the Home Screen icon and the colour of the browser's own bars.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { builtPages } from './links.mjs';
import { escapeHtml, pageText, posts, profile, translations } from './content.mjs';
import { articleCard, cardSize, drawable, homeCard, pieces } from '../scripts/build-cards.mjs';
import { site } from '../src/config.ts';

const dist = resolve('dist');
const read = (path) => readFileSync(join(dist, path), 'utf8');
const meta = (html, key) => html.match(new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)">`))?.[1];

test('each home page and each article, in each language, has a card of its own', async () => {
  const pages = [
    { page: 'index.html', card: 'og/en.png', title: `${site.name} · ${profile.tagline.en}` },
    { page: 'en/index.html', card: 'og/en.png', title: `${site.name} · ${profile.tagline.en}` },
    { page: 'zh/index.html', card: 'og/zh.png', title: `${site.name} · ${profile.tagline.zh}` },
    ...posts.map(({ slug, data }) => ({ page: `blog/${slug}/index.html`, card: `og/zh/${slug}.png`, title: `${data.title} · ${site.name}`, article: data })),
    ...translations.map(({ slug, data }) => ({ page: `en/blog/${slug}/index.html`, card: `og/en/${slug}.png`, title: `${data.title} · ${site.name}`, article: data })),
  ];
  for (const { page, card, title, article } of pages) {
    const html = read(page);
    assert.deepEqual(['og:image', 'og:image:type', 'og:image:width', 'og:image:height', 'twitter:card'].map((key) => meta(html, key)),
      [`${site.url}/${card}`, 'image/png', '1200', '630', 'summary_large_image'], page);
    assert.ok(html.includes(`<meta property="og:image:alt" content="${escapeHtml(title)}">`) || pageText(meta(html, 'og:image:alt')) === pageText(title), `${page}: the card's alternative text`);
    const { format, width, height } = await sharp(join(dist, card)).metadata();
    assert.deepEqual([format, width, height], ['png', cardSize.width, cardSize.height], card);
    // WhatsApp leaves out pictures over 300 KB, the strictest of the places a link is shared.
    assert.ok(readFileSync(join(dist, card)).length <= 300_000, `${card} is over 300 KB`);
    if (!article) continue;
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]*)</)[1]);
    assert.equal(data.image, `${site.url}/${card}`, `${page}: the structured data's picture`);
    // The card takes its words from here, so they are the page's.
    const header = html.slice(html.indexOf('<header class="article-header"'), html.indexOf('</header>', html.indexOf('<header class="article-header"')));
    assert.ok(header.includes(`<p class="eyebrow" data-pagefind-ignore>${data.articleSection}</p>`), `${page}: the category`);
    assert.match(header, new RegExp(`<dd>(?:约 )?${data.timeRequired.match(/^PT(\d+)M$/)[1]} (?:分钟|min read)</dd>`), `${page}: the reading time`);
  }
  const cards = (folder) => existsSync(join(dist, folder)) ? readdirSync(join(dist, folder), { recursive: true }).filter((name) => name.endsWith('.png')) : [];
  assert.equal(cards('og').length, new Set(pages.map(({ card }) => card)).size, 'no card without a page');
  for (const file of builtPages(dist)) {
    if (!pages.some(({ page }) => join(dist, page) === file)) assert.equal(meta(readFileSync(file, 'utf8'), 'twitter:card'), 'summary', `${file}: the avatar stands in`);
  }
});

test('a title breaks where a reader would, and any title makes a card', async () => {
  const lines = (title) => pieces(title).map(({ text }) => text);
  assert.deepEqual(lines('Don’t panic: a well-known trick'), ['Don’t', 'panic:', 'a', 'well-', 'known', 'trick']);
  for (const piece of lines('读《悉达多》，“想明白”的事：上、下')) {
    assert.doesNotMatch(piece, /^[，。、：；？！》”）]/u, 'no line starts with closing punctuation');
    assert.doesNotMatch(piece, /[《“（]$/u, 'no line ends with opening punctuation');
  }
  assert.equal(drawable('发布 🎉  了'), '发布 了');
  assert.equal(drawable('𠮷野家'), '〓野家', 'a letter the font lacks leaves the printer\'s mark for a missing one');
  const words = { site: 'Kosa Tomoro', address: 'example.com', category: '技术', reading: '约 9 分钟' };
  const titles = ['工作这段时间，我在高压里想明白的几件事', 'What Working Under Pressure Taught Me', '🎉', '长'.repeat(60), 'W'.repeat(120), 'A long title of short words, '.repeat(5)];
  // Several at once, as the build draws them, and each again alone: the same bytes, so nothing is lost when they overlap.
  const together = await Promise.all(titles.map((title) => articleCard({ ...words, title })));
  for (const [index, title] of titles.entries()) assert.ok(together[index].equals(await articleCard({ ...words, title })), `“${title.slice(0, 20)}” drawn twice`);
  assert.ok(together[0].length > together[2].length, 'the title is on the card');
  // The longest lines the rules allow stay clear of the edges: the outermost pixels are all paper.
  const wide = await homeCard({ ...words, tagline: 'W'.repeat(32), line: 'W'.repeat(60) });
  for (const card of [...together, wide]) {
    const { data, info } = await sharp(card).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let y = 0; y < info.height; y++) {
      for (const x of [0, 40, info.width - 41, info.width - 1]) assert.deepEqual([...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)], [245, 240, 230], `${x}, ${y} should be paper`);
    }
  }
});

test('both feeds name their stylesheets, and stay the same feeds underneath', () => {
  for (const [feed, css] of [['rss.xml', '/rss.css'], ['en/rss.xml', '/en/rss.css']]) {
    const xml = read(feed);
    assert.ok(xml.startsWith(`<?xml version="1.0" encoding="UTF-8"?><?xml-stylesheet href="/rss.xsl" type="text/xsl"?><?xml-stylesheet href="${css}" type="text/css"?><rss version="2.0"`),
      `${feed}: XSLT first, then CSS for a browser without it`);
    assert.ok(existsSync(join(dist, css)) && existsSync(join(dist, 'rss.xsl')), `${feed}: both files`);
  }
  // The page must come out in the feed's language, which the stylesheet reads from the feed.
  assert.match(read('rss.xml'), /<language>zh-CN<\/language>/);
  assert.match(read('en/rss.xml'), /<language>en<\/language>/);
  const xsl = read('rss.xsl');
  const css = read('rss.css') + read('en/rss.css');
  for (const words of ['用 RSS 订阅', '把下面的地址复制到 RSS 阅读器里，有新文章时，它会自己出现。', 'Subscribe by RSS', 'Copy the address below into a feed reader, and new posts will come to you.']) {
    assert.ok(xsl.includes(words) && css.includes(words), `both ways of showing a feed say “${words}”`);
  }
});

test('the Home Screen icon and the colour of the browser bars follow the site', async () => {
  const { format, width, height, hasAlpha } = await sharp(join(dist, 'apple-touch-icon.png')).metadata();
  assert.deepEqual([format, width, height, hasAlpha], ['png', 180, 180, false], 'iOS paints transparent corners black');
  // The bars take --bg, written out where no stylesheet has loaded yet.
  const tokens = readFileSync('src/styles/global.css', 'utf8');
  const [light, dark] = [tokens.match(/:root \{[^}]*?--bg: (#\w+)/)[1], tokens.match(/:root\[data-theme='dark'\] \{[^}]*?--bg: (#\w+)/)[1]];
  for (const file of builtPages(dist)) {
    const html = readFileSync(file, 'utf8');
    assert.ok(html.includes('<link rel="apple-touch-icon" href="/apple-touch-icon.png">'), `${file}: the icon`);
    const console_ = file.endsWith(join('ideas', 'admin', 'index.html'));
    assert.equal(meta(html, 'theme-color'), console_ ? undefined : dark, `${file}: dark, as the page starts`);
    assert.ok(html.includes(`meta[name="theme-color"]')?.setAttribute('content', '${light}')`), `${file}: light with a saved light theme`);
  }
});
