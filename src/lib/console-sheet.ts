// The publish button in the console's top bar and the publish sheet (src/components/console/Sheets.astro). The button
// is hidden until publishing is set up; then it is gold with the number of changes waiting, and glass with the time
// while a publish runs. The sheet is a checklist of the changes (List100's goals, 没用的小玩意's videos and facts and 关于,
// in one commit), each with its checks and ticked by default; once the
// publish function has committed, it follows the commit through GitHub Actions (src/lib/console-github.ts's
// readProgress, anonymous like the overview) step by step: committed, checked and built, deployed, live. Whether it is
// live it also sees on the site itself (readLive), which costs none of GitHub's hourly allowance, so a publish is seen
// to go live even when GitHub cannot be read; meanwhile the sheet says why the steps are not shown. A failed
// check offers its log, one rerun and undoing the commit; a refusal before any commit marks the goals it concerns.
// When the outcome is not known (the function's answer was lost, or GitHub's answer to the function was), the sheet
// says so and checks: it reads the record and has the function look for the commit on main, and only says nothing was
// committed once that is known. When the console guard holds a push back, it says why and waits for the owner's own
// deploy, which carries the change. Closing the sheet changes nothing: the button and 发布记录 show where things are.
import { articleCopy, duration, publishCopy as p } from './console-copy';
import { describe } from './console-goals';
import { blockedUntil, carrier, deployed, ended, later, readLive, readProgress, type Job, type ReadError, type Run } from './console-github';
import type { Answer, Kind, Publish, Publishing } from './console-publish';
import type { List100 } from './console-list100';
import { pageOf, type CuriositiesEditor, type PendingChange } from './console-curiosities';
import type { AboutEditor } from './console-about';
import type { ArticlesEditor } from './console-articles';
import { describeArticle } from './console-article-items';
import { sameGoal } from './console-publish';
import { commitLink, el, external, formatter } from './console-dom';

/**
 * checking: the outcome is not known yet; blocked: the guard held the run back. Both are followed further. unseen is
 * only reported (outcome()): under way while GitHub cannot be read.
 */
export type Outcome = 'publishing' | 'checking' | 'waiting' | 'running' | 'blocked' | 'live' | 'failed' | 'cancelled' | 'silent' | 'unseen';
type Track = {
  publishId: string; sha: string; kind: 'publish' | 'undo'; started: number; committed: number;
  /** until is when following gives up, on the monotonic clock (mono), as are the loop's other times below. */
  run: Run | null; outcome: Outcome; note: string; until: number; checks: number;
  /** The next look, set exactly while one is pending; a check of an unknown outcome keeps its own here too. */
  timer?: ReturnType<typeof setTimeout>;
  /** The commit's own run was held back by the console guard: a later run, the owner's deploy, is followed. */
  held?: boolean;
  /** The latest runs on main as last read, which tell whether a commit the site serves carries this one. */
  runs?: Run[];
  /** When GitHub and the site are next due, and when GitHub was last read and the site last looked at. */
  githubNext: number; siteNext: number; readAt?: number; siteAt?: number;
  /** The commit the site served at the last look and at the first (null: the page named none), and whether it could be read. */
  site?: string | null; siteFirst?: string | null; siteDown?: boolean;
  /** The site's commit the runs list was last read for. */
  asked?: string;
  /** Why GitHub cannot be read now, so the steps are not shown; null once it can. */
  blind?: ReadError | null;
  /** The look under way, numbered, and when it began. */
  looking?: number; turns?: number; lookedAt?: number;
};
type Options = {
  list100: List100;
  /** 没用的小玩意's editor, whose videos and facts are published alongside List100's goals. */
  curiosities: CuriositiesEditor;
  /** 关于's editor, whose profile is published alongside them. */
  about: AboutEditor;
  /** 文章's editor, whose articles are published alongside them. */
  articles: ArticlesEditor;
  /** Signs in again, for a deletion, which needs a sign-in within twelve hours; comes back to the console. */
  reauth: () => void;
  confirm: (question: string, action: string, cancel: string) => Promise<boolean>;
  repo: string;
  timeZone?: string;
  /** The site's address of this page (data-live), where the live commit is read. */
  live?: string;
  /** The records or a publish's state changed: 发布记录 and List100's marks follow. */
  changed: () => void;
  /** A followed publish or undo ended: live, failed, cancelled or given up on. */
  ended?: () => void;
};
export type PublishSheet = ReturnType<typeof startPublishSheet>;

