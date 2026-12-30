// `kosa-admin setup`: puts the agents' instructions where each agent looks for skills, then, in a terminal, signs this
// device in. A folder it writes holds a marker; one without it (the owner's own, or a link) is never touched.
//   ~/.agents/skills/kosatomoro-website            Codex (its user skills folder) and Antigravity (scanned globally)
//   $CLAUDE_CONFIG_DIR or ~/.claude /skills/...      Claude Code, when it is installed
//   ~/.gemini/antigravity/skills/...               Antigravity before 2.0, when that folder exists
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { skillName } from './paths.mjs';
import { Failure } from './result.mjs';
import { version } from './version.mjs';

const marker = '.kosa-admin.json';
/** The command this copy is: the script kosa-admin.mjs beside this file, run by this Node. */
export const script = join(import.meta.dirname, 'kosa-admin.mjs');

export function skillFolders({ home = homedir(), env = process.env } = {}) {
  const folders = [{ agents: 'Codex, Antigravity', path: join(home, '.agents', 'skills') }];
  const claude = env.CLAUDE_CONFIG_DIR && isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : join(home, '.claude');
  if (existsSync(claude)) folders.push({ agents: 'Claude Code', path: join(claude, 'skills') });
  const antigravity = join(home, '.gemini', 'antigravity');
  if (existsSync(antigravity)) folders.push({ agents: 'Antigravity (before 2.0)', path: join(antigravity, 'skills') });
  return folders;
}

/** SKILL.md with this machine's paths written in, for an agent whose shell does not find the command. */
export function skillText({ node = process.execPath, command = script, platform = process.platform } = {}) {
  const template = readFileSync(join(import.meta.dirname, 'SKILL.md'), 'utf8');
  const call = platform === 'win32' ? `& "${node}" "${command}" whoami` : `"${node}" "${command}" whoami`;
  const paths = [
    '<!-- kosa-admin:paths -->',
    `如果 shell 找不到 \`kosa-admin\`（例如没加载 nvm），在这台电脑上用完整路径运行，参数照旧：Node 是 \`${node}\`，脚本是 \`${command}\`，例如：`,
    '',
    '```' + (platform === 'win32' ? 'powershell' : 'sh'),
    call,
    '```',
    '',
    '（换了 Node 版本或重新安装后，运行一次 `kosa-admin setup` 更新这里的路径。）',
    '<!-- /kosa-admin:paths -->',
  ].join('\n');
  const start = template.indexOf('<!-- kosa-admin:paths -->');
  const end = template.indexOf('<!-- /kosa-admin:paths -->');
  if (start < 0 || end < 0) throw new Failure('skills_failed');
  return template.slice(0, start) + paths + template.slice(end + '<!-- /kosa-admin:paths -->'.length);
}

function ours(target) {
  try {
    return JSON.parse(readFileSync(join(target, marker), 'utf8')).managedBy === 'kosa-admin';
  } catch {
    return false;
  }
}

/** Writes the skill into one folder, whole or not at all. */
export function writeSkill(folder, text) {
  const target = join(folder, skillName);
  const present = lstatSync(target, { throwIfNoEntry: false });
  if (present && (present.isSymbolicLink() || !present.isDirectory() || !ours(target))) return { path: target, state: 'left_alone' };
  try {
    mkdirSync(folder, { recursive: true });
    // Hidden while it is written; SKILL.md last, so a scan never meets half a skill.
    const next = join(folder, '.' + skillName + '-' + randomUUID());
    mkdirSync(next);
    writeFileSync(join(next, marker), JSON.stringify({ managedBy: 'kosa-admin', version }, null, 2) + '\n');
    writeFileSync(join(next, 'SKILL.md'), text);
    let old;
    if (present) {
      old = join(folder, '.' + skillName + '-old-' + randomUUID());
      renameSync(target, old);
    }
    renameSync(next, target);
    if (old) rmSync(old, { recursive: true, force: true });
  } catch {
    return { path: target, state: 'failed' };
  }
  return { path: target, state: present ? 'updated' : 'installed' };
}

export function removeSkill(folder) {
  const target = join(folder, skillName);
  const present = lstatSync(target, { throwIfNoEntry: false });
  if (!present) return { path: target, state: 'absent' };
  if (present.isSymbolicLink() || !present.isDirectory() || !ours(target)) return { path: target, state: 'left_alone' };
  rmSync(target, { recursive: true, force: true });
  return { path: target, state: 'removed' };
}

/**
 * The Mac-only install this one replaces: ~/.local/bin/kosa-admin linked into
 * ~/Library/Application Support/space.kosatomoro.admin. It keeps its own session until it signs out (README).
 */
