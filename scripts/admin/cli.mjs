import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { invoke } from './broker.mjs';
import { execute } from './commands.mjs';
import { describe, exitCode, Failure } from './result.mjs';
import { version } from './version.mjs';

const help = [
  `Kosa Tomoro Admin ${version} · macOS、Windows、Linux · Node.js 22.12 或更新`,
  '  kosa-admin setup [--no-browser]           安装或更新给 agent 的技能说明，然后（在终端里）登录',
  '  kosa-admin login [--no-browser]           用 GitHub 登录这台电脑；没有浏览器时打印链接，粘贴登录后的地址',
  '  kosa-admin whoami | logout                核验主人身份、撤销这台电脑的登录（别的设备不受影响）',
  '  kosa-admin forget                         删除这台电脑上读不出来的登录',
  '  kosa-admin update [--check]               从 GitHub Release 更新到最新版本',
  '  kosa-admin id                             为一次操作生成 UUID，重试时沿用',
  '  kosa-admin get KIND [KEY]                 读取当前内容和编辑版本，省略 KEY 列出条目',
  '  kosa-admin check KIND UUID                从 stdin 读取 JSON，核对 main 与内容',
  '  kosa-admin publish KIND UUID [--wait 秒]  从 stdin 发布一项并核实上线（默认等 90 秒）',
  '  kosa-admin status KIND UUID [--wait 秒]   按编号恢复查询，默认查一次',
  '  kosa-admin status idea UUID --target 哈希  按 check 或 publish 返回的 target 核对指定译文',
  'KIND 可选 idea、list100、video、fact、article、profile。文字内容只从标准输入传，不写在参数里。',
  '灵感的 UUID 是灵感 ID，get idea 列最近 100 条的编号与版本。profile 省略 KEY。编辑需带 get 返回的 version。',
  '退出码  0 成功，1 发布或服务失败，2 输入或环境错误，3 登录，4 冲突，5 未完成（用同一编号查询或重试）。',
  'agent 的用法和规则见技能 kosatomoro-website（kosa-admin setup 安装），安装和登录见 README.md。',
].join('\n');

async function readInput() {
  if (process.stdin.isTTY) throw new Failure('invalid_stdin');
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Failure('invalid_size');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new Failure('invalid_json');
  }
}

// Behind a proxy the owner names in HTTPS_PROXY (or HTTP_PROXY), every request goes through it, where this Node can.
if (['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'].some(name => process.env[name]) && typeof http.setGlobalProxyFromEnv === 'function') {
  try {
    http.setGlobalProxyFromEnv();
  } catch {
    // An address Node cannot use: requests then go direct, as they would on an older Node.
  }
}

const args = process.argv.slice(2);
if (!args.length || (args.length === 1 && ['help', '-h', '--help'].includes(args[0]))) {
  console.log(help);
} else {
  let result;
  try {
    if (args.length === 1 && ['version', '--version', '-v'].includes(args[0])) {
      result = { ok: true, version, node: process.version, platform: process.platform + '-' + process.arch };
    } else if (args.length === 1 && args[0] === 'id') result = { ok: true, id: randomUUID() };
    else if (args[0] === 'setup') {
      // Setup's own notes first (where the skills went), then what stopped it.
      const outcome = await (await import('./setup.mjs')).setup(args.slice(1), invoke);
      const described = outcome.ok ? outcome : describe({ ...outcome, message: undefined });
      result = { ...described, message: [outcome.message, outcome.ok ? '' : described.message].filter(Boolean).join('') };
    } else if (args[0] === 'update') result = await (await import('./update.mjs')).update(args.slice(1));
    else result = await execute(args, readInput, invoke);
  } catch (error) {
    result = describe({ ok: false, error: error instanceof Failure ? error.code : 'unexpected_failure' });
  }
  process.exitCode = exitCode(result);
  // A credential store that never answered may still hold a thread: once the answer is out, the process ends.
  process.stdout.write(JSON.stringify(result) + '\n', () => process.exit());
}
