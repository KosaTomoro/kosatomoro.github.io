import { createClient } from '@supabase/supabase-js';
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

type IdeasDatabase = {
  public: {
    Tables: {
      ideas: { Row: Idea; Insert: never; Update: never; Relationships: [] };
    };
    Views: Record<never, never>;
    Functions: {
      is_ideas_owner: { Args: Record<never, never>; Returns: boolean };
      delete_published_idea: { Args: { p_id: string }; Returns: undefined };
      translate_idea: { Args: { p_id: string; p_body_en: string }; Returns: Idea };
      write_idea: {
        Args: { p_id: string; p_body: string; p_publish: boolean; p_revision: number | null; p_body_en?: string | null };
        Returns: Idea;
      };
    };
  };
};

export function connectIdeas(root: HTMLElement, author = false) {
  const { url, key } = root.dataset;
  if (!url || !key) return null;
  return createClient<IdeasDatabase>(url, key, {
    auth: {
      flowType: 'pkce',
      ...(author ? {} : { storageKey: 'ideas-public' }),
      persistSession: author,
      detectSessionInUrl: author,
      autoRefreshToken: author,
    },
  });
}

export type IdeasClient = NonNullable<ReturnType<typeof connectIdeas>>;

export async function signInToIdeas(client: IdeasClient, redirectTo: string) {
  const { error } = await client.auth.signInWithOAuth({ provider: 'github', options: { redirectTo } });
  if (error) throw error;
}

const ideaFields = 'id,body,revision,updated_at,published_at';
export const ideaColumns = (withEnglish = true) => withEnglish ? `${ideaFields},body_en` : ideaFields;

// The English column arrives with a migration. Until it exists, every idea is
// shown in its original language and the editor hides the second field, so a
// site deployed ahead of the database keeps working instead of failing to load.
const englishSupport = new WeakMap<IdeasClient, boolean>();
export async function ideasHaveEnglish(client: IdeasClient) {
  const cached = englishSupport.get(client);
  if (cached !== undefined) return cached;
  const { error } = await client.from('ideas').select('body_en').limit(1);
  englishSupport.set(client, !error);
  return !error;
}

type IdeaRow = Omit<Idea, 'body_en'> & { body_en?: string | null };
const normalize = (row: IdeaRow): Idea => ({ ...row, body_en: row.body_en ?? null });
export const toIdeas = (rows: unknown) => ((rows ?? []) as IdeaRow[]).map(normalize);

export async function fetchPublishedIdeas(client: IdeasClient, options: {
  limit: number; before?: Idea; withEnglish: boolean;
}) {
  const { limit, before, withEnglish } = options;
  let query = client.from('ideas').select(ideaColumns(withEnglish))
    .not('published_at', 'is', null)
    .order('published_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);
  if (before) {
    query = query.or(
      `published_at.lt.${before.published_at},and(published_at.eq.${before.published_at},id.lt.${before.id})`,
    );
  }
  const { data, error } = await query;
  if (error) throw error;
  return toIdeas(data);
}

export function ideaRow(idea: Idea, locale: Locale, originalLabel?: string) {
  const row = document.createElement('li');
  const date = document.createElement('time');
  date.dateTime = idea.published_at ?? idea.updated_at;
  date.textContent = new Intl.DateTimeFormat(htmlLanguage(locale), {
    dateStyle: 'medium', timeZone: site.timezone,
  }).format(new Date(date.dateTime));
  const english = locale === 'en' && idea.body_en;
  const body = document.createElement('p');
  body.textContent = english ? idea.body_en! : idea.body;
  body.dir = 'auto';
  if (locale === 'en' && !idea.body_en) body.lang = 'zh-CN';
  row.append(date, body);
  if (locale === 'en' && !idea.body_en && originalLabel) {
    const note = document.createElement('span');
    note.className = 'ideas-original';
    note.textContent = originalLabel;
    row.append(note);
  }
  return row;
}
