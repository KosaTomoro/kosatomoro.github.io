// 没用的小玩意 · 小知识: small facts, each with a date and a Chinese and an English topic, title and body. The entries
// live in curiosities.json; a blank line in a body starts a new paragraph. This module checks every entry with the
// rules in src/lib/content-schema.ts and gives the page the ones to show.
import entries from './curiosities.json';
import { checkCuriosities, type Curiosity } from '../lib/content-schema';

export type { Curiosity };

/** The facts on the site: every entry not marked hidden. A hidden one keeps its id taken. */
export const curiosities: Curiosity[] = checkCuriosities(entries).filter((entry) => !entry.hidden);

// Newest first. The number shown beside a fact is its position here, not its id, so ids need not be consecutive.
export const orderedCuriosities = [...curiosities].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
