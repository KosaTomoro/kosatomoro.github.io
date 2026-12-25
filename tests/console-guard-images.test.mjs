// The console guard (see tests/console-guard.test.mjs) on covers and avatars: new ones pass, as the console makes
// them; a cover or an avatar changed, removed, misnamed, too large or not what it says does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, chmodSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { avatars, covers } from '../supabase/functions/console-publish/config.ts';
import { imageSize } from '../supabase/functions/console-publish/images.ts';
import { avatarName, coverName, jpeg, webp } from './console-stand-ins.mjs';
import { deployed, repository, script } from './console-guard-helpers.mjs';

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
