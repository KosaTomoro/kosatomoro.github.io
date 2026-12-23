// Site identity and technical settings. astro.config.mjs and scripts/check-ideas-auth.mjs load this file too, Node
// running it directly, so it stays plain data. The home page's content (avatar, intro, work history…) lives in
// src/data/profile.json.
export const site = {
  name: 'Kosa Tomoro',
  url: 'https://kosatomoro.space',
  timezone: 'Asia/Shanghai',
  github: 'https://github.com/KosaTomoro',
} as const;

// The GitHub repository that builds and deploys the site. The console reads its Actions runs (GitHub's public API,
// without credentials); only the console page reads this, at build time, so no page script carries it.
export const repository = 'KosaTomoro/kosatomoro.github.io';
