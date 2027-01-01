// Draws the sharing cards: one 1200x630 PNG for each home page and each article in each language, which the pages name in
// their og:image. It runs after `astro build` and works from the built pages, so an article published from the console
// gets its card on the same build, and no card is ever committed.
//
// The text is set with one font from a package, Noto Serif SC (SIL Open Font License 1.1), and drawn as outlines:
// HarfBuzz shapes it and sharp only fills paths. No system font is involved, so a card reads the same on macOS and on the
// Linux runner, and nothing is fetched.
//
// Usage: node scripts/build-cards.mjs [dist]
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as hb from 'harfbuzzjs';
import sharp from 'sharp';
import woff2 from 'wawoff2';

export const cardSize = { width: 1200, height: 630 };
const margin = 84;
const horizon = 488;

// The light palette of src/styles/global.css: cream paper, ink, brick red and the avatar's mustard.
const ink = { paper: '#f5f0e6', text: '#221a13', secondary: '#52473a', line: '#94846a', accent: '#a3391d', gold: '#d9aa4e' };

// --- The font ---------------------------------------------------------------------------------------------------------
// The package splits the font into about a hundred files by character, as web pages load it, and its stylesheet says
// which file holds which characters. Only the files a card needs are opened.
const fontFolder = join(dirname(fileURLToPath(import.meta.resolve('@fontsource-variable/noto-serif-sc/package.json'))));
const slices = [...readFileSync(join(fontFolder, 'index.css'), 'utf8').matchAll(/url\(\.\/(files\/[^)]+)\)[^}]*?unicode-range:\s*([^;}]+)/g)]
  .map(([, file, ranges]) => ({
    file,
    ranges: ranges.split(',').map((range) => range.trim().slice(2).split('-').map((code) => Number.parseInt(code, 16))).map(([from, to = from]) => [from, to]),
  }))
  // Latin letters and figures come from the Latin file, which also holds their kerning.
  .sort((a, b) => Number(b.file.includes('-latin-wght')) - Number(a.file.includes('-latin-wght')));
const sliceOf = new Map();
function sliceFor(character) {
  const code = character.codePointAt(0);
  if (!sliceOf.has(code)) sliceOf.set(code, slices.find(({ ranges }) => ranges.some(([from, to]) => code >= from && code <= to)) ?? null);
  return sliceOf.get(code);
}
const unitsPerEm = 1000;
// The decoder answers with a view of its one working memory, which the next call overwrites, so files are unpacked one at
// a time and copied out at once.
let unpacking = Promise.resolve();
const unpack = (file) => (unpacking = unpacking.then(async () => Uint8Array.from(await woff2.decompress(readFileSync(join(fontFolder, file))))));
const fonts = new Map();
async function fontOf(slice, weight) {
  const key = `${slice.file} ${weight}`;
  if (!fonts.has(key)) {
    fonts.set(key, (async () => {
      const font = new hb.Font(new hb.Face(new hb.Blob((await unpack(slice.file)).buffer)));
      font.setScale(unitsPerEm, unitsPerEm);
      font.setVariations([new hb.Variation('wght', weight)]);
      return font;
    })());
  }
  return fonts.get(key);
}

// What stands for a letter the font lacks (a rare character): the geta mark, as printers set for a missing sort. Other
// signs without a shape, such as an emoji, are left out.
const missing = '〓';
/** A text as the font can draw it, with its white space collapsed. */
export const drawable = (text) => [...text.normalize('NFC').replace(/\s+/gu, ' ')]
  .map((character) => character === ' ' || sliceFor(character) ? character : /[\p{L}\p{N}]/u.test(character) ? missing : '')
  .join('').replace(/ {2,}/g, ' ').trim();

