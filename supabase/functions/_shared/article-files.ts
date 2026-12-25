// A copy of src/lib/article-files.ts, made by scripts/sync-function-rules.mjs. Edit the original and run npm run sync:function-rules.
// Articles as files: src/content/blog/<slug>.md (Chinese) and src/content/en/<slug>.md (its English version), each
// frontmatter between --- lines and a Markdown body. The owner's console edits them and the publish function checks
// and writes them with this module, so both read a file the way Astro's build does (YAML's core schema, dates kept as
// quoted text, the body after the closing ---), refuse what the build would refuse, and change a file only where a
// field changed: a file opened and saved without a change stays the same byte for byte, and editing one field rewrites
// that field's lines only. The frontmatter it reads is the YAML articles use (scalars, quoted or not, and lists written
// [a, b] or as - items); anything else is refused, so a file it accepts never reads differently in the build. Like
// content-schema.ts it imports only modules with no imports of their own, by their .ts names, so the console
// (src/lib/console-rules/) and the publish function (supabase/functions/_shared/) use copies (npm run sync:function-rules).
import { charCount, checkTagName, isPostSlug, limits, type TagName } from './content-schema.ts';
import { isCalendarDate } from './dates.ts';
import { categories } from './categories.ts';
import { imageAllowed, linkProblem, renderMarkdown, type MarkdownProblem, type Rendered } from './article-markdown.ts';

export type Language = 'zh' | 'en';
/** An article as a draft holds it: both files whole (null: no such file) and English names for new tags. */
export type Article = { slug: string; zh: string | null; en: string | null; tags?: Record<string, TagName> };
export type ZhFields = { title: string; description: string; date: string; updated: string | null; category: string; tags: string[]; draft: boolean };
export type EnFields = { title: string; description: string; draft: boolean };
type Value = string | boolean | number | null | Date | string[] | undefined;
type Style = 'plain' | 'double' | 'single' | 'flow' | 'block' | 'empty';
type Field = { key: string; start: number; end: number; value: Value; style: Style; indent?: string };
export type ParsedFile = {
  /** The frontmatter's lines, between the two --- lines. */
  front: string[];
  fields: Map<string, Field>;
  /** Everything after the closing ---'s line break, as Astro's body minus that first line break. */
  body: string;
  /** Whether the closing --- ends with a line break (a file can end right after it). */
  closed: boolean;
};
export type FileProblem = { language: Language; line: number; code: string; message: string };

export const categoryNames: readonly string[] = categories.map((category) => category.name);
const zhKeys = ['title', 'description', 'date', 'updated', 'category', 'tags', 'draft'];
const enKeys = ['title', 'description', 'draft'];

