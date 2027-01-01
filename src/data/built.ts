// What the owner has built, for the home pages. The entries live in built.json, in the order they are shown, and are
// checked with the rules in src/lib/built-schema.ts. Only works the owner names go there.
import entries from './built.json';
import { checkBuilt } from '../lib/built-schema';

export const works = checkBuilt(entries);
