import {
  charCount, checkCuriosities, checkLifeList, checkProfile, checkVideos, isPostSlug, checkTagName,
} from '../../src/lib/content-schema.ts';
import {
  articleProblems, englishTag, newZhFile, newEnFile, readArticle, setZhFields, setEnFields,
} from '../../src/lib/article-files.ts';
import { articleImages } from '../../supabase/functions/console-publish/articles.ts';
import { stable } from '../../supabase/functions/console-publish/content.ts';
import { site } from '../../src/config.ts';
import { digest, imageFile } from './images.mjs';
import { Failure, object, only, requireInput } from './result.mjs';
import { youtubeId, youtubeThumbnail, youtubeTitle } from './youtube.mjs';

const kinds = {
  list100: { field: 'list100', key: 'id', version: 2, check: checkLifeList },
  video: { field: 'videos', key: 'youtube', version: 3, check: checkVideos },
  fact: { field: 'facts', key: 'id', version: 3, check: checkCuriosities },
  profile: { field: 'profile', version: 4, check: checkProfile },
  article: { field: 'articles', key: 'slug', version: 5 },
};

export const knownKind = kind => kind === 'idea' || Object.hasOwn(kinds, kind);
export const versionOf = item => digest(stable(item));
export const keyOf = (kind, item) => kind === 'profile' ? 'profile' : String(item[kinds[kind].key]);
export const same = (left, right) => stable(left) === stable(right);

/** A video may be given by its link, as the console takes it. */
export function withId(kind, input) {
  if (kind !== 'video' || typeof input?.item?.youtube !== 'string') return input;
  const youtube = youtubeId(input.item.youtube);
  requireInput(youtube, 'invalid_youtube');
  return { ...input, item: { ...input.item, youtube } };
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: site.timezone, dateStyle: 'short' }).format(new Date());

/**
 * What the console fills in and the caller may leave out: the date of a new
 * video or fact, and a video's Chinese title and cover. `earlier` reads what a
 * previous attempt under the same id filled in, so a retry asks for the same
 * content even on another day or after YouTube changed the thumbnail.
 * A goal is never given a completion date: a finished goal has none unless the
 * caller gives one, as in the console. It loses its date when it moves away from
 * done, or when the caller gives `completed: null`.
 */
export async function filled(kind, input, base, earlier) {
  if (!object(input.item)) return { input };
  const item = { ...input.item };
  if (kind === 'list100') {
    const leavesDone = item.status !== undefined && item.status !== base?.status && item.status !== 'done';
    if (item.completed !== null && !leavesDone) return { input };
    item.completed = undefined;
    return { input: { ...input, item } };
  }
  if (base || !['video', 'fact'].includes(kind)) return { input };
  let previous;
  const before = async () => (previous === undefined ? previous = (await earlier()) ?? null : previous);
  if (item.date === undefined) item.date = (await before())?.date ?? today();
  if (kind !== 'video') return { input: { ...input, item } };
  if (object(item.zh) && item.zh.title === undefined) {
    const title = (await before())?.zh?.title ?? await youtubeTitle(item.youtube);
    requireInput(title, 'youtube_no_title');
    requireInput(charCount(title) <= 40, 'youtube_title_long');
    item.zh = { ...item.zh, title };
  }
  // Asked for before YouTube is, so a missing field is not found out only afterwards.
  requireInput(typeof item.duration === 'string' && item.duration, 'missing_duration');
  if (input.image !== undefined) return { input: { ...input, item } };
  const cover = (await before())?.cover;
  if (cover) return { input: { ...input, item: { ...item, cover } }, keptCover: cover };
  return { input: { ...input, item, image: await youtubeThumbnail(item.youtube) } };
}

export function itemKey(kind, item) {
  requireInput(object(item) && !Object.hasOwn(item, 'hidden'), 'invalid_item');
  const key = keyOf(kind, item);
  if (kind === 'article') requireInput(typeof item.slug === 'string' && isPostSlug(key), 'invalid_slug');
  if (kind === 'video') requireInput(typeof item.youtube === 'string' && /^[\w-]{11}$/.test(key), 'invalid_youtube');
  if (kind === 'list100' || kind === 'fact') {
    requireInput(Number.isSafeInteger(item.id) && item.id >= 1 && (kind === 'fact' || item.id <= 100), 'invalid_item_id');
  }
  return key;
}

function articleFields(base) {
  const parsed = readArticle(base);
  requireInput(parsed.ok && parsed.files.zh && !parsed.files.zhFields.draft, 'article_unavailable');
  const value = { slug: base.slug };
  for (const lang of ['zh', 'en']) {
    const file = parsed.files[lang];
    if (!file) continue;
    const { draft, ...fields } = parsed.files[lang + 'Fields'];
    requireInput(!draft, 'article_offline');
    value[lang] = { ...fields, body: file.body };
  }
  return value;
}

