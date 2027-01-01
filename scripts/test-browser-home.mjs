// Browser test group: the public pages' own scripts that the other groups do not reach. It runs in a process of its own
// beside them (scripts/browser-tests.mjs), with its own built copy of the site and its own Chrome, and a stand-in for
// Supabase that only serves published ideas.
//
// Checked: the latest ideas on the home pages (the page drawn before the answer, faint lines while a slow one is on its
// way and never for a quick one, still under reduced motion, nothing moving when they come or go, markup in an idea shown as text, an idea without English labelled as the original, and the database without the English column),
// the same room kept with one idea, none, an error, no network and a request that hangs; the browser bars' colour
// following the theme switch and a reload; and a feed opened in the browser as a page, with XSLT or without.
import { createServer } from 'node:http';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import { buildSite, chromePath, open, startChrome } from '../tests/browser-kit.mjs';

if (!chromePath) {
  if (process.env.CI) throw new Error('The browser test needs Chrome or Chromium in CI; set CHROME_PATH.');
  console.log('Browser test (home pages) skipped: no Chrome or Chromium found (set CHROME_PATH to run it).');
  process.exit(0);
}

const idea = (id, day, body, body_en = null) => ({ id, body, body_en, revision: 1, updated_at: `2026-02-${day}T18:00:00Z`, published_at: `2026-02-${day}T18:00:00Z` });
// 18:00 UTC is the next day in Shanghai. The first holds markup; the second is longer than three lines.
const ideas = [
  idea('2', '11', '<img src=x onerror="window.broken = 1">\n\n\n第二行', 'Plain <b>text</b>'),
  idea('1', '03', '一条很长的夹具灵感，用来占满三行。'.repeat(12)),
];
// How the stand-in answers: with rows, an error, without the English column, or not at all. `gate` holds an answer back.
let answer = { rows: ideas };
let gate = Promise.resolve();
const requests = [];
const supabase = createServer(async (request, response) => {
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Allow-Headers', 'apikey, accept');
  if (request.method === 'OPTIONS') return response.writeHead(204).end();
  const url = new URL(request.url, 'http://127.0.0.1');
  requests.push({ method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: request.headers });
  const { rows, status = 200, old = false, hang = false, drop = false } = answer;
  await gate;
  if (hang) return;
  if (drop) return request.socket.destroy();
  const json = (code, body) => response.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  if (status !== 200) return json(status, { message: 'stand-in error' });
  if (old && url.searchParams.get('select').includes('body_en')) return json(400, { code: '42703', message: 'column ideas.body_en does not exist' });
  return json(200, rows.slice(0, Number(url.searchParams.get('limit'))).map(({ body_en, ...row }) => old ? row : { ...row, body_en }));
});
await new Promise((done) => supabase.listen(0, '127.0.0.1', done));

