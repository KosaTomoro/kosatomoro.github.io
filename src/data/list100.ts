// List100: the owner's confirmed goals. The entries live in list100.json; IDs are 1 to 100 and never change once
// published, hidden entries included. This module checks every entry with the rules in src/lib/content-schema.ts.
import entries from './list100.json';
import { checkLifeList, type LifeItem, type LifeStatus } from '../lib/content-schema';

export type { LifeItem, LifeStatus };

/** The goals on the site: every entry not marked hidden. A hidden one keeps its ID taken. */
export const lifeList: LifeItem[] = checkLifeList(entries).filter((item) => !item.hidden);

// Display order: finished first, then in progress, then not started, each group in ID order.
// The page and the cell grid number entries by their position here, so the numbering always
// runs 1, 2, 3… and changing a status moves an entry without touching any ID.
const statusRank: Record<LifeStatus, number> = { done: 0, doing: 1, todo: 2 };
export const orderedLifeList: LifeItem[] = [...lifeList].sort(
  (a, b) => statusRank[a.status] - statusRank[b.status] || a.id - b.id,
);
