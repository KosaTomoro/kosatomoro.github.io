// What the console guard's tests share (tests/console-guard*.test.mjs): the guard's script, taken from the workflow,
// a local stand-in for GitHub's deployment records, which is where the guard reads the last deploy from, and
// throwaway Git repositories to run it on. Three test files, so `node --test` runs them side by side.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8');
export const step = workflow.slice(workflow.indexOf('- name: Check that a console push changes only console content'));
export const script = step.slice(step.indexOf('# console-guard:start'), step.indexOf('# console-guard:end'))
  .split('\n').map((line) => line.replace(/^ {10}/, '')).join('\n');

// GitHub's deployment records, as the guard reads them: a list for github-pages, newest first, each naming the app that
// made it (GitHub Actions for a job naming the environment, null for a token), and each deployment's statuses.
// `records` is what this test says was deployed; `broken` makes the API fail.
export const records = { deployments: [], broken: false, seen: [] };
const api = createServer((request, response) => {
  records.seen.push({ path: request.url, authorization: request.headers.authorization });
  const send = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  if (records.broken) return send(502, { message: 'Server Error' });
  if (request.headers.authorization !== 'Bearer guard-test-token') return send(401, { message: 'Bad credentials' });
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/repos/owner/site/deployments') {
    if (url.searchParams.get('environment') !== 'github-pages') return send(400, { message: 'environment' });
    return send(200, records.deployments.map(({ id, sha, at, via }) => ({
      id, sha, created_at: at, environment: 'github-pages', performed_via_github_app: via ? { slug: via } : null,
    })).reverse());
  }
  const statuses = url.pathname.match(/^\/repos\/owner\/site\/deployments\/(\d+)\/statuses$/);
  if (statuses) {
    const deployment = records.deployments.find((item) => item.id === Number(statuses[1]));
    return deployment ? send(200, [...deployment.states].reverse().map((state) => ({ state }))) : send(404, { message: 'Not Found' });
  }
  return send(404, { message: 'Not Found' });
});
await new Promise((done) => api.listen(0, '127.0.0.1', done));
const apiUrl = `http://127.0.0.1:${api.address().port}`;
test.after(() => api.close());

/** The deploys GitHub has recorded, oldest first: a commit, the states its deployment went through, the app that made it. */
export function deployed(...entries) {
  records.broken = false;
  records.deployments = entries.map(([sha, states = ['waiting', 'in_progress', 'success'], via = 'github-actions'], index) => ({
    id: 100 + index, sha, states, via, at: new Date(Date.UTC(2026, 11, 24, 10, index)).toISOString(),
  }));
}

// A throwaway repository with main's files, and pushes made on top of it.
export function repository() {
  const folder = mkdtempSync(join(tmpdir(), 'console-guard-'));
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'guard', GIT_AUTHOR_EMAIL: 'guard@example.invalid', GIT_COMMITTER_NAME: 'guard', GIT_COMMITTER_EMAIL: 'guard@example.invalid',
  };
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: folder, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (path, text) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  const commit = (message, changes = {}) => {
    for (const [path, text] of Object.entries(changes)) {
      if (text === null) git('rm', '-q', path);
      else write(path, text);
    }
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const start = commit('Start', { 'src/data/list100.json': '[]\n', 'README.md': 'Readme\n', 'src/pages/index.astro': '<p>Home</p>\n' });
  deployed([start]);
  // The guard as a run on `after` would run it, with what GitHub's push event also carries (`before`, main's head before
  // the push: by default the commit before `after`), which the guard must not rely on. Asynchronous, so the stand-in
  // for GitHub can answer meanwhile.
  const guard = (after, { event = 'push', before } = {}) => new Promise((done) => {
    const parent = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${after}^`], { cwd: folder, env, encoding: 'utf8' }).stdout.trim();
    const child = spawn('bash', ['-c', script], { cwd: folder, env: { ...env, EVENT: event, BEFORE: before ?? parent, AFTER: after, REPO: 'owner/site', API: apiUrl, TOKEN: 'guard-test-token' } });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('close', (status) => done({ passed: status === 0, output }));
  });
  return { folder, git, write, commit, start, guard, done: () => rmSync(folder, { recursive: true, force: true }) };
}
