// The pictures the console makes: covers for the videos (src/lib/console-curiosities.ts), cropped to 16:9, the
// avatar for 关于 (src/lib/console-about.ts), cropped square, both on the same crop box, and an article's images
// (src/lib/console-articles.ts), not cropped, kept in posts/<slug>/. A cover comes from a YouTube
// link's thumbnail (the video's title from YouTube's oEmbed answer) or a picture of the owner's own; an avatar from a
// picture of the owner's own. Each is encoded in the browser (WebP, or JPEG where the browser cannot encode WebP, as
// Safari cannot; an avatar always as JPEG too, for the social card), then kept in the private uploads bucket, named
// after its SHA-256, until it is published, as covers/<name> or avatars/<name>. Nothing here loads a YouTube script or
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
/** An avatar is exactly this many pixels square (the publish function and the guard refuse any other size). */
export const avatarSide = 400;
/** An avatar's limit, the same 500 KB, and what it aims for. */
export const maxAvatarBytes = 512000;
const avatarTarget = 100 * 1024;
const bucket = 'console-uploads';
/** The folders of the uploads bucket: one per kind of picture (an article's images in one per article), each name as the file will be on the site. */
export type UploadFolder = 'covers' | 'avatars' | `posts/${string}`;
/** An article image's limit, the same 500 KB, what it aims for, and its longest side (a little over twice the reading column). */
export const maxPostImageBytes = 512000;
const postImageTarget = 300 * 1024;
export const postImageSide = 1600;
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
export type Encoded = { bytes: Uint8Array; type: 'image/webp' | 'image/jpeg' | 'image/gif'; extension: 'webp' | 'jpg' | 'gif'; width: number; height: number };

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

/**
 * The crop as an avatar: exactly 400 pixels square (a smaller crop is enlarged), on white, since a JPEG has no
 * transparency and the page's WebP must show the same picture as the social card's JPEG. Always a JPEG (at 0.85), and a
 * WebP (at 0.82) where the browser encodes WebP; Safari's canvas answers a WebP request with a PNG, and then the page
 * uses the JPEG too. The quality comes down until each file is 100 KB or less; the first file within 500 KB is kept
 * otherwise, and a picture that will not go within 500 KB is refused.
 */
export async function encodeAvatar(image: CanvasImageSource, crop: Crop): Promise<{ jpg: Encoded; webp: Encoded | null }> {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas');
  canvas.width = canvas.height = avatarSide;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, avatarSide, avatarSide);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, avatarSide, avatarSide);
  async function smallest(type: 'image/jpeg' | 'image/webp', quality: number): Promise<Encoded | null> {
    let fallback: Encoded | null = null;
    for (const step of [0, 0.08, 0.16, 0.24, 0.32]) {
      const blob = await toBlob(canvas, type, quality - step);
      if (!blob) throw new Error('encode');
      if (blob.type !== type) return null;
      const encoded: Encoded = {
        bytes: new Uint8Array(await blob.arrayBuffer()), width: avatarSide, height: avatarSide,
        ...(type === 'image/webp' ? { type, extension: 'webp' } as const : { type, extension: 'jpg' } as const),
      };
      if (encoded.bytes.length <= avatarTarget) return encoded;
      if (encoded.bytes.length <= maxAvatarBytes) fallback ??= encoded;
    }
    if (!fallback) throw new Error('too_large');
    return fallback;
  }
  const jpg = await smallest('image/jpeg', 0.85);
  if (!jpg) throw new Error('encode');
  return { jpg, webp: await smallest('image/webp', 0.82) };
}

/**
 * A picture for an article: not cropped, its longest side brought within 1600 pixels, WebP at 0.82 where the browser
 * encodes WebP and JPEG at 0.85 (on white) where it does not; the quality, then the size, comes down until the file is
 * 300 KB or less, and the first within 500 KB is kept otherwise. A GIF is kept as it is, so it keeps moving, if it is
 * whole and 500 KB at most; re-encoding would lose its animation. SVG is refused (decodeImage).
 */
