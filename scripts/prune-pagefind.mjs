// The search page talks to Pagefind's core API directly, so its ready-made interface files are never
// requested. Removing them after indexing keeps about 0.4 MB of unused files out of every deploy.
import { readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = join(resolve(process.argv[2] ?? 'dist'), 'pagefind');
const unused = readdirSync(dir).filter((name) => /^pagefind-(?:[\w-]*ui|highlight)\b.*\.(?:js|css)$/.test(name));
for (const name of unused) rmSync(join(dir, name));
console.log(`Removed ${unused.length} unused Pagefind interface files.`);
