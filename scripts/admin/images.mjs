import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { checkAvatar, checkCover, checkPostImage } from '../../supabase/functions/console-publish/images.ts';
import { Failure, requireInput } from './result.mjs';

export const digest = value => createHash('sha256').update(value).digest('hex');
const run = promisify(execFile);

/**
 * A phone's HEIC photo: sharp's prebuilt library reads its header but cannot
 * decode HEVC, so macOS's sips turns it into a PNG first. It keeps the
 * orientation tag and the colour profile, which sharp then applies.
 */
async function fromHeic(file) {
  requireInput(process.platform === 'darwin', 'image_unreadable');
  const work = await mkdtemp(join(tmpdir(), 'admin-image-'));
  try {
    const copy = join(work, 'picture.png');
    await run('/usr/bin/sips', ['-s', 'format', 'png', resolve(file), '--out', copy], { timeout: 60_000 });
    return await readFile(copy);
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
    if (details.format === 'heif' && details.compression === 'hevc') {
      original = await fromHeic(source);
      details = await open(original).metadata();
    }
    const picture = open(original);
    const avatar = kind === 'profile';
    const gif = kind === 'article' && details.format === 'gif';
    const ext = gif ? 'gif' : avatar ? 'jpg' : 'webp';
    let bytes = original;
    if (!gif) {
      picture.rotate();
      if (avatar) picture.resize(400, 400).flatten({ background: 'white' });
      else if (kind === 'video') {
        // As the console crops: 16:9 around the middle, 1280 wide at most and never enlarged.
        const { width, height } = details.autoOrient;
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
