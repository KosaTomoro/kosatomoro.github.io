// The console guard in .github/workflows/deploy.yml: a run started by a bot (the console's GitHub App) deploys only if
// every change on main since the site's last successful deploy is within the files the publish function may write.
// The step's script is taken from the workflow itself and run against throwaway Git repositories, with a local
// stand-in for GitHub's deployment records, which is where the guard reads the last deploy from.
// This file: when the guard runs, the lists it shares with the publish function, and the data files since the last
// deploy; tests/console-guard-images.test.mjs covers and avatars, tests/console-guard-articles.test.mjs articles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedPaths, articles, avatars, changeOnlyPaths, covers, postImages } from '../supabase/functions/console-publish/config.ts';
import { chmodSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { deployed, records, repository, script, step, workflow } from './console-guard-helpers.mjs';

test('the guard runs first, for every run a bot starts except a pull request\'s, with the whole history and its own token', () => {
  const build = workflow.slice(workflow.indexOf('  build:'), workflow.indexOf('  deploy:'));
  const order = ['uses: actions/checkout@v7', 'fetch-depth: 0', '- name: Check that a console push changes only console content', 'run: npm ci'].map((text) => build.indexOf(text));
  assert.ok(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1])), 'checkout with full history, then the guard, then npm ci');
  assert.match(build, /\n {4}permissions:\n {6}contents: read\n {6}deployments: read\n {4}steps:/, 'the build job reads the deployment records and nothing more');
  const condition = step.match(/^\s+if: (.+)$/m)?.[1];
  assert.equal(condition, "github.event_name != 'pull_request' && (endsWith(github.actor, '[bot]') || endsWith(github.triggering_actor, '[bot]') || github.event.sender.type == 'Bot')");
  assert.match(step, /EVENT: \$\{\{ github\.event_name \}\}\n\s+AFTER: \$\{\{ github\.sha \}\}\n\s+REPO: \$\{\{ github\.repository \}\}\n\s+API: \$\{\{ github\.api_url \}\}\n\s+TOKEN: \$\{\{ github\.token \}\}/, 'the commit, the repository and the token come from GitHub, not from the push');
  assert.doesNotMatch(script, /\$\{\{/, 'no expression is pasted into the script');
  assert.doesNotMatch(script, /BEFORE|event\.before/, 'the push\'s own range is not what the guard compares with');
});

test('the guard allows the same files, and the same covers and avatars, as the publish function', () => {
  const listed = (name) => script.match(new RegExp(`^${name}=\\(([^)]*)\\)$`, 'm'))?.[1].split(/\s+/).filter(Boolean);
  assert.deepEqual([...listed('allowed'), ...listed('changed')], [...allowedPaths], 'the same data files');
  assert.deepEqual(listed('changed'), [...changeOnlyPaths], 'the same files that are only ever changed');
  assert.equal(script.match(/^covers=(\S+)$/m)?.[1], covers.folder, 'the same cover folder');
  assert.equal(Number(script.match(/^cover_max=(\d+)$/m)?.[1]), covers.maxBytes, 'the same size limit');
  // The same name rule: the function's, for a file in the folder, written as bash's =~ takes it.
  const name = script.match(/^cover_name='(.*)'$/m)?.[1];
  assert.equal(name, `^${covers.folder}/${covers.name.source.slice(1).replace('(?:', '(')}`);
  assert.deepEqual(Object.keys(covers.types).sort(), ['jpg', 'webp'], 'WebP and JPEG, which the guard checks by their bytes');
  assert.equal(script.match(/^avatars=(\S+)$/m)?.[1], avatars.folder, 'the same avatar folder');
  assert.equal(Number(script.match(/^avatar_max=(\d+)$/m)?.[1]), avatars.maxBytes, 'the same avatar size limit');
  assert.equal(Number(script.match(/^avatar_side=(\d+)$/m)?.[1]), avatars.side, 'the same square');
  assert.equal(script.match(/^avatar_name='(.*)'$/m)?.[1], `^${avatars.folder}/${avatars.name.source.slice(1).replace('(?:', '(')}`);
  assert.deepEqual(Object.keys(avatars.types).sort(), ['jpg', 'webp']);
  // Articles: the same two folders and addresses (a lower-case letter, then letters, digits and hyphens, 60 at most).
  assert.equal(script.match(/^article_name='(.*)'$/m)?.[1], `^src/content/(blog|en)/([a-z][a-z0-9-]{0,${articles.maxSlug - 1}})\\.md$`);
  assert.deepEqual([articles.zh, articles.en, articles.slug.source, articles.reserved], ['src/content/blog', 'src/content/en', '^[a-z][a-z0-9-]*$', ['category', 'page']]);
  assert.match(script, /"\$\{BASH_REMATCH\[2\]\}" == category \|\| "\$\{BASH_REMATCH\[2\]\}" == page/, 'the same reserved addresses');
  assert.equal(script.match(/^posts=(\S+)$/m)?.[1], postImages.folder, 'the same image folder');
  assert.equal(Number(script.match(/^post_max=(\d+)$/m)?.[1]), postImages.maxBytes, 'the same image size limit');
  assert.equal(script.match(/^post_name='(.*)'$/m)?.[1], `^${postImages.folder}/[a-z][a-z0-9-]{0,${articles.maxSlug - 1}}/${postImages.name.source.slice(1).replace('(?:', '(')}`);
  assert.deepEqual(Object.keys(postImages.types).sort(), ['gif', 'jpg', 'webp'], 'WebP, JPEG and GIF, which the guard checks by their bytes');
  assert.equal(articles.tags, 'src/data/tags.json');
});

