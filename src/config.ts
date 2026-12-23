// Site identity and technical settings. astro.config.mjs and scripts/check-ideas-auth.mjs load this file too, Node
// running it directly, so it stays plain data. The home page's content (avatar, intro, work history…) lives in
// src/data/profile.json.
export const site = {
  name: 'Kosa Tomoro',
  url: 'https://kosatomoro.space',
  timezone: 'Asia/Shanghai',
  github: 'https://github.com/KosaTomoro',
} as const;
