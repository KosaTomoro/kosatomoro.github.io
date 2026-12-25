// `./admin install`, run by the owner from a checkout: it puts a self-contained
// copy of the CLI and the signed program in one place in the home folder, with
// the command ~/.local/bin/kosa-admin. The command then works from any folder,
// whatever happens to the checkout it was installed from.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync,
  writeFileSync, chmodSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { build, installDirectory, installedBinary, invoke, swiftSources, targetSource } from './broker.mjs';
import { Failure } from './result.mjs';

const checkout = resolve(import.meta.dirname, '../..');
const command = home => join(home, '.local/bin/kosa-admin');

/** Every file of this repository the CLI loads, found by following its imports, so none can be left out. */
export function sourceFiles(root = checkout) {
  const found = new Set();
  const visit = file => {
    if (found.has(file)) return;
    found.add(file);
    const text = readFileSync(file, 'utf8');
    const imports = /^\s*(?:import|export)\s+(?!type\s)[^'";]*?\bfrom\s*['"](\.[^'"]+)['"]|^\s*import\s*['"](\.[^'"]+)['"]|\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/gm;
    for (const match of text.matchAll(imports)) visit(resolve(dirname(file), match[1] ?? match[2] ?? match[3]));
  };
  visit(join(root, 'scripts/admin/cli.mjs'));
  return [...found].map(file => relative(root, file)).filter(file => file !== 'scripts/admin/install.mjs').sort();
}

/** sharp and what it needs on this Mac, as installed in the checkout. */
function packageFolders(root) {
  const found = new Map();
  const visit = (name, from) => {
    let folder;
    for (let base = from; ; base = dirname(base)) {
      const candidate = join(base, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) { folder = candidate; break; }
      if (base === root || base === dirname(base)) return;
    }
    if (found.has(folder)) return;
    found.set(folder, name);
    const info = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
    for (const next of Object.keys({ ...info.dependencies, ...info.optionalDependencies })) visit(next, folder);
  };
  visit('sharp', root);
  if (!found.size) throw new Failure('dependencies_missing');
  return [...found.keys()];
}

function stamp() {
  const compiler = execFileSync('/usr/bin/xcrun', ['swiftc', '--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const hash = createHash('sha256').update(targetSource()).update(compiler);
  for (const name of swiftSources) hash.update(readFileSync(join(import.meta.dirname, name)));
  return hash.digest('hex');
}

function commit(root) {
  try {
    return execFileSync('/usr/bin/git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/**
 * A new program is a new identity to the keychain: it could neither use nor
 * revoke a session the old one holds. So it is rebuilt only when its sources or
 * the compiler changed, and never while the old one holds a session.
 */
export async function install({ home = homedir(), root = checkout, held = binary => invoke({ op: 'held' }, binary), fixture } = {}) {
  if (process.platform !== 'darwin') throw new Failure('mac_required');
  if (!existsSync(join(import.meta.dirname, 'Vault.swift'))) throw new Failure('run_from_checkout');
  const directory = installDirectory(home);
  const binary = installedBinary(home);
  const link = command(home);
  const app = join(directory, 'app');
  const launcher = join(app, 'admin');
  const present = lstatSync(link, { throwIfNoEntry: false });
  if (present && !(present.isSymbolicLink() && readlinkSync(link) === launcher)) throw new Failure('command_exists');
  const files = sourceFiles(root);
  const packages = packageFolders(root);

  const current = stamp();
  let previous = null;
  try { previous = JSON.parse(readFileSync(join(directory, 'build.json'), 'utf8')); } catch {}
  let program = 'kept';
  let stranded = false;
  if (!existsSync(binary) || previous?.stamp !== current) {
    if (existsSync(binary)) {
      try {
        if ((await held(binary)).state === 'held') throw new Failure('logout_first');
      } catch (error) {
        // Already stranded: nothing left to protect. Anything else stops here.
        if (error.code !== 'session_other_build') throw error;
        stranded = true;
      }
    }
    mkdirSync(join(directory, 'bin'), { recursive: true, mode: 0o700 });
    build(join(directory, 'bin'), fixture);
    program = 'built';
  }

  const next = join(directory, 'app.new');
  rmSync(next, { recursive: true, force: true });
  for (const file of files) {
    mkdirSync(dirname(join(next, file)), { recursive: true });
    copyFileSync(join(root, file), join(next, file));
  }
  for (const folder of packages) cpSync(folder, join(next, relative(root, folder)), { recursive: true, dereference: true });
  copyFileSync(join(root, 'admin'), join(next, 'admin'));
  chmodSync(join(next, 'admin'), 0o755);
  copyFileSync(join(root, 'scripts/admin/README.md'), join(next, 'README.md'));
  writeFileSync(join(next, 'package.json'), '{ "private": true, "type": "module" }\n');
  const old = join(directory, 'app.old');
  rmSync(old, { recursive: true, force: true });
  if (existsSync(app)) renameSync(app, old);
  renameSync(next, app);
  rmSync(old, { recursive: true, force: true });
  writeFileSync(join(directory, 'build.json'), JSON.stringify({ stamp: current, commit: commit(root) }) + '\n');
  if (!present) {
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(launcher, link);
  }
  return { state: 'installed', command: link, readme: join(app, 'README.md'), commit: commit(root), program, stranded };
}
