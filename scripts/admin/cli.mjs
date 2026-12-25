import { randomUUID } from 'node:crypto';
import { invoke } from './broker.mjs';
import { execute } from './commands.mjs';
import { describe, exitCode, Failure } from './result.mjs';

const help = [
  'Kosa Tomoro Admin · macOS / Node 24',
  '  kosa-admin login | whoami | logout       GitHub 授权、核验主人、撤销本机会话',
  '  kosa-admin forget                        删除旧版本程序留下、读不了的登录',
  '  kosa-admin id                            为一次操作生成 UUID，重试时沿用',
  '  kosa-admin get KIND [KEY]                读取当前内容和编辑版本，省略 KEY 列出条目',
  '  kosa-admin check KIND UUID               从 stdin 读取 JSON，核对 main 与内容',
  '  kosa-admin publish KIND UUID [--wait 秒] 从 stdin 发布一项并核实上线（默认等 90 秒）',
  '  kosa-admin status KIND UUID [--wait 秒]  按编号恢复查询，默认查一次',
  '  kosa-admin status idea UUID --target 哈希  按 check 或 publish 返回的 target 核对指定译文',
  '  ./admin install                          主人在仓库里运行：安装或更新 kosa-admin',
  'KIND 可选 idea、list100、video、fact、article、profile。文字内容只从标准输入传，不写在参数里。',
  '灵感的 UUID 是灵感 ID，get idea 列最近 100 条的编号与版本。profile 省略 KEY。编辑需带 get 返回的 version。',
  '退出码  0 成功，1 发布或服务失败，2 输入或环境错误，3 登录，4 冲突，5 未完成（用同一编号查询或重试）。',
  '示例见安装目录的 README.md（仓库里是 scripts/admin/README.md）。',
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

const args = process.argv.slice(2);
if (!args.length || (args.length === 1 && ['help', '-h', '--help'].includes(args[0]))) {
  console.log(help);
} else {
  let result;
  try {
    if (args.length === 1 && args[0] === 'id') result = { ok: true, id: randomUUID() };
    else if (args.length === 1 && args[0] === 'install') {
      // Not part of an installed copy: only a checkout can install.
      const module = await import('./install.mjs').catch(() => { throw new Failure('run_from_checkout'); });
      result = { ok: true, ...await module.install() };
    } else result = await execute(args, readInput, invoke);
  } catch (error) {
    result = describe({ ok: false, error: error instanceof Failure ? error.code : 'unexpected_failure' });
  }
  console.log(JSON.stringify(result));
  process.exitCode = exitCode(result);
}