// --- YAML scalars, as the build's parser (the yaml package, core schema, timestamps on) reads them ------------------
const nullPlain = /^(?:~|null|Null|NULL)$/;
const boolPlain = /^(?:true|True|TRUE|false|False|FALSE)$/;
const numberPlain = /^(?:[-+]?[0-9]+|0o[0-7]+|0x[0-9a-fA-F]+|[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;
const timestampPlain = /^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?:(?:[Tt]|[ \t]+)[0-9]{1,2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]*)?(?:[ \t]*(?:Z|[-+][0-9]{1,2}(?::[0-9]{2})?))?)?$/;
/** Characters that may not start a plain scalar, and line separators YAML treats as breaks. */
const plainStart = /^[-?:,[\]{}#&*!|>'"%@`\s]/;
const controls = /[\u0000-\u0008\u000a-\u001f\u007f\u0085\u2028\u2029\ufeff]/;

/** A plain scalar's value as the core schema resolves it. */
function resolvePlain(text: string): Value {
  if (nullPlain.test(text)) return null;
  if (boolPlain.test(text)) return /^t/i.test(text);
  if (numberPlain.test(text)) return 0;
  if (timestampPlain.test(text)) return new Date(0);
  return text;
}
/** Whether a single-line plain scalar is one this module reads as YAML does: no indicator first, no `: ` or ` #`. */
function plainOk(text: string, flow: boolean) {
  if (!text || text !== text.trim() || plainStart.test(text) || controls.test(text) || text.includes('\t')) return false;
  if (/: |:$| #/.test(text)) return false;
  if (flow && /[,[\]{}]/.test(text)) return false;
  return true;
}
const doubleEscapes: Record<string, string> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\',
  N: '\u0085', _: '\u00a0', L: '\u2028', P: '\u2029',
};
/** A double-quoted scalar's text, or null when it is not one this module reads (one line, known escapes). */
function readDouble(raw: string): string | null {
  if (!raw.startsWith('"')) return null;
  let out = '';
  for (let index = 1; index < raw.length; index += 1) {
    const char = raw[index];
    if (char === '"') return raw.slice(index + 1).trim() === '' ? out : null;
    if (char === '\\') {
      const next = raw[index + 1];
      const hex = next === 'x' ? 2 : next === 'u' ? 4 : next === 'U' ? 8 : 0;
      if (hex) {
        const digits = raw.slice(index + 2, index + 2 + hex);
        if (!new RegExp(`^[0-9a-fA-F]{${hex}}$`).test(digits)) return null;
        const code = Number.parseInt(digits, 16);
        if (code > 0x10ffff) return null;
        out += String.fromCodePoint(code);
        index += 1 + hex;
        continue;
      }
      if (next === undefined || !(next in doubleEscapes)) return null;
      out += doubleEscapes[next];
      index += 1;
      continue;
    }
    out += char;
  }
  return null;
}
/** A single-quoted scalar's text ('' is a quote), or null when it is not one. */
function readSingle(raw: string): string | null {
  if (!raw.startsWith("'")) return null;
  let out = '';
  for (let index = 1; index < raw.length; index += 1) {
    if (raw[index] === "'") {
      if (raw[index + 1] === "'") {
        out += "'";
        index += 1;
        continue;
      }
      return raw.slice(index + 1).trim() === '' ? out : null;
    }
    out += raw[index];
  }
  return null;
}
/** A scalar on one line: its value and how it was written; null when this module cannot read it safely. */
function readScalar(raw: string, flow = false): { value: Value; style: Style } | null {
  const text = raw.trim();
  if (text.startsWith('"')) {
    const value = readDouble(text);
    return value === null ? null : { value, style: 'double' };
  }
  if (text.startsWith("'")) {
    const value = readSingle(text);
    return value === null ? null : { value, style: 'single' };
  }
  if (!plainOk(text, flow)) return null;
  return { value: resolvePlain(text), style: 'plain' };
}
/** A flow sequence on one line, [a, "b"], as its items; null when this module cannot read it safely. */
function readFlow(raw: string): string[] | null | 'not' {
  const text = raw.trim();
  if (!text.startsWith('[')) return 'not';
  if (!text.endsWith(']')) return null;
  const inner = text.slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let current = '';
  let quote = '';
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (quote) {
      current += char;
      if (quote === '"' && char === '\\') { current += inner[index + 1] ?? ''; index += 1; continue; }
      if (char === quote) {
        if (quote === "'" && inner[index + 1] === "'") { current += "'"; index += 1; continue; }
        quote = '';
      }
      continue;
    }
    if (char === '"' || char === "'") { quote = char; current += char; continue; }
    if (char === ',') { items.push(current); current = ''; continue; }
    current += char;
  }
  if (quote) return null;
  items.push(current);
  // A trailing comma ([a, b,]) leaves an empty last item, which YAML allows.
  if (items.length > 1 && !items.at(-1)!.trim()) items.pop();
  const values: string[] = [];
  for (const item of items) {
    const scalar = readScalar(item, true);
    if (!scalar || typeof scalar.value !== 'string') return null;
    values.push(scalar.value);
  }
  return values;
}

