// 发布记录 (src/components/console/HistorySection.astro): the console's publish records, newest first. Each says what
// it changed (List100 goals, videos, facts, 关于), its commit, and how it ended: published and live, a check that failed, nothing committed and why, or
// undone. A committed publish can be undone from here; the one being followed opens its progress.
import { publishCopy as p } from './console-copy';
import { describe } from './console-goals';
import { describeChange } from './console-curiosities';
import { describeProfile } from './console-profile';
import { describeArticle } from './console-article-items';
import type { Goal, Profile, Publish, Publishing } from './console-publish';
import { failureText, type PublishSheet } from './console-sheet';
import { cachedSnapshot, deployed } from './console-github';
import type { Run } from './console-github';
import { commitLink, el, formatter } from './console-dom';

export function startHistory(root: HTMLElement, publishing: Publishing, sheet: PublishSheet, options: { repo: string; timeZone?: string }) {
  const $ = <T extends HTMLElement>(hook: string) => root.querySelector<T>(`[${hook}]`)!;
  const notice = $('data-history-notice');
  const initial = notice.textContent ?? '';
  const list = $('data-history-list');
  const empty = list.innerHTML;
  const { at } = formatter(options.timeZone);

  // What a record concerns: what it changed, or, stopped before it knew, the drafts it was publishing.
  function concerned(record: Publish) {
    if (record.items.length) return record.items.map((item) => `${item.kind ?? 'list100'}:${item.key}`);
    const ids = new Set(record.drafts.map((draft) => draft.id));
    return (['list100', 'video', 'fact', 'profile'] as const)
      .flatMap((kind) => [...publishing.draftsOf(kind), ...publishing.deletedOf(kind)])
      .filter((draft) => ids.has(draft.id)).map((draft) => `${draft.kind}:${draft.item_key}`);
  }

  // A record's state, and what it says beside: only a failed one, or a stopped undo, says nothing was committed.
  function state(record: Publish): { tone: string; text: string; note?: string } {
    const reason = failureText(record.reason ?? '', undefined, concerned(record));
    switch (record.status) {
      case 'publishing': return { tone: 'busy', text: '正在发布' };
      case 'unknown': return { tone: 'busy', text: p.unsure.title, note: '提交可能已经在 main 上，正在到 main 上核对。' };
      case 'failed': return { tone: 'off', text: '没有提交', note: reason };
      case 'reverting': return { tone: 'busy', text: '正在撤回' };
      case 'undo_unknown': return { tone: 'busy', text: p.unsure.undoTitle, note: '撤回的提交可能已经在 main 上，正在到 main 上核对。' };
      case 'reverted': return { tone: 'off', text: '已撤回' };
      default: return { ...deployState(record), note: record.reason ? `撤回没有完成：${reason}` : undefined };
    }
  }

  // How a committed publish ended: from the runs this tab followed, or from the console's last reading of GitHub (no new
  // request). A deploy of a commit main reached later carries this one too, since main only moves forward; a deploy of
  // an earlier commit never does, however close in time. Later by main's own order when the reading lists both commits,
  // else by run number once this commit's own run is known (GitHub numbers runs in order), else by time after the record.
  function deployState(record: Publish) {
    const snapshot = cachedSnapshot(options.repo);
    const runs = snapshot?.runs ?? [];
    const own = runs.find((run) => run.sha === record.commit_sha);
    const place = (sha: string | null) => (snapshot?.commits ?? []).findIndex((commit) => commit.sha === sha);
    const later = (run: Run) => {
      const mine = place(record.commit_sha);
      const theirs = place(run.sha);
      if (mine >= 0 && theirs >= 0) return theirs < mine;
      if (own) return run.id > own.id;
      return Date.parse(run.createdAt) > Date.parse(record.updated_at);
    };
    const carried = runs.find((run) => run.sha !== record.commit_sha && deployed(run) && later(run));
    const followed = sheet.outcome(record.commit_sha);
    if ((own && deployed(own)) || followed === 'live') return { tone: 'ok', text: '已上线' };
    if (carried) return { tone: 'ok', text: `已随 ${carried.sha.slice(0, 7)} 一起上线` };
    // Under way while GitHub cannot be read: nothing to show as moving.
    if (followed === 'unseen') return { tone: 'wait', text: '正在上线' };
    if (followed === 'waiting' || followed === 'running' || (own && own.status !== 'completed')) return { tone: 'busy', text: '正在上线' };
    if (followed === 'failed' || followed === 'cancelled' || (own && own.status === 'completed')) {
      return { tone: 'bad', text: own?.conclusion === 'cancelled' || followed === 'cancelled' ? '运行被取消，没有上线' : p.buildFailed };
    }
    return { tone: 'ok', text: '已提交' };
  }

  function row(record: Publish) {
    const { tone, text, note } = state(record);
    const changes = record.items.map((item) => el('li', {}, (item.kind ?? 'list100') === 'list100'
      ? describe(item.change as Parameters<typeof describe>[0], item.before as Goal | null, item.after as Goal)
      : item.kind === 'profile' ? describeProfile(item.before as Profile | null, item.after as Profile)
        : item.kind === 'article' ? describeArticle(item) : describeChange(item)));
    const commits = el('p', { class: 'console-meta' },
      el('span', {}, at(record.created_at)),
      record.commit_sha ? el('span', {}, '提交 ', commitLink(options.repo, record.commit_sha)) : null,
      record.revert_sha ? el('span', {}, '撤回 ', commitLink(options.repo, record.revert_sha)) : null,
      record.rerun_at ? el('span', {}, '已重新运行一次') : null);
    const buttons: HTMLElement[] = [];
    if (sheet.tracking() === record.id) {
      const progress = el('button', { class: 'ideas-edit', type: 'button' }, '查看进度');
      progress.addEventListener('click', () => sheet.showProgress(record.id));
      buttons.push(progress);
    }
    if (record.status === 'committed') {
      const undo = el('button', { class: 'ideas-edit console-danger', type: 'button' }, '撤回');
      undo.addEventListener('click', () => void sheet.undo(record.id));
      buttons.push(undo);
    }
    return el('li', { class: 'console-row console-publish-row', 'data-publish-id': record.id },
      el('span', { class: 'console-run-icon', 'data-tone': tone, 'aria-hidden': 'true' }),
      el('div', { class: 'console-row-main' },
        el('h3', {}, text),
        note ? el('p', { class: 'console-publish-note' }, note) : null,
        changes.length ? el('ul', { class: 'console-publish-items' }, ...changes) : null,
        commits),
      buttons.length ? el('div', { class: 'console-row-actions' }, ...buttons) : null);
  }

  function render() {
    const setup = publishing.setup;
    if (setup.state === 'off') {
      notice.hidden = false;
      notice.textContent = `${p.paused.includes(setup.reason) ? p.pausedLead : p.offLead}${p.off[setup.reason] ?? p.off.unknown}`;
    } else {
      notice.hidden = setup.state === 'ready';
      notice.textContent = setup.state === 'checking' ? p.checking : initial;
    }
    const records = publishing.publishes;
    if (!records.length) list.innerHTML = empty;
    else list.replaceChildren(...records.map(row));
  }

  const unsubscribe = publishing.on(render);
  render();
  return {
    render,
    stop() {
      unsubscribe();
      notice.hidden = false;
      notice.textContent = initial;
      list.innerHTML = empty;
    },
  };
}