export async function encodePostImage(file: Blob): Promise<Encoded> {
  if (file.type === 'image/gif' || /\.gif$/i.test((file as File).name ?? '')) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const header = String.fromCharCode(...bytes.subarray(0, 6));
    if (/^GIF8[79]a$/.test(header) && bytes[bytes.length - 1] === 0x3b && bytes.length > 13) {
      if (bytes.length > maxPostImageBytes) throw new Error('too_large');
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { bytes, type: 'image/gif', extension: 'gif', width: view.getUint16(6, true), height: view.getUint16(8, true) };
    }
  }
  const image = await decodeImage(file);
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas');
  const longest = Math.max(image.naturalWidth, image.naturalHeight);
  let webp: boolean | null = null;
  let fallback: Encoded | null = null;
  for (const side of [postImageSide, 1200, 900].filter((size, index) => index === 0 || size < longest)) {
    const scale = Math.min(1, side / longest);
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.width = width;
    canvas.height = height;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    for (const step of [0, 0.08, 0.16, 0.24]) {
      let blob: Blob | null = null;
      if (webp !== false) {
        context.clearRect(0, 0, width, height);
        context.drawImage(image, 0, 0, width, height);
        blob = await toBlob(canvas, 'image/webp', 0.82 - step);
        webp = blob?.type === 'image/webp';
      }
      if (!webp) {
        // A JPEG has no transparency: what was transparent shows white, as on the page's paper it would show the paper.
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
        context.drawImage(image, 0, 0, width, height);
        blob = await toBlob(canvas, 'image/jpeg', 0.85 - step);
      }
      if (!blob) throw new Error('encode');
      const encoded: Encoded = {
        bytes: new Uint8Array(await blob.arrayBuffer()), width, height,
        ...(webp ? { type: 'image/webp', extension: 'webp' } as const : { type: 'image/jpeg', extension: 'jpg' } as const),
      };
      if (encoded.bytes.length <= postImageTarget) return encoded;
      if (encoded.bytes.length <= maxPostImageBytes) fallback ??= encoded;
    }
    if (fallback) return fallback;
  }
  throw new Error('too_large');
}

/** The name an article image gets on the site and in the bucket: the start of its SHA-256, its type. */
export async function postImageName(image: Encoded) {
  return `${(await sha256Hex(image.bytes)).slice(0, 12)}.${image.extension}`;
}

/** The name a cover gets on the site and in the bucket: its video, the start of its SHA-256, its type. */
export async function coverName(youtube: string, cover: Encoded) {
  return `${youtube}-${(await sha256Hex(cover.bytes)).slice(0, 12)}.${cover.extension}`;
}

/** The name an avatar file gets on the site and in the bucket: the start of its SHA-256, its type. */
export async function avatarFileName(avatar: Encoded) {
  return `avatar-${(await sha256Hex(avatar.bytes)).slice(0, 12)}.${avatar.extension}`;
}

/**
 * Puts a picture in the private uploads bucket as <folder>/<name>. The same name always holds the same bytes, so one
 * already there is as good as uploaded.
 */
export async function uploadImage(client: SupabaseClient, folder: UploadFolder, name: string, image: Encoded) {
  const { error } = await client.storage.from(bucket).upload(`${folder}/${name}`, image.bytes, { contentType: image.type, upsert: false, cacheControl: '3600' });
  if (error && (error as { statusCode?: string }).statusCode !== '409' && !/already exists/i.test(error.message)) throw error;
}

/** Puts a cover in the uploads bucket and gives back the path the video will name, /images/videos/<name>. */
export async function uploadCover(client: SupabaseClient, youtube: string, cover: Encoded) {
  const name = await coverName(youtube, cover);
  await uploadImage(client, 'covers', name, cover);
  return `/images/videos/${name}`;
}

