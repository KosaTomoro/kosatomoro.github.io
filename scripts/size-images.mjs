// Post images live in public/ (see AGENTS.md), outside Astro's image pipeline. After the build, this gives
// every root-relative <img> without a size its real width and height, so the text does not jump while it
// loads, and lets the browser load it lazily. A missing or oversized file stops the build, and so does a video
// cover (src/data/videos.json) that is not 16:9.
// Usage: node scripts/size-images.mjs [dist directory, default ./dist]
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { imageSize } from './image-size.mjs';

const dist = resolve(process.argv[2] ?? 'dist');
const maxBytes = 500 * 1024;

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
let sized = 0;
for (const page of walk(dist).filter((file) => file.endsWith('.html'))) {
  const html = readFileSync(page, 'utf8');
  const updated = html.replace(/<img\b((?:[^>"']|"[^"]*"|'[^']*')*?)\s*\/?>/g, (tag, attributes) => {
    const src = attributes.match(/\ssrc="([^"]+)"/)?.[1] ?? '';
    if (!src.startsWith('/') || src.startsWith('//') || /\swidth="/.test(attributes)) return tag;
    const file = join(dist, decodeURI(src.split(/[?#]/)[0]));
    const where = relative(dist, page);
    let bytes;
    try { bytes = statSync(file).size; } catch { throw new Error(`${where}: the image ${src} does not exist. Post images belong under public/.`); }
    if (bytes > maxBytes) throw new Error(`${where}: the image ${src} is ${Math.round(bytes / 1024)} KB; compress it below ${maxBytes / 1024} KB.`);
    const size = imageSize(readFileSync(file));
    if (!size) throw new Error(`${where}: cannot read the size of ${src}. Use PNG, JPEG, GIF, WebP, AVIF, or an SVG with width and height or a viewBox.`);
    if (src.startsWith('/images/videos/') && Math.abs(size.width / size.height - 16 / 9) > 0.01) {
      throw new Error(`${where}: the video cover ${src} is ${size.width}×${size.height}; covers are 16:9, such as 1280×720.`);
    }
    let extra = ` width="${size.width}" height="${size.height}"`;
    if (!/\sloading="/.test(attributes)) extra += ' loading="lazy"';
    if (!/\sdecoding="/.test(attributes)) extra += ' decoding="async"';
    sized++;
    return `<img${attributes}${extra}>`;
  });
  if (updated !== html) writeFileSync(page, updated);
}
console.log(`Sized ${sized} post image${sized === 1 ? '' : 's'}.`);
