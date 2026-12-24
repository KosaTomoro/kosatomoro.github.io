// A copy of src/lib/categories.ts, made by scripts/sync-function-rules.mjs. Edit the original and run npm run sync:function-rules.
// The one list of categories: the content schema, the category tabs, their URLs and the English labels
// all read it, so adding a category here is the only change a new one needs.
export const categories = [
  { name: '技术', slug: 'tech', en: 'Technology' },
  { name: '生活', slug: 'life', en: 'Life' },
  { name: '书评', slug: 'book-notes', en: 'Book reviews' },
] as const;
export type CategoryName = (typeof categories)[number]['name'];
export const categoryNames = categories.map(({ name }) => name) as [CategoryName, ...CategoryName[]];
