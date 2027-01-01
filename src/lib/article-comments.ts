// Public article reader comments talking directly to Supabase PostgREST via plain fetch.
// Keeps @supabase/supabase-js and src/i18n.ts out of article bundles; UI strings arrive in data-i18n.

export type ArticleComment = {
  id: string;
  post_slug: string;
  author_name: string;
  author_url: string | null;
  body: string;
  locale: 'zh' | 'en';
  created_at: string;
};

export const COMMENT_LIMITS = { name: 40, url: 200, email: 120, body: 2000 } as const;
export const COMMENT_COOLDOWN_MS = 30_000;

const COLUMNS = 'id,post_slug,author_name,author_url,body,locale,created_at';
const PROFILE_KEY = 'kosa:comment-profile';

export type CommentValidation =
  | { ok: true; data: { author_name: string; author_url: string | null; author_email: string | null; body: string } }
  | { ok: false; field: 'name' | 'url' | 'email' | 'body'; code: 'missing' | 'too_long' | 'invalid' };

const len = (s: string) => Array.from(s).length;

export function safeHttpUrl(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  if (!s || /\s/.test(s) || len(s) > COMMENT_LIMITS.url) return null;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}

export function validateCommentInput(input: {
  name: string; url?: string; email?: string; body: string;
}): CommentValidation {
  const name = input.name.trim();
  if (!name) return { ok: false, field: 'name', code: 'missing' };
  if (len(name) > COMMENT_LIMITS.name) return { ok: false, field: 'name', code: 'too_long' };

  const rawUrl = (input.url ?? '').trim();
  let author_url: string | null = null;
  if (rawUrl) {
    if (len(rawUrl) > COMMENT_LIMITS.url) return { ok: false, field: 'url', code: 'too_long' };
    author_url = safeHttpUrl(rawUrl);
    if (!author_url) return { ok: false, field: 'url', code: 'invalid' };
  }

  const rawEmail = (input.email ?? '').trim();
  let author_email: string | null = null;
  if (rawEmail) {
    if (len(rawEmail) > COMMENT_LIMITS.email) return { ok: false, field: 'email', code: 'too_long' };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) return { ok: false, field: 'email', code: 'invalid' };
    author_email = rawEmail;
  }

  const body = input.body.trim();
  if (!body) return { ok: false, field: 'body', code: 'missing' };
  if (len(body) > COMMENT_LIMITS.body) return { ok: false, field: 'body', code: 'too_long' };
  return { ok: true, data: { author_name: name, author_url, author_email, body } };
}

export function isMissingCommentsTable(status: number, payload: unknown): boolean {
  if (status === 404) return true;
  if (!payload || typeof payload !== 'object') return false;
  const { code, message } = payload as { code?: unknown; message?: unknown };
  return code === '42P01' || code === 'PGRST205'
    || (typeof message === 'string' && /post_comments/i.test(message) && /(?:does not exist|schema cache|not found)/i.test(message));
}

export function formatCommentDate(iso: string, locale: 'zh' | 'en', timeZone = 'Asia/Shanghai'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en', {
    dateStyle: 'medium', timeStyle: 'short', timeZone,
  }).format(date);
}

