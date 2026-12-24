// 没用的小玩意 in the console (src/components/console/CuriositiesSection.astro and the video and fact sheets in
// Sheets.astro). Until publishing is set up, or while the publish function or the database is a step behind, it leaves
// the page's read-only lists in place and says which update is missing. Once both are there, it lists main's videos
// and facts, hidden ones included, with the owner's drafts over them: add one, edit one, take it offline or put it back.
// Every change is saved as a private draft, two seconds after typing stops or at once for a click; a draft that comes
// back to what main has is dropped. A published video or fact is never deleted (its YouTube ID or id stays taken); a
// draft never published can be, and stays restorable for 30 days. A video's cover comes from its YouTube thumbnail or a
// picture of the owner's own, cropped and encoded here and kept private until it is published (console-covers.ts).
import { curiositiesCopy as q, publishCopy as p } from './console-copy';
import {
  checkFact, checkVideo, commitLine, coverFile, describeFact, describeVideo, factOrder, itemsOf, nextFactId, tidyFact, tidyVideo,
  videoOrder, type Context, type Item, type Problem,
} from './console-curiosity-items';
import { about, sameGoal, type ChangeKind, type Curiosity, type Draft, type Kind, type Publishing, type Video } from './console-publish';
import { dataAddress, decodeImage, encodeCover, forgetUploads, previewUpload, sweepUploads, uploadCover, youtubeId, youtubeThumbnail, youtubeTitle, type Crop } from './console-covers';
import { today } from './console-goals';
import { el, formatter } from './console-dom';

type Options = {
  confirm: (question: string, action: string, cancel: string) => Promise<boolean>;
  /** Opens the publish sheet with only these items ticked (kind:key). */
  publish: (keys: string[]) => void;
  /** What to say beside an item a publish is taking live, or whose outcome is being checked. */
  mark: (kind: Kind, key: string) => string | null;
  /** Unsaved changes appeared or went. */
  changed: () => void;
  timeZone?: string;
};
/** A change waiting to be published, as the publish sheet lists it. */
export type PendingChange = {
  kind: Kind; key: string; draft: Draft<unknown>; change: ChangeKind; problems: Problem[];
  /** What the change does, for the checklist and 发布记录. */
  text: string;
  /** The line beside it: the first problem, or what was checked. */
  checks: string;
  /** Its line in the commit message. */
  line: string;
  /** The page it shows on once live. */
  page: string;
};
export type CuriositiesEditor = { pending: () => PendingChange[]; unsaved: () => boolean; flush: () => Promise<void>; render: () => void; stop: () => void };

type Session<T> = {
  key: string | null; main: T | null; base: T | null; draftId: string; revision: number | null;
  working: T; dirty: boolean; saving: Promise<void> | null; again: boolean; failed: boolean; conflict: boolean;
  touched: boolean; savedAt: number | null; timer?: ReturnType<typeof setTimeout>;
};
type Spec<T> = {
  kind: 'video' | 'fact';
  noun: string;
  sheet: HTMLDialogElement;
  list: HTMLElement;
  add: HTMLButtonElement;
  deletedWrap: HTMLElement;
  deletedList: HTMLElement;
  fields: string[];
  keyOf: (item: T) => string;
  main: () => T[];
  blank: (items: Item<T>[]) => T;
  tidy: (item: T) => T;
  read: (form: Form, working: T) => T;
  fill: (form: Form, item: T) => void;
  check: (item: T, main: T | null) => Problem[];
  describe: (change: ChangeKind, before: T | null, after: T) => string;
  title: (item: T) => string;
  sheetTitle: (session: Session<T>) => string;
  order: (a: Item<T>, b: Item<T>) => number;
  row: (item: Item<T>, position: number | null, marks: string[], open: HTMLButtonElement) => HTMLElement;
  copyText: (item: T) => string;
  checksText: (item: Item<T>) => string;
  /** Video only: the link and the cover. */
  extras?: (api: SessionApi<T>) => { opened: (session: Session<T>) => void; rendered: (session: Session<T>) => void; closed: () => void };
};
type Form = { value: (field: string) => string; set: (field: string, value: string) => void; input: (field: string) => HTMLInputElement | HTMLTextAreaElement };
type SessionApi<T> = {
  session: () => Session<T> | null;
  items: () => Item<T>[];
  edited: () => void;
  flush: () => Promise<void>;
  form: Form;
  sheet: HTMLDialogElement;
};

const say = (element: HTMLElement, text: string) => { if (element.textContent !== text) element.textContent = text; };

/** A date as the site and the read-only lists write it: 2026.11.02. */
const dotted = (date: string) => date.replaceAll('-', '.');

