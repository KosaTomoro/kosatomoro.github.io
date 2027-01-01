// The Now pages: what the owner is focused on and the reading shelf. The content lives in now.json and comes only from
// the owner; it is checked with the rules in src/lib/now-schema.ts. While it is empty the pages are built but marked
// noindex, and nothing links to them: no navigation entry, no sitemap line, and the site's search holds articles only.
import data from './now.json';
import { checkNow, type Book } from '../lib/now-schema';

export const now = checkNow(data);
export const hasNow = now.focus.length + now.shelf.length > 0;

/** The shelf as the page lists it: the books being read, then the finished ones, each in the file's order. */
export const shelf: Book[] = [...now.shelf].sort((a, b) => Number(a.status === 'finished') - Number(b.status === 'finished'));