export function initArticleComments(root: HTMLElement) {
  const d = root.dataset;
  const i18n = JSON.parse(d.i18n || '{}') as Record<string, string>;
  const { url, key, slug = '', timezone = 'Asia/Shanghai' } = d;
  const locale: 'zh' | 'en' = d.locale === 'en' ? 'en' : 'zh';
  const q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;

  const statusEl = q('[data-comments-status]');
  const retryBtn = q<HTMLButtonElement>('[data-comments-retry]');
  const countEl = q('[data-comments-count]');
  const emptyEl = q('[data-comments-empty]');
  const listEl = q<HTMLOListElement>('[data-comments-list]');
  const form = q<HTMLFormElement>('[data-comments-form]');
  const nameIn = q<HTMLInputElement>('[data-comment-input="name"]');
  const urlIn = q<HTMLInputElement>('[data-comment-input="url"]');
  const emailIn = q<HTMLInputElement>('[data-comment-input="email"]');
  const bodyIn = q<HTMLTextAreaElement>('[data-comment-input="body"]');
  const hpIn = q<HTMLInputElement>('[data-comment-hp]');
  const charCount = q('[data-comment-count]');
  const submitBtn = q<HTMLButtonElement>('[data-comments-submit]');
  const feedback = q('[data-comments-feedback]');

  if (!url || !key || !slug) {
    root.dataset.state = 'unavailable';
    statusEl.textContent = i18n.u ?? '';
    return;
  }

  let items: ArticleComment[] = [];
  let busy = false;
  let sending = false;

  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}') as { name?: string; url?: string };
    if (saved.name && !nameIn.value) nameIn.value = saved.name.slice(0, COMMENT_LIMITS.name);
    if (saved.url && !urlIn.value) urlIn.value = saved.url.slice(0, COMMENT_LIMITS.url);
  } catch {}

  const syncCount = () => {
    const n = len(bodyIn.value);
    charCount.textContent = `${n}/${COMMENT_LIMITS.body}`;
    charCount.dataset.over = String(n > COMMENT_LIMITS.body);
  };
  syncCount();

  const setFeedback = (text: string, tone: 'ok' | 'error' | '' = '') => {
    feedback.textContent = text;
    feedback.dataset.tone = tone;
  };

  function renderList() {
    countEl.textContent = items.length ? (i18n.c ?? '{count}').replace('{count}', String(items.length)) : '';
    countEl.hidden = !items.length;
    listEl.hidden = !items.length;
    emptyEl.hidden = items.length > 0;
    listEl.replaceChildren(...items.map((c) => {
      const li = document.createElement('li');
      li.className = 'comment-item';
      li.dataset.commentId = c.id;
      const meta = document.createElement('div');
      meta.className = 'comment-meta';
      const href = safeHttpUrl(c.author_url);
      const author = document.createElement(href ? 'a' : 'span');
      author.className = href ? 'comment-author comment-author-link' : 'comment-author';
      author.textContent = c.author_name;
      if (href) {
        (author as HTMLAnchorElement).href = href;
        (author as HTMLAnchorElement).target = '_blank';
        (author as HTMLAnchorElement).rel = 'noopener noreferrer ugc nofollow';
      }
      meta.append(author);
      if (c.locale && c.locale !== locale) {
        const badge = document.createElement('span');
        badge.className = 'comment-locale';
        badge.textContent = c.locale === 'zh' ? (i18n.bz ?? '中文') : (i18n.be ?? 'EN');
        meta.append(badge);
      }
      const time = document.createElement('time');
      time.className = 'comment-time';
      time.dateTime = c.created_at;
      time.textContent = formatCommentDate(c.created_at, locale, timezone);
      meta.append(time);
      const body = document.createElement('p');
      body.className = 'comment-body';
      body.dir = 'auto';
      if (c.locale !== locale) body.lang = c.locale === 'zh' ? 'zh-CN' : 'en';
      body.textContent = c.body;
      li.append(meta, body);
      return li;
    }));
  }

  async function load() {
    if (busy) return;
    busy = true;
    root.dataset.state = 'loading';
    statusEl.textContent = i18n.l ?? '';
    statusEl.hidden = false;
    retryBtn.hidden = emptyEl.hidden = listEl.hidden = form.hidden = true;
    try {
      const qs = new URLSearchParams({ select: COLUMNS, post_slug: `eq.${slug}`, order: 'created_at.asc,id.asc', limit: '200' });
      const res = await fetch(`${url}/rest/v1/post_comments?${qs}`, { headers: { apikey: key!, accept: 'application/json' } });
      if (!res.ok) {
        if (isMissingCommentsTable(res.status, await res.json().catch(() => null))) {
          root.dataset.state = 'not-ready';
          statusEl.textContent = i18n.n ?? i18n.u ?? '';
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const rows: unknown = await res.json();
      if (!Array.isArray(rows)) throw new Error('bad');
      items = rows.filter((r): r is ArticleComment => !!r && typeof r === 'object'
        && typeof (r as ArticleComment).id === 'string' && typeof (r as ArticleComment).body === 'string');
      root.dataset.state = 'ready';
      statusEl.textContent = '';
      statusEl.hidden = true;
      form.hidden = false;
      renderList();
    } catch {
      root.dataset.state = 'error';
      statusEl.textContent = i18n.e ?? '';
      retryBtn.hidden = false;
    } finally {
      busy = false;
    }
  }

  retryBtn.addEventListener('click', () => { void load(); });
  bodyIn.addEventListener('input', () => { syncCount(); if (feedback.dataset.tone === 'error') setFeedback(''); });
  for (const el of [nameIn, urlIn, emailIn]) el.addEventListener('input', () => { if (feedback.dataset.tone === 'error') setFeedback(''); });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (sending || form.hidden) return;
    if (hpIn.value.trim()) {
      bodyIn.value = '';
      syncCount();
      setFeedback(i18n.ok ?? '', 'ok');
      return;
    }
    const cdKey = `kosa:comment-cd:${slug}`;
    let rem = 0;
    try { rem = Math.max(0, Number(sessionStorage.getItem(cdKey) ?? 0) - Date.now()); } catch {}
    if (rem > 0) {
      setFeedback((i18n.ec ?? '{seconds}').replace('{seconds}', String(Math.max(1, Math.ceil(rem / 1000)))), 'error');
      return;
    }
    const checked = validateCommentInput({ name: nameIn.value, url: urlIn.value, email: emailIn.value, body: bodyIn.value });
    if (!checked.ok) {
      const msgKey = checked.field === 'name' ? (checked.code === 'too_long' ? 'enl' : 'en')
        : checked.field === 'url' ? 'eu' : checked.field === 'email' ? 'em' : (checked.code === 'too_long' ? 'ebl' : 'eb');
      setFeedback(i18n[msgKey] ?? '', 'error');
      ({ name: nameIn, url: urlIn, email: emailIn, body: bodyIn })[checked.field].focus();
      return;
    }
    sending = true;
    submitBtn.disabled = true;
    setFeedback(i18n.s ?? '');
    try {
      const res = await fetch(`${url}/rest/v1/post_comments?select=${COLUMNS}`, {
        method: 'POST',
        headers: { apikey: key!, 'content-type': 'application/json', accept: 'application/json', prefer: 'return=representation' },
        body: JSON.stringify({ post_slug: slug, ...checked.data, locale }),
      });
      if (!res.ok) {
        if (isMissingCommentsTable(res.status, await res.json().catch(() => null))) {
          root.dataset.state = 'not-ready';
          statusEl.textContent = i18n.n ?? i18n.u ?? '';
          statusEl.hidden = false;
          form.hidden = true;
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const raw: unknown = await res.json().catch(() => null);
      const row = Array.isArray(raw) ? raw[0] : raw;
      items = [...items, row && typeof row === 'object' && typeof (row as ArticleComment).id === 'string'
        ? row as ArticleComment
        : { id: crypto.randomUUID(), post_slug: slug, author_name: checked.data.author_name, author_url: checked.data.author_url, body: checked.data.body, locale, created_at: new Date().toISOString() }];
      renderList();
      try {
        localStorage.setItem(PROFILE_KEY, JSON.stringify({ name: checked.data.author_name, url: checked.data.author_url ?? '' }));
        sessionStorage.setItem(cdKey, String(Date.now() + COMMENT_COOLDOWN_MS));
      } catch {}
      bodyIn.value = '';
      syncCount();
      setFeedback(i18n.ok ?? '', 'ok');
    } catch {
      setFeedback(i18n.se ?? '', 'error');
    } finally {
      sending = false;
      submitBtn.disabled = false;
    }
  });

  void load();
}
