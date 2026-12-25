import { randomUUID } from 'node:crypto';
import { build, invoke } from './broker.mjs';
import { execute } from './commands.mjs';
import { exitCode, Failure } from './result.mjs';

const help = [
  'Kosa Tomoro Admin · macOS / Node 24',
  '  ./admin build                         编译并签名本机钥匙串程序',
  '  ./admin login | whoami | logout       GitHub 授权、核验主人、撤销本机会话',
  '  ./admin id                            为一次操作生成 UUID，重试时沿用',
  '  ./admin get KIND [KEY]                读取当前内容和编辑版本，省略 KEY 列出条目',
  '  ./admin check KIND UUID               从 stdin 读取 JSON，核对 main 与内容',
  '  ./admin publish KIND UUID [--wait 秒] 从 stdin 发布一项并核实上线',
  '  ./admin status KIND UUID [--wait 秒]  按编号恢复查询，默认查一次',
  '  ./admin status idea UUID --target 哈希  按 check 或 publish 返回的 target 核对指定译文',
  'KIND 可选 idea、list100、video、fact、article、profile。',
  '灵感的 UUID 是灵感 ID，get idea 列最近 100 条的编号与版本。profile 省略 KEY。编辑需带 get 返回的 version。',
  '输入示例  {"item":{"body":"今天的灵感"}}',
  '退出码  0 成功，1 发布或服务失败，2 输入或环境错误，3 登录，4 冲突，5 待确认。',
  '更多示例见 scripts/admin/README.md。',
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
    if (args.length === 1 && args[0] === 'build') result = { ok: true, ...build() };
    else if (args.length === 1 && args[0] === 'id') result = { ok: true, id: randomUUID() };
    else result = await execute(args, readInput, invoke);
  } catch (error) {
    result = { ok: false, error: error instanceof Failure ? error.code : 'unexpected_failure' };
  }
  console.log(JSON.stringify(result));
  process.exitCode = exitCode(result);
}
