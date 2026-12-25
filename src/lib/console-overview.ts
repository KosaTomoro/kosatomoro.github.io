// The console's overview: what GitHub Actions says about the deploys (src/lib/console-github.ts), the Ideas counts
// from Supabase, and the keep-alive. Everything shown is real and dated: a reading carries the time it was made, and
// when a new one fails the card says why and shows the last reading only as that, with its time, never as current.
// Times are the site's time zone, which the page passes in data-timezone: importing src/config.ts here would add an
// export to the chunk the public timeline shares with the console, and change that page's script.
import type { IdeasClient } from './ideas-client';
import { consoleCopy as c, duration } from './console-copy';
import { blockedUntil, cachedSnapshot, deployed, freshFor, readGitHub, type Commit, type Job, type KeepAlive, type ReadError, type Run, type Snapshot } from './console-github';

type Tone = 'ok' | 'busy' | 'wait' | 'bad' | 'warn' | 'off';
let when = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
let clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const at = (iso: string) => when.format(new Date(iso));
const short = (sha: string) => sha.slice(0, 7);
const jobNames: Record<string, string> = { build: '检查与构建', deploy: '部署到 GitHub Pages', 'sign-in-check': '登录设置检查' };
const waiting = new Set(['queued', 'waiting', 'pending', 'requested']);

function jobTone(job: Job): Tone {
  if (job.status !== 'completed') return waiting.has(job.status) ? 'wait' : 'busy';
  if (job.conclusion === 'success') return 'ok';
  return job.conclusion === 'skipped' || job.conclusion === 'cancelled' ? 'off' : 'bad';
}
function runTone(run: Run): Tone {
  if (run.status !== 'completed') return waiting.has(run.status) ? 'wait' : 'busy';
  if (run.conclusion === 'success') return 'ok';
  if (run.conclusion === 'cancelled' || run.conclusion === 'skipped') return 'off';
  return deployed(run) ? 'warn' : 'bad';
}
const failedJob = (run: Run) => run.jobs?.find((job) => job.status === 'completed' && !['success', 'skipped', 'cancelled'].includes(job.conclusion ?? ''));
function outcome(run: Run) {
  if (run.status !== 'completed') return waiting.has(run.status) ? '排队中' : '进行中';
  if (run.conclusion === 'success') return '部署成功';
  if (run.conclusion === 'cancelled') return '已取消，没有部署';
  if (run.conclusion === 'skipped') return '已跳过';
  if (!run.jobs) return '没有通过';
  if (deployed(run)) return '已部署，登录设置检查没有通过';
  return failedJob(run)?.name === 'deploy' ? '部署失败' : '检查没有通过，没有部署';
}
// When a run finished deploying: its deploy job's end, or the run's own end when the jobs were not read.
const deployEnd = (run: Run) => run.jobs?.find((job) => job.name === 'deploy')?.completedAt ?? run.updatedAt;

type Summary = { tone: Tone; title: string; detail: string; live?: Run; current?: Run; note?: string };

