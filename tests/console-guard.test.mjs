// The console guard in .github/workflows/deploy.yml: a run started by a bot (the console's GitHub App) deploys only if
// every change on main since the site's last successful deploy is within the files the publish function may write.
// The step's script is taken from the workflow itself and run against throwaway Git repositories, with a local
// stand-in for GitHub's deployment records, which is where the guard reads the last deploy from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync, chmodSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { allowedPaths, articles, avatars, changeOnlyPaths, covers, postImages } from '../supabase/functions/console-publish/config.ts';
import { imageSize } from '../supabase/functions/console-publish/images.ts';
import { avatarName, coverName, gif, jpeg, postImageName, webp } from './console-stand-ins.mjs';

const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8');
const step = workflow.slice(workflow.indexOf('- name: Check that a console push changes only console content'));
const script = step.slice(step.indexOf('# console-guard:start'), step.indexOf('# console-guard:end'))
  .split('\n').map((line) => line.replace(/^ {10}/, '')).join('\n');

// GitHub's deployment records, as the guard reads them: a list for github-pages, newest first, each naming the app that
// made it (GitHub Actions for a job naming the environment, null for a token), and each deployment's statuses.
// `records` is what this test says was deployed; `broken` makes the API fail.
const records = { deployments: [], broken: false, seen: [] };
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
function deployed(...entries) {
  records.broken = false;
  records.deployments = entries.map(([sha, states = ['waiting', 'in_progress', 'success'], via = 'github-actions'], index) => ({
    id: 100 + index, sha, states, via, at: new Date(Date.UTC(2026, 11, 24, 10, index)).toISOString(),
  }));
}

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

