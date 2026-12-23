// The console guard in .github/workflows/deploy.yml: a run started by a bot (the console's GitHub App) fails unless it
// is a push that changes only the files the publish function may write. The step's script is taken from the workflow
// itself and run against throwaway Git repositories, with allowed and forbidden pushes of one and several commits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync, chmodSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { allowedPaths } from '../supabase/functions/console-publish/config.ts';

const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8');
const step = workflow.slice(workflow.indexOf('- name: Check that a console push changes only console content'));
const script = step.slice(step.indexOf('# console-guard:start'), step.indexOf('# console-guard:end'))
  .split('\n').map((line) => line.replace(/^ {10}/, '')).join('\n');

test('the guard runs first, for every run a bot starts except a pull request\'s, with the whole history', () => {
  const build = workflow.slice(workflow.indexOf('  build:'), workflow.indexOf('  deploy:'));
  const order = ['uses: actions/checkout@v7', 'fetch-depth: 0', '- name: Check that a console push changes only console content', 'run: npm ci'].map((text) => build.indexOf(text));
  assert.ok(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1])), 'checkout with full history, then the guard, then npm ci');
  const condition = step.match(/^\s+if: (.+)$/m)?.[1];
  assert.equal(condition, "github.event_name != 'pull_request' && (endsWith(github.actor, '[bot]') || endsWith(github.triggering_actor, '[bot]') || github.event.sender.type == 'Bot')");
  assert.match(step, /EVENT: \$\{\{ github\.event_name \}\}\n\s+BEFORE: \$\{\{ github\.event\.before \}\}\n\s+AFTER: \$\{\{ github\.sha \}\}/, 'the range comes from GitHub, not from the push');
  assert.doesNotMatch(script, /\$\{\{/, 'no expression is pasted into the script');
});

test('the guard allows the same files as the publish function', () => {
  const listed = script.match(/^allowed=\(([^)]*)\)$/m)?.[1].split(/\s+/).filter(Boolean);
  assert.deepEqual(listed, [...allowedPaths]);
});

// A throwaway repository with main's files, and pushes made on top of it.
function repository() {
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
  const guard = (before, after, event = 'push') => {
    const result = spawnSync('bash', ['-c', script], { cwd: folder, env: { ...env, EVENT: event, BEFORE: before, AFTER: after }, encoding: 'utf8' });
    return { passed: result.status === 0, output: result.stdout + result.stderr };
  };
  return { folder, git, write, commit, start, guard, done: () => rmSync(folder, { recursive: true, force: true }) };
}

test('a push of one or several commits within the list passes', () => {
  const repo = repository();
  try {
    const one = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    assert.ok(repo.guard(repo.start, one).passed, 'one commit');
    repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1},{"id":2}]\n' });
    const three = repo.commit('Undo console publish: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    const result = repo.guard(repo.start, three);
    assert.ok(result.passed, result.output);
    assert.match(result.output, /The push changes only: src\/data\/list100\.json/);
  } finally {
    repo.done();
  }
});

test('a push touching anything else fails, even in one of several commits or undone later', () => {
  const cases = {
    'another file': (repo) => repo.commit('Change the page', { 'src/pages/index.astro': '<p>Changed</p>\n' }),
    'another file in the middle of a push': (repo) => {
      repo.commit('Publish', { 'src/data/list100.json': '[{"id":1}]\n' });
      repo.commit('Sneak a script in', { 'public/evil.js': 'alert(1)\n' });
      return repo.commit('Publish again', { 'src/data/list100.json': '[{"id":2}]\n' });
    },
    'a change undone by a later commit of the same push': (repo) => {
      repo.commit('Change the page', { 'src/pages/index.astro': '<p>Changed</p>\n' });
      repo.commit('Change it back', { 'src/pages/index.astro': '<p>Home</p>\n' });
      return repo.commit('Publish', { 'src/data/list100.json': '[{"id":1}]\n' });
    },
    'the allowed file renamed away': (repo) => repo.commit('Rename', { 'src/data/list100.json': null, 'src/data/list100.js': '[]\n' }),
    'the allowed file deleted': (repo) => repo.commit('Delete', { 'src/data/list100.json': null }),
    'the allowed file turned into a link': (repo) => {
      unlinkSync(join(repo.folder, 'src/data/list100.json'));
      symlinkSync('../../README.md', join(repo.folder, 'src/data/list100.json'));
      return repo.commit('Link');
    },
    'the allowed file made executable': (repo) => {
      chmodSync(join(repo.folder, 'src/data/list100.json'), 0o755);
      return repo.commit('Executable');
    },
    'a merge commit': (repo) => {
      repo.git('checkout', '-q', '-b', 'side');
      repo.commit('Side', { 'src/pages/side.astro': '<p>Side</p>\n' });
      repo.git('checkout', '-q', 'main');
      repo.commit('Publish', { 'src/data/list100.json': '[{"id":1}]\n' });
      repo.git('merge', '-q', '--no-ff', '--no-edit', 'side');
      return repo.git('rev-parse', 'HEAD');
    },
  };
  for (const [label, push] of Object.entries(cases)) {
    const repo = repository();
    try {
      const after = push(repo);
      const result = repo.guard(repo.start, after);
      assert.equal(result.passed, false, `${label}: ${result.output}`);
      assert.match(result.output, /::error title=Console guard::/, label);
    } finally {
      repo.done();
    }
  }
});

test('a run a bot starts any other way, or a push that rewrites main, fails', () => {
  const repo = repository();
  try {
    const after = repo.commit('Publish', { 'src/data/list100.json': '[{"id":1}]\n' });
    assert.match(repo.guard(repo.start, after, 'workflow_dispatch').output, /A bot may only push; this run was started by workflow_dispatch/);
    assert.match(repo.guard('0'.repeat(40), after).output, /no earlier commit of main/);
    assert.match(repo.guard('', after).output, /no earlier commit of main/);
    assert.match(repo.guard('f'.repeat(40), after).output, /not in its history/);
    repo.git('checkout', '-q', '--orphan', 'rewritten');
    const rewritten = repo.commit('Rewritten history', { 'src/data/list100.json': '[{"id":9}]\n' });
    assert.match(repo.guard(after, rewritten).output, /does not build on the commit main pointed at/);
  } finally {
    repo.done();
  }
});
