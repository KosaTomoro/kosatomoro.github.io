// What the built site should show, read from the content itself: src/data/*.json and the article files. The
// artifact tests compare the pages with it, so editing content never means editing a test, while a page that
// renders the wrong text, order or count still fails. Not named *.test.mjs, so `node --test` does not run it alone.
// Paths are relative to the working directory: scripts/test-content.mjs runs the same tests on its fixture site.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseDocument } from 'yaml';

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
/** What the home pages show under Built, in order. */
export const works = json('built');
/** What the Now pages show; they are linked from the navigation only once there is something. */
export const now = json('now');
export const hasNow = now.focus.length + now.shelf.length > 0;
/** 2025-06 is written 2025.6 on the page. */
export const monthLabel = (month) => `${month.slice(0, 4)}.${Number(month.slice(5, 7))}`;
export const experience = profile.experience.toSorted((a, b) => b.start.localeCompare(a.start))
  .map((job) => ({ ...job, period: `${monthLabel(job.start)} — ${monthLabel(job.end)}` }));

/** Text as Astro writes it into HTML. */
export const escapeHtml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
/** Midnight of a calendar day in Shanghai, the time the site gives every date. */
export const shanghaiMidnight = (day) => new Date(`${day}T00:00:00+08:00`);

// Articles, read as Astro reads them: the frontmatter up to the first line starting ---, parsed by the yaml package with
// the core schema (Astro's own parser and settings), the defaults the content schema gives (draft true, no tags) and
// tags trimmed as the schema trims them; the body is what follows the closing ---.
function parse(file) {
  const text = readFileSync(file, 'utf8');
  const match = /^(?:\uFEFF?|\s*\n)?---([\s\S]*?\n)---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`${file}: no frontmatter`);
  const data = parseDocument(match[1], { customTags: ['timestamp'], merge: true, schema: 'core' }).toJS() ?? {};
  data.draft ??= true;
  data.tags = (data.tags ?? []).map((tag) => String(tag).trim());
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
/**
 * Lines of an article that render as plain text, for checking that the body reached the page: each line with its block
 * markers (quote, list item, heading) taken off, leaving out lines with anything Markdown or typography would rewrite
 * (syntax characters, character references, quotes, dashes, ellipses) and lines that are only a rule. Compare them with
 * the page's text (tags removed, references decoded, white space collapsed), where code reads as text too.
 */
export function plainLines(body) {
  return body.split(/\r?\n/).filter((line) => !/^(?: {4}|\t)/.test(line))
    .map((line) => {
      let text = line.trim();
      for (let previous = ''; previous !== text;) {
        previous = text;
        text = text.replace(/^>\s?/, '').replace(/^(?:[-+*]|\d{1,9}[.)])\s+/, '').replace(/^#{1,6}\s+/, '').trim();
      }
      return text;
    })
    .filter((line) => line && !/[*_`[\]()#<>|\\~"'&]|--|\.\.\.|^[-=*_\s]+$/.test(line));
}
/** A page's text as a reader sees it: tags removed, character references decoded, white space collapsed. */
export const pageText = (html) => html.replace(/<[^>]*>/g, '')
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16))).replace(/&#(\d+);/g, (_, digits) => String.fromCodePoint(Number(digits)))
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
/** The h2 and h3 headings an article body has, which decide whether the page shows contents (kept for test-content). */
export const hasHeadings = (body) => /^#{2,3}\s/m.test(withoutCode(body));
/** An article page's body: what the prose block holds. */
export const proseOf = (html) => html.slice(html.indexOf('<div class="prose"'), html.lastIndexOf('<div class="article-bottom"'));
/** An article page without the article's own words: the body, the contents' entries, the title, description and tags. */
export function withoutArticle(html, entry, tagNames = []) {
  let out = html.replace(/(<div class="prose"[^>]*>)[\s\S]*(<div class="article-bottom")/, '$1</div>$2')
    .replace(/(<nav aria-label="[^"]*"><ol>)[\s\S]*?(<\/ol><\/nav>)/, '$1$2');
  return withoutWords(out, [entry.data.title, entry.data.description, ...tagNames]);
}
/** Text without the owner's words, written as HTML text and attributes write them, and as JSON writes them. */
export function withoutWords(text, words) {
  return [...words].filter(Boolean).sort((a, b) => b.length - a.length)
    .reduce((out, word) => out.replaceAll(escapeHtml(word), '').replaceAll(word, '').replaceAll(JSON.stringify(word).slice(1, -1), ''), text);
}
/** The English address of a tag on a translated post: its entry in tags.json, or the tag in lower case. */
export const englishTagSlug = (tag) => tagNames[tag]?.slug ?? tag.trim().toLowerCase().replace(/\s+/g, '-');
