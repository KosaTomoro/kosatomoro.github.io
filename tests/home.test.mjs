// The latest ideas on the home pages, which a script reads once the page is drawn (scripts/test-browser-home.mjs runs it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dist = resolve('dist');
const read = (path) => readFileSync(join(dist, path), 'utf8');
const homes = [['index.html', '/en'], ['en/index.html', '/en'], ['zh/index.html', '']];

test('the home pages keep room for the latest ideas exactly when Ideas is on', () => {
  for (const [page, prefix] of homes) {
    const html = read(page);
    const on = html.match(/<nav class="primary-nav"[^>]*>([^]*?)<\/nav>/)[1].includes(`href="${prefix}/ideas/"`);
    const section = html.match(/<section class="home-row"[^>]* data-home-ideas[^>]*>[^]*?<\/section>/)?.[0];
    assert.equal(Boolean(section), on, `${page}: the section`);
    assert.equal((html.match(/<script type="module" src=/g) ?? []).length, on ? 1 : 0, `${page}: its script, and no other`);
    if (!on) continue;
    assert.match(section, /\sdata-url="https?:\/\/[^"]+" data-key="sb_publishable_[^"]+"/, `${page}: the read-only configuration`);
    // Two empty cards, kept from screen readers until they hold an idea, so the page is as tall before the ideas arrive as after, and nothing that looks like an idea.
    assert.equal(section.split('<article class="home-idea" aria-hidden="true">').length - 1, 2, `${page}: two cards`);
    assert.equal(section.split('<p dir="auto"></p>').length - 1, 2, `${page}: empty until the script fills them`);
    assert.ok(section.includes(`<a class="text-link chev" href="${prefix}/ideas/">${prefix ? 'All ideas' : '全部灵感'}</a>`), `${page}: the way to all of them`);
    assert.match(section, /<noscript><p class="home-ideas-note">[^<]+<\/p><\/noscript>/, `${page}: a sentence without scripts`);
  }
});
