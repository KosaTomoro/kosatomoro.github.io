// What the rules for the content files only a pull request changes have in common: built-schema.ts (the home pages' Built
// section) and now-schema.ts (the Now pages). They are kept apart from content-schema.ts, whose rules the console, its
// publish function and kosa-admin carry copies of, so a change to them needs neither a redeploy nor a release.
// Plain TypeScript with full import paths, so Node's own type stripping (tests/page-schema.test.mjs) can load it.
import { charCount, type Bilingual } from './content-schema.ts';

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const show = (value: unknown) => JSON.stringify(value) ?? String(value);
export const fail = (subject: string, problem: string): never => { throw new Error(`${subject} ${problem}.`); };

export function onlyKeys(subject: string, value: Record<string, unknown>, keys: readonly string[]) {
  const unknown = Object.keys(value).find((key) => !keys.includes(key));
  if (unknown !== undefined) fail(subject, `has a field the site does not use: "${unknown}" (expected ${keys.join(', ')})`);
}

/** A text in both languages, neither blank, padded with spaces or over its limit. */
export function both(subject: string, field: string, value: unknown, limit: { zh: number; en: number }): Bilingual {
  if (!isObject(value)) return fail(subject, `needs ${field} in Chinese and English ({ "zh": …, "en": … })`);
  onlyKeys(`${subject} ${field}`, value, ['zh', 'en']);
  const read = (locale: 'zh' | 'en', language: string) => {
    const text = value[locale];
    if (typeof text !== 'string' || !text.trim()) return fail(subject, `needs ${field} in ${language}`);
    if (text !== text.trim()) fail(subject, `has spaces around ${field} in ${language}`);
    if (charCount(text) > limit[locale]) fail(subject, `needs ${field} in ${language} in ${limit[locale]} characters or fewer, not ${charCount(text)}`);
    return text;
  };
  return { zh: read('zh', 'Chinese'), en: read('en', 'English') };
}

export function list(subject: string, value: unknown, most: number) {
  if (!Array.isArray(value)) return fail(subject, 'must be a list (a JSON array)');
  if (value.length > most) fail(subject, `may hold at most ${most} entries, not ${value.length}`);
  return value as unknown[];
}
