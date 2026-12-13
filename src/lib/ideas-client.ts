// Only the editor imports this module: it is the one page that needs supabase-js
// for GitHub sign-in and the owner-only functions.
import { createClient } from '@supabase/supabase-js';
import type { Idea } from './ideas-timeline';

type IdeasDatabase = {
  public: {
    Tables: {
      ideas: { Row: Idea; Insert: never; Update: never; Relationships: [] };
    };
    Views: Record<never, never>;
    Functions: {
      is_ideas_owner: { Args: Record<never, never>; Returns: boolean };
      delete_draft_idea: { Args: { p_id: string }; Returns: undefined };
      delete_published_idea: { Args: { p_id: string }; Returns: undefined };
      translate_idea: { Args: { p_id: string; p_body_en: string }; Returns: Idea };
      // The database defaults p_body_en to null, which clears the English text.
      // Requiring it here makes every save state the English text it keeps.
      write_idea: {
        Args: { p_id: string; p_body: string; p_publish: boolean; p_revision: number | null; p_body_en: string | null };
        Returns: Idea;
      };
    };
  };
};

export function connectIdeas(root: HTMLElement) {
  const { url, key } = root.dataset;
  if (!url || !key) return null;
  return createClient<IdeasDatabase>(url, key, { auth: { flowType: 'pkce' } });
}

export type IdeasClient = NonNullable<ReturnType<typeof connectIdeas>>;

export async function signInToIdeas(client: IdeasClient, redirectTo: string) {
  const { error } = await client.auth.signInWithOAuth({ provider: 'github', options: { redirectTo } });
  if (error) throw error;
}
