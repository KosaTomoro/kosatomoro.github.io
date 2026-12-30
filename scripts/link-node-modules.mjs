// Gives a copy of the project a node_modules folder of its own that links each of the checkout's packages, so the
// copy builds with the same dependencies without an install, but with caches of its own.
//
// Astro keeps its build cache in node_modules/.astro, including the content store that article pages are rendered
// from: a build loads the store when it starts and reads it again while it bundles the pages. Vite keeps its cache in
// node_modules/.vite. A copy that linked the whole folder would read and write the checkout's caches, and two builds
// running at once would race on one store, so that one could render the other's articles. Dot entries are tool
// state (.astro, .vite, .cache, npm's .package-lock.json), so all of them are left out except .bin, which npm
// scripts need. Each copy then starts with empty caches, and the checkout's caches are never touched.
import { mkdirSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

export function linkNodeModules(checkout, copy) {
  const packages = join(checkout, 'node_modules');
  const own = join(copy, 'node_modules');
  mkdirSync(own);
  for (const name of readdirSync(packages)) {
    if (name.startsWith('.') && name !== '.bin') continue;
    // A junction on Windows, which needs no privilege there; the same directory link elsewhere.
    symlinkSync(join(packages, name), join(own, name), process.platform === 'win32' ? 'junction' : 'dir');
  }
}
