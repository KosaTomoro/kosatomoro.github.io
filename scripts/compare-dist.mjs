// Proves that a change leaves the built site as it was: builds two versions with `npm run build`, each in its own
// temporary directory, with its own empty Astro cache and the same environment, then compares every HTML, XML, TXT and
// JSON file. The names of hashed assets (/_astro/…) are replaced by a placeholder first, since a changed script or
// stylesheet renames them; each page whose text is the same then also has to load the same scripts and stylesheets,
// including the chunks its scripts import, so a page cannot pass while running changed code. Exits 1 on any
// difference.
//
// Usage: node scripts/compare-dist.mjs [base] [head] [--keep]
//   base  a Git ref, origin/main by default
//   head  a Git ref; leave it out to build the working tree as it is now (tracked files and untracked ones Git
//         does not ignore)
//   --keep  leave the temporary directories for a closer look
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { linkNodeModules } from './link-node-modules.mjs';

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const [base = 'origin/main', head] = args.filter((arg) => arg !== '--keep');
const root = resolve('.');
const work = mkdtempSync(join(tmpdir(), 'kosa-compare-dist-'));
const git = (...command) => {
  const result = spawnSync('git', command, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${command.join(' ')}: ${result.stderr}`);
  return result.stdout;
};

// A copy of the project at a ref (git archive) or of the working tree. When its lockfile is the same as this
// checkout's, it links this checkout's packages into a node_modules folder of its own (link-node-modules.mjs). That
// works for a ref of any age, and the two builds, which run at once, never share an Astro cache or touch this
// checkout's. Otherwise it installs its own packages.
function prepare(label, ref) {
  const dir = join(work, label);
  mkdirSync(dir);
  if (ref) {
    const archive = spawnSync('git', ['archive', '--format=tar', ref], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
    if (archive.status !== 0) throw new Error(`git archive ${ref}: ${archive.stderr}`);
    const untar = spawnSync('tar', ['-x', '-C', dir], { input: archive.stdout });
    if (untar.status !== 0) throw new Error(`tar: ${untar.stderr}`);
  } else {
    for (const file of git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean)) {
      if (!existsSync(join(root, file))) continue; // deleted in the working tree
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      cpSync(join(root, file), join(dir, file));
    }
  }
  const lock = (folder) => existsSync(join(folder, 'package-lock.json')) ? readFileSync(join(folder, 'package-lock.json'), 'utf8') : '';
  if (lock(dir) === lock(root) && existsSync(join(root, 'node_modules'))) linkNodeModules(root, dir);
  else {
    console.log(`${label}: its package-lock.json differs from this checkout's, so it gets its own npm ci.`);
    const install = spawnSync('npm', ['ci', '--no-audit', '--no-fund', '--cache', join(work, 'npm-cache')], { cwd: dir, encoding: 'utf8' });
    if (install.status !== 0) throw new Error(`${label}: npm ci failed\n${install.stdout}${install.stderr}`);
  }
  return dir;
}

const build = (label, dir) => new Promise((done, fail) => {
  const child = spawn('npm', ['run', 'build'], { cwd: dir, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  child.on('close', (status) => status === 0 ? done(join(dir, 'dist')) : fail(new Error(`${label}: npm run build failed\n${log.slice(-4000)}`)));
});

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
const compared = /\.(?:html|xml|txt|json)$/;
const normalize = (text) => text.replace(/\/_astro\/[^"'\s()<>]+?\.(css|js)\b/g, '/_astro/[asset].$1');
const files = (dist) => new Map(walk(dist).map((file) => [relative(dist, file).split(sep).join('/'), file]));
// Everything a page loads from /_astro/: its stylesheets and scripts, the chunks those scripts import, and what the
// stylesheets refer to. The names carry a hash of the content, so the same names mean the same files.
function loaded(dist, html) {
  const seen = new Set();
  const visit = (name) => {
    const file = join(dist, '_astro', name);
    if (seen.has(name) || !existsSync(file)) return;
    seen.add(name);
    if (!/\.(?:js|css)$/.test(name)) return;
    for (const [, next] of readFileSync(file, 'utf8').matchAll(/(?:\.\/|\/_astro\/|["'`]_astro\/)([\w.-]+\.\w+)/g)) visit(next);
  };
  for (const [, name] of html.matchAll(/\/_astro\/([\w.-]+\.\w+)/g)) visit(name);
  return [...seen].sort();
}

function firstDifference(a, b) {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  const window = (text) => JSON.stringify(text.slice(Math.max(0, at - 60), at + 100));
  return `at character ${at}:\n      base: ${window(a)}\n      head: ${window(b)}`;
}

try {
  const baseLabel = `base (${base})`;
  const headLabel = `head (${head ?? 'working tree'})`;
  const [baseDist, headDist] = await Promise.all([build(baseLabel, prepare('base', base)), build(headLabel, prepare('head', head))]);
  const before = files(baseDist);
  const after = files(headDist);
  const problems = [];
  let same = 0;
  for (const [path, file] of before) {
    if (!compared.test(path)) continue;
    if (!after.has(path)) { problems.push(`only in base: ${path}`); continue; }
    const rawA = readFileSync(file, 'utf8');
    const rawB = readFileSync(after.get(path), 'utf8');
    const a = normalize(rawA);
    const b = normalize(rawB);
    if (a !== b) { problems.push(`differs: ${path} ${firstDifference(a, b)}`); continue; }
    const [loadsA, loadsB] = [loaded(baseDist, rawA), loaded(headDist, rawB)];
    if (loadsA.join() === loadsB.join()) { same++; continue; }
    const missing = (from, to) => from.filter((name) => !to.includes(name)).join(', ') || 'nothing';
    problems.push(`differs: ${path} loads changed scripts or stylesheets:\n      base: ${missing(loadsA, loadsB)}\n      head: ${missing(loadsB, loadsA)}`);
  }
  for (const path of after.keys()) if (compared.test(path) && !before.has(path)) problems.push(`only in head: ${path}`);
  // Everything else (images, fonts, Pagefind's binary index) is reported for information, and so are the hashed
  // assets as a whole: a page that loads a changed one is already listed above.
  const others = (map) => [...map.keys()].filter((path) => !compared.test(path) && !path.startsWith('_astro/'));
  const otherBase = others(before);
  const otherChanged = otherBase.filter((path) => !after.has(path) || !readFileSync(before.get(path)).equals(readFileSync(after.get(path)))).length
    + others(after).filter((path) => !before.has(path)).length;
  const assets = (map) => [...map.keys()].filter((path) => path.startsWith('_astro/')).sort().join('\n');
  console.log(`Compared ${same + problems.filter((line) => line.startsWith('differs')).length} HTML, XML, TXT and JSON files: ${same} identical.`);
  console.log(`Other files (images, search index, favicon): ${otherBase.length} in base, ${otherChanged} added, removed or changed.`);
  console.log(`Hashed assets under /_astro/: ${assets(before) === assets(after) ? 'the same names' : 'renamed (a script or stylesheet changed)'}.`);
  if (problems.length) {
    console.error(`\n${problems.length} difference${problems.length === 1 ? '' : 's'}:\n${problems.map((line) => `  ${line}`).join('\n')}`);
    process.exitCode = 1;
  } else console.log('No differences.');
} finally {
  if (keep) console.log(`Kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
