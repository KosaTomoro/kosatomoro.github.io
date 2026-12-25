// 关于 in the console (src/components/console/AboutSection.astro and the preview sheet in Sheets.astro): the home page's
// profile and avatar. Until publishing is set up, or while the publish function or the database is a step behind, it
// leaves the read-only view in place and says which step is missing. Once both are there, the fields show main's profile
// with the owner's draft over it: every change is saved as a private draft two seconds after typing stops (at once for a
// click), a draft that comes back to what main has is dropped, and the profile can be neither taken offline nor deleted.
// A new avatar is cropped square and encoded here and kept private until it is published (console-covers.ts). The
// preview shows the home page's real component and styles filled with what is on the screen, in either language, at
// phone, tablet and desktop widths.
import { aboutCopy as a, publishCopy as p } from './console-copy';
import { about as concerns, quiesce, sameGoal, type Draft, type Profile, type Publishing } from './console-publish';
import {
  avatarFileName, dataAddress, decodeImage, encodeAvatar, previewUpload, retireUploads, startCropper, uploadImage,
} from './console-covers';
import {
  avatarFile, avatarPath, checkJob, checkProfileFields, describeProfile, jobFields, languages, profileLine, profileText,
  sortJobs, textProblem, tidyProfile, type Job, type Language,
} from './console-profile';
import { isCalendarMonth, limits, monthLabel } from './console-rules/content-schema.ts';
import { el, formatter, rove } from './console-dom';
import type { PendingChange } from './console-curiosities';

type Options = {
  confirm: (question: string, action: string, cancel: string) => Promise<boolean>;
  /** Opens the publish sheet with only these items ticked (kind:key). */
  publish: (keys: string[]) => void;
  /** What to say while a publish is taking the profile live, or its outcome is being checked. */
  mark: () => string | null;
  /** Unsaved changes appeared or went. */
  changed: () => void;
  timeZone?: string;
};
export type AboutEditor = { pending: () => PendingChange[]; unsaved: () => boolean; flush: () => Promise<void>; render: () => void; stop: () => void };

type Session = {
  draftId: string; revision: number | null; base: Profile; working: Profile;
  dirty: boolean; saving: Promise<void> | null; again: boolean; failed: boolean; conflict: boolean;
  /** A save of this draft was sent: it may be in the database even when no answer said so. */
  sent: boolean;
  savedAt: number | null; timer?: ReturnType<typeof setTimeout>;
};

const say = (element: HTMLElement, text: string) => { if (element.textContent !== text) element.textContent = text; };
const monthText = (month: string) => (isCalendarMonth(month) ? monthLabel(month) : month);
const languageTag = { zh: 'zh-CN', en: 'en' } as const;
const previewWidths = [390, 768, 1440];

