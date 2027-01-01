// The rules for src/data/now.json: what the owner is focused on and the reading shelf of the Now pages.
import { isCalendarMonth, isPostSlug, type Bilingual } from './content-schema.ts';
import { both, fail, isObject, list, onlyKeys, show } from './page-checks.ts';

export type ShelfStatus = 'reading' | 'finished';
export type Book = {
  status: ShelfStatus;
  title: Bilingual;
  author: Bilingual;
  /** What the owner says of it, in a line. Without one the page shows the book alone. */
  note?: Bilingual;
  /** The slug of a published article about it. */
  post?: string;
};
export type Now = {
  /** The month the page was last true, YYYY-MM. Empty content has none. */
  updated?: string;
  focus: Bilingual[];
  shelf: Book[];
};

/** The longest each text may be, in characters, and the most entries each list may hold. */
export const nowLimits = { focus: 6, focusText: { zh: 100, en: 240 }, shelf: 24, title: { zh: 50, en: 120 }, author: { zh: 40, en: 80 }, note: { zh: 80, en: 200 } } as const;

/** src/data/now.json. With no focus and no book it is empty, and the Now pages stay out of the site's navigation. */
export function checkNow(value: unknown): Now {
  const file = 'src/data/now.json';
  if (!isObject(value)) return fail(file, 'must be a JSON object');
  onlyKeys(file, value, ['updated', 'focus', 'shelf']);
  const focus = list(`${file} "focus"`, value.focus, nowLimits.focus).map((entry, index) => both(file, `focus ${index + 1}`, entry, nowLimits.focusText));
  const shelf = list(`${file} "shelf"`, value.shelf, nowLimits.shelf).map((entry, index): Book => {
    const subject = `${file} book ${index + 1}`;
    if (!isObject(entry)) return fail(subject, 'must be an object');
    onlyKeys(subject, entry, ['status', 'title', 'author', 'note', 'post']);
    const { status, post } = entry;
    if (status !== 'reading' && status !== 'finished') return fail(subject, `needs the status reading or finished, not ${show(status)}`);
    if (post !== undefined && (typeof post !== 'string' || !isPostSlug(post))) return fail(subject, `needs "post" to be an article's slug, not ${show(post)}`);
    return {
      status,
      title: both(subject, 'a title', entry.title, nowLimits.title),
      author: both(subject, 'an author', entry.author, nowLimits.author),
      ...(entry.note !== undefined ? { note: both(subject, 'a note', entry.note, nowLimits.note) } : {}),
      ...(post !== undefined ? { post } : {}),
    };
  });
  const updated = value.updated;
  if (focus.length + shelf.length === 0) {
    if (updated !== undefined) fail(file, 'has an "updated" month but nothing that was updated');
    return { focus, shelf };
  }
  if (typeof updated !== 'string' || !isCalendarMonth(updated)) return fail(file, `needs the month it was updated written YYYY-MM, not ${show(updated)}`);
  return { updated, focus, shelf };
}