test('changes within the list since the last deploy pass, in one push or several', async () => {
  const repo = repository();
  try {
    const one = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    const single = await repo.guard(one);
    assert.ok(single.passed, single.output);
    repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1},{"id":2}]\n' });
    const three = repo.commit('Undo console publish: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    const result = await repo.guard(three);
    assert.ok(result.passed, result.output);
    assert.match(result.output, new RegExp(`Since the last deploy \\(${repo.start.slice(0, 7)}\\), main changes only: src/data/list100\\.json`));
    assert.ok(records.seen.every((request) => request.authorization === 'Bearer guard-test-token'), 'the records are read with the job\'s token');
  } finally {
    repo.done();
  }
});

test('anything else since the last deploy fails, in any commit, undone later or not', async () => {
  const cases = {
    'another file': (repo) => repo.commit('Change the page', { 'src/pages/index.astro': '<p>Changed</p>\n' }),
    'another file in the middle of a push': (repo) => {
      repo.commit('Publish', { 'src/data/list100.json': '[{"id":1}]\n' });
      repo.commit('Sneak a script in', { 'public/evil.js': 'alert(1)\n' });
      return repo.commit('Publish again', { 'src/data/list100.json': '[{"id":2}]\n' });
    },
    'a change undone by a later commit': (repo) => {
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
      const result = await repo.guard(push(repo));
      assert.equal(result.passed, false, `${label}: ${result.output}`);
      assert.match(result.output, /::error title=Console guard::/, label);
    } finally {
      repo.done();
    }
  }
});

test('a change split over two pushes fails: the second push is checked from the last deploy, not from the first', async () => {
  const repo = repository();
  try {
    // Push 1, by the bot, changes a page; its run fails at the guard and deploys nothing.
    const first = repo.commit('Change the page', { 'src/pages/index.astro': '<p>Changed</p>\n' });
    assert.equal((await repo.guard(first)).passed, false);
    // Push 2, by the bot, changes only the console's file, but its tree holds push 1's change.
    const second = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    const result = await repo.guard(second, { before: first });
    assert.equal(result.passed, false, result.output);
    assert.match(result.output, new RegExp(`commit ${first.slice(0, 7)} changes what a run started by a bot may not deploy: src/pages/index\\.astro is outside the console's files`));
  } finally {
    repo.done();
  }
});

test('a push whose run was replaced in the queue is still checked, by the run that replaced it', async () => {
  const repo = repository();
  try {
    // Push 1's run never ran: the next push replaced it in the queue. Only push 2's run checks anything.
    const first = repo.commit('Change the page', { 'src/pages/index.astro': '<p>Changed</p>\n' });
    const second = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    const result = await repo.guard(second, { before: first });
    assert.equal(result.passed, false, result.output);
    assert.match(result.output, new RegExp(`commit ${first.slice(0, 7)} changes`));
  } finally {
    repo.done();
  }
});

test('a pull request merged by the owner and not yet deployed holds the console back, and deploying main lets it go', async () => {
  const repo = repository();
  try {
    // The merge's run failed, was cancelled, or was replaced by the console's push; the site is still at start.
    const merged = repo.commit('Reword the home page (#30)', { 'src/pages/index.astro': '<p>New home</p>\n' });
    const published = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    const held = await repo.guard(published);
    assert.equal(held.passed, false);
    assert.match(held.output, /If you want them live .*deploy main yourself: Actions, Check and deploy blog, Run workflow on main\..*Otherwise revert them in a pull request\./, 'the message says how to get out');
    // The merge's run deployed after all (it was still running, and the console's run waited for it): the push passes.
    deployed([repo.start], [merged]);
    assert.ok((await repo.guard(published)).passed);
    // The owner ran the workflow on main: everything is live, and the console's run has nothing left to deploy.
    deployed([repo.start], [published]);
    const rerun = await repo.guard(published);
    assert.ok(rerun.passed, rerun.output);
    assert.match(rerun.output, /This is the commit the site was last deployed from\./);
  } finally {
    repo.done();
  }
});

