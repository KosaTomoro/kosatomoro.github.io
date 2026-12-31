// List100 in the console (src/components/console/List100Section.astro and the goal sheet in Sheets.astro). Until
// publishing is set up it leaves the page's read-only list in place and says why. Once it is, it lists main's goals,
// hidden ones included, with the owner's drafts over them: add a goal, edit one, switch its status in place, take it
// offline or put it back. Every change is saved as a private draft, two seconds after typing stops or at once for a
// click; a draft that comes back to what main has is dropped. A published goal is never deleted (its ID stays taken);
// a draft never published can be, and stays restorable for 30 days.
import { publishCopy as p } from './console-copy';
import { check, freeId, items as itemsOf, ordered, statuses, tidy, type Field, type Item, type Post } from './console-goals';
import { about, sameGoal, type Goal, type Publishing, quiesce } from './console-publish';
import { rove, el, external, formatter } from './console-dom';

type Options = {
  confirm: (question: string, action: string, cancel: string) => Promise<boolean>;
  /** Opens the publish sheet with only these goals ticked. */
  publish: (keys: string[]) => void;
  /** What to say beside a goal a publish is taking live, or whose outcome is being checked. */
  mark: (key: string) => string | null;
  /** Unsaved changes appeared or went. */
  changed: () => void;
  timeZone?: string;
};
export type List100 = { items: () => Item[]; posts: ReadonlySet<string>; unsaved: () => boolean; flush: () => Promise<void>; render: () => void; stop: () => void };

type Session = {
  key: string; id: number; main: Goal | null; base: Goal | null; draftId: string; revision: number | null;
  working: Goal; dirty: boolean; saving: Promise<void> | null; again: boolean; failed: boolean; conflict: boolean;
  /** Something was typed or chosen in this sheet: until then a new goal's empty fields are not errors. */
  touched: boolean;
  /** A save of this draft was sent: it may be in the database even when no answer said so. */
  sent: boolean;
  savedAt: number | null; timer?: ReturnType<typeof setTimeout>;
};
const fieldKeys: Field[] = ['title.zh', 'title.en', 'description.zh', 'description.en', 'completed', 'post'];
const say = (element: HTMLElement, text: string) => { if (element.textContent !== text) element.textContent = text; };

