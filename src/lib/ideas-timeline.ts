// The public timeline makes one read request, so it talks to PostgREST with a
// plain fetch. Keep @supabase/supabase-js out of this module: the timeline page
// bundles everything imported here.
import { site } from '../config';
import { htmlLanguage, type Locale } from '../i18n';

export type Idea = {
  id: string;
  body: string;
  body_en: string | null;
  revision: number;
  updated_at: string;
  published_at: string | null;
};

export const ideaColumns = 'id,body,body_en,revision,updated_at,published_at';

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
  const response = await fetch(`${url}/rest/v1/ideas?${query}`, {
    headers: { apikey: key, accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Ideas request failed with status ${response.status}`);
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new Error('Ideas response was not a list');
  return rows as Idea[];
}

export function ideaRow(idea: Idea, locale: Locale, originalLabel?: string) {
  const row = document.createElement('li');
  const date = document.createElement('time');
  date.dateTime = idea.published_at ?? idea.updated_at;
  date.textContent = new Intl.DateTimeFormat(htmlLanguage(locale), {
    dateStyle: 'medium', timeZone: site.timezone,
  }).format(new Date(date.dateTime));
  const english = locale === 'en' && idea.body_en ? idea.body_en : null;
  const body = document.createElement('p');
  body.textContent = english ?? idea.body;
  body.dir = 'auto';
  if (locale === 'en' && !english) body.lang = 'zh-CN';
  row.append(date, body);
  if (locale === 'en' && !english && originalLabel) {
    const note = document.createElement('span');
    note.className = 'ideas-original';
    note.textContent = originalLabel;
    row.append(note);
  }
  return row;
}
