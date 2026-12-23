// 发布记录 (src/components/console/HistorySection.astro): the console's publish records, newest first. Each says what
// it changed, its commit, and how it ended: published and live, a check that failed, nothing committed and why, or
// undone. A committed publish can be undone from here; the one being followed opens its progress.
import { publishCopy as p } from './console-copy';
import { describe } from './console-goals';
import type { Publish, Publishing } from './console-publish';
import type { PublishSheet } from './console-sheet';
import { cachedSnapshot, deployed } from './console-github';
import { commitLink, el, formatter } from './console-dom';

export function startHistory(root: HTMLElement, publishing: Publishing, sheet: PublishSheet, options: { repo: string; timeZone?: string }) {
  const $ = <T extends HTMLElement>(hook: string) => root.querySelector<T>(`[${hook}]`)!;
  const notice = $('data-history-notice');
  const initial = notice.textContent ?? '';
  const list = $('data-history-list');
  const empty = list.innerHTML;
  const { at } = formatter(options.timeZone);

  function state(record: Publish) {
    switch (record.status) {
      case 'publishing': return { tone: 'busy', text: '正在发布' };
      case 'failed': return { tone: 'off', text: `没有提交：${record.reason === 'stopped' ? '发布中途停下了，什么都没有提交。' : p.failed[record.reason ?? ''] ?? p.failedFallback}` };
      case 'reverting': return { tone: 'busy', text: '正在撤回' };
      case 'reverted': return { tone: 'off', text: '已撤回' };
      default: {
        const { tone, text } = deployState(record);
        return { tone, text: record.reason === 'undo_conflict' ? `${text} · 撤回没有完成：${p.failed.undo_conflict}` : text };
      }
    }
  }

  // How a committed publish ended: from the runs this tab followed, or from the console's last reading of GitHub (no new
  // request). A later run that deployed carries the commit too, since main only moves forward.
  function deployState(record: Publish) {
    const runs = cachedSnapshot(options.repo)?.runs ?? [];
    const own = runs.find((run) => run.sha === record.commit_sha);
    const carried = runs.find((run) => run.sha !== record.commit_sha && deployed(run) && Date.parse(run.createdAt) >= Date.parse(record.updated_at) - 60_000);
    const followed = sheet.outcome(record.commit_sha);
    if ((own && deployed(own)) || followed === 'live') return { tone: 'ok', text: '已上线' };
    if (carried) return { tone: 'ok', text: `已随 ${carried.sha.slice(0, 7)} 一起上线` };
    if (followed === 'waiting' || followed === 'running' || (own && own.status !== 'completed')) return { tone: 'busy', text: '正在上线' };
    if (followed === 'failed' || followed === 'cancelled' || (own && own.status === 'completed')) {
      return { tone: 'bad', text: own?.conclusion === 'cancelled' || followed === 'cancelled' ? '运行被取消，没有上线' : p.buildFailed };
    }
    return { tone: 'ok', text: '已提交' };
  }

  function row(record: Publish) {
    const { tone, text } = state(record);
    const changes = record.items.map((item) => el('li', {}, describe(item.change, item.before, item.after)));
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
        changes.length ? el('ul', { class: 'console-publish-items' }, ...changes) : null,
        commits),
      buttons.length ? el('div', { class: 'console-row-actions' }, ...buttons) : null);
  }

  function render() {
    const setup = publishing.setup;
    if (setup.state === 'off') {
      notice.hidden = false;
      notice.textContent = `${p.offLead}${p.off[setup.reason] ?? p.off.unknown}`;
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
