// Articles in a publish: the owner's article drafts applied to main's files, checked as the build would check them, and
// taken back by an undo. An article is its two files whole (src/content/blog/<slug>.md and src/content/en/<slug>.md, a
// file the draft does not have is null) and, for a translated article whose tags are not plain English, their English
// names, which go into src/data/tags.json. A draft whose files main already has publishes nothing; main's files changed
// since the draft's base are a conflict; the rest is checked with the site's rules (_shared/article-files.ts): the
// frontmatter, the Markdown, the language switch, the links and images, and what the whole site needs afterwards (no
// List100 goal and no other article pointing at a page that goes, no two tags on one English address). Deleting is
// for an article main has offline, with its image folder, as a whole.
import { articles as rule, postImages } from './config.ts';
import {
  articleProblems, bodyProblems, englishTag, readArticle, readFile, tagNameProblem, zhFields, enFields,
  type Article, type ArticleProblem, type SiteContext,
} from '../_shared/article-files.ts';
import { checkLifeList, isPostSlug, type LifeItem, type TagName } from '../_shared/content-schema.ts';

export type ArticleChangeKind = 'add' | 'edit' | 'hide' | 'show' | 'delete';
/** What main has of an article: both files whole, or null. */
export type MainArticle = { slug: string; zh: string | null; en: string | null };
/** Every article on main by slug, as a publish starts from it. */
export type Library = Map<string, MainArticle>;
export type ArticleDraft = { id: string; kind: string; item_key: string; data: unknown; base: unknown; revision: number };
export type ArticleChange = { kind: 'article'; key: string; change: ArticleChangeKind; before: MainArticle | null; after: Article | null };

export const articlePaths = (slug: string) => ({ zh: `${rule.zh}/${slug}.md`, en: `${rule.en}/${slug}.md`, folder: `${postImages.folder}/${slug}` });
export const articleKey = (slug: string) => `article:${slug}`;
const core = (article: { slug: string; zh: string | null; en: string | null } | null) => (article ? JSON.stringify([article.slug, article.zh, article.en]) : 'null');

/** A draft's data as an article: the slug it is kept under, both files as text or null, tag names as objects. */
export function asArticle(value: unknown, slug: string): Article | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (data.slug !== slug || !(typeof data.zh === 'string' || data.zh === null) || !(typeof data.en === 'string' || data.en === null)) return null;
  if (Object.keys(data).some((key) => !['slug', 'zh', 'en', 'tags'].includes(key))) return null;
  let tags: Record<string, TagName> | undefined;
  if (data.tags !== undefined) {
    if (!data.tags || typeof data.tags !== 'object' || Array.isArray(data.tags)) return null;
    tags = {};
    for (const [tag, name] of Object.entries(data.tags as Record<string, unknown>)) {
      if (!name || typeof name !== 'object' || typeof (name as TagName).name !== 'string' || typeof (name as TagName).slug !== 'string') return null;
      tags[tag] = { name: (name as TagName).name, slug: (name as TagName).slug };
    }
  }
  return { slug, zh: data.zh as string | null, en: data.en as string | null, ...(tags ? { tags } : {}) };
}
const asMain = (value: unknown, slug: string): MainArticle | null => {
  if (value === null || value === undefined) return null;
  const article = asArticle(value, slug);
  return article ? { slug, zh: article.zh, en: article.en } : null;
};

/** An article's state as the site shows it. */
export function published(article: { zh: string | null; en: string | null } | null) {
  const zh = article?.zh ? readFile(article.zh) : null;
  const en = article?.en ? readFile(article.en) : null;
  const zhOk = !!zh?.ok && !zhFields(zh.file).fields.draft;
  const enOk = zhOk && !!en?.ok && !enFields(en.file).fields.draft;
  return { zh: zhOk, en: enOk, tags: zh?.ok ? zhFields(zh.file).fields.tags : [] };
}

export function classify(before: MainArticle | null, after: Article | null): ArticleChangeKind {
  if (!before) return 'add';
  if (!after || (after.zh === null && after.en === null)) return 'delete';
  const was = published(before).zh;
  const is = published(after).zh;
  if (was && !is) return 'hide';
  if (!was && is) return 'show';
  return 'edit';
}

