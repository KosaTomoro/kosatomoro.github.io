import { getCollection, type CollectionEntry } from 'astro:content';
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
  const byId = new Map(translations.map(entry => [entry.id, entry]));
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