/**
 * The names, never the text, of what a console draft changes from the item on the site: `motto`, `intro.zh`,
 * `en.title`, an article's `zh.body`. null when the site does not have the item, or the draft cannot be read.
 */
export function changedFields(kind, draft, main) {
  if (!object(draft) || !main) return null;
  if (kind === 'article') {
    const [mine, theirs] = [readArticle(draft), readArticle(main)];
    if (!mine.ok || !theirs.ok) return null;
    const parts = files => Object.fromEntries(['zh', 'en'].map(lang => [lang,
      files.files[lang] ? { ...files.files[lang + 'Fields'], body: files.files[lang].body } : null]));
    const names = differing(parts(mine), parts(theirs));
    return Object.keys(draft.tags ?? {}).length ? [...names, 'tagNames'] : names;
  }
  return differing(draft, main);
}

// A field in two languages is named per language. Only plain names are said: a key is never the owner's text.
function differing(mine, theirs) {
  const names = [];
  for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    const [a, b] = [mine[key], theirs[key]];
    if (same(a ?? null, b ?? null) || !/^[A-Za-z]+$/.test(key)) continue;
    const bilingual = object(a) && object(b) && (key === 'zh' || key === 'en' || Object.keys({ ...a, ...b }).every(part => part === 'zh' || part === 'en'));
    if (!bilingual) names.push(key);
    else for (const part of Object.keys({ ...b, ...a })) if (/^[A-Za-z]+$/.test(part) && !same(a[part] ?? null, b[part] ?? null)) names.push(key + '.' + part);
  }
  return names;
}

export function editable(kind, base) {
  return { version: versionOf(base), item: kind === 'article' ? articleFields(base) : base };
}

export async function mainItem(call, kind, key) {
  const status = await call({ op: 'status' });
  const { version, field } = kinds[kind];
  requireInput(status.ready === true, 'publishing_unavailable', status.problem);
  requireInput(status.version >= version && status.database >= version && status.kinds?.includes(kind),
    'unsupported_version', { required: version, database: status.database, function: status.version });
  requireInput(status[field] && (kind === 'profile' || Array.isArray(status[field])), 'main_invalid');
  requireInput(typeof status.head === 'string', 'bad_response');
  if (kind === 'video') requireInput(Array.isArray(status.covers), 'bad_response');
  if (kind === 'profile') requireInput(Array.isArray(status.avatars), 'bad_response');
  if (kind === 'article') requireInput(object(status.tags), 'bad_response');
  if (kind === 'article') {
    requireInput(isPostSlug(key), 'invalid_slug');
    const detail = await call({ op: 'article', slug: key });
    requireInput(detail.head === status.head, 'base_conflict');
    const { article } = detail;
    requireInput(object(article) && article.slug === key && Array.isArray(detail.images), 'bad_response');
    const base = article.zh === null && article.en === null ? null : article;
    if (base) articleFields(base);
    return { status, base, images: detail.images };
  }
  const base = kind === 'profile' ? status.profile : status[field].find(item => keyOf(kind, item) === key) ?? null;
  requireInput(!base?.hidden, 'item_offline');
  return { status, base };
}

function contextFor(status, article, images) {
  const context = { published: new Set(), translated: new Set(), tags: new Set(), englishTags: new Set(), images };
  const names = { ...status.tags, ...article.tags };
  const seen = new Map();
  const files = readArticle(article);
  requireInput(files.ok, 'invalid_article');
  const current = { slug: article.slug, zh: files.files.zhFields, en: files.files.enFields };
  for (const entry of [...status.articles.filter(item => item.slug !== article.slug), current]) {
    if (!entry.zh || entry.zh.draft) continue;
    context.published.add(entry.slug);
    const translated = entry.en && !entry.en.draft;
    if (translated) context.translated.add(entry.slug);
    for (const tag of entry.zh.tags ?? []) {
      context.tags.add(tag);
      if (!translated) continue;
      const name = englishTag(tag, names);
      if (!name) continue;
      requireInput(!seen.has(name.slug) || seen.get(name.slug) === tag, 'article_tag_conflict');
      seen.set(name.slug, tag);
      context.englishTags.add(name.slug);
    }
  }
  return context;
}

function localizedFile(lang, part, existing, replacements) {
  if (part === undefined) return existing?.source ?? null;
  const zh = lang === 'zh';
  only(part, zh ? ['title', 'description', 'date', 'category', 'tags', 'updated', 'body'] : ['title', 'description', 'body']);
  const { body = existing?.file.body, ...fields } = part;
  requireInput(typeof body === 'string' && body.trim(), 'article_body', lang);
  const text = body.replace(/\r\n/g, '\n').replace(/\]\(upload:([a-zA-Z0-9_-]+)(?=[\s)])/g, (_, alias) => {
    requireInput(replacements.has(alias), 'missing_image');
    return '](' + replacements.get(alias);
  });
  requireInput(Object.entries(fields).every(([name, value]) => {
    if (name === 'tags') return Array.isArray(value) && value.every(tag => typeof tag === 'string');
    return typeof value === 'string' || (name === 'updated' && value === null);
  }), 'article_fields', lang);
  if (existing) return (zh ? setZhFields : setEnFields)(existing.file, fields, text);
  if (zh) requireInput(Array.isArray(fields.tags), 'article_tags');
  return (zh ? newZhFile : newEnFile)({ ...fields, draft: false }, text);
}

