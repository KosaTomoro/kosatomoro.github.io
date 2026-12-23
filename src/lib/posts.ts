import { getCollection, type CollectionEntry } from 'astro:content';
import { charCount, isPostSlug, limits } from './content-schema';
import { isoDateTime } from './dates';
import { localPath, tagSlug, type Locale } from '../i18n';

export { categories } from './categories';

export type Post = CollectionEntry<'blog'> & {
  locale: Locale;
  translation?: CollectionEntry<'translations'>;
};
export async function getPosts(locale: Locale = 'zh'): Promise<Post[]> {
  const [posts, translations] = await Promise.all([
    getCollection('blog', ({ data }) => !data.draft),
    getCollection('translations', ({ data }) => !data.draft),
  ]);
  // The Chinese route is a single [slug] segment, so a nested file can never get a page.
  const nested = posts.find(post => post.id.includes('/'));
  if (nested) throw new Error(`Move src/content/blog/${nested.id}.md to the top level of src/content/blog; post URLs cannot contain "/".`);
  // The file name is the article's permanent address.
  const badName = posts.find(post => !isPostSlug(post.id));
  if (badName) throw new Error(`Rename src/content/blog/${badName.id}.md: an article's file name is its address, so it must start with a letter, use only lower-case letters, digits and hyphens, have at most ${limits.post.slug} characters and not be "category" or "page".`);
  const published = new Set(posts.map(post => post.id));
  const byId = new Map(translations.filter(entry => published.has(entry.id)).map(entry => [entry.id, entry]));
  // A published article, and a published translation of one, needs text within its limit.
  const checkText = (file: string, body: string | undefined, max: number) => {
    if (!body?.trim()) throw new Error(`${file} is published but has no text.`);
    const count = charCount(body);
    if (count > max) throw new Error(`${file} has ${count} characters; an article may have at most ${max}.`);
  };
  for (const post of posts) checkText(`src/content/blog/${post.id}.md`, post.body, limits.post.body.zh);
  for (const entry of byId.values()) checkText(`src/content/en/${entry.id}.md`, entry.body, limits.post.body.en);
  return posts.flatMap((post): Post[] => {
    const translation = byId.get(post.id);
    if (locale === 'en' && !translation) return [];
    return [{
      ...post, locale, translation,
      data: locale === 'en' && translation
        ? { ...post.data, title: translation.data.title, description: translation.data.description }
        : post.data,
    }];
  }).sort((a, b) => b.data.date.localeCompare(a.data.date) || a.id.localeCompare(b.id));
}
export const postUrl = (post: Post, locale: Locale = post.locale) => localPath(`/blog/${encodeURIComponent(post.id)}/`, locale);
// Chinese pages keep the tag itself in the address; English pages use its English slug.
export const tagUrl = (tag: string, locale: Locale = 'zh') => localPath(`/tags/${encodeURIComponent(tagSlug(tag, locale))}/`, locale);
export const postTags = (posts: Post[]) => [...new Set(posts.flatMap(({ data }) => data.tags))];
// English pages render and measure the translation; everything else uses the Chinese source.
export const contentEntry = (post: Post) => post.locale === 'en' && post.translation ? post.translation : post;
// Every date shown is checked first: posts by the content schema, curiosities by data/curiosities.ts.
export const dateLabel = (date: string) => date.replaceAll('-', '.');
export function readingMinutes(post: Post) {
  // Code does not count: drop ``` and ~~~ fences, including indented ones inside lists. A fence closes
  // only on a run of the same character at least as long as the one that opened it.
  const text = (contentEntry(post).body ?? '')
    .replace(/^[ \t]*((`|~)\2{2,})[^\n]*\n[\s\S]*?^[ \t]*\1\2*[ \t]*$/gm, '')
    .replace(/\]\([^)]+\)/g, ']');
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = text.replace(/\p{Script=Han}/gu, ' ').match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return Math.max(1, Math.ceil(han / 350 + words / 220));
}
export const rssDate = (date: string) => new Date(isoDateTime(date));