const retryable = new Set(['github_unavailable', 'supabase_unavailable', 'main_busy', 'busy', 'unanswered', 'stopped', 'not_started']);
const unsure = new Set(['outcome_unknown', 'function_unreachable']);
const kinds: Kind[] = ['list100', 'video', 'fact', 'profile', 'article'];
/** How the sheet names an item: kind:key. The Phase 2 function names a List100 goal by its ID alone. */
const qualified = (key: string) => (key.includes(':') ? key : `list100:${key}`);
const keyOf = (item: { kind: Kind; key: string }) => `${item.kind}:${item.key}`;
/** The order the function lists changes in (content.ts): by kind, then by ID. */
const byOrder = (a: PendingChange, b: PendingChange) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind)
  || (a.kind === 'video' || a.kind === 'article' ? (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) : a.kind === 'profile' ? 0 : Number(a.key) - Number(b.key));
/**
 * Why a publish or undo stopped, said for the items it concerns: the refusal of an image by name, and wording that
 * does not say 目标 when the items are not all List100 goals. `keys` are qualified (kind:key).
 */
export function failureText(error: string, detail: string | undefined, keys: string[]) {
  const named = detail ? p.failedDetail[`${error}:${detail}`] : undefined;
  if (named) return named;
  const goalsOnly = keys.length > 0 && keys.every((key) => key.startsWith('list100:'));
  return (goalsOnly ? undefined : p.failedOther[error]) ?? p.failed[error] ?? p.failedFallback;
}
// How long a check of an unknown outcome waits before the next one.
const checkWaits = [1500, 3000, 6000, 10_000, 20_000, 30_000];
// How a commit is followed, and only while the page shows (on return, at once): the site, which says when it is live and
// costs none of GitHub's allowance, every 15 seconds; GitHub, for the steps and for a check that fails, one request a
// minute while the run is under way, every 20 seconds until the run appears, every two minutes while the guard holds it
// back, and every three when the hour's allowance is nearly used up. A run takes 5 minutes or so, so a publish costs
// about six requests, where it took 35 at two every 20 seconds.
const firstLook = 6000;
const siteEvery = 15_000;
const githubEvery = 60_000;
const findEvery = 20_000;
const heldEvery = 120_000;
const lowEvery = 180_000;
// A look still under way after this long has hung past every time limit (each request has its own): it is dropped.
const stuckAfter = 45_000;
// The loop keeps its times on the monotonic clock the timers run on, so a change to the computer's time can neither make a
// hung look seem young nor put the next look far off. GitHub's reset time and the records' times stay wall-clock times.
const mono = () => performance.now();

