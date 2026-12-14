export const site = {
  name: 'Kosa Tomoro',
  // The home page's title is the name followed by this line in the page's language.
  tagline: { zh: '记录与思考', en: 'Notes and reflections' },
  motto: 'Read, reflect and contemplate.',
  url: 'https://kosatomoro.space',
  avatar: '/images/avatar.jpg',
  avatarSize: 400,
  birth: '2002.12',
  birthDate: '2002-12',
  // Newest first. Each job shows its period, then "company (status)", then "(role)".
  experience: [
    { period: '2025.6 — 2026.12', company: 'ByteDance', status: 'Full-time', role: 'AI4SE' },
    { period: '2024.10 — 2025.4', company: 'ByteDance', status: 'Intern', role: 'AI4SE' },
    { period: '2024.5 — 2025.9', company: 'HikVision', status: 'Intern', role: 'Software Engineer (Backend)' },
  ],
  timezone: 'Asia/Shanghai',
  github: 'https://github.com/KosaTomoro',
} as const;