/** A string written as YAML: plain where that reads back the same, else double-quoted. */
function writeString(value: string, prefer: Style, flow = false) {
  if (prefer === 'plain' && plainOk(value, flow) && resolvePlain(value) === value) return value;
  if (prefer === 'single' && !controls.test(value) && !value.includes('\t')) return `'${value.replace(/'/g, "''")}'`;
  return `"${[...value].map((char) => {
    if (char === '\\') return '\\\\';
    if (char === '"') return '\\"';
    if (controls.test(char) || char === '\t') return `\\u${char.codePointAt(0)!.toString(16).padStart(4, '0')}`;
    return char;
  }).join('')}"`;
}

// --- Files ----------------------------------------------------------------------------------------------------------
const keyLine = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/;

/**
 * A file read as the build reads it, or why it cannot be: a missing frontmatter, Windows line breaks, a line this module
 * cannot read safely (YAML it does not handle, a key twice). Field values are as YAML gives them; the rules come later.
 */
export function readFile(text: string): { ok: true; file: ParsedFile } | { ok: false; line: number; code: string } {
  if (text.includes('\r')) return { ok: false, line: 1, code: 'line_breaks' };
  if (!text.startsWith('---\n')) return { ok: false, line: 1, code: 'no_frontmatter' };
  const lines = text.split('\n');
  const close = lines.indexOf('---', 1);
  if (close < 1) return { ok: false, line: 1, code: 'no_frontmatter' };
  const front = lines.slice(1, close);
  const closed = close < lines.length - 1;
  const body = closed ? lines.slice(close + 1).join('\n') : '';
  const fields = new Map<string, Field>();
  let open: Field | null = null;
  for (let index = 0; index < front.length; index += 1) {
    const line = front[index];
    const number = index + 2;
    if (!line.trim() || /^\s*#/.test(line)) {
      open = null;
      continue;
    }
    const item = /^([ \t]*)- (.*)$/.exec(line) ?? /^([ \t]*)-$/.exec(line);
    if (item && open && (open.style === 'block' || open.style === 'empty')) {
      if (open.style === 'block' && open.indent !== item[1]) return { ok: false, line: number, code: 'frontmatter' };
      const scalar = readScalar(item[2] ?? '');
      if (!scalar || typeof scalar.value !== 'string') return { ok: false, line: number, code: 'frontmatter' };
      open.style = 'block';
      open.indent = item[1];
      (open.value as string[]).push(scalar.value);
      open.end = index;
      continue;
    }
    const pair = keyLine.exec(line);
    if (!pair || line.startsWith(' ')) return { ok: false, line: number, code: 'frontmatter' };
    const [, key, raw = ''] = pair;
    if (fields.has(key)) return { ok: false, line: number, code: 'duplicate' };
    if (!raw.trim()) {
      open = { key, start: index, end: index, value: [], style: 'empty' };
      fields.set(key, open);
      continue;
    }
    open = null;
    const flow = readFlow(raw);
    if (flow === null) return { ok: false, line: number, code: 'frontmatter' };
    if (flow !== 'not') {
      fields.set(key, { key, start: index, end: index, value: flow, style: 'flow' });
      continue;
    }
    const scalar = readScalar(raw);
    if (!scalar) return { ok: false, line: number, code: 'frontmatter' };
    fields.set(key, { key, start: index, end: index, value: scalar.value, style: scalar.style });
  }
  // A key with nothing after it and no items is null in YAML.
  for (const field of fields.values()) if (field.style === 'empty') field.value = null;
  return { ok: true, file: { front, fields, body, closed } };
}

/** The whole file again from its parts. */
export function joinFile(file: Pick<ParsedFile, 'front' | 'body' | 'closed'>) {
  return `---\n${file.front.map((line) => `${line}\n`).join('')}---${file.closed ? `\n${file.body}` : ''}`;
}

/** The body as Astro counts it: everything after the closing ---, its line break included. */
export const astroBody = (file: ParsedFile) => (file.closed ? `\n${file.body}` : '');