export function oldInstall({ home = homedir() } = {}) {
  const folder = join(home, 'Library', 'Application Support', 'space.kosatomoro.admin');
  const link = join(home, '.local', 'bin', 'kosa-admin');
  const info = lstatSync(link, { throwIfNoEntry: false });
  let command = null;
  try {
    if (info?.isSymbolicLink() && resolve(dirname(link), readlinkSync(link)).startsWith(folder)) command = link;
  } catch {
    // Unreadable link: not ours to judge.
  }
  return command || existsSync(join(folder, 'bin', 'kosa-admin')) ? { command, folder } : null;
}

/** The first kosa-admin the shell finds on PATH, when it is not this one (an old install would answer instead). */
export function shadowedBy({ env = process.env, platform = process.platform } = {}) {
  const names = platform === 'win32' ? ['kosa-admin.cmd', 'kosa-admin.ps1', 'kosa-admin.exe', 'kosa-admin'] : ['kosa-admin'];
  for (const folder of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = join(folder, name);
      if (!existsSync(candidate)) continue;
      try {
        if (statSync(candidate).isDirectory()) continue;
      } catch {
        continue;
      }
      const text = (() => {
        try {
          return readFileSync(candidate, 'utf8');
        } catch {
          return '';
        }
      })();
      // npm links the command to the script on macOS and Linux, and writes shims naming it on Windows.
      let real = candidate;
      try {
        real = realpathSync(candidate);
      } catch {
        // Keep the name.
      }
      let own = script;
      try {
        own = realpathSync(script);
      } catch {
        // Keep the name.
      }
      const mine = real === own || text.includes(join('kosa-admin', 'scripts', 'admin', 'kosa-admin.mjs'))
        || text.includes('kosa-admin/scripts/admin/kosa-admin.mjs');
      return mine ? null : candidate;
    }
  }
  return null;
}

function parse(args) {
  const options = { browser: true, login: true, remove: false };
  for (const arg of args) {
    if (arg === '--no-browser') options.browser = false;
    else if (arg === '--skip-login') options.login = false;
    else if (arg === '--remove') options.remove = true;
    else throw new Failure('usage');
  }
  return options;
}

export async function setup(args, call, { home = homedir(), env = process.env, interactive = process.stdin.isTTY && process.stderr.isTTY } = {}) {
  const options = parse(args);
  const folders = skillFolders({ home, env });
  if (options.remove) {
    const skills = folders.map(({ path }) => removeSkill(path));
    return { ok: true, state: 'skills_removed', skills, message: '已删除 kosa-admin 装的技能说明；别人的或手动放的文件夹没有动。' };
  }
  const text = skillText();
  const skills = folders.map(({ agents, path }) => ({ agents, ...writeSkill(path, text) }));
  const result = { ok: true, state: 'ready', version, skills };
  const notes = [];
  const written = skills.filter(skill => skill.state === 'installed' || skill.state === 'updated');
  if (written.length) notes.push('技能 kosatomoro-website 已写到：' + written.map(skill => `${skill.path}（${skill.agents}）`).join('；') + '。正开着的 Codex 或 Claude Code 新开一个会话就能用。');
  const kept = skills.filter(skill => skill.state === 'left_alone');
  if (kept.length) notes.push('这些位置已经有同名的技能文件夹但不是 kosa-admin 装的，没有改动：' + kept.map(skill => skill.path).join('；') + '。');
  if (skills.some(skill => skill.state === 'failed')) {
    result.ok = false;
    result.error = 'skills_failed';
    notes.push('有的技能文件夹写不进去：' + skills.filter(skill => skill.state === 'failed').map(skill => skill.path).join('；') + '。');
  }
  const old = oldInstall({ home });
  if (old) {
    result.oldInstall = old;
    notes.push('这台 Mac 上还有旧版（只能在 Mac 上用的）命令行，它有自己的登录。新版能用以后，按 README 的「从旧版换过来」用旧版退出并删掉它。');
  }
  const shadow = shadowedBy({ env });
  if (shadow) {
    result.shadowedBy = shadow;
    notes.push(`shell 先找到的 kosa-admin 是 ${shadow}，不是这一份。在它被删掉之前，请用完整路径运行新版（技能里写着）。`);
  }
  if (!options.login || !result.ok) {
    if (options.login && result.ok) notes.push('还没登录的话，请在终端运行 kosa-admin login。');
    return { ...result, message: notes.join('') };
  }
  if (!interactive) {
    notes.push('登录要主人在终端里运行：kosa-admin login（没有浏览器的电脑：kosa-admin login --no-browser）。');
    return { ...result, message: notes.join('') };
  }
  try {
    const signedIn = await call({ op: 'login', browser: options.browser });
    result.signedIn = true;
    result.store = signedIn.store;
    notes.push('登录成功。');
  } catch (error) {
    if (error.code === 'already_signed_in') {
      result.signedIn = true;
      notes.push('这台电脑已经登录过了。');
    } else {
      return { ...result, ok: false, error: error.code ?? 'unexpected_failure', step: 'sign_in', message: notes.join('') };
    }
  }
  return { ...result, message: notes.join('') };
}
