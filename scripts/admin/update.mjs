// `kosa-admin update`: installs the newest release of this command line over this one, with the npm of the Node that
// runs it and into the same place, then refreshes the agents' skill. Releases are the repository's GitHub releases
// tagged kosa-admin-v<version>, each with the package kosa-admin-<version>.tgz attached (scripts/admin/pack.mjs).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { repository } from '../../src/config.ts';
import { Failure } from './result.mjs';
import { version } from './version.mjs';

const tag = /^kosa-admin-v(\d+)\.(\d+)\.(\d+)$/;
const newer = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
};

/** The newest published release and its package, or null. */
export async function latestRelease({ fetchImpl = fetch } = {}) {
  let releases;
  try {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}/releases?per_page=100`, {
      headers: { accept: 'application/vnd.github+json' }, credentials: 'omit', redirect: 'follow', signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error('status');
    releases = await response.json();
  } catch {
    throw new Failure('update_unavailable');
  }
  if (!Array.isArray(releases)) throw new Failure('update_unavailable');
  let best = null;
  for (const release of releases) {
    const match = typeof release?.tag_name === 'string' && !release.draft && !release.prerelease ? release.tag_name.match(tag) : null;
    if (!match) continue;
    const number = match.slice(1, 4).map(Number);
    const name = `kosa-admin-${number.join('.')}.tgz`;
    const asset = Array.isArray(release.assets) ? release.assets.find(item => item?.name === name) : null;
    const url = asset?.browser_download_url;
    if (typeof url !== 'string' || !url.startsWith(`https://github.com/${repository}/releases/download/`) || !/^[A-Za-z0-9:/._-]+$/.test(url)) continue;
    if (!best || newer(number, best.number)) best = { number, version: number.join('.'), url };
  }
  return best;
}

/** Where npm put this copy: <prefix>/lib/node_modules/kosa-admin on macOS and Linux, <prefix>\node_modules\kosa-admin on Windows. */
export function installPrefix(packageRoot = resolve(import.meta.dirname, '..', '..'), platform = process.platform) {
  if (basename(packageRoot) !== 'kosa-admin' || basename(dirname(packageRoot)) !== 'node_modules') return null;
  const modules = dirname(packageRoot);
  if (platform === 'win32') return dirname(modules);
  return basename(dirname(modules)) === 'lib' ? dirname(dirname(modules)) : null;
}

/** npm's own script beside this Node, so no shell or PATH lookup is needed. */
export function npmScript(node = process.execPath, platform = process.platform) {
  const candidates = platform === 'win32'
    ? [join(dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : [join(dirname(dirname(node)), 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  return candidates.find(path => existsSync(path)) ?? null;
}

function run(command, args, { capture = false } = {}) {
  return new Promise(done => {
    let output = '';
    let child;
    try {
      // npm's progress goes to the terminal's stderr; stdout stays this command's one JSON line.
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    } catch {
      done({ status: null, output });
      return;
    }
    child.stdout.setEncoding('utf8').on('data', chunk => { if (capture) output += chunk; });
    child.once('error', () => done({ status: null, output }));
    child.once('close', status => done({ status, output }));
  });
}

export async function update(args, { latest = latestRelease, prefix = installPrefix(), npm = npmScript(), node = process.execPath } = {}) {
  if (args.some(arg => arg !== '--check') || args.length > 1) throw new Failure('usage');
  const newest = await latest();
  const current = version.split('.').map(Number);
  if (!newest || !newer(newest.number, current)) {
    return { ok: true, state: 'up_to_date', version, latest: newest?.version ?? null, message: `已经是最新版本（${version}）。` };
  }
  const manual = `npm install -g ${newest.url}`;
  if (args[0] === '--check') {
    return { ok: true, state: 'update_available', version, latest: newest.version, url: newest.url,
      message: `有新版本 ${newest.version}（现在是 ${version}）。运行 kosa-admin update 更新。` };
  }
  if (!prefix) {
    return { ok: false, error: 'update_unavailable', version, latest: newest.version, command: manual,
      message: `这一份不是用 npm 全局安装的（例如在仓库里运行），不能自己更新。需要的话运行：${manual}` };
  }
  if (!npm) return { ok: false, error: 'npm_not_found', version, latest: newest.version, command: manual, message: `找不到 npm。手动运行：${manual}` };
  const installed = await run(node, [npm, 'install', '--global', '--prefix', prefix, '--no-audit', '--no-fund', newest.url]);
  if (installed.status !== 0) {
    return { ok: false, error: 'update_failed', version, latest: newest.version, command: manual,
      message: `npm 没能装上 ${newest.version}，旧版本还在。手动运行：${manual}（npm 缓存报 EACCES 的话，见 README 的「常见问题」）。` };
  }
  // The new copy writes its own skill, with its own paths.
  const refreshed = await run(node, [join(prefix, ...(process.platform === 'win32' ? [] : ['lib']), 'node_modules', 'kosa-admin', 'scripts', 'admin', 'kosa-admin.mjs'), 'setup', '--skip-login'], { capture: true });
  let skills = null;
  try {
    skills = JSON.parse(refreshed.output.trim().split('\n').at(-1)).skills ?? null;
  } catch {
    // Reported below.
  }
  return { ok: true, state: 'updated', from: version, version: newest.version, skills,
    message: `已更新到 ${newest.version}。` + (skills ? '技能说明也已更新。' : '技能说明没能更新：请运行 kosa-admin setup。') };
}
