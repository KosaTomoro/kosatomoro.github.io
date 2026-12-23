// The publish button in the console's top bar and the publish sheet (src/components/console/Sheets.astro). The button
// is hidden until publishing is set up; then it is gold with the number of changes waiting, and glass with the time
// while a publish runs. The sheet is a checklist of the changes, each with its checks and ticked by default; once the
// publish function has committed, it follows the commit through GitHub Actions (src/lib/console-github.ts's
// readProgress, anonymous like the overview) step by step: committed, checked and built, deployed, live. A failed
// check offers its log, one rerun and undoing the commit; a refusal before any commit marks the goals it concerns.
// Closing the sheet changes nothing: the publish goes on, and the button and 发布记录 show where it is.
import { duration, publishCopy as p } from './console-copy';
import { describe, type Item } from './console-goals';
import { deployed, readProgress, type Job, type ReadError, type Run } from './console-github';
import type { Answer, Publish, Publishing } from './console-publish';
import type { List100 } from './console-list100';
import { commitLink, el, external, formatter } from './console-dom';

export type Outcome = 'publishing' | 'waiting' | 'running' | 'live' | 'failed' | 'cancelled' | 'unknown';
type Track = {
  publishId: string; sha: string; kind: 'publish' | 'undo'; started: number; committed: number;
  run: Run | null; outcome: Outcome; note: string; until: number; timer?: ReturnType<typeof setTimeout>;
};
type Options = {
  list100: List100;
  confirm: (question: string, action: string, cancel: string) => Promise<boolean>;
  repo: string;
  timeZone?: string;
  /** The records or a publish's state changed: 发布记录 and List100's marks follow. */
  changed: () => void;
};
export type PublishSheet = ReturnType<typeof startPublishSheet>;

const retryable = new Set(['github_unavailable', 'supabase_unavailable', 'function_unreachable', 'main_busy', 'busy']);
const changeWords = {
  add: () => 'add', edit: () => 'edit', hide: () => 'take offline', show: () => 'put back online',
  status: (item: Item) => `status ${item.main?.status} → ${item.goal.status}`,
};

/** The commit message the publish function will write (content.ts's commitMessage), shown before publishing. */
function messageFor(chosen: Item[]) {
  const sorted = [...chosen].sort((a, b) => a.id - b.id);
  const lines = sorted.map((item) => `- List100 #${item.key}: ${changeWords[item.change ?? 'edit'](item)}`);
  return `Publish from console: ${sorted.length} change${sorted.length === 1 ? '' : 's'}\n\n${lines.join('\n')}\n\nConsole-Publish: <发布编号>`;
}

