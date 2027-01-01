// npm run test:browser: every browser test group, scripts/test-browser*.mjs, side by side, each in a process of its own
// with its own stand-ins, built site and Chrome. `npm run verify` runs on every push to main, so its length is how long
// each of the owner's publishes takes to go live, and the longest group sets it. That one starts first, and at most three
// run at once: GitHub's runner has four cores, and a short group that waits for a free place costs nothing, while one
// more running beside the longest slows it. Each group's output is printed whole when it ends, with its time, and verify
// fails if any group does.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const longest = ['test-browser.mjs', 'test-browser-articles.mjs'];
const groups = readdirSync('scripts').filter((name) => /^test-browser.*\.mjs$/.test(name)).sort()
  .sort((a, b) => Number(longest.includes(b)) - Number(longest.includes(a)));
const atOnce = 3;
const started = Date.now();
const seconds = (since) => `${Math.round((Date.now() - since) / 1000)} s`;
console.log(`Browser test groups, ${atOnce} at a time: ${groups.join(', ')}.`);

const run = (name) => new Promise((done) => {
  const since = Date.now();
  const output = [];
  const child = spawn(process.execPath, [join('scripts', name)], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));
  child.on('error', (error) => output.push(Buffer.from(`${error.stack ?? error}\n`)));
  child.on('close', (code, signal) => {
    const passed = code === 0;
    const time = seconds(since);
    process.stdout.write(`\n--- ${name}: ${passed ? 'passed' : `failed (${signal ?? `exit ${code}`})`} in ${time} ---\n${Buffer.concat(output).toString()}`);
    done({ name, passed, time });
  });
});

const results = [];
let next = 0;
await Promise.all(Array.from({ length: atOnce }, async () => {
  while (next < groups.length) results.push(await run(groups[next++]));
}));

const failed = results.filter((result) => !result.passed);
console.log(`\nBrowser test groups ${failed.length ? 'failed' : 'passed'} in ${seconds(started)}: ${results.map((result) => `${result.name} ${result.passed ? 'passed' : 'FAILED'} in ${result.time}`).join('; ')}.`);
if (failed.length) process.exit(1);
