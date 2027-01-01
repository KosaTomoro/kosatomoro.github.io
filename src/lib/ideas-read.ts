// Reading published ideas: one plain PostgREST request, and how an idea reads in each language. The public timeline
// (ideas-timeline.ts) and the home pages (AboutPage.astro) share this module, so both load all of it: keep the i18n
// dictionary and @supabase/supabase-js out.
import { site } from '../config';

export type Idea = {
  id: string;
  body: string;
  body_en: string | null;
  revision: number;
  updated_at: string;
  published_at: string | null;
};

export const ideaColumns = 'id,body,body_en,revision,updated_at,published_at';
const originalColumns = 'id,body,revision,updated_at,published_at';

// body_en arrives with the English migration. Until it has run, PostgREST
// rejects the column as undefined (42703), and the timeline asks again without
// it, so every idea shows its original. Only that error means the column is
// missing: anything else may be transient and is thrown for the caller's load
// error and Retry rather than taken as "no English".
let withEnglish = true;

async function isUndefinedColumn(response: Response) {
  if (response.ok) return false;
  const body: unknown = await response.json().catch(() => null);
  return (body as { code?: unknown } | null)?.code === '42703';
}

export type IdeasEndpoint = { url: string; key: string };

export function ideasEndpoint(root: HTMLElement): IdeasEndpoint | null {
  const { url, key } = root.dataset;
  return url && key ? { url, key } : null;
}

// Newest first. `before` continues after the last idea of the previous page.
// A publishable key travels in the apikey header only: it is not a JWT, so it
// must not be sent as `Authorization: Bearer`.
export async function fetchPublishedIdeas({ url, key }: IdeasEndpoint, options: {
  limit: number; before?: Idea;
}) {
  const { limit, before } = options;
  const query = new URLSearchParams({
    select: ideaColumns,
    published_at: 'not.is.null',
    order: 'published_at.desc,id.desc',
    limit: String(limit),
  });
  if (before?.published_at) {
    const at = before.published_at;
    query.set('or', `(published_at.lt.${at},and(published_at.eq.${at},id.lt.${before.id}))`);
  }
  const request = (select: string) => {
    query.set('select', select);
    return fetch(`${url}/rest/v1/ideas?${query}`, {
      headers: { apikey: key, accept: 'application/json' },
    });
  };
  let response = await request(withEnglish ? ideaColumns : originalColumns);
  if (withEnglish && await isUndefinedColumn(response)) {
    withEnglish = false;
    response = await request(originalColumns);
  }
  if (!response.ok) throw new Error(`Ideas request failed with status ${response.status}`);
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error('Ideas response was not a list');
  type IdeaRow = Omit<Idea, 'body_en'> & { body_en?: string | null };
  return (rows as IdeaRow[]).map((row): Idea => ({ ...row, body_en: row.body_en ?? null }));
}

/** The idea's text on a page in this language: its English version on English pages, else the Chinese original. */
export function ideaText(idea: Idea, locale: 'zh' | 'en') {
  const english = locale === 'en' && idea.body_en ? idea.body_en : null;
  return { text: english ?? idea.body, original: locale === 'en' && !english };
}

/** The day an idea was published, in the site's time zone, as the page's language writes it. */
export function ideaDate(idea: Idea, language: string) {
  const datetime = idea.published_at ?? idea.updated_at;
  return { datetime, label: new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: site.timezone }).format(new Date(datetime)) };
}
