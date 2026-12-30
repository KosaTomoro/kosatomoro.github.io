// The package as the owner installs it: node --test tests/admin-package.mjs. It packs kosa-admin, installs the file
// with npm into a temporary prefix, and runs the installed command from a folder with no repository, its home folder
// moved into the test's own, against the stand-ins in admin-stand-ins.mjs (admin-route-fetch.mjs, loaded into the
// command with --import, sends its requests there). It signs in with the link a browser-less machine prints, checks,
// publishes and follows to live, signs out, installs the skills, and reads a phone's photo the way this system can.
// The session goes into this system's real credential store: on macOS a keychain file made in the test's home folder,
// elsewhere the user's own store, which is why this runs elsewhere only in CI or with KOSA_ADMIN_TEST_REAL_STORE=1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { pack } from '../scripts/admin/pack.mjs';
import { npmScript } from '../scripts/admin/update.mjs';
import { version } from '../scripts/admin/version.mjs';
import { createAdminService, serve, serviceState, sitePages, realKeychainItem, throwawayKeychain } from './admin-stand-ins.mjs';

const root = resolve(import.meta.dirname, '..');
const platform = process.platform;
const realStore = platform === 'darwin' || process.env.CI === 'true' || process.env.KOSA_ADMIN_TEST_REAL_STORE === '1';
// CI also runs this on Linux with no Secret Service at all: sign-in stops, and the owner's --store file is taken.
const fileChoice = process.env.KOSA_ADMIN_TEST_STORE === 'file';
const storeName = fileChoice ? 'file' : { darwin: 'macos-keychain', win32: 'windows-credential-manager', linux: 'secret-service' }[platform];

