import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { checkAvatar, checkCover, checkPostImage } from '../../supabase/functions/console-publish/images.ts';
import { Failure, requireInput } from './result.mjs';

export const digest = value => createHash('sha256').update(value).digest('hex');
const run = promisify(execFile);

/**
 * A phone's HEIC photo: sharp's prebuilt library reads its header but cannot decode HEVC, so a system tool turns it
 * into a PNG first. macOS's sips keeps the orientation tag and the colour profile, which sharp then applies. On Linux,
 * libheif's heif-convert, where installed, turns the picture upright itself (`upright`). Windows has no such tool
 * built in: the owner is asked for a JPEG or PNG instead.
 */
export async function fromHeic(file, { platform = process.platform } = {}) {
  requireInput(typeof file === 'string', 'image_unreadable');
  if (platform === 'win32') throw new Failure('image_heic_unsupported');
  const work = await mkdtemp(join(tmpdir(), 'admin-image-'));
  try {
    const copy = join(work, 'picture.png');
    if (platform === 'darwin') {
      await run('/usr/bin/sips', ['-s', 'format', 'png', resolve(file), '--out', copy], { timeout: 60_000 });
      return { bytes: await readFile(copy), upright: false };
    }
    try {
      await run('heif-convert', [resolve(file), copy], { timeout: 120_000 });
    } catch (error) {
      if (error.code === 'ENOENT') throw new Failure('image_heic_tool_missing');
      // libheif without its HEVC decoder, which Debian and Ubuntu package separately.
      if (/plugin|decoder|not supported|unsupported/i.test(String(error.stderr ?? ''))) throw new Failure('image_heic_tool_missing', 'decoder');
      throw new Failure('image_unreadable');
    }
    // A file holding several pictures gives picture-1.png, picture-2.png…: the first is the photo.
    const written = (await readdir(work)).filter(name => name.endsWith('.png')).sort();
    requireInput(written.length, 'image_unreadable');
    return { bytes: await readFile(join(work, written.includes('picture.png') ? 'picture.png' : written[0])), upright: true };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// Prepare bytes locally. Upload happens only after every field and image has
// passed the same checks used in console-publish. `source` is a file path, or
// bytes already fetched (a YouTube thumbnail).
export async function imageFile(kind, key, source) {
  requireInput(Buffer.isBuffer(source) || (typeof source === 'string' && source.length > 0), 'missing_image');
  try {
    const { default: sharp } = await import('sharp');
    const open = bytes => sharp(bytes, { limitInputPixels: 64_000_000, failOn: 'error' });
    let original = source;
    if (!Buffer.isBuffer(source)) {
      const info = await stat(source);
      requireInput(info.isFile() && info.size <= 40 * 1024 * 1024, 'image_size');
      original = await readFile(source);
    }
    let details = await open(original).metadata();
    requireInput(['jpeg', 'png', 'webp', 'avif', 'heif', 'gif'].includes(details.format), 'image_type');
    let upright = false;
    if (details.format === 'heif' && details.compression === 'hevc') {
      ({ bytes: original, upright } = await fromHeic(source));
      details = await open(original).metadata();
    }
    const picture = open(original);
    const avatar = kind === 'profile';
    const gif = kind === 'article' && details.format === 'gif';
    const ext = gif ? 'gif' : avatar ? 'jpg' : 'webp';
    let bytes = original;
    if (!gif) {
      // A picture already turned upright keeps whatever tag it carries from being applied a second time.
      if (!upright) picture.rotate();
      if (avatar) picture.resize(400, 400).flatten({ background: 'white' });
      else if (kind === 'video') {
        // As the console crops: 16:9 around the middle, 1280 wide at most and never enlarged.
        const { width, height } = upright ? details : details.autoOrient;
        const wide = Math.max(16, Math.min(1280, Math.floor(Math.min(width, height * 16 / 9) / 16) * 16));
        picture.resize(wide, wide / 16 * 9);
      } else picture.resize(1600, 1600, { fit: 'inside', withoutEnlargement: true });
      for (const quality of [82, 72, 60, 45, 32]) {
        bytes = await picture.clone().toFormat(avatar ? 'jpeg' : 'webp', { quality }).toBuffer();
        if (bytes.length <= 300 * 1024) break;
      }
    }
    const suffix = digest(bytes).slice(0, 12) + '.' + ext;
    const rules = {
      article: ['posts/' + key + '/', '', checkPostImage],
      video: ['covers/', key + '-', checkCover],
      profile: ['avatars/', 'avatar-', checkAvatar],
    };
    const [folder, prefix, check] = rules[kind];
    const name = prefix + suffix;
    const issue = await check(name, bytes);
    if (issue) throw new Failure('invalid_image', issue);
    return { path: folder + name, name, bytes: bytes.toString('base64') };
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure('image_unreadable');
  }
}
