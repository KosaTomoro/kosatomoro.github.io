// Builds the kosa-admin package: `node scripts/admin/pack.mjs [--out folder]` writes kosa-admin-<version>.tgz there
// (default: dist-admin) and prints one JSON line with its path, SHA-256 and files. The package holds exactly the files
// the command loads, found by following its imports from scripts/admin/kosa-admin.mjs, at the same paths as in this
// repository. Node refuses to strip TypeScript under node_modules, so each .ts file is stripped here, with Node's own
// stripper, into a .js file, and imports are pointed at the .js names. Nothing else goes in: no data, no keys, no
// tests, and checkPackage refuses a file that looks like a secret, a personal address or a path on this machine.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { npmScript } from './update.mjs';
import { version } from './version.mjs';

const root = resolve(import.meta.dirname, '..', '..');
const posix = path => path.split(sep).join('/');

/** Every file of this repository the command loads, by following relative imports (type-only ones excepted). */
export function sourceFiles(from = root) {
  const found = new Set();
  const visit = file => {
    if (found.has(file)) return;
    found.add(file);
    const text = readFileSync(file, 'utf8');
    const imports = /^\s*(?:import|export)\s+(?!type\s)[^'";]*?\bfrom\s*['"](\.[^'"]+)['"]|^\s*import\s*['"](\.[^'"]+)['"]|\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/gm;
    for (const match of text.matchAll(imports)) visit(resolve(dirname(file), match[1] ?? match[2] ?? match[3]));
  };
  visit(join(from, 'scripts', 'admin', 'kosa-admin.mjs'));
  return [...found].map(file => posix(relative(from, file)))
    // The packer itself is not part of the command.
    .filter(file => file !== 'scripts/admin/pack.mjs').sort();
}

const relativeTs = /(\bfrom\s*|\bimport\s*\(\s*|^\s*import\s*)(['"])(\.{1,2}\/[^'"]+)\.ts\2/gm;

/** A file as the package holds it: TypeScript stripped, and relative .ts imports pointed at .js. */
export function transform(file, text) {
  const code = file.endsWith('.ts') ? stripTypeScriptTypes(text, { mode: 'strip' }) : text;
  return code.replace(relativeTs, (_, lead, quote, path) => lead + quote + path + '.js' + quote);
}

const dependencyNames = ['@napi-rs/keyring', 'sharp'];

export function manifest(from = root) {
  const dependencies = Object.fromEntries(dependencyNames.map(name => [name,
    JSON.parse(readFileSync(join(from, 'node_modules', ...name.split('/'), 'package.json'), 'utf8')).version]));
  return {
    name: 'kosa-admin',
    version,
    description: 'The owner\'s command line for kosatomoro.space: lets agents such as Codex and Claude Code add, edit and publish the site\'s content through its console.',
    keywords: ['kosatomoro', 'cli', 'agent-skill'],
    homepage: 'https://github.com/KosaTomoro/kosatomoro.github.io/tree/main/scripts/admin#readme',
    bugs: 'https://github.com/KosaTomoro/kosatomoro.github.io/issues',
    repository: { type: 'git', url: 'git+https://github.com/KosaTomoro/kosatomoro.github.io.git', directory: 'scripts/admin' },
    license: 'UNLICENSED',
    type: 'module',
    bin: { 'kosa-admin': 'scripts/admin/kosa-admin.mjs' },
    engines: { node: '>=22.12.0' },
    os: ['darwin', 'linux', 'win32'],
    dependencies,
  };
}

// Things no file of the package may hold. The site's address, repository and the loopback callback are public and
// expected; a project's keys come from the live page at sign-in and are never packed.
const forbidden = [
  ['a secret key', /sb_secret_[A-Za-z0-9]/],
  ['a service role key', /service_role/i],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['a GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/],
  ['a token', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['a Supabase project address', /https:\/\/[a-z0-9]{16,}\.supabase\.co/],
  ['an email address', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/],
  ['a path on a computer', /\/Users\/[A-Za-z]|\/home\/[a-z]|[A-Z]:\\Users\\/],
];

/** What is wrong with the package's files ({path: text}), if anything. */
export function checkPackage(files, expected) {
  const problems = [];
  const names = Object.keys(files).sort();
  const wanted = [...expected].sort();
  if (JSON.stringify(names) !== JSON.stringify(wanted)) {
    problems.push('files differ: ' + JSON.stringify({ unexpected: names.filter(name => !wanted.includes(name)), missing: wanted.filter(name => !names.includes(name)) }));
  }
  for (const [name, text] of Object.entries(files)) {
    for (const [what, pattern] of forbidden) if (pattern.test(text)) problems.push(`${name} holds ${what}`);
    if (name.endsWith('.ts')) problems.push(`${name} is TypeScript`);
    if (/from\s*['"]\.{1,2}\/[^'"]+\.ts['"]/.test(text)) problems.push(`${name} imports a .ts file`);
  }
  return problems;
}

/** The package's files, as {path inside the package: text}. */
export function packageFiles(from = root) {
  const files = {};
  for (const file of sourceFiles(from)) files[file.replace(/\.ts$/, '.js')] = transform(file, readFileSync(join(from, file), 'utf8'));
  files['scripts/admin/SKILL.md'] = readFileSync(join(from, 'scripts', 'admin', 'SKILL.md'), 'utf8');
  files['README.md'] = readFileSync(join(from, 'scripts', 'admin', 'README.md'), 'utf8');
  files['package.json'] = JSON.stringify(manifest(from), null, 2) + '\n';
  return files;
}

export function pack({ out = join(root, 'dist-admin'), from = root } = {}) {
  const files = packageFiles(from);
  const problems = checkPackage(files, [...sourceFiles(from).map(file => file.replace(/\.ts$/, '.js')), 'scripts/admin/SKILL.md', 'README.md', 'package.json']);
  if (problems.length) throw new Error('The package is not what it should be:\n' + problems.join('\n'));
  const staging = mkdtempSync(join(tmpdir(), 'kosa-admin-pack-'));
  try {
    const folder = join(staging, 'package');
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      writeFileSync(join(folder, name), text);
    }
    mkdirSync(out, { recursive: true });
    const npm = npmScript();
    const args = ['pack', folder, '--pack-destination', staging, '--json', '--ignore-scripts'];
    const result = npm ? spawnSync(process.execPath, [npm, ...args], { encoding: 'utf8' })
      : spawnSync('npm', args, { encoding: 'utf8', shell: process.platform === 'win32' });
    if (result.status !== 0) throw new Error('npm pack failed:\n' + result.stderr);
    const [packed] = JSON.parse(result.stdout);
    const listed = packed.files.map(file => file.path).sort();
    if (JSON.stringify(listed) !== JSON.stringify(Object.keys(files).sort())) throw new Error('npm packed other files: ' + listed.join(', '));
    const file = join(out, packed.filename);
    rmSync(file, { force: true });
    renameSync(join(staging, packed.filename), file);
    const bytes = readFileSync(file);
    return { file, version, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, files: listed };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  if ((args.length && at !== 0) || (at === 0 && args.length !== 2)) {
    console.error('Usage: node scripts/admin/pack.mjs [--out folder]');
    process.exit(2);
  }
  console.log(JSON.stringify({ ok: true, ...pack({ out: at === 0 ? resolve(args[1]) : undefined }) }));
}