test('an undo after a failed build passes, and so does the first console push after a merge', async () => {
  const repo = repository();
  try {
    repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    const undone = repo.commit('Undo console publish: 1 change', { 'src/data/list100.json': '[]\n' });
    assert.ok((await repo.guard(undone)).passed, 'the publish never deployed, and the undo checks both commits');
    const merge = repo.commit('Add the console guard (#9)', { '.github/workflows/deploy.yml': 'guard\n' });
    deployed([repo.start], [merge]);
    const first = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":2}]\n' });
    assert.ok((await repo.guard(first)).passed, 'the merge itself was deployed by its own run');
  } finally {
    repo.done();
  }
});

test('only a deploy GitHub Actions recorded counts: another app\'s or a token\'s record of one is ignored', async () => {
  const repo = repository();
  try {
    // Another app on the bypass list pushes a page and records a successful deploy of its own commit; then the console
    // publishes on top. Neither run may treat that record as the last deploy.
    const pushed = repo.commit('Change the page', { 'src/pages/index.astro': '<p>Changed</p>\n' });
    deployed([repo.start], [pushed, ['success'], 'another-app'], [pushed, ['success'], null]);
    const own = await repo.guard(pushed);
    assert.equal(own.passed, false, own.output);
    assert.match(own.output, new RegExp(`Since the last deploy \\(${repo.start.slice(0, 7)}\\), commit ${pushed.slice(0, 7)} changes`));
    const published = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    deployed([repo.start], [published, ['success'], 'another-app']);
    assert.equal((await repo.guard(published)).passed, false);
    deployed([pushed, ['success'], 'another-app']);
    assert.match((await repo.guard(published)).output, /No successful deploy of the site was found/);
  } finally {
    repo.done();
  }
});

test('a rerun of an older run fails rather than put an older site back up', async () => {
  const repo = repository();
  try {
    const older = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    const newer = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1},{"id":2}]\n' });
    deployed([repo.start], [newer]);
    const result = await repo.guard(older);
    assert.equal(result.passed, false);
    assert.match(result.output, /older than the one the site was last deployed from/);
  } finally {
    repo.done();
  }
});

test('without a readable record of a successful deploy, nothing deploys', async () => {
  const repo = repository();
  try {
    const after = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":1}]\n' });
    records.broken = true;
    assert.match((await repo.guard(after)).output, /could not be read, so a run started by a bot does not deploy/);
    deployed();
    assert.match((await repo.guard(after)).output, /No successful deploy of the site was found/);
    deployed([repo.start, ['waiting', 'in_progress', 'failure']]);
    assert.match((await repo.guard(after)).output, /No successful deploy of the site was found/, 'a failed deploy is not a deploy');
    deployed(['f'.repeat(40)]);
    assert.match((await repo.guard(after)).output, /is not in main's history/);
    // The newest deploy failed: the one before it is what is live.
    const page = repo.commit('Change the page', { 'src/pages/index.astro': '<p>Changed</p>\n' });
    const last = repo.commit('Publish from console: 1 change', { 'src/data/list100.json': '[{"id":2}]\n' });
    deployed([repo.start], [page, ['waiting', 'failure']]);
    assert.match((await repo.guard(last)).output, new RegExp(`Since the last deploy \\(${repo.start.slice(0, 7)}\\), commit ${page.slice(0, 7)} changes`));
    repo.git('checkout', '-q', '--orphan', 'rewritten');
    const rewritten = repo.commit('Rewritten history', { 'src/data/list100.json': '[{"id":9}]\n' });
    deployed([repo.start]);
    assert.match((await repo.guard(rewritten)).output, /is not in this push's history/);
  } finally {
    repo.done();
  }
});

test('a run a bot starts any other way fails', async () => {
  const repo = repository();
  try {
    const after = repo.commit('Publish', { 'src/data/list100.json': '[{"id":1}]\n' });
    assert.match((await repo.guard(after, { event: 'workflow_dispatch' })).output, /A bot may only push; this run was started by workflow_dispatch/);
    assert.match((await repo.guard('')).output, /names no commit/);
  } finally {
    repo.done();
  }
});