/** The images an article's bodies show from its own folder, by file name. */
export function articleImages(article: Article | MainArticle | null): string[] {
  if (!article) return [];
  const names = new Set<string>();
  for (const text of [article.zh, article.en]) {
    if (!text) continue;
    const parsed = readFile(text);
    if (!parsed.ok) continue;
    for (const image of bodyProblems(parsed.file.body, article.slug, null).rendered.images) {
      const prefix = `/images/posts/${article.slug}/`;
      if (image.src.startsWith(prefix) && !image.src.slice(prefix.length).includes('/')) names.add(image.src.slice(prefix.length));
    }
  }
  return [...names];
}

export type SiteState = {
  /** Every article as the publish leaves it. */
  articles: Map<string, { zh: string | null; en: string | null }>;
  names: Record<string, TagName>;
};
/** What the site would publish, for checking links: which articles, translations, tags and English tag addresses. */
export function siteContext(state: SiteState, slug: string, images: Iterable<string>): SiteContext {
  const publishedSlugs = new Set<string>();
  const translated = new Set<string>();
  const tags = new Set<string>();
  const englishTags = new Set<string>();
  for (const [key, article] of state.articles) {
    const shown = published(article);
    if (!shown.zh) continue;
    publishedSlugs.add(key);
    for (const tag of shown.tags) tags.add(tag);
    if (shown.en) {
      translated.add(key);
      for (const tag of shown.tags) {
        const english = englishTag(tag, state.names);
        if (english) englishTags.add(english.slug);
      }
    }
  }
  return { published: publishedSlugs, translated, tags, englishTags, images: new Set(images) };
}

export type ArticleRefusal = { ok: false; error: 'conflict' | 'invalid_content' | 'main_invalid' | 'undo_conflict'; keys: string[]; detail?: string };
export type ArticlesApplied = {
  ok: true;
  changes: ArticleChange[];
  unchanged: ArticleDraft[];
  /** The files the publish writes and removes. */
  files: { path: string; text: string }[];
  deletions: string[];
  /** Images the articles show that main does not have: each must be an upload (posts/<slug>/<name>). */
  uploads: { slug: string; name: string }[];
  /** tags.json as the publish leaves it, when it adds names. */
  tags: Record<string, TagName> | null;
  /** Whether a deletion is in the publish (it needs a recent sign-in). */
  deletes: boolean;
};

/**
 * The article drafts applied to main: conflicts and invalid drafts named, the rest turned into the files a commit writes
 * and removes. `folders` holds the files in each article's image folder on main.
 */
