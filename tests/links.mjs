// Shared by tests/artifacts.test.mjs (the real site) and scripts/test-content.mjs (the fixture site).
// Not named *.test.mjs, so `node --test tests/*.test.mjs` does not run it on its own.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);

// Every built page, the site root included: it serves the English home.
export const builtPages = (dist) => walk(dist).filter((file) => file.endsWith('.html'));

// Internal links, local assets (srcset candidates included) and hreflang alternates must reach built files, and in-page
// anchors (the skip link, table-of-contents entries) must reach an id on the same page.
export function checkLinks(dist) {
  for (const file of builtPages(dist)) {
    const html = readFileSync(file, 'utf8');
    const assertBuilt = (url) => {
      const target = join(dist, decodeURIComponent(new URL(url, 'https://kosatomoro.space').pathname));
      assert.ok(existsSync(target), `${file}: missing ${url}`);
      if (statSync(target).isDirectory()) assert.ok(existsSync(join(target, 'index.html')), `${file}: ${url} is not a page`);
    };
    for (const [, raw] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const value = raw.replaceAll('&amp;', '&');
      if (value.startsWith('#') && value.length > 1) {
        const id = value.slice(1);
        assert.ok(html.includes(` id="${id}"`) || html.includes(` id="${decodeURIComponent(id)}"`), `${file}: missing anchor ${value}`);
      } else if (value.startsWith('/') && !value.startsWith('//')) {
        assertBuilt(value);
      }
    }
    // A <source srcset> (the avatar's WebP and AVIF) names one or more candidates, each a URL and a size.
    for (const [, set] of html.matchAll(/\ssrcset="([^"]+)"/g)) {
      for (const candidate of set.split(',')) {
        const url = candidate.trim().split(/\s+/)[0];
        if (url.startsWith('/') && !url.startsWith('//')) assertBuilt(url);
      }
    }
    for (const [, href] of html.matchAll(/<link rel="alternate" hreflang="[^"]+" href="([^"]+)"/g)) assertBuilt(href);
  }
}