/** The Chinese file's fields as the build reads them, with what is wrong with them. */
export function zhFields(file: ParsedFile): { fields: ZhFields; problems: { field: string; code: string }[] } {
  const problems: { field: string; code: string }[] = [];
  const get = (key: string) => file.fields.get(key)?.value;
  const text = (key: 'title' | 'description', max: number) => {
    const value = get(key);
    if (typeof value !== 'string' || !value.trim()) { problems.push({ field: key, code: 'missing' }); return typeof value === 'string' ? value : ''; }
    if (charCount(value) > max) problems.push({ field: key, code: 'too_long' });
    return value;
  };
  const date = (key: 'date' | 'updated', optional: boolean) => {
    const value = get(key);
    if (value === undefined && optional) return null;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !isCalendarDate(value)) { problems.push({ field: key, code: 'date' }); return typeof value === 'string' ? value : ''; }
    return value;
  };
  const category = get('category');
  if (typeof category !== 'string' || !categoryNames.includes(category)) problems.push({ field: 'category', code: 'category' });
  const rawTags = get('tags');
  let tags: string[] = [];
  if (rawTags === undefined) tags = [];
  else if (!Array.isArray(rawTags)) problems.push({ field: 'tags', code: 'tags' });
  else {
    tags = rawTags.map((tag) => tag.trim());
    if (tags.length > limits.post.tags) problems.push({ field: 'tags', code: 'too_many' });
    for (const tag of tags) {
      if (!tag || /[/\\#?%]/.test(tag)) problems.push({ field: 'tags', code: 'tag_character' });
      else if (charCount(tag) > limits.post.tag) problems.push({ field: 'tags', code: 'tag_long' });
    }
  }
  const draft = get('draft');
  if (draft !== undefined && typeof draft !== 'boolean') problems.push({ field: 'draft', code: 'draft' });
  const fields: ZhFields = {
    title: text('title', limits.post.title.zh), description: text('description', limits.post.description.zh),
    date: date('date', false) ?? '', updated: date('updated', true), category: typeof category === 'string' ? category : '',
    tags, draft: draft === undefined ? true : draft === true,
  };
  return { fields, problems };
}

/** The English file's fields as the build reads them, with what is wrong with them. */
export function enFields(file: ParsedFile): { fields: EnFields; problems: { field: string; code: string }[] } {
  const problems: { field: string; code: string }[] = [];
  const get = (key: string) => file.fields.get(key)?.value;
  const text = (key: 'title' | 'description', max: number) => {
    const value = get(key);
    if (typeof value !== 'string' || !value.trim()) { problems.push({ field: key, code: 'missing' }); return typeof value === 'string' ? value : ''; }
    if (charCount(value) > max) problems.push({ field: key, code: 'too_long' });
    return value;
  };
  const draft = get('draft');
  if (draft !== undefined && typeof draft !== 'boolean') problems.push({ field: 'draft', code: 'draft' });
  return { fields: { title: text('title', limits.post.title.en), description: text('description', limits.post.description.en), draft: draft === undefined ? true : draft === true }, problems };
}

/**
 * The file with fields set: a field whose value is unchanged keeps its lines byte for byte, a changed one gets new
 * lines in the place of the old (written the way the old one was where that reads back the same), a new one goes after
 * the field it follows in the usual order, and a field set to null leaves. The body is the one given.
 */
export function writeFile(file: ParsedFile, values: Record<string, Value>, body: string, order: readonly string[]): string {
  const front = [...file.front];
  const fields = new Map(file.fields);
  const lines = (key: string, value: Value, field: Field | undefined): string[] => {
    if (Array.isArray(value)) {
      if (field?.style === 'flow' || (!value.length && field?.style !== 'block')) return [`${key}: [${value.map((item) => writeString(item, 'plain', true)).join(', ')}]`];
      if (!value.length) return [`${key}: []`];
      const indent = field?.indent ?? '  ';
      return [`${key}:`, ...value.map((item) => `${indent}- ${writeString(item, 'plain')}`)];
    }
    if (typeof value === 'boolean') return [`${key}: ${value}`];
    if (typeof value === 'string') {
      const prefer: Style = key === 'date' || key === 'updated' ? (field?.style === 'single' ? 'single' : 'double') : field?.style ?? 'plain';
      return [`${key}: ${writeString(value, prefer)}`];
    }
    return [];
  };
  const same = (a: Value, b: Value) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  // Changes from the bottom up, so the line numbers above stay right.
  const changes = Object.entries(values).map(([key, value]) => ({ key, value, field: fields.get(key) }))
    .filter(({ value, field }) => !same(field?.value, value) || (value === null && field !== undefined));
  for (const { key, value, field } of changes.filter((change) => change.field).sort((a, b) => b.field!.start - a.field!.start)) {
    const replacement = value === null || value === undefined ? [] : lines(key, value, field);
    front.splice(field!.start, field!.end - field!.start + 1, ...replacement);
  }
  // New fields: after the nearest earlier key in the usual order that the file has, else at the end.
  for (const { key, value } of changes.filter((change) => !change.field && change.value !== null && change.value !== undefined)) {
    const reread = readFile(joinFile({ front, body: '', closed: false }));
    const present = reread.ok ? reread.file.fields : new Map<string, Field>();
    const earlier = order.slice(0, order.indexOf(key)).reverse().find((name) => present.has(name));
    const at = earlier ? present.get(earlier)!.end + 1 : front.length;
    front.splice(at, 0, ...lines(key, value, undefined));
  }
  return joinFile({ front, body, closed: true });
}

/** A new Chinese file, in the form the site's own template writes, with these fields and body. */
export function newZhFile(fields: ZhFields, body: string) {
  const file: ParsedFile = { front: [], fields: new Map(), body: '', closed: true };
  return writeFile(file, { ...fields, updated: fields.updated ?? null }, body, zhKeys);
}
/** A new English file. */
export function newEnFile(fields: EnFields, body: string) {
  const file: ParsedFile = { front: [], fields: new Map(), body: '', closed: true };
  return writeFile(file, { ...fields }, body, enKeys);
}
/** A file with new field values and body, changing only what changed. */
export const setZhFields = (file: ParsedFile, fields: Partial<ZhFields>, body: string) => writeFile(file, fields as Record<string, Value>, body, zhKeys);
export const setEnFields = (file: ParsedFile, fields: Partial<EnFields>, body: string) => writeFile(file, fields as Record<string, Value>, body, enKeys);

// --- Tags -----------------------------------------------------------------------------------------------------------
/**
 * A tag's English name and address, as src/i18n.ts gives them: its entry in tags.json, else, for a tag of ASCII
 * letters, digits, spaces and hyphens, the tag itself and its lower-case form; null when it needs an entry.
 */
export function englishTag(tag: string, names: Record<string, TagName>): TagName | null {
  if (Object.hasOwn(names, tag)) return names[tag];
  const slug = tag.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  if (/\p{Script=Han}/u.test(tag) || !/^[a-z0-9-]+$/.test(slug) || slug !== tag.trim().toLowerCase().replace(/\s+/g, '-')) return null;
  return { name: tag, slug };
}
/** Whether an English tag entry is one the build accepts (tags.json's rule). */
export function tagNameProblem(tag: string, value: unknown) {
  try {
    checkTagName(tag, value);
    return '';
  } catch (error) {
    return (error as Error).message;
  }
}

// --- Whole articles -------------------------------------------------------------------------------------------------
export type ArticleFiles = {
  zh: ParsedFile | null;
  en: ParsedFile | null;
  zhFields: ZhFields | null;
  enFields: EnFields | null;
};
/** Both files of an article read, or why one cannot be. */
export function readArticle(article: Article): { ok: true; files: ArticleFiles } | { ok: false; language: Language; line: number; code: string } {
  const read = (language: Language) => {
    const text = article[language];
    if (text === null) return { ok: true as const, file: null };
    const parsed = readFile(text);
    return parsed.ok ? { ok: true as const, file: parsed.file } : { ...parsed, language };
  };
  const zh = read('zh');
  if (!zh.ok) return zh;
  const en = read('en');
  if (!en.ok) return en;
  return {
    ok: true,
    files: {
      zh: zh.file, en: en.file,
      zhFields: zh.file ? zhFields(zh.file).fields : null,
      enFields: en.file ? enFields(en.file).fields : null,
    },
  };
}
export const isPublished = (files: ArticleFiles, language: Language) => (language === 'zh' ? !!files.zhFields && !files.zhFields.draft : !!files.enFields && !files.enFields.draft && !!files.zhFields && !files.zhFields.draft);

/** What the site has besides an article, for checking its links: what the publish would leave published. */
export type SiteContext = {
  /** Slugs of the articles published in Chinese, and of those with a published English version. */
  published: ReadonlySet<string>;
  translated: ReadonlySet<string>;
  /** Tags of published articles, and the English addresses of the tags of published translations. */
  tags: ReadonlySet<string>;
  englishTags: ReadonlySet<string>;
  /** The images this article may show: its folder's files on main and the uploads its draft adds. */
  images: ReadonlySet<string>;
};
export type ArticleProblem = { language: Language | null; field: string; code: string; line?: number; detail?: string };

const fixedRoutes = new Set([
  '/', '/zh/', '/blog/', '/archive/', '/tags/', '/list-100/', '/curiosities/', '/search/', '/rss.xml', '/404.html',
  '/en/', '/en/blog/', '/en/archive/', '/en/tags/', '/en/list-100/', '/en/curiosities/', '/en/search/', '/en/rss.xml', '/en/not-found/',
  '/brand-mark.svg', '/favicon.svg', '/robots.txt', '/sitemap-index.xml',
  ...categories.flatMap((category) => [`/blog/category/${category.slug}/`, `/en/blog/category/${category.slug}/`]),
]);
/** Whether a site address (/…) reaches a page or file the build makes, as far as the article's context tells. */
export function siteLinkOk(href: string, slug: string, context: SiteContext) {
  let path: string;
  try {
    path = decodeURIComponent(new URL(href, 'https://kosatomoro.space').pathname);
  } catch {
    return false;
  }
  if (path.endsWith('/index.html')) path = path.slice(0, -'index.html'.length);
  const folder = path.endsWith('/') ? path : `${path}/`;
  if (fixedRoutes.has(path) || fixedRoutes.has(folder)) return true;
  let match: RegExpMatchArray | null;
  if ((match = folder.match(/^\/blog\/([^/]+)\/$/))) return context.published.has(match[1]);
  if ((match = folder.match(/^\/en\/blog\/([^/]+)\/$/))) return context.translated.has(match[1]);
  if ((match = folder.match(/^\/tags\/([^/]+)\/$/))) return context.tags.has(match[1]);
  if ((match = folder.match(/^\/en\/tags\/([^/]+)\/$/))) return context.englishTags.has(match[1]);
  if ((match = path.match(/^\/images\/posts\/([^/]+)\/([^/]+)$/))) return match[1] === slug && context.images.has(match[2]);
  return false;
}

/** The ids an article page has besides its headings' and its footnotes'. */
const pageIds = new Set(['main', 'article-progress-label', 'footnote-label']);

/** The h2 and h3 elements an article's page has from its body: its headings, and the hidden one above footnotes. */
export const headingCount = (rendered: Rendered) => rendered.headings.filter((heading) => heading.depth === 2 || heading.depth === 3).length + (rendered.footnotes ? 1 : 0);

/** A body's own problems (Markdown the build refuses, links and images it cannot reach), by line. */
export function bodyProblems(body: string, slug: string, context: SiteContext | null): { rendered: Rendered; problems: MarkdownProblem[] } {
  const rendered = renderMarkdown(body, { slug });
  const problems = [...rendered.problems];
  const ids = new Set([...rendered.headings.map((heading) => heading.id), ...pageIds]);
  const html = rendered.html;
  for (const match of html.matchAll(/ id="([^"]+)"/g)) ids.add(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  for (const link of rendered.links) {
    if (linkProblem(link.href)) continue;
    if (link.href.startsWith('#') && link.href.length > 1) {
      let id = link.href.slice(1);
      try { id = decodeURIComponent(id); } catch {}
      if (!ids.has(id) && !ids.has(link.href.slice(1))) problems.push({ line: link.line, code: 'anchor', text: link.href });
    } else if (link.href.startsWith('/') && context && !siteLinkOk(link.href, slug, context)) {
      problems.push({ line: link.line, code: 'site_link', text: link.href });
    }
  }
  for (const image of rendered.images) {
    if (!imageAllowed(image.src, slug)) continue;
    const name = image.src.slice(`/images/posts/${slug}/`.length);
    if (context && !context.images.has(name)) problems.push({ line: image.line, code: 'image_missing', text: image.src });
  }
  return { rendered, problems: problems.sort((a, b) => a.line - b.line) };
}