test('videos, facts and new covers pass; a cover changed, removed, misnamed, too large or not what it says does not', async () => {
  const cover = webp(1280, 720, { length: 4000 });
  const photo = jpeg(1920, 1080, 6000);
  const path = (bytes, extension = 'webp', video = 'Vid000000A1') => `${covers.folder}/${coverName(video, bytes, extension)}`;
  // Allowed: the data files and a new cover of each type, in one push or several.
  {
    const repo = repository();
    try {
      repo.commit('Publish from console: 2 changes', { 'src/data/videos.json': '[{"youtube":"Vid000000A1"}]\n', [path(cover)]: cover });
      const after = repo.commit('Publish from console: 2 changes', { 'src/data/curiosities.json': '[{"id":1}]\n', [path(photo, 'jpg')]: photo });
      const result = await repo.guard(after);
      assert.ok(result.passed, result.output);
      assert.match(result.output, /main changes only: public\/images\/videos\/Vid000000A1-[0-9a-f]{12}\.jpg public\/images\/videos\/Vid000000A1-[0-9a-f]{12}\.webp src\/data\/curiosities\.json src\/data\/videos\.json/);
    } finally {
      repo.done();
    }
  }
  const fake = Buffer.from('<html><script>alert(1)</script></html>'.padEnd(64, ' '));
  const cases = {
    'a cover changed': (repo) => {
      repo.commit('Add a cover', { [path(cover)]: cover });
      repo.git('tag', '-f', 'deployed');
      return repo.commit('Change it', { [path(cover)]: webp(1280, 720, { length: 4100 }) });
    },
    'a cover removed': (repo) => {
      repo.commit('Add a cover', { [path(cover)]: cover });
      repo.git('tag', '-f', 'deployed');
      return repo.commit('Remove it', { [path(cover)]: null });
    },
    'a cover added, then changed in the same push': (repo) => {
      repo.commit('Add a cover', { [path(cover)]: cover });
      return repo.commit('Change it', { [path(cover)]: webp(1280, 720, { length: 4100 }) });
    },
    'a cover renamed': (repo) => {
      repo.commit('Add a cover', { [path(cover)]: cover });
      repo.git('tag', '-f', 'deployed');
      repo.git('mv', path(cover), path(cover, 'webp', 'Vid000000B2'));
      return repo.commit('Rename it');
    },
    'an existing site file replaced': (repo) => repo.commit('Replace', { 'public/images/videos/4K1mHQfDgiA.webp': webp(1280, 720, { length: 4200 }) }),
    'a cover of another type': (repo) => repo.commit('PNG', { [path(cover, 'png')]: cover }),
    'a cover not named as the console names them': (repo) => repo.commit('Name', { [`${covers.folder}/mine.webp`]: cover }),
    'a cover in a folder below': (repo) => repo.commit('Deeper', { [`${covers.folder}/more/${coverName('Vid000000A1', cover)}`]: cover }),
    'a cover over 500 KB': (repo) => { const big = webp(1280, 720, { length: 512001 }); return repo.commit('Big', { [path(big)]: big }); },
    'a text file named as a WebP': (repo) => repo.commit('Fake', { [path(fake)]: fake }),
    'a JPEG named as a WebP': (repo) => repo.commit('JPEG', { [path(photo)]: photo }),
    'a WebP cut short': (repo) => { const short = webp(1280, 720, { length: 4000 }).subarray(0, 2000); return repo.commit('Short', { [path(short)]: short }); },
    'a JPEG cut short': (repo) => { const short = photo.subarray(0, 3000); return repo.commit('Short', { [path(short, 'jpg')]: short }); },
    'a cover that is a link': (repo) => {
      mkdirSync(join(repo.folder, covers.folder), { recursive: true });
      symlinkSync('../../../README.md', join(repo.folder, path(cover)));
      return repo.commit('Link');
    },
    'a cover that is executable': (repo) => {
      repo.write(path(cover), cover);
      chmodSync(join(repo.folder, path(cover)), 0o755);
      return repo.commit('Executable');
    },
    'another image on the site': (repo) => repo.commit('Avatar', { 'public/images/avatar.webp': cover }),
    'a data file removed': (repo) => repo.commit('Remove', { 'src/data/list100.json': null }),
  };
  for (const [label, push] of Object.entries(cases)) {
    const repo = repository();
    try {
      repo.commit('Covers already on the site', { 'public/images/videos/4K1mHQfDgiA.webp': cover });
      repo.git('tag', 'deployed');
      const after = push(repo);
      deployed([repo.git('rev-parse', 'deployed')]);
      const result = await repo.guard(after);
      assert.equal(result.passed, false, `${label}: ${result.output}`);
      assert.match(result.output, /::error title=Console guard::.*may not deploy/, label);
    } finally {
      repo.done();
    }
  }
});

