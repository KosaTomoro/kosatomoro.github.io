// Copies the site's content rules to the two places that cannot import the originals:
// - supabase/functions/_shared/, for the publish function: Supabase bundles a function from supabase/functions/ only;
// - src/lib/console-rules/, for the console's own checks in the browser: src/i18n.ts imports the originals, so the
//   chunk the console's script shares with the public Ideas timeline holds them, and any binding the console used from
//   them would join that chunk and change the timeline's script (AGENTS.md, Owner's console).
// Each copy is its original with one line on top. Run `npm run sync:function-rules` after changing either original;
// tests/console-publish.test.mjs fails while a copy differs.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// The article rules import content-schema.ts, dates.ts and categories.ts, so those travel with them.
export const ruleFiles = ['src/lib/content-schema.ts', 'src/lib/dates.ts', 'src/lib/categories.ts', 'src/lib/article-markdown.ts', 'src/lib/article-files.ts'];
export const copyFolders = ['supabase/functions/_shared', 'src/lib/console-rules'];
export const copiesOf = (file) => copyFolders.map((folder) => join(folder, file.split('/').pop()));
export const copyText = (file, text) =>
  `// A copy of ${file}, made by scripts/sync-function-rules.mjs. Edit the original and run npm run sync:function-rules.\n${text}`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const file of ruleFiles) {
    for (const copy of copiesOf(file)) {
      mkdirSync(dirname(join(root, copy)), { recursive: true });
      writeFileSync(join(root, copy), copyText(file, readFileSync(join(root, file), 'utf8')));
      console.log(`${file} → ${copy}`);
    }
  }
}