export function startCuriosities(root: HTMLElement, publishing: Publishing, options: Options): CuriositiesEditor {
  const $ = <T extends HTMLElement>(scope: ParentNode, hook: string) => scope.querySelector<T>(`[${hook}]`)!;
  const section = $(root, 'data-curiosities');
  const notice = $(section, 'data-curiosities-notice');
  const readOnlyText = notice.textContent ?? '';
  const staticView = $(section, 'data-curiosities-static');
  const editorView = $(section, 'data-curiosities-editor');
  const videoSummary = $(section, 'data-videos-summary');
  const factSummary = $(section, 'data-facts-summary');
  const { at, clock } = formatter(options.timeZone);
  // The counts in the sidebar and on the overview's tiles: the page's build until main's videos and facts are read.
  const counted = [
    ...[...root.querySelectorAll<HTMLElement>('[data-curiosities-nav-count]')].map((element) => ({ element, of: 'both' as const })),
    ...[...root.querySelectorAll<HTMLElement>('[data-videos-tile-count]')].map((element) => ({ element, of: 'videos' as const })),
    ...[...root.querySelectorAll<HTMLElement>('[data-facts-tile-count]')].map((element) => ({ element, of: 'facts' as const })),
  ];
  const notes = { videos: root.querySelector<HTMLElement>('[data-videos-tile-note]'), facts: root.querySelector<HTMLElement>('[data-facts-tile-note]') };
  const built = { counts: counted.map(({ element }) => element.textContent ?? ''), videos: notes.videos?.textContent ?? '', facts: notes.facts?.textContent ?? '' };
  const builtCounts = () => {
    counted.forEach(({ element }, index) => { element.textContent = built.counts[index]; });
    if (notes.videos) notes.videos.textContent = built.videos;
    if (notes.facts) notes.facts.textContent = built.facts;
  };
  let stopped = false;
  // New covers waiting in the private bucket, by file name, as data: addresses: read once for the list and the sheet,
  // or kept from the picture just encoded, so a cover that is not on the site yet still shows.
  const previewAddresses = new Map<string, string>();
  const previewReads = new Map<string, Promise<string | null>>();
  const listAsked = new Set<string>();
  function readPreview(name: string) {
    let read = previewReads.get(name);
    if (!read) {
      read = previewUpload(publishing.client, name).then((address) => {
        if (address) previewAddresses.set(name, address);
        else previewReads.delete(name);
        return address;
      });
      previewReads.set(name, read);
    }
    return read;
  }

  const ready = () => {
    const setup = publishing.setup;
    return setup.state === 'ready' && setup.curiosities.state === 'ready' ? setup.curiosities : null;
  };
  const blocked = () => publishing.setup.state === 'ready' && (publishing.setup.bypass === 'never' || publishing.setup.bypass === 'pull_requests_only');

  function renderNotice() {
    const setup = publishing.setup;
    const live = ready();
    notice.dataset.tone = setup.state === 'off' || (setup.state === 'ready' && setup.curiosities.state === 'off') || (live && blocked()) ? 'warn' : '';
    if (setup.state === 'checking') say(notice, p.checking);
    else if (setup.state === 'off') say(notice, `${p.paused.includes(setup.reason) ? p.pausedLead : p.offLead}${p.off[setup.reason] ?? p.off.unknown}${p.offTail}`);
    else if (setup.curiosities.state === 'off') say(notice, `${q.off[setup.curiosities.reason]}${q.offTail}`);
    else say(notice, blocked() ? p.bypass : q.readyNote);
    staticView.hidden = !!live;
    editorView.hidden = !live;
  }

  /** A sheet and its list for one kind, sharing how drafts are saved, conflicts shown and sheets closed. */
  function editor<T extends { hidden?: boolean }>(spec: Spec<T>) {
    const { sheet, kind } = spec;
    const sheetTitle = $(sheet, 'data-item-title');
    const sheetState = $(sheet, 'data-item-state');
    const alertBox = $(sheet, 'data-item-alert');
    const alertText = $(sheet, 'data-item-alert-text');
    const alertActions = $(sheet, 'data-item-alert-actions');
    const note = $(sheet, 'data-item-note');
    const discardButton = $<HTMLButtonElement>(sheet, 'data-item-discard');
    const visibilityButton = $<HTMLButtonElement>(sheet, 'data-item-visibility');
    const deleteButton = $<HTMLButtonElement>(sheet, 'data-item-delete');
    const publishButton = $<HTMLButtonElement>(sheet, 'data-item-publish');
    const inputs = new Map(spec.fields.map((field) => [field, sheet.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-item-input="${field}"]`)!]));
    const form: Form = {
      value: (field) => inputs.get(field)?.value ?? '',
      set: (field, value) => { const input = inputs.get(field); if (input) input.value = value; },
      input: (field) => inputs.get(field)!,
    };
    let current: Item<T>[] = [];
    let session: Session<T> | null = null;
    let leftover: Session<T> | null = null;
    const cleaning = new Set<string>();

    const check = (item: T, main: T | null) => spec.check(item, main);
    const items = () => current;
    function compute() {
      current = itemsOf(spec.main(), publishing.draftsOf<T>(kind), spec.keyOf, check).sort(spec.order);
      return current;
    }

    function marks(item: Item<T>) {
      const words: string[] = [];
      if (!item.main) words.push(p.marks.draft);
      else if (item.pending) words.push(p.marks.changed);
      if (item.main?.hidden && item.value.hidden) words.push(p.marks.offline);
      else if (item.value.hidden) words.push('下线待发布');
      const extra = options.mark(kind, item.key);
      if (extra) words.push(extra);
      return words;
    }

    function render() {
      compute();
      for (const item of current) {
        if (item.draft && !item.pending && item.key !== session?.key && !cleaning.has(item.draft.id)) {
          cleaning.add(item.draft.id);
          void publishing.remove(item.draft.id);
        }
      }
      let position = 0;
      const active = document.activeElement;
      const refocus = active && spec.list.contains(active) ? active.closest<HTMLElement>(`[data-${kind}-key]`)?.dataset[`${kind}Key`] : null;
      spec.list.replaceChildren(...(current.length ? current.map((item) => {
        const open = el('button', { type: 'button', class: 'console-item-open', 'aria-haspopup': 'dialog' }, spec.title(item.value), el('span', { class: 'sr-only' }, '，编辑'));
        open.addEventListener('click', () => openSheet(item.key));
        return spec.row(item, item.value.hidden ? null : ++position, marks(item), open);
      }) : [el('li', { class: 'console-empty-row' }, `还没有${spec.noun}。`)]));
      if (refocus) spec.list.querySelector<HTMLElement>(`[data-${kind}-key="${CSS.escape(refocus)}"] .console-item-open`)?.focus({ preventScroll: true });
      const deleted = publishing.deletedOf<T>(kind).filter((draft) => !current.some((item) => item.key === draft.item_key && item.draft)
        && !sameGoal(draft.data, spec.main().find((item) => spec.keyOf(item) === draft.item_key) ?? null));
      spec.deletedWrap.hidden = !deleted.length;
      spec.deletedList.replaceChildren(...deleted.map((draft) => {
        const restore = el('button', { class: 'ideas-edit', type: 'button' }, '恢复');
        restore.addEventListener('click', async () => {
          restore.disabled = true;
          if (!(await publishing.restore(draft.id))) {
            restore.disabled = false;
            restore.replaceWith(el('span', { class: 'console-fine' }, `这条${spec.noun}现在又有草稿了，不能恢复这一份。`));
          }
        });
        return el('li', { class: 'console-row' },
          el('div', { class: 'console-row-main' }, el('h3', {}, spec.title(draft.data)), el('p', { class: 'console-meta' }, el('span', {}, `删除于 ${at(draft.deleted_at!)}`))),
          restore);
      }));
      if (session) renderSheet();
      return current;
    }

    function renderSheet() {
      const s = session;
      if (!s) return;
      const value = s.working;
      const problems = check(value, s.main);
      for (const field of spec.fields) {
        const input = inputs.get(field)!;
        const problem = problems.find((item) => item.field === field);
        const error = sheet.querySelector<HTMLElement>(`[data-item-error="${field}"]`);
        const show = !!problem && (input.value !== '' || (s.touched && !sameGoal(value, s.main)));
        if (error) error.textContent = show ? problem.message : '';
        if (show) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
        const counter = sheet.querySelector<HTMLElement>(`[data-item-count="${field}"]`);
        if (counter) {
          const length = [...input.value.trim()].length;
          counter.textContent = `${length}/${counter.dataset.max}`;
          counter.dataset.over = String(length > Number(counter.dataset.max));
        }
      }
      const coverError = sheet.querySelector<HTMLElement>('[data-item-error="cover"]');
      const coverProblem = problems.find((item) => item.field === 'cover');
      if (coverError) coverError.textContent = coverProblem && (s.touched || !!s.main) ? coverProblem.message : '';
      const pending = !sameGoal(value, s.main);
      sheetTitle.textContent = spec.sheetTitle(s);
      const state = !s.main ? '草稿（从未发布）' : s.main.hidden ? '已下线' : '已上线';
      const unsavable = !s.key && kind === 'video' ? '贴上 YouTube 链接后才会自动保存' : '';
      const saving = s.conflict ? '没有保存' : s.saving ? p.saving : s.failed ? p.saveFailed : unsavable || (s.dirty ? p.editing
        : !s.main && !s.touched && s.revision === null ? '还没有内容'
          : !pending ? p.same : s.savedAt ? p.saved(clock(s.savedAt)) : p.editing);
      say(sheetState, [state, pending && s.main ? p.marks.changed : '', saving].filter(Boolean).join(' · '));
      discardButton.hidden = !s.main || (!pending && s.revision === null);
      visibilityButton.hidden = !s.main;
      visibilityButton.textContent = value.hidden ? '重新上线' : '下线';
      deleteButton.hidden = !!s.main || (s.revision === null && !s.dirty);
      publishButton.disabled = !pending || !!problems.length || s.conflict || !s.key || !ready() || blocked();
      note.textContent = s.main
        ? `已上线过的${spec.noun}不能删除，只能下线：${kind === 'video' ? '它的 YouTube ID 和封面' : '它的编号'}会一直保留。`
        : `这条${spec.noun}还没有发布过，只有你能看到。`;
      extras?.rendered(s);
    }

    function showAlert(text: string, actions = false) {
      alertText.textContent = text;
      alertActions.hidden = !actions;
      alertBox.hidden = false;
    }

    function begin(item: { key: string | null; main: T | null; draft: Draft<T> | null; value: T }) {
      session = {
        key: item.key, main: item.main, base: item.draft ? item.draft.base : item.main,
        draftId: item.draft?.id ?? crypto.randomUUID(), revision: item.draft?.revision ?? null,
        working: structuredClone(item.value), dirty: false, saving: null, again: false, failed: false, conflict: false,
        touched: !!item.draft, savedAt: item.draft ? Date.parse(item.draft.updated_at) : null,
      };
      alertBox.hidden = true;
      spec.fill(form, session.working);
      extras?.opened(session);
      renderSheet();
    }

    function openSheet(key: string | null) {
      if (!ready()) return;
      compute();
      const item = key ? current.find((entry) => entry.key === key) : undefined;
      endSession();
      if (item) begin(item);
      else {
        const value = spec.blank(current);
        const fresh = spec.keyOf(value);
        begin({ key: fresh || null, main: null, draft: null, value });
      }
      publishing.editing(session!.key, kind);
      if (!sheet.open) sheet.showModal();
      inputs.get(session!.main && kind === 'video' ? 'title.zh' : spec.fields[0])!.focus();
    }
    spec.add.addEventListener('click', () => openSheet(null));

    function edited() {
      const s = session;
      if (!s || s.conflict) return;
      s.working = spec.tidy(spec.read(form, s.working));
      s.dirty = true;
      s.touched = true;
      clearTimeout(s.timer);
      s.timer = setTimeout(() => void flush(), 2000);
      renderSheet();
      options.changed();
    }
    for (const [field, input] of inputs) {
      if (field === 'youtube') continue;
      input.addEventListener(input.type === 'date' ? 'change' : 'input', edited);
      input.addEventListener('blur', () => { if (input.value !== input.value.trim() && input.type !== 'date') input.value = input.value.trim(); });
    }

    /** Saves what the sheet holds now; a save already under way is followed by one more. */
    async function flush(target: Session<T> | null = session): Promise<void> {
      const s = target;
      if (!s) return;
      clearTimeout(s.timer);
      if (s.saving) {
        s.again = true;
        return s.saving;
      }
      if (!s.dirty || s.conflict) return;
      // A new video saves once its link names a video; until then the text stays unsaved, and leaving asks.
      const key = s.main ? s.key : spec.keyOf(s.working) || null;
      if (!key) return;
      s.dirty = false;
      s.failed = false;
      const data = s.working;
      if (session === s) renderSheet();
      s.saving = (async () => {
        // A never-published video given another link: its draft moves to the new YouTube ID.
        if (!s.main && s.key && s.key !== key && s.revision !== null) {
          if (!(await publishing.remove(s.draftId))) {
            s.dirty = true;
            s.failed = true;
            return;
          }
          s.revision = null;
          s.draftId = crypto.randomUUID();
        }
        s.key = key;
        if (sameGoal(data, s.main)) {
          if (s.revision !== null) {
            if (await publishing.remove(s.draftId)) {
              s.revision = null;
              s.draftId = crypto.randomUUID();
              s.savedAt = null;
            } else {
              s.dirty = true;
              s.failed = true;
            }
          }
          return;
        }
        const result = await publishing.save<T>({ id: s.draftId, kind, key, data, base: s.base, revision: s.revision });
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
        if (s.revision === null && !s.main && kind === 'fact') {
          // Another tab took this id for its own new fact first: move to the next one.
          await publishing.reload();
          const id = nextFactId(compute() as unknown as Item<Curiosity>[]);
          if (String(id) !== key) {
            showAlert(`编号 #${key} 刚在另一个标签页里用掉了，这条新小知识改用 #${id}。`);
            s.working = { ...s.working, id } as T;
            s.key = String(id);
            s.draftId = crypto.randomUUID();
            s.again = true;
            return;
          }
        }
        s.conflict = true;
        if (session === s) showAlert(p.conflict, true);
      })().finally(() => {
        s.saving = null;
        if (session === s) renderSheet();
        options.changed();
        if (s.again) {
          s.again = false;
          if (s.dirty) void flush(s);
        } else if (s.failed) {
          s.timer = setTimeout(() => void flush(s), 5000);
        }
      });
      return s.saving;
    }

    async function loadLatest() {
      const s = session;
      if (!s) return;
      await publishing.reload();
      compute();
      const item = current.find((entry) => entry.key === s.key);
      alertBox.hidden = true;
      if (item) begin(item);
      else if (s.main === null) closeSheet();
    }
    $(sheet, 'data-item-load').addEventListener('click', () => void loadLatest());
    $(sheet, 'data-item-copy').addEventListener('click', async () => {
      const value = session?.working;
      if (!value) return;
      try {
        await navigator.clipboard.writeText(spec.copyText(value));
        showAlert(`${p.conflict}${p.copied}。`, true);
      } catch {
        showAlert(`${p.conflict}复制没有成功，请手动选中文字复制。`, true);
      }
    });

    discardButton.addEventListener('click', async () => {
      const s = session;
      if (!s?.main) return;
      if (!(await options.confirm(`放弃对「${spec.title(s.main)}」的修改？网站上的版本不变，这份草稿会放进「最近删除」，30 天内可以恢复。`, '放弃修改', '继续编辑'))) return;
      clearTimeout(s.timer);
      await s.saving;
      if (s.revision !== null) await publishing.remove(s.draftId);
      begin({ key: s.key, main: s.main, draft: null, value: s.main });
    });

    visibilityButton.addEventListener('click', () => {
      const s = session;
      if (!s?.main) return;
      s.working = spec.tidy({ ...spec.read(form, s.working), hidden: !s.working.hidden });
      s.dirty = true;
      s.touched = true;
      renderSheet();
      void flush();
    });

    deleteButton.addEventListener('click', async () => {
      const s = session;
      if (!s || s.main) return;
      if (!(await options.confirm(`删除草稿「${spec.title(s.working)}」？它会放进「最近删除」，30 天内可以恢复。`, '删除草稿', '取消'))) return;
      clearTimeout(s.timer);
      s.dirty = false;
      await s.saving;
      if (s.revision !== null) await publishing.remove(s.draftId);
      if (session === s) session = null;
      closeSheet();
    });

    publishButton.addEventListener('click', async () => {
      const s = session;
      if (!s) return;
      await flush(s);
      if (s.conflict || s.failed || session !== s || !s.key) return;
      closeSheet();
      options.publish([`${kind}:${s.key}`]);
    });

    // A sheet's session ends the moment it closes, whichever way (as in console-list100.ts).
    function endSession() {
      const s = session;
      if (!s) return;
      session = null;
      publishing.editing(null, kind);
      extras?.closed();
      leftover = s;
      void flush(s).finally(() => {
        if (leftover === s && !s.dirty && !s.saving) leftover = null;
        options.changed();
        render();
        const refocus = () => {
          const active = document.activeElement;
          if (!sheet.open && (!active || active === document.body || sheet.contains(active))) {
            const row = s.key ? spec.list.querySelector<HTMLElement>(`[data-${kind}-key="${CSS.escape(s.key)}"] .console-item-open`) : null;
            (row ?? spec.add).focus({ preventScroll: true });
          }
        };
        if (sheet.open) setTimeout(refocus);
        else refocus();
      });
    }
    function closeSheet() {
      endSession();
      if (sheet.open) sheet.close();
    }
    $(sheet, 'data-item-close').addEventListener('click', closeSheet);
    sheet.addEventListener('cancel', endSession);
    sheet.addEventListener('close', () => {
      if (!sheet.open) endSession();
    });

    const unlisten = publishing.onMessage((message) => {
      const s = session;
      if (!s?.key) return;
      if (message.type === 'editing' && about(message, kind, s.key) && !s.conflict) showAlert(p.otherTab);
      if (message.type === 'saved' && about(message, kind, s.key) && (message.id !== s.draftId || message.revision !== s.revision)) {
        if (s.dirty || s.saving) {
          s.conflict = true;
          showAlert(p.conflict, true);
          renderSheet();
        } else {
          void loadLatest().then(() => { if (session) showAlert(p.reloaded); });
        }
      }
    });

    const api: SessionApi<T> = { session: () => session, items, edited, flush: () => flush(), form, sheet };
    const extras = spec.extras?.(api);

    return {
      render,
      items,
      closeSheet,
      pending(): PendingChange[] {
        return compute().filter((item) => item.pending && item.draft).map((item) => ({
          kind, key: item.key, draft: item.draft as unknown as Draft<unknown>, change: item.change ?? 'edit', problems: item.problems,
          text: spec.describe(item.change ?? 'edit', item.main, item.value),
          checks: item.problems[0] ? `✗ ${item.problems[0].message}` : `✓ ${spec.checksText(item)}`,
          line: commitLine(kind, item.key, item.change ?? 'edit'),
          page: '/curiosities/',
        }));
      },
      unsaved: () => !!(session && (session.dirty || session.saving)) || !!(leftover && (leftover.dirty || leftover.saving)),
      flush: async () => {
        await flush(session);
        await flush(leftover);
      },
      stop() {
        unlisten();
        session = null;
        leftover = null;
        if (sheet.open) sheet.close();
      },
    };
  }

  // --- Videos --------------------------------------------------------------------------------------------------------
  const videoSheet = $<HTMLDialogElement>(root, 'data-video-sheet');
  const covers = () => new Set(ready()?.covers ?? []);
  // Taken: a published video with that ID. Two drafts of one video cannot exist (the database refuses the second).
  const videoContext = (): Context => ({ taken: new Set(videos.items().filter((item) => item.main).map((item) => item.key)), covers: covers() });
  const tagList = $<HTMLDataListElement>(root, 'data-video-tags');
  const videos = editor<Video>({
    kind: 'video', noun: '视频', sheet: videoSheet,
    list: $(section, 'data-video-list'), add: $<HTMLButtonElement>(section, 'data-video-add'),
    deletedWrap: $(section, 'data-videos-deleted-wrap'), deletedList: $(section, 'data-videos-deleted'),
    fields: ['youtube', 'title.zh', 'title.en', 'tag.zh', 'tag.en', 'date', 'duration'],
    keyOf: (video) => video.youtube ?? '',
    main: () => ready()?.videos ?? [],
    blank: () => ({ youtube: '', date: today(options.timeZone), duration: '', cover: '', zh: { tag: '', title: '' }, en: { tag: '', title: '' } }),
    tidy: tidyVideo,
    read: (form, working) => ({
      youtube: working.youtube, date: form.value('date'), duration: form.value('duration'), cover: working.cover,
      zh: { tag: form.value('tag.zh'), title: form.value('title.zh') }, en: { tag: form.value('tag.en'), title: form.value('title.en') },
      ...(working.hidden ? { hidden: true } : {}),
    }),
    fill: (form, video) => {
      form.set('youtube', video.youtube ? `https://www.youtube.com/watch?v=${video.youtube}` : '');
      form.set('title.zh', video.zh?.title ?? '');
      form.set('title.en', video.en?.title ?? '');
      form.set('tag.zh', video.zh?.tag ?? '');
      form.set('tag.en', video.en?.tag ?? '');
      form.set('date', video.date ?? '');
      form.set('duration', video.duration ?? '');
    },
    check: (video, main) => checkVideo(video, main, videoContext()),
    describe: describeVideo,
    title: (video) => video.zh?.title?.trim() || video.en?.title?.trim() || video.youtube || '（还没有标题）',
    sheetTitle: (s) => (s.main ? '编辑视频' : '新视频'),
    order: videoOrder,
    row: (item, position, marks, open) => {
      const video = item.value;
      const file = coverFile(video.cover ?? '');
      const onSite = !!file && covers().has(file);
      const waiting = file && !onSite ? previewAddresses.get(file) ?? null : null;
      if (file && !onSite && !waiting && !listAsked.has(file)) {
        listAsked.add(file);
        void readPreview(file).then((address) => { if (address && !stopped) render(); });
      }
      const image = onSite || waiting
        ? el('img', { src: onSite ? video.cover : waiting!, alt: '', width: '128', height: '72', loading: 'lazy', decoding: 'async' })
        : el('span', { class: 'console-cover-empty', 'aria-hidden': 'true' }, file ? '新封面待发布' : '无封面');
      image.addEventListener('error', () => image.replaceWith(el('span', { class: 'console-cover-empty', 'aria-hidden': 'true' }, '封面上线中')));
      const meta = el('p', { class: 'console-meta' },
        video.date ? el('time', { datetime: video.date }, dotted(video.date)) : null, video.zh?.tag ? el('span', {}, video.zh.tag) : null, video.duration ? el('span', {}, video.duration) : null,
        ...marks.map((word) => el('span', { class: 'console-mark' }, word)));
      return el('li', { class: 'console-row console-video console-item', 'data-video-key': item.key, 'data-item-hidden': video.hidden ? '' : undefined },
        el('span', { class: 'console-index', 'aria-hidden': 'true' }, position === null ? '–' : String(position)), image,
        el('div', { class: 'console-row-main' }, el('h3', {}, open), meta, video.en?.title ? el('p', { class: 'console-meta', lang: 'en' }, video.en.title) : null));
    },
    copyText: (video) => [`中文标题：${video.zh.title}`, `英文标题：${video.en.title}`, `标签：${video.zh.tag} / ${video.en.tag}`, `日期：${video.date}`, `时长：${video.duration}`].join('\n'),
    checksText: (item) => {
      const file = coverFile(item.value.cover ?? '');
      if (item.value.hidden && !item.main?.hidden) return '下线后 YouTube ID 仍然保留';
      return file && !covers().has(file) ? '两种语言都已填写 · 新封面随这次发布一起提交' : '两种语言都已填写';
    },
    extras: videoExtras,
  });

  /** The video sheet's link and cover: the link names the video (locked once published), the cover is chosen here. */
  function videoExtras(api: SessionApi<Video>) {
    const { form, sheet } = api;
    const link = form.input('youtube') as HTMLInputElement;
    const fetchButton = $<HTMLButtonElement>(sheet, 'data-video-fetch');
    const watch = $<HTMLAnchorElement>(sheet, 'data-video-watch');
    const preview = $<HTMLImageElement>(sheet, 'data-cover-preview');
    const previewEmpty = $(sheet, 'data-cover-empty');
    const coverNote = $(sheet, 'data-cover-note');
    const status = $(sheet, 'data-cover-status');
    const fromYouTube = $<HTMLButtonElement>(sheet, 'data-cover-youtube');
    const choose = $<HTMLButtonElement>(sheet, 'data-cover-choose');
    const file = $<HTMLInputElement>(sheet, 'data-cover-file');
    const cropBox = $(sheet, 'data-cover-crop');
    const canvas = $<HTMLCanvasElement>(sheet, 'data-cover-canvas');
    const zoom = $<HTMLInputElement>(sheet, 'data-cover-zoom');
    const use = $<HTMLButtonElement>(sheet, 'data-cover-use');
    const cancel = $<HTMLButtonElement>(sheet, 'data-cover-cancel');
    const adjust = $<HTMLButtonElement>(sheet, 'data-cover-adjust');
    const context = canvas.getContext('2d')!;
    // The picture being cropped, and the one the current cover was made from, for 调整裁剪.
    let picture: HTMLImageElement | null = null;
    let lastPicture: HTMLImageElement | null = null;
    let fetchedFor = '';
    let busy = false;
    let shown = '';
    const view = { base: 1, scale: 1, x: 0, y: 0 };

    const setStatus = (text: string) => { status.textContent = text; };
    const idOf = () => api.session()?.working.youtube ?? '';

    function draw() {
      if (!picture) return;
      const width = picture.naturalWidth * view.base * view.scale;
      const height = picture.naturalHeight * view.base * view.scale;
      view.x = Math.min(0, Math.max(canvas.width - width, view.x));
      view.y = Math.min(0, Math.max(canvas.height - height, view.y));
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(picture, view.x, view.y, width, height);
    }
    function startCrop(image: HTMLImageElement) {
      picture = image;
      view.base = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
      view.scale = 1;
      view.x = (canvas.width - image.naturalWidth * view.base) / 2;
      view.y = (canvas.height - image.naturalHeight * view.base) / 2;
      zoom.value = '1';
      cropBox.hidden = false;
      draw();
      canvas.focus({ preventScroll: true });
    }
    function cropRect(state = view): Crop {
      const ratio = state.base * state.scale;
      return { x: -state.x / ratio, y: -state.y / ratio, width: canvas.width / ratio, height: canvas.height / ratio };
    }
    function centred(image: HTMLImageElement): Crop {
      const base = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
      return cropRect({ base, scale: 1, x: (canvas.width - image.naturalWidth * base) / 2, y: (canvas.height - image.naturalHeight * base) / 2 });
    }
    function zoomTo(scale: number) {
      const centreX = (canvas.width / 2 - view.x) / view.scale;
      const centreY = (canvas.height / 2 - view.y) / view.scale;
      view.scale = Math.min(4, Math.max(1, scale));
      view.x = canvas.width / 2 - centreX * view.scale;
      view.y = canvas.height / 2 - centreY * view.scale;
      zoom.value = String(view.scale);
      draw();
    }
    let dragging: { x: number; y: number } | null = null;
    canvas.addEventListener('pointerdown', (event) => {
      dragging = { x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const factor = canvas.width / canvas.getBoundingClientRect().width;
      view.x += (event.clientX - dragging.x) * factor;
      view.y += (event.clientY - dragging.y) * factor;
      dragging = { x: event.clientX, y: event.clientY };
      draw();
    });
    const drop = () => { dragging = null; };
    canvas.addEventListener('pointerup', drop);
    canvas.addEventListener('pointercancel', drop);
    canvas.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? 40 : 10;
      const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
      if (moves[event.key]) {
        view.x += moves[event.key][0];
        view.y += moves[event.key][1];
        draw();
      } else if (event.key === '+' || event.key === '=') zoomTo(view.scale + 0.1);
      else if (event.key === '-' || event.key === '_') zoomTo(view.scale - 0.1);
      else return;
      event.preventDefault();
    });
    zoom.addEventListener('input', () => zoomTo(Number(zoom.value)));

    async function keep(image: HTMLImageElement, crop: Crop) {
      const id = idOf();
      const client = publishing.client;
      if (!id || busy) return;
      busy = true;
      renderButtons();
      try {
        setStatus(q.cover.encoding);
        const encoded = await encodeCover(image, crop);
        setStatus(q.cover.uploading);
        const previous = api.session()?.working.cover ?? '';
        const path = await uploadCover(client, id, encoded);
        const s = api.session();
        if (!s || s.working.youtube !== id) return;
        lastPicture = image;
        shown = dataAddress(encoded);
        previewAddresses.set(coverFile(path), shown);
        s.working = { ...s.working, cover: path };
        api.edited();
        void api.flush();
        setStatus(q.cover.uploaded(Math.max(1, Math.round(encoded.bytes.length / 1024)), encoded.extension === 'webp' ? 'WebP' : 'JPEG'));
        void retire(s, coverFile(previous), coverFile(path));
      } catch (error) {
        setStatus((error as Error)?.message === 'too_large' ? q.cover.tooLarge : q.cover.uploadFailed);
      } finally {
        busy = false;
        renderButtons();
        renderPreview();
      }
    }

    /**
     * The cover a new one replaced leaves the bucket only once the draft naming the new one is saved, and only when
     * nothing needs it any more: no draft names it, recently deleted ones included, and it is not on main. A save that
     * fails or is refused as a conflict leaves the draft in the database naming the old cover, so the old upload stays;
     * the sweep takes whatever is left once no draft names it.
     */
    async function retire(s: Session<Video>, old: string, now: string) {
      if (!old || old === now || covers().has(old)) return;
      await api.flush();
      for (let round = 0; round < 20 && (s.saving || s.again); round += 1) await (s.saving ?? new Promise((done) => setTimeout(done, 250))).catch(() => {});
      const drafts = [...publishing.draftsOf<Video>('video'), ...publishing.deletedOf<Video>('video')];
      const saved = drafts.some((draft) => !draft.deleted_at && draft.item_key === s.key && coverFile(draft.data?.cover ?? '') === now);
      const named = drafts.some((draft) => coverFile(draft.data?.cover ?? '') === old) || coverFile(s.working.cover) === old;
      if (saved && !named && !covers().has(old)) await forgetUploads(publishing.client, [old]);
    }

    use.addEventListener('click', () => {
      if (!picture) return;
      const image = picture;
      const crop = cropRect();
      cropBox.hidden = true;
      picture = null;
      void keep(image, crop);
      choose.focus({ preventScroll: true });
    });
    cancel.addEventListener('click', () => {
      cropBox.hidden = true;
      picture = null;
      choose.focus({ preventScroll: true });
    });
    adjust.addEventListener('click', () => { if (lastPicture) startCrop(lastPicture); });
    choose.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const chosen = file.files?.[0];
      file.value = '';
      if (!chosen) return;
      try {
        startCrop(await decodeImage(chosen));
        setStatus('');
      } catch (error) {
        setStatus((error as Error)?.message === 'svg' ? q.cover.svg : q.cover.unreadable);
      }
    });

    /**
     * The title and the thumbnail from YouTube. The title goes only into an empty field, or replaces the field's text
     * when the owner asks for it with 重新获取标题和封面 on a video that was never published; the thumbnail becomes
     * the cover.
     */
    async function fromTube(replaceTitle: boolean) {
      const id = idOf();
      if (!id || busy) return;
      fetchedFor = id;
      setStatus(q.cover.fetching);
      const [title, thumbnail] = await Promise.all([youtubeTitle(id), youtubeThumbnail(id)]);
      const s = api.session();
      if (!s || s.working.youtube !== id) return;
      if (title && (!form.value('title.zh') || (replaceTitle && !s.main))) {
        form.set('title.zh', title);
        api.edited();
      }
      if (!thumbnail) {
        setStatus(title ? q.cover.noThumbnail : `${q.cover.noTitle}${q.cover.noThumbnail}`);
        return;
      }
      try {
        const image = await decodeImage(thumbnail);
        await keep(image, centred(image));
        if (!title) setStatus(q.cover.noTitle);
        else if (status.textContent?.startsWith('封面已保存')) setStatus(`${q.cover.fetched}${status.textContent}`);
      } catch {
        setStatus(q.cover.noThumbnail);
      }
    }
    /** 用 YouTube 缩略图: the thumbnail as the cover, and nothing else. YouTube is not asked for the title. */
    async function thumbnailOnly() {
      const id = idOf();
      if (!id || busy) return;
      setStatus(q.cover.fetchingThumbnail);
      const thumbnail = await youtubeThumbnail(id);
      const s = api.session();
      if (!s || s.working.youtube !== id) return;
      if (!thumbnail) {
        setStatus(q.cover.noThumbnail);
        return;
      }
      try {
        const image = await decodeImage(thumbnail);
        await keep(image, centred(image));
      } catch {
        setStatus(q.cover.noThumbnail);
      }
    }
    fetchButton.addEventListener('click', () => void fromTube(true));
    fromYouTube.addEventListener('click', () => void thumbnailOnly());

    // The link: a new video's ID, from any of the forms YouTube's links take. Pasting one fetches what it can.
    link.addEventListener('input', () => {
      const s = api.session();
      if (!s || s.main) return;
      const id = youtubeId(link.value) ?? '';
      if (id === s.working.youtube) return;
      // A cover made for another video cannot come along: its name says which video it belongs to.
      const cover = coverFile(s.working.cover) && !coverFile(s.working.cover).startsWith(`${id}-`) ? '' : s.working.cover;
      s.working = { ...s.working, youtube: id, cover };
      if (!cover) { lastPicture = null; shown = ''; }
      api.edited();
      if (id && !api.items().some((item) => item.key === id && item.main) && fetchedFor !== id && !form.value('title.zh') && !cover) void fromTube(false);
    });

    function renderButtons() {
      const s = api.session();
      const id = s?.working.youtube ?? '';
      fetchButton.disabled = !id || busy || !!s?.main;
      fromYouTube.disabled = !id || busy;
      choose.disabled = !id || busy;
      adjust.hidden = !lastPicture;
      adjust.disabled = busy;
    }

    async function renderPreview() {
      const s = api.session();
      const path = s?.working.cover ?? '';
      const name = coverFile(path);
      if (!name) {
        preview.hidden = true;
        previewEmpty.hidden = false;
        coverNote.textContent = q.cover.missing;
        return;
      }
      previewEmpty.hidden = true;
      if (covers().has(name)) {
        preview.src = path;
        preview.hidden = false;
        coverNote.textContent = q.cover.onSite;
        return;
      }
      coverNote.textContent = q.cover.pending;
      if (shown) {
        preview.src = shown;
        preview.hidden = false;
        return;
      }
      const address = previewAddresses.get(name) ?? await readPreview(name);
      if (api.session() !== s || s?.working.cover !== path) return;
      if (address) {
        shown = address;
        preview.src = address;
        preview.hidden = false;
      } else {
        preview.hidden = true;
        previewEmpty.hidden = false;
      }
    }

    return {
      opened(s: Session<Video>) {
        picture = null;
        lastPicture = null;
        shown = '';
        fetchedFor = s.working.youtube;
        cropBox.hidden = true;
        setStatus('');
        link.readOnly = !!s.main;
        link.setAttribute('aria-readonly', String(!!s.main));
        preview.dataset.for = coverFile(s.working.cover);
        void renderPreview();
        renderButtons();
      },
      rendered(s: Session<Video>) {
        const id = s.working.youtube;
        watch.hidden = !id;
        if (id) watch.href = `https://www.youtube.com/watch?v=${id}`;
        renderButtons();
        const name = coverFile(s.working.cover);
        if (preview.dataset.for !== name) {
          preview.dataset.for = name;
          void renderPreview();
        }
      },
      closed() {
        picture = null;
        cropBox.hidden = true;
        delete preview.dataset.for;
      },
    };
  }

  // --- Facts ---------------------------------------------------------------------------------------------------------
  const facts = editor<Curiosity>({
    kind: 'fact', noun: '小知识', sheet: $<HTMLDialogElement>(root, 'data-fact-sheet'),
    list: $(section, 'data-fact-list'), add: $<HTMLButtonElement>(section, 'data-fact-add'),
    deletedWrap: $(section, 'data-facts-deleted-wrap'), deletedList: $(section, 'data-facts-deleted'),
    fields: ['topic.zh', 'topic.en', 'title.zh', 'title.en', 'body.zh', 'body.en', 'date'],
    keyOf: (fact) => String(fact.id ?? ''),
    main: () => ready()?.facts ?? [],
    blank: (items) => ({ id: nextFactId(items), date: today(options.timeZone), zh: { topic: '', title: '', body: '' }, en: { topic: '', title: '', body: '' } }),
    tidy: tidyFact,
    read: (form, working) => ({
      id: working.id, date: form.value('date'),
      zh: { topic: form.value('topic.zh'), title: form.value('title.zh'), body: form.value('body.zh') },
      en: { topic: form.value('topic.en'), title: form.value('title.en'), body: form.value('body.en') },
      ...(working.hidden ? { hidden: true } : {}),
    }),
    fill: (form, fact) => {
      for (const side of ['zh', 'en'] as const) {
        form.set(`topic.${side}`, fact[side]?.topic ?? '');
        form.set(`title.${side}`, fact[side]?.title ?? '');
        form.set(`body.${side}`, fact[side]?.body ?? '');
      }
      form.set('date', fact.date ?? '');
    },
    check: (fact) => checkFact(fact),
    describe: describeFact,
    title: (fact) => fact.zh?.title?.trim() || fact.en?.title?.trim() || `小知识 #${fact.id}`,
    sheetTitle: (s) => (s.main ? `编辑小知识 #${s.working.id}` : `新小知识 #${s.working.id}`),
    order: factOrder,
    row: (item, position, marks, open) => {
      const fact = item.value;
      const meta = el('p', { class: 'console-meta' },
        fact.date ? el('time', { datetime: fact.date }, dotted(fact.date)) : null, fact.zh?.topic ? el('span', {}, fact.zh.topic) : null, el('span', {}, `#${item.key}`),
        ...marks.map((word) => el('span', { class: 'console-mark' }, word)));
      return el('li', { class: 'console-row console-item', 'data-fact-key': item.key, 'data-item-hidden': fact.hidden ? '' : undefined },
        el('span', { class: 'console-index', 'aria-hidden': 'true' }, position === null ? '–' : String(position)),
        el('div', { class: 'console-row-main' }, el('h3', {}, open), meta, fact.en?.title ? el('p', { class: 'console-meta', lang: 'en' }, fact.en.title) : null));
    },
    copyText: (fact) => [`中文主题：${fact.zh.topic}`, `中文标题：${fact.zh.title}`, `中文正文：${fact.zh.body}`, `英文主题：${fact.en.topic}`, `英文标题：${fact.en.title}`, `英文正文：${fact.en.body}`].join('\n'),
    checksText: (item) => (item.value.hidden && !item.main?.hidden ? '下线后编号仍然保留' : '两种语言都已填写'),
  });

  function render() {
    if (stopped) return;
    renderNotice();
    const live = ready();
    if (!live) {
      videos.closeSheet();
      facts.closeSheet();
      builtCounts();
      return;
    }
    const videoItems = videos.render();
    const factItems = facts.render();
    // With changes waiting, the summaries are the lists once published, and say so; the sidebar and the overview
    // count what main has now, as List100's do.
    const pendingVideos = videoItems.filter((item) => item.pending).length;
    const pendingFacts = factItems.filter((item) => item.pending).length;
    const shownVideos = videoItems.filter((item) => !item.value.hidden).length;
    const shownFacts = factItems.filter((item) => !item.value.hidden).length;
    const offlineVideos = videoItems.length - shownVideos;
    const offlineFacts = factItems.length - shownFacts;
    videoSummary.textContent = `${pendingVideos ? '发布后：' : ''}影像 · ${shownVideos} 支${offlineVideos ? ` · ${offlineVideos} 支已下线` : ''}`;
    factSummary.textContent = `${pendingFacts ? '发布后：' : ''}小知识 · ${shownFacts} 条${offlineFacts ? ` · ${offlineFacts} 条已下线` : ''}`;
    const onMain = { videos: live.videos.filter((video) => !video.hidden).length, facts: live.facts.filter((fact) => !fact.hidden).length };
    for (const { element, of } of counted) element.textContent = String(of === 'both' ? onMain.videos + onMain.facts : onMain[of]);
    if (notes.videos) notes.videos.textContent = `main 上现在：${onMain.videos} 支上线`;
    if (notes.facts) notes.facts.textContent = `main 上现在：${onMain.facts} 条上线`;
  }

  // The tags used so far, offered as the tag fields are typed.
  function renderTags() {
    const used = new Map<string, string>();
    for (const video of ready()?.videos ?? []) used.set(video.zh.tag, video.en.tag);
    tagList.replaceChildren(...[...used].map(([zh, en]) => el('option', { value: zh }, en)));
  }

  // Once per page, when the drafts are first read: the uploads no draft names any more leave the bucket.
  let swept = false;
  function sweep() {
    if (swept || stopped || !ready()) return;
    swept = true;
    const drafts = [...publishing.draftsOf<Video>('video'), ...publishing.deletedOf<Video>('video')];
    void sweepUploads(publishing.client, new Set(drafts.map((draft) => coverFile(draft.data?.cover ?? '')).filter(Boolean)));
  }

  const unsubscribe = publishing.on(() => {
    render();
    renderTags();
    sweep();
  });
  render();
  sweep();

  return {
    pending: () => (ready() ? [...videos.pending(), ...facts.pending()] : []),
    unsaved: () => videos.unsaved() || facts.unsaved(),
    flush: async () => {
      await videos.flush();
      await facts.flush();
    },
    render,
    stop() {
      stopped = true;
      unsubscribe();
      videos.stop();
      facts.stop();
      notice.dataset.tone = '';
      notice.textContent = readOnlyText;
      staticView.hidden = false;
      editorView.hidden = true;
      builtCounts();
    },
  };
}

export const pageOf: Record<Kind, string> = { list100: '/list-100/', video: '/curiosities/', fact: '/curiosities/' };
export const describeChange = (item: { kind: Kind; change: ChangeKind; before: unknown; after: unknown }) =>
  item.kind === 'video' ? describeVideo(item.change, item.before as Video | null, item.after as Video)
    : describeFact(item.change, item.before as Curiosity | null, item.after as Curiosity);
