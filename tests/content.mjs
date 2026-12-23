// What the built site should show, read from the content itself: src/data/*.json and the article files. The
// artifact tests compare the pages with it, so editing content never means editing a test, while a page that
// renders the wrong text, order or count still fails. Not named *.test.mjs, so `node --test` does not run it alone.
// Paths are relative to the working directory: scripts/test-content.mjs runs the same tests on its fixture site.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve('.');
const json = (name) => JSON.parse(readFileSync(join(root, 'src/data', `${name}.json`), 'utf8'));
const shown = (entries) => entries.filter((entry) => !entry.hidden);
const all = { videos: json('videos'), curiosities: json('curiosities'), list100: json('list100') };

/** Entries marked hidden: none of their text may reach the built site. */
export const hidden = {
  videos: all.videos.filter((entry) => entry.hidden),
  curiosities: all.curiosities.filter((entry) => entry.hidden),
  list100: all.list100.filter((entry) => entry.hidden),
};
// The orders the pages promise: videos and facts newest first (facts on one day by id, highest first), goals done,
// then doing, then todo, each in ID order. Array.prototype.toSorted is stable, as the site's own sort is.
export const videos = shown(all.videos).toSorted((a, b) => b.date.localeCompare(a.date));
export const curiosities = shown(all.curiosities).toSorted((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
const rank = { done: 0, doing: 1, todo: 2 };
export const lifeList = shown(all.list100).toSorted((a, b) => rank[a.status] - rank[b.status] || a.id - b.id);

export const profile = json('profile');
export const tagNames = json('tags');
/** 2025-06 is written 2025.6 on the page. */
export const monthLabel = (month) => `${month.slice(0, 4)}.${Number(month.slice(5, 7))}`;
export const experience = profile.experience.toSorted((a, b) => b.start.localeCompare(a.start))
  .map((job) => ({ ...job, period: `${monthLabel(job.start)} — ${monthLabel(job.end)}` }));

/** Text as Astro writes it into HTML. */
export const escapeHtml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
/** Midnight of a calendar day in Shanghai, the time the site gives every date. */
export const shanghaiMidnight = (day) => new Date(`${day}T00:00:00+08:00`);

// Articles. The frontmatter here is simple YAML: scalars, quoted or not, and lists written [a, b] or as - items.
function parse(file) {
  const text = readFileSync(file, 'utf8');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) throw new Error(`${file}: no frontmatter`);
  const data = {};
  let list;
  const scalar = (value) => {
    const trimmed = value.trim();
    if (/^(["']).*\1$/.test(trimmed)) return trimmed.slice(1, -1);
    if (trimmed === 'true' || trimmed === 'false') return trimmed === 'true';
    return trimmed;
  };
  for (const line of match[1].split(/\r?\n/)) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && list) { list.push(scalar(item[1])); continue; }
    const pair = line.match(/^([\w-]+):\s*(.*)$/);
    if (!pair) continue;
    const [, key, value] = pair;
    if (value === '') { data[key] = list = []; continue; }
    list = undefined;
    data[key] = value.startsWith('[') ? value.slice(1, -1).split(',').map(scalar).filter((tag) => tag !== '') : scalar(value);
  }
  return { data, body: match[2] };
}
const read = (folder) => {
  const dir = join(root, 'src/content', folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith('.md')).map((name) => ({ slug: name.slice(0, -3), ...parse(join(dir, name)) }));
};
/** Published Chinese articles, in the order of the lists: newest first, then by slug. A missing draft means a draft. */
export const posts = read('blog').filter(({ data }) => data.draft === false)
  .toSorted((a, b) => b.data.date.localeCompare(a.data.date) || a.slug.localeCompare(b.slug));
const published = new Map(posts.map((post) => [post.slug, post]));
/** Published translations of published articles, with the date, tags and updated date of their source. */
export const translations = read('en').filter(({ slug, data }) => data.draft === false && published.has(slug))
  .map((entry) => ({ ...entry, source: published.get(entry.slug) }))
  .toSorted((a, b) => b.source.data.date.localeCompare(a.source.data.date) || a.slug.localeCompare(b.slug));

// Fenced code, which the page shows as highlighted tokens rather than as lines of text. A fence closes on a run of
// the same character at least as long as the one that opened it, as in src/lib/posts.ts.
const withoutCode = (body) => body.replace(/^[ \t]*((`|~)\2{2,})[^\n]*\n[\s\S]*?^[ \t]*\1\2*[ \t]*$/gm, '');
/** Lines of an article that render as plain text, for checking that the body reached the page. */
export function plainLines(body) {
  return withoutCode(body).split(/\r?\n/).filter((line) => !/^(?: {4}|\t)/.test(line)).map((line) => line.replace(/^>\s?/, '').trim())
    // Skip anything Markdown or typography would rewrite: syntax characters, quotes, dashes and ellipses.
    .filter((line) => line && !/[*_`[\]()#<>|\\~"']|--|\.\.\.|^\d+\.\s|^-\s/.test(line));
}
/** The h2 and h3 headings an article body has, which decide whether the page shows contents. */
export const hasHeadings = (body) => /^#{2,3}\s/m.test(withoutCode(body));
/** The English address of a tag on a translated post: its entry in tags.json, or the tag in lower case. */
export const englishTagSlug = (tag) => tagNames[tag]?.slug ?? tag.trim().toLowerCase().replace(/\s+/g, '-');