let site;
let chrome;
try {
  site = await buildSite(resolve('.'), { PUBLIC_SUPABASE_URL: `http://127.0.0.1:${supabase.address().port}`, PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' });
  chrome = await startChrome(join(site.work, 'chrome-profile'));
  const { send, evaluate, until } = chrome;
  const size = async (width) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await until(`innerWidth === ${width}`, `a ${width}px window`);
  };
  // The ten seconds a request may hang pass in one, every layout shift is added up, and under the name `quick` the lines
  // that stand for a slow answer wait four seconds, so a slow machine cannot make a quick answer look slow.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const later = window.setTimeout;
    window.setTimeout = (run, ms, ...rest) => later(run, ms === 10000 && window.name === 'hurry' ? 1000 : ms === 400 && window.name === 'quick' ? 4000 : ms, ...rest);
    window.shifted = 0;
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.shifted += entry.value; }).observe({ type: 'layout-shift', buffered: true });` });
  // Everything the section's own height decides: the cards' box, what follows it and the page's height.
  const place = () => evaluate(`(() => { const box = document.querySelector('.home-ideas').getBoundingClientRect(); return [box.top + scrollY, box.height, document.querySelector('.site-footer').getBoundingClientRect().top + scrollY, document.documentElement.scrollHeight].map(Math.round); })()`);
  const cards = () => evaluate(`[...document.querySelectorAll('.home-idea:not([hidden])')].map((card) => ({
    text: card.querySelector('p').textContent, lang: card.querySelector('p').lang, markup: card.querySelector('p').childElementCount,
    date: card.querySelector('time').textContent, datetime: card.querySelector('time').dateTime, link: card.querySelector('a').getAttribute('href'),
    mark: [...card.querySelectorAll('.home-idea-meta > span:not([hidden])')].map((span) => span.textContent).join(),
    lines: Math.round(card.querySelector('p').getBoundingClientRect().height / parseFloat(getComputedStyle(card.querySelector('p')).lineHeight)),
  }))`);
  // The page drawn and at rest, with no idea on it yet, and the section in view: a browser counts only the shifts inside
  // the window. What moves while any page of the site loads is not counted: its header filling in, the theme button a
  // script shows and, on Linux, the scrollbar that takes its room once the page is longer than the window.
  const settle = async () => {
    await until(`document.readyState === 'complete' && performance.getEntriesByName('first-contentful-paint').length === 1`, 'the first paint without the ideas');
    await evaluate(`document.querySelector('.home-ideas').scrollIntoView({ block: 'center' })`);
    await evaluate(`new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => { window.shifted = 0; done(); })), 200))`);
  };
  // What has moved since. The browser reports a shift a moment after it happens.
  const moved = () => evaluate('new Promise((done) => setTimeout(() => done(window.shifted), 150))');
  const hold = () => { gate = new Promise((done) => { release = done; }); };
  let release;
  // The lines in place of the text: which cards draw them, how they move, and which cards a screen reader passes over.
  const lines = () => evaluate(`[...document.querySelectorAll('.home-idea')].map((card) => { const style = getComputedStyle(card, '::before'); return [style.content === '""' && style.maskImage.includes('rect'), style.animationName, card.getAttribute('aria-hidden')]; })`);
  const loading = `document.querySelector('[data-loading]') !== null`;
  const note = `document.querySelector('div > .home-ideas-note:not([hidden])')?.textContent ?? ''`;

  // 1. The page is drawn, at its full height, while the answer is on its way, and nothing moves when it comes.
  //    Meanwhile the cards hold faint lines, which breathe unless the reader prefers reduced motion (the second width here).
  for (const width of [1280, 390]) {
    await size(width);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: width === 390 ? 'reduce' : 'no-preference' }] });
    hold();
    const from = requests.length;
    await open(chrome, site.url, '/zh/');
    await settle();
    assert.ok((await cards()).every(({ text }) => text === ''), 'the cards start empty');
    const before = await place();
    await until(loading, 'the lines of a slow answer');
    assert.deepEqual(await lines(), Array(2).fill([true, width === 390 ? 'none' : 'appear, breathe', 'true']), `the lines at ${width}px`);
    assert.deepEqual(await place(), before, `the lines take no room at ${width}px`);
    release();
    await until(`!!document.querySelector('.home-idea time').textContent`, 'the ideas');
    assert.deepEqual(await place(), before, `nothing moves at ${width}px`);
    assert.equal(await moved(), 0, `no layout shift at ${width}px`);
    assert.deepEqual((await lines()).map(([drawn, , unread]) => [drawn, unread]), Array(2).fill([false, null]), 'the lines go with the answer, and the cards can be read');
    const [first, second] = await cards();
    assert.deepEqual([first.text, first.markup, first.date, first.datetime, first.link], ['<img src=x onerror="window.broken = 1">\n第二行', 0, '2026年2月12日', '2026-02-11T18:00:00Z', '/ideas/'], 'an idea is text, dated in Shanghai');
    assert.deepEqual([second.text, second.lines], [ideas[1].body, 3], 'a long one is cut at three lines');
    assert.equal(await evaluate('window.broken'), undefined, 'markup in an idea never runs');
    assert.equal(requests.length, from + 1, 'one request');
  }
  const { method, path, query, headers } = requests.at(-1);
  assert.deepEqual([method, path, query.limit, query.published_at, headers.apikey, headers.authorization], ['GET', '/rest/v1/ideas', '2', 'not.is.null', 'sb_publishable_test', undefined], 'two published ideas, with the publishable key alone');

  await send('Emulation.setEmulatedMedia', { features: [] });

  // 2. English: its own text where there is one, else the labelled original, also before the English migration.
  //    A quick answer never shows the lines, now or later: the timer that would is gone.
  await evaluate(`window.name = 'quick'`);
  for (const path of ['/en/', '/']) {
    await open(chrome, site.url, path);
    await until(`!!document.querySelector('.home-idea time').textContent`, 'the ideas in English');
    assert.deepEqual((await cards()).map(({ text, lang, date, link, mark }) => [text, lang, date, link, mark]),
      [['Plain <b>text</b>', '', 'Feb 12, 2026', '/en/ideas/', ''], [ideas[1].body, 'zh-CN', 'Feb 4, 2026', '/en/ideas/', 'Chinese original']], path);
  }
  assert.equal(await evaluate(loading), false, 'no lines for a quick answer');
  answer = { rows: ideas, old: true };
  await open(chrome, site.url, '/en/');
  await until(`document.querySelectorAll('.home-idea-meta > span:not([hidden])').length === 2`, 'both labelled as originals without the English column');

  // 3. Whatever else comes back, the section keeps its room and says something sensible in it.
  for (const width of [1280, 390]) {
    await size(width);
    answer = { rows: ideas };
    await open(chrome, site.url, '/zh/');
    await until(`!!document.querySelector('.home-idea time').textContent`, 'the ideas');
    const whole = await place();
    const away = '灵感暂时没能载入，可以到灵感页看看。';
    for (const [label, next, says, left] of [
      ['one idea', { rows: ideas.slice(0, 1) }, '', 1], ['no idea', { rows: [] }, '还没有公开的灵感。', 0],
      ['an error', { status: 503 }, away, 0], ['a request that hangs', { hang: true }, away, 0], ['a lost connection', { drop: true }, away, 0],
    ]) {
      answer = next;
      await evaluate(`window.name = ${JSON.stringify(next.hang ? 'hurry' : '')}`);
      hold();
      await open(chrome, site.url, '/zh/');
      await settle();
      release();
      await until(says ? `${note} === ${JSON.stringify(says)}` : `!!document.querySelector('.home-idea time').textContent`, label);
      assert.equal(await evaluate(loading), false, `${label}: no lines are left`);
      assert.equal((await cards()).length, left, label);
      assert.deepEqual(await place(), whole, `${label}: the page is laid out the same at ${width}px`);
      assert.equal(await moved(), 0, `${label}: no layout shift at ${width}px`);
    }
  }

  // Without scripts the sentence alone stands in the same room: no cards, and no lines.
  await send('Emulation.setScriptExecutionDisabled', { value: true });
  await open(chrome, site.url, '/zh/');
  await until(`document.readyState === 'complete'`, 'the page without scripts');
  assert.deepEqual(await evaluate(`(() => { const box = document.querySelector('.home-ideas'); const said = box.querySelector('noscript > p'); return [said.textContent, said.offsetHeight === box.offsetHeight, [...box.querySelectorAll('.home-idea')].filter((card) => card.offsetHeight).length, document.querySelector('[data-loading]')]; })()`),
    ['灵感暂时没能载入，可以到灵感页看看。', true, 0, null], 'without scripts');
  await send('Emulation.setScriptExecutionDisabled', { value: false });

  // 4. The browser's bars take the page's paper: dark at first, whatever the system prefers, then as the switch says.
  await size(1280);
  const bars = `document.querySelector('meta[name="theme-color"]').content`;
  for (const scheme of ['dark', 'light']) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await open(chrome, site.url, '/zh/');
    assert.equal(await until(bars, 'the bars'), '#191815', `dark under a ${scheme} system`);
  }
  await until(`document.querySelector('.theme-toggle') && !document.querySelector('.theme-toggle').hidden`, 'the theme switch');
  await evaluate(`document.querySelector('.theme-toggle').click()`);
  await until(`${bars} === '#f5f0e6'`, 'light bars after the switch');
  await open(chrome, site.url, '/blog/');
  assert.equal(await until(bars, 'the bars'), '#f5f0e6', 'and on the next page, before its styles');
  assert.equal(await evaluate(`getComputedStyle(document.body).backgroundColor`), 'rgb(245, 240, 230)', 'the colour of the paper itself');

  // 5. A feed opened in the browser is a page in the site's colours, through XSLT where Chrome has it and CSS where not.
  for (const [feed, address] of [['/rss.xml', 'https://kosatomoro.space/rss.xml'], ['/en/rss.xml', 'https://kosatomoro.space/en/rss.xml']]) {
    await open(chrome, site.url, feed);
    await until(`getComputedStyle(document.documentElement).backgroundColor === 'rgb(245, 240, 230)'`, `${feed} on the site's paper`);
    const view = await evaluate(`(() => {
      const page = document.querySelector('.address');
      const own = document.querySelector('channel > link[rel="self"]');
      return page ? page.textContent : own && getComputedStyle(own).display === 'block' && getComputedStyle(own, '::before').content.slice(1, -1);
    })()`);
    assert.equal(view, address, `${feed} shows the address to copy`);
  }
  assert.deepEqual(chrome.pageErrors, [], 'no page error');
  console.log('Browser test (home pages) passed: the latest ideas drawn without moving the page, as text, in both languages, with faint lines only while a slow answer is on its way, and with one, none, an error, no network, no answer and no scripts; the browser bars following the theme; both feeds shown as pages.');
} finally {
  await chrome?.close();
  site?.close();
  supabase.closeAllConnections();
  supabase.close();
}
