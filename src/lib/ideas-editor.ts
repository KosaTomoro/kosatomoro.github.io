import { getLocale, ideasCopy } from '../i18n';
import {
  connectIdeas, fetchPublishedIdeas, ideaColumns, ideaRow, ideasHaveEnglish, signInToIdeas, toIdeas,
  type Idea,
} from './ideas-client';

export function initializeIdeasEditor(root: HTMLElement) {
  const connection = connectIdeas(root, true);
  if (!connection) return;
  const client = connection;

  const locale = getLocale(location.pathname);
  const t = ideasCopy(locale);
  const form = root.querySelector<HTMLFormElement>('form')!;
  const input = root.querySelector<HTMLTextAreaElement>('#ideas-body')!;
  const englishInput = root.querySelector<HTMLTextAreaElement>('#ideas-body-en')!;
  const englishField = root.querySelector<HTMLElement>('[data-english-field]')!;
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
  const deleteStatus = root.querySelector<HTMLElement>('[data-delete-status]')!;
  const deleteDialog = root.querySelector<HTMLDialogElement>('[data-delete-dialog]')!;
  const recentHeading = root.querySelector<HTMLElement>('#ideas-recent')!;
  const emptyDrafts = root.querySelector<HTMLElement>('[data-empty-drafts]')!;
  const emptyFeed = root.querySelector<HTMLElement>('[data-empty-feed]')!;
  const recentLimit = 10;
  let drafts: Idea[] = [];
  let recent: Idea[] = [];
  const deleting = new Set<string>();
  let pendingDelete: { idea: Idea; button: HTMLButtonElement } | undefined;
  let editing: Idea | undefined;
  let translating: Idea | undefined;
  let newId: string | undefined;
  let saving = false;
  let signedOut = false;
  let withEnglish = false;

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
  }

  function resetCompose() {
    editing = undefined;
    translating = undefined;
    newId = undefined;
    input.value = '';
    englishInput.value = '';
    composeLabel.textContent = t.write;
    syncControls();
  }

  function edit(idea?: Idea) {
    if (saving) return;
    translating = undefined;
    editing = idea;
    newId = undefined;
    input.value = idea?.body ?? '';
    englishInput.value = idea?.body_en ?? '';
    composeLabel.textContent = t.write;
    feedback.textContent = idea ? t.editing : '';
    syncControls();
    input.focus();
  }

  function translate(idea: Idea) {
    if (saving) return;
    translating = idea;
    editing = undefined;
    newId = undefined;
    input.value = idea.body;
    englishInput.value = idea.body_en ?? '';
    composeLabel.textContent = t.editEnglish;
    feedback.textContent = t.translationHint;
    syncControls();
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

  function render() {
    emptyDrafts.hidden = drafts.length > 0;
    emptyFeed.hidden = recent.length > 0;
    // The editor always reads the Chinese original as the source text; the
    // English version gets its own preview line underneath.
    const source = (idea: Idea) => ideaRow({ ...idea, body_en: null }, locale);
    draftsList.replaceChildren(...drafts.map(idea => {
      const row = source(idea);
      const button = document.createElement('button');
      button.className = 'ideas-edit';
      button.type = 'button';
      button.textContent = t.edit;
      button.addEventListener('click', () => edit(idea));
      if (withEnglish) row.append(englishPreview(idea));
      row.append(button);
      return row;
    }));
    feed.replaceChildren(...recent.map(idea => {
      const row = source(idea);
      if (withEnglish) {
        row.append(englishPreview(idea));
        const translation = document.createElement('button');
        translation.className = 'ideas-edit';
        translation.type = 'button';
        translation.textContent = idea.body_en ? t.editEnglish : t.addEnglish;
        translation.addEventListener('click', () => translate(idea));
        row.append(translation);
      }
      const button = document.createElement('button');
      button.className = 'ideas-edit';
      button.type = 'button';
      button.textContent = t.delete;
      button.disabled = deleting.has(idea.id);
      button.addEventListener('click', () => {
        pendingDelete = { idea, button };
        deleteDialog.returnValue = 'cancel';
        deleteDialog.showModal();
      });
      row.append(button);
      return row;
    }));
    syncControls();
  }

  async function deleteIdea(idea: Idea, button: HTMLButtonElement) {
    if (deleting.has(idea.id)) return;
    deleting.add(idea.id);
    button.disabled = true;
    deleteStatus.textContent = t.loading;
    try {
      const { error } = await client.rpc('delete_published_idea', { p_id: idea.id });
      if (error) throw error;
      if (signedOut) return;
      recent = recent.filter(item => item.id !== idea.id);
      if (translating?.id === idea.id) resetCompose();
      deleteStatus.textContent = t.deleted;
    } catch {
      if (!signedOut) deleteStatus.textContent = t.deleteError;
    } finally {
      deleting.delete(idea.id);
      if (!signedOut) {
        const restoreFocus = document.activeElement === button || document.activeElement === document.body;
        render();
        if (restoreFocus) recentHeading.focus();
      }
    }
  }

  deleteDialog.addEventListener('close', () => {
    const pending = pendingDelete;
    pendingDelete = undefined;
    if (pending && deleteDialog.returnValue === 'delete' && !signedOut) {
      void deleteIdea(pending.idea, pending.button);
    }
  });

  async function load() {
    try {
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      if (!data.session) {
        login.hidden = false;
        authStatus.textContent = location.search.includes('error=') ? t.loginError : t.loginPrompt;
        return;
      }

      logout.hidden = false;
      const owner = await client.rpc('is_ideas_owner');
      if (owner.error) throw owner.error;
      if (owner.data !== true) {
        authStatus.textContent = t.forbidden;
        return;
      }

      withEnglish = await ideasHaveEnglish(client);
      englishField.hidden = !withEnglish;
      const [privateResult, publicResult] = await Promise.all([
        client.from('ideas').select(ideaColumns(withEnglish)).is('published_at', null)
          .order('updated_at', { ascending: false }),
        fetchPublishedIdeas(client, { limit: recentLimit, withEnglish }),
      ]);
      if (privateResult.error) throw privateResult.error;
      if (signedOut) return;
      drafts = toIdeas(privateResult.data);
      recent = publicResult;
      render();
      authStatus.textContent = '';
      panel.hidden = false;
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

  logout.addEventListener('click', async () => {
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
    deleteDialog.close('cancel');
    panel.hidden = true;
    resetCompose();
    drafts = [];
    recent = [];
    deleteStatus.textContent = '';
    render();
    logout.hidden = true;
    login.hidden = false;
    login.disabled = false;
    authStatus.textContent = t.loginPrompt;
  });

  input.addEventListener('input', () => {
    feedback.textContent = '';
    syncControls();
  });
  englishInput.addEventListener('input', () => {
    feedback.textContent = '';
    syncControls();
  });
  newIdea.addEventListener('click', () => edit());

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
        recent = recent.map(item => item.id === data.id ? { ...item, body_en: data.body_en ?? null } : item);
        resetCompose();
        feedback.textContent = t.translationSaved;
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
      const { data, error } = await client.rpc('write_idea', {
        p_id: id,
        p_body: body,
        p_publish: makePublic,
        p_revision: editing?.revision ?? null,
        ...(withEnglish ? { p_body_en: english || null } : {}),
      });
      if (signedOut) return;
      if (error || !data) {
        feedback.textContent = error?.code === '40001' ? t.conflict : t.writeError;
        return;
      }

      const saved = { ...data, body_en: data.body_en ?? null } as Idea;
      drafts = drafts.filter(idea => idea.id !== id);
      newId = undefined;
      if (makePublic) {
        recent = [saved, ...recent.filter(idea => idea.id !== id)].slice(0, recentLimit);
        resetCompose();
        feedback.textContent = t.sent;
      } else {
        editing = saved;
        input.value = saved.body;
        englishInput.value = saved.body_en ?? '';
        feedback.textContent = t.saved;
      }
      render();
    } catch {
      if (!signedOut) feedback.textContent = t.writeError;
    } finally {
      saving = false;
      syncControls();
    }
  });

  void load();
}