/** A picture waiting in the bucket (covers/<name> or avatars/<name>), as a data: address for a preview; null when it is not there. */
export async function previewUpload(client: SupabaseClient, path: string): Promise<string | null> {
  try {
    const { data, error } = await client.storage.from(bucket).download(path);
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

/** Takes pictures out of the bucket (covers/<name>, avatars/<name>) that no draft needs any more; a failure leaves them there, unused and private. */
export async function forgetUploads(client: SupabaseClient, paths: string[]) {
  if (!paths.length) return;
  try {
    await client.storage.from(bucket).remove(paths);
  } catch {}
}

/**
 * Takes out of the bucket every picture that no draft names, kept or recently deleted, once it is an hour old: one
 * left by a draft deleted for good, by a link changed to another video, by an avatar replaced before its draft was
 * saved, or by a publish that could not remove what it put on main. The hour leaves alone a picture just uploaded in
 * another tab, whose draft this page may not have read yet. `named` holds bucket paths: covers/<name>, avatars/<name>.
 * `kept` holds the article folders (posts/<slug>) nothing is taken from: an article's picture stays while it can still
 * be wanted, whether or not the saved text shows it just now.
 */
export async function sweepUploads(client: SupabaseClient, named: ReadonlySet<string>, kept: ReadonlySet<string> = new Set()) {
  const folders: string[] = ['covers', 'avatars'];
  // An article's images wait in a folder of their own, posts/<slug>/, which Storage lists as an entry without an id.
  try {
    const { data } = await client.storage.from(bucket).list('posts', { limit: 1000 });
    for (const entry of data ?? []) if (entry.name && entry.id === null) folders.push(`posts/${entry.name}`);
  } catch {}
  for (const folder of folders) {
    if (kept.has(folder)) continue;
    try {
      const { data, error } = await client.storage.from(bucket).list(folder, { limit: 1000 });
      if (error || !data) continue;
      const stale = data.filter((file) => file.name && file.id !== null && !named.has(`${folder}/${file.name}`) && Date.now() - Date.parse(file.created_at ?? '') > 60 * 60_000);
      if (stale.length) await client.storage.from(bucket).remove(stale.map((file) => `${folder}/${file.name}`));
    } catch {}
  }
}

/**
 * The pictures a newer one replaced leave the bucket only once the draft naming the newer one is saved, and only when
 * nothing needs them any more: no draft names them, recently deleted ones included, and main does not have them. A
 * save that fails or is refused as a conflict leaves the draft in the database naming the old pictures, so they stay;
 * the sweep takes whatever is left once no draft names it. Paths are bucket paths: covers/<name>, avatars/<name>.
 */
export async function retireUploads(client: SupabaseClient, replaced: string[], how: {
  /** Saves the draft and waits until no save is under way. */
  settled: () => Promise<void>;
  /** Whether the draft saved now names the newer picture. */
  saved: () => boolean;
  /** Whether any draft, or the working copy on the screen, still names this picture. */
  named: (path: string) => boolean;
  /** Whether main has this picture. */
  onMain: (path: string) => boolean;
}) {
  const candidates = replaced.filter((path) => path && !how.onMain(path));
  if (!candidates.length) return;
  await how.settled();
  if (!how.saved()) return;
  await forgetUploads(client, candidates.filter((path) => !how.named(path) && !how.onMain(path)));
}

/**
 * The crop box: a picture on a canvas whose shape is the crop's (640×360 for a cover, square for an avatar), dragged
 * with the pointer, moved with the arrow keys (Shift for bigger steps), zoomed with + and − or the slider. The canvas
 * is the frame; the part of the picture inside it is what is kept.
 */
export function startCropper(canvas: HTMLCanvasElement, zoom: HTMLInputElement) {
  const context = canvas.getContext('2d')!;
  let picture: HTMLImageElement | null = null;
  const view = { base: 1, scale: 1, x: 0, y: 0 };
  function draw() {
    if (!picture) return;
    const width = picture.naturalWidth * view.base * view.scale;
    const height = picture.naturalHeight * view.base * view.scale;
    view.x = Math.min(0, Math.max(canvas.width - width, view.x));
    view.y = Math.min(0, Math.max(canvas.height - height, view.y));
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(picture, view.x, view.y, width, height);
  }
  function rect(state = view): Crop {
    const ratio = state.base * state.scale;
    return { x: -state.x / ratio, y: -state.y / ratio, width: canvas.width / ratio, height: canvas.height / ratio };
  }
  function zoomTo(scale: number) {
    const centreX = (canvas.width / 2 - view.x) / view.scale;
    const centreY = (canvas.height / 2 - view.y) / view.scale;
    view.scale = Math.min(4, Math.max(1, scale));
    view.x = canvas.width / 2 - centreX * view.scale;
    view.y = canvas.height / 2 - centreY * view.scale;
    zoom.value = String(view.scale);
    draw();
  }
  let dragging: { x: number; y: number } | null = null;
  canvas.addEventListener('pointerdown', (event) => {
    dragging = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const factor = canvas.width / canvas.getBoundingClientRect().width;
    view.x += (event.clientX - dragging.x) * factor;
    view.y += (event.clientY - dragging.y) * factor;
    dragging = { x: event.clientX, y: event.clientY };
    draw();
  });
  const drop = () => { dragging = null; };
  canvas.addEventListener('pointerup', drop);
  canvas.addEventListener('pointercancel', drop);
  canvas.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 40 : 10;
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[event.key]) {
      view.x += moves[event.key][0];
      view.y += moves[event.key][1];
      draw();
    } else if (event.key === '+' || event.key === '=') zoomTo(view.scale + 0.1);
    else if (event.key === '-' || event.key === '_') zoomTo(view.scale - 0.1);
    else return;
    event.preventDefault();
  });
  zoom.addEventListener('input', () => zoomTo(Number(zoom.value)));
  return {
    /** Puts a picture in the box, filling it, centred, and gives the box the focus. */
    start(image: HTMLImageElement) {
      picture = image;
      view.base = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
      view.scale = 1;
      view.x = (canvas.width - image.naturalWidth * view.base) / 2;
      view.y = (canvas.height - image.naturalHeight * view.base) / 2;
      zoom.value = '1';
      draw();
      canvas.focus({ preventScroll: true });
    },
    /** The part of the picture in the box, in the picture's own pixels. */
    rect: () => rect(),
    /** The crop a picture gets untouched: filling the box, centred. */
    centred(image: HTMLImageElement): Crop {
      const base = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
      return rect({ base, scale: 1, x: (canvas.width - image.naturalWidth * base) / 2, y: (canvas.height - image.naturalHeight * base) / 2 });
    },
    get picture() { return picture; },
    clear() { picture = null; },
  };
}

/** A data: address for encoded bytes, for showing a cover just made. */
export function dataAddress(cover: Encoded) {
  let binary = '';
  for (let index = 0; index < cover.bytes.length; index += 0x8000) binary += String.fromCharCode(...cover.bytes.subarray(index, index + 0x8000));
  return `data:${cover.type};base64,${btoa(binary)}`;
}