/** A line of text as glyph outlines, in font units, with its width. */
async function shape(text, weight) {
  const glyphs = [];
  let x = 0;
  const runs = [];
  for (const character of text) {
    const slice = sliceFor(character);
    if (runs.at(-1)?.slice === slice) runs.at(-1).text += character;
    else runs.push({ slice, text: character });
  }
  for (const run of runs) {
    const font = await fontOf(run.slice, weight);
    const buffer = new hb.Buffer();
    buffer.addText(run.text);
    buffer.guessSegmentProperties();
    hb.shape(font, buffer);
    const positions = buffer.getGlyphPositions();
    // The font's curly quotes are as wide as a Chinese character. With Latin letters (owner’s) they take the room their
    // shape needs.
    const quotes = /[a-z]/i.test(run.text) ? new Set([...'‘’“”'].map((quote) => font.nominalGlyph(quote.codePointAt(0)))) : new Set();
    for (const [index, { codepoint }] of buffer.getGlyphInfos().entries()) {
      let { xAdvance, xOffset, yOffset } = positions[index];
      const extents = quotes.has(codepoint) && font.glyphExtents(codepoint);
      if (extents) [xOffset, xAdvance] = [40 - extents.xBearing, extents.width + 80];
      const path = font.glyphToPath(codepoint);
      if (path) glyphs.push({ path, x: x + xOffset, y: yOffset });
      x += xAdvance;
    }
  }
  return { glyphs, width: x };
}

// --- Breaking a title into lines -----------------------------------------------------------------------------------------
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;
// Never the first or the last character of a line, in Chinese and in English.
const closing = /^[\p{Pe}\p{Pf}，。、；：？！…—～·,.;:?!%’”-]/u;
const opening = /[\p{Ps}\p{Pi}‘“]$/u;
/** The pieces of a title a line may end after: English words, and Chinese words with their punctuation. */
export function pieces(text) {
  const out = [];
  let spaced = true;
  for (const { segment } of new Intl.Segmenter('zh', { granularity: 'word' }).segment(text)) {
    if (!segment.trim()) { spaced = true; if (out.length) out.at(-1).space = true; continue; }
    const before = out.at(-1)?.text ?? '';
    const split = spaced || ((cjk.test(before.at(-1)) || cjk.test(segment[0])) && !closing.test(segment) && !opening.test(before)) || /[-/—]$/.test(before);
    if (split || !out.length) out.push({ text: segment, space: false });
    else out.at(-1).text += segment;
    spaced = false;
  }
  return out;
}

// The sizes a title may take, largest first, with the most lines at each. Past the last one it is cut with an ellipsis.
const sizes = [[84, 2], [72, 3], [62, 3], [54, 4], [48, 4]];
const leading = (size) => size * 1.34;
/** Where the lines of a title stand: centred between the site's name and the horizon, by the height of the letters. */
const baselines = (size, count) => Array.from({ length: count }, (_, index) => Math.round(300 + size * 0.36 + (index - (count - 1) / 2) * leading(size)));
/** How long a line may be there: as wide as the card, or short of the sun and its rays. */
const room = (baseline) => baseline < 352 ? cardSize.width - 2 * margin : baseline < 384 ? 880 : 800;

