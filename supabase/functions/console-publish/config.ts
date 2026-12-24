// What the console's publish function may touch. Allowing another file, or changing the cover rule, is a deliberate
// change in three places: here, the guard step in .github/workflows/deploy.yml, and a redeploy of the function
// (tests/console-guard.test.mjs checks that the first two agree, and tests/console-publish.test.mjs that the
// repository and origin match src/config.ts).
export const repository = 'KosaTomoro/kosatomoro.github.io';
export const branch = 'main';
/** The only page allowed to call the function from a browser. */
export const siteOrigin = 'https://kosatomoro.space';
/** What the function answers to status, so a console page can tell this version from an older one. */
export const version = 3;
/** The data files a console commit may change, and nothing else besides new covers. */
export const allowedPaths: readonly string[] = ['src/data/list100.json', 'src/data/videos.json', 'src/data/curiosities.json'];
/** Where each kind of draft is published. */
export const kindPaths = { list100: 'src/data/list100.json', video: 'src/data/videos.json', fact: 'src/data/curiosities.json' } as const;
export type Kind = keyof typeof kindPaths;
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
/** The private Storage bucket where a new cover waits until it is published, under covers/<name>. */
export const uploadBucket = 'console-uploads';
