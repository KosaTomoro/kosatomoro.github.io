import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { checkAvatar, checkCover, checkPostImage } from '../../supabase/functions/console-publish/images.ts';
import { Failure, requireInput } from './result.mjs';

export const digest = value => createHash('sha256').update(value).digest('hex');

// Prepare bytes locally. Upload happens only after every field and image has
// passed the same checks used in console-publish.
export async function imageFile(kind, key, file) {
  requireInput(typeof file === 'string' && file.length > 0, 'missing_image');
  try {
    const info = await stat(file);
    requireInput(info.isFile() && info.size <= 40 * 1024 * 1024, 'image_size');
    const source = await readFile(file);
    const { default: sharp } = await import('sharp');
    const picture = sharp(source, { limitInputPixels: 64_000_000, failOn: 'error' });
    const { format } = await picture.metadata();
    requireInput(['jpeg', 'png', 'webp', 'avif', 'heif', 'gif'].includes(format), 'image_type');
    const avatar = kind === 'profile';
    const gif = kind === 'article' && format === 'gif';
    const ext = gif ? 'gif' : avatar ? 'jpg' : 'webp';
    let bytes = source;
    if (!gif) {
      picture.rotate();
      if (avatar) picture.resize(400, 400).flatten({ background: 'white' });
      else if (kind === 'video') picture.resize(1280, 720);
      else picture.resize(1600, 1600, { fit: 'inside', withoutEnlargement: true });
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
