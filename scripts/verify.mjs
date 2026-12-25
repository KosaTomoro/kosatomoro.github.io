// npm run verify: every check AGENTS.md lists under "Required validation", none skipped. The browser tests take longer
// than the rest together, and they build and serve a copy of their own, as the content tests do, so they run beside the
// others, which run one after another (the artifact tests read the build before them). Verify takes about as long as
// the browser tests, which matters on main: every publish from the console waits for it. Each part's output is printed
// whole once it is done, with its time; verify fails if any part fails, after every part has finished.
import { spawn } from 'node:child_process';

const npm = process.env.npm_execpath;
const started = Date.now();
const seconds = (from) => `${Math.round((Date.now() - from) / 1000)} s`;
const results = [];

function part(script) {
  return new Promise((done) => {
    const from = Date.now();
    const child = spawn(npm ? process.execPath : 'npm', [...(npm ? [npm] : []), 'run', script], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('close', (code, signal) => {
      const passed = code === 0;
      process.stdout.write(`\n── npm run ${script}: ${passed ? 'passed' : `failed (${signal ?? `exit ${code}`})`} in ${seconds(from)} ──\n${output}`);
      results.push({ script, passed, time: seconds(from) });
      done(passed);
    });
  });
}

async function inTurn(scripts) {
  for (const script of scripts) if (!(await part(script))) return;
}

await Promise.all([inTurn(['check', 'build', 'test', 'test:content']), inTurn(['test:browser'])]);
const failed = results.filter((result) => !result.passed);
const skipped = ['check', 'build', 'test', 'test:content', 'test:browser'].filter((script) => !results.some((result) => result.script === script));
process.stdout.write(`\n── verify ${failed.length || skipped.length ? 'failed' : 'passed'} in ${seconds(started)}: ${results.map((result) => `${result.script} ${result.passed ? '✓' : '✗'} ${result.time}`).join(', ')}${skipped.length ? `; not run after a failure: ${skipped.join(', ')}` : ''} ──\n`);
process.exit(failed.length || skipped.length ? 1 : 0);
