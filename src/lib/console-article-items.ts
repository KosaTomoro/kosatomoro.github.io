// How the console names an article's change outside its editor: in the publish sheet's undo question and in 发布记录,
// by the Chinese title of what it became (or what it was, for a deletion).
import { articleCopy } from './console-copy';
import { readFile, zhFields } from './console-rules/article-files.ts';

/** An article's change in words, named by its Chinese title (from what it became, or what it was when it went). */
export function describeArticle(item: { key: string; change: string; before: unknown; after: unknown }) {
  const files = (item.after ?? item.before) as { zh?: string | null } | null;
  const read = files?.zh ? readFile(files.zh) : null;
  const title = read?.ok ? zhFields(read.file).fields.title : item.key;
  return (articleCopy.describe[item.change] ?? articleCopy.describe.edit)(title || item.key);
}
