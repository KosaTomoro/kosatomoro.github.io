// Reads an image's pixel size from its file header, without decoding it or adding a dependency.
/** Reads width and height from a PNG, GIF, WebP, JPEG, AVIF or SVG file; null for anything else. */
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
  if (buffer.length > 16 && buffer.toString('ascii', 4, 8) === 'ftyp' && /^avi[fs]/.test(buffer.toString('ascii', 8, 12))) {
    // AVIF: the first image spatial extent ('ispe') box holds the size after its version and flags.
    const at = buffer.indexOf('ispe');
    if (at > 0 && at + 16 <= buffer.length) return { width: buffer.readUInt32BE(at + 8), height: buffer.readUInt32BE(at + 12) };
  }
  const svg = buffer.toString('utf8', 0, Math.min(buffer.length, 65536)).match(/<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/)?.[0];
  if (svg) {
    // SVG: plain or pixel width and height on the root element, otherwise its viewBox.
    const attribute = (name) => svg.match(new RegExp(`\\s${name}=["']([^"']*)["']`))?.[1];
    const pixels = (value) => value && /^\s*\d+(?:\.\d+)?(?:px)?\s*$/.test(value) ? Math.round(parseFloat(value)) : 0;
    const width = pixels(attribute('width')), height = pixels(attribute('height'));
    if (width && height) return { width, height };
    const box = attribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
    if (box?.length === 4 && box[2] > 0 && box[3] > 0) return { width: Math.round(box[2]), height: Math.round(box[3]) };
  }
  return null;
}