export function startList100(root: HTMLElement, publishing: Publishing, options: Options): List100 {
  const $ = <T extends HTMLElement>(scope: ParentNode, hook: string) => scope.querySelector<T>(`[${hook}]`)!;
  const section = $(root, 'data-list100');
  const notice = $(section, 'data-publishing-notice');
  const readOnlyText = notice.textContent ?? '';
  const staticView = $(section, 'data-list100-static');
  const editorView = $(section, 'data-list100-editor');
  const summary = $(section, 'data-goals-summary');
  const cells = [...$(section, 'data-goals-preview').children] as HTMLElement[];
  const room = $(section, 'data-goals-room');
  const list = $<HTMLOListElement>(section, 'data-goal-list');
  const filterButtons = [...$(section, 'data-goals-filter').querySelectorAll<HTMLButtonElement>('button')];
  const deletedWrap = $(section, 'data-goals-deleted-wrap');
  const deletedList = $(section, 'data-goals-deleted');
  const addButton = $<HTMLButtonElement>(section, 'data-goal-add');
  const posts = JSON.parse(section.dataset.posts ?? '[]') as Post[];
  // The List100 count in the sidebar and on the overview's tile, from the page's build until main's goals are read.
  const counts = [...root.querySelectorAll<HTMLElement>('[data-list100-nav-count], [data-list100-tile-count]')];
  const tileNote = root.querySelector<HTMLElement>('[data-list100-tile-note]');
  const built = { counts: counts.map((element) => element.textContent ?? ''), note: tileNote?.textContent ?? '' };
  /** While the build's read-only list is what List100 shows, the counts are the build's too. */
  const builtCounts = () => {
    counts.forEach((element, index) => { element.textContent = built.counts[index]; });
    if (tileNote) tileNote.textContent = built.note;
  };
  const slugs = new Set(posts.map((post) => post.slug));
  const { at, clock } = formatter(options.timeZone);

  const sheet = $<HTMLDialogElement>(root, 'data-goal-sheet');
  const sheetTitle = $(sheet, 'data-goal-title');
  const sheetState = $(sheet, 'data-goal-state');
  const alertBox = $(sheet, 'data-goal-alert');
  const alertText = $(sheet, 'data-goal-alert-text');
  const alertActions = $(sheet, 'data-goal-alert-actions');
  const inputs = new Map(fieldKeys.map((key) => [key, sheet.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[data-goal-input="${key}"]`)!]));
  const statusButtons = [...$(sheet, 'data-goal-status').querySelectorAll<HTMLButtonElement>('button')];
  const note = $(sheet, 'data-goal-note');
  const discardButton = $<HTMLButtonElement>(sheet, 'data-goal-discard');
  const visibilityButton = $<HTMLButtonElement>(sheet, 'data-goal-visibility');
  const deleteButton = $<HTMLButtonElement>(sheet, 'data-goal-delete');
  const publishButton = $<HTMLButtonElement>(sheet, 'data-goal-publish');
  const syncStatus = rove($(sheet, 'data-goal-status'), (status) => applyStatus(status as Goal['status']));

  let filter = 'all';
  let current: Item[] = [];
  let session: Session | null = null;
  let leftover: Session | null = null;
  let stopped = false;
  const cleaning = new Set<string>();

  const titleOf = (goal: Goal) => goal.title?.zh?.trim() || goal.title?.en?.trim() || '（还没有标题）';

  // --- The list ---------------------------------------------------------------------------------------------------
  function renderNotice() {
    const setup = publishing.setup;
    const stuck = setup.state === 'ready' && publishing.stuckOf('list100');
    notice.dataset.tone = setup.state === 'off' || (setup.state === 'ready' && setup.bypass !== 'always' && setup.bypass !== 'unknown') || stuck ? 'warn' : '';
    // The notice is a live region: it is only written when what it says changes.
    if (setup.state === 'checking') say(notice, p.checking);
    else if (setup.state === 'off') say(notice, `${p.paused.includes(setup.reason) ? p.pausedLead : p.offLead}${p.off[setup.reason] ?? p.off.unknown}${p.offTail}`);
    else say(notice, stuck ? p.stuck : setup.bypass === 'never' || setup.bypass === 'pull_requests_only' ? p.bypass : p.readyNote);
    staticView.hidden = setup.state === 'ready';
    editorView.hidden = setup.state !== 'ready';
  }

  function marks(item: Item) {
    const words: string[] = [];
    if (!item.main) words.push(p.marks.draft);
    else if (item.pending) words.push(p.marks.changed);
    if (item.main?.hidden && item.goal.hidden) words.push(p.marks.offline);
    else if (item.goal.hidden) words.push('下线待发布');
    const extra = options.mark(item.key);
    if (extra) words.push(extra);
    return words;
  }

  function row(item: Item, position: number | null) {
    const goal = item.goal;
    const meta = el('p', { class: 'console-meta' },
      el('span', {}, `#${item.id}`),
      el('span', {}, p.status[goal.status] ?? '–'),
      ...marks(item).map((word) => el('span', { class: 'console-mark' }, word)),
      goal.completed ? el('span', {}, `完成于 ${goal.completed.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, '$1年$2月$3日')}`) : null,
      goal.post ? el('span', {}, '关联文章：', external(`/blog/${goal.post}/`, goal.post)) : null,
    );
    const statusGroup = el('div', { class: 'console-segmented console-row-status', role: 'radiogroup', 'aria-label': `#${item.id} 的状态` },
      ...statuses.map((status) => {
        const button = el('button', { type: 'button', role: 'radio', value: status, 'aria-checked': String(goal.status === status) }, p.status[status]);
        button.addEventListener('click', () => void setStatus(item.key, status));
        return button;
      }));
    rove(statusGroup, (status) => void setStatus(item.key, status as Goal['status']));
    const open = el('button', { type: 'button', class: 'console-goal-open', 'aria-haspopup': 'dialog' }, titleOf(goal), el('span', { class: 'sr-only' }, '，编辑'));
    open.addEventListener('click', () => openSheet(item.key));
    return el('li', { class: 'console-row console-goal console-goal-editable', 'data-goal-status': goal.status, 'data-goal-key': item.key, 'data-goal-hidden': goal.hidden ? '' : undefined },
      el('span', { class: 'console-index', 'aria-hidden': 'true' }, position === null ? '–' : String(position)),
      el('span', { class: 'console-check', 'aria-hidden': 'true' }),
      el('div', { class: 'console-row-main' }, el('h3', {}, open), meta, statusGroup));
  }

  function render() {
    if (stopped) return;
    renderNotice();
    const setup = publishing.setup;
    if (setup.state !== 'ready') {
      closeSheet();
      builtCounts();
      return;
    }
    current = itemsOf(setup.goals, publishing.drafts, slugs);
    // A draft that came back to what main has is no change: drop it (not the one open in the sheet).
    for (const item of current) {
      if (item.draft && !item.pending && item.key !== session?.key && !cleaning.has(item.draft.id)) {
        cleaning.add(item.draft.id);
        void publishing.tidyAway(item.draft.id);
      }
    }
    const visible = ordered(current);
    const hidden = current.filter((item) => item.goal.hidden);
    const count = (status: string) => visible.filter((item) => item.goal.status === status).length;
    const pending = current.filter((item) => item.pending).length;
    // With changes waiting, the summary and the cells are the list once they are published, and say so; the sidebar
    // and the overview count what main has now, so the three never contradict each other.
    summary.textContent = `${pending ? '发布后：' : ''}${visible.length} 项 · ${count('done')} 项已完成 · ${count('doing')} 项进行中 · ${count('todo')} 项想做${hidden.length ? ` · ${hidden.length} 项已下线` : ''}`;
    const onMain = setup.goals.filter((goal) => !goal.hidden);
    const tally = (status: string) => onMain.filter((goal) => goal.status === status).length;
    for (const element of counts) element.textContent = String(onMain.length);
    if (tileNote) tileNote.textContent = `main 上现在：${tally('done')} 项已完成 · ${tally('doing')} 项进行中 · ${tally('todo')} 项想做`;
    cells.forEach((cell, index) => {
      const item = visible[index];
      cell.className = item?.goal.status ?? '';
      cell.textContent = item ? String(index + 1) : '';
    });
    room.textContent = `还可以再加 ${100 - current.length} 项（下线的目标也占着编号）${pending ? `。${pending} 项改动等待发布。` : '。'}`;
    addButton.disabled = freeId(current) === null;
    const position = (item: Item) => (item.goal.hidden ? null : visible.indexOf(item) + 1);
    const shown = filter === 'pending' ? [...visible, ...hidden].filter((item) => item.pending)
      : filter === 'hidden' ? hidden : [...visible, ...hidden];
    // The rows are drawn again on every change: the control that had the focus gets it back in its new row.
    const active = document.activeElement as HTMLButtonElement | null;
    const activeRow = active && list.contains(active) ? active.closest<HTMLElement>('[data-goal-key]') : null;
    const refocus = activeRow && active ? `[data-goal-key="${activeRow.dataset.goalKey}"] ${active.classList.contains('console-goal-open') ? '.console-goal-open' : `[role="radio"][value="${active.value}"]`}` : null;
    list.replaceChildren(...(shown.length ? shown.map((item) => row(item, position(item)))
      : [el('li', { class: 'console-empty-row' }, filter === 'pending' ? '没有等待发布的改动。' : filter === 'hidden' ? '没有下线的目标。' : '还没有目标。')]));
    if (refocus) list.querySelector<HTMLElement>(refocus)?.focus({ preventScroll: true });
    const deleted = publishing.deleted.filter((draft) => !current.some((item) => item.key === draft.item_key && item.draft)
      && !sameGoal(draft.data, setup.goals.find((goal) => String(goal.id) === draft.item_key) ?? null));
    deletedWrap.hidden = !deleted.length;
    deletedList.replaceChildren(...deleted.map((draft) => {
      const restore = el('button', { class: 'ideas-edit', type: 'button' }, '恢复');
      restore.addEventListener('click', async () => {
        restore.disabled = true;
        if (!(await publishing.restore(draft.id))) {
          restore.disabled = false;
          restore.replaceWith(el('span', { class: 'console-fine' }, '这个目标现在又有草稿了，不能恢复这一份。'));
        }
      });
      return el('li', { class: 'console-row' },
        el('div', { class: 'console-row-main' }, el('h3', {}, `#${draft.item_key} ${titleOf(draft.data)}`), el('p', { class: 'console-meta' }, el('span', {}, `删除于 ${at(draft.deleted_at!)}`))),
        restore);
    }));
    if (session) renderSheet();
  }

  for (const button of filterButtons) {
    button.addEventListener('click', () => {
      filter = button.value;
      for (const other of filterButtons) other.setAttribute('aria-pressed', String(other === button));
      render();
    });
  }

  // A status switched in a row is saved at once, outside any sheet. flush() waits for these saves too, so a publish
  // pressed right after one takes it, as 文章's flush() waits for 标记为内容更新.
  let switching: Promise<unknown> = Promise.resolve();
  function setStatus(key: string, status: Goal['status']) {
    const run = saveStatus(key, status);
    switching = Promise.all([switching, run]).then(() => {}, () => {});
    return run;
  }

  async function saveStatus(key: string, status: Goal['status']) {
    const item = current.find((entry) => entry.key === key);
    if (!item || item.goal.status === status) return;
    if (session?.key === key) {
      applyStatus(status);
      return;
    }
    // A finished goal gets no date of its own (the sheet takes one the owner types); one that leaves done loses its date.
    const next = tidy({ ...item.goal, status, completed: status === 'done' ? item.goal.completed : undefined });
    if (sameGoal(next, item.main)) {
      if (item.draft && !(await publishing.remove(item.draft.id))) {
        notice.dataset.tone = 'warn';
        notice.textContent = p.discardFailed;
      }
      return;
    }
    const result = await publishing.save({ id: item.draft?.id ?? crypto.randomUUID(), key, data: next, base: item.draft ? item.draft.base : item.main, revision: item.draft?.revision ?? null });
    if (!result.ok) {
      notice.dataset.tone = 'warn';
      notice.textContent = result.conflict ? p.conflict : p.saveFailed;
      if (result.conflict) void publishing.reload();
    }
  }

  // --- The goal sheet ---------------------------------------------------------------------------------------------
  function readForm(): Goal {
    const value = (key: Field) => inputs.get(key)!.value;
    const status = (statusButtons.find((button) => button.getAttribute('aria-checked') === 'true')?.value ?? 'todo') as Goal['status'];
    return tidy({
      id: session!.id, status,
      title: { zh: value('title.zh'), en: value('title.en') },
      description: { zh: value('description.zh'), en: value('description.en') },
      completed: value('completed') || undefined, post: value('post') || undefined, hidden: session!.working.hidden,
    });
  }

  function fill(goal: Goal) {
    inputs.get('title.zh')!.value = goal.title?.zh ?? '';
    inputs.get('title.en')!.value = goal.title?.en ?? '';
    inputs.get('description.zh')!.value = goal.description?.zh ?? '';
    inputs.get('description.en')!.value = goal.description?.en ?? '';
    inputs.get('completed')!.value = goal.completed ?? '';
    const post = inputs.get('post') as HTMLSelectElement;
    // A goal may link an article that this page's build does not list (published since): keep it as it is.
    if (goal.post && ![...post.options].some((option) => option.value === goal.post)) post.append(el('option', { value: goal.post }, `${goal.post}（这个页面构建时还没有这篇文章）`));
    post.value = goal.post ?? '';
    for (const button of statusButtons) button.setAttribute('aria-checked', String(button.value === goal.status));
    syncStatus();
  }

  function renderSheet() {
    const s = session;
    if (!s) return;
    const goal = s.working;
    const problems = check(goal, slugs);
    for (const key of fieldKeys) {
      const problem = problems.find((item) => item.field === key);
      const input = inputs.get(key)!;
      const error = sheet.querySelector<HTMLElement>(`[data-goal-error="${key}"]`)!;
      // An error shows once its field has something in it, or once the owner has changed something in the sheet.
      const show = !!problem && (input.value !== '' || (s.touched && !sameGoal(goal, s.main)));
      error.textContent = show ? problem.message : '';
      if (show) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
      const counter = sheet.querySelector<HTMLElement>(`[data-goal-count="${key}"]`);
      if (counter) {
        const length = [...input.value.trim()].length;
        counter.textContent = `${length}/${counter.dataset.max}`;
        counter.dataset.over = String(length > Number(counter.dataset.max));
      }
    }
    const pending = !sameGoal(goal, s.main);
    sheetTitle.textContent = s.main ? `编辑目标 #${s.id}` : `新目标 #${s.id}`;
    const state = !s.main ? '草稿（从未发布）' : s.main.hidden ? '已下线' : '已上线';
    const saving = s.conflict ? '没有保存' : s.saving ? p.saving : s.failed ? p.saveFailed : s.dirty ? p.editing
      : !s.main && !s.touched && s.revision === null ? '还没有内容'
      : !pending ? p.same : s.savedAt ? p.saved(clock(s.savedAt)) : p.editing;
    say(sheetState, [state, pending && s.main ? p.marks.changed : '', saving].filter(Boolean).join(' · '));
    discardButton.hidden = !s.main || (!pending && s.revision === null);
    visibilityButton.hidden = !s.main;
    visibilityButton.textContent = goal.hidden ? '重新上线' : '下线';
    deleteButton.hidden = !!s.main || (s.revision === null && !s.dirty);
    publishButton.disabled = !pending || !!problems.length || s.conflict || publishing.setup.state !== 'ready'
      || (publishing.setup.state === 'ready' && (publishing.setup.bypass === 'never' || publishing.setup.bypass === 'pull_requests_only'));
    note.textContent = s.main ? '已上线过的目标不能删除，只能下线：它的编号会一直保留。' : '这个目标还没有发布过，只有你能看到。';
  }

  function showAlert(text: string, actions = false) {
    alertText.textContent = text;
    alertActions.hidden = !actions;
    alertBox.hidden = false;
  }

  /** A discard that failed: said in the sheet, or, when that was closed meanwhile, on the section. */
  function sayFailed(s: Session) {
    if (session === s && sheet.open) return showAlert(p.discardFailed);
    notice.dataset.tone = 'warn';
    notice.textContent = p.discardFailed;
  }

  function begin(item: Item) {
    session = {
      key: item.key, id: item.id, main: item.main, base: item.draft ? item.draft.base : item.main,
      draftId: item.draft?.id ?? crypto.randomUUID(), revision: item.draft?.revision ?? null,
      working: structuredClone(item.goal), dirty: false, saving: null, again: false, failed: false, conflict: false, sent: false,
      touched: !!item.draft, savedAt: item.draft ? Date.parse(item.draft.updated_at) : null,
    };
    alertBox.hidden = true;
    fill(session.working);
    renderSheet();
  }

  function openSheet(key: string | null) {
    if (publishing.setup.state !== 'ready') return;
    let item = key ? current.find((entry) => entry.key === key) : undefined;
    if (!item) {
      const id = freeId(current);
      if (id === null) return;
      item = { key: String(id), id, main: null, draft: null, goal: { id, status: 'todo', title: { zh: '', en: '' } }, pending: false, change: null, problems: [] };
    }
    endSession();
    begin(item);
    publishing.editing(item.key);
    if (!sheet.open) sheet.showModal();
    inputs.get('title.zh')!.focus();
  }
  addButton.addEventListener('click', () => openSheet(null));

  function edited() {
    const s = session;
    if (!s || s.conflict) return;
    s.working = readForm();
    s.dirty = true;
    s.touched = true;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => void save(), 2000);
    renderSheet();
    options.changed();
  }
  for (const input of inputs.values()) input.addEventListener(input instanceof HTMLSelectElement || input.type === 'date' ? 'change' : 'input', edited);
  // The text is saved trimmed; once the field is left, it shows what was saved.
  for (const key of ['title.zh', 'title.en', 'description.zh', 'description.en'] as const) {
    inputs.get(key)!.addEventListener('blur', () => {
      const input = inputs.get(key)!;
      if (input.value !== input.value.trim()) input.value = input.value.trim();
    });
  }

  function applyStatus(status: Goal['status']) {
    for (const button of statusButtons) button.setAttribute('aria-checked', String(button.value === status));
    syncStatus();
    // No date is filled in for a goal marked done; a goal that leaves done loses the one it had.
    if (status !== 'done') inputs.get('completed')!.value = '';
    edited();
    void save();
  }
  for (const button of statusButtons) button.addEventListener('click', () => applyStatus(button.value as Goal['status']));

  /** Saves what the sheet holds now; a save already under way is followed by one more. */
  async function save(target: Session | null = session): Promise<void> {
    const s = target;
    if (!s) return;
    clearTimeout(s.timer);
    if (s.saving) {
      s.again = true;
      return s.saving;
    }
    if (!s.dirty || s.conflict) return;
    s.dirty = false;
    s.failed = false;
    const data = s.working;
    if (session === s) renderSheet();
    s.saving = (async () => {
      if (sameGoal(data, s.main)) {
        if (s.revision !== null) {
          if (await publishing.remove(s.draftId)) {
            s.revision = null;
            s.sent = false;
            s.draftId = crypto.randomUUID();
            s.savedAt = null;
          } else {
            s.dirty = true;
            s.failed = true;
          }
        }
        return;
      }
      s.sent = true;
      const result = await publishing.save({ id: s.draftId, key: s.key, data, base: s.base, revision: s.revision });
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
      if (s.revision === null && !s.main) {
        // Another tab took this ID for its own new goal first: move to the next free one.
        await publishing.reload();
        const setup = publishing.setup;
        const id = setup.state === 'ready' ? freeId(itemsOf(setup.goals, publishing.drafts, slugs)) : null;
        if (id !== null && id !== s.id) {
          showAlert(`编号 #${s.id} 刚在另一个标签页里用掉了，这个新目标改用 #${id}。`);
          Object.assign(s, { id, key: String(id), draftId: crypto.randomUUID(), working: { ...s.working, id } });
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
        if (s.dirty) void save(s);
      } else if (s.failed) {
        s.timer = setTimeout(() => void save(s), 5000);
      }
    });
    return s.saving;
  }

  /** Saves until nothing in the session is unsaved, or a save fails or is refused. */
  async function flush(s: Session | null = session): Promise<void> {
    if (!s) return;
    clearTimeout(s.timer);
    while (s.saving || (s.dirty && !s.conflict)) {
      await (s.saving ?? save(s));
      if (s.failed || s.conflict) return;
    }
  }

  async function loadLatest() {
    const s = session;
    if (!s) return;
    await publishing.reload();
    const item = current.find((entry) => entry.key === s.key);
    alertBox.hidden = true;
    if (item) begin(item);
    else if (s.main === null) closeSheet();
  }
  $(sheet, 'data-goal-load').addEventListener('click', () => void loadLatest());
  $(sheet, 'data-goal-copy').addEventListener('click', async () => {
    const goal = session?.working;
    if (!goal) return;
    const text = [`中文目标：${goal.title.zh}`, `英文目标：${goal.title.en}`, goal.description ? `中文说明：${goal.description.zh}\n英文说明：${goal.description.en}` : ''].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      showAlert(`${p.conflict}${p.copied}。`, true);
    } catch {
      showAlert(`${p.conflict}复制没有成功，请手动选中文字复制。`, true);
    }
  });

  discardButton.addEventListener('click', async () => {
    const s = session;
    if (!s?.main) return;
    if (!(await options.confirm(`放弃对 #${s.id} 的修改？网站上的版本不变，这份草稿会放进「最近删除」，30 天内可以恢复。`, '放弃修改', '继续编辑'))) return;
    const unsaved = await quiesce(s);
    const gone = await publishing.discard<Goal>({ id: s.draftId, sent: s.sent || s.revision !== null, kind: 'list100', key: s.key });
    if (!gone.ok) {
      // Nothing was given up: what was typed is still to be saved.
      s.dirty ||= unsaved;
      sayFailed(s);
      if (s.dirty) void save(s);
      return;
    }
    if (session !== s) return;
    const item = current.find((entry) => entry.key === s.key);
    if (gone.left && item) {
      begin(item);
      showAlert(p.discardLeft);
    } else begin(item ? { ...item, draft: null, goal: item.main!, pending: false } : { key: s.key, id: s.id, main: s.main, draft: null, goal: s.main, pending: false, change: null, problems: [] });
  });

  visibilityButton.addEventListener('click', () => {
    const s = session;
    if (!s?.main) return;
    s.working = tidy({ ...readForm(), hidden: !s.working.hidden });
    s.dirty = true;
    s.touched = true;
    renderSheet();
    void save();
  });

  deleteButton.addEventListener('click', async () => {
    const s = session;
    if (!s || s.main) return;
    if (!(await options.confirm(`删除草稿 #${s.id}「${titleOf(s.working)}」？它会放进「最近删除」，30 天内可以恢复。`, '删除草稿', '取消'))) return;
    const unsaved = await quiesce(s);
    if (!(await publishing.discard({ id: s.draftId, sent: s.sent || s.revision !== null, kind: 'list100', key: s.key })).ok) {
      s.dirty ||= unsaved;
      sayFailed(s);
      if (s.dirty) void save(s);
      return;
    }
    if (session === s) session = null;
    closeSheet();
  });

  publishButton.addEventListener('click', async () => {
    const s = session;
    if (!s) return;
    await flush(s);
    if (s.conflict || s.failed || session !== s) return;
    closeSheet();
    options.publish([s.key]);
  });

  // A sheet's session ends the moment the sheet closes, whichever way it closes. The dialog's close event comes later,
  // as a task: by then the sheet may already be open for another goal, whose session that event must not end.
  function endSession() {
    const s = session;
    if (!s) return;
    session = null;
    publishing.editing(null);
    leftover = s;
    // What was typed last is saved after the sheet closes, before the page may be left.
    void flush(s).finally(() => {
      if (leftover === s && !s.dirty && !s.saving) leftover = null;
      options.changed();
      render();
      // The focus goes back to the goal the sheet was for, drawn anew, or to 新增目标 for a draft deleted. After Escape
      // this runs before the browser has closed the sheet, which it does once the cancel event is over: wait for that.
      // Right after closing, the focus may still sit in the closed sheet until the browser drops it.
      const refocus = () => {
        const active = document.activeElement;
        if (!sheet.open && (!active || active === document.body || sheet.contains(active))) {
          (list.querySelector<HTMLElement>(`[data-goal-key="${s.key}"] .console-goal-open`) ?? addButton).focus({ preventScroll: true });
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
  $(sheet, 'data-goal-close').addEventListener('click', closeSheet);
  // Escape: the browser closes the sheet right after this event.
  sheet.addEventListener('cancel', endSession);
  sheet.addEventListener('close', () => {
    if (!sheet.open) endSession();
  });

  const unsubscribe = publishing.on(render);
  const unlisten = publishing.onMessage((message) => {
    const s = session;
    if (!s) return;
    if (message.type === 'editing' && about(message, 'list100', s.key) && !s.conflict) showAlert(p.otherTab);
    if (message.type === 'saved' && about(message, 'list100', s.key) && (message.id !== s.draftId || message.revision !== s.revision)) {
      if (s.dirty || s.saving) {
        s.conflict = true;
        showAlert(p.conflict, true);
        renderSheet();
      } else {
        void loadLatest().then(() => { if (session) showAlert(p.reloaded); });
      }
    }
  });
  render();

  // Text typed for a goal that a save could not keep (it failed, or another tab or device saved first) is not in its
  // draft: publishing the draft would send an older version.
  const behind = (key: string) => [session, leftover].some((s) => !!s && s.key === key && (s.failed || s.conflict));

  return {
    items: () => current.map((item) => (item.pending && behind(item.key) ? { ...item, problems: [{ field: 'list', message: p.unsavedPublish }, ...item.problems] } : item)),
    posts: slugs,
    unsaved: () => !!(session && (session.dirty || session.saving)) || !!(leftover && (leftover.dirty || leftover.saving)),
    flush: async () => {
      await switching;
      await flush(session);
      await flush(leftover);
    },
    render,
    stop() {
      stopped = true;
      unsubscribe();
      unlisten();
      session = null;
      leftover = null;
      if (sheet.open) sheet.close();
      notice.dataset.tone = '';
      notice.textContent = readOnlyText;
      staticView.hidden = false;
      editorView.hidden = true;
      builtCounts();
    },
  };
}