export function applyArticles(library: Library, drafts: ArticleDraft[], folders: Record<string, { name: string }[]>, mainTags: Record<string, TagName>): ArticlesApplied | ArticleRefusal {
  const conflicts: string[] = [];
  const invalid: string[] = [];
  let detail: string | undefined;
  const changes: ArticleChange[] = [];
  const unchanged: ArticleDraft[] = [];
  for (const draft of drafts) {
    const key = articleKey(draft.item_key);
    const slug = draft.item_key;
    const data = asArticle(draft.data, slug);
    if (!isPostSlug(slug) || !data) {
      invalid.push(key);
      detail ??= 'draft';
      continue;
    }
    const main = library.get(slug) ?? null;
    const deleting = data.zh === null && data.en === null;
    if (core(main) === core(deleting ? null : data) || (deleting && !main)) {
      unchanged.push(draft);
      continue;
    }
    if (core(main) !== core(asMain(draft.base, slug))) {
      conflicts.push(key);
      continue;
    }
    if (deleting) {
      // Only an article main has offline is deleted, so nothing live goes in one step.
      if (published(main).zh) {
        invalid.push(key);
        detail ??= 'not_offline';
        continue;
      }
    } else if (data.zh === null) {
      invalid.push(key);
      detail ??= 'missing_zh';
      continue;
    }
    // An English file goes only with its article, or in an undo of the publish that added it: never in an edit.
    if (!deleting && main?.en && data.en === null) {
      invalid.push(key);
      detail ??= 'english_removed';
      continue;
    }
    changes.push({ kind: 'article', key: slug, change: classify(main, deleting ? null : data), before: main, after: deleting ? null : data });
  }
  if (conflicts.length) return { ok: false, error: 'conflict', keys: conflicts };
  if (invalid.length) return { ok: false, error: 'invalid_content', keys: invalid, ...(detail ? { detail } : {}) };
  changes.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const files: { path: string; text: string }[] = [];
  const deletions: string[] = [];
  const uploads: { slug: string; name: string }[] = [];
  let names: Record<string, TagName> | null = null;
  for (const change of changes) {
    const paths = articlePaths(change.key);
    if (!change.after) {
      if (change.before?.zh !== null) deletions.push(paths.zh);
      if (change.before?.en !== null) deletions.push(paths.en);
      for (const file of folders[paths.folder] ?? []) deletions.push(`${paths.folder}/${file.name}`);
      continue;
    }
    if (change.after.zh !== change.before?.zh) files.push({ path: paths.zh, text: change.after.zh! });
    if (change.after.en !== null && change.after.en !== change.before?.en) files.push({ path: paths.en, text: change.after.en });
    const onMain = new Set((folders[paths.folder] ?? []).map((file) => file.name));
    for (const name of articleImages(change.after)) if (!onMain.has(name)) uploads.push({ slug: change.key, name });
    // English names this article brings for tags main has none for.
    for (const [tag, name] of Object.entries(change.after.tags ?? {})) {
      if (Object.hasOwn(mainTags, tag) || englishTag(tag, mainTags)) continue;
      if (!published(change.after).en || !published(change.after).tags.includes(tag)) continue;
      if (tagNameProblem(tag, name)) return { ok: false, error: 'invalid_content', keys: [articleKey(change.key)], detail: 'tag_name_invalid' };
      names ??= { ...mainTags };
      if (names[tag] && JSON.stringify(names[tag]) !== JSON.stringify(name)) return { ok: false, error: 'invalid_content', keys: [articleKey(change.key)], detail: 'tag_name' };
      names[tag] = name;
    }
  }
  return { ok: true, changes, unchanged, files, deletions, uploads, tags: names, deletes: changes.some((change) => change.change === 'delete') };
}

/** tags.json as the site writes its data files. */
export const tagsText = (names: Record<string, TagName>) => `${JSON.stringify(names, null, 2)}\n`;
/** tags.json on main, as the build reads it; null when it breaks its rules. */
export function parseTags(text: string | null | undefined): Record<string, TagName> | null {
  if (text === null || text === undefined) return null;
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const out: Record<string, TagName> = {};
    for (const [tag, name] of Object.entries(value as Record<string, unknown>)) {
      if (tagNameProblem(tag, name)) return null;
      out[tag] = name as TagName;
    }
    return out;
  } catch {
    return null;
  }
}

const problemDetail = (problem: ArticleProblem) => problem.code;

/**
 * What the build would refuse once the publish is on main, for the articles it changes and for the rest of the site:
 * each changed article checked whole (its Markdown, fields, language switch, links and images, English tag names);
 * the List100 goals and the other articles that link to a page the publish takes away; and two tags of published
 * translations on one English address. Gives the refusal, or null.
 */
