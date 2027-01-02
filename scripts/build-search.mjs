// Each published article and each visible fact is a separate result. Pagefind reads the
// rendered markup so drafts and hidden entries never reach it, even on an otherwise empty site.
// Usage: node scripts/build-search.mjs [dist directory, default ./dist]
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as pagefind from 'pagefind';

const dist = resolve(process.argv[2] ?? 'dist');
const stop = (step, errors) => { if (errors?.length) throw new Error(`Pagefind could not ${step}:\n${errors.join('\n')}`); };
try {
  const { index, errors } = await pagefind.createIndex({});
  stop('start', errors);
  // Article pages are /blog/<slug>/ and /en/blog/<slug>/; category pages sit one level deeper.
  const added = await index.addDirectory({ path: dist, glob: '{blog,en/blog}/*/index.html' });
  stop('read the article pages', added.errors);
  // A single Curiosities page contains several independent documents. Give each its
  // own permanent fragment URL, excluding the video section and the rest of the page.
  let facts = 0;
  for (const prefix of ['', 'en/']) {
    const path = `${prefix}curiosities/`;
    const html = readFileSync(join(dist, path, 'index.html'), 'utf8');
    const lang = html.match(/<html lang="([^"]+)"/)[1];
    for (const [item, id] of html.matchAll(/<li class="curiosity-item" id="(fact-\d+)"[\s\S]*?<\/li>/g)) {
      const url = `/${path}#${id}`;
      const result = await index.addHTMLFile({ url, content: `<html lang="${lang}"><body><ol>${item}</ol></body></html>` });
      stop(`index ${url}`, result.errors);
      facts++;
    }
  }
  stop('write the index', (await index.writeFiles({ outputPath: join(dist, 'pagefind') })).errors);
  console.log(`Indexed ${added.page_count} article pages and ${facts} facts for search.`);
} finally {
  await pagefind.close();
}