test('the packed command line, installed with npm, signs in, publishes and signs out on this system', { skip: !realStore && 'the real store of this system would be used: set KOSA_ADMIN_TEST_REAL_STORE=1 to run it', timeout: 600_000 }, async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'admin-package-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const packed = pack({ out: join(directory, 'packed') });
  assert.equal(packed.version, version);
  assert.ok(packed.files.includes('scripts/admin/SKILL.md') && !packed.files.some(file => file.endsWith('.ts')), packed.files.join());

  // A clean prefix, home and npm cache; the command runs from a folder that is not this repository.
  const prefix = join(directory, 'prefix');
  const home = join(directory, 'home');
  const elsewhere = join(directory, 'elsewhere');
  for (const folder of [prefix, home, elsewhere]) mkdirSync(folder, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'), XDG_STATE_HOME: join(home, '.local', 'state'), CLAUDE_CONFIG_DIR: '',
    npm_config_cache: join(directory, 'npm-cache'), npm_config_update_notifier: 'false', NODE_OPTIONS: '' };
  delete env.CLAUDE_CONFIG_DIR;
  const npm = npmScript();
  assert.ok(npm, 'npm beside this Node');
  const installed = spawnSync(process.execPath, [npm, 'install', '--global', '--prefix', prefix, '--no-audit', '--no-fund', packed.file],
    { cwd: elsewhere, env, encoding: 'utf8' });
  assert.equal(installed.status, 0, installed.stderr);
  const packageRoot = platform === 'win32' ? join(prefix, 'node_modules', 'kosa-admin') : join(prefix, 'lib', 'node_modules', 'kosa-admin');
  const shim = platform === 'win32' ? join(prefix, 'kosa-admin.cmd') : join(prefix, 'bin', 'kosa-admin');
  assert.ok(existsSync(shim), 'npm made the command ' + shim);
  assert.ok(!existsSync(join(packageRoot, 'src', 'data')), 'no site data in the package');

  if (platform === 'darwin') {
    const real = realKeychainItem();
    t.after(() => assert.equal(realKeychainItem(), real, 'the real keychain\'s kosa-admin item is as it was'));
    const keychain = throwawayKeychain(home);
    t.after(() => assert.ok(keychain.unchanged(), 'the search list and default keychain are as they were'));
  }

  const state = serviceState();
  state.owner = true;
  const service = createAdminService(state, { pages: path => pages(path) });
  const pages = sitePages(service.github);
  const { server, origin } = await serve(service.route);
  t.after(() => server.close());
  const routed = { ...env, KOSA_TEST_ROUTE: origin, NODE_OPTIONS: '--import=' + pathToFileURL(join(import.meta.dirname, 'admin-route-fetch.mjs')).href };

  /** The installed command, as npm put it there (its own script, by the Node that installed it). */
  const command = (args, { input, environment = routed, onError, timeout = 240_000 } = {}) => new Promise(resolveRun => {
    const child = spawn(process.execPath, [join(packageRoot, 'scripts', 'admin', 'kosa-admin.mjs'), ...args],
      { cwd: elsewhere, env: environment, stdio: ['pipe', 'pipe', 'pipe'], timeout });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderr += chunk;
      onError?.(stderr, child);
    });
    child.on('close', status => {
      let json = null;
      try {
        json = JSON.parse(stdout.trim().split('\n').at(-1));
      } catch {
        // Reported by the caller.
      }
      resolveRun({ status, stdout, stderr, json });
    });
    if (input !== undefined) child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
    else if (!onError) child.stdin.end();
  });

  await t.test('the command answers before anyone signs in, without the repository', async () => {
    const shown = await command(['--version']);
    assert.deepEqual([shown.status, shown.json?.version, shown.json?.platform], [0, version, platform + '-' + process.arch], shown.stdout + shown.stderr);
    // Not signed in. Where the system store cannot be used, it says that instead, naming the owner's choice of a file.
    const who = await command(['whoami']);
    assert.equal(who.status, 3, who.stdout + who.stderr);
    assert.equal(who.json.error, fileChoice ? 'keychain_unavailable' : 'login_required', who.stdout);
    if (fileChoice) assert.match(who.json.message, /kosa-admin login --store file/);
    // npm's own command file works too (a shell script, or a .cmd on Windows).
    const viaShim = platform === 'win32'
      ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', shim, 'id'], { cwd: elsewhere, env, encoding: 'utf8' })
      : spawnSync(shim, ['id'], { cwd: elsewhere, env, encoding: 'utf8' });
    assert.match(viaShim.stdout, /"ok":true,"id":"[0-9a-f-]{36}"/, viaShim.stderr);
  });

  await t.test('sign in with the link a machine without a browser prints, pasting where the browser went', async () => {
    state.browser = 'redirect';
    if (fileChoice) {
      // Nothing is kept anywhere unless the owner says where.
      const refused = await command(['login', '--no-browser'], { input: '', timeout: 90_000 });
      assert.deepEqual([refused.status, refused.json?.error], [3, 'keychain_unavailable'], refused.stdout + refused.stderr);
      assert.match(refused.json.message, /--store file/);
    }
    let pasted = false;
    const signedIn = await command(['login', '--no-browser', ...fileChoice ? ['--store', 'file'] : []], {
      onError: (text, child) => {
        const link = text.match(/https:\/\/fixture\.supabase\.co\/auth\/v1\/authorize\?\S+/)?.[0];
        if (!link || pasted) return;
        pasted = true;
        // The owner opens the link on another device; GitHub says yes; that browser lands on an address it cannot open.
        service.route(new URL(link), { method: 'GET', headers: {} }).then(answer => {
          child.stdin.end('不是这个\n' + answer.headers.get('location') + '\n');
        });
      },
    });
    assert.equal(signedIn.status, 0, signedIn.stdout + signedIn.stderr);
    assert.equal(signedIn.json.state, 'signed_in');
    assert.equal(signedIn.json.store, storeName);
    assert.match(signedIn.stderr, /这不是登录后的地址/);
    assert.ok(!(signedIn.stdout + signedIn.stderr).includes(state.access), 'no token is printed');
    const who = await command(['whoami']);
    assert.deepEqual([who.status, who.json.state, who.json.store], [0, 'owner', storeName], who.stdout);
    if (fileChoice) assert.match(who.json.message, /只有本账号能读的文件/);
    if (platform === 'darwin') {
      // In the keychain the test made, not in a file.
      const listed = execFileSync('/usr/bin/security', ['find-generic-password', '-s', 'space.kosatomoro.kosa-admin', '-a', 'owner-session',
        join(home, 'Library', 'Keychains', 'fixture.keychain-db')], { encoding: 'utf8' });
      assert.match(listed, /Kosa Tomoro admin/);
    }
    const files = [];
    const walk = folder => {
      if (!existsSync(folder)) return;
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(join(folder, entry.name));
        else files.push(join(folder, entry.name));
      }
    };
    walk(home);
    const sessionFile = join(home, '.local', 'state', 'kosa-admin', 'session.json');
    for (const file of files) {
      if (file.endsWith('.keychain-db') || (fileChoice && file === sessionFile)) continue;
      assert.ok(!readFileSync(file).includes(state.access), 'the token is in no file: ' + file);
    }
    if (fileChoice) {
      const { statSync } = await import('node:fs');
      assert.equal(statSync(sessionFile).mode & 0o777, 0o600);
    }
  });

  const ids = {};
  await t.test('check, publish and follow a goal and an idea to live', async () => {
    ids.goal = (await command(['id'])).json.id;
    const goal = { item: { id: 3, status: 'doing', title: { zh: '在另一台电脑上发布', en: 'Publish from another computer' } } };
    const checked = await command(['check', 'list100', ids.goal], { input: goal });
    assert.deepEqual([checked.status, checked.json.state], [0, 'valid'], checked.stdout);
    const published = await command(['publish', 'list100', ids.goal, '--wait', '0'], { input: goal });
    assert.ok(published.json.commit, published.stdout);
    const status = await command(['status', 'list100', ids.goal]);
    assert.deepEqual([status.status, status.json.state], [0, 'live'], status.stdout);
    const listed = await command(['get', 'list100']);
    assert.deepEqual(listed.json.items.map(item => item.key), ['3']);
    ids.idea = (await command(['id'])).json.id;
    const idea = await command(['publish', 'idea', ids.idea, '--wait', '0'], { input: { item: { body: '换了一台电脑', body_en: 'A different computer' } } });
    assert.deepEqual([idea.status, idea.json.state], [0, 'live'], idea.stdout);
  });

  await t.test('Windows PowerShell 5.1 passes Chinese the way the skill says', { skip: platform !== 'win32' && 'Windows only' }, async () => {
    const id = (await command(['id'])).json.id;
    const script = join(directory, 'publish.ps1');
    const { writeFileSync } = await import('node:fs');
    // With a byte order mark, so Windows PowerShell reads the script itself as UTF-8.
    writeFileSync(script, '\ufeff' + [
      '$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
      "@'",
      '{"item":{"body":"在 Windows 上发的灵感","body_en":"An idea from Windows"}}',
      "'@ | & '" + shim + "' publish idea " + id + ' --wait 0',
    ].join('\r\n') + '\r\n');
    // Not spawnSync: the stand-ins answer from this process, which must keep running meanwhile.
    const ran = await new Promise(done => {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
        { cwd: elsewhere, env: routed, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('close', () => done({ stdout, stderr }));
    });
    const json = JSON.parse(ran.stdout.trim().split('\n').at(-1));
    assert.equal(json.state, 'live', ran.stdout + ran.stderr);
    assert.equal(service.ideas.get(id).body, '在 Windows 上发的灵感');
  });

  await t.test('a video with its own cover goes through this system\'s image library', async () => {
    const cover = join(directory, 'cover.png');
    await sharp({ create: { width: 640, height: 480, channels: 3, background: '#336699' } }).png().toFile(cover);
    const id = (await command(['id'])).json.id;
    const video = { image: cover, item: { youtube: 'https://youtu.be/Fixture0002', date: '2026-12-29', duration: '0:42',
      zh: { tag: '随拍', title: '另一台电脑上的视频' }, en: { tag: 'Walk', title: 'A video from another computer' } } };
    const published = await command(['publish', 'video', id, '--wait', '0'], { input: video });
    assert.ok(published.json.commit, published.stdout);
    const status = await command(['status', 'video', id]);
    assert.deepEqual([status.status, status.json.state], [0, 'live'], status.stdout);
    const name = [...service.github.head().tree.keys()].find(path => path.startsWith('public/images/videos/Fixture0002-'));
    const info = await sharp(service.github.head().tree.get(name)).metadata();
    assert.deepEqual([info.format, info.width, info.height], ['webp', 640, 360]);
  });

  await t.test('a phone\'s HEIC photo is read where this system can, and otherwise refused with what to give instead', async () => {
    const id = (await command(['id'])).json.id;
    const heic = join(root, 'tests', 'fixtures', 'sideways.heic');
    const fact = { item: { id: 1, date: '2026-12-29', zh: { topic: '测试', title: '标题', body: '正文。' }, en: { topic: 'Test', title: 'Title', body: 'Body.' } } };
    // An avatar from the photo: the conversion runs before anything is sent.
    const about = await command(['get', 'profile']);
    const result = await command(['check', 'profile', id], { input: { version: about.json.version, image: heic, item: {} } });
    const converts = platform === 'darwin' || (platform === 'linux' && spawnSync('heif-convert', ['--version']).error === undefined);
    if (converts) assert.deepEqual([result.status, result.json.state], [0, 'valid'], result.stdout);
    else {
      assert.equal(result.status, 2, result.stdout);
      assert.equal(result.json.error, platform === 'win32' ? 'image_heic_unsupported' : 'image_heic_tool_missing', result.stdout);
      assert.match(result.json.message, /JPEG/);
    }
    // A fact needs no image; nothing about the photo stopped anything else.
    const published = await command(['check', 'fact', id], { input: fact });
    assert.equal(published.json.state, 'valid', published.stdout);
  });

  await t.test('setup writes the skill where Codex and Claude Code read it, and leaves other folders alone', async () => {
    mkdirSync(join(home, '.claude'), { recursive: true });
    mkdirSync(join(home, '.agents', 'skills', 'kosatomoro-website-mine'), { recursive: true });
    const done = await command(['setup', '--skip-login']);
    assert.equal(done.status, 0, done.stdout + done.stderr);
    const skills = done.json.skills.map(skill => [skill.agents, skill.state]);
    assert.deepEqual(skills, [['Codex, Antigravity', 'installed'], ['Claude Code', 'installed']]);
    for (const folder of [join(home, '.agents', 'skills'), join(home, '.claude', 'skills')]) {
      const text = readFileSync(join(folder, 'kosatomoro-website', 'SKILL.md'), 'utf8');
      assert.match(text, /^---\nname: kosatomoro-website\ndescription: .+\n---\n/);
      assert.ok(text.includes(join(packageRoot, 'scripts', 'admin', 'kosa-admin.mjs')), 'the skill names this install');
      for (const rule of ['主人的请求就是批准', '主人的中文一个字都不改', '中英文一起发布', '先问主人', '不要编', '"state":"live"']) assert.ok(text.includes(rule), rule);
    }
    assert.equal((await command(['setup', '--skip-login'])).json.skills[0].state, 'updated');
    // Somebody else's folder of the same name is never replaced.
    rmSync(join(home, '.claude', 'skills', 'kosatomoro-website'), { recursive: true });
    mkdirSync(join(home, '.claude', 'skills', 'kosatomoro-website'));
    const kept = await command(['setup', '--skip-login']);
    assert.equal(kept.json.skills[1].state, 'left_alone');
    const removed = await command(['setup', '--remove']);
    assert.deepEqual(removed.json.skills.map(skill => skill.state), ['removed', 'left_alone']);
    assert.ok(existsSync(join(home, '.agents', 'skills', 'kosatomoro-website-mine')));
  });

  await t.test('signing out revokes this device\'s session and leaves nothing behind', async () => {
    const before = state.revokes;
    const out = await command(['logout']);
    assert.deepEqual([out.status, out.json.state], [0, 'signed_out'], out.stdout);
    assert.equal(state.revokes, before + 1);
    const again = await command(['whoami']);
    assert.deepEqual([again.status, again.json.error], [3, fileChoice ? 'keychain_unavailable' : 'login_required'], again.stdout);
    // Signing out again: where the system store cannot be read, it cannot say that nothing is kept there.
    const twice = await command(['logout']);
    if (fileChoice) assert.deepEqual([twice.status, twice.json.error], [3, 'keychain_unavailable'], twice.stdout);
    else assert.deepEqual([twice.status, twice.json.state], [0, 'signed_out'], twice.stdout);
    assert.ok(!existsSync(join(home, '.local', 'state', 'kosa-admin', 'session.json')), 'no session file is left');
  });

  await t.test('update says whether a newer release exists', async () => {
    const current = await command(['update', '--check']);
    assert.deepEqual([current.status, current.json.state], [0, 'up_to_date'], current.stdout);
    const url = 'https://github.com/KosaTomoro/kosatomoro.github.io/releases/download/kosa-admin-v99.0.0/kosa-admin-99.0.0.tgz';
    state.releases = [{ tag_name: 'kosa-admin-v99.0.0', draft: false, prerelease: false, assets: [{ name: 'kosa-admin-99.0.0.tgz', browser_download_url: url }] },
      { tag_name: 'kosa-admin-v100.0.0', draft: true, prerelease: false, assets: [] }];
    const newer = await command(['update', '--check']);
    assert.deepEqual([newer.status, newer.json.state, newer.json.latest, newer.json.url], [0, 'update_available', '99.0.0', url], newer.stdout);
  });
});
