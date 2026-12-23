// The home page's content: the title line, the site description, the motto, the personal line, the welcome and
// intro paragraphs, the avatar, the birth month and the work history. It lives in profile.json and is checked with
// the rules in src/lib/content-schema.ts. The name and the other identity fields stay in src/config.ts, and the
// page's labels (关于我, 出生于, 工作经历…) in src/i18n.ts.
import data from './profile.json';
import { checkProfile, monthLabel } from '../lib/content-schema';

export const profile = checkProfile(data);

/** The birth month as the page writes it (2002.12) and as its datetime (2002-12). */
export const birth = { label: monthLabel(profile.birth), datetime: profile.birth };

/** The work history newest first, each job with the period the page shows: 2025.6 — 2026.12. */
export const experience = [...profile.experience]
  .sort((a, b) => b.start.localeCompare(a.start))
  .map((job) => ({ ...job, period: `${monthLabel(job.start)} — ${monthLabel(job.end)}` }));
