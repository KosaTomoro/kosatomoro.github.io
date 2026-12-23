// Builds the search index after the pages, with Pagefind's Node API: only article pages, and a Chinese and an English
// index kept apart by each page's lang attribute. The Pagefind CLI indexes every page of the site when no page is an
// article, and refuses to write anything when told to look only at articles; with no published article this writes
// an empty index instead, so the search page still loads and finds nothing.
// Usage: node scripts/build-search.mjs [dist directory, default ./dist]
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
  stop('write the index', (await index.writeFiles({ outputPath: join(dist, 'pagefind') })).errors);
  console.log(`Indexed ${added.page_count} article page${added.page_count === 1 ? '' : 's'} for search.`);
} finally {
  await pagefind.close();
}