export function startPublishSheet(root: HTMLElement, publishing: Publishing, options: Options) {
  const $ = <T extends HTMLElement>(scope: ParentNode, hook: string) => scope.querySelector<T>(`[${hook}]`)!;
  const button = $<HTMLButtonElement>(root, 'data-publish-open');
  const buttonLabel = $(button, 'data-publish-label');
  const sheet = $<HTMLDialogElement>(root, 'data-publish-sheet');
  const title = $(sheet, 'data-publish-title');
  const lede = $(sheet, 'data-publish-lede');
  const alertBox = $(sheet, 'data-publish-alert');
  const listView = $(sheet, 'data-publish-list');
  const itemList = $(sheet, 'data-publish-items');
  const message = $(sheet, 'data-publish-message');
  const progressView = $(sheet, 'data-publish-progress');
  const steps = $(sheet, 'data-publish-steps');
  const progressNote = $(sheet, 'data-publish-progress-note');
  const actions = $(sheet, 'data-publish-actions');
  const { clock } = formatter(options.timeZone);
  const { list100, repo } = options;

  let selection = new Set<string>();
  let marked: { keys: string[]; text: string; retry: boolean } | null = null;
  let attempt: { id: string; signature: string } | null = null;
  let track: Track | null = null;
  let sending = false;
  let view: 'list' | 'progress' = 'list';
  let tick: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  const outcomes = new Map<string, Outcome>();
  const resumed = new Set<string>();

  const pending = () => list100.items().filter((item) => item.pending && item.draft);
  const blocked = () => publishing.setup.state === 'ready' && (publishing.setup.bypass === 'never' || publishing.setup.bypass === 'pull_requests_only');
  const final = (outcome: Outcome) => outcome === 'live' || outcome === 'failed' || outcome === 'cancelled' || outcome === 'unknown';
  const underWay = () => sending || (!!track && !final(track.outcome))
    || publishing.publishes.some((record) => (record.status === 'publishing' || record.status === 'reverting') && Date.now() - Date.parse(record.updated_at) < 3 * 60_000);

  function minutes(since: number) {
    const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function updateButton() {
    const ready = publishing.setup.state === 'ready' && !stopped;
    button.hidden = !ready;
    clearInterval(tick);
    if (!ready) return;
    if (underWay()) {
      const since = track && !final(track.outcome) ? track.started : Date.now();
      button.className = 'btn console-publish-button';
      button.disabled = false;
      const show = () => { buttonLabel.textContent = `${p.buttonBusy} ${minutes(since)}`; };
      show();
      tick = setInterval(show, 1000);
      return;
    }
    const count = pending().length;
    button.className = 'btn-prominent console-publish-button';
    buttonLabel.textContent = count ? p.buttonLabel(count) : p.button;
    button.disabled = !count;
  }

  function setActions(...buttons: (HTMLElement | null)[]) {
    actions.replaceChildren(...buttons.filter((item): item is HTMLElement => !!item));
  }
  function action(label: string, handler: () => void, kind = 'btn-fill') {
    const control = el('button', { class: kind, type: 'button' }, label);
    control.addEventListener('click', handler);
    return control;
  }
  function showAlert(text: string, tone = 'bad') {
    alertBox.textContent = text;
    alertBox.dataset.tone = tone;
    alertBox.hidden = !text;
  }

  // --- The checklist ------------------------------------------------------------------------------------------------
  function renderList() {
    view = 'list';
    listView.hidden = false;
    progressView.hidden = true;
    const items = pending();
    for (const key of selection) if (!items.some((item) => item.key === key)) selection.delete(key);
    title.textContent = '发布到网站';
    lede.textContent = items.length ? '勾选这次要上线的改动。提交后约 2 分钟上线；检查没有通过时，网站保持原样。' : '没有等待发布的改动。';
    itemList.replaceChildren(...items.map((item) => {
      const id = `console-publish-${item.key}`;
      const box = el('input', { type: 'checkbox', id, checked: selection.has(item.key) }) as HTMLInputElement;
      box.addEventListener('change', () => {
        if (box.checked) selection.add(item.key);
        else selection.delete(item.key);
        renderList();
      });
      const problem = item.problems[0];
      const flagged = marked?.keys.includes(item.key);
      const checks = problem ? `✗ ${problem.message}` : `✓ ${item.goal.hidden && !item.main?.hidden ? '下线后编号仍然保留' : '两种语言都已填写'}`;
      return el('li', { class: 'console-check-item', 'data-problem': problem || flagged ? '' : undefined },
        box,
        el('label', { for: id }, describe(item.change ?? 'edit', item.main, item.goal), el('small', {}, checks), flagged ? el('small', { class: 'console-check-flag' }, marked!.text) : null));
    }));
    if (!items.length) itemList.append(el('li', { class: 'console-empty-row' }, '所有改动都已经发布了。'));
    const chosen = items.filter((item) => selection.has(item.key));
    message.textContent = chosen.length ? messageFor(chosen) : '（没有勾选改动）';
    const invalid = chosen.some((item) => item.problems.length);
    if (marked) showAlert(marked.text);
    else if (blocked()) showAlert(p.bypass, 'warn');
    else if (invalid) showAlert('勾选的改动里有没通过检查的，先去改好它们。', 'warn');
    else showAlert('');
    const publish = action(`发布 ${chosen.length} 项`, () => void publishNow(), 'btn-prominent');
    (publish as HTMLButtonElement).disabled = !chosen.length || invalid || blocked() || sending;
    setActions(action('取消', () => sheet.close()), marked?.retry ? action('重试', () => void publishNow()) : null, publish);
  }

  async function publishNow() {
    if (sending) return;
    sending = true;
    marked = null;
    updateButton();
    await list100.flush();
    const chosen = pending().filter((item) => selection.has(item.key));
    if (!chosen.length || chosen.some((item) => item.problems.length)) {
      sending = false;
      renderList();
      updateButton();
      return;
    }
    // The same changes tried again keep their publish id, so a publish that did commit is found, never made twice.
    const signature = chosen.map((item) => `${item.draft!.id}:${item.draft!.revision}`).sort().join();
    const publishId = attempt?.signature === signature ? attempt.id : crypto.randomUUID();
    attempt = { id: publishId, signature };
    const started = Date.now();
    track = { publishId, sha: '', kind: 'publish', started, committed: 0, run: null, outcome: 'publishing', note: '', until: 0 };
    renderProgress();
    const answer = await publishing.publish(publishId, chosen.map((item) => item.draft!));
    sending = false;
    const record = answer.ok ? answer.publish as Publish : null;
    if (record?.commit_sha) {
      attempt = null;
      follow(publishId, record.commit_sha, 'publish', started);
    } else if (!answer.ok && answer.error === 'record_failed' && answer.commit) {
      attempt = null;
      follow(publishId, answer.commit, 'publish', started, p.failed.record_failed);
    } else {
      track = null;
      const error = answer.ok ? 'function_unreachable' : answer.error;
      if (!retryable.has(error)) attempt = null;
      marked = { keys: answer.ok ? [] : answer.keys ?? [], text: p.failed[error] ?? p.failedFallback, retry: retryable.has(error) };
      renderList();
    }
    updateButton();
    options.changed();
  }

  // --- Progress -----------------------------------------------------------------------------------------------------
  function follow(publishId: string, sha: string, kind: Track['kind'], started = Date.now(), note = '', delay = 6000) {
    clearTimeout(track?.timer);
    track = { publishId, sha, kind, started, committed: Date.now(), run: null, outcome: 'waiting', note, until: Date.now() + 20 * 60_000 };
    outcomes.set(sha, 'waiting');
    renderProgress();
    track.timer = setTimeout(() => void poll(), delay);
  }

  function jobStep(job: Job | undefined, label: string, waitingText: string) {
    if (!job) return { tone: 'wait', label, detail: waitingText };
    if (job.status !== 'completed') return { tone: job.status === 'in_progress' ? 'busy' : 'wait', label, detail: job.status === 'in_progress' ? '进行中' : '排队中' };
    if (job.conclusion === 'success') return { tone: 'ok', label, detail: job.startedAt && job.completedAt ? duration(Date.parse(job.completedAt) - Date.parse(job.startedAt)) : '完成' };
    if (job.conclusion === 'skipped' || job.conclusion === 'cancelled') return { tone: 'off', label, detail: '没有进行' };
    return { tone: 'bad', label, detail: job.failedStep ? `没有通过 · ${job.failedStep}` : '没有通过' };
  }

  function renderProgress() {
    const t = track;
    if (!t) return;
    view = 'progress';
    listView.hidden = true;
    progressView.hidden = false;
    showAlert('');
    const undoing = t.kind === 'undo';
    const run = t.run;
    const build = run?.jobs?.find((job) => job.name === 'build');
    const deploy = run?.jobs?.find((job) => job.name === 'deploy');
    const queued = run && run.status !== 'completed' && !run.jobs ? '排队中' : '等 GitHub 开始检查';
    const rows = [
      t.outcome === 'publishing'
        ? { tone: 'busy', label: p.steps[0], detail: '正在提交…' }
        : { tone: 'ok', label: p.steps[0], detail: t.sha },
      t.outcome === 'publishing' ? { tone: 'wait', label: p.steps[1], detail: '' } : jobStep(build, p.steps[1], queued),
      t.outcome === 'publishing' ? { tone: 'wait', label: p.steps[2], detail: '' } : jobStep(deploy, p.steps[2], ''),
      t.outcome === 'live' ? { tone: 'ok', label: p.steps[3], detail: '' }
        : t.outcome === 'failed' || t.outcome === 'cancelled' ? { tone: 'off', label: p.steps[3], detail: '没有上线' } : { tone: 'wait', label: p.steps[3], detail: '' },
    ];
    steps.replaceChildren(...rows.map((step, index) => el('li', { 'data-tone': step.tone },
      el('span', { class: 'console-step-mark', 'aria-hidden': 'true' }),
      el('span', { class: 'console-step-label' }, step.label),
      el('span', { class: 'console-step-detail' }, index === 0 && t.outcome !== 'publishing' ? commitLink(repo, t.sha) : step.detail))));
    const superseded = run && run.sha !== t.sha ? p.superseded(run.sha.slice(0, 7)) : '';
    switch (t.outcome) {
      case 'publishing':
        title.textContent = undoing ? '正在撤回' : '正在发布';
        lede.textContent = undoing ? '正在提交反向的改动。' : '正在把改动提交到仓库。';
        break;
      case 'live':
        title.textContent = undoing ? '已撤回，网站已更新' : '已上线';
        lede.textContent = [superseded, p.liveNote].filter(Boolean).join('。');
        break;
      case 'failed':
        title.textContent = undoing ? '撤回的提交没有通过检查，网站还是撤回前的样子' : p.buildFailed;
        lede.textContent = undoing ? '可以查看日志，在 GitHub 上重新运行。' : '这次的改动已经在 main 上，网站没有变。可以重新运行一次，或者撤回这次提交：撤回后改动回到草稿。';
        break;
      case 'cancelled':
        title.textContent = '这次运行被取消了，网站还是上一版';
        lede.textContent = '可以在 GitHub 上查看。';
        break;
      case 'unknown':
        title.textContent = '还不知道结果';
        lede.textContent = 'GitHub 很久没有给出结果，请到发布记录或 GitHub 上查看。';
        break;
      default:
        title.textContent = undoing ? '正在撤回' : superseded ? p.superseded(run!.sha.slice(0, 7)) : '正在上线';
        lede.textContent = p.closeAnytime;
    }
    progressNote.textContent = t.note;
    const record = publishing.publishes.find((item) => item.id === t.publishId);
    const log = run ? external(run.url, '查看日志') : null;
    if (log) log.className = 'btn-fill';
    const page = t.outcome === 'live' ? external(`/list-100/?v=${(run?.sha ?? t.sha).slice(0, 7)}`, '查看页面') : null;
    if (page) page.className = 'btn-prominent';
    const canRerun = t.outcome === 'failed' && t.kind === 'publish' && run?.sha === t.sha && record?.status === 'committed' && !record.rerun_at;
    const canUndo = (t.outcome === 'failed' || t.outcome === 'cancelled') && t.kind === 'publish' && record?.status === 'committed';
    setActions(
      action(final(t.outcome) ? '完成' : '关闭', () => sheet.close()),
      t.outcome === 'failed' || t.outcome === 'cancelled' ? log : null,
      canRerun ? action('重新运行一次', () => void rerun(t)) : null,
      canUndo ? action('撤回这次提交', () => void undo(t.publishId), 'btn-fill console-danger') : null,
      page,
    );
  }

  async function poll() {
    const t = track;
    if (!t || stopped || final(t.outcome)) return;
    let wait = 20_000;
    try {
      const { run, remaining } = await readProgress(repo, t.sha);
      if (track !== t) return;
      t.run = run;
      t.outcome = !run ? 'waiting' : run.status !== 'completed' ? 'running' : deployed(run) ? 'live' : run.conclusion === 'cancelled' ? 'cancelled' : 'failed';
      if (t.note && !t.note.startsWith(p.failed.record_failed)) t.note = '';
      if (remaining !== null && remaining <= 10) {
        wait = 60_000;
        t.note = `本小时还能匿名查询 GitHub ${remaining} 次，查看进度会放慢。`;
      }
    } catch (error) {
      const failure = error as ReadError;
      if (failure.kind === 'rate-limited') {
        t.note = `GitHub 的匿名查询次数用完了${failure.reset ? `，${clock(failure.reset)} 后` : '，稍后'}再看进度。发布本身不受影响。`;
        wait = Math.max(60_000, (failure.reset ?? 0) - Date.now() + 5000);
      } else {
        t.note = '暂时连不上 GitHub，稍后自动再看进度。';
        wait = 60_000;
      }
    }
    if (Date.now() > t.until && !final(t.outcome)) t.outcome = 'unknown';
    outcomes.set(t.sha, t.outcome);
    if (view === 'progress' && sheet.open) renderProgress();
    updateButton();
    options.changed();
    if (!final(t.outcome)) t.timer = setTimeout(() => void poll(), wait);
  }

  async function rerun(t: Track) {
    if (!t.run) return;
    const answer = await publishing.rerun(t.publishId, t.run.id);
    if (answer.ok) {
      follow(t.publishId, t.sha, 'publish', Date.now(), '已请 GitHub 重新运行没通过的步骤。');
      updateButton();
      return;
    }
    t.note = answer.error === 'not_permitted'
      ? 'GitHub App 没有 Actions 权限，不能从这里重新运行：请打开「查看日志」，在 GitHub 上点 Re-run failed jobs。'
      : p.failed[answer.error] ?? p.failedFallback;
    renderProgress();
  }

  async function undo(publishId: string) {
    const record = publishing.publishes.find((item) => item.id === publishId);
    if (!record || record.status !== 'committed') return;
    const adds = record.items.filter((item) => !item.before).map((item) => `#${item.key}`);
    const question = `撤回这次发布？会生成一个反向提交，main 回到发布前的样子，这次的改动回到草稿。${adds.length ? `新加的 ${adds.join('、')} 会从网站上消失；如果之后删除它的草稿，编号就会空出来。` : ''}`;
    if (!(await options.confirm(question, '撤回', '取消'))) return;
    if (!sheet.open) sheet.showModal();
    clearTimeout(track?.timer);
    const started = Date.now();
    track = { publishId, sha: '', kind: 'undo', started, committed: 0, run: null, outcome: 'publishing', note: '', until: 0 };
    sending = true;
    renderProgress();
    updateButton();
    const answer: Answer = await publishing.undo(publishId);
    sending = false;
    const saved = answer.ok ? answer.publish as Publish : null;
    if (saved?.revert_sha) follow(publishId, saved.revert_sha, 'undo', started);
    else {
      track = null;
      const error = answer.ok ? 'function_unreachable' : answer.error;
      const keys = !answer.ok && answer.keys?.length ? `（${answer.keys.map((key) => `#${key}`).join('、')}）` : '';
      marked = null;
      renderList();
      showAlert(`没有撤回：${p.failed[error] ?? p.failedFallback}${keys}`);
    }
    updateButton();
    options.changed();
  }

  // After a reload, a publish or undo from the last 20 minutes is followed again until GitHub says how it ended.
  function resume() {
    if (track || sending) return;
    const newest = publishing.publishes[0];
    if (!newest || resumed.has(newest.id)) return;
    const sha = newest.status === 'committed' ? newest.commit_sha : newest.status === 'reverted' ? newest.revert_sha : null;
    if (!sha || Date.now() - Date.parse(newest.updated_at) > 20 * 60_000) return;
    resumed.add(newest.id);
    follow(newest.id, sha, newest.status === 'reverted' ? 'undo' : 'publish', Date.parse(newest.updated_at), '', 0);
  }

  // While a publish runs, the button shows its progress; otherwise it opens the checklist.
  button.addEventListener('click', () => {
    if (track && !final(track.outcome)) {
      renderProgress();
      if (!sheet.open) sheet.showModal();
    } else open();
  });
  $(sheet, 'data-publish-close').addEventListener('click', () => sheet.close());

  function open(keys?: string[]) {
    if (publishing.setup.state !== 'ready') return;
    selection = new Set(keys ?? pending().map((item) => item.key));
    marked = null;
    if (track && final(track.outcome)) track = null;
    if (track) renderProgress();
    else renderList();
    if (!sheet.open) sheet.showModal();
  }

  const unsubscribe = publishing.on(() => {
    updateButton();
    resume();
    if (sheet.open && view === 'list' && !sending) renderList();
    else if (sheet.open && view === 'progress') renderProgress();
  });
  updateButton();

  return {
    open,
    undo,
    /** How a publish's commit ended, as far as this tab followed it. */
    outcome: (sha: string | null) => (sha ? outcomes.get(sha) : undefined),
    /** The goals a publish under way is taking live. */
    going(): ReadonlySet<string> {
      if (!track || final(track.outcome) || track.kind !== 'publish') return new Set();
      const record = publishing.publishes.find((item) => item.id === track!.publishId);
      return new Set(record?.items.map((item) => item.key) ?? []);
    },
    showProgress(publishId: string) {
      if (track?.publishId !== publishId) return;
      renderProgress();
      if (!sheet.open) sheet.showModal();
    },
    tracking: () => track?.publishId ?? null,
    refresh: updateButton,
    stop() {
      stopped = true;
      unsubscribe();
      clearTimeout(track?.timer);
      clearInterval(tick);
      track = null;
      if (sheet.open) sheet.close();
      button.hidden = true;
    },
  };
}