/**
 * Everything the build would refuse in an article as a publish would leave it, Chinese and English, with what the
 * language switch needs: the Chinese version is required, the English one is whole or absent, and both published have
 * as many h2 and h3 elements. Tags of a published translation need English names (main's tags.json, or the draft's).
 */
export function articleProblems(article: Article, context: SiteContext | null, tagNames: Record<string, TagName>): ArticleProblem[] {
  const problems: ArticleProblem[] = [];
  if (!isPostSlug(article.slug)) problems.push({ language: null, field: 'slug', code: 'slug' });
  if (article.zh === null) {
    if (article.en !== null) problems.push({ language: 'en', field: 'file', code: 'orphan' });
    return problems;
  }
  const read = readArticle(article);
  if (!read.ok) return [...problems, { language: read.language, field: 'file', code: read.code, line: read.line }];
  const { zh, en } = read.files;
  const zhChecked = zhFields(zh!);
  problems.push(...zhChecked.problems.map((problem) => ({ language: 'zh' as const, ...problem })));
  const zhPublished = !zhChecked.fields.draft;
  const zhBody = bodyProblems(zh!.body, article.slug, context);
  problems.push(...zhBody.problems.map((problem) => ({ language: 'zh' as const, field: 'body', code: problem.code, line: problem.line, detail: problem.text })));
  if (zhPublished) {
    const body = astroBody(zh!);
    if (!body.trim()) problems.push({ language: 'zh', field: 'body', code: 'missing' });
    else if (charCount(body) > limits.post.body.zh) problems.push({ language: 'zh', field: 'body', code: 'too_long' });
  }
  if (en) {
    const enChecked = enFields(en);
    problems.push(...enChecked.problems.map((problem) => ({ language: 'en' as const, ...problem })));
    const enBody = bodyProblems(en.body, article.slug, context);
    problems.push(...enBody.problems.map((problem) => ({ language: 'en' as const, field: 'body', code: problem.code, line: problem.line, detail: problem.text })));
    const body = astroBody(en);
    // English is whole or absent: a file kept offline may wait unfinished, one going live may not.
    if (!enChecked.fields.draft) {
      if (!body.trim()) problems.push({ language: 'en', field: 'body', code: 'missing' });
      else if (charCount(body) > limits.post.body.en) problems.push({ language: 'en', field: 'body', code: 'too_long' });
    } else if (charCount(body) > limits.post.body.en) problems.push({ language: 'en', field: 'body', code: 'too_long' });
    if (zhPublished && !enChecked.fields.draft) {
      if (headingCount(zhBody.rendered) !== headingCount(enBody.rendered)) problems.push({ language: 'en', field: 'body', code: 'headings', detail: `${headingCount(zhBody.rendered)}/${headingCount(enBody.rendered)}` });
      for (const tag of zhChecked.fields.tags) {
        if (englishTag(tag, tagNames)) continue;
        const own = article.tags?.[tag];
        if (!own) problems.push({ language: 'en', field: 'tags', code: 'tag_name', detail: tag });
        else if (tagNameProblem(tag, own)) problems.push({ language: 'en', field: 'tags', code: 'tag_name_invalid', detail: tag });
      }
    }
  }
  return problems;
}
