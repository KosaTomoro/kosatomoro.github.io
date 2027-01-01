import type { User } from '@supabase/supabase-js';
import { getLocale, ideasCopy } from '../i18n';
import { connectIdeas, signInToIdeas, type IdeasClient } from './ideas-client';
import { fetchPublishedIdeas, ideaColumns, ideaRow, ideasEndpoint, type Idea } from './ideas-timeline';

// The console (src/lib/console.ts) runs the editor as its Ideas section and follows it through these: the owner's
// panel opening once the owner is signed in and the ideas have loaded, closing on sign-out, any change to the fields
// or the editor's state, and the ideas table changing through the editor (a draft saved or deleted, an idea published,
// translated or deleted), after which the console reads its counts again.
export type EditorHooks = { opened?: (user: User) => void; closed?: () => void; changed?: () => void; written?: () => void };
export type IdeasEditor = {
  client: IdeasClient;
  /** Whether the fields hold text that has not been saved. */
  unsaved: () => boolean;
  /** Asks in the editor's alert; resolves true for the action. */
  confirm: (question: string, action: string, cancel: string) => Promise<boolean>;
};

export function initializeIdeasEditor(root: HTMLElement, hooks: EditorHooks = {}): IdeasEditor | null {
  const connection = connectIdeas(root);
  const publicEndpoint = ideasEndpoint(root);
  if (!connection || !publicEndpoint) return null;
  const client = connection;
  const endpoint = publicEndpoint;

  const locale = getLocale(location.pathname);
  const t = ideasCopy(locale);
  const form = root.querySelector<HTMLFormElement>('form.ideas-compose')!;
  const input = root.querySelector<HTMLTextAreaElement>('#ideas-body')!;
  const englishInput = root.querySelector<HTMLTextAreaElement>('#ideas-body-en')!;
  const composeLabel = root.querySelector<HTMLElement>('[data-compose-label]')!;
  const authStatus = root.querySelector<HTMLElement>('[data-auth-status]')!;
  const feedback = root.querySelector<HTMLElement>('[data-feedback]')!;
  const panel = root.querySelector<HTMLElement>('[data-owner-panel]')!;
  const login = root.querySelector<HTMLButtonElement>('[data-login]')!;
  const logout = root.querySelector<HTMLButtonElement>('[data-logout]')!;
  const save = root.querySelector<HTMLButtonElement>('[data-save]')!;
  const publish = root.querySelector<HTMLButtonElement>('[data-publish]')!;
  const saveTranslation = root.querySelector<HTMLButtonElement>('[data-save-translation]')!;
  const newIdea = root.querySelector<HTMLButtonElement>('[data-new]')!;
  const draftsList = root.querySelector<HTMLUListElement>('[data-drafts]')!;
  const feed = root.querySelector<HTMLUListElement>('[data-feed]')!;
  const draftStatus = root.querySelector<HTMLElement>('[data-draft-status]')!;
  const deleteStatus = root.querySelector<HTMLElement>('[data-delete-status]')!;
  const confirmDialog = root.querySelector<HTMLDialogElement>('[data-confirm-dialog]')!;
  const confirmQuestion = root.querySelector<HTMLElement>('[data-confirm-question]')!;
  const confirmCancel = root.querySelector<HTMLButtonElement>('[data-confirm-cancel]')!;
  const confirmAction = root.querySelector<HTMLButtonElement>('[data-confirm-action]')!;
  const draftsHeading = root.querySelector<HTMLElement>('#ideas-drafts')!;
  const recentHeading = root.querySelector<HTMLElement>('#ideas-recent')!;
  const emptyDrafts = root.querySelector<HTMLElement>('[data-empty-drafts]')!;
  const emptyFeed = root.querySelector<HTMLElement>('[data-empty-feed]')!;
  const recentLimit = 10;
  let drafts: Idea[] = [];
  let recent: Idea[] = [];
  const deleting = new Set<string>();
  let answer: ((confirmed: boolean) => void) | undefined;
  let editing: Idea | undefined;
  let translating: Idea | undefined;
  let newId: string | undefined;
  // The text as last loaded or saved, to tell whether the fields hold unsaved work.
  let loaded = { body: '', english: '' };
  let saving = false;
  let signedOut = false;

  function syncControls() {
    const hasBody = !!input.value.trim();
    const hasEnglish = !!englishInput.value.trim();
    save.disabled = publish.disabled = saving || !hasBody || !!translating;
    saveTranslation.disabled = saving || !hasEnglish;
    input.readOnly = saving || !!translating;
    englishInput.readOnly = saving;
    newIdea.hidden = !editing && !translating;
    newIdea.disabled = saving;
    save.hidden = publish.hidden = !!translating;
    saveTranslation.hidden = !translating;
    hooks.changed?.();
  }

  function fill(body: string, english: string) {
    input.value = body;
    englishInput.value = english;
    loaded = { body, english };
  }

  const unsaved = () =>
    input.value.trim() !== loaded.body.trim() || englishInput.value.trim() !== loaded.english.trim();

  function confirm(question: string, action: string, cancel: string) {
    confirmQuestion.textContent = question;
    confirmAction.textContent = action;
    confirmCancel.textContent = cancel;
    confirmDialog.returnValue = 'cancel';
    confirmDialog.showModal();
    return new Promise<boolean>(resolve => { answer = resolve; });
  }

  confirmDialog.addEventListener('close', () => {
    const resolve = answer;
    answer = undefined;
    resolve?.(confirmDialog.returnValue === 'confirm' && !signedOut);
  });

  // Loading another idea replaces both fields, so unsaved text needs a yes first.
  async function mayReplaceText() {
    return !unsaved() || await confirm(t.confirmDiscard, t.discard, t.keepText);
  }

  function resetCompose() {
    editing = undefined;
    translating = undefined;
    newId = undefined;
    fill('', '');
    composeLabel.textContent = t.write;
    syncControls();
  }

  async function edit(idea?: Idea) {
    if (saving || !(await mayReplaceText()) || saving || signedOut) return;
    translating = undefined;
    editing = idea;
    newId = undefined;
    fill(idea?.body ?? '', idea?.body_en ?? '');
    composeLabel.textContent = t.write;
    feedback.textContent = idea ? t.editing : '';
    render();
    input.focus();
  }

  async function translate(idea: Idea) {
    if (saving || !(await mayReplaceText()) || saving || signedOut) return;
    translating = idea;
    editing = undefined;
    newId = undefined;
    fill(idea.body, idea.body_en ?? '');
    composeLabel.textContent = t.editEnglish;
    feedback.textContent = t.translationHint;
    render();
    englishInput.focus();
  }

  function englishPreview(idea: Idea) {
    const paragraph = document.createElement('p');
    paragraph.className = 'ideas-en';
    if (idea.body_en) {
      paragraph.textContent = idea.body_en;
      paragraph.lang = 'en';
    } else {
      paragraph.textContent = t.noEnglish;
      paragraph.classList.add('is-empty');
    }
    return paragraph;
  }

  function actionButton(label: string, onClick: () => void) {
    const button = document.createElement('button');
    button.className = 'ideas-edit';
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  // The row whose text is in the fields loses its edit button and says so instead.
  function markCurrent(row: HTMLLIElement) {
    row.setAttribute('aria-current', 'true');
    const label = document.createElement('span');
    label.className = 'ideas-current';
    label.textContent = t.current;
    row.append(label);
  }

  function deleteButton(idea: Idea) {
    const draft = idea.published_at === null;
    const button = actionButton(t.delete, async () => {
      const question = draft ? t.confirmDeleteDraft : t.confirmDelete;
      if (await confirm(question, t.confirmDeleteAction, t.cancelDelete)) void deleteIdea(idea, button);
    });
    // Destructive: red, with a trash glyph (ideas.css).
    button.classList.add('ideas-delete');
    button.disabled = deleting.has(idea.id);
    return button;
  }

  function render() {
    emptyDrafts.hidden = drafts.length > 0;
    emptyFeed.hidden = recent.length > 0;
    // The editor always reads the Chinese original as the source text; the
    // English version gets its own preview line underneath.
    const source = (idea: Idea) => ideaRow({ ...idea, body_en: null }, locale);
    draftsList.replaceChildren(...drafts.map(idea => {
      const row = source(idea);
      row.append(englishPreview(idea));
      if (editing?.id === idea.id) markCurrent(row);
      else row.append(actionButton(t.edit, () => void edit(idea)));
      row.append(deleteButton(idea));
      return row;
    }));
    feed.replaceChildren(...recent.map(idea => {
      const row = source(idea);
      row.append(englishPreview(idea));
      if (translating?.id === idea.id) markCurrent(row);
      else row.append(actionButton(idea.body_en ? t.editEnglish : t.addEnglish, () => void translate(idea)));
      row.append(deleteButton(idea));
      return row;
    }));
    syncControls();
  }

  async function deleteIdea(idea: Idea, button: HTMLButtonElement) {
    if (deleting.has(idea.id)) return;
    const draft = idea.published_at === null;
    const status = draft ? draftStatus : deleteStatus;
    const heading = draft ? draftsHeading : recentHeading;
    deleting.add(idea.id);
    button.disabled = true;
    status.textContent = t.loading;
    try {
      // A draft was never public and is removed for good. A published idea is
      // hidden from everyone but stays in the table.
      const { error } = draft
        ? await client.rpc('delete_draft_idea', { p_id: idea.id })
        : await client.rpc('delete_published_idea', { p_id: idea.id });
      if (error) throw error;
      if (signedOut) return;
      if (draft) drafts = drafts.filter(item => item.id !== idea.id);
      else recent = recent.filter(item => item.id !== idea.id);
      if (editing?.id === idea.id || translating?.id === idea.id) {
        resetCompose();
        feedback.textContent = '';
      }
      status.textContent = draft ? t.draftDeleted : t.deleted;
      hooks.written?.();
    } catch (error) {
      if (signedOut) return;
      if (draft && (error as { code?: string } | null)?.code === '40001') {
        // Published from another device in the meantime: it is no longer a draft to delete.
        drafts = drafts.filter(item => item.id !== idea.id);
        status.textContent = t.publishedElsewhere;
        hooks.written?.();
      } else {
        status.textContent = t.deleteError;
      }
    } finally {
      deleting.delete(idea.id);
      if (!signedOut) {
        const restoreFocus = document.activeElement === button || document.activeElement === document.body;
        render();
        if (restoreFocus) heading.focus();
      }
    }
  }

  async function load() {
    try {
      // initialize() returns the result of the start-up the client has already run,
      // including a failed sign-in callback: ?error= from GitHub or a failed code exchange.
      const init = await client.auth.initialize();
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      if (!data.session) {
        login.hidden = false;
        authStatus.textContent = init.error ? t.loginError : t.loginPrompt;
        return;
      }

      logout.hidden = false;
      const owner = await client.rpc('is_ideas_owner');
      if (owner.error) throw owner.error;
      if (owner.data !== true) {
        authStatus.textContent = t.forbidden;
        return;
      }

      const [privateResult, published] = await Promise.all([
        client.from('ideas').select(ideaColumns).is('published_at', null)
          .order('updated_at', { ascending: false }),
        fetchPublishedIdeas(endpoint, { limit: recentLimit }),
      ]);
      if (privateResult.error) throw privateResult.error;
      if (signedOut) return;
      drafts = privateResult.data;
      recent = published;
      render();
      authStatus.textContent = '';
      panel.hidden = false;
      hooks.opened?.(data.session.user);
    } catch {
      if (!signedOut) authStatus.textContent = t.loadError;
    }
  }

  login.addEventListener('click', async () => {
    login.disabled = true;
    try {
      await signInToIdeas(client, location.origin + location.pathname);
    } catch {
      login.disabled = false;
      authStatus.textContent = t.loginError;
    }
  });
  // A successful click leaves for GitHub with the button disabled, and a page
  // restored from the back/forward cache keeps that state.
  addEventListener('pageshow', event => {
    if (event.persisted) login.disabled = false;
  });

  logout.addEventListener('click', async () => {
    // Signing out empties the fields, so unsaved text needs a yes first, as everywhere else.
    if (unsaved() && !(await confirm(t.confirmDiscard, t.discard, t.keepText))) return;
    logout.disabled = true;
    try {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw error;
    } catch {
      logout.disabled = false;
      authStatus.textContent = t.logoutError;
    }
  });

  client.auth.onAuthStateChange(event => {
    if (event !== 'SIGNED_OUT') return;
    signedOut = true;
    confirmDialog.close('cancel');
    panel.hidden = true;
    resetCompose();
    drafts = [];
    recent = [];
    draftStatus.textContent = '';
    deleteStatus.textContent = '';
    render();
    logout.hidden = true;
    login.hidden = false;
    login.disabled = false;
    authStatus.textContent = t.loginPrompt;
    hooks.closed?.();
  });

  input.addEventListener('input', () => {
    feedback.textContent = '';
    syncControls();
  });
  englishInput.addEventListener('input', () => {
    feedback.textContent = '';
    syncControls();
  });
  const submitOnShortcut = (event: KeyboardEvent) => {
    if (event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return;
    event.preventDefault();
    if (saving || panel.hidden) return;
    const target = translating ? saveTranslation : publish;
    if (!target.hidden && !target.disabled) form.requestSubmit(target);
  };
  input.addEventListener('keydown', submitOnShortcut);
  englishInput.addEventListener('keydown', submitOnShortcut);
  newIdea.addEventListener('click', () => void edit());

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || panel.hidden) return;

    if (translating) {
      const english = englishInput.value.trim();
      if (!english) return;
      saving = true;
      syncControls();
      feedback.textContent = t.loading;
      try {
        const { data, error } = await client.rpc('translate_idea', { p_id: translating.id, p_body_en: english });
        if (signedOut) return;
        if (error || !data) {
          feedback.textContent = t.writeError;
          return;
        }
        recent = recent.map(item => item.id === data.id ? { ...item, body_en: data.body_en } : item);
        resetCompose();
        feedback.textContent = t.translationSaved;
        hooks.written?.();
        render();
      } catch {
        if (!signedOut) feedback.textContent = t.writeError;
      } finally {
        saving = false;
        syncControls();
      }
      return;
    }

    const body = input.value.trim();
    if (!body) return;
    const english = englishInput.value.trim();
    const makePublic = event.submitter === publish;
    saving = true;
    syncControls();
    feedback.textContent = t.loading;
    try {
      const id = editing?.id ?? (newId ??= crypto.randomUUID());
      const { data: saved, error } = await client.rpc('write_idea', {
        p_id: id,
        p_body: body,
        p_publish: makePublic,
        p_revision: editing?.revision ?? null,
        p_body_en: english || null,
      });
      if (signedOut) return;
      if (error || !saved) {
        feedback.textContent = error?.code === '40001' ? t.conflict : t.writeError;
        return;
      }

      const others = drafts.filter(idea => idea.id !== id);
      newId = undefined;
      if (makePublic) {
        drafts = others;
        recent = [saved, ...recent.filter(idea => idea.id !== id)].slice(0, recentLimit);
        resetCompose();
        feedback.textContent = t.sent;
      } else {
        // The saved draft stays listed, first, and marked as the one being edited.
        // It carries the new revision, so saving it again does not report a conflict.
        drafts = [saved, ...others];
        editing = saved;
        fill(saved.body, saved.body_en ?? '');
        feedback.textContent = t.saved;
      }
      hooks.written?.();
      render();
    } catch {
      if (!signedOut) feedback.textContent = t.writeError;
    } finally {
      saving = false;
      syncControls();
    }
  });

  void load();
  return { client, unsaved, confirm };
}