function summarize(snapshot: Snapshot): Summary {
  const { runs, mainSha } = snapshot;
  const latest = runs[0];
  const live = runs.find(deployed);
  const current = runs.find((run) => run.sha === mainSha);
  const lastDeploy = live ? `上次部署 ${at(deployEnd(live))}，从推送到上线 ${duration(Date.parse(deployEnd(live)) - Date.parse(live.createdAt))}` : '最近几次运行里没有成功的部署';
  if (!latest) return { tone: 'off', title: '还没有部署记录', detail: 'GitHub 上还没有「Check and deploy blog」在 main 上的运行。' };
  if (latest.status !== 'completed') {
    const running = latest.jobs?.find((job) => job.status === 'in_progress');
    const step = waiting.has(latest.status) ? '排队中，前一次运行结束后开始'
      : running ? `正在进行：${jobNames[running.name] ?? running.name}` : '正在进行';
    return {
      tone: waiting.has(latest.status) ? 'wait' : 'busy', title: `正在部署 ${short(latest.sha)}`, current: latest, live,
      detail: live ? `${step}。网站现在是 ${short(live.sha)}，${at(deployEnd(live))} 上线。` : `${step}。`,
    };
  }
  if (live && live.sha === mainSha) {
    if (latest !== live && latest.sha === mainSha && runTone(latest) === 'bad') {
      return { tone: 'warn', title: '网站与 main 一致', detail: lastDeploy, live, current: latest, note: `之后对同一个提交的运行没有通过：${outcome(latest)}。` };
    }
    if (runTone(live) === 'warn') {
      return { tone: 'warn', title: '网站与 main 一致，但登录设置检查没有通过', detail: lastDeploy, live, current: live, note: '部署已经完成。登录设置检查不通过时，作者可能无法登录灵感和控制台：请查看这次运行。' };
    }
    return { tone: 'ok', title: '网站与 main 一致', detail: lastDeploy, live, current: live };
  }
  const behind = live ? `网站还是 ${short(live.sha)}，main 已经是 ${short(mainSha)}。` : `main 是 ${short(mainSha)}。`;
  if (!current) return { tone: 'wait', title: 'main 有新提交，部署还没有开始', detail: `${behind}${live ? lastDeploy : ''}`, live };
  if (current.conclusion === 'cancelled') return { tone: 'warn', title: 'main 最新的运行被取消了，网站还是上一版', detail: behind, live, current };
  const failed = failedJob(current);
  return {
    tone: 'bad', live, current,
    title: failed?.name === 'deploy' ? '部署没有完成，网站还是上一版' : '最新的提交没有通过检查，网站还是上一版',
    detail: `${behind}${live ? lastDeploy : ''}`,
    note: failed ? `${jobNames[failed.name] ?? failed.name}${failed.failedStep ? ` · ${failed.failedStep}` : ''} 没有通过。` : undefined,
  };
}