/** The commit message the publish function will write (content.ts's commitMessage), shown before publishing. */
function messageFor(chosen: PendingChange[]) {
  const sorted = [...chosen].sort(byOrder);
  const lines = sorted.map((item) => item.line);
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
  const { list100, curiosities, about, articles, repo, live } = options;

  let selection = new Set<string>();
  let marked: { keys: string[]; text: string; retry: boolean; reauth?: boolean } | null = null;
  let attempt: { id: string; signature: string } | null = null;
  let track: Track | null = null;
  let sending = false;
  let view: 'list' | 'progress' = 'list';
  let tick: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  let checking = false;
  const outcomes = new Map<string, Outcome>();
  const resumed = new Set<string>();

  const words = { add: 'add', edit: 'edit', status: 'edit', hide: 'take offline', show: 'put back online' } as const;
  /** Every change waiting to be published, in the order the function lists them: List100's goals, videos, facts, 关于. */
  const pending = (): PendingChange[] => [
    ...list100.items().filter((item) => item.pending && item.draft).map((item): PendingChange => ({
      kind: 'list100', key: item.key, draft: item.draft!, change: item.change ?? 'edit', problems: item.problems,
      text: describe(item.change ?? 'edit', item.main, item.goal),
      checks: item.problems[0] ? `✗ ${item.problems[0].message}` : `✓ ${item.goal.hidden && !item.main?.hidden ? '下线后编号仍然保留' : '两种语言都已填写'}`,
      line: `- List100 #${item.key}: ${item.change === 'status' ? `status ${item.main?.status} → ${item.goal.status}` : words[item.change ?? 'edit']}`,
      page: pageOf.list100,
    })),
    ...curiosities.pending(),
    ...about.pending(),
    ...articles.pending(),
  ].sort(byOrder);
  const blocked = () => publishing.setup.state === 'ready' && (publishing.setup.bypass === 'never' || publishing.setup.bypass === 'pull_requests_only');
  const final = (outcome: Outcome) => outcome === 'live' || outcome === 'failed' || outcome === 'cancelled' || outcome === 'silent';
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
  function link(href: string, label: string, kind = 'btn-fill') {
    const anchor = external(href, label);
    anchor.className = kind;
    return anchor;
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
    for (const key of selection) if (!items.some((item) => keyOf(item) === key)) selection.delete(key);
    title.textContent = '发布到网站';
    lede.textContent = items.length ? '勾选这次要上线的改动。提交后约 5 分钟上线；检查没有通过时，网站保持原样。' : '没有等待发布的改动。';
    itemList.replaceChildren(...items.map((item) => {
      // A goal's box keeps the id the Phase 2 console gave it; a video's, fact's or article's says its kind.
      const id = item.kind === 'list100' ? `console-publish-${item.key}` : `console-publish-${item.kind}-${item.key}`;
      const box = el('input', { type: 'checkbox', id, checked: selection.has(keyOf(item)) }) as HTMLInputElement;
      box.addEventListener('change', () => {
        if (box.checked) selection.add(keyOf(item));
        else selection.delete(keyOf(item));
        renderList();
      });
      const problem = item.problems[0];
      const flagged = marked?.keys.includes(keyOf(item));
      // A live article published again may say it was updated today; off by default, for a typo needs no date.
      const updated = item.kind === 'article' && item.change === 'edit' ? articles.updatedBox(item.key) : null;
      let extra: HTMLElement | null = null;
      if (updated?.shown) {
        const updatedId = `console-publish-updated-${item.key}`;
        const updatedBox = el('input', { type: 'checkbox', id: updatedId, checked: updated.checked, 'data-publish-updated': item.key }) as HTMLInputElement;
        updatedBox.addEventListener('change', async () => {
          updatedBox.disabled = true;
          await articles.markUpdated(item.key, updatedBox.checked);
          renderList();
        });
        extra = el('div', { class: 'console-check-sub' }, updatedBox, el('label', { for: updatedId }, articleCopy.updatedBox));
      }
      return el('li', { class: 'console-check-item', 'data-problem': problem || flagged ? '' : undefined },
        box,
        el('label', { for: id }, item.text, el('small', {}, item.checks), flagged ? el('small', { class: 'console-check-flag' }, marked!.text) : null),
        extra);
    }));
    if (!items.length) itemList.append(el('li', { class: 'console-empty-row' }, '所有改动都已经发布了。'));
    const chosen = items.filter((item) => selection.has(keyOf(item)));
    message.textContent = chosen.length ? messageFor(chosen) : '（没有勾选改动）';
    const invalid = chosen.some((item) => item.problems.length);
    if (marked) showAlert(marked.text);
    else if (blocked()) showAlert(p.bypass, 'warn');
    else if (invalid) showAlert('勾选的改动里有没通过检查的，先去改好它们。', 'warn');
    else showAlert('');
    const publish = action(`发布 ${chosen.length} 项`, () => void publishNow(), 'btn-prominent');
    (publish as HTMLButtonElement).disabled = !chosen.length || invalid || blocked() || sending;
    // A deletion refused for want of a recent sign-in: signing in again comes back here.
    const reauth = marked?.reauth ? action('重新登录', () => options.reauth(), 'btn-fill') : null;
    setActions(action('取消', () => sheet.close()), reauth, marked?.retry ? action('重试', () => void publishNow()) : null, publish);
  }

  /** A publish that stopped with a known result: the checklist again, the items it concerns marked. */
  function showRefusal(error: string, keys: string[] = [], detail?: string) {
    track = null;
    if (!retryable.has(error)) attempt = null;
    const concerned = keys.map(qualified);
    // Without keys (main_invalid, say), what was chosen says which wording fits.
    // A sign-in too old is about no item in particular: it is said once, above the list.
    marked = { keys: error === 'reauth_required' ? [] : concerned, text: failureText(error, detail, concerned.length ? concerned : pending().filter((item) => selection.has(keyOf(item))).map(keyOf)), retry: retryable.has(error), reauth: error === 'reauth_required' };
    renderList();
  }

  async function publishNow() {
    if (sending) return;
    sending = true;
    marked = null;
    updateButton();
    await list100.flush();
    await curiosities.flush();
    await about.flush();
    await articles.flush();
    const chosen = pending().filter((item) => selection.has(keyOf(item)));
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
    track = { publishId, sha: '', kind: 'publish', started, committed: 0, run: null, outcome: 'publishing', note: '', until: 0, checks: 0, githubNext: 0, siteNext: 0 };
    renderProgress();
    const answer = await publishing.publish(publishId, chosen.map((item) => item.draft as Parameters<Publishing['publish']>[1][number]));
    sending = false;
    const record = answer.ok ? answer.publish as Publish : null;
    if (record?.commit_sha) {
      attempt = null;
      follow(publishId, record.commit_sha, 'publish', started);
    } else if (!answer.ok && answer.error === 'record_failed' && answer.commit) {
      attempt = null;
      follow(publishId, answer.commit, 'publish', started, p.failed.record_failed);
      void publishing.settleOne(publishId);
    } else if (!answer.ok && unsure.has(answer.error)) {
      checkOutcome(publishId, 'publish', started);
    } else {
      showRefusal(answer.ok ? 'function_unreachable' : answer.error, answer.ok ? [] : answer.keys ?? [], answer.ok ? undefined : answer.detail);
    }
    updateButton();
    options.changed();
  }

  // --- Not known yet ------------------------------------------------------------------------------------------------
  function checkOutcome(publishId: string, kind: Track['kind'], started: number) {
    clearTimeout(track?.timer);
    track = { publishId, sha: '', kind, started, committed: 0, run: null, outcome: 'checking', note: '', until: mono() + 20 * 60_000, checks: 0, githubNext: 0, siteNext: 0 };
    renderProgress();
    track.timer = setTimeout(() => void checkOnce(), checkWaits[0]);
  }

  /** Reads the record, has the function settle it from main when it is unknown or stalled, and acts on what it says. */
  async function checkOnce() {
    const t = track;
    if (!t || t.outcome !== 'checking' || stopped || checking) return;
    checking = true;
    try {
      clearTimeout(t.timer);
      t.checks += 1;
      t.note = '';
      await publishing.reload();
      if (track !== t) return;
      let record = publishing.publishes.find((item) => item.id === t.publishId);
      const stale = (value: Publish) => Date.now() - Date.parse(value.updated_at) > 3 * 60_000;
      if (record && (record.status === 'unknown' || record.status === 'undo_unknown'
        || ((record.status === 'publishing' || record.status === 'reverting') && stale(record)))) {
        const answer = await publishing.settleOne(t.publishId);
        if (track !== t) return;
        if (!answer.ok) t.note = '这次没能读到 main，稍后会再核对。';
        record = publishing.publishes.find((item) => item.id === t.publishId);
      }
      if (settleTrack(t, record)) {
        updateButton();
        options.changed();
        return;
      }
      if (mono() > t.until) {
        t.outcome = 'silent';
        t.note = '很久没有核对出结果。发布记录里会继续显示「结果还不确定」，重新打开控制台时会再核对。';
      } else {
        t.timer = setTimeout(() => void checkOnce(), checkWaits[t.checks] ?? 60_000);
      }
      if (sheet.open && view === 'progress') renderProgress();
    } finally {
      checking = false;
    }
  }

  /** Whether the record now says how the publish or undo ended; if so, carries on from there. */
  function settleTrack(t: Track, record: Publish | undefined): boolean {
    // A record this attempt changed, or after a minute one it did not: the request was answered, or never arrived.
    const recent = (value: Publish) => Date.parse(value.updated_at) >= t.started - 1000;
    const waited = Date.now() - t.started > 60_000;
    if (t.kind === 'publish') {
      if (!record) {
        if (!waited) return false;
        showRefusal('not_started');
        return true;
      }
      if (record.commit_sha && ['committed', 'reverting', 'undo_unknown', 'reverted'].includes(record.status)) {
        attempt = null;
        follow(t.publishId, record.commit_sha, 'publish', t.started);
        return true;
      }
      if (record.status === 'failed' && (recent(record) || waited)) {
        showRefusal(record.reason ?? 'failed');
        return true;
      }
      return false;
    }
    if (record?.status === 'reverted' && record.revert_sha) {
      follow(t.publishId, record.revert_sha, 'undo', t.started);
      return true;
    }
    if (record?.status === 'committed' && (recent(record) || waited)) {
      track = null;
      marked = null;
      renderList();
      const concerned = record.items.map((item) => `${item.kind ?? 'list100'}:${item.key}`);
      showAlert(`没有撤回：${record.reason ? failureText(record.reason, undefined, concerned) : p.failed.not_started}`);
      return true;
    }
    return false;
  }

  // --- Progress -----------------------------------------------------------------------------------------------------
  function follow(publishId: string, sha: string, kind: Track['kind'], started = Date.now(), note = '', delay = firstLook) {
    clearTimeout(track?.timer);
    const first = mono() + delay;
    const t: Track = { publishId, sha, kind, started, committed: Date.now(), run: null, outcome: 'waiting', note, until: mono() + 20 * 60_000, checks: 0, githubNext: first, siteNext: first };
    track = t;
    outcomes.set(sha, 'waiting');
    renderProgress();
    again(t, delay);
  }

  /** The next look of `t` in `ms`, in place of any pending one: t.timer is set exactly while a look is pending. */
  function again(t: Track, ms: number) {
    clearTimeout(t.timer);
    t.timer = setTimeout(() => {
      t.timer = undefined;
      void look(t);
    }, Math.max(0, ms));
  }

  const following = (t: Track) => !final(t.outcome) && t.outcome !== 'publishing' && t.outcome !== 'checking';
  /** The site serves a commit that the runs read so far place neither before nor after this one: the runs list may. */
  const unexplained = (t: Track) => !!t.site && t.site !== t.sha && t.site !== t.run?.sha && t.site !== t.asked
    && !!t.runs && !later(t.runs, t.sha, t.site) && !later(t.runs, t.site, t.sha);

  /**
   * One look: at the site when it is due, then at GitHub when it is due (or as soon as the site serves a commit the runs
   * list may place), and what the two say together. Only while the page shows: a hidden page looks again once it shows.
   * One look at a time. `waking` (the page shown again, restored, or back online) looks at once: at the site unless it
   * was looked at in the last 5 seconds, at GitHub unless it was read in the last 30 and answered (a GitHub that could
   * not be reached is asked again at once; one that refused for the hour, only once the hour is over).
   */
  async function look(t: Track, waking = false) {
    if (track !== t || stopped || !following(t)) return;
    if (t.looking) {
      // Another look is under way, and schedules the next when it ends. Should it hang past every time limit, the next
      // look starts once it is stale: whatever woke this one, and however early, a look is left pending.
      const age = mono() - (t.lookedAt ?? 0);
      if (age < stuckAfter) {
        if (t.timer === undefined) again(t, Math.max(1000, stuckAfter - age));
        return;
      }
    }
    clearTimeout(t.timer);
    t.timer = undefined;
    if (document.visibilityState === 'hidden') return;
    const turn = t.looking = (t.turns ?? 0) + 1;
    t.turns = turn;
    t.lookedAt = mono();
    // Should anything in this look never end, the next look starts anyway, and this one is dropped when it does.
    again(t, stuckAfter);
    const current = () => track === t && t.looking === turn;
    try {
      if (live && mono() >= (waking ? (t.siteAt ?? -Infinity) + 5000 : t.siteNext)) {
        t.siteAt = mono();
        t.siteNext = t.siteAt + siteEvery;
        let site: string | null | undefined;
        try {
          site = await readLive(live);
        } catch {
          site = undefined;
        }
        if (!current()) return;
        t.siteDown = site === undefined;
        if (site !== undefined) {
          t.site = site;
          t.siteFirst ??= site;
        }
        decide(t);
      }
      const due = waking ? Math.min(t.githubNext, t.blind && t.blind.kind !== 'rate-limited' ? -Infinity : (t.readAt ?? -Infinity) + 30_000) : t.githubNext;
      if (following(t) && (mono() >= due || (unexplained(t) && !t.blind && mono() >= (t.readAt ?? -Infinity) + 30_000))) {
        const blocked = blockedUntil();
        if (Date.now() < blocked) {
          // Another tab, or the overview, was told the hour's allowance is used up: nothing is asked until it resets.
          t.blind = { kind: 'rate-limited', reset: blocked };
          t.githubNext = mono() + blocked - Date.now() + 5000;
        } else await readRun(t, current);
        if (!current()) return;
        decide(t);
      }
    } finally {
      if (t.looking === turn) t.looking = 0;
    }
    if (track !== t) return;
    clearTimeout(t.timer);
    t.timer = undefined;
    if (!final(t.outcome) && mono() > t.until) t.outcome = 'silent';
    outcomes.set(t.sha, t.outcome);
    if (view === 'progress' && sheet.open) renderProgress();
    updateButton();
    options.changed();
    if (final(t.outcome)) options.ended?.();
    else again(t, Math.max(1000, Math.min(live ? t.siteNext : Infinity, t.githubNext) - mono()));
  }

  /** One request to GitHub as a rule: the followed run's jobs while it is under way, otherwise the runs list. */
  async function readRun(t: Track, current: () => boolean) {
    t.readAt = mono();
    const list = !t.run || t.run.status !== 'in_progress' || (!!t.held && t.run.sha === t.sha) || unexplained(t);
    try {
      const reading = await readProgress(repo, t.sha, { held: t.held, known: list ? null : t.run });
      if (!current()) return;
      t.blind = null;
      if (reading.runs) {
        t.runs = reading.runs;
        if (t.site) t.asked = t.site;
      }
      let run = reading.run;
      // The console guard held this commit's run back: a person's deploy of main will carry it, so keep watching. The
      // first time it is found held (on a reload, the later run may have deployed long ago), the runs just read may
      // already hold that later run.
      if (run && run.sha === t.sha && ended(run) && !deployed(run) && run.jobs?.some((job) => job.name === 'build' && job.failedStep === p.guardStep)) {
        if (!t.held && reading.runs) run = carrier(reading.runs, t.sha, true) ?? run;
        t.held = true;
      }
      t.run = run;
      if (t.note && !t.note.startsWith(p.failed.record_failed)) t.note = '';
      const low = reading.remaining !== null && reading.remaining <= 10;
      t.githubNext = mono() + (low ? lowEvery : !run ? findEvery : t.held && run.sha === t.sha ? heldEvery : githubEvery);
      if (low) t.note = p.unseen.low(reading.remaining!);
    } catch (error) {
      if (!current()) return;
      const failure: ReadError = (error as ReadError)?.kind ? error as ReadError : { kind: 'offline' };
      t.blind = failure;
      // Refused for the hour: asked again once it is over. Unreachable: in a minute, or at once when the page comes back.
      t.githubNext = mono() + (failure.kind === 'rate-limited' ? Math.max(0, (failure.reset ?? Date.now() + githubEvery) - Date.now()) + 5000 : githubEvery);
    }
  }

  /**
   * What the site and GitHub say together. Live when the site serves this commit, or a commit known to carry it (the
   * run followed, or one main's runs place after it), or when GitHub says the run that carries it deployed: the sign-in
   * check after the deploy is not waited for.
   */
  function decide(t: Track) {
    const { run, site } = t;
    if ((site && (site === t.sha || site === run?.sha || (!!t.runs && later(t.runs, t.sha, site)))) || (run && deployed(run))) t.outcome = 'live';
    else if (!run) t.outcome = 'waiting';
    else if (!ended(run)) t.outcome = 'running';
    else if (t.held && run.sha === t.sha) t.outcome = 'blocked';
    else t.outcome = (run.conclusion ?? (run.jobs?.some((job) => job.conclusion === 'cancelled') ? 'cancelled' : 'failure')) === 'cancelled' ? 'cancelled' : 'failed';
  }

  function jobStep(job: Job | undefined, label: string, waitingText: string) {
    if (!job) return { tone: 'wait', label, detail: waitingText };
    if (job.status !== 'completed') return { tone: job.status === 'in_progress' ? 'busy' : 'wait', label, detail: job.status === 'in_progress' ? '进行中' : '排队中' };
    if (job.conclusion === 'success') return { tone: 'ok', label, detail: job.startedAt && job.completedAt ? duration(Date.parse(job.completedAt) - Date.parse(job.startedAt)) : '完成' };
    if (job.conclusion === 'skipped' || job.conclusion === 'cancelled') return { tone: 'off', label, detail: '没有进行' };
    return { tone: 'bad', label, detail: job.failedStep ? `没有通过 · ${job.failedStep}` : '没有通过' };
  }

  /** Why the steps are not shown while GitHub cannot be read, and what the site says meanwhile. */
  function unseenNote(t: Track, failure: ReadError) {
    const why = failure.kind === 'rate-limited' ? p.unseen.limited(failure.reset ? clock(failure.reset) : '')
      : failure.kind === 'http' ? p.unseen.http(failure.status) : p.unseen.offline;
    // A commit the site took on since this one was followed, which nothing places before this one yet.
    const other = !!t.site && t.site !== t.sha && t.site !== t.siteFirst && !(t.runs && later(t.runs, t.site, t.sha));
    return why + (t.siteDown ? p.unseen.siteDown : other ? p.unseen.other(t.site!.slice(0, 7)) : '');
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
    const before = t.outcome === 'publishing' || t.outcome === 'checking';
    const isLive = t.outcome === 'live';
    // While GitHub cannot be read, and once given up on, nothing is drawn as under way: what was last seen of a step may
    // be long over. Once live, every step is done, whether GitHub said so or the site did.
    const blind = !final(t.outcome) && t.blind ? t.blind : null;
    let unseen = !!blind;
    const settled = (step: { tone: string; label: string; detail: string }) => {
      if (isLive && step.tone !== 'ok') return { ...step, tone: 'ok', detail: '完成' };
      if ((blind || t.outcome === 'silent') && (step.tone === 'busy' || step.tone === 'wait')) {
        const detail = unseen ? p.unseen.step : '';
        unseen = false;
        return { ...step, tone: 'wait', detail };
      }
      return step;
    };
    const buildStep = t.outcome === 'blocked' ? { tone: 'bad', label: p.steps[1], detail: p.blocked.step }
      : build ? jobStep(build, p.steps[1], '')
        : run?.status === 'in_progress' ? { tone: 'busy', label: p.steps[1], detail: '进行中' }
          : run && ended(run) ? { tone: 'off', label: p.steps[1], detail: '没有进行' }
            : { tone: 'wait', label: p.steps[1], detail: run ? '排队中' : '等 GitHub 开始检查' };
    const rows = [
      t.outcome === 'publishing' ? { tone: 'busy', label: p.steps[0], detail: '正在提交…' }
        : t.outcome === 'checking' ? { tone: 'busy', label: p.steps[0], detail: p.unsure.step }
          : { tone: 'ok', label: p.steps[0], detail: t.sha },
      before ? { tone: 'wait', label: p.steps[1], detail: '' } : settled(buildStep),
      before ? { tone: 'wait', label: p.steps[2], detail: '' } : settled(jobStep(deploy, p.steps[2], '')),
      isLive ? { tone: 'ok', label: p.steps[3], detail: '' }
        : t.outcome === 'failed' || t.outcome === 'cancelled' ? { tone: 'off', label: p.steps[3], detail: '没有上线' }
          : { tone: 'wait', label: p.steps[3], detail: blind ? p.unseen.watching : '' },
    ];
    steps.replaceChildren(...rows.map((step, index) => el('li', { 'data-tone': step.tone },
      el('span', { class: 'console-step-mark', 'aria-hidden': 'true' }),
      el('span', { class: 'console-step-label' }, step.label),
      el('span', { class: 'console-step-detail' }, index === 0 && !before ? commitLink(repo, t.sha) : step.detail))));
    // The later commit that carries this one: the one the site serves, or the run followed.
    const carried = isLive
      ? (t.site === t.sha || (run?.sha === t.sha && deployed(run)) ? null : t.site && t.site !== t.sha ? t.site : run && run.sha !== t.sha ? run.sha : null)
      : run && run.sha !== t.sha ? run.sha : null;
    const superseded = carried ? p.superseded(carried.slice(0, 7)) : '';
    switch (t.outcome) {
      case 'publishing':
        title.textContent = undoing ? '正在撤回' : '正在发布';
        lede.textContent = undoing ? '正在提交反向的改动。' : '正在把改动提交到仓库。';
        break;
      case 'checking':
        title.textContent = undoing ? p.unsure.undoTitle : p.unsure.title;
        lede.textContent = p.unsure.lede;
        break;
      case 'live':
        title.textContent = undoing ? '已撤回，网站已更新' : '已上线';
        lede.textContent = [superseded, p.liveNote].filter(Boolean).join('。');
        break;
      case 'blocked':
        title.textContent = p.blocked.title;
        lede.textContent = p.blocked.lede;
        break;
      case 'failed':
        title.textContent = undoing ? '撤回的提交没有通过检查，网站还是撤回前的样子' : p.buildFailed;
        lede.textContent = undoing ? '可以查看日志，在 GitHub 上重新运行。' : '这次的改动已经在 main 上，网站没有变。可以重新运行一次，或者撤回这次提交：撤回后改动回到草稿。';
        break;
      case 'cancelled':
        title.textContent = '这次运行被取消了，网站还是上一版';
        lede.textContent = '可以在 GitHub 上查看。';
        break;
      case 'silent':
        title.textContent = '还不知道结果';
        lede.textContent = 'GitHub 很久没有给出结果，请到发布记录或 GitHub 上查看。';
        break;
      default:
        title.textContent = undoing ? '正在撤回' : superseded || '正在上线';
        lede.textContent = blind ? (undoing ? p.unseen.undoLede : p.unseen.lede) : p.closeAnytime;
    }
    progressNote.textContent = blind ? unseenNote(t, blind) : t.note;
    const record = publishing.publishes.find((item) => item.id === t.publishId);
    const log = run && (t.outcome === 'failed' || t.outcome === 'cancelled' || t.outcome === 'blocked') ? link(run.url, '查看日志') : null;
    // An article that stays live is its own page; 关于 is the home page; otherwise the page of the first kind that is not List100's.
    const article = record?.items.find((item) => item.kind === 'article' && item.after && item.change !== 'hide');
    const shows = article ? `/blog/${article.key}/` : record?.items.some((item) => item.kind === 'article') ? '/blog/'
      : record?.items.some((item) => item.kind === 'profile') ? pageOf.profile
        : record?.items.some((item) => item.kind === 'video' || item.kind === 'fact') ? pageOf.video : pageOf.list100;
    const page = isLive ? link(`${shows}?v=${(carried ?? t.sha).slice(0, 7)}`, '查看页面', 'btn-prominent') : null;
    const canRerun = t.outcome === 'failed' && t.kind === 'publish' && run?.sha === t.sha && record?.status === 'committed' && !record.rerun_at;
    const canUndo = (t.outcome === 'failed' || t.outcome === 'cancelled') && t.kind === 'publish' && record?.status === 'committed';
    setActions(
      log,
      t.outcome === 'blocked' ? link(`https://github.com/${repo}/actions/workflows/deploy.yml`, p.blocked.run, 'btn-prominent') : null,
      t.outcome === 'checking' ? action(p.unsure.now, () => void checkOnce()) : null,
      canRerun ? action('重新运行一次', () => void rerun(t)) : null,
      canUndo ? action('撤回这次提交', () => void undo(t.publishId), 'btn-fill console-danger') : null,
      page,
    );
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
    const named = (item: Publish['items'][number]) => (item.kind === 'video' ? `视频《${(item.after as { zh?: { title?: string } }).zh?.title ?? item.key}》`
      : item.kind === 'fact' ? `小知识 #${item.key}` : item.kind === 'article' ? describeArticle(item).replace(/^[^《]*/, '文章') : `#${item.key}`);
    const adds = record.items.filter((item) => !item.before).map(named);
    const covers = record.items.some((item) => item.kind === 'video' && (!item.before || (item.before as { cover?: string }).cover !== (item.after as { cover?: string }).cover));
    const avatar = record.items.some((item) => item.kind === 'profile' && !sameGoal((item.before as { avatar?: unknown } | null)?.avatar, (item.after as { avatar?: unknown }).avatar));
    const deleted = record.items.filter((item) => item.kind === 'article' && item.change === 'delete').map(named);
    const articleImages = record.items.some((item) => item.kind === 'article' && item.before && item.after);
    const question = `撤回这次发布？会生成一个反向提交，main 回到发布前的样子，这次的改动回到草稿。${adds.length ? `新加的 ${adds.join('、')} 会从网站上消失${record.items.some((item) => item.kind === 'article' && !item.before) ? '（新文章的图片也从仓库删掉，草稿里照样能看、能再发布）' : ''}；如果之后删除它的草稿，编号就会空出来。` : ''}${deleted.length ? `删掉的 ${deleted.join('、')} 会连同图片一起回来，仍是下线状态。` : ''}${covers ? '这次上传的封面文件会留在仓库里，网站上不再用到；换回的封面还在原处。' : ''}${avatar ? '这次上传的头像文件会留在仓库里，网站上不再用到；换回的旧头像还在原处。' : ''}${articleImages ? '这次文章新加的图片会留在仓库里，撤回后的文章不再用到它们。' : ''}`;
    if (!(await options.confirm(question, '撤回', '取消'))) return;
    if (!sheet.open) sheet.showModal();
    clearTimeout(track?.timer);
    const started = Date.now();
    track = { publishId, sha: '', kind: 'undo', started, committed: 0, run: null, outcome: 'publishing', note: '', until: 0, checks: 0, githubNext: 0, siteNext: 0 };
    sending = true;
    renderProgress();
    updateButton();
    const answer: Answer = await publishing.undo(publishId);
    sending = false;
    const saved = answer.ok ? answer.publish as Publish : null;
    if (saved?.revert_sha) follow(publishId, saved.revert_sha, 'undo', started);
    else if (!answer.ok && answer.error === 'record_failed' && answer.commit) {
      follow(publishId, answer.commit, 'undo', started, p.failed.record_failed);
      void publishing.settleOne(publishId);
    } else if (!answer.ok && unsure.has(answer.error)) checkOutcome(publishId, 'undo', started);
    else {
      track = null;
      const error = answer.ok ? 'function_unreachable' : answer.error;
      const name = (key: string) => { const [kind, id] = qualified(key).split(/:(.*)/s); return kind === 'video' ? `视频 ${id}` : kind === 'fact' ? `小知识 #${id}` : kind === 'profile' ? '关于' : kind === 'article' ? `文章 ${id}` : `#${id}`; };
      const keys = !answer.ok && answer.keys?.length ? `（${answer.keys.map(name).join('、')}）` : '';
      marked = null;
      renderList();
      const concerned = !answer.ok && answer.keys?.length ? answer.keys.map(qualified) : record.items.map((item) => `${item.kind ?? 'list100'}:${item.key}`);
      showAlert(`没有撤回：${failureText(error, answer.ok ? undefined : answer.detail, concerned)}${keys}`);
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
    selection = new Set(keys ?? pending().map(keyOf));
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

  // Back on the page (shown again, restored from the back/forward cache, or online again), a followed publish looks
  // again at once rather than at its next turn, and an unknown outcome is checked again. A look under way is not doubled.
  function wake() {
    const t = track;
    if (!t || stopped || final(t.outcome)) return;
    if (t.outcome === 'checking') void checkOnce();
    else if (t.outcome !== 'publishing') void look(t, true);
  }
  const shown = () => { if (document.visibilityState === 'visible') wake(); };
  const restored = (event: PageTransitionEvent) => { if (event.persisted) wake(); };
  document.addEventListener('visibilitychange', shown);
  addEventListener('pageshow', restored);
  addEventListener('online', wake);

  return {
    open,
    undo,
    /** How a publish's commit ended, as far as this tab followed it; unseen while it is under way and GitHub cannot be read. */
    outcome: (sha: string | null) => (!sha ? undefined : track?.sha === sha && track.blind && !final(track.outcome) ? 'unseen' : outcomes.get(sha)),
    /** Whether a publish or undo is being followed (the overview then leaves GitHub to it). */
    following: () => !!track && !final(track.outcome),
    /** What an editor says beside an item a publish is taking live, or whose outcome is being checked. */
    mark(kind: Kind, key: string): string | null {
      const holds = (record: Publish | undefined) => !!record?.items.some((item) => (item.kind ?? 'list100') === kind && item.key === key);
      if (publishing.publishes.some((record) => (record.status === 'unknown' || record.status === 'undo_unknown') && holds(record))) return p.marks.checking;
      if (!track || final(track.outcome)) return null;
      if (!holds(publishing.publishes.find((item) => item.id === track!.publishId))) return null;
      return track.outcome === 'checking' ? p.marks.checking : track.kind === 'publish' ? p.marks.going : null;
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
      document.removeEventListener('visibilitychange', shown);
      removeEventListener('pageshow', restored);
      removeEventListener('online', wake);
      clearTimeout(track?.timer);
      clearInterval(tick);
      track = null;
      if (sheet.open) sheet.close();
      button.hidden = true;
    },
  };
}