async function prepareArticle(input, { status, base, images }, uploads) {
  const { item } = input;
  only(item, ['slug', 'zh', 'en', 'tags']);
  requireInput(base || object(item.zh), 'article_zh_required');
  requireInput(input.images === undefined || object(input.images), 'invalid_images');
  const available = new Set(images);
  const replacements = new Map();
  for (const [alias, path] of Object.entries(input.images ?? {})) {
    requireInput(/^[a-zA-Z0-9_-]+$/.test(alias), 'invalid_image_alias');
    const image = await imageFile('article', item.slug, path);
    replacements.set(alias, '/images/posts/' + item.slug + '/' + image.name);
    if (!available.has(image.name)) uploads.push(image);
    available.add(image.name);
  }
  const original = base && readArticle(base).files;
  const article = { slug: item.slug };
  for (const lang of ['zh', 'en']) {
    const existing = original?.[lang] ? { file: original[lang], source: base[lang] } : null;
    article[lang] = localizedFile(lang, item[lang], existing, replacements);
  }
  const fields = articleFields(article);
  if (item.tags !== undefined) {
    requireInput(object(item.tags) && article.en, 'article_tags');
    for (const [tag, name] of Object.entries(item.tags)) {
      requireInput(fields.zh.tags.includes(tag) && !['__proto__', 'constructor', 'prototype'].includes(tag), 'article_tags');
      checkTagName(tag, name);
      const known = englishTag(tag, status.tags);
      requireInput(!known || same(known, name), 'article_tag_conflict');
    }
    article.tags = item.tags;
  }
  const problems = articleProblems(article, contextFor(status, article, available), status.tags);
  if (problems.length) {
    throw new Failure('invalid_article', problems.map(({ language, field, code, line }) => ({ language, field, code, line })));
  }
  const used = new Set(articleImages(article));
  for (const path of replacements.values()) requireInput(used.has(path.split('/').at(-1)), 'image_unused');
  return article;
}

async function prepareData(kind, input, { status, base, keptCover }, uploads) {
  const value = { ...base, ...input.item };
  if (kind === 'video' || kind === 'profile') {
    const field = kind === 'video' ? 'cover' : 'avatar';
    requireInput(value[field] === undefined || same(value[field], base?.[field]) || (field === 'cover' && value.cover === keptCover), 'invalid_image_path');
    if (input.image !== undefined) {
      const image = await imageFile(kind, keyOf(kind, value), input.image);
      if (kind === 'video') {
        value.cover = '/images/videos/' + image.name;
        if (!status.covers.includes(image.name)) uploads.push(image);
      } else {
        value.avatar = { jpg: '/images/' + image.name, size: 400 };
        if (value.avatar.jpg === base.avatar.jpg) value.avatar = base.avatar;
        if (!status.avatars.includes(image.name)) uploads.push(image);
      }
    }
    requireInput(value[field], 'missing_image');
  }
  const check = kinds[kind].check;
  if (kind === 'profile') return check(value);
  if (kind === 'list100' && value.post && status.articles) {
    requireInput(status.articles.some(article => article.slug === value.post && article.zh?.draft === false), 'invalid_post_link');
  }
  return check([value])[0];
}

export async function prepare(kind, input, context) {
  const key = itemKey(kind, input.item);
  const { base } = context;
  only(input, ['item', 'version', ...(kind === 'article' ? ['images'] : []),
    ...(['video', 'profile'].includes(kind) ? ['image'] : [])]);
  if (base) requireInput(input.version, 'version_required');
  requireInput(base ? input.version === versionOf(base) : input.version === undefined, 'base_conflict');
  const uploads = [];
  try {
    const data = kind === 'article'
      ? await prepareArticle(input, context, uploads)
      : await prepareData(kind, input, context, uploads);
    const core = kind === 'article' ? { slug: data.slug, zh: data.zh, en: data.en } : data;
    requireInput(!same(core, base), 'no_changes');
    return { key, kind, data, base, uploads };
  } catch (error) {
    if (error instanceof Failure) throw error;
    // Schema errors include supplied values. Never echo a rejected document.
    const field = error.message?.match(/\b(Chinese|English) (title|description|topic|body|tag|personalLine|tagline|welcome|intro)\b/);
    const detail = field ? { language: field[1] === 'Chinese' ? 'zh' : 'en', field: field[2] } : kind;
    throw new Failure('invalid_content', detail);
  }
}
