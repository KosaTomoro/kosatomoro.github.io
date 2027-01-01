// Built, the home pages' list of works: the rules of src/lib/built-schema.ts one by one, and each home page showing
// src/data/built.json. scripts/test-content.mjs runs the second test on its fixture works too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkBuilt } from '../src/lib/built-schema.ts';
import { escapeHtml, works } from './content.mjs';

const work = (edit = (entry) => entry) => [edit({ title: { zh: '作品', en: 'A work' }, summary: { zh: '简介', en: 'A summary' }, parts: [{ zh: '部分', en: 'Part' }], link: 'https://example.com/work' })];
const refuses = (run, message) => assert.throws(run, (error) => message.test(error.message), `expected ${message}`);

test('a work needs both languages, a public address and its limits', () => {
  assert.deepEqual(checkBuilt(works).map(({ link }) => link), works.map(({ link }) => link));
  assert.deepEqual(checkBuilt([]), []);
  assert.deepEqual(checkBuilt(work(({ parts: _, ...entry }) => entry))[0].parts, []);
  refuses(() => checkBuilt({}), /must be a list/);
  refuses(() => checkBuilt(Array.from({ length: 6 }, () => work()[0])), /at most 5 entries, not 6/);
  refuses(() => checkBuilt(work((entry) => ({ ...entry, title: { zh: '作品' } }))), /needs a title in English/);
  refuses(() => checkBuilt(work((entry) => ({ ...entry, title: '作品' }))), /needs a title in Chinese and English/);
  refuses(() => checkBuilt(work((entry) => ({ ...entry, summary: { zh: '长'.repeat(121), en: 'A summary' } }))), /a summary in Chinese in 120 characters or fewer, not 121/);
  refuses(() => checkBuilt(work((entry) => ({ ...entry, summary: { zh: '简介', en: ' A summary' } }))), /has spaces around a summary in English/);
  refuses(() => checkBuilt(work((entry) => ({ ...entry, parts: Array.from({ length: 5 }, () => ({ zh: '部分', en: 'Part' })) }))), /at most 4 entries/);
  refuses(() => checkBuilt(work((entry) => ({ ...entry, year: 2026 }))), /a field the site does not use: "year"/);
  for (const link of ['http://example.com', 'javascript:alert(1)', '/projects/', 'https://localhost', undefined]) refuses(() => checkBuilt(work((entry) => ({ ...entry, link }))), /needs "link" to be a public https address/);
});

test('the home pages show every work in order, or no section at all', () => {
  for (const [page, locale] of [['index.html', 'en'], ['en/index.html', 'en'], ['zh/index.html', 'zh']]) {
    const html = readFileSync(resolve('dist', page), 'utf8');
    const rows = html.split('<li class="built-item">').slice(1);
    assert.equal(rows.length, works.length, `${page}: a row per work`);
    assert.equal(html.includes('id="built-title"'), works.length > 0, `${page}: the heading stands only over something`);
    rows.forEach((row, index) => {
      const { title, summary, parts = [], link } = works[index];
      assert.ok(row.includes(`<h3><a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(title[locale])}<`), `${page}: the name and address of work ${index + 1}`);
      assert.ok(row.includes(`<p>${escapeHtml(summary[locale])}</p>`), `${page}: what work ${index + 1} is`);
      const shown = row.match(/<ul class="built-parts">(.*?)<\/ul>/s)?.[1] ?? '';
      assert.deepEqual([...shown.matchAll(/<li>([^<]*)<\/li>/g)].map(([, part]) => part), parts.map((part) => escapeHtml(part[locale])), `${page}: the parts of work ${index + 1}`);
    });
  }
});
