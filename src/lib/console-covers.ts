// Covers for the videos the console edits (src/lib/console-curiosities.ts): a YouTube link's ID, the video's title
// from YouTube's oEmbed answer and its thumbnail, or a picture of the owner's own, cropped to 16:9 on a canvas and
// encoded in the browser (WebP, or JPEG where the browser cannot encode WebP, as Safari cannot), then kept in the
// private uploads bucket, named after its SHA-256, until it is published. Nothing here loads a YouTube script or
// player: the two requests are plain fetches without cookies or referrer, which YouTube answers to this site's origin
// (oEmbed) and to any origin (thumbnails), and the page's policy lets exactly these two addresses through. Pictures
// are read through data: addresses, which the policy already allows, so a file's own bytes are never trusted to be
// what its name says: whatever the browser can decode is drawn, and only the encoder's output is kept.
import type { SupabaseClient } from '@supabase/supabase-js';

export const coverWidth = 1280;
export const coverHeight = 720;
/** The build's limit (scripts/size-images.mjs): 500 KB. */
export const maxCoverBytes = 512000;
/** What the design aims for; anything up to the limit is kept when a picture will not go smaller. */
const targetBytes = 200 * 1024;
const bucket = 'console-uploads';
const quiet: RequestInit = { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };

/** The 11-character ID in a YouTube link: watch?v=, youtu.be/, /shorts/, /embed/, /live/, or the ID alone. */
export function youtubeId(link: string): string | null {
  const text = link.trim();
  if (/^[\w-]{11}$/.test(text)) return text;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(?:www|m|music)\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = url.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.pathname === '/watch' ? url.searchParams.get('v') : url.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})(?:[/?#]|$)/)?.[1] ?? null;
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** The video's title as YouTube's oEmbed answer gives it, or null when YouTube does not say (a private video, say). */
export async function youtubeTitle(id: string): Promise<string | null> {
  try {
    const page = encodeURIComponent(`https://www.youtube.com/watch?v=${id}`);
    const response = await fetch(`https://www.youtube.com/oembed?url=${page}&format=json`, quiet);
    if (!response.ok) return null;
    const value = await response.json() as { title?: unknown };
    return typeof value.title === 'string' && value.title.trim() ? value.title.trim() : null;
  } catch {
    return null;
  }
}

/** The video's largest thumbnail: maxresdefault (1280×720), else sddefault, else hqdefault; null when none answers. */
export async function youtubeThumbnail(id: string): Promise<Blob | null> {
  for (const name of ['maxresdefault', 'sddefault', 'hqdefault']) {
    try {
      const response = await fetch(`https://i.ytimg.com/vi/${id}/${name}.jpg`, quiet);
      if (response.ok) return await response.blob();
    } catch {}
  }
  return null;
}

/** A picture as an <img> a canvas can draw. SVG is refused: it can carry scripts, and the site has no use for it. */
export async function decodeImage(file: Blob): Promise<HTMLImageElement> {
  if (/svg/i.test(file.type)) throw new Error('svg');
  const address = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result)));
    reader.addEventListener('error', () => reject(reader.error));
    reader.readAsDataURL(file);
  });
  const image = new Image();
  image.src = address;
  await image.decode();
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('empty');
  return image;
}

