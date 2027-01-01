// The contact links of src/contact.ts: in every footer, and at the end of the home pages' About.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { builtPages } from './links.mjs';
import { site } from '../src/config.ts';
import { contact } from '../src/contact.ts';

const dist = resolve('dist');

test('every page links the contact addresses, and the home pages repeat them after the About text', () => {
  const links = [`mailto:${contact.email}`, contact.x, contact.youtube];
  for (const file of builtPages(dist)) {
    const html = readFileSync(file, 'utf8');
    const footer = html.match(/<footer class="site-footer[^]*?<\/footer>/)?.[0];
    if (!footer) { assert.ok(file.endsWith(join('ideas', 'admin', 'index.html')), `${file}: no footer`); continue; }
    const hrefs = [...footer.matchAll(/<div class="footer-links">[^]*/g)][0][0].matchAll(/<a href="([^"]+)"/g);
    assert.deepEqual([...hrefs].map(([, href]) => href).slice(0, 5), [...links, site.github, file.startsWith(join(dist, 'en')) || file === join(dist, 'index.html') ? '/en/rss.xml' : '/rss.xml'], `${file}: the footer's links`);
  }
  for (const page of ['index.html', 'en/index.html', 'zh/index.html']) {
    const html = readFileSync(join(dist, page), 'utf8');
    const row = html.match(/<\/div>\s*<p class="about-contact"[^>]*>([^]*?)<\/p>/)?.[1] ?? '';
    assert.deepEqual([...row.matchAll(/href="([^"]+)"/g)].map(([, href]) => href), links, `${page}: the contact row`);
    for (const [link] of row.matchAll(/<a [^>]*href="https:[^>]*>/g)) assert.match(link, /target="_blank" rel="noopener noreferrer"/);
    // The author's profiles, as search engines read them.
    const person = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]*)</)[1])['@graph'][1];
    assert.deepEqual(person.sameAs, [site.github, contact.x, contact.youtube]);
  }
});