/** A title as lines of text, with the size to set them at: even in length, and broken where the sentence pauses if it can be. */
async function fit(title) {
  const space = (await shape(' ', 600)).width;
  const units = [];
  for (const piece of pieces(title)) {
    const measured = (await shape(piece.text, 600)).width;
    // A piece longer than a line (an address, a run of letters) may break anywhere.
    if (measured * sizes.at(-1)[0] / unitsPerEm <= 800) units.push({ ...piece, width: measured });
    else {
      const characters = [...piece.text];
      for (const [index, character] of characters.entries()) units.push({ text: character, space: piece.space && index === characters.length - 1, width: (await shape(character, 600)).width });
    }
  }
  const text = (from, to) => units.slice(from, to).map((unit) => unit.text + (unit.space ? ' ' : '')).join('').trim();
  const total = units.reduce((sum, unit) => sum + unit.width + (unit.space ? space : 0), 0);
  // Of every way to fill `count` lines at this size, the one whose lines are closest in length. Ending a line at a pause
  // counts for it; ending one on a word that leans on the next (在, 与, the…), or starting one with a word that leans on
  // the last (的, 里…), counts against it.
  const lay = (size, count) => {
    const even = total / count;
    const limits = baselines(size, count).map((baseline) => room(baseline) * unitsPerEm / size);
    const best = Array.from({ length: count + 1 }, () => []);
    best[0][0] = { cost: 0, ends: [] };
    for (let line = 1; line <= count; line++) {
      for (let to = line; to <= units.length; to++) {
        let taken = -space;
        for (let from = to - 1; from >= line - 1; from--) {
          taken += units[from].width + (units[from].space || from === to - 1 ? space : 0);
          if (taken > limits[line - 1]) break;
          const before = best[line - 1][from];
          if (!before) continue;
          const last = units[to - 1].text;
          const turn = to === units.length ? 0 : /[，。；：？！,;:?!—]$/u.test(last) ? -0.16 : /^(?:[在和与从到把被对为用让给向及或是以]|an?|the|of|to|in|on|for|and|or|with|from|by)$/iu.test(last) ? 0.08 : 0;
          const stranded = from && /^(?:[的了着过里上中下们之等地得吗呢吧])/u.test(units[from].text) ? 0.1 : 0;
          const cost = before.cost + stranded + ((taken - even) / even) ** 2 + turn;
          if (!best[line][to] || cost < best[line][to].cost) best[line][to] = { cost, ends: [...before.ends, to] };
        }
      }
    }
    return best[count][units.length];
  };
  let chosen;
  for (const [size, most] of sizes) {
    for (let count = 1; count <= most; count++) {
      const laid = lay(size, count);
      if (!laid) continue;
      const cost = laid.cost + (1 - size / sizes[0][0]) / 2;
      if (!chosen || cost < chosen.cost) chosen = { cost, size, lines: laid.ends.map((to, index) => text(laid.ends[index - 1] ?? 0, to)) };
      break;
    }
  }
  if (chosen) return chosen;
  const [size, most] = sizes.at(-1);
  const limits = baselines(size, most).map((baseline) => room(baseline) * unitsPerEm / size);
  const ellipsis = (await shape('…', 600)).width;
  const lines = [];
  for (let from = 0, line = 0; line < most; line++) {
    let to = from;
    for (let taken = line === most - 1 ? ellipsis : 0; to < units.length && taken + units[to].width <= limits[line]; to++) taken += units[to].width + (units[to].space ? space : 0);
    lines.push(text(from, to));
    from = to;
  }
  lines.push(`${lines.pop().replace(/[\p{P}\s]+$/u, '')}…`);
  return { size, lines };
}

// --- The card ---------------------------------------------------------------------------------------------------------
/** One line of text as SVG paths: `x` is its left edge, or its right edge with `end`. */
async function line(text, { x, y, size, weight = 400, fill = ink.text, end = false }) {
  const { glyphs, width } = await shape(drawable(text), weight);
  const scale = size / unitsPerEm;
  const left = end ? x - width * scale : x;
  return { width: width * scale, svg: `<g fill="${fill}" transform="translate(${left.toFixed(2)} ${y}) scale(${scale} ${-scale})">${glyphs.map((glyph) => `<path transform="translate(${glyph.x} ${glyph.y})" d="${glyph.path}"/>`).join('')}</g>` };
}
// The site's mark set large, in two inks: the sun in mustard coming up over the rule that runs across the card.
const sunrise = (() => {
  const [x, radius] = [1014, 66];
  const ray = (degrees) => {
    const [cos, sin] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
    return `M${(x + cos * (radius + 20)).toFixed(1)} ${(horizon - sin * (radius + 20)).toFixed(1)}L${(x + cos * (radius + 42)).toFixed(1)} ${(horizon - sin * (radius + 42)).toFixed(1)}`;
  };
  return `<path fill="${ink.gold}" d="M${x - radius} ${horizon}a${radius} ${radius} 0 0 1 ${2 * radius} 0Z"/>`
    + `<path fill="none" stroke="${ink.gold}" stroke-width="7" stroke-linecap="round" d="${[22, 56, 90, 124, 158].map(ray).join('')}"/>`
    + `<path fill="none" stroke="${ink.text}" stroke-width="2.5" d="M${margin} ${horizon}H${cardSize.width - margin}"/>`;
})();
// The light half of public/brand-mark.svg, as the site's header shows it.
const mark = (size) => sharp(Buffer.from(readFileSync(resolve('public/brand-mark.svg'), 'utf8').replace('width="136" height="64" viewBox="0 0 136 64"', `width="${size}" height="${size}" viewBox="0 0 64 64"`))).png().toBuffer();