/** A rectangle of the picture, in its own pixels. */
export type Crop = { x: number; y: number; width: number; height: number };
export type Encoded = { bytes: Uint8Array; type: 'image/webp' | 'image/jpeg'; extension: 'webp' | 'jpg'; width: number; height: number };

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * The crop as a cover: 16:9 exactly, 1280 wide at most (and no wider than the crop), WebP at 0.82 where the browser
 * encodes WebP and JPEG at 0.85 where it does not (Safari's canvas answers a WebP request with a PNG). The quality, then
 * the size, comes down until the file is 200 KB or less; the first file within 500 KB is kept otherwise, and a picture
 * that will not go within 500 KB is refused. Re-encoding also drops a photo's EXIF data, its location included.
 */
export async function encodeCover(image: CanvasImageSource, crop: Crop): Promise<Encoded> {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas');
  const widest = Math.max(16, Math.min(coverWidth, Math.floor(crop.width / 16) * 16));
  const sizes = [widest, 960, 640].filter((size, index, all) => size <= widest && all.indexOf(size) === index);
  let webp: boolean | null = null;
  let fallback: Encoded | null = null;
  for (const width of sizes) {
    const height = (width / 16) * 9;
    canvas.width = width;
    canvas.height = height;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.clearRect(0, 0, width, height);
    context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    for (const step of [0, 0.08, 0.16, 0.24]) {
      let blob: Blob | null = null;
      if (webp !== false) {
        blob = await toBlob(canvas, 'image/webp', 0.82 - step);
        webp = blob?.type === 'image/webp';
      }
      if (!webp) blob = await toBlob(canvas, 'image/jpeg', 0.85 - step);
      if (!blob) throw new Error('encode');
      const encoded: Encoded = {
        bytes: new Uint8Array(await blob.arrayBuffer()), width, height,
        ...(webp ? { type: 'image/webp', extension: 'webp' } as const : { type: 'image/jpeg', extension: 'jpg' } as const),
      };
      if (encoded.bytes.length <= targetBytes) return encoded;
      if (encoded.bytes.length <= maxCoverBytes) fallback ??= encoded;
    }
    if (fallback) return fallback;
  }
  throw new Error('too_large');
}

/** The SHA-256 of these bytes, in lower-case hex. */
export async function sha256Hex(bytes: Uint8Array) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The name a cover gets on the site and in the bucket: its video, the start of its SHA-256, its type. */
export async function coverName(youtube: string, cover: Encoded) {
  return `${youtube}-${(await sha256Hex(cover.bytes)).slice(0, 12)}.${cover.extension}`;
}

/**
 * Puts a cover in the private uploads bucket as covers/<name> and gives back the path the video will name,
 * /images/videos/<name>. The same name always holds the same bytes, so one already there is as good as uploaded.
 */
export async function uploadCover(client: SupabaseClient, youtube: string, cover: Encoded) {
  const name = await coverName(youtube, cover);
  const { error } = await client.storage.from(bucket).upload(`covers/${name}`, cover.bytes, { contentType: cover.type, upsert: false, cacheControl: '3600' });
  if (error && (error as { statusCode?: string }).statusCode !== '409' && !/already exists/i.test(error.message)) throw error;
  return `/images/videos/${name}`;
}

/** A cover waiting in the bucket, as a data: address for a preview; null when it is not there. */
export async function previewUpload(client: SupabaseClient, name: string): Promise<string | null> {
  try {
    const { data, error } = await client.storage.from(bucket).download(`covers/${name}`);
    if (error || !data) return null;
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener('load', () => resolve(String(reader.result)));
      reader.addEventListener('error', () => reject(reader.error));
      reader.readAsDataURL(data);
    });
  } catch {
    return null;
  }
}

/** Takes covers out of the bucket that no draft needs any more; a failure leaves them there, unused and private. */
export async function forgetUploads(client: SupabaseClient, names: string[]) {
  if (!names.length) return;
  try {
    await client.storage.from(bucket).remove(names.map((name) => `covers/${name}`));
  } catch {}
}

/**
 * Takes out of the bucket every cover that no draft names, kept or recently deleted, once it is an hour old: one left
 * by a draft deleted for good, by a link changed to another video, or by a publish that could not remove what it put
 * on main. The hour leaves alone a cover just uploaded in another tab, whose draft this page may not have read yet.
 */
export async function sweepUploads(client: SupabaseClient, named: ReadonlySet<string>) {
  try {
    const { data, error } = await client.storage.from(bucket).list('covers', { limit: 1000 });
    if (error || !data) return;
    const stale = data.filter((file) => file.name && !named.has(file.name) && Date.now() - Date.parse(file.created_at ?? '') > 60 * 60_000);
    if (stale.length) await client.storage.from(bucket).remove(stale.map((file) => `covers/${file.name}`));
  } catch {}
}

/** A data: address for encoded bytes, for showing a cover just made. */
export function dataAddress(cover: Encoded) {
  let binary = '';
  for (let index = 0; index < cover.bytes.length; index += 0x8000) binary += String.fromCharCode(...cover.bytes.subarray(index, index + 0x8000));
  return `data:${cover.type};base64,${btoa(binary)}`;
}
