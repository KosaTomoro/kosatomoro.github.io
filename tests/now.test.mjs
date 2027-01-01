// The Now pages: the rules of src/lib/now-schema.ts one by one, and both pages showing src/data/now.json, or staying out
// of reach while it is empty. scripts/test-content.mjs runs the page test on its fixture content too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkNow } from '../src/lib/now-schema.ts';
import { builtPages } from './links.mjs';
import { escapeHtml, hasNow, monthLabel, now, posts, translations } from './content.mjs';

const book = { status: 'reading', title: { zh: '书名', en: 'A book' }, author: { zh: '作者', en: 'An author' }, note: { zh: '一句话', en: 'A line' } };
const full = (edit = (value) => value) => edit({ updated: '2026-02', focus: [{ zh: '一件事', en: 'One thing' }], shelf: [book] });
const refuses = (run, message) => assert.throws(run, (error) => message.test(error.message), `expected ${message}`);

test('now.json needs both languages, a real month and its limits, or nothing at all', () => {
  assert.equal(checkNow(now).shelf.length, now.shelf.length);
  assert.deepEqual(checkNow({ focus: [], shelf: [] }), { focus: [], shelf: [] });
  assert.equal(checkNow(full()).updated, '2026-02');
  assert.equal(checkNow(full((value) => ({ ...value, focus: [] }))).shelf.length, 1);
  refuses(() => checkNow({ updated: '2026-02', focus: [], shelf: [] }), /nothing that was updated/);
  refuses(() => checkNow([]), /must be a JSON object/);
  refuses(() => checkNow({ shelf: [] }), /"focus" must be a list/);
  for (const updated of [undefined, '2026-13', '2026-2', '2026-02-01']) refuses(() => checkNow(full((value) => ({ ...value, updated }))), /needs the month it was updated written YYYY-MM/);
  refuses(() => checkNow(full((value) => ({ ...value, focus: [{ zh: '一件事' }] }))), /needs focus 1 in English/);
  refuses(() => checkNow(full((value) => ({ ...value, focus: [{ zh: '长'.repeat(101), en: 'One thing' }] }))), /focus 1 in Chinese in 100 characters or fewer/);
  refuses(() => checkNow(full((value) => ({ ...value, mood: 'fine' }))), /a field the site does not use: "mood"/);
  const shelf = (edit) => () => checkNow(full((value) => ({ ...value, shelf: [{ ...book, ...edit }] })));
  refuses(shelf({ status: 'done' }), /needs the status reading or finished/);
  refuses(shelf({ title: 'A book' }), /needs a title in Chinese and English/);
  refuses(shelf({ author: undefined }), /needs an author in Chinese and English/);
  refuses(shelf({ note: { zh: '', en: 'A line' } }), /needs a note in Chinese/);
  refuses(shelf({ post: '/blog/x/' }), /needs "post" to be an article's slug/);
  refuses(shelf({ rating: 5 }), /a field the site does not use: "rating"/);
});

test('the Now pages show what now.json holds, and nothing leads to them while it is empty', () => {
  const sitemap = readFileSync(resolve('dist/sitemap-0.xml'), 'utf8');
  for (const [path, locale, published] of [['now/', 'zh', posts], ['en/now/', 'en', translations]]) {
    const html = readFileSync(resolve('dist', path, 'index.html'), 'utf8');
    assert.ok(html.includes(`hreflang="${locale === 'zh' ? 'en' : 'zh-CN'}" href="https://kosatomoro.space/${locale === 'zh' ? 'en/now/' : 'now/'}"`), `${path}: its other language`);
    assert.equal(/<meta name="robots" content="noindex/.test(html), !hasNow, `${path}: indexed only with content`);
    assert.equal(sitemap.includes(`<loc>https://kosatomoro.space/${path}</loc>`), hasNow, `${path}: in the sitemap only with content`);
    if (hasNow) assert.ok(html.includes(`<time datetime="${now.updated}">${monthLabel(now.updated)}</time>`), `${path}: the month`);
    else assert.match(html, /class="empty-state"/, `${path}: an empty page says so`);
    const focus = html.match(/<ul class="focus-list group">(.*?)<\/ul>/s)?.[1] ?? '';
    assert.deepEqual([...focus.matchAll(/<li>([^<]*)<\/li>/g)].map(([, text]) => text), now.focus.map((item) => escapeHtml(item[locale])), `${path}: the focus, in order`);
    // Books being read come first, each group in the file's order.
    const shelf = [...now.shelf.filter(({ status }) => status === 'reading'), ...now.shelf.filter(({ status }) => status === 'finished')];
    const rows = html.split('<li class="shelf-item"').slice(1);
    assert.equal(rows.length, shelf.length, `${path}: a row per book`);
    rows.forEach((row, index) => {
      const { status, title, author, note, post } = shelf[index];
      assert.ok(row.startsWith(` data-status="${status}"`), `${path}: the state of book ${index + 1}`);
      for (const text of [`<h3>${escapeHtml(title[locale])}</h3><p>${escapeHtml(author[locale])}</p>`, `<p>${escapeHtml(note[locale])}</p>`]) assert.ok(row.includes(text), `${path}: ${text}`);
      // A link only to an article published in this language, so taking one offline never stops a publish.
      const link = post && published.some(({ slug }) => slug === post) ? `${locale === 'en' ? '/en' : ''}/blog/${post}/` : undefined;
      assert.equal(row.split('</li>')[0].match(/href="([^"]+)"/)?.[1], link, `${path}: the article of book ${index + 1}`);
    });
  }
  const dist = resolve('dist');
  for (const file of builtPages(dist)) {
    // The language switch of the Now pages themselves is the one link an empty pair keeps.
    if (/[\\/]now[\\/]index\.html$/.test(file)) continue;
    assert.equal(/href="(?:\/en)?\/now\/"/.test(readFileSync(file, 'utf8')), hasNow && !file.endsWith(join('ideas', 'admin', 'index.html')), `${file}: a link to the Now page`);
  }
});