// A JPEG as a camera or an encoder writes it: an APP0 and an APP1 segment of some length before the frame header, which
// a reader must step over; `frame` is the frame marker (0xc0 baseline, 0xc2 progressive).
function cameraJpeg(width, height, { extra = 2000, frame = 0xc2, scanFirst = false } = {}) {
  const segment = (marker, body) => Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  const sof = segment(frame, Buffer.from([8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]));
  const sos = segment(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]));
  const parts = [Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')), segment(0xe1, Buffer.alloc(extra, 0x41))];
  parts.push(...(scanFirst ? [sos, Buffer.alloc(64, 0x12), sof] : [sof, sos, Buffer.alloc(64, 0x12)]), Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

test('the guard reads an image\'s size as the publish function does', () => {
  const pixels = script.match(/^pixels\(\) \{[\s\S]*?^\}$/m)?.[0];
  assert.ok(pixels, 'the guard has its size reader');
  const folder = mkdtempSync(join(tmpdir(), 'console-guard-pixels-'));
  try {
    const samples = [webp(400, 400), webp(400, 400, { kind: 'VP8 ' }), webp(400, 400, { kind: 'VP8L' }), webp(1280, 720), webp(16383, 3),
      jpeg(400, 400), jpeg(1920, 1080), cameraJpeg(400, 400), cameraJpeg(401, 399, { frame: 0xc0, extra: 30000 })];
    samples.forEach((bytes, index) => {
      const file = join(folder, `sample-${index}`);
      writeFileSync(file, bytes);
      const read = spawnSync('bash', ['-c', `${pixels}\npixels "$1"`, 'pixels', file], { encoding: 'utf8' });
      const size = imageSize(new Uint8Array(bytes));
      assert.equal(read.stdout.trim(), `${size.width} ${size.height}`, `sample ${index}: ${read.stderr}`);
    });
    for (const [label, bytes] of [['text', Buffer.from('not an image at all, just words'.padEnd(80, '.'))], ['a scan before its frame', cameraJpeg(400, 400, { scanFirst: true })], ['a WebP header cut short', webp(400, 400).subarray(0, 24)]]) {
      const file = join(folder, 'unreadable');
      writeFileSync(file, bytes);
      const read = spawnSync('bash', ['-c', `${pixels}\npixels "$1"`, 'pixels', file], { encoding: 'utf8' });
      assert.equal(read.stdout.trim(), '', `${label}: no size`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the profile changed and new avatars pass; an avatar changed, removed, misnamed, not 400 square or not what it says does not', async () => {
  const profileText = (motto) => `${JSON.stringify({ motto }, null, 2)}\n`;
  const photo = jpeg(400, 400, 3000);
  const page = webp(400, 400, { length: 2000 });
  const avatar = (bytes, extension = 'jpg') => `${avatars.folder}/${avatarName(bytes, extension)}`;
  // On the site already: the profile and the avatar in its three formats, deployed.
  const start = (repo) => {
    repo.commit('The site as deployed', {
      'src/data/profile.json': profileText('Before.'), 'public/images/avatar.jpg': jpeg(400, 400, 900),
      'public/images/avatar.webp': webp(400, 400, { length: 700 }), 'public/images/avatar.avif': Buffer.from('avif bytes'),
    });
    repo.git('tag', 'deployed');
  };
  {
    const repo = repository();
    try {
      start(repo);
      repo.commit('Publish from console: 1 change', { 'src/data/profile.json': profileText('After.'), [avatar(photo)]: photo, [avatar(page, 'webp')]: page });
      const safari = cameraJpeg(400, 400);
      const after = repo.commit('Publish from console: 2 changes', { 'src/data/profile.json': profileText('Again.'), [avatar(safari)]: safari, 'src/data/list100.json': '[{"id":1}]\n' });
      deployed([repo.git('rev-parse', 'deployed')]);
      const result = await repo.guard(after);
      assert.ok(result.passed, result.output);
      assert.match(result.output, /main changes only: public\/images\/avatar-[0-9a-f]{12}\.jpg public\/images\/avatar-[0-9a-f]{12}\.jpg public\/images\/avatar-[0-9a-f]{12}\.webp src\/data\/list100\.json src\/data\/profile\.json/);
    } finally {
      repo.done();
    }
  }
  const fake = Buffer.from('<html><script>alert(1)</script></html>'.padEnd(64, ' '));
  const cases = {
    'avatar.jpg changed': (repo) => repo.commit('Replace', { 'public/images/avatar.jpg': jpeg(400, 400, 950) }),
    'avatar.webp removed': (repo) => repo.commit('Remove', { 'public/images/avatar.webp': null }),
    'avatar.avif replaced by a JPEG of the same name': (repo) => repo.commit('Replace', { 'public/images/avatar.avif': photo }),
    'avatar.jpg removed and a new avatar added in its place': (repo) => repo.commit('Swap', { 'public/images/avatar.jpg': null, [avatar(photo)]: photo }),
    'an avatar changed': (repo) => {
      repo.commit('Add', { [avatar(photo)]: photo });
      repo.git('tag', '-f', 'deployed');
      return repo.commit('Change', { [avatar(photo)]: jpeg(400, 400, 3100) });
    },
    'an avatar removed': (repo) => {
      repo.commit('Add', { [avatar(photo)]: photo });
      repo.git('tag', '-f', 'deployed');
      return repo.commit('Remove', { [avatar(photo)]: null });
    },
    'an avatar renamed': (repo) => {
      repo.commit('Add', { [avatar(photo)]: photo });
      repo.git('tag', '-f', 'deployed');
      repo.git('mv', avatar(photo), `${avatars.folder}/avatar-${'a'.repeat(12)}.jpg`);
      return repo.commit('Rename');
    },
    'an avatar added, then changed in the same push': (repo) => {
      repo.commit('Add', { [avatar(photo)]: photo });
      return repo.commit('Change', { [avatar(photo)]: jpeg(400, 400, 3100) });
    },
    'an avatar of another size': (repo) => { const wide = jpeg(401, 400, 3000); return repo.commit('Wide', { [avatar(wide)]: wide }); },
    'an avatar four times as large': (repo) => { const big = jpeg(800, 800, 3000); return repo.commit('Big', { [avatar(big)]: big }); },
    'a WebP avatar that is not square': (repo) => { const flat = webp(400, 300, { length: 2000 }); return repo.commit('Flat', { [avatar(flat, 'webp')]: flat }); },
    'a JPEG whose scan comes before its frame': (repo) => { const odd = cameraJpeg(400, 400, { scanFirst: true }); return repo.commit('Odd', { [avatar(odd)]: odd }); },
    'an avatar of another type': (repo) => repo.commit('PNG', { [`${avatars.folder}/avatar-${'b'.repeat(12)}.png`]: photo }),
    'an avatar not named as the console names them': (repo) => repo.commit('Name', { [`${avatars.folder}/avatar-me.jpg`]: photo }),
    'an avatar in a folder below': (repo) => repo.commit('Deeper', { [`${avatars.folder}/avatars/${avatarName(photo)}`]: photo }),
    'an avatar over 500 KB': (repo) => { const big = jpeg(400, 400, 512001); return repo.commit('Big', { [avatar(big)]: big }); },
    'a text file named as an avatar': (repo) => repo.commit('Fake', { [avatar(fake)]: fake }),
    'a JPEG named as a WebP avatar': (repo) => repo.commit('JPEG', { [avatar(photo, 'webp')]: photo }),
    'a WebP avatar cut short': (repo) => { const short = page.subarray(0, 1000); return repo.commit('Short', { [avatar(short, 'webp')]: short }); },
    'a JPEG avatar cut short': (repo) => { const short = photo.subarray(0, 2000); return repo.commit('Short', { [avatar(short)]: short }); },
    'an avatar that is a link': (repo) => {
      symlinkSync('avatar.jpg', join(repo.folder, avatar(photo)));
      return repo.commit('Link');
    },
    'an avatar that is executable': (repo) => {
      repo.write(avatar(photo), photo);
      chmodSync(join(repo.folder, avatar(photo)), 0o755);
      return repo.commit('Executable');
    },
    'another image beside the avatars': (repo) => repo.commit('Photo', { 'public/images/photo.jpg': photo }),
    'the profile removed': (repo) => repo.commit('Remove', { 'src/data/profile.json': null }),
    'the profile made executable': (repo) => {
      chmodSync(join(repo.folder, 'src/data/profile.json'), 0o755);
      return repo.commit('Executable');
    },
    'the profile turned into a link': (repo) => {
      unlinkSync(join(repo.folder, 'src/data/profile.json'));
      symlinkSync('list100.json', join(repo.folder, 'src/data/profile.json'));
      return repo.commit('Link');
    },
  };
  for (const [label, push] of Object.entries(cases)) {
    const repo = repository();
    try {
      start(repo);
      const after = push(repo);
      deployed([repo.git('rev-parse', 'deployed')]);
      const result = await repo.guard(after);
      assert.equal(result.passed, false, `${label}: ${result.output}`);
      assert.match(result.output, /::error title=Console guard::.*may not deploy/, label);
    } finally {
      repo.done();
    }
  }
  // A profile added where main had none is a change of the site's files, not of its content.
  const repo = repository();
  try {
    const after = repo.commit('Add a profile', { 'src/data/profile.json': profileText('New.') });
    const result = await repo.guard(after);
    assert.equal(result.passed, false, result.output);
    assert.match(result.output, /src\/data\/profile\.json may only be changed, as a plain file/);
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

test('articles, their new images and new tag names pass; deleting goes only as a whole article', async () => {
  const zh = (slug, draft = false) => `---\ntitle: "${slug}"\ndescription: "d"\ndate: "2026-12-20"\ncategory: 技术\ntags: []\ndraft: ${draft}\n---\n\nText\n`;
  const en = (slug) => `---\ntitle: "${slug}"\ndescription: "d"\ndraft: false\n---\n\nText\n`;
  const picture = webp(800, 600, { length: 3000 });
  const photo = jpeg(640, 480, 3000);
  const moving = gif(40, 30, 500);
  const image = (slug, bytes, extension) => `${postImages.folder}/${slug}/${postImageName(bytes, extension)}`;
  const tags = '{\n  "新标签": {\n    "name": "New tag",\n    "slug": "new-tag"\n  }\n}\n';
  // Allowed: a new article with images of each type and tag names, an edit, an English version taken away alone, and
  // an article taken offline and then deleted with its folder.
  {
    const repo = repository();
    try {
      repo.commit('Hand-made article (#3)', { 'src/data/tags.json': '{}\n', 'src/content/blog/old-post.md': zh('old-post'), 'src/content/en/old-post.md': en('old-post'), 'public/images/posts/old-post/figure.png': Buffer.from('a hand-made image') });
      deployed([repo.git('rev-parse', 'HEAD')]);
      repo.commit('Publish from console: 1 change', {
        'src/content/blog/new-post.md': zh('new-post'), 'src/content/en/new-post.md': en('new-post'), 'src/data/tags.json': tags,
        [image('new-post', picture, 'webp')]: picture, [image('new-post', photo, 'jpg')]: photo, [image('new-post', moving, 'gif')]: moving,
      });
      repo.commit('Publish from console: 1 change', { 'src/content/blog/new-post.md': zh('new-post').replace('Text', 'Edited') });
      repo.commit('Undo console publish: 1 change', { 'src/content/en/new-post.md': null });
      repo.commit('Publish from console: 1 change', { 'src/content/blog/old-post.md': zh('old-post', true) });
      const deleted = repo.commit('Publish from console: 1 change', { 'src/content/blog/old-post.md': null, 'src/content/en/old-post.md': null, 'public/images/posts/old-post/figure.png': null });
      const result = await repo.guard(deleted);
      assert.ok(result.passed, result.output);
      // The undo of the deletion brings the hand-made image back, byte for byte, at its place: allowed too.
      const back = repo.commit('Undo console publish: 1 change', { 'src/content/blog/old-post.md': zh('old-post', true), 'src/content/en/old-post.md': en('old-post'), 'public/images/posts/old-post/figure.png': Buffer.from('a hand-made image') });
      const restored = await repo.guard(back);
      assert.ok(restored.passed, restored.output);
      // And the undo of the article added: it leaves with its whole folder.
      const gone = repo.commit('Undo console publish: 1 change', {
        'src/content/blog/new-post.md': null, [image('new-post', picture, 'webp')]: null, [image('new-post', photo, 'jpg')]: null, [image('new-post', moving, 'gif')]: null,
      });
      assert.ok((await repo.guard(gone)).passed);
    } finally {
      repo.done();
    }
  }
  const fake = Buffer.from('<svg onload="alert(1)"></svg>'.padEnd(64, ' '));
  const cases = {
    'an image changed': (repo) => repo.commit('Change', { [image('live-post', picture, 'webp')]: webp(800, 600, { length: 3100 }) }),
    'an image removed without its article': (repo) => repo.commit('Remove', { [image('live-post', picture, 'webp')]: null }),
    'every image removed without the article': (repo) => repo.commit('Empty', { [image('live-post', picture, 'webp')]: null, 'public/images/posts/live-post/figure.png': null }),
    'an article deleted while one image stays': (repo) => repo.commit('Partly', { 'src/content/blog/live-post.md': null, 'src/content/en/live-post.md': null }),
    'an article deleted while its English version stays': (repo) => repo.commit('Half', { 'src/content/blog/live-post.md': null, [image('live-post', picture, 'webp')]: null }),
    'an article and its folder deleted while its English version stays': (repo) => repo.commit('Half', {
      'src/content/blog/live-post.md': null, [image('live-post', picture, 'webp')]: null, 'public/images/posts/live-post/figure.png': null,
    }),
    'another article\'s images deleted with one': (repo) => repo.commit('Both', {
      'src/content/blog/other-post.md': null, [image('live-post', picture, 'webp')]: null,
    }),
    'an article not named after an address': (repo) => repo.commit('Name', { 'src/content/blog/Bad_Name.md': zh('bad') }),
    'an article at a reserved address': (repo) => repo.commit('Reserved', { 'src/content/blog/page.md': zh('page') }),
    'an article in a folder below': (repo) => repo.commit('Nested', { 'src/content/blog/more/deep.md': zh('deep') }),
    'an article with an address too long': (repo) => repo.commit('Long', { [`src/content/blog/a${'b'.repeat(60)}.md`]: zh('long') }),
    'an article that is executable': (repo) => {
      repo.write('src/content/blog/exec-post.md', zh('exec-post'));
      chmodSync(join(repo.folder, 'src/content/blog/exec-post.md'), 0o755);
      return repo.commit('Executable');
    },
    'an article that is a link': (repo) => {
      symlinkSync('../../../README.md', join(repo.folder, 'src/content/blog/link-post.md'));
      return repo.commit('Link');
    },
    'the tag names added as a new file': (repo) => repo.commit('Tags', { 'src/data/tags.json': null }) && repo.commit('Tags back', { 'src/data/tags.json': tags }),
    'the tag names removed': (repo) => repo.commit('Tags', { 'src/data/tags.json': null }),
    'an image misnamed': (repo) => repo.commit('Mine', { 'public/images/posts/live-post/mine.webp': picture }),
    'an image of another type': (repo) => repo.commit('PNG', { [image('live-post', picture, 'png')]: picture }),
    'an image in a folder below': (repo) => repo.commit('Deeper', { [`public/images/posts/live-post/more/${postImageName(picture)}`]: picture }),
    'an image over 500 KB': (repo) => { const big = webp(4000, 3000, { length: 512001 }); return repo.commit('Big', { [image('live-post', big, 'webp')]: big }); },
    'an SVG named as a GIF': (repo) => repo.commit('Fake', { [image('live-post', fake, 'gif')]: fake }),
    'a GIF cut short': (repo) => { const short = moving.subarray(0, 300); return repo.commit('Short', { [image('live-post', short, 'gif')]: short }); },
    'an old image brought back at another place': (repo) => repo.commit('Move', { 'public/images/posts/other-post/figure.png': Buffer.from('a hand-made image') }),
    'an image for an address that cannot be one': (repo) => repo.commit('Bad', { [image('Bad', picture, 'webp')]: picture }),
  };
  for (const [label, push] of Object.entries(cases)) {
    const repo = repository();
    try {
      repo.commit('Articles on the site (#4)', {
        'src/data/tags.json': '{}\n', 'src/content/blog/live-post.md': zh('live-post', true), 'src/content/en/live-post.md': en('live-post'),
        [image('live-post', picture, 'webp')]: picture, 'src/content/blog/other-post.md': zh('other-post', true), 'public/images/posts/live-post/figure.png': Buffer.from('a hand-made image'),
      });
      repo.git('tag', 'deployed');
      const after = push(repo);
      deployed([repo.git('rev-parse', 'deployed')]);
      const result = await repo.guard(after);
      assert.equal(result.passed, false, `${label}: ${result.output}`);
      assert.match(result.output, /::error title=Console guard::.*may not deploy/, label);
    } finally {
      repo.done();
    }
  }
});
