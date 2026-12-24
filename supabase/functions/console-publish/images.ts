// The covers and avatars the console uploads, checked from their own bytes before any goes into a commit: nothing the
// browser says about a file is trusted. Each is WebP or JPEG, as its first bytes say and its name agrees, whole (a
// WebP's RIFF size is the file's, a JPEG ends where JPEG says), 500 KB at most, readable to its pixel size the way the
// build reads it (scripts/image-size.mjs, ported here to plain bytes so Deno and Node both run it), of its shape (a
// cover 16:9 by the build's own rule in scripts/size-images.mjs, an avatar exactly 400 pixels square), and named after
// the start of its SHA-256, so a name always stands for the same bytes.
import { avatars, covers, postImages } from './config.ts';

export type CoverProblem = 'cover_path' | 'cover_type' | 'cover_size' | 'cover_shape' | 'cover_hash';
export type AvatarProblem = 'avatar_path' | 'avatar_type' | 'avatar_size' | 'avatar_shape' | 'avatar_hash';
export type PostImageProblem = 'image_path' | 'image_type' | 'image_size' | 'image_hash';
export type ImageType = 'webp' | 'jpg' | 'gif';

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** WebP or JPEG by its first bytes, and whole: null for anything else, or a file cut short. */
export function imageType(bytes: Uint8Array): ImageType | null {
  if (bytes.length > 30 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') {
    return view(bytes).getUint32(4, true) + 8 === bytes.length ? 'webp' : null;
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9 ? 'jpg' : null;
  }
  // A GIF (kept as it is, its animation included) ends with its trailer byte.
  if (bytes.length > 13 && /^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return bytes[bytes.length - 1] === 0x3b ? 'gif' : null;
  return null;
}

/** Width and height from a WebP or JPEG header, read as scripts/image-size.mjs reads them; null when unreadable. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const data = view(bytes);
  if (bytes.length > 10 && ascii(bytes, 0, 3) === 'GIF') return { width: data.getUint16(6, true), height: data.getUint16(8, true) };
  if (bytes.length > 30 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') {
    const chunk = ascii(bytes, 12, 16);
    if (chunk === 'VP8 ') return { width: data.getUint16(26, true) & 0x3fff, height: data.getUint16(28, true) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = data.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') {
      const three = (at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
      return { width: three(24) + 1, height: three(27) + 1 };
    }
    return null;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    // Walk the JPEG segments to the first start-of-frame marker, which holds the size.
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset++; continue; }
      const marker = bytes[offset + 1];
      if (marker === 0xff) { offset++; continue; }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { offset += 2; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: data.getUint16(offset + 7), height: data.getUint16(offset + 5) };
      }
      offset += 2 + data.getUint16(offset + 2);
    }
  }
  return null;
}

/** The SHA-256 of these bytes, in lower-case hex. */
export async function sha256Hex(bytes: Uint8Array) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * What is wrong with an image the console uploaded under this name, by a rule's name, size limit and shape: path,
 * type (not the whole WebP or JPEG its name says), size (too many bytes), shape or hash; null when it may be published.
 */
async function checkImage(rule: { name: RegExp; maxBytes: number }, shaped: (size: { width: number; height: number }) => boolean, name: string, bytes: Uint8Array) {
  if (!rule.name.test(name)) return 'path';
  if (bytes.length > rule.maxBytes) return 'size';
  const type = imageType(bytes);
  const size = imageSize(bytes);
  if (!type || name.slice(name.lastIndexOf('.') + 1) !== type || !size || !size.width || !size.height) return 'type';
  if (!shaped(size)) return 'shape';
  if (!name.includes(`-${(await sha256Hex(bytes)).slice(0, 12)}.`)) return 'hash';
  return null;
}

/** What is wrong with a cover the console uploaded under this name, or null when it may be published. */
export async function checkCover(name: string, bytes: Uint8Array): Promise<CoverProblem | null> {
  const problem = await checkImage(covers, (size) => Math.abs(size.width / size.height - 16 / 9) <= 0.01, name, bytes);
  return problem && (`cover_${problem}` as CoverProblem);
}

/** What is wrong with an avatar the console uploaded under this name, or null when it may be published. */
export async function checkAvatar(name: string, bytes: Uint8Array): Promise<AvatarProblem | null> {
  const problem = await checkImage(avatars, (size) => size.width === avatars.side && size.height === avatars.side, name, bytes);
  return problem && (`avatar_${problem}` as AvatarProblem);
}

/**
 * What is wrong with an article image the console uploaded under this name, or null when it may be published: named
 * after the start of its SHA-256, the whole WebP, JPEG or GIF its name says, 500 KB at most, with a readable size.
 */
export async function checkPostImage(name: string, bytes: Uint8Array): Promise<PostImageProblem | null> {
  if (!postImages.name.test(name)) return 'image_path';
  if (bytes.length > postImages.maxBytes) return 'image_size';
  const type = imageType(bytes);
  const size = imageSize(bytes);
  if (!type || name.slice(name.lastIndexOf('.') + 1) !== type || !size || !size.width || !size.height) return 'image_type';
  if (!name.startsWith(`${(await sha256Hex(bytes)).slice(0, 12)}.`)) return 'image_hash';
  return null;
}