export function siteProblems(input: {
  library: Library;
  changes: ArticleChange[];
  names: Record<string, TagName>;
  folders: Record<string, { name: string }[]>;
  /** The goals as the publish leaves them, and the goals it changes, by ID. */
  goals: LifeItem[] | null;
  changedGoals: ReadonlySet<string>;
  /** For an undo: the problems of the restored articles are undo conflicts, not invalid content. */
  undo?: boolean;
}): ArticleRefusal | null {
  const state: SiteState = { articles: new Map(), names: input.names };
  for (const [slug, article] of input.library) state.articles.set(slug, article);
  for (const change of input.changes) {
    if (change.after) state.articles.set(change.key, change.after);
    else state.articles.delete(change.key);
  }
  const error = input.undo ? 'undo_conflict' as const : 'invalid_content' as const;
  // The articles the publish changes, each whole.
  for (const change of input.changes) {
    if (!change.after) continue;
    const folder = (input.folders[articlePaths(change.key).folder] ?? []).map((file) => file.name);
    const images = new Set([...folder, ...articleImages(change.after).filter((name) => postImages.name.test(name))]);
    const problems = articleProblems(change.after, siteContext(state, change.key, images), input.names);
    if (problems.length) return { ok: false, error, keys: [articleKey(change.key)], detail: problemDetail(problems[0]) };
    // An image main lacks under a name the console never gives cannot come from an upload.
    const named = articleImages(change.after).find((name) => !folder.includes(name) && !postImages.name.test(name));
    if (named) return { ok: false, error, keys: [articleKey(change.key)], detail: 'image_path' };
  }
  // Pages the publish takes away: an article no longer published or translated, a tag no article carries any more.
  const before = siteContext({ articles: new Map([...input.library].map(([slug, article]) => [slug, article])), names: input.names }, '', []);
  const after = siteContext(state, '', []);
  const gone = [
    ...[...before.published].filter((slug) => !after.published.has(slug)).map((slug) => ({ path: `/blog/${slug}`, slug })),
    ...[...before.translated].filter((slug) => !after.translated.has(slug)).map((slug) => ({ path: `/en/blog/${slug}`, slug })),
    ...[...before.tags].filter((tag) => !after.tags.has(tag)).map((tag) => ({ path: `/tags/${tag}`, slug: '' })),
    ...[...before.englishTags].filter((tag) => !after.englishTags.has(tag)).map((tag) => ({ path: `/en/tags/${tag}`, slug: '' })),
  ];
  // List100 shows a goal's article; a visible goal may link only an article that stays published.
  if (input.goals) {
    for (const goal of input.goals) {
      if (goal.hidden || !goal.post || after.published.has(goal.post)) continue;
      const removed = input.changes.find((change) => change.key === goal.post);
      if (removed && !input.changedGoals.has(String(goal.id))) return { ok: false, error, keys: [articleKey(removed.key)], detail: 'linked_goal' };
      return { ok: false, error, keys: [String(goal.id)], detail: 'post' };
    }
  }
  if (gone.length) {
    const changed = new Set(input.changes.map((change) => change.key));
    for (const [slug, article] of state.articles) {
      if (changed.has(slug) || !published(article).zh) continue;
      const texts = [article.zh, article.en].filter((text): text is string => !!text);
      const mentions = (text: string) => gone.some((item) => text.includes(item.path) || text.includes(encodeURI(item.path)));
      if (!texts.some(mentions)) continue;
      const folder = (input.folders[articlePaths(slug).folder] ?? []).map((file) => file.name);
      const problems = articleProblems({ slug, zh: article.zh, en: article.en }, siteContext(state, slug, folder), input.names)
        .filter((problem) => problem.code === 'site_link');
      if (problems.length) {
        const target = gone.find((item) => item.slug && problems.some((problem) => problem.detail?.includes(item.slug)));
        return { ok: false, error, keys: [articleKey(target?.slug ?? slug)], detail: 'linked_article' };
      }
    }
  }
  // Two tags of published translations on one English address stop the build.
  const addresses = new Map<string, string>();
  for (const article of state.articles.values()) {
    const shown = published(article);
    if (!shown.en) continue;
    for (const tag of shown.tags) {
      const english = englishTag(tag, input.names);
      if (!english) continue;
      const other = addresses.get(english.slug);
      if (other !== undefined && other !== tag) {
        const culprit = input.changes.find((change) => change.after && published(change.after).tags.some((item) => item === tag || item === other));
        return { ok: false, error, keys: [articleKey(culprit?.key ?? '')], detail: 'tag_slug' };
      }
      addresses.set(english.slug, tag);
    }
  }
  return null;
}