// main has taken changes only through pull requests since this day (the protect-main ruleset); earlier direct
// pushes are not questioned.
const checkedSince = Date.parse('2026-12-23T00:00:00+08:00');
/** A squash or merge of a pull request on GitHub's website: GitHub (web-flow) committed and signed it. */
const fromPullRequest = (commit: Commit) => commit.committer === 'web-flow' && commit.verified
  && (/\(#\d+\)$/.test(commit.headline) || /^Merge pull request #\d+ from /.test(commit.headline))
  && (commit.authorType !== 'Bot' || commit.author === 'dependabot[bot]');
/**
 * Commits on main that came neither from a merged pull request nor from the console (its publish records hold the
 * commits it made): another app on the bypass list, or a leaked App key, could put one there. One that changes only the
 * console's own file goes live with the next deploy. One that changes anything else is held back from every run a bot
 * starts, but a run a person starts (merging a pull request, or Run workflow) deploys main as it is, so the overview
 * names them all.
 */
export function unexplainedCommits(commits: Commit[], consoleCommits: ReadonlySet<string>) {
  return commits.filter((commit) => Date.parse(commit.date) >= checkedSince && !fromPullRequest(commit) && !consoleCommits.has(commit.sha));
}

function errorText(error: ReadError) {
  switch (error.kind) {
    case 'offline': return { title: '连不上 GitHub', detail: '现在看不到部署状态。网络恢复后点「刷新」。', tone: 'off' as Tone };
    case 'rate-limited': return {
      title: 'GitHub 的查询次数用完了', tone: 'warn' as Tone,
      detail: `不登录时，GitHub 每小时只回答 60 次查询${error.reset ? `，${clock.format(error.reset)} 后恢复` : '，稍后会恢复'}。`,
    };
    default: return { title: 'GitHub 暂时没有回应', detail: `GitHub 返回了 HTTP ${error.status}。过一会儿再点「刷新」。`, tone: 'off' as Tone };
  }
}

export type Overview = { shown: () => void; stop: () => void; countsChanged: () => void; publishesChanged: () => void; publishEnded: () => void };

/**
 * consoleCommits: the commits the console's publish records name, once they are read. following: whether the publish
 * sheet is following a publish or undo, which reads GitHub itself; meanwhile the overview reads only when it is opened
 * or refreshed, and once the publish has ended (publishEnded).
 */
export function startOverview(root: HTMLElement, client: IdeasClient, consoleCommits: () => ReadonlySet<string> | null = () => new Set(), following = () => false): Overview {
  const repo = root.dataset.repo ?? '';
  const commit = root.dataset.commit;
  const timeZone = root.dataset.timezone;
  when = new Intl.DateTimeFormat('zh-CN', { timeZone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  clock = new Intl.DateTimeFormat('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const $ = <T extends HTMLElement>(hook: string) => root.querySelector<T>(`[${hook}]`)!;
  const section = $('data-section="overview"');
  const state = $('data-deploy-state');
  const title = $('data-deploy-title');
  const detail = $('data-deploy-detail');
  const commitLine = $('data-deploy-commit');
  const jobs = $<HTMLOListElement>('data-deploy-jobs');
  const note = $('data-deploy-note');
  const warning = $('data-main-warning');
  const refresh = $<HTMLButtonElement>('data-deploy-refresh');
  const time = $('data-deploy-time');
  const runsHeading = $('data-runs-heading');
  const runList = $<HTMLUListElement>('data-runs');
  const keepAlive = $('data-keepalive');
  const countsNote = $('data-counts-note');
  let snapshot = cachedSnapshot(repo);
  let reading = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let autoReads = 0;
  let countsAt = 0;
  let lastError: ReadError | null = null;

  const text = (element: HTMLElement, value: string) => { element.textContent = value; element.hidden = !value; };

  function commitLink(run: Run) {
    const link = document.createElement('a');
    link.href = `https://github.com/${repo}/commit/${run.sha}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const code = document.createElement('code');
    code.textContent = short(run.sha);
    link.append(code);
    return link;
  }

  function runRow(run: Run) {
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'console-run';
    link.href = run.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const icon = document.createElement('span');
    icon.className = 'console-run-icon';
    icon.dataset.tone = runTone(run);
    icon.setAttribute('aria-hidden', 'true');
    const body = document.createElement('span');
    const name = document.createElement('p');
    name.textContent = run.title || short(run.sha);
    const meta = document.createElement('small');
    const code = document.createElement('code');
    code.textContent = short(run.sha);
    meta.append(`${at(run.createdAt)} · `, code, ` · ${outcome(run)}`);
    const hint = document.createElement('span');
    hint.className = 'sr-only';
    hint.textContent = c.newWindow;
    body.append(name, meta, hint);
    const length = document.createElement('span');
    length.className = 'console-dur';
    if (run.status === 'completed') length.textContent = duration(Date.parse(run.updatedAt) - Date.parse(run.createdAt));
    link.append(icon, body, length);
    row.append(link);
    return row;
  }

  function emptyRow(message: string) {
    const row = document.createElement('li');
    row.className = 'console-empty-row';
    row.textContent = message;
    return row;
  }

  function keepAliveText(value: KeepAlive) {
    if (value === 'missing') return '还没有上线：合并到 main 以后，每天运行一次。';
    if (value === 'none') return '还没有运行过。';
    if (value.status !== 'completed') return `正在运行（${at(value.createdAt)} 开始）。`;
    return value.conclusion === 'success'
      ? `上次运行 ${at(value.createdAt)}，成功读到一条灵感。`
      : `上次运行 ${at(value.createdAt)}，没有成功：数据库可能已经暂停，或者暂时连不上。`;
  }

  function showKeepAlive(value: KeepAlive, stale?: number) {
    keepAlive.replaceChildren(keepAliveText(value) + (stale ? `（${clock.format(stale)} 读到）` : ''));
    if (typeof value === 'object') {
      const link = document.createElement('a');
      link.href = value.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = ' 查看';
      const hint = document.createElement('span');
      hint.className = 'sr-only';
      hint.textContent = c.newWindow;
      link.append(hint);
      keepAlive.append(link);
    }
  }

  function showCountsNote(live?: Run) {
    const built = commit ? `按本页面构建时的内容统计（${short(commit)}）` : '按本页面构建时的内容统计（本地构建）';
    countsNote.textContent = commit && live && live.sha !== commit
      ? `${built}。网站已经是 ${short(live.sha)}，重新载入本页后数字才是线上的。`
      : built;
  }

  function render(value: Snapshot) {
    const summary = summarize(value);
    state.dataset.tone = summary.tone;
    title.textContent = summary.title;
    text(detail, summary.detail);
    const shown = summary.live ?? summary.current;
    commitLine.replaceChildren();
    if (shown) commitLine.append(summary.live ? '线上：' : '最新：', commitLink(shown), ` ${shown.title}`);
    commitLine.hidden = !shown;
    const steps = summary.current?.jobs ?? [];
    jobs.replaceChildren(...steps.map((job) => {
      const item = document.createElement('li');
      item.dataset.tone = jobTone(job);
      const label = document.createElement('span');
      label.textContent = jobNames[job.name] ?? job.name;
      const result = document.createElement('b');
      result.textContent = job.status !== 'completed' ? (waiting.has(job.status) ? '排队中' : '进行中')
        : job.conclusion === 'skipped' ? '跳过' : job.conclusion === 'cancelled' ? '取消'
        : job.startedAt && job.completedAt ? duration(Date.parse(job.completedAt) - Date.parse(job.startedAt)) : '完成';
      item.append(label, result);
      return item;
    }));
    jobs.hidden = !steps.length;
    note.replaceChildren();
    if (summary.note) {
      note.append(summary.note);
      if (summary.current) {
        const link = document.createElement('a');
        link.className = 'text-link';
        link.href = summary.current.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = ` ${c.overview.viewRun}`;
        note.append(link);
      }
    }
    note.hidden = !summary.note;
    note.dataset.tone = summary.tone;
    showWarning(value);
    const allowance = value.remaining !== null && value.remaining <= 10 ? ` · 本小时还能查询 ${value.remaining} 次` : '';
    time.textContent = `读取于 ${clock.format(value.at)} · ${c.overview.source}${allowance}`;
    runsHeading.textContent = c.overview.recent;
    runList.replaceChildren(...(value.runs.length ? value.runs.map(runRow) : [emptyRow(c.overview.noRuns)]));
    showKeepAlive(value.keepAlive);
    showCountsNote(summary.live);
  }

  function showWarning(value: Snapshot) {
    const known = consoleCommits();
    const strays = known ? unexplainedCommits(value.commits ?? [], known) : [];
    warning.replaceChildren();
    warning.hidden = !strays.length;
    if (!strays.length) return;
    warning.append(`main 上有 ${strays.length} 个提交既不是合并的 PR，也不是控制台发布的：`);
    strays.forEach((commit, index) => {
      const link = document.createElement('a');
      link.href = `https://github.com/${repo}/commit/${commit.sha}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const code = document.createElement('code');
      code.textContent = short(commit.sha);
      link.append(code);
      warning.append(index ? '、' : '', link, ` ${commit.headline}（${at(commit.date)}）`);
    });
    warning.append('。如果不是你自己推送的，请到 GitHub 上检查：下一次部署会把它一起上线（改了控制台文件以外内容的，要等你合并 PR 或手动运行部署时才会上线）。');
  }

  function renderError(error: ReadError, previous: Snapshot | null) {
    const message = errorText(error);
    state.dataset.tone = message.tone;
    title.textContent = message.title;
    text(detail, message.detail);
    commitLine.hidden = true;
    jobs.hidden = true;
    note.dataset.tone = 'off';
    if (previous) {
      text(note, `上次读到的状态（${clock.format(previous.at)}，可能已经过时）：${summarize(previous).title}。`);
      runsHeading.textContent = c.overview.recentStale(clock.format(previous.at));
      runList.replaceChildren(...(previous.runs.length ? previous.runs.map(runRow) : [emptyRow(c.overview.noRuns)]));
      showKeepAlive(previous.keepAlive, previous.at);
    } else {
      text(note, '');
      runsHeading.textContent = c.overview.recent;
      runList.replaceChildren(emptyRow('暂时看不到部署记录。'));
      keepAlive.textContent = '暂时看不到：读不到 GitHub。';
    }
    time.textContent = '';
    warning.hidden = true;
    showCountsNote();
  }

  const visible = () => !stopped && root.dataset.view === 'console' && !section.hidden && document.visibilityState === 'visible';

  function schedule() {
    clearTimeout(timer);
    const busy = !lastError && snapshot?.runs[0] && snapshot.runs[0].status !== 'completed';
    const allowance = snapshot?.remaining == null || snapshot.remaining > 10;
    // While a run is under way, read again once a minute, a few times at most, and only while the overview shows and
    // no publish is being followed: that one the sheet follows.
    if (!stopped && busy && allowance && autoReads < 8 && visible() && !following()) {
      timer = setTimeout(() => { autoReads += 1; void read(true); }, freshFor);
    }
  }

  async function read(force = false) {
    if (reading || stopped) return;
    if (!force && snapshot && Date.now() - snapshot.at < freshFor) {
      lastError = null;
      render(snapshot);
      schedule();
      return;
    }
    // After GitHub said the hour's allowance is used up, nothing is asked until it resets, in any tab.
    const blocked = blockedUntil();
    if (Date.now() < blocked) {
      lastError = { kind: 'rate-limited', reset: blocked };
      renderError(lastError, snapshot);
      return;
    }
    reading = true;
    refresh.disabled = true;
    time.textContent = c.overview.refreshing;
    try {
      snapshot = await readGitHub(repo, snapshot);
      lastError = null;
      if (!stopped) render(snapshot);
    } catch (error) {
      lastError = (error as ReadError)?.kind ? error as ReadError : { kind: 'offline' };
      if (!stopped) renderError(lastError, snapshot);
    } finally {
      reading = false;
      // Refresh rests for ten seconds after a reading, so repeated clicks cannot use up the hour's allowance.
      setTimeout(() => { refresh.disabled = false; }, 10_000);
      schedule();
    }
  }

  // The published, translated and private counts, read with the owner's session: three HEAD requests. They are read
  // when the console opens, again when the overview shows (at most every 15 seconds), and after the Ideas section
  // changes the table, a burst of writes making one read. Only the newest read's answer is shown, so a slow
  // earlier one cannot put an old count back.
  let countsRead = 0;
  let countsTimer: ReturnType<typeof setTimeout> | undefined;
  async function readCounts(force = false) {
    if (stopped || (!force && Date.now() - countsAt < 15_000)) return;
    const thisRead = ++countsRead;
    countsAt = Date.now();
    const published = root.querySelectorAll<HTMLElement>('[data-ideas-published], [data-ideas-nav-count]');
    const tileNote = $('data-ideas-tile-note');
    const detailLine = $('data-ideas-published-detail');
    const count = (filter: (query: ReturnType<typeof head>) => ReturnType<typeof head>) => filter(head()).then(({ count: value, error }) => {
      if (error) throw error;
      return value ?? 0;
    });
    const head = () => client.from('ideas').select('id', { count: 'exact', head: true });
    try {
      const [total, english, drafts] = await Promise.all([
        count((query) => query.not('published_at', 'is', null)),
        count((query) => query.not('published_at', 'is', null).not('body_en', 'is', null)),
        count((query) => query.is('published_at', null)),
      ]);
      if (stopped || thisRead !== countsRead) return;
      published.forEach((element) => { element.textContent = String(total); });
      tileNote.textContent = `${english} 条有英文版 · ${drafts} 份私人草稿`;
      detailLine.textContent = `${total} 条，其中 ${english} 条有英文版（读取于 ${clock.format(countsAt)}）`;
    } catch {
      if (stopped || thisRead !== countsRead) return;
      countsAt = 0;
      published.forEach((element) => { element.textContent = '–'; });
      tileNote.textContent = '暂时读不到';
      detailLine.textContent = '暂时读不到，稍后再看。';
    }
  }

  refresh.addEventListener('click', () => { autoReads = 0; void read(true); void readCounts(); });
  document.addEventListener('visibilitychange', () => { if (visible()) { void read(); void readCounts(); } else clearTimeout(timer); });
  addEventListener('online', () => { if (lastError?.kind === 'offline' && visible()) void read(true); });
  void readCounts();

  return {
    shown() {
      if (stopped) return;
      void read();
      void readCounts();
    },
    publishesChanged() {
      if (stopped || !snapshot || lastError) return;
      showWarning(snapshot);
    },
    publishEnded() {
      if (stopped) return;
      autoReads = 0;
      // A reading from the last half minute stands, and is read again in a minute if its run is still under way.
      if (visible() && !reading && (!snapshot || Date.now() - snapshot.at > 30_000)) void read(true);
      else schedule();
    },
    countsChanged() {
      if (stopped) return;
      clearTimeout(countsTimer);
      countsTimer = setTimeout(() => void readCounts(true), 300);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(countsTimer);
      // Signed out: the private draft count goes with the rest of the owner's view.
      root.querySelectorAll<HTMLElement>('[data-ideas-published], [data-ideas-nav-count]').forEach((element) => { element.textContent = '–'; });
      $('data-ideas-tile-note').textContent = '';
      $('data-ideas-published-detail').textContent = '';
    },
  };
}
