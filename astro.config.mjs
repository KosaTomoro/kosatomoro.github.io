import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import { completePolicy } from './scripts/csp.mjs';
// Also loaded at config time, so src/config.ts must stay plain data (no astro:* imports, no import.meta.env).
import { site } from './src/config.ts';

const dist = new URL('./dist/', import.meta.url);
// The sitemap is written after the pages, so it can read each built page: anything marked noindex
// (search, the editor, 404 pages, empty categories) is left out, and articles carry their last change.
const builtPage = (page) => {
  const path = decodeURIComponent(new URL(page).pathname);
  try { return readFileSync(new URL(`.${path}index.html`, dist), 'utf8'); } catch { return ''; }
};

export default defineConfig({
  site: site.url,
  output: 'static',
  trailingSlash: 'always',
  // The site opens in English: src/pages/index.astro renders the English home at the root, and
  // /en/ stays its canonical address, so the root is left out of the sitemap. Do not turn the root
  // into a redirect: on GitHub Pages that is a blank meta-refresh page shown before the home.
  // /zh/ is the Chinese home, while every other Chinese page keeps its unprefixed URL, so the
  // sitemap cannot use one i18n prefix.
  integrations: [sitemap({
    filter: (page) => {
      const { pathname } = new URL(page);
      if (pathname === '/' || /^\/404\/?$/.test(pathname)) return false;
      return !/<meta name="robots" content="noindex/.test(builtPage(page));
    },
    serialize: (item) => {
      const html = builtPage(item.url);
      const changed = html.match(/property="article:modified_time" content="([^"]+)"/)?.[1]
        ?? html.match(/property="article:published_time" content="([^"]+)"/)?.[1];
      return changed ? { ...item, lastmod: changed } : item;
    },
  }), {
    // A page with a Content-Security-Policy (the owner's console) lists the hashes of its inline scripts and
    // styles, which are only known once it is built. Pages without one are left as they are.
    name: 'inline-hashes',
    hooks: {
      'astro:build:done': ({ dir }) => {
        const pages = (folder) => readdirSync(folder, { withFileTypes: true })
          .flatMap((entry) => entry.isDirectory() ? pages(join(folder, entry.name)) : entry.name.endsWith('.html') ? [join(folder, entry.name)] : []);
        for (const page of pages(fileURLToPath(dir))) {
          const html = readFileSync(page, 'utf8');
          const completed = completePolicy(html);
          if (completed !== html) writeFileSync(page, completed);
        }
      },
    },
  }],
  markdown: {
    // Syntax colours come from the --astro-code-* tokens in src/styles/global.css,
    // so code blocks follow the light and dark themes like everything else.
    shikiConfig: { theme: 'css-variables', wrap: false },
  },
});