/** The goals as a publish leaves them: main's, with the publish's goal changes. */
export function goalsAfter(mainText: string | null | undefined, changed: LifeItem[]): LifeItem[] | null {
  if (mainText === null || mainText === undefined) return null;
  try {
    const goals = checkLifeList(JSON.parse(mainText));
    const byId = new Map(goals.map((goal) => [goal.id, goal]));
    for (const goal of changed) byId.set(goal.id, goal);
    return [...byId.values()];
  } catch {
    return null;
  }
}

/** Every article on main, read from the files of its two folders. */
export function libraryFrom(zhFiles: { name: string; text: string }[], enFiles: { name: string; text: string }[]): Library {
  const library: Library = new Map();
  const slugOf = (name: string) => (name.endsWith('.md') ? name.slice(0, -3) : null);
  for (const file of zhFiles) {
    const slug = slugOf(file.name);
    if (slug) library.set(slug, { slug, zh: file.text, en: null });
  }
  for (const file of enFiles) {
    const slug = slugOf(file.name);
    if (!slug) continue;
    const entry = library.get(slug) ?? { slug, zh: null, en: null };
    entry.en = file.text;
    library.set(slug, entry);
  }
  return library;
}

/** What status tells the console about each article on main: its state and fields, never its text. */
export function summarize(library: Library, oids: Map<string, { zh: string | null; en: string | null }>) {
  return [...library.values()].map((article) => {
    const read = readArticle({ slug: article.slug, zh: article.zh, en: article.en });
    const files = read.ok ? read.files : null;
    const ids = oids.get(article.slug) ?? { zh: null, en: null };
    return {
      slug: article.slug,
      readable: read.ok,
      zh: article.zh === null ? null : { oid: ids.zh, ...(files?.zhFields ?? {}) },
      en: article.en === null ? null : { oid: ids.en, ...(files?.enFields ?? {}) },
    };
  }).sort((a, b) => ((b.zh as { date?: string } | null)?.date ?? '').localeCompare((a.zh as { date?: string } | null)?.date ?? '') || a.slug.localeCompare(b.slug));
}

/**
 * The files an undo writes and removes to take an article change back: an added article leaves with its image folder;
 * a changed one gets its files back; a deleted one comes back, its images read from the commit before the publish.
 * Main must still have what the publish wrote (undo_conflict otherwise), and nothing restored may show an image main
 * lacks.
 */
export function undoArticle(change: ArticleChange, main: MainArticle | null, folder: { name: string }[]): {
  ok: true; files: { path: string; text: string }[]; deletions: string[]; restoreImages: boolean;
} | ArticleRefusal {
  const key = articleKey(change.key);
  const paths = articlePaths(change.key);
  const wrote = change.after ? { slug: change.key, zh: change.after.zh, en: change.after.en } : null;
  if (core(main) !== core(wrote)) return { ok: false, error: 'undo_conflict', keys: [key] };
  if (!change.before) {
    // The publish added the article: it goes, with its image folder, as a whole.
    return {
      ok: true, files: [], restoreImages: false,
      deletions: [...(main?.zh !== null && main ? [paths.zh] : []), ...(main?.en !== null && main ? [paths.en] : []), ...folder.map((file) => `${paths.folder}/${file.name}`)],
    };
  }
  if (!change.after) {
    if (folder.length) return { ok: false, error: 'undo_conflict', keys: [key] };
    const files = [{ path: paths.zh, text: change.before.zh! }, ...(change.before.en !== null ? [{ path: paths.en, text: change.before.en }] : [])];
    return { ok: true, files, deletions: [], restoreImages: true };
  }
  const shown = new Set(folder.map((file) => file.name));
  if (articleImages(change.before).some((name) => !shown.has(name))) return { ok: false, error: 'undo_conflict', keys: [key], detail: 'image_missing' };
  const files: { path: string; text: string }[] = [];
  const deletions: string[] = [];
  if (change.before.zh !== change.after.zh && change.before.zh !== null) files.push({ path: paths.zh, text: change.before.zh });
  if (change.before.en !== change.after.en) {
    if (change.before.en !== null) files.push({ path: paths.en, text: change.before.en });
    else deletions.push(paths.en);
  }
  return { ok: true, files, deletions, restoreImages: false };
}