async function draw(parts, overlays = []) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cardSize.width}" height="${cardSize.height}"><rect width="100%" height="100%" fill="${ink.paper}"/>${sunrise}${parts.map((part) => part.svg).join('')}</svg>`;
  return sharp(Buffer.from(svg)).composite(overlays).flatten({ background: ink.paper }).png({ palette: true, colours: 128, dither: 0, effort: 7 }).toBuffer();
}

const footer = (address) => line(address, { x: cardSize.width - margin, y: 552, size: 30, fill: ink.secondary, end: true });

/** An article's card: the site's name, the title, then the category and the reading time under the horizon. */
export async function articleCard({ site, address, title, category, reading }) {
  const { size, lines } = await fit(drawable(title) || site);
  const places = baselines(size, lines.length);
  const label = await line(category, { x: margin, y: 552, size: 30, weight: 600, fill: ink.accent });
  return draw([
    await line(site, { x: margin + 62, y: 112, size: 33, weight: 600 }),
    ...await Promise.all(lines.map((text, index) => line(text, { x: margin, y: places[index], size, weight: 600 }))),
    label,
    await line('·', { x: margin + label.width + 14, y: 552, size: 30, fill: ink.secondary }),
    await line(reading, { x: margin + label.width + 36, y: 552, size: 30, fill: ink.secondary }),
    await footer(address),
  ], [{ input: await mark(46), left: margin, top: 78 }]);
}

/** A home page's card: the name as the page sets it, with the line that follows it in the title. */
export async function homeCard({ site, address, tagline, line: personal }) {
  // The personal line may be up to 60 letters long; it gets smaller rather than reach the sun.
  const size = Math.min(38, 790 / ((await shape(drawable(personal), 400)).width / unitsPerEm));
  const [first, ...rest] = site.split(' ');
  return draw([
    await line(first, { x: margin - 4, y: 204, size: 150, weight: 500 }),
    await line(rest.join(' '), { x: margin - 4, y: 350, size: 150, weight: 500, fill: ink.accent }),
    await line(personal, { x: margin, y: 430, size, fill: ink.text }),
    await line(tagline, { x: margin, y: 552, size: 30, weight: 600, fill: ink.accent }),
    await footer(address),
  ]);
}

// --- The build --------------------------------------------------------------------------------------------------------
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);

/** What the built pages ask for: each card's path in dist, with the words on it. */
export function wanted(dist) {
  const profile = JSON.parse(readFileSync(resolve('src/data/profile.json'), 'utf8'));
  const cards = new Map();
  for (const file of walk(dist).filter((name) => name.endsWith('.html'))) {
    const html = readFileSync(file, 'utf8');
    const path = html.match(/<meta property="og:image" content="https?:\/\/[^/"]+(\/og\/[^"]+\.png)">/)?.[1];
    // The root repeats the English home, and its card.
    if (!path || cards.has(path)) continue;
    // The page's structured data holds an article's title, category and reading time, in the page's language.
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]*)<\/script>/)[1]);
    const chinese = /<html lang="zh/.test(html);
    if (data['@type'] === 'BlogPosting') {
      const minutes = data.timeRequired.match(/\d+/)[0];
      const shared = { site: data.author.name, address: new URL(data.url).host };
      cards.set(path, () => articleCard({ ...shared, title: data.headline, category: data.articleSection, reading: chinese ? `约 ${minutes} 分钟` : `${minutes} min read` }));
    } else {
      const [website] = data['@graph'];
      const locale = chinese ? 'zh' : 'en';
      const shared = { site: website.name, address: new URL(website.url).host };
      cards.set(path, () => homeCard({ ...shared, tagline: profile.tagline[locale], line: profile.personalLine[locale] }));
    }
  }
  return cards;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = resolve(process.argv[2] ?? 'dist');
  const started = Date.now();
  const cards = wanted(dist);
  let bytes = 0;
  await Promise.all([...cards].map(async ([path, make]) => {
    const png = await make();
    const file = join(dist, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, png);
    bytes += png.length;
  }));
  console.log(`Drew ${cards.size} sharing cards (${Math.round(bytes / 1024)} KB) in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
}