export function startAbout(root: HTMLElement, publishing: Publishing, options: Options): AboutEditor {
  const $ = <T extends HTMLElement>(scope: ParentNode, hook: string) => scope.querySelector<T>(`[${hook}]`)!;
  const section = $(root, 'data-about');
  const notice = $(section, 'data-about-notice');
  const readOnlyText = notice.textContent ?? '';
  const staticView = $(section, 'data-about-static');
  const editorView = $(section, 'data-about-editor');
  const state = $(section, 'data-about-state');
  const previewButton = $<HTMLButtonElement>(section, 'data-about-preview');
  const discardButton = $<HTMLButtonElement>(section, 'data-about-discard');
  const publishButton = $<HTMLButtonElement>(section, 'data-about-publish');
  const alertBox = $(section, 'data-about-alert');
  const alertText = $(section, 'data-about-alert-text');
  const alertActions = $(section, 'data-about-alert-actions');
  const staleNote = $(section, 'data-about-stale');
  const deletedWrap = $(section, 'data-about-deleted-wrap');
  const deletedList = $(section, 'data-about-deleted');
  const inputs = new Map([...editorView.querySelectorAll<HTMLInputElement>('[data-about-input]')].map((input) => [input.dataset.aboutInput!, input]));
  const introLists = Object.fromEntries(languages.map((language) => [language, $<HTMLOListElement>(section, `data-intro-list="${language}"`)])) as Record<Language, HTMLOListElement>;
  const introAdd = Object.fromEntries(languages.map((language) => [language, $<HTMLButtonElement>(section, `data-intro-add="${language}"`)])) as Record<Language, HTMLButtonElement>;
  const jobList = $<HTMLOListElement>(section, 'data-job-list');
  const jobAdd = $<HTMLButtonElement>(section, 'data-job-add');
  const jobEmpty = $(section, 'data-job-empty');
  const { at, clock } = formatter(options.timeZone);

  let session: Session | null = null;
  let lastMain: Profile | null = null;
  let stopped = false;
  let busy = false;
  let focused = false;
  let uid = 0;
  const cleaning = new Set<string>();
  /** Controls the owner has left once: an empty one says what is missing from then on. */
  const touched = new WeakSet<Element>();

  const ready = () => {
    const setup = publishing.setup;
    return setup.state === 'ready' && setup.about.state === 'ready' ? setup.about : null;
  };
  const blocked = () => publishing.setup.state === 'ready' && (publishing.setup.bypass === 'never' || publishing.setup.bypass === 'pull_requests_only');
  const draftNow = () => publishing.draftsOf<Profile>('profile')[0] ?? null;

  function renderNotice() {
    const setup = publishing.setup;
    const live = ready();
    const stuck = !!live && publishing.stuckOf('profile');
    notice.dataset.tone = setup.state === 'off' || (setup.state === 'ready' && setup.about.state === 'off') || (live && blocked()) || stuck ? 'warn' : '';
    if (setup.state === 'checking') say(notice, p.checking);
    else if (setup.state === 'off') say(notice, `${p.paused.includes(setup.reason) ? p.pausedLead : p.offLead}${p.off[setup.reason] ?? p.off.unknown}${p.offTail}`);
    else if (setup.about.state === 'off') {
      say(notice, `${setup.about.reason === 'main_invalid' ? a.mainInvalid : a.off(setup.about.steps.map((step) => a.steps[step]))}${a.offTail}`);
    } else say(notice, stuck ? p.stuck : blocked() ? p.bypass : a.readyNote);
    staticView.hidden = !!live;
    editorView.hidden = !live;
  }

  function showAlert(text: string, actions = false) {
    alertText.textContent = text;
    alertActions.hidden = !actions;
    alertBox.hidden = false;
  }

  // --- The form ---------------------------------------------------------------------------------------------------
  const areas = (language: Language) => [...introLists[language].querySelectorAll('textarea')];
  const jobItems = () => [...jobList.querySelectorAll<HTMLLIElement>('[data-job]')];
  const jobControl = (item: Element, field: string) => item.querySelector<HTMLInputElement>(`[data-job-input="${field}"]`)!;
  const readJob = (item: Element) => Object.fromEntries(jobFields.map((field) => [field, jobControl(item, field).value])) as Job;

  function counterAndError(control: HTMLInputElement | HTMLTextAreaElement, counter: HTMLElement | null, error: HTMLElement | null, problem: string) {
    const show = !!problem && (control.value !== '' || touched.has(control));
    if (error) say(error, show ? problem : '');
    if (show) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
    if (counter) {
      const length = [...control.value.trim()].length;
      say(counter, `${length}/${counter.dataset.max}`);
      counter.dataset.over = String(length > Number(counter.dataset.max));
    }
  }

  function introItem(language: Language, value: string) {
    const id = `about-intro-${language}-${uid += 1}`;
    const area = el('textarea', {
      id, rows: '4', lang: languageTag[language], 'data-intro-input': language, maxlength: String(limits.profile.intro[language] * 4),
      'aria-describedby': `${id}-count ${id}-error`,
    });
    area.value = value;
    return el('li', { class: 'console-field', 'data-intro-item': '' },
      el('label', { for: id }, ''), area,
      el('p', { class: 'console-field-foot' },
        el('span', { class: 'console-field-error', id: `${id}-error`, 'data-intro-error': '' }),
        el('span', { class: 'console-field-count', id: `${id}-count`, 'data-intro-count': '', 'data-max': String(limits.profile.intro[language]) })),
      el('button', { type: 'button', class: 'text-link console-danger console-about-remove', 'data-intro-remove': '' }, '删除这一段'));
  }
  function numberIntro(language: Language) {
    [...introLists[language].children].forEach((item, index) => {
      item.querySelector('label')!.textContent = `第 ${index + 1} 段`;
      const remove = item.querySelector<HTMLButtonElement>('[data-intro-remove]')!;
      remove.hidden = introLists[language].children.length < 2;
      remove.setAttribute('aria-label', `删除${language === 'zh' ? '中文' : '英文'}第 ${index + 1} 段`);
    });
    introAdd[language].disabled = introLists[language].children.length >= limits.profile.paragraphs;
  }

  function jobItem(job: Job) {
    const id = `about-job-${uid += 1}`;
    const field = (name: keyof Job, label: string, type: 'month' | 'text', max = 0) => {
      const control = el('input', {
        id: `${id}-${name}`, type, 'data-job-input': name, autocomplete: 'off', 'aria-describedby': `${id}-${name}-error`,
        ...(type === 'month' ? { placeholder: 'YYYY-MM' } : { maxlength: String(max * 4) }),
      });
      control.value = job[name];
      return el('div', { class: 'console-field' }, el('label', { for: `${id}-${name}` }, label), control,
        el('p', { class: 'console-field-foot' },
          el('span', { class: 'console-field-error', id: `${id}-${name}-error`, 'data-job-error': name }),
          type === 'month' ? null : el('span', { class: 'console-field-count', 'data-job-count': name, 'data-max': String(max) })));
    };
    return el('li', { class: 'console-job', 'data-job': '' },
      el('div', { class: 'console-job-dates' }, field('start', '开始', 'month'), field('end', '结束', 'month')),
      el('div', { class: 'console-job-text' },
        field('company', '公司', 'text', limits.profile.company), field('status', '状态', 'text', limits.profile.jobStatus),
        field('role', '职位', 'text', limits.profile.role)),
      el('div', { class: 'console-job-foot' },
        el('span', { class: 'console-fine', 'data-job-period': '' }),
        el('button', { type: 'button', class: 'text-link console-danger console-about-remove', 'data-job-remove': '' }, '删除这段经历')));
  }
  function numberJobs() {
    jobItems().forEach((item, index) => {
      item.setAttribute('aria-label', `第 ${index + 1} 段经历`);
      item.querySelector('[data-job-remove]')!.setAttribute('aria-label', `删除第 ${index + 1} 段经历`);
    });
    jobAdd.disabled = jobItems().length >= limits.profile.jobs;
    jobEmpty.hidden = !!jobItems().length;
  }
  /** Newest first by start, once the owner has left a job: moving a card while it is typed in would pull it away. */
  function reorderJobs() {
    const items = jobItems();
    const sorted = sortJobs(items.map((item) => ({ item, start: jobControl(item, 'start').value }))).map((entry) => entry.item);
    if (sorted.every((item, index) => item === items[index])) return;
    const active = document.activeElement as HTMLElement | null;
    jobList.append(...sorted);
    numberJobs();
    if (active && jobList.contains(active)) active.focus({ preventScroll: true });
  }

  /** The fields filled from a profile; only called when nothing typed would be lost. */
  function fill(profile: Profile) {
    const values: Record<string, string> = {
      'tagline.zh': profile.tagline.zh, 'tagline.en': profile.tagline.en, 'description.zh': profile.description.zh,
      'description.en': profile.description.en, 'personalLine.zh': profile.personalLine.zh, 'personalLine.en': profile.personalLine.en,
      'welcome.zh': profile.welcome.zh, 'welcome.en': profile.welcome.en, motto: profile.motto, birth: profile.birth,
    };
    for (const [key, input] of inputs) if (input.value !== values[key]) input.value = values[key] ?? '';
    for (const language of languages) {
      const current = areas(language).map((area) => area.value);
      if (!sameGoal(current, profile.intro[language])) introLists[language].replaceChildren(...profile.intro[language].map((paragraph) => introItem(language, paragraph)));
      numberIntro(language);
    }
    if (!sameGoal(jobItems().map(readJob), profile.experience)) jobList.replaceChildren(...profile.experience.map(jobItem));
    numberJobs();
  }

  /** The profile as the fields have it now. */
  function read(s: Session): Profile {
    const value = (key: string) => inputs.get(key)!.value;
    const pair = (field: string) => ({ zh: value(`${field}.zh`), en: value(`${field}.en`) });
    return {
      tagline: pair('tagline'), description: pair('description'), motto: value('motto'), personalLine: pair('personalLine'), welcome: pair('welcome'),
      intro: { zh: areas('zh').map((area) => area.value), en: areas('en').map((area) => area.value) },
      avatar: s.working.avatar, birth: value('birth'), experience: jobItems().map(readJob),
    };
  }

  // --- The session: the draft on the screen ------------------------------------------------------------------------
  function begin(draft: Draft<Profile> | null, main: Profile) {
    clearTimeout(session?.timer);
    const working = tidyProfile(draft?.data ?? main, main);
    session = {
      draftId: draft?.id ?? crypto.randomUUID(), revision: draft?.revision ?? null, base: draft ? draft.base ?? main : main,
      working, dirty: false, saving: null, again: false, failed: false, conflict: false, sent: false,
      savedAt: draft ? Date.parse(draft.updated_at) : null,
    };
    alertBox.hidden = true;
    // What was said about an avatar upload belongs to what the screen showed before.
    say(avatarStatus, '');
    fill(working);
  }

  /** Brings the screen up to main and the drafts, unless something typed here would be lost. */
  function sync(main: Profile) {
    const latest = draftNow();
    const s = session;
    if (s && (s.dirty || s.saving || s.conflict || busy)) return;
    // The screen waits while such a draft is dropped; one that will not go is shown, with 放弃修改.
    if (latest && sameGoal(tidyProfile(latest.data, main), main)) {
      if (!cleaning.has(latest.id)) {
        cleaning.add(latest.id);
        void publishing.tidyAway(latest.id);
      }
      if (!publishing.stuck(latest.id)) return;
    }
    const value = tidyProfile(latest ? latest.data : main, main);
    const same = s && (latest ? s.draftId === latest.id && s.revision === latest.revision : s.revision === null) && sameGoal(s.working, value);
    if (same) s.base = latest ? latest.base ?? main : main;
    else begin(latest, main);
  }

  function renderDeleted(main: Profile) {
    const deleted = draftNow() ? [] : publishing.deletedOf<Profile>('profile').filter((draft) => !sameGoal(tidyProfile(draft.data, main), main));
    deletedWrap.hidden = !deleted.length;
    deletedList.replaceChildren(...deleted.map((draft) => {
      const restore = el('button', { class: 'ideas-edit', type: 'button' }, '恢复');
      restore.addEventListener('click', async () => {
        restore.disabled = true;
        if (await publishing.restore(draft.id)) {
          session = null;
          render();
        } else {
          restore.disabled = false;
          restore.replaceWith(el('span', { class: 'console-fine' }, a.restored));
        }
      });
      return el('li', { class: 'console-row' },
        el('div', { class: 'console-row-main' }, el('h3', {}, describeProfile(main, tidyProfile(draft.data, main))),
          el('p', { class: 'console-meta' }, el('span', {}, `删除于 ${at(draft.deleted_at!)}`))),
        restore);
    }));
  }

  function renderState() {
    const s = session;
    const main = lastMain;
    if (!s || !main) return;
    const value = s.working;
    const problems = checkProfileFields(value, main, s.base);
    const problemOf = (field: string) => problems.find((problem) => problem.field === field)?.message ?? '';
    for (const [key, input] of inputs) {
      const counter = editorView.querySelector<HTMLElement>(`[data-about-count="${key}"]`);
      const error = editorView.querySelector<HTMLElement>(`[data-about-error="${key}"]`);
      counterAndError(input, counter, error, problemOf(key));
    }
    for (const language of languages) {
      [...introLists[language].children].forEach((item, index) => {
        const area = item.querySelector('textarea')!;
        counterAndError(area, item.querySelector('[data-intro-count]'), item.querySelector('[data-intro-error]'),
          textProblem(area.value, limits.profile.intro[language], `简介第 ${index + 1} 段`, language === 'zh' ? '字' : '个字符'));
      });
    }
    for (const item of jobItems()) {
      const job = readJob(item);
      const found = checkJob({ ...job, company: job.company.trim(), status: job.status.trim(), role: job.role.trim() });
      for (const field of jobFields) {
        counterAndError(jobControl(item, field), item.querySelector(`[data-job-count="${field}"]`), item.querySelector(`[data-job-error="${field}"]`),
          found.find((problem) => problem.field === field)?.message ?? '');
      }
      say(item.querySelector<HTMLElement>('[data-job-period]')!, isCalendarMonth(job.start) && isCalendarMonth(job.end) ? `页面上显示为 ${monthLabel(job.start)} — ${monthLabel(job.end)}` : '');
    }
    say($(section, 'data-about-error="avatar"'), problemOf('avatar'));
    say($(section, 'data-birth-label'), isCalendarMonth(value.birth) ? `页面上显示为 ${monthLabel(value.birth)}` : '');

    const pending = !sameGoal(value, main);
    const saving = s.conflict ? '没有保存' : s.saving ? p.saving : s.failed ? p.saveFailed : s.dirty ? p.editing
      : !pending ? p.same : s.savedAt ? p.saved(clock(s.savedAt)) : p.editing;
    say(state, [pending ? p.marks.changed : '已上线', options.mark(), saving, problemOf('list')].filter(Boolean).join(' · '));
    discardButton.hidden = !pending && s.revision === null;
    publishButton.disabled = !pending || !!problems.length || s.conflict || !ready() || blocked();
    staleNote.hidden = !(s.revision !== null && pending && !sameGoal(s.base, main));
    renderAvatar();
  }

  function edited() {
    const s = session;
    const main = lastMain;
    if (!s || !main || s.conflict) return;
    s.working = tidyProfile(read(s), main);
    s.dirty = true;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => void save(), 2000);
    renderState();
    options.changed();
  }

  /** Saves what the screen holds now; a save already under way is followed by one more. */
  async function save(): Promise<void> {
    const s = session;
    const main = lastMain;
    if (!s || !main) return;
    clearTimeout(s.timer);
    if (s.saving) {
      s.again = true;
      return s.saving;
    }
    if (!s.dirty || s.conflict) return;
    s.dirty = false;
    s.failed = false;
    const data = s.working;
    renderState();
    s.saving = (async () => {
      if (sameGoal(data, main)) {
        if (s.revision !== null) {
          if (await publishing.remove(s.draftId)) {
            s.revision = null;
            s.sent = false;
            s.draftId = crypto.randomUUID();
            s.savedAt = null;
            s.base = main;
          } else {
            s.dirty = true;
            s.failed = true;
          }
        }
        return;
      }
      s.sent = true;
      const result = await publishing.save<Profile>({ id: s.draftId, kind: 'profile', key: 'profile', data, base: s.base, revision: s.revision });
      if (result.ok) {
        s.revision = result.draft.revision;
        s.savedAt = Date.now();
        return;
      }
      s.dirty = true;
      if (!result.conflict) {
        s.failed = true;
        return;
      }
      s.conflict = true;
      if (session === s) showAlert(p.conflict, true);
    })().finally(() => {
      s.saving = null;
      if (session === s) renderState();
      options.changed();
      if (s.again) {
        s.again = false;
        if (s.dirty && session === s) void save();
      } else if (s.failed && session === s) {
        s.timer = setTimeout(() => void save(), 5000);
      }
    });
    return s.saving;
  }

  /** Saves until nothing on the screen is unsaved, or a save fails or is refused. */
  async function flush(): Promise<void> {
    const s = session;
    if (!s) return;
    clearTimeout(s.timer);
    while (session === s && lastMain && (s.saving || (s.dirty && !s.conflict))) {
      await (s.saving ?? save());
      if (s.failed || s.conflict) return;
    }
  }

  async function loadLatest() {
    await publishing.reload();
    const main = ready()?.profile;
    if (!main) return;
    lastMain = main;
    session = null;
    begin(draftNow(), main);
    renderState();
  }

  // --- Events ------------------------------------------------------------------------------------------------------
  const isControl = (target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement =>
    target instanceof HTMLElement && target.matches('[data-about-input], [data-intro-input], [data-job-input]');
  // Typing in a field counts it as visited, so one just emptied says what is missing while the cursor is still in it.
  editorView.addEventListener('input', (event) => {
    if (!isControl(event.target)) return;
    touched.add(event.target);
    edited();
  });
  editorView.addEventListener('change', (event) => { if (isControl(event.target)) edited(); });
  // One paragraph per box: Return does not start another (添加一段 does). Return while choosing an IME candidate is left.
  editorView.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && event.target instanceof HTMLTextAreaElement && event.target.matches('[data-intro-input]')) event.preventDefault();
  });
  editorView.addEventListener('focusin', () => {
    if (focused) return;
    focused = true;
    publishing.editing('profile', 'profile');
  });
  editorView.addEventListener('focusout', (event) => {
    const control = event.target;
    if (isControl(control)) {
      touched.add(control);
      if (control.type !== 'month' && control.value !== control.value.trim()) {
        control.value = control.value.trim();
        edited();
      } else renderState();
    }
    const item = (event.target as Element).closest?.('[data-job]');
    if (item && !item.contains(event.relatedTarget as Node | null)) setTimeout(reorderJobs);
    if (!editorView.contains(event.relatedTarget as Node | null)) {
      focused = false;
      publishing.editing(null, 'profile');
    }
  });
  editorView.addEventListener('click', (event) => {
    const button = (event.target as Element).closest?.('button');
    if (!button) return;
    const language = languages.find((item) => introAdd[item] === button);
    if (language) {
      if (introLists[language].children.length >= limits.profile.paragraphs) return;
      const item = introItem(language, '');
      introLists[language].append(item);
      numberIntro(language);
      item.querySelector('textarea')!.focus();
      edited();
    } else if (button.matches('[data-intro-remove]')) {
      const list = button.closest('ol')!;
      const which = languages.find((item) => introLists[item] === list)!;
      const index = [...list.children].indexOf(button.closest('[data-intro-item]')!);
      button.closest('[data-intro-item]')!.remove();
      numberIntro(which);
      (areas(which)[Math.min(index, areas(which).length - 1)] ?? introAdd[which]).focus();
      edited();
      void save();
    } else if (button === jobAdd) {
      if (jobItems().length >= limits.profile.jobs) return;
      const item = jobItem({ start: '', end: '', company: '', status: '', role: '' });
      jobList.append(item);
      numberJobs();
      jobControl(item, 'start').focus();
      edited();
    } else if (button.matches('[data-job-remove]')) {
      const items = jobItems();
      const index = items.indexOf(button.closest('[data-job]')!);
      items[index].remove();
      numberJobs();
      const next = jobItems()[Math.min(index, jobItems().length - 1)];
      (next ? jobControl(next, 'start') : jobAdd).focus();
      edited();
      void save();
    }
  });

  $(section, 'data-about-load').addEventListener('click', () => void loadLatest());
  $(section, 'data-about-copy').addEventListener('click', async () => {
    if (!session) return;
    try {
      await navigator.clipboard.writeText(profileText(session.working));
      showAlert(`${p.conflict}${p.copied}。`, true);
    } catch {
      showAlert(`${p.conflict}复制没有成功，请手动选中文字复制。`, true);
    }
  });
  discardButton.addEventListener('click', async () => {
    const s = session;
    const main = lastMain;
    if (!s || !main) return;
    if (!(await options.confirm(a.discard, '放弃修改', '继续编辑'))) return;
    const unsaved = await quiesce(s);
    const gone = await publishing.discard<Profile>({ id: s.draftId, sent: s.sent || s.revision !== null, kind: 'profile', key: 'profile' });
    if (!gone.ok) {
      // Nothing was given up: what was typed is still to be saved.
      s.dirty ||= unsaved;
      showAlert(p.discardFailed);
      if (s.dirty) void save();
      return;
    }
    begin(gone.left, lastMain ?? main);
    if (gone.left) showAlert(p.discardLeft);
    renderState();
    options.changed();
  });
  publishButton.addEventListener('click', async () => {
    const s = session;
    if (!s) return;
    await flush();
    if (session !== s || s.conflict || s.failed) return;
    options.publish(['profile:profile']);
  });

  // --- The avatar --------------------------------------------------------------------------------------------------
  const avatarImage = $<HTMLImageElement>(section, 'data-avatar-preview');
  const avatarWaiting = $(section, 'data-avatar-waiting');
  const avatarNote = $(section, 'data-avatar-note');
  const avatarStatus = $(section, 'data-avatar-status');
  const choose = $<HTMLButtonElement>(section, 'data-avatar-choose');
  const adjust = $<HTMLButtonElement>(section, 'data-avatar-adjust');
  const restoreAvatar = $<HTMLButtonElement>(section, 'data-avatar-restore');
  const file = $<HTMLInputElement>(section, 'data-avatar-file');
  const cropBox = $(section, 'data-avatar-crop');
  const cropper = startCropper($<HTMLCanvasElement>(section, 'data-avatar-canvas'), $<HTMLInputElement>(section, 'data-avatar-zoom'));
  let lastPicture: HTMLImageElement | null = null;
  // Avatar files waiting in the private bucket, by name, as data: addresses: read once, or kept from the picture just encoded.
  const addresses = new Map<string, string>();
  const reads = new Map<string, Promise<string | null>>();

  /** Where a file of the avatar can be shown from: the picture kept here, main's file, or the private upload. */
  async function addressOf(path: string): Promise<string | null> {
    const name = avatarFile(path);
    const kept = addresses.get(name);
    if (kept) return kept;
    if (ready()?.avatars.includes(name)) return path;
    let read = reads.get(name);
    if (!read) {
      read = previewUpload(publishing.client, `avatars/${name}`).then((address) => {
        if (address) addresses.set(name, address);
        else reads.delete(name);
        return address;
      });
      reads.set(name, read);
    }
    return read;
  }

  let shownAvatar = '';
  function renderAvatar() {
    const s = session;
    const live = ready();
    if (!s || !live) return;
    const changed = !sameGoal(s.working.avatar, live.profile.avatar);
    say(avatarNote, changed ? a.avatar.pending : a.avatar.current);
    restoreAvatar.hidden = !changed;
    adjust.hidden = !lastPicture || !changed;
    adjust.disabled = choose.disabled = restoreAvatar.disabled = busy || s.conflict;
    const path = s.working.avatar.webp ?? s.working.avatar.jpg;
    if (path === shownAvatar) return;
    shownAvatar = path;
    void addressOf(path).then((address) => {
      if (stopped || shownAvatar !== path) return;
      if (address) {
        avatarImage.src = address;
        avatarImage.hidden = false;
        avatarWaiting.hidden = true;
      } else {
        avatarImage.hidden = true;
        avatarWaiting.hidden = false;
        shownAvatar = '';
      }
    });
  }
  // A file main has but the site has not deployed yet.
  avatarImage.addEventListener('error', () => {
    avatarImage.hidden = true;
    avatarWaiting.hidden = false;
  });

  function setAvatar(s: Session, avatar: Profile['avatar']) {
    const previous = s.working.avatar;
    s.working = { ...s.working, avatar };
    s.dirty = true;
    clearTimeout(s.timer);
    renderState();
    options.changed();
    void save();
    void retire(s, previous, avatar);
  }

  /** The files a newer avatar replaced leave the bucket once the draft naming the newer one is saved (retireUploads). */
  async function retire(s: Session, old: Profile['avatar'], now: Profile['avatar']) {
    const paths = (avatar: Profile['avatar'] | undefined) => [avatar?.jpg, avatar?.webp].filter((path): path is string => !!path).map((path) => `avatars/${avatarFile(path)}`);
    const current = new Set(paths(now));
    await retireUploads(publishing.client, paths(old).filter((path) => !current.has(path)), {
      settled: async () => {
        for (let round = 0; round < 20 && (s.saving || s.again || s.dirty) && !s.conflict && !s.failed; round += 1) {
          await (s.saving ?? (session === s && s.dirty ? flush() : new Promise((done) => setTimeout(done, 250)))).catch(() => {});
        }
      },
      saved: () => {
        const draft = draftNow();
        return draft ? sameGoal(draft.data?.avatar, now) : sameGoal(now, lastMain?.avatar);
      },
      named: (path) => [...publishing.draftsOf<Profile>('profile'), ...publishing.deletedOf<Profile>('profile')].some((draft) => paths(draft.data?.avatar).includes(path))
        || paths(s.working.avatar).includes(path),
      onMain: (path) => !!ready()?.avatars.includes(path.slice('avatars/'.length)),
    });
  }

  async function keep(image: HTMLImageElement) {
    const s = session;
    if (!s || busy || !ready()) return;
    const crop = cropper.rect();
    cropBox.hidden = true;
    cropper.clear();
    busy = true;
    renderAvatar();
    try {
      say(avatarStatus, a.avatar.encoding);
      const encoded = await encodeAvatar(image, crop);
      say(avatarStatus, a.avatar.uploading);
      const jpg = await avatarFileName(encoded.jpg);
      const webp = encoded.webp ? await avatarFileName(encoded.webp) : null;
      await uploadImage(publishing.client, 'avatars', jpg, encoded.jpg);
      if (encoded.webp && webp) await uploadImage(publishing.client, 'avatars', webp, encoded.webp);
      if (session !== s) return;
      addresses.set(jpg, dataAddress(encoded.jpg));
      if (encoded.webp && webp) addresses.set(webp, dataAddress(encoded.webp));
      lastPicture = image;
      busy = false;
      setAvatar(s, { jpg: avatarPath(jpg), ...(webp ? { webp: avatarPath(webp) } : {}), size: 400 });
      say(avatarStatus, a.avatar.uploaded(Math.max(1, Math.round((encoded.webp ?? encoded.jpg).bytes.length / 1024)), !!webp));
    } catch (error) {
      say(avatarStatus, (error as Error)?.message === 'too_large' ? a.avatar.tooLarge : a.avatar.failed);
    } finally {
      busy = false;
      renderState();
    }
  }

  choose.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (!chosen) return;
    try {
      const image = await decodeImage(chosen);
      cropBox.hidden = false;
      cropper.start(image);
      say(avatarStatus, '');
    } catch (error) {
      say(avatarStatus, (error as Error)?.message === 'svg' ? a.avatar.svg : a.avatar.unreadable);
    }
  });
  $(section, 'data-avatar-use').addEventListener('click', () => {
    const image = cropper.picture;
    if (!image) return;
    void keep(image);
    choose.focus({ preventScroll: true });
  });
  $(section, 'data-avatar-cancel').addEventListener('click', () => {
    cropBox.hidden = true;
    cropper.clear();
    choose.focus({ preventScroll: true });
  });
  adjust.addEventListener('click', () => {
    if (!lastPicture) return;
    cropBox.hidden = false;
    cropper.start(lastPicture);
  });
  restoreAvatar.addEventListener('click', () => {
    const s = session;
    const main = lastMain;
    if (!s || !main || busy) return;
    say(avatarStatus, '');
    setAvatar(s, main.avatar);
    choose.focus({ preventScroll: true });
  });

  // --- The preview -------------------------------------------------------------------------------------------------
  const sheet = $<HTMLDialogElement>(root, 'data-about-preview-sheet');
  const stage = $(sheet, 'data-preview-stage');
  const localeGroup = $(sheet, 'data-preview-locale');
  const widthGroup = $(sheet, 'data-preview-width');
  const stylesheet = sheet.dataset.previewCss!;
  const siteName = sheet.dataset.siteName!;
  let previewLanguage: Language = 'zh';
  let previewWidth = 1440;
  let frame: HTMLIFrameElement | null = null;

  const check = (group: HTMLElement, value: string) => {
    for (const button of group.querySelectorAll<HTMLButtonElement>('[role="radio"]')) button.setAttribute('aria-checked', String(button.value === value));
  };
  const syncLocale = rove(localeGroup, (value) => chooseLanguage(value as Language));
  const syncWidth = rove(widthGroup, (value) => chooseWidth(Number(value)));
  function chooseLanguage(language: Language) {
    previewLanguage = language;
    check(localeGroup, language);
    syncLocale();
    void drawPreview();
  }
  function chooseWidth(width: number) {
    if (!previewWidths.includes(width)) return;
    previewWidth = width;
    check(widthGroup, String(width));
    syncWidth();
    void drawPreview();
  }
  for (const button of localeGroup.querySelectorAll<HTMLButtonElement>('[role="radio"]')) button.addEventListener('click', () => chooseLanguage(button.value as Language));
  for (const button of widthGroup.querySelectorAll<HTMLButtonElement>('[role="radio"]')) button.addEventListener('click', () => chooseWidth(Number(button.value)));

  /** The page's styles come with the frame; the component's markup is the template the console's page holds. */
  function fillPreview(doc: Document, value: Profile, language: Language, image: string | null) {
    const template = root.querySelector<HTMLTemplateElement>(`template[data-about-template="${language}"]`)!;
    const page = doc.querySelector<HTMLElement>('.about-page')!;
    page.replaceChildren(doc.importNode(template.content, true));
    const one = <T extends Element = HTMLElement>(selector: string) => page.querySelector<T>(selector)!;
    one('.home-motto').textContent = value.motto;
    one('.intro-line').textContent = value.personalLine[language];
    one('.about-welcome').textContent = value.welcome[language];
    const paragraph = one('[data-preview="paragraph"]');
    paragraph.remove();
    for (const text of value.intro[language]) {
      const copy = paragraph.cloneNode(false) as HTMLElement;
      copy.textContent = text;
      one('.about-body').append(copy);
    }
    const job = one('[data-preview="job"]');
    const list = job.parentElement!;
    job.remove();
    for (const entry of sortJobs(value.experience)) {
      const copy = job.cloneNode(true) as HTMLElement;
      copy.querySelector('.experience-period')!.textContent = `${monthText(entry.start)} — ${monthText(entry.end)}`;
      copy.querySelector('.experience-job')!.textContent = `${entry.company} (${entry.status})`;
      copy.querySelector('.experience-role')!.textContent = `(${entry.role})`;
      list.append(copy);
    }
    const birth = one<HTMLTimeElement>('.birth time');
    birth.textContent = monthText(value.birth);
    birth.setAttribute('datetime', value.birth);
    const picture = one<HTMLImageElement>('.profile-portrait img');
    for (const source of page.querySelectorAll('.profile-portrait source')) source.remove();
    if (image) picture.src = image;
    else picture.removeAttribute('src');
  }

  function fit() {
    if (!frame?.contentDocument) return;
    const page = frame.contentDocument.querySelector<HTMLElement>('.about-page');
    if (!page) return;
    const height = page.offsetTop + page.offsetHeight + 40;
    const scale = Math.min(1, stage.clientWidth / previewWidth);
    frame.style.height = `${height}px`;
    frame.style.transform = `scale(${scale})`;
    frame.style.left = `${Math.max(0, (stage.clientWidth - previewWidth * scale) / 2)}px`;
    stage.style.height = `${Math.ceil(height * scale)}px`;
    say($(sheet, 'data-preview-scale'), scale < 1 ? `缩小到 ${Math.round(scale * 100)}% 显示` : '原大显示');
  }

  async function drawPreview() {
    const s = session;
    if (!s || !sheet.open) return;
    const value = s.working;
    const language = previewLanguage;
    const [page, card] = await Promise.all([addressOf(value.avatar.webp ?? value.avatar.jpg), addressOf(value.avatar.jpg)]);
    if (!sheet.open || language !== previewLanguage) return;
    // Scripts do not run in the frame (the sandbox allows none); the console reaches in to fill it.
    const next = el('iframe', { class: 'console-preview-frame', sandbox: 'allow-same-origin', title: '首页预览', tabindex: '-1', 'data-preview-frame': '' });
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    next.srcdoc = `<!doctype html><html lang="${languageTag[language]}" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${stylesheet}"></head><body><main id="main"><div class="shell about-page"></div></main></body></html>`;
    next.style.width = `${previewWidth}px`;
    next.addEventListener('load', () => {
      if (frame !== next) return;
      fillPreview(next.contentDocument!, value, language, page);
      fit();
    }, { once: true });
    frame = next;
    stage.replaceChildren(next);
    // What the page's title, search results and share card say, which the page itself does not show.
    say($(sheet, 'data-preview-title'), `${siteName} · ${value.tagline[language]}`);
    say($(sheet, 'data-preview-description'), value.description[language]);
    const thumbnail = $<HTMLImageElement>(sheet, 'data-preview-card-image');
    thumbnail.hidden = !card;
    if (card) thumbnail.src = card;
  }

  previewButton.addEventListener('click', () => {
    if (!session) return;
    sheet.showModal();
    previewLanguage = 'zh';
    previewWidth = matchMedia('(max-width: 620px)').matches ? 390 : 1440;
    check(localeGroup, previewLanguage);
    check(widthGroup, String(previewWidth));
    syncLocale();
    syncWidth();
    void drawPreview();
  });
  $(sheet, 'data-preview-close').addEventListener('click', () => sheet.close());
  sheet.addEventListener('close', () => {
    stage.replaceChildren();
    stage.style.height = '';
    frame = null;
    // Safari does not focus a button that was clicked, so the dialog would leave the focus on the page's start.
    if (!stopped && ready()) previewButton.focus({ preventScroll: true });
  });
  addEventListener('resize', fit);

  const unlisten = publishing.onMessage((message) => {
    const s = session;
    if (!s) return;
    if (message.type === 'editing' && concerns(message, 'profile', 'profile') && focused && !s.conflict) showAlert(p.otherTab);
    if (message.type === 'saved' && concerns(message, 'profile', 'profile') && (message.id !== s.draftId || message.revision !== s.revision)) {
      if (s.dirty || s.saving) {
        s.conflict = true;
        showAlert(p.conflict, true);
        renderState();
      } else {
        void loadLatest().then(() => { if (session) showAlert(p.reloaded); });
      }
    }
  });

  function render() {
    if (stopped) return;
    renderNotice();
    const live = ready();
    if (!live) {
      if (sheet.open) sheet.close();
      return;
    }
    lastMain = live.profile;
    sync(live.profile);
    renderDeleted(live.profile);
    renderState();
  }

  const unsubscribe = publishing.on(render);
  render();

  return {
    pending(): PendingChange[] {
      const live = ready();
      const draft = draftNow();
      if (!live || !draft) return [];
      const value = tidyProfile(draft.data, live.profile);
      if (sameGoal(value, live.profile)) return [];
      // Text a save could not keep (as in console-list100.ts) is not in the draft: publishing it would send an older version.
      const behind = !!session && (session.failed || session.conflict);
      const problems = [...(behind ? [{ field: '', message: p.unsavedPublish }] : []), ...checkProfileFields(value, live.profile, draft.base ?? live.profile)];
      const newAvatar = !sameGoal(value.avatar, live.profile.avatar) && !live.avatars.includes(avatarFile(value.avatar.jpg));
      return [{
        kind: 'profile', key: 'profile', draft: draft as unknown as Draft<unknown>, change: 'edit', problems,
        text: describeProfile(live.profile, value),
        checks: problems[0] ? `✗ ${problems[0].message}` : `✓ 两种语言都已填写${newAvatar ? ' · 新头像随这次发布一起提交' : ''}`,
        line: profileLine, page: '/zh/',
      }];
    },
    unsaved: () => !!(session && (session.dirty || session.saving)),
    flush: async () => { await flush(); },
    render,
    stop() {
      stopped = true;
      unsubscribe();
      unlisten();
      clearTimeout(session?.timer);
      session = null;
      removeEventListener('resize', fit);
      if (sheet.open) sheet.close();
      cropBox.hidden = true;
      cropper.clear();
      notice.dataset.tone = '';
      notice.textContent = readOnlyText;
      staticView.hidden = false;
      editorView.hidden = true;
    },
  };
}
