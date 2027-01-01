// Reader comments moderation inside the console's 文章 section (ArticlesSection.astro).
// Reads recent comments from public.post_comments and lets the owner delete spam or unwanted
// comments using the owner's Supabase session (RLS enforces public.is_ideas_owner() on DELETE).
// Loads lazily when 文章 is opened, and degrades gracefully before 20270101000000_post_comments.sql runs.
import type { IdeasClient } from './ideas-client';
import { el, formatter } from './console-dom';

type CommentRow = {
  id: string;
  post_slug: string;
  author_name: string;
  author_url: string | null;
  body: string;
  locale: 'zh' | 'en';
  created_at: string;
};

type Options = {
  confirm: (question: string, action: string, cancel: string) => Promise<boolean>;
  timeZone?: string;
};

export type ConsoleComments = {
  shown: () => void;
  stop: () => void;
};

const COLUMNS = 'id,post_slug,author_name,author_url,body,locale,created_at';

function safeUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function isMissingTable(status: number, payload: unknown): boolean {
  if (status === 404) return true;
  if (!payload || typeof payload !== 'object') return false;
  const code = (payload as { code?: unknown }).code;
  return code === '42P01' || code === 'PGRST205';
}

export function startConsoleComments(root: HTMLElement, client: IdeasClient, options: Options): ConsoleComments {
  const box = root.querySelector<HTMLElement>('[data-console-comments]');
  if (!box) return { shown: () => {}, stop: () => {} };

  const status = box.querySelector<HTMLElement>('[data-comments-mod-status]')!;
  const count = box.querySelector<HTMLElement>('[data-comments-mod-count]')!;
  const list = box.querySelector<HTMLUListElement>('[data-comments-mod-list]')!;
  const refresh = box.querySelector<HTMLButtonElement>('[data-comments-mod-refresh]')!;
  const url = root.dataset.url;
  const key = root.dataset.key;
  const { at } = formatter(options.timeZone);

  let stopped = false;
  let loaded = false;
  let loading = false;
  let rows: CommentRow[] = [];
  const deleting = new Set<string>();

  function render() {
    count.textContent = rows.length ? `${rows.length} 条` : '';
    count.hidden = rows.length === 0;
    list.hidden = rows.length === 0;
    if (!rows.length) {
      list.replaceChildren();
      return;
    }
    list.replaceChildren(...rows.map((row) => {
      const link = safeUrl(row.author_url);
      const author = link
        ? el('a', { href: link, target: '_blank', rel: 'noopener noreferrer', class: 'text-link' }, row.author_name)
        : el('strong', {}, row.author_name);
      const postLink = el('a', {
        href: `/blog/${row.post_slug}/#comments`,
        target: '_blank',
        rel: 'noopener noreferrer',
        class: 'text-link console-slug',
        lang: 'en',
      }, `/blog/${row.post_slug}/`);
      const remove = el('button', { type: 'button', class: 'btn-fill console-danger' }, '删除') as HTMLButtonElement;
      remove.disabled = deleting.has(row.id);
      remove.addEventListener('click', () => { void removeComment(row, remove); });
      return el('li', { class: 'console-row console-comment-row', 'data-mod-comment-id': row.id },
        el('div', { class: 'console-row-main' },
          el('p', { class: 'console-meta' },
            author,
            el('span', {}, row.locale === 'en' ? 'EN' : '中文'),
            el('time', { datetime: row.created_at }, at(row.created_at)),
            postLink),
          el('p', { class: 'console-comment-body' }, row.body)),
        remove);
    }));
  }

  async function removeComment(row: CommentRow, button: HTMLButtonElement) {
    if (deleting.has(row.id) || !url || !key) return;
    const confirmed = await options.confirm(
      `删除 ${row.author_name} 在 /blog/${row.post_slug}/ 下的这条评论？删除后无法恢复。`,
      '确认删除',
      '取消',
    );
    if (!confirmed || stopped) return;
    deleting.add(row.id);
    button.disabled = true;
    try {
      const { data } = await client.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error('no_session');
      const response = await fetch(`${url}/rest/v1/post_comments?id=eq.${encodeURIComponent(row.id)}`, {
        method: 'DELETE',
        headers: {
          apikey: key,
          authorization: `Bearer ${token}`,
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (stopped) return;
      rows = rows.filter((item) => item.id !== row.id);
      status.textContent = rows.length ? '已删除该条评论。' : '目前还没有读者评论。';
      render();
    } catch {
      if (!stopped) status.textContent = '删除评论失败，请稍后重试。';
    } finally {
      deleting.delete(row.id);
      if (!stopped) render();
    }
  }

  async function load() {
    if (loading || stopped || !url || !key) return;
    loading = true;
    refresh.disabled = true;
    status.textContent = '正在读取读者评论…';
    try {
      const query = new URLSearchParams({
        select: COLUMNS,
        order: 'created_at.desc,id.desc',
        limit: '50',
      });
      const response = await fetch(`${url}/rest/v1/post_comments?${query}`, {
        headers: { apikey: key, accept: 'application/json' },
      });
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        if (isMissingTable(response.status, payload)) {
          rows = [];
          render();
          status.textContent = '评论表还没有建好：在 Supabase SQL Editor 执行 20270101000000_post_comments.sql 后即可启用读者评论与管理。';
          loaded = true;
          return;
        }
        throw new Error(`HTTP ${response.status}`);
      }
      const data: unknown = await response.json();
      if (!Array.isArray(data)) throw new Error('invalid');
      if (stopped) return;
      rows = data as CommentRow[];
      loaded = true;
      status.textContent = rows.length ? '显示最近 50 条读者评论，可直接删除垃圾评论。' : '目前还没有读者评论。';
      render();
    } catch {
      if (!stopped) status.textContent = '暂时读不到读者评论，稍后点刷新再试。';
    } finally {
      loading = false;
      refresh.disabled = false;
    }
  }

  const onRefresh = () => { void load(); };
  refresh.addEventListener('click', onRefresh);

  return {
    shown() {
      if (!loaded) void load();
    },
    stop() {
      stopped = true;
      refresh.removeEventListener('click', onRefresh);
      rows = [];
      list.replaceChildren();
      list.hidden = true;
      count.hidden = true;
      status.textContent = '';
    },
  };
}
