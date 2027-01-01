// The rules for src/data/built.json: the works the home pages show under Built.
import type { Bilingual } from './content-schema.ts';
import { both, fail, isObject, list, onlyKeys, show } from './page-checks.ts';

export type Work = {
  title: Bilingual;
  summary: Bilingual;
  /** What it is made of, in a word or two each. */
  parts: Bilingual[];
  /** Where it can be seen: a public https address. */
  link: string;
};

/** The longest each text may be, in characters, and the most entries each list may hold. */
export const builtLimits = { works: 5, title: { zh: 24, en: 60 }, summary: { zh: 120, en: 280 }, parts: 4, part: { zh: 16, en: 32 } } as const;

/** src/data/built.json: the works, in the order the home pages show them. */
export function checkBuilt(value: unknown): Work[] {
  return list('src/data/built.json', value, builtLimits.works).map((entry, index): Work => {
    const subject = `src/data/built.json entry ${index + 1}`;
    if (!isObject(entry)) return fail(subject, 'must be an object');
    onlyKeys(subject, entry, ['title', 'summary', 'parts', 'link']);
    const link = entry.link;
    if (typeof link !== 'string' || !/^https:\/\/[^\s/]+\.[^\s/]+(?:\/\S*)?$/.test(link)) return fail(subject, `needs "link" to be a public https address, not ${show(link)}`);
    return {
      title: both(subject, 'a title', entry.title, builtLimits.title),
      summary: both(subject, 'a summary', entry.summary, builtLimits.summary),
      parts: list(`${subject} "parts"`, entry.parts ?? [], builtLimits.parts).map((part, at) => both(subject, `part ${at + 1}`, part, builtLimits.part)),
      link,
    };
  });
}
