// Post images live in public/ (see AGENTS.md), outside Astro's image pipeline. After the build, this gives
// every root-relative <img> without a size its real width and height, so the text does not jump while it
// loads, and lets the browser load it lazily. A missing or oversized file stops the build.
// Usage: node scripts/size-images.mjs [dist directory, default ./dist]
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const dist = resolve(process.argv[2] ?? 'dist');
const maxBytes = 500 * 1024;

/** Reads width and height from the header of a PNG, GIF, WebP or JPEG file; null for anything else. */
export function imageSize(buffer) {
  if (buffer.length > 24 && buffer.readUInt32BE(0) === 0x89504e47) return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  if (buffer.toString('ascii', 0, 3) === 'GIF') return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  if (buffer.length > 30 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buffer.toString('ascii', 12, 16);
    if (chunk === 'VP8 ') return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') { const bits = buffer.readUInt32LE(21); return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }; }
    if (chunk === 'VP8X') return { width: buffer.readUIntLE(24, 3) + 1, height: buffer.readUIntLE(27, 3) + 1 };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    // Walk the JPEG segments to the first start-of-frame marker, which holds the size.
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset++; continue; }
      const marker = buffer[offset + 1];
      if (marker === 0xff) { offset++; continue; }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { offset += 2; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
      }
      offset += 2 + buffer.readUInt16BE(offset + 2);
    }
  }
  return null;
}

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
let sized = 0;
for (const page of walk(dist).filter((file) => file.endsWith('.html'))) {
  const html = readFileSync(page, 'utf8');
  const updated = html.replace(/<img\b([^>]*?)\s*\/?>/g, (tag, attributes) => {
    const src = attributes.match(/\ssrc="([^"]+)"/)?.[1] ?? '';
    if (!src.startsWith('/') || src.startsWith('//') || /\swidth="/.test(attributes)) return tag;
    const file = join(dist, decodeURI(src.split(/[?#]/)[0]));
    const where = relative(dist, page);
    let bytes;
    try { bytes = statSync(file).size; } catch { throw new Error(`${where}: the image ${src} does not exist. Post images belong under public/.`); }
    if (bytes > maxBytes) throw new Error(`${where}: the image ${src} is ${Math.round(bytes / 1024)} KB; compress it below ${maxBytes / 1024} KB.`);
    const size = imageSize(readFileSync(file));
    let extra = size ? ` width="${size.width}" height="${size.height}"` : '';
    if (!/\sloading="/.test(attributes)) extra += ' loading="lazy"';
    if (!/\sdecoding="/.test(attributes)) extra += ' decoding="async"';
    sized++;
    return `<img${attributes}${extra}>`;
  });
  if (updated !== html) writeFileSync(page, updated);
}
console.log(`Sized ${sized} post image${sized === 1 ? '' : 's'}.`);
