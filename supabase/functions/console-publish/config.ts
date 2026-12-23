// What the console's publish function may touch. Allowing another file is a deliberate change in three places: this
// list, the guard step in .github/workflows/deploy.yml, and a redeploy of the function (tests/console-guard.test.mjs
// checks that the first two agree, and tests/console-publish.test.mjs that the repository and origin match
// src/config.ts).
export const repository = 'KosaTomoro/kosatomoro.github.io';
export const branch = 'main';
/** The only page allowed to call the function from a browser. */
export const siteOrigin = 'https://kosatomoro.space';
/** The files a console commit may change, and nothing else. */
export const allowedPaths: readonly string[] = ['src/data/list100.json'];
/** Where each kind of draft is published. */
export const kindPaths = { list100: 'src/data/list100.json' } as const;
export type Kind = keyof typeof kindPaths;
