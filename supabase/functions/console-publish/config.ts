// What the console's publish function may touch. Allowing another file, or changing the cover, avatar or article rules, is a
// deliberate change in three places: here, the guard step in .github/workflows/deploy.yml, and a redeploy of the
// function (tests/console-guard.test.mjs checks that the first two agree, and tests/console-publish.test.mjs that the
// repository and origin match src/config.ts).
export const repository = 'KosaTomoro/kosatomoro.github.io';
export const branch = 'main';
/** The only page allowed to call the function from a browser. */
export const siteOrigin = 'https://kosatomoro.space';
/** What the function answers to status, so a console page can tell this version from an older one. */
export const version = 5;
/** The data files a console commit may write, and nothing else besides articles, new covers, avatars and article images. */
export const allowedPaths: readonly string[] = ['src/data/list100.json', 'src/data/videos.json', 'src/data/curiosities.json', 'src/data/profile.json', 'src/data/tags.json'];
/** Of those, the files a commit may only change: they are always there, and a commit never adds one. */
export const changeOnlyPaths: readonly string[] = ['src/data/profile.json', 'src/data/tags.json'];
/** Where each kind of draft is published. */
export const kindPaths = { list100: 'src/data/list100.json', video: 'src/data/videos.json', fact: 'src/data/curiosities.json', profile: 'src/data/profile.json' } as const;
/** The kinds kept in one data file each; articles are files of their own. */
export type DataKind = keyof typeof kindPaths;
export type Kind = DataKind | 'article';
/**
 * Articles: src/content/blog/<slug>.md (Chinese) and src/content/en/<slug>.md (English), plain files named after their
 * address, added, changed or, for an article taken offline first, deleted with its image folder as a whole; an English
 * file alone may go (an undo of a publish that added it). English names of new tags go into src/data/tags.json.
 */
export const articles = {
  zh: 'src/content/blog',
  en: 'src/content/en',
  slug: /^[a-z][a-z0-9-]*$/,
  maxSlug: 60,
  reserved: ['category', 'page'],
  tags: 'src/data/tags.json',
} as const;
/**
 * An article's image a console commit may add: a new file in its article's own folder, named after the start of its
 * SHA-256, WebP, JPEG or GIF, 500 KB at most. The page shows it as /images/posts/<slug>/<name>. Images go only with
 * their article, the whole folder at once.
 */
export const postImages = {
  folder: 'public/images/posts',
  name: /^[0-9a-f]{12}\.(?:webp|jpg|gif)$/,
  types: { webp: 'image/webp', jpg: 'image/jpeg', gif: 'image/gif' },
  maxBytes: 512000,
} as const;
/** Deleting an article needs a sign-in this recent (the session's own sign-in time, from its token). */
export const recentSignIn = 12 * 60 * 60_000;
/**
 * A cover a console commit may add: a new file (never one changed or removed) in this folder, named after its video
 * and the start of its SHA-256, WebP or JPEG, 500 KB at most. The page shows it as /images/videos/<name>.
 */
export const covers = {
  folder: 'public/images/videos',
  name: /^[A-Za-z0-9_-]{11}-[0-9a-f]{12}\.(?:webp|jpg)$/,
  types: { webp: 'image/webp', jpg: 'image/jpeg' },
  maxBytes: 512000,
} as const;
/**
 * An avatar a console commit may add: a new file (never one changed or removed, avatar.jpg, avatar.webp and
 * avatar.avif included) in this folder, named after the start of its SHA-256, a JPEG (the social card and the
 * structured-data image) or a WebP (the page), exactly `side` pixels square, 500 KB at most. The page shows it as
 * /images/<name>.
 */
export const avatars = {
  folder: 'public/images',
  name: /^avatar-[0-9a-f]{12}\.(?:webp|jpg)$/,
  types: { webp: 'image/webp', jpg: 'image/jpeg' },
  maxBytes: 512000,
  side: 400,
} as const;
/** The private Storage bucket where a new picture waits until it is published: covers/<name>, avatars/<name>, posts/<slug>/<name>. */
export const uploadBucket = 'console-uploads';
