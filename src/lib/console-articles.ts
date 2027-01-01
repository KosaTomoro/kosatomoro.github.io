// 文章 in the console (src/components/console/ArticlesSection.astro and the article sheets in Sheets.astro). Until
// publishing is set up, or while the publish function or the database is a step behind, it leaves the read-only list
// in place and says which step is missing. Once both are there, it lists main's articles with the owner's drafts over
// them (已上线, 有未发布的修改, 草稿, 已下线, 待删除) and opens each in a sheet: both languages' title, description and Markdown
// body with its tools, and the address, dates, category and tags. Every change is a private draft saved two seconds
// after typing stops, holding both files whole, changed only where a field changed (src/lib/article-files.ts), so an
// article opened and saved without a change publishes nothing. The Markdown is checked as the build checks it, line by
// line, while it is typed. New images are encoded here and kept private until they are published (console-covers.ts).
// The preview shows the article page's own component and styles; the history lists the commits that changed the
// article, read anonymously from GitHub, and restores one as a draft. Taking an article offline, putting it back, and
// deleting one that is offline are publishes like any other, from the same checklist.
import { articleCopy as t, publishCopy as p } from './console-copy';
import { about as concerns, type ArticleData, type ArticleSummary, type Draft, type Publishing, quiesce } from './console-publish';
import { renderMarkdown } from './console-rules/article-markdown.ts';
import {
  articleProblems, astroBody, englishTag, enFields, newEnFile, newZhFile, readFile, setEnFields, setZhFields,
  tagNameProblem, zhFields, type ArticleProblem, type ParsedFile, type SiteContext, type ZhFields,
} from './console-rules/article-files.ts';
import { categories } from './console-rules/categories.ts';
import { charCount, isPostSlug, limits, type TagName } from './console-rules/content-schema.ts';
import { dataAddress, encodePostImage, postImageName, previewUpload, uploadImage } from './console-covers';
import { readFileAt, readFileHistory, type FileCommit, type ReadError } from './console-github';
import { el, formatter, rove } from './console-dom';
import type { PendingChange } from './console-curiosities';

type Options = {
  confirm: (question: string, action: string, cancel: string) => Promise<boolean>;
  /** Opens the publish sheet with only these items ticked (kind:key). */
  publish: (keys: string[]) => void;
  /** What to say beside an article a publish is taking live, or whose outcome is being checked. */
  mark: (slug: string) => string | null;
  changed: () => void;
  repo: string;
  timeZone?: string;
};
export type ArticlesEditor = {
  pending: () => PendingChange[];
  /** Sets or clears 更新于 (today, in the site's time zone) on an article's draft, for the publish sheet's box. */
  markUpdated: (slug: string, on: boolean) => Promise<void>;
  /** Whether the publish sheet offers 更新于 for this article, and whether it is ticked. */
  updatedBox: (slug: string) => { shown: boolean; checked: boolean };
  unsaved: () => boolean;
  flush: () => Promise<void>;
  render: () => void;
  stop: () => void;
};

type Language = 'zh' | 'en';
type MainArticle = { slug: string; zh: string | null; en: string | null };
type Session = {
  slug: string;
  /** What main has of the article, read when the sheet opened; null for one main does not have. */
  main: MainArticle | null;
  mainImages: string[];
  draftId: string; revision: number | null; base: MainArticle | null; working: ArticleData;
  dirty: boolean; saving: Promise<void> | null; failed: boolean; conflict: boolean; savedAt: number | null;
  timer?: ReturnType<typeof setTimeout>;
  /** A save of this draft was sent: it may be in the database even when no answer said so. */
  sent: boolean;
  /** The typing pause ran out while a save was under way: what was typed is saved once that one ends. */
  due: boolean;
  /** The problems the last check found (null before the first), which keep 发布这一项… off until they are gone. */
  problems: ArticleProblem[] | null;
};

const say = (element: HTMLElement, text: string) => { if (element.textContent !== text) element.textContent = text; };
const core = (article: { slug: string; zh: string | null; en: string | null } | null) => (article ? JSON.stringify([article.slug, article.zh, article.en]) : 'null');
const dotted = (date: string) => date.replaceAll('-', '.');
const languageTag = { zh: 'zh-CN', en: 'en' } as const;
const deleting = (data: ArticleData | null | undefined) => !!data && data.zh === null && data.en === null;
const imageNames = /\/images\/posts\/([a-z][a-z0-9-]*)\/([0-9a-f]{12}\.(?:webp|jpg|gif))/g;

/** Minutes of reading, as src/lib/posts.ts counts them: code left out, a Chinese character 1/350, a word 1/220. */
function readingMinutes(body: string) {
  const text = body.replace(/^[ \t]*((`|~)\2{2,})[^\n]*\n[\s\S]*?^[ \t]*\1\2*[ \t]*$/gm, '').replace(/\]\([^)]+\)/g, ']');
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = text.replace(/\p{Script=Han}/gu, ' ').match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return Math.max(1, Math.ceil(han / 350 + words / 220));
}
/** Today in the site's time zone, YYYY-MM-DD. */
const today = (timeZone?: string) => new Intl.DateTimeFormat('en-CA', { timeZone: timeZone ?? 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function startArticles(root: HTMLElement, publishing: Publishing, options: Options): ArticlesEditor {
  const $ = <T extends HTMLElement>(scope: ParentNode, hook: string) => scope.querySelector<T>(`[${hook}]`)!;
  const section = $(root, 'data-articles');
  const notice = $(section, 'data-articles-notice');
  const readOnlyText = notice.textContent ?? '';
  const staticView = $(section, 'data-articles-static');
  const editorView = $(section, 'data-articles-editor');
  const summary = $(section, 'data-articles-summary');
  const list = $(section, 'data-article-list');
  const addButton = $<HTMLButtonElement>(section, 'data-article-add');
  const deletedWrap = $(section, 'data-articles-deleted-wrap');
  const deletedList = $(section, 'data-articles-deleted');
  const counts = [...root.querySelectorAll<HTMLElement>('[data-articles-nav-count], [data-articles-tile-count]')];
  const tileNote = root.querySelector<HTMLElement>('[data-articles-tile-note]');
  const builtCounts = counts.map((element) => element.textContent ?? '');
  const builtNote = tileNote?.textContent ?? '';

  const sheet = $<HTMLDialogElement>(root, 'data-article-sheet');
  const sheetTitle = $(sheet, 'data-article-title');
  const state = $(sheet, 'data-article-state');
  const saveToast = $(sheet, 'data-article-save-toast');
  const alertBox = $(sheet, 'data-article-alert');
  const alertText = $(sheet, 'data-article-alert-text');
  const alertActions = $(sheet, 'data-article-alert-actions');
  const loading = $(sheet, 'data-article-loading');
  const form = $(sheet, 'data-article-form');
  const tabs = $(sheet, 'data-article-tabs');
  const layoutGroup = $(sheet, 'data-article-layout');
  const panels = Object.fromEntries(['zh', 'en', 'settings'].map((name) => [name, $(sheet, `data-article-panel="${name}"`)])) as Record<string, HTMLElement>;
  const dropzones = { zh: $(sheet, 'data-article-dropzone="zh"'), en: $(sheet, 'data-article-dropzone="en"') };
  const livePreview = $(sheet, 'data-article-live-preview');
  const liveTitle = $(sheet, 'data-article-live-title');
  const liveEmpty = $(sheet, 'data-article-live-empty');
  const liveStage = $(sheet, 'data-article-live-stage');
  const englishFields = $(sheet, 'data-article-fields="en"');
  const englishNote = $(sheet, 'data-article-english-note');
  const englishToggle = $<HTMLButtonElement>(sheet, 'data-article-english-toggle');
  const englishVisibility = $<HTMLButtonElement>(sheet, 'data-article-english-visibility');
  const inputs = new Map([...sheet.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-article-input]')].map((input) => [input.dataset.articleInput!, input]));
  const bodies = { zh: $<HTMLTextAreaElement>(sheet, 'data-article-body="zh"'), en: $<HTMLTextAreaElement>(sheet, 'data-article-body="en"') };
  const problemLists = { zh: $(sheet, 'data-article-problems="zh"'), en: $(sheet, 'data-article-problems="en"') };
  const slugHint = $(sheet, 'data-article-slug-hint');
  const tagList = $(sheet, 'data-article-tag-list');
  const tagChips = $(sheet, 'data-article-tag-chips');
  const tagNamesBox = $(sheet, 'data-article-tag-names');
  const tagNameList = $(sheet, 'data-article-tag-name-list');
  const imageFile = $<HTMLInputElement>(sheet, 'data-article-image-file');
  const imageStatus = $(sheet, 'data-article-image-status');
  const note = $(sheet, 'data-article-note');
  const previewButton = $<HTMLButtonElement>(sheet, 'data-article-preview');
  const historyButton = $<HTMLButtonElement>(sheet, 'data-article-history');
  const discardButton = $<HTMLButtonElement>(sheet, 'data-article-discard');
  const visibilityButton = $<HTMLButtonElement>(sheet, 'data-article-visibility');
  const deleteButton = $<HTMLButtonElement>(sheet, 'data-article-delete');
  const publishButton = $<HTMLButtonElement>(sheet, 'data-article-publish');
  const actions = $(sheet, 'data-article-actions');
  const { at, clock } = formatter(options.timeZone);

  let session: Session | null = null;
  let stopped = false;
  let focused = false;
  let opener: HTMLElement | null = null;
  let tab = 'zh';
  type LayoutMode = 'single' | 'bilingual' | 'preview';
  let layout: LayoutMode = 'single';
  const wideScreen = matchMedia('(min-width: 1280px)');
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let saveToastTimer: ReturnType<typeof setTimeout> | undefined;
  let liveTimer: ReturnType<typeof setTimeout> | undefined;
  let liveFrame: HTMLIFrameElement | null = null;
  let liveFrameLang: Language | null = null;
  let liveFrameTheme: string | null = null;
  let liveFrameReady = false;
  /** Tags as typed, beyond the frontmatter's: what the owner is still typing in the tag field. */
  const touched = new WeakSet<Element>();
  const cleaning = new Set<string>();
  // Uploads shown in the preview and the history, as data: addresses: read once, or kept from the picture just encoded.
  const addresses = new Map<string, string>();
  const reads = new Map<string, Promise<string | null>>();
  // Problems of each draft as the checklist shows them, by its id and revision: checking a long article is not free.
  // They depend on main's articles, tags and images too, so a new reading of those empties the cache.
  const checked = new Map<string, ArticleProblem[]>();
  let checkedAgainst: unknown = null;

  const ready = () => {
    const setup = publishing.setup;
    return setup.state === 'ready' && setup.articles.state === 'ready' ? setup.articles : null;
  };
  const blocked = () => publishing.setup.state === 'ready' && (publishing.setup.bypass === 'never' || publishing.setup.bypass === 'pull_requests_only');
  const drafts = () => publishing.draftsOf<ArticleData>('article');
  const draftOf = (slug: string) => drafts().find((draft) => draft.item_key === slug) ?? null;
  const summaryOf = (slug: string) => ready()?.list.find((item) => item.slug === slug) ?? null;
  const tagNames = () => ready()?.tags ?? {};

  // --- What the site has, for checking links and tags ------------------------------------------------------------
  /** The site as it would be with this article as the screen has it: which articles, translations and tags are published. */
  function siteContext(slug: string, article: ArticleData | null, images: Iterable<string>): SiteContext {
    const live = ready();
    const published = new Set<string>();
    const translated = new Set<string>();
    const tags = new Set<string>();
    const englishTags = new Set<string>();
    const names = { ...tagNames(), ...(article?.tags ?? {}) };
    const add = (key: string, zhLive: boolean, enLive: boolean, articleTags: string[]) => {
      if (!zhLive) return;
      published.add(key);
      for (const tag of articleTags) tags.add(tag);
      if (!enLive) return;
      translated.add(key);
      for (const tag of articleTags) {
        const english = englishTag(tag, names);
        if (english) englishTags.add(english.slug);
      }
    };
    for (const item of live?.list ?? []) {
      if (item.slug === slug) continue;
      const zhLive = item.zh?.draft === false;
      add(item.slug, zhLive, zhLive && item.en?.draft === false, item.zh?.tags ?? []);
    }
    if (article && !deleting(article)) {
      const zh = article.zh ? readFile(article.zh) : null;
      const en = article.en ? readFile(article.en) : null;
      const zhLive = !!zh?.ok && !zhFields(zh.file).fields.draft;
      add(slug, zhLive, zhLive && !!en?.ok && !enFields(en.file).fields.draft, zh?.ok ? zhFields(zh.file).fields.tags : []);
    }
    return { published, translated, tags, englishTags, images: new Set(images) };
  }
  /** The images an article may show: its folder's files on main and the uploads its draft names. */
  function imagesOf(slug: string, article: ArticleData | null, mainImages: string[]) {
    const names = new Set(mainImages);
    for (const text of [article?.zh, article?.en]) for (const match of (text ?? '').matchAll(imageNames)) if (match[1] === slug) names.add(match[2]);
    return names;
  }
  /** An article's problems as the publish function would find them (cached by draft and revision). */
  function problemsOf(slug: string, article: ArticleData, cacheKey?: string) {
    if (checkedAgainst !== ready()) {
      checked.clear();
      checkedAgainst = ready();
    }
    if (cacheKey && checked.has(cacheKey)) return checked.get(cacheKey)!;
    const found = deleting(article) ? [] : articleProblems(article, siteContext(slug, article, imagesOf(slug, article, ready()?.images[slug] ?? [])), tagNames());
    if (cacheKey) checked.set(cacheKey, found);
    return found;
  }
  /** The lines of a file's body above its box: the blank line a file keeps below its frontmatter, which the box leaves out. */
  function shiftOf(text: string | null | undefined): number {
    const file = text ? parsed(text) : null;
    return file && file.body.startsWith('\n') ? 1 : 0;
  }
  /** A problem's line as the body's box numbers it (1 is its first line). */
  function boxLine(problem: ArticleProblem, files: Pick<ArticleData, 'zh' | 'en'>): number {
    return Math.max(1, (problem.line ?? 1) - (problem.language ? shiftOf(files[problem.language]) : 0));
  }
  /** A problem in words, the line named where it has one, as the body's box of `files` numbers it. */
  function describeProblem(problem: ArticleProblem, files: Pick<ArticleData, 'zh' | 'en'>): string {
    const where = problem.language === 'en' ? '英文：' : problem.language === 'zh' ? '中文：' : '';
    if (problem.field === 'body' && problem.line) return `${where}${(t.problems[problem.code] ?? ((line: number) => `第 ${line} 行有问题。`))(boxLine(problem, files), problem.detail ?? '')}`;
    if (problem.code === 'headings') {
      const [zh, en] = (problem.detail ?? '/').split('/');
      return t.headings(zh, en);
    }
    if (problem.code === 'tag_name') return t.tagName(problem.detail ?? '');
    if (problem.code === 'tag_name_invalid') return t.tagNameInvalid(problem.detail ?? '');
    return `${where}${t.fields[`${problem.field}:${problem.code}`] ?? t.unreadable}`;
  }

  // --- States ------------------------------------------------------------------------------------------------------
  type Row = { slug: string; summary: ArticleSummary | null; draft: Draft<ArticleData> | null; state: string; title: string; date: string };
  function stateOf(summary: ArticleSummary | null, draft: Draft<ArticleData> | null): string {
    if (draft && deleting(draft.data)) return 'deleting';
    if (draft && core(draft.data) !== core(draft.base ?? null)) return summary ? 'changed' : 'draft';
    if (!summary) return 'draft';
    return summary.zh?.draft === false ? 'live' : 'offline';
  }
  function titleOf(article: ArticleData | null, summary: ArticleSummary | null) {
    const zh = article?.zh ? readFile(article.zh) : null;
    const title = zh?.ok ? zhFields(zh.file).fields.title : '';
    return title.trim() || summary?.zh?.title || article?.slug || summary?.slug || '（还没有标题）';
  }
  function rows(): Row[] {
    const live = ready();
    if (!live) return [];
    const out: Row[] = [];
    for (const item of live.list) {
      const draft = draftOf(item.slug);
      out.push({ slug: item.slug, summary: item, draft, state: stateOf(item, draft), title: titleOf(draft && !deleting(draft.data) ? draft.data : null, item), date: item.zh?.date ?? '' });
    }
    for (const draft of drafts()) {
      if (live.list.some((item) => item.slug === draft.item_key)) continue;
      out.unshift({ slug: draft.item_key, summary: null, draft, state: 'draft', title: titleOf(draft.data, null), date: '' });
    }
    return out;
  }

  // --- The section -------------------------------------------------------------------------------------------------
  function renderNotice() {
    const setup = publishing.setup;
    const live = ready();
    const stuck = !!live && publishing.stuckOf('article');
    notice.dataset.tone = setup.state === 'off' || (setup.state === 'ready' && setup.articles.state === 'off') || (live && blocked()) || stuck ? 'warn' : '';
    if (setup.state === 'checking') say(notice, p.checking);
    else if (setup.state === 'off') say(notice, `${p.paused.includes(setup.reason) ? p.pausedLead : p.offLead}${p.off[setup.reason] ?? p.off.unknown}${p.offTail}`);
    else if (setup.articles.state === 'off') {
      say(notice, `${setup.articles.reason === 'main_invalid' ? t.mainInvalid : t.off(setup.articles.steps.map((step) => t.steps[step]))}${t.offTail}`);
    } else say(notice, stuck ? p.stuck : blocked() ? p.bypass : t.readyNote);
    staticView.hidden = !!live;
    editorView.hidden = !live;
  }

  function renderCounts() {
    const live = ready();
    if (!live) {
      counts.forEach((element, index) => say(element, builtCounts[index]));
      if (tileNote) say(tileNote, builtNote);
      return;
    }
    const published = live.list.filter((item) => item.zh?.draft === false);
    const translated = published.filter((item) => item.en?.draft === false).length;
    for (const element of counts) say(element, String(published.length));
    if (tileNote) say(tileNote, `main 上现在：${translated} 篇有英文版`);
  }

  /** Sessions with text not saved that are not being looked at: the parked ones, and the current one once closed. */
  const unseen = () => [...parked, ...(!sheet.open && holdsText(session) ? [session] : [])];

  function renderList() {
    const live = ready();
    if (!live) return;
    const all = rows();
    const kept = unseen();
    // A new article never saved has no row yet: it gets one of its own, so the owner can come back to it.
    const keptRows = kept.filter(neverSaved).map((s) => {
      const zh = parsed(s.working.zh);
      const open = el('button', { type: 'button', class: 'console-item-open' }, (zh ? zhFields(zh).fields.title.trim() : '') || t.unsaved.untitled);
      open.addEventListener('click', () => { opener = open; showKept(s); });
      return el('li', { class: 'console-row console-item console-article-row', 'data-article-kept': '', 'data-article-status': 'draft' },
        el('span', { class: 'console-check', 'aria-hidden': 'true' }),
        el('div', { class: 'console-row-main' }, el('h3', {}, open), el('p', { class: 'console-meta' }, el('span', { class: 'console-mark' }, t.unsaved.mark)),
          el('p', { class: 'console-meta console-slug', lang: 'en' }, s.slug ? `/blog/${s.slug}/` : t.unsaved.addressMissing)));
    });
    const published = live.list.filter((item) => item.zh?.draft === false);
    say(summary, t.summary(published.length, published.filter((item) => item.en?.draft === false).length));
    const active = document.activeElement;
    const refocus = active && list.contains(active) ? active.closest<HTMLElement>('[data-article-key]')?.dataset.articleKey : null;
    if (!all.length && !keptRows.length) {
      list.replaceChildren(el('li', { class: 'console-empty-row' }, t.noArticles));
    } else {
      list.replaceChildren(...keptRows, ...all.map((row) => {
        const open = el('button', { type: 'button', class: 'console-item-open' }, row.title);
        open.addEventListener('click', () => { opener = open; void openArticle(row.slug); });
        const english = row.summary?.en ? (row.summary.en.draft === false && row.summary.zh?.draft === false ? t.english.live : t.english.offline)
          : row.draft?.data.en ? t.english.draft : t.english.none;
        const notSaved = kept.some((s) => !neverSaved(s) && s.slug === row.slug) ? t.unsaved.mark : '';
        const marks = [row.state !== 'live' && row.state !== 'offline' ? t.states[row.state] : '', notSaved, options.mark(row.slug) ?? ''].filter(Boolean);
        const meta = el('p', { class: 'console-meta' },
          row.date ? el('time', { datetime: row.date }, dotted(row.date)) : null,
          row.summary?.zh?.category ? el('span', {}, row.summary.zh.category) : null,
          el('span', {}, row.state === 'offline' ? t.states.offline : row.state === 'draft' ? t.states.draft : english),
          ...marks.filter((word) => word !== t.states.draft || row.state !== 'draft').map((word) => el('span', { class: 'console-mark' }, word)),
          row.summary && !row.summary.readable ? el('span', { class: 'console-mark' }, '只能在 GitHub 上编辑') : null);
        return el('li', { class: 'console-row console-item console-article-row', 'data-article-key': row.slug, 'data-article-status': row.state },
          el('span', { class: 'console-check', 'aria-hidden': 'true' }),
          el('div', { class: 'console-row-main' }, el('h3', {}, open), meta,
            el('p', { class: 'console-meta console-slug', lang: 'en' }, `/blog/${row.slug}/`)));
      }));
    }
    if (refocus) list.querySelector<HTMLElement>(`[data-article-key="${CSS.escape(refocus)}"] .console-item-open`)?.focus({ preventScroll: true });
    const deleted = publishing.deletedOf<ArticleData>('article').filter((draft) => !draftOf(draft.item_key));
    deletedWrap.hidden = !deleted.length;
    deletedList.replaceChildren(...deleted.map((draft) => {
      const restore = el('button', { class: 'ideas-edit', type: 'button' }, '恢复');
      restore.addEventListener('click', async () => {
        restore.disabled = true;
        if (!(await publishing.restore(draft.id))) restore.replaceWith(el('span', { class: 'console-fine' }, '这份草稿又被改过，不能恢复这一份。'));
      });
      return el('li', { class: 'console-row' },
        el('div', { class: 'console-row-main' }, el('h3', {}, deleting(draft.data) ? `${t.describe.delete(titleOf(null, summaryOf(draft.item_key)))}（删除）` : titleOf(draft.data, summaryOf(draft.item_key))),
          el('p', { class: 'console-meta' }, el('span', {}, `删除于 ${at(draft.deleted_at!)}`))),
        restore);
    }));
  }

  // --- The sheet: one article ----------------------------------------------------------------------------------------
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
  const radios = (group: HTMLElement) => [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const effectiveLayout = (): LayoutMode => (wideScreen.matches && tab !== 'settings' ? layout : 'single');
  const syncTabs = rove(tabs, (value) => chooseTab(value));
  const syncLayoutRadios = rove(layoutGroup, (value) => chooseLayout(value as LayoutMode));
  function syncLayout() {
    const mode = effectiveLayout();
    sheet.dataset.layout = mode;
    for (const radio of radios(layoutGroup)) radio.setAttribute('aria-checked', String(radio.value === layout));
    syncLayoutRadios();
    if (tab === 'settings') {
      panels.zh.hidden = true;
      panels.en.hidden = true;
      panels.settings.hidden = false;
      livePreview.hidden = true;
      clearTimeout(liveTimer);
      return;
    }
    panels.settings.hidden = true;
    if (mode === 'bilingual') {
      panels.zh.hidden = false;
      panels.en.hidden = false;
      livePreview.hidden = true;
      clearTimeout(liveTimer);
    } else if (mode === 'preview') {
      panels.zh.hidden = tab !== 'zh';
      panels.en.hidden = tab !== 'en';
      livePreview.hidden = false;
      scheduleLivePreview(0);
    } else {
      panels.zh.hidden = tab !== 'zh';
      panels.en.hidden = tab !== 'en';
      livePreview.hidden = true;
      clearTimeout(liveTimer);
    }
  }
  function chooseTab(value: string) {
    tab = value;
    for (const radio of radios(tabs)) radio.setAttribute('aria-checked', String(radio.value === value));
    syncTabs();
    syncLayout();
  }
  function chooseLayout(value: LayoutMode) {
    layout = value;
    if (value !== 'single' && tab === 'settings') chooseTab('zh');
    else syncLayout();
  }
  for (const radio of radios(tabs)) radio.addEventListener('click', () => chooseTab(radio.value));
  for (const radio of radios(layoutGroup)) radio.addEventListener('click', () => chooseLayout(radio.value as LayoutMode));
  const onWideChange = () => syncLayout();
  wideScreen.addEventListener('change', onWideChange);
  function showSaveToast(message: string, tone: 'ok' | 'warn' | '' = 'ok', ms = 2400) {
    clearTimeout(saveToastTimer);
    saveToast.textContent = message;
    saveToast.dataset.tone = tone;
    saveToast.hidden = false;
    if (ms > 0) saveToastTimer = setTimeout(() => { saveToast.hidden = true; saveToast.textContent = ''; }, ms);
  }
  function hideSaveToast() {
    clearTimeout(saveToastTimer);
    saveToast.hidden = true;
    saveToast.textContent = '';
  }

  /** Both files of the screen's article parsed, for reading and changing fields. */
  const parsed = (text: string | null): ParsedFile | null => {
    if (text === null) return null;
    const read = readFile(text);
    return read.ok ? read.file : null;
  };

  /** A new article's Chinese file: today's date, 技术, no tags, live once published. */
  const freshZh = () => newZhFile({ title: '', description: '', date: today(options.timeZone), updated: null, category: categories[0].name, tags: [], draft: false }, '\n');
  const freshEn = () => newEnFile({ title: '', description: '', draft: false }, '\n');

  // Sessions no longer on the screen whose text is not saved: kept, saved again, and brought back when asked for.
  const parked = new Set<Session>();
  // What was asked to be shown last: an answer for something asked before it is dropped.
  let opening = 0;
  /** Text the database does not have: typed and not saved yet, on its way, or refused. */
  const holdsText = (s: Session | null): s is Session => !!s && (s.dirty || !!s.saving || s.conflict);
  /** A new article that was never saved. */
  const neverSaved = (s: Session) => !s.main && s.revision === null;
  /** ... and has no address it could be saved under. */
  const unaddressed = (s: Session) => neverSaved(s) && (!s.slug || !!slugError(s));
  /** Whether anything but an address was typed into a new article. */
  function hasWords(s: Session) {
    const zh = parsed(s.working.zh);
    const fields = zh ? zhFields(zh).fields : null;
    return !!(s.working.en !== null || fields?.title.trim() || fields?.description.trim() || fields?.tags.length || zh?.body.trim());
  }

  /** Takes the session off the screen; one holding text is kept, and saving it goes on. */
  function leave() {
    const s = session;
    session = null;
    if (s) {
      clearTimeout(s.timer);
      if (holdsText(s) && !(unaddressed(s) && !hasWords(s))) {
        parked.add(s);
        void flush(s);
      }
    }
    // Whether leaving the page asks first follows what is held now.
    options.changed();
  }

  /** Clears the sheet's messages for another article, and shows the sheet. */
  function clearSheet() {
    leave();
    alertBox.hidden = true;
    hideSaveToast();
    say(imageStatus, '');
    chooseTab('zh');
    if (!sheet.open) sheet.showModal();
  }

  /** Puts a kept session back on the screen as it was left. */
  function resume(s: Session) {
    parked.delete(s);
    session = s;
    sheetTitle.textContent = neverSaved(s) ? t.sheet.add : t.sheet.edit;
    form.hidden = false;
    actions.hidden = false;
    loading.hidden = true;
    fill(s);
    renderState();
    checkSoon(0);
    options.changed();
    if (s.conflict) showAlert(p.conflict, true);
    else if (holdsText(s)) showAlert(unaddressed(s) ? t.unsaved.noAddress : t.unsaved.again);
    if (unaddressed(s)) {
      chooseTab('settings');
      inputs.get('slug')!.focus();
      return;
    }
    void save(s);
    publishing.editing(s.slug, 'article');
  }

  /** A kept article with no row of its own (never saved), opened again. */
  function showKept(s: Session) {
    opening += 1;
    if (s !== session) clearSheet();
    else if (!sheet.open) sheet.showModal();
    resume(s);
  }

  async function openArticle(slug: string | null) {
    const turn = ++opening;
    clearSheet();
    // Text not saved from before comes back as it was left: this article's, or the new one still without an address.
    const kept = [...parked].find((s) => (slug === null ? unaddressed(s) : !neverSaved(s) && s.slug === slug));
    if (kept) {
      resume(kept);
      return;
    }
    if (slug === null) {
      // A new article starts with its address, under 设置: its draft is kept under it.
      begin({ slug: '', main: null, mainImages: [], draft: null });
      sheetTitle.textContent = t.sheet.add;
      chooseTab('settings');
      inputs.get('slug')!.focus();
      return;
    }
    sheetTitle.textContent = t.sheet.edit;
    // While main's files load there is nothing to act on: the buttons wait with the form.
    form.hidden = true;
    actions.hidden = true;
    loading.hidden = false;
    say(loading, t.sheet.loading);
    const onMain = !!summaryOf(slug);
    const answer = onMain ? await publishing.article(slug) : null;
    if (turn !== opening || !sheet.open || stopped) return;
    if (onMain && (!answer?.ok || !answer.article)) {
      say(loading, t.sheet.loadFailed);
      return;
    }
    const main = answer?.ok ? answer.article as MainArticle : null;
    const mainArticle = main && (main.zh !== null || main.en !== null) ? main : null;
    begin({ slug, main: mainArticle, mainImages: answer?.ok && Array.isArray(answer.images) ? answer.images as string[] : [], draft: draftOf(slug) });
    loading.hidden = true;
    form.hidden = false;
    publishing.editing(slug, 'article');
  }

  function begin(input: { slug: string; main: MainArticle | null; mainImages: string[]; draft: Draft<ArticleData> | null }) {
    const { slug, main, draft } = input;
    const working: ArticleData = draft && !deleting(draft.data) ? draft.data : main ? { ...main } : { slug, zh: freshZh(), en: null };
    session = {
      slug, main, mainImages: input.mainImages, draftId: draft?.id ?? crypto.randomUUID(), revision: draft?.revision ?? null,
      base: draft ? draft.base ?? null : main, working, dirty: false, saving: null, failed: false, conflict: false,
      savedAt: draft ? Date.parse(draft.updated_at) : null, due: false, problems: null, sent: false,
    };
    if (draft && deleting(draft.data)) showAlert('这篇文章已经放进发布清单等待删除。要取消，点「放弃修改」。');
    form.hidden = false;
    actions.hidden = false;
    loading.hidden = true;
    fill(session);
    renderState();
    checkSoon(0);
  }

  /** The uploads an article names: posts/<slug>/<name> for each image of its own not on main yet. */
  function uploadsOf(article: ArticleData | null, mainImages: string[] = session?.mainImages ?? []) {
    const names = new Set<string>();
    for (const text of [article?.zh, article?.en]) {
      for (const match of (text ?? '').matchAll(imageNames)) if (match[1] === article!.slug && !mainImages.includes(match[2])) names.add(`posts/${match[1]}/${match[2]}`);
    }
    return [...names];
  }

  /** The form filled from an article; only called when nothing typed would be lost. */
  function fill(s: Session) {
    const zh = parsed(s.working.zh);
    const en = parsed(s.working.en);
    const fields = zh ? zhFields(zh).fields : null;
    const english = en ? enFields(en).fields : null;
    const values: Record<string, string> = {
      slug: s.slug, 'title.zh': fields?.title ?? '', 'description.zh': fields?.description ?? '', date: fields?.date ?? '',
      updated: fields?.updated ?? '', category: fields?.category ?? categories[0].name, tags: '',
      'title.en': english?.title ?? '', 'description.en': english?.description ?? '',
    };
    for (const [key, input] of inputs) if (input.value !== values[key]) input.value = values[key] ?? '';
    setBody('zh', zh ? zh.body.replace(/^\n/, '') : '');
    setBody('en', en ? en.body.replace(/^\n/, '') : '');
    renderTags(fields?.tags ?? []);
    const readable = (s.working.zh === null || !!zh) && (s.working.en === null || !!en);
    for (const control of sheet.querySelectorAll<HTMLInputElement>('[data-article-input], [data-article-body], [data-md]')) control.disabled = !readable;
    if (!readable) showAlert(t.unreadable);
    if (!livePreview.hidden) scheduleLivePreview(0);
  }
  function setBody(language: Language, value: string) {
    if (bodies[language].value !== value) bodies[language].value = value;
  }

  // The body keeps one blank line after the frontmatter where the file had one (as the site's template writes it), so
  // the textarea starts at the text and the file stays byte for byte.
  const bodyOf = (language: Language, file: ParsedFile | null) => {
    const value = bodies[language].value;
    const gap = !file || file.body.startsWith('\n') ? '\n' : '';
    return gap + value;
  };
  function tagsTyped(): string[] {
    return [...tagChips.querySelectorAll<HTMLElement>('[data-tag]')].map((chip) => chip.dataset.tag!);
  }

  /** The article as the form has it now: each file changed only where its fields changed. */
  function read(s: Session): ArticleData {
    const value = (key: string) => inputs.get(key)!.value;
    const zhFile = parsed(s.working.zh) ?? parsed(freshZh())!;
    const current = zhFields(zhFile).fields;
    const zhNext: ZhFields = {
      ...current, title: value('title.zh'), description: value('description.zh'), date: value('date'), updated: value('updated') || null,
      category: value('category'), tags: tagsTyped(),
    };
    const zh = setZhFields(zhFile, zhNext, bodyOf('zh', zhFile));
    let en: string | null = s.working.en;
    if (en !== null) {
      const enFile = parsed(en) ?? parsed(freshEn())!;
      en = setEnFields(enFile, { ...enFields(enFile).fields, title: value('title.en'), description: value('description.en') }, bodyOf('en', enFile));
    }
    // English names: only for tags that need one and main has none, as typed.
    const tags: Record<string, TagName> = {};
    for (const row of tagNameList.querySelectorAll<HTMLElement>('[data-tag-name]')) {
      const tag = row.dataset.tagName!;
      const name = row.querySelector<HTMLInputElement>('[data-tag-input="name"]')!.value.trim();
      const slug = row.querySelector<HTMLInputElement>('[data-tag-input="slug"]')!.value.trim();
      if (name || slug) tags[tag] = { name, slug };
    }
    return { slug: s.slug, zh, en, ...(Object.keys(tags).length ? { tags } : {}) };
  }

  // --- Tags --------------------------------------------------------------------------------------------------------
  function renderTags(tags: string[]) {
    tagChips.replaceChildren(...tags.map((tag) => {
      const remove = el('button', { type: 'button', class: 'console-chip-remove', 'aria-label': `去掉标签 ${tag}` }, '×');
      remove.addEventListener('click', () => {
        remove.closest('li')!.remove();
        edited();
        inputs.get('tags')!.focus();
      });
      return el('li', { class: 'console-tag-chip', 'data-tag': tag }, el('span', {}, `#${tag}`), remove);
    }));
    // Completion: every tag main's articles carry.
    const known = [...new Set((ready()?.list ?? []).flatMap((item) => item.zh?.tags ?? []))].filter((tag) => !tags.includes(tag)).sort();
    tagList.replaceChildren(...known.map((tag) => el('option', { value: tag })));
    renderTagNames(tags);
  }
  function renderTagNames(tags: string[]) {
    const s = session;
    const names = tagNames();
    // Only a translated article's tags need English names (an untranslated one gets no English tag pages).
    const wanted = s?.working.en ? tags.filter((tag) => !englishTag(tag, names)) : [];
    const existing = new Map([...tagNameList.querySelectorAll<HTMLElement>('[data-tag-name]')].map((row) => [row.dataset.tagName!, row]));
    const own = s?.working.tags ?? {};
    tagNameList.replaceChildren(...wanted.map((tag) => existing.get(tag) ?? (() => {
      const id = `article-tag-${Math.random().toString(36).slice(2, 8)}`;
      const name = el('input', { id: `${id}-name`, type: 'text', lang: 'en', autocomplete: 'off', 'data-tag-input': 'name', maxlength: String(limits.tag.name * 2) }) as HTMLInputElement;
      const slug = el('input', { id: `${id}-slug`, type: 'text', lang: 'en', autocomplete: 'off', spellcheck: 'false', 'data-tag-input': 'slug' }) as HTMLInputElement;
      name.value = own[tag]?.name ?? '';
      slug.value = own[tag]?.slug ?? '';
      return el('li', { class: 'console-tag-name', 'data-tag-name': tag },
        el('span', { class: 'console-tag-chip' }, `#${tag}`),
        el('div', { class: 'console-field' }, el('label', { for: `${id}-name` }, t.tags.name), name),
        el('div', { class: 'console-field' }, el('label', { for: `${id}-slug` }, t.tags.slug), slug),
        el('p', { class: 'console-field-error', 'data-tag-error': tag }));
    })()));
    tagNamesBox.hidden = !wanted.length;
  }
  function addTags(text: string) {
    const typed = text.split(/[,，、\n]+/).map((tag) => tag.trim()).filter(Boolean);
    if (!typed.length) return;
    const tags = [...tagsTyped()];
    for (const tag of typed) if (!tags.includes(tag)) tags.push(tag);
    renderTags(tags);
    inputs.get('tags')!.value = '';
    edited();
  }

  // --- Checks and the state line -----------------------------------------------------------------------------------
  /** A field's count against its limit; `extra` is what the build counts besides the box (a body's blank lines). */
  function counter(key: string, text: string, extra = 0) {
    const element = sheet.querySelector<HTMLElement>(`[data-article-count="${key}"]`);
    if (!element) return;
    const length = text.trim() ? charCount(text) + extra : 0;
    say(element, `${length}/${element.dataset.max}`);
    element.dataset.over = String(length > Number(element.dataset.max));
  }
  function fieldError(key: string, text: string, control?: HTMLElement) {
    const element = sheet.querySelector<HTMLElement>(`[data-article-error="${key}"]`);
    if (element) say(element, text);
    if (control) {
      if (text) control.setAttribute('aria-invalid', 'true');
      else control.removeAttribute('aria-invalid');
    }
  }

  /** The Markdown and fields checked a moment after typing stops: a long article takes a few milliseconds. */
  function checkSoon(delay = 350) {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => renderChecks(), delay);
  }
  function renderChecks() {
    const s = session;
    if (!s || !sheet.open) return;
    const problems = deleting(s.working) ? [] : articleProblems(s.working, siteContext(s.slug, s.working, imagesOf(s.slug, s.working, s.mainImages)), tagNames());
    for (const language of ['zh', 'en'] as const) {
      const own = problems.filter((problem) => problem.language === language && problem.field === 'body' && problem.line);
      problemLists[language].replaceChildren(...own.map((problem) => {
        const jump = el('button', { type: 'button', class: 'text-link console-problem' }, describeProblem(problem, s.working).replace(/^(中文|英文)：/, ''));
        jump.addEventListener('click', () => jumpTo(language, boxLine(problem, s.working)));
        return el('li', {}, jump);
      }));
      bodies[language].toggleAttribute('aria-invalid', own.length > 0);
    }
    const fieldText = (language: Language | null, field: string) => problems.filter((problem) => problem.language === language && problem.field === field && !problem.line).map((problem) => describeProblem(problem, s.working)).join(' ');
    for (const language of ['zh', 'en'] as const) {
      fieldError(`title.${language}`, touchedOrFilled(`title.${language}`) ? fieldText(language, 'title') : '', inputs.get(`title.${language}`));
      fieldError(`description.${language}`, touchedOrFilled(`description.${language}`) ? fieldText(language, 'description') : '', inputs.get(`description.${language}`));
      fieldError(`body.${language}`, [fieldText(language, 'body'), language === 'en' ? fieldText('en', 'file') : ''].filter(Boolean).join(' '));
    }
    fieldError('date', fieldText('zh', 'date'), inputs.get('date'));
    fieldError('updated', fieldText('zh', 'updated'), inputs.get('updated'));
    fieldError('category', fieldText('zh', 'category'), inputs.get('category'));
    fieldError('tags', [fieldText('zh', 'tags'), ...problems.filter((problem) => problem.field === 'tags' && problem.language === 'en').map((problem) => describeProblem(problem, s.working))].filter(Boolean).join(' '));
    for (const row of tagNameList.querySelectorAll<HTMLElement>('[data-tag-name]')) {
      const tag = row.dataset.tagName!;
      const name = row.querySelector<HTMLInputElement>('[data-tag-input="name"]')!.value.trim();
      const slug = row.querySelector<HTMLInputElement>('[data-tag-input="slug"]')!.value.trim();
      say(row.querySelector<HTMLElement>('[data-tag-error]')!, (name || slug) && tagNameProblem(tag, { name, slug }) ? t.tagNameInvalid(tag) : '');
    }
    s.problems = problems;
    renderState();
  }
  const touchedOrFilled = (key: string) => touched.has(inputs.get(key)!) || !!inputs.get(key)!.value;
  /** Selects a line of a body's box (1 is its first line). */
  function jumpTo(language: Language, line: number) {
    chooseTab(language);
    const area = bodies[language];
    const lines = area.value.split('\n');
    const index = Math.max(0, Math.min(lines.length - 1, line - 1));
    const start = lines.slice(0, index).reduce((sum, text) => sum + text.length + 1, 0);
    area.focus();
    area.setSelectionRange(start, start + lines[index].length);
  }

  function renderState() {
    const s = session;
    if (!s) return;
    const live = ready();
    const main = s.main;
    const pending = core(s.working) !== core(main) || (deleting(s.working) && !!main);
    const zhLive = (main?.zh ? parsed(main.zh) : null);
    const mainLive = !!zhLive && !zhFields(zhLive).fields.draft;
    const workingZh = parsed(s.working.zh);
    const workingLive = !!workingZh && !zhFields(workingZh).fields.draft;
    const saving = s.conflict ? '没有保存' : s.saving ? p.saving : s.failed ? p.saveFailed : s.dirty ? p.editing
      : !pending ? p.same : s.savedAt ? p.saved(clock(s.savedAt)) : p.editing;
    const where = !main ? t.states.draft : deleting(s.working) ? t.states.deleting : pending ? t.states.changed : mainLive ? t.states.live : t.states.offline;
    say(state, [where, options.mark(s.slug), saving].filter(Boolean).join(' · '));
    const found = s.problems;
    const slugProblem = slugError(s);
    fieldError('slug', slugProblem, inputs.get('slug'));
    say(slugHint, s.main || s.revision !== null ? (s.main ? t.slug.locked : t.slug.hint(s.slug)) : t.slug.hint(inputs.get('slug')!.value.trim()));
    (inputs.get('slug') as HTMLInputElement).readOnly = !!s.main || s.revision !== null;
    discardButton.hidden = s.revision === null;
    discardButton.textContent = s.main ? '放弃修改' : '删除草稿';
    historyButton.hidden = !main;
    visibilityButton.hidden = !main || deleting(s.working);
    visibilityButton.textContent = workingLive ? t.visibility.hide : t.visibility.show;
    deleteButton.hidden = !main || mainLive || deleting(s.working);
    // English: written or not, live or offline.
    const english = s.working.en !== null;
    englishFields.hidden = !english;
    englishToggle.hidden = !!main?.en;
    englishToggle.textContent = english ? t.englishToggle.remove : t.englishToggle.add;
    englishVisibility.hidden = !english;
    const enFile = parsed(s.working.en);
    const enLive = !!enFile && !enFields(enFile).fields.draft;
    englishVisibility.textContent = enLive ? t.visibility.hideEnglish : t.visibility.showEnglish;
    say(englishNote, main?.en ? `${t.englishToggle.hint}${t.visibilityNote.english}` : t.englishToggle.hint);
    publishButton.disabled = !pending || !!slugProblem || s.conflict || !live || blocked() || found === null || found.length > 0;
    previewButton.disabled = deleting(s.working) || !s.working.zh;
    say(note, s.revision !== null && s.base && main && core(s.base) !== core(main) ? t.stale : '');
    for (const [key, text] of [['title.zh', inputs.get('title.zh')!.value], ['description.zh', inputs.get('description.zh')!.value], ['title.en', inputs.get('title.en')!.value], ['description.en', inputs.get('description.en')!.value]] as const) counter(key, text);
    // A body counts as the build counts it: from the end of the frontmatter, so with the line break after its --- and
    // the blank line the box leaves out.
    for (const language of ['zh', 'en'] as const) {
      const file = parsed(s.working[language]);
      counter(`body.${language}`, bodies[language].value, !file || file.body.startsWith('\n') ? 2 : 1);
    }
  }
  /** What is wrong with a new article's address, as its session holds it (the form may show another article). */
  function slugError(s: Session) {
    if (s.main || s.revision !== null) return '';
    const value = s.slug.trim();
    if (!value) return s === session && touched.has(inputs.get('slug')!) ? t.slug.needed : '';
    if (!isPostSlug(value)) return t.slug.invalid;
    if (summaryOf(value) || draftOf(value) || [...parked].some((other) => other !== s && other.slug === value)) return t.slug.taken;
    return '';
  }

  // --- Saving ------------------------------------------------------------------------------------------------------
  function edited() {
    const s = session;
    if (!s || s.conflict) return;
    if (!s.main && s.revision === null) {
      // A new article is kept under its address, which must be a free one before anything is saved.
      const slug = inputs.get('slug')!.value.trim();
      if (slug !== s.slug) s.slug = slug;
    }
    s.working = read(s);
    s.dirty = true;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      if (s.saving) s.due = true;
      else void save(s);
    }, 2000);
    renderState();
    checkSoon();
    if (!livePreview.hidden) scheduleLivePreview(250);
    options.changed();
  }

  /** One save of what the session holds; asked again while one is under way, it is that one. */
  function save(s: Session): Promise<void> {
    if (s.saving) return s.saving;
    if (!s.dirty || s.conflict || !s.slug || slugError(s)) return Promise.resolve();
    s.dirty = false;
    s.failed = false;
    const data = s.working;
    if (session === s) renderState();
    s.saving = (async () => {
      // A draft that comes back to what main has is dropped. No upload leaves the bucket here: a picture whose line
      // was cut can be pasted back, and the sweep takes what no article's draft can need.
      if (s.main && core(data) === core(s.main)) {
        if (s.revision !== null) {
          if (await publishing.remove(s.draftId)) {
            s.revision = null;
            s.sent = false;
            s.draftId = crypto.randomUUID();
            s.savedAt = null;
            s.base = s.main;
          } else {
            s.dirty = true;
            s.failed = true;
          }
        }
        return;
      }
      s.sent = true;
      const result = await publishing.save<ArticleData>({ id: s.draftId, kind: 'article', key: s.slug, data, base: s.revision === null ? s.base : null, revision: s.revision });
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
      // On the screen or kept, it goes on being saved; a session left behind for good does not.
      const wanted = session === s || parked.has(s);
      if (s.due) {
        s.due = false;
        if (wanted) void save(s);
      } else if (s.failed && wanted) s.timer = setTimeout(() => void save(s), 5000);
      if (!holdsText(s)) parked.delete(s);
      if (session === s) renderState();
      // Off the screen or closed, the list marks what is not saved: it is drawn again once this save has ended.
      if (session !== s || !sheet.open) render();
      options.changed();
    });
    return s.saving;
  }

  /** Saves until nothing in the session is unsaved, or a save fails or is refused. */
  async function flush(s: Session | null = session): Promise<void> {
    if (!s) return;
    clearTimeout(s.timer);
    while (s.saving || (s.dirty && !s.conflict && s.slug && !slugError(s))) {
      await save(s);
      if (s.failed || s.conflict) return;
    }
  }

  let marking: Promise<unknown> = Promise.resolve();
  /** 标记为内容更新, ticked or cleared in the publish list: the draft saved with today's date, or the one before. */
  async function markUpdatedNow(slug: string, on: boolean) {
    const draft = draftOf(slug);
    const summary = summaryOf(slug);
    if (!draft || !summary || !draft.data.zh) return;
    const open = [session, ...parked].find((s) => !!s && !neverSaved(s) && s.slug === slug) ?? null;
    if (open) await flush(open);
    if (holdsText(open)) return;
    const latest = draftOf(slug);
    if (!latest || !latest.data.zh) return;
    const file = parsed(latest.data.zh);
    if (!file) return;
    const value = on ? today(options.timeZone) : summary.zh?.updated ?? null;
    const zh = setZhFields(file, { updated: value }, file.body);
    const data = { ...latest.data, zh };
    const result = await publishing.save<ArticleData>({ id: latest.id, kind: 'article', key: slug, data, base: null, revision: latest.revision });
    if (result.ok && session?.slug === slug && session.draftId === latest.id) {
      session.revision = result.draft.revision;
      session.working = data;
      fill(session);
      renderState();
    }
  }

  async function loadLatest() {
    const s = session;
    const turn = opening;
    await publishing.reload();
    // Another article may have been asked for meanwhile: this one's latest is no longer wanted.
    if (!s || session !== s || turn !== opening) return;
    // The saved version replaces this text, as the owner asked (or nothing was typed).
    clearTimeout(s.timer);
    session = null;
    await openArticle(s.main || s.revision !== null ? s.slug : null);
  }

  // --- Markdown tools ----------------------------------------------------------------------------------------------
  function insert(language: Language, action: string) {
    const area = bodies[language];
    const { selectionStart: start, selectionEnd: end, value } = area;
    const selected = value.slice(start, end);
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const prefixLines = (prefix: (index: number) => string, fallback: string) => {
      const block = selected || fallback;
      const text = block.split('\n').map((line, index) => `${prefix(index)}${line}`).join('\n');
      const before = value.slice(0, start);
      const lead = start === lineStart ? '' : '\n';
      return { text: `${lead}${text}`, select: [lead.length + prefix(0).length, lead.length + text.length] as [number, number], before };
    };
    const words = language === 'zh'
      ? { heading: '小标题', bold: '粗体文字', italic: '斜体文字', link: '链接文字', quote: '引用的文字', item: '列表项', task: '待办事项', code: '代码', cell: '内容' }
      : { heading: 'A heading', bold: 'bold text', italic: 'italic text', link: 'link text', quote: 'A quotation', item: 'An item', task: 'A task', code: 'code', cell: 'Cell' };
    let text = '';
    let select: [number, number] = [0, 0];
    switch (action) {
      case 'h2': case 'h3': { const made = prefixLines(() => (action === 'h2' ? '## ' : '### '), words.heading); text = made.text; select = made.select; break; }
      case 'quote': { const made = prefixLines(() => '> ', words.quote); text = made.text; select = made.select; break; }
      case 'list': { const made = prefixLines(() => '- ', words.item); text = made.text; select = made.select; break; }
      case 'task': { const made = prefixLines(() => '- [ ] ', words.task); text = made.text; select = made.select; break; }
      case 'bold': text = `**${selected || words.bold}**`; select = [2, text.length - 2]; break;
      case 'italic': text = `*${selected || words.italic}*`; select = [1, text.length - 1]; break;
      case 'link': text = `[${selected || words.link}](https://)`; select = selected ? [text.length - 9, text.length - 1] : [1, 1 + words.link.length]; break;
      case 'code':
        if (selected.includes('\n') || !selected) {
          const lead = start === lineStart ? '' : '\n';
          text = `${lead}\`\`\`\n${selected || words.code}\n\`\`\`\n`;
          select = [lead.length + 4, lead.length + 4 + (selected || words.code).length];
        } else {
          text = `\`${selected}\``;
          select = [1, text.length - 1];
        }
        break;
      case 'table': {
        const lead = start === lineStart ? '' : '\n';
        text = `${lead}| ${words.cell} | ${words.cell} |\n| --- | --- |\n| ${words.cell} | ${words.cell} |\n`;
        select = [lead.length + 2, lead.length + 2 + words.cell.length];
        break;
      }
      case 'rule': { const lead = start === lineStart ? '' : '\n'; text = `${lead}\n---\n\n`; select = [text.length, text.length]; break; }
      case 'image':
        chooseImage(language);
        return;
      default: return;
    }
    area.focus();
    area.setRangeText(text, start, end, 'end');
    area.setSelectionRange(start + select[0], start + select[1]);
    touched.add(area);
    edited();
  }
  for (const language of ['zh', 'en'] as const) {
    $(sheet, `data-article-toolbar="${language}"`).addEventListener('click', (event) => {
      const button = (event.target as Element).closest?.<HTMLButtonElement>('[data-md]');
      if (button && !button.disabled) insert(language, button.dataset.md!);
    });
  }

  // --- Images (picker, clipboard paste & drag-drop) ----------------------------------------------------------------
  let imageFor: Language = 'zh';
  let imageQueue: Promise<void> = Promise.resolve();
  function chooseImage(language: Language) {
    const s = session;
    if (!s) return;
    if (!s.slug || slugError(s)) {
      say(imageStatus, t.image.needSlug);
      return;
    }
    imageFor = language;
    imageFile.click();
  }
  async function uploadArticleImage(language: Language, file: File) {
    const s = session;
    if (!s || !sheet.open) return;
    if (!s.slug || slugError(s)) {
      say(imageStatus, t.image.needSlug);
      return;
    }
    const area = bodies[language];
    if (area.disabled) return;
    const { selectionStart: start, selectionEnd: end } = area;
    try {
      if (/svg/i.test(file.type) || /\.svg$/i.test(file.name)) throw new Error('svg');
      say(imageStatus, t.image.encoding);
      const encoded = await encodePostImage(file);
      say(imageStatus, t.image.uploading);
      const name = await postImageName(encoded);
      await uploadImage(publishing.client, `posts/${s.slug}`, name, encoded);
      if (session !== s || !sheet.open) return;
      addresses.set(`posts/${s.slug}/${name}`, dataAddress(encoded));
      const alt = language === 'zh' ? t.image.alt : 'What the picture shows';
      const lineStart = area.value.lastIndexOf('\n', start - 1) + 1;
      const lead = start === lineStart ? '' : '\n\n';
      const text = `${lead}![${alt}](/images/posts/${s.slug}/${name})\n`;
      area.focus();
      area.setRangeText(text, start, end, 'end');
      area.setSelectionRange(start + lead.length + 2, start + lead.length + 2 + alt.length);
      say(imageStatus, t.image.uploaded(Math.max(1, Math.round(encoded.bytes.length / 1024)), encoded.type === 'image/gif'));
      edited();
      void flush();
    } catch (error) {
      const code = (error as Error)?.message;
      say(imageStatus, code === 'too_large' ? t.image.tooLarge : code === 'svg' ? t.image.svg : code === 'empty' || error instanceof Event ? t.image.unreadable : (error as DOMException)?.name === 'EncodingError' ? t.image.unreadable : t.image.failed);
    }
  }
  function enqueueImage(language: Language, file: File) {
    imageQueue = imageQueue.then(() => uploadArticleImage(language, file)).catch(() => {});
  }
  function clipboardImage(data: DataTransfer | null): File | null {
    if (!data) return null;
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
    for (const file of Array.from(data.files ?? [])) {
      if (file.type.startsWith('image/')) return file;
    }
    return null;
  }
  function droppedImages(data: DataTransfer | null): File[] {
    if (!data) return [];
    return Array.from(data.files ?? []).filter((file) => file.type.startsWith('image/') || /\.(?:png|jpe?g|webp|gif|avif|heic|heif|svg)$/i.test(file.name));
  }
  imageFile.addEventListener('change', () => {
    const file = imageFile.files?.[0];
    imageFile.value = '';
    if (file) enqueueImage(imageFor, file);
  });
  for (const language of ['zh', 'en'] as const) {
    const area = bodies[language];
    const zone = dropzones[language];
    area.addEventListener('paste', (event) => {
      const file = clipboardImage(event.clipboardData);
      if (!file || area.disabled) return;
      event.preventDefault();
      enqueueImage(language, file);
    });
    area.addEventListener('dragenter', (event) => {
      if (area.disabled || !event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      zone.dataset.dropActive = 'true';
    });
    area.addEventListener('dragover', (event) => {
      if (area.disabled || !event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      zone.dataset.dropActive = 'true';
    });
    area.addEventListener('dragleave', (event) => {
      if (!zone.contains(event.relatedTarget as Node | null)) delete zone.dataset.dropActive;
    });
    area.addEventListener('drop', (event) => {
      delete zone.dataset.dropActive;
      const files = droppedImages(event.dataTransfer);
      if (!files.length || area.disabled) return;
      event.preventDefault();
      for (const file of files) enqueueImage(language, file);
    });
    area.addEventListener('keydown', (event) => {
      if (event.isComposing || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey) || area.disabled) return;
      const key = event.key.toLowerCase();
      if (key === 'b') { event.preventDefault(); insert(language, 'bold'); }
      else if (key === 'i') { event.preventDefault(); insert(language, 'italic'); }
      else if (key === 'k') { event.preventDefault(); insert(language, 'link'); }
    });
  }
  async function saveNow() {
    const s = session;
    if (!s || !sheet.open || form.hidden) return;
    if (s.conflict) { showSaveToast(t.saveToast.conflict, 'warn'); return; }
    if (!s.slug || slugError(s)) { showSaveToast(t.saveToast.needSlug, 'warn'); return; }
    if (!s.dirty && !s.saving) { showSaveToast(t.saveToast.clean, 'ok', 1800); return; }
    showSaveToast(t.saveToast.saving, '', 0);
    await flush(s);
    if (session !== s || !sheet.open) return;
    if (s.conflict) showSaveToast(t.saveToast.conflict, 'warn');
    else if (s.failed) showSaveToast(t.saveToast.failed, 'warn');
    else showSaveToast(t.saveToast.saved, 'ok');
  }
  sheet.addEventListener('keydown', (event) => {
    if (event.isComposing || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return;
    if (event.key.toLowerCase() === 's') {
      event.preventDefault();
      void saveNow();
    }
  });
  /** Where an image of the article can be shown from: the picture kept here, main's file, or the private upload. */
  async function imageAddress(slug: string, name: string, mainImages: string[]): Promise<string | null> {
    if (mainImages.includes(name)) return `/images/posts/${slug}/${name}`;
    const key = `posts/${slug}/${name}`;
    const kept = addresses.get(key);
    if (kept) return kept;
    let reading = reads.get(key);
    if (!reading) {
      reading = previewUpload(publishing.client, key).then((address) => {
        if (address) addresses.set(key, address);
        else reads.delete(key);
        return address;
      });
      reads.set(key, reading);
    }
    return reading;
  }

  // --- Events ------------------------------------------------------------------------------------------------------
  const isControl = (target: EventTarget | null) => target instanceof HTMLElement && target.matches('[data-article-input], [data-article-body], [data-tag-input]');
  form.addEventListener('input', (event) => {
    if (!isControl(event.target)) return;
    const target = event.target as HTMLInputElement;
    touched.add(target);
    if (target.dataset.articleInput === 'tags') {
      if (/[,，、]/.test(target.value)) addTags(target.value);
      return;
    }
    if (target.dataset.articleInput === 'slug') {
      renderState();
      edited();
      return;
    }
    edited();
  });
  form.addEventListener('change', (event) => {
    const target = event.target as HTMLInputElement;
    if (target.dataset?.articleInput === 'tags') {
      // A tag chosen from the completion list.
      if (target.value.trim() && [...tagList.children].some((option) => (option as HTMLOptionElement).value === target.value)) addTags(target.value);
      return;
    }
    if (isControl(target)) edited();
  });
  form.addEventListener('keydown', (event) => {
    const target = event.target as HTMLInputElement;
    if (event.isComposing) return;
    if (target.dataset?.articleInput === 'tags' && event.key === 'Enter') {
      event.preventDefault();
      addTags(target.value);
    } else if (target.dataset?.articleInput === 'tags' && event.key === 'Backspace' && !target.value) {
      const last = tagChips.lastElementChild;
      if (last) {
        last.remove();
        edited();
      }
    } else if (event.key === 'Enter' && target instanceof HTMLInputElement && target.type !== 'button') {
      // Return in a one-line field does nothing (the sheet is a form whose submit would close it).
      event.preventDefault();
    }
  });
  form.addEventListener('focusout', (event) => {
    const control = event.target as HTMLInputElement;
    if (isControl(control)) {
      touched.add(control);
      if (control.dataset.articleInput === 'tags' && control.value.trim()) addTags(control.value);
      else if (control.dataset.articleInput && control.type !== 'date' && control.localName !== 'select' && control.value !== control.value.trim() && !control.dataset.articleBody) {
        control.value = control.value.trim();
        edited();
      } else checkSoon(0);
    }
    if (!sheet.contains(event.relatedTarget as Node | null)) {
      focused = false;
      publishing.editing(null, 'article');
    }
  });
  form.addEventListener('focusin', () => {
    if (focused || !session?.slug) return;
    focused = true;
    publishing.editing(session.slug, 'article');
  });

  $(sheet, 'data-article-close').addEventListener('click', () => sheet.close());
  sheet.addEventListener('close', () => {
    void flush();
    clearTimeout(checkTimer);
    clearTimeout(liveTimer);
    hideSaveToast();
    delete dropzones.zh.dataset.dropActive;
    delete dropzones.en.dataset.dropActive;
    liveStage.replaceChildren();
    liveFrame = null;
    liveFrameReady = false;
    publishing.editing(null, 'article');
    focused = false;
    if (!stopped && opener?.isConnected) opener.focus({ preventScroll: true });
    else {
      const row = session ? list.querySelector<HTMLElement>(`[data-article-key="${session.slug}"] .console-item-open`) : null;
      (row ?? addButton).focus({ preventScroll: true });
    }
    render();
  });
  addButton.addEventListener('click', () => { opener = addButton; void openArticle(null); });
  $(sheet, 'data-article-load').addEventListener('click', () => void loadLatest());
  $(sheet, 'data-article-copy').addEventListener('click', async () => {
    if (!session) return;
    try {
      await navigator.clipboard.writeText([session.working.zh, session.working.en].filter(Boolean).join('\n\n'));
      showAlert(`${p.conflict}${p.copied}。`, true);
    } catch {
      showAlert(`${p.conflict}复制没有成功，请手动选中文字复制。`, true);
    }
  });
  /** Whether an English file holds anything typed. */
  function writtenEnglish(text: string | null) {
    const file = parsed(text);
    if (!file) return false;
    const { fields } = enFields(file);
    return !!(fields.title.trim() || fields.description.trim() || file.body.trim());
  }
  englishToggle.addEventListener('click', async () => {
    const s = session;
    if (!s || s.main?.en) return;
    // Taking the English version out drops its text, so that is asked first; 英文版下线 keeps it.
    if (writtenEnglish(read(s).en) && !(await options.confirm(t.englishToggle.question, t.englishToggle.drop, t.englishToggle.keep))) return;
    if (session !== s) return;
    s.working = { ...read(s), en: s.working.en === null ? freshEn() : null };
    fill(s);
    edited();
    if (s.working.en !== null) inputs.get('title.en')!.focus();
  });
  /** A file's draft flag flipped, saved at once (taking offline and putting back are one click). */
  function setDraft(language: Language, draft: boolean) {
    const s = session;
    if (!s) return;
    const current = read(s);
    const file = parsed(current[language]);
    if (!file) return;
    const next = language === 'zh' ? setZhFields(file, { draft }, file.body) : setEnFields(file, { draft }, file.body);
    s.working = { ...current, [language]: next };
    s.dirty = true;
    renderState();
    void flush();
    checkSoon(0);
    options.changed();
  }
  visibilityButton.addEventListener('click', () => {
    const s = session;
    const zh = parsed(s?.working.zh ?? null);
    if (!s || !zh) return;
    setDraft('zh', !zhFields(zh).fields.draft);
  });
  englishVisibility.addEventListener('click', () => {
    const s = session;
    const en = parsed(s?.working.en ?? null);
    if (!s || !en) return;
    setDraft('en', !enFields(en).fields.draft);
  });
  deleteButton.addEventListener('click', async () => {
    const s = session;
    if (!s || !s.main) return;
    const title = titleOf(s.main, summaryOf(s.slug));
    if (!(await options.confirm(t.remove(title, s.mainImages.length, s.main.en !== null), '放进发布清单', '取消'))) return;
    s.working = { slug: s.slug, zh: null, en: null };
    s.dirty = true;
    await flush(s);
    if (session !== s || s.conflict || s.failed) return;
    showAlert('这篇文章已经放进发布清单等待删除。要取消，点「放弃修改」。');
    renderState();
    options.changed();
  });
  discardButton.addEventListener('click', async () => {
    const s = session;
    if (!s) return;
    const title = titleOf(s.working.zh ? s.working : s.main, summaryOf(s.slug));
    if (!(await options.confirm(s.main ? t.discard(title) : t.discardNew(title), s.main ? '放弃修改' : '删除草稿', '继续编辑'))) return;
    const unsaved = await quiesce(s);
    const gone = await publishing.discard<ArticleData>({ id: s.draftId, sent: s.sent || s.revision !== null, kind: 'article', key: s.slug });
    if (!gone.ok) {
      // Nothing was given up: what was typed is still to be saved.
      s.dirty ||= unsaved;
      sayFailed(s);
      if (s.dirty) void save(s);
      return;
    }
    // Discarded: nothing of it is kept or saved again.
    clearTimeout(s.timer);
    s.dirty = false;
    s.conflict = false;
    parked.delete(s);
    if (session !== s) {
      render();
      return;
    }
    if (!s.main && !gone.left) {
      session = null;
      sheet.close();
      options.changed();
      return;
    }
    alertBox.hidden = true;
    begin({ slug: s.slug, main: s.main, mainImages: s.mainImages, draft: gone.left });
    if (gone.left) showAlert(p.discardLeft);
    options.changed();
  });
  publishButton.addEventListener('click', async () => {
    const s = session;
    if (!s) return;
    await flush(s);
    if (session !== s || s.conflict || s.failed) return;
    options.publish([`article:${s.slug}`]);
  });

  // --- The preview -------------------------------------------------------------------------------------------------
  const previewSheet = $<HTMLDialogElement>(root, 'data-article-preview-sheet');
  const stage = $(previewSheet, 'data-article-preview-stage');
  const localeGroup = $(previewSheet, 'data-article-preview-locale');
  const widthGroup = $(previewSheet, 'data-article-preview-width');
  const previewEmpty = $(previewSheet, 'data-article-preview-empty');
  const stylesheet = previewSheet.dataset.previewCss!;
  let previewLanguage: Language = 'zh';
  let previewWidth = 1440;
  let frame: HTMLIFrameElement | null = null;
  const check = (group: HTMLElement, value: string) => { for (const radio of radios(group)) radio.setAttribute('aria-checked', String(radio.value === value)); };
  const syncLocale = rove(localeGroup, (value) => { previewLanguage = value as Language; check(localeGroup, value); syncLocale(); void drawPreview(); });
  const syncWidth = rove(widthGroup, (value) => { previewWidth = Number(value); check(widthGroup, value); syncWidth(); void drawPreview(); });
  for (const radio of radios(localeGroup)) radio.addEventListener('click', () => { previewLanguage = radio.value as Language; check(localeGroup, radio.value); syncLocale(); void drawPreview(); });
  for (const radio of radios(widthGroup)) radio.addEventListener('click', () => { previewWidth = Number(radio.value); check(widthGroup, radio.value); syncWidth(); void drawPreview(); });

  /** The article page's own markup from the template, with the screen's article put in. */
  async function fillPreview(doc: Document, article: ArticleData, language: Language, mainImages: string[]) {
    const template = root.querySelector<HTMLTemplateElement>(`template[data-article-template="${language}"]`)!;
    const main = doc.querySelector<HTMLElement>('main')!;
    main.replaceChildren(doc.importNode(template.content, true));
    const zh = parsed(article.zh)!;
    const zhData = zhFields(zh).fields;
    const file = language === 'zh' ? zh : parsed(article.en)!;
    const english = language === 'en' ? enFields(file).fields : null;
    const one = <T extends Element = HTMLElement>(selector: string) => main.querySelector<T>(selector)!;
    const category = categories.find((item) => item.name === zhData.category);
    const categoryLabel = language === 'zh' ? zhData.category : category?.en ?? zhData.category;
    one('h1').textContent = english?.title ?? zhData.title;
    one('.article-description').textContent = english?.description ?? zhData.description;
    one('.article-header .eyebrow').textContent = categoryLabel;
    one('[data-pagefind-filter="category"]').textContent = categoryLabel;
    const date = one<HTMLTimeElement>('.article-meta time');
    date.dateTime = zhData.date;
    date.textContent = dotted(zhData.date);
    const minutes = readingMinutes(astroBody(file));
    const reading = one('.article-meta div:nth-child(4) dd');
    reading.textContent = language === 'zh' ? `${minutes} 分钟阅读` : `${minutes} min read`;
    const updated = main.querySelector<HTMLElement>('[data-preview="updated"]');
    if (updated && zhData.updated) {
      const time = updated.querySelector('time')!;
      time.dateTime = zhData.updated;
      time.textContent = dotted(zhData.updated);
    } else updated?.remove();
    // The body, rendered as the site renders it; code blocks get the strip the article's script adds.
    const rendered = renderMarkdown(file.body, { slug: article.slug, preview: true });
    const prose = one('.prose');
    prose.innerHTML = rendered.html;
    for (const cell of prose.querySelectorAll<HTMLElement>('[data-align]')) cell.style.textAlign = cell.dataset.align!;
    for (const pre of prose.querySelectorAll<HTMLPreElement>('pre')) {
      const container = doc.createElement('div');
      container.className = 'code-block';
      pre.before(container);
      container.append(pre);
      const head = doc.createElement('div');
      head.className = 'code-head';
      const label = doc.createElement('span');
      label.textContent = pre.dataset.language && pre.dataset.language !== 'plaintext' ? pre.dataset.language : 'code';
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'copy-code';
      button.textContent = prose.dataset.copy ?? 'Copy';
      head.append(label, button);
      container.prepend(head);
    }
    for (const image of prose.querySelectorAll<HTMLImageElement>('img')) {
      const prefix = `/images/posts/${article.slug}/`;
      const src = image.getAttribute('src') ?? '';
      const name = decodeURI(src).startsWith(prefix) ? decodeURI(src).slice(prefix.length) : '';
      image.removeAttribute('src');
      if (name) void imageAddress(article.slug, name, mainImages).then((address) => { if (address) image.src = address; });
    }
    // The contents: h2 and h3, as the page lists them.
    const toc = rendered.headings.filter((heading) => heading.depth === 2 || heading.depth === 3);
    const aside = main.querySelector<HTMLElement>('.article-sidebar');
    const content = one('.article-content');
    if (!toc.length) {
      aside?.remove();
      content.classList.remove('has-toc');
    } else if (aside) {
      const item = aside.querySelector<HTMLElement>('[data-preview="toc"]')!;
      const listElement = item.parentElement!;
      item.remove();
      for (const heading of toc) {
        const copy = item.cloneNode(true) as HTMLElement;
        copy.classList.toggle('toc-nested', heading.depth === 3);
        const link = copy.querySelector('a')!;
        link.textContent = heading.text;
        link.setAttribute('href', `#${heading.id}`);
        listElement.append(copy);
      }
      aside.querySelector('.article-progress')?.removeAttribute('hidden');
      // As the page does on a phone, where its own script closes the contents before they are seen.
      const contents = aside.querySelector<HTMLDetailsElement>('.article-toc');
      if (contents) contents.open = !doc.defaultView?.matchMedia('(max-width: 620px)').matches;
    }
    // Tags, as links to their pages in this language.
    const tagItem = main.querySelector<HTMLElement>('[data-preview="tag"]');
    const tagBox = tagItem?.parentElement;
    if (tagItem && tagBox) {
      tagItem.remove();
      if (!zhData.tags.length) tagBox.remove();
      for (const tag of zhData.tags) {
        const english = englishTag(tag, { ...tagNames(), ...(article.tags ?? {}) });
        const copy = tagItem.cloneNode(true) as HTMLElement;
        copy.setAttribute('href', language === 'zh' ? `/tags/${encodeURIComponent(tag)}/` : `/en/tags/${english?.slug ?? ''}/`);
        copy.lastChild!.textContent = language === 'zh' ? tag : english?.name ?? tag;
        tagBox.append(copy);
      }
    }
  }

  function fit() {
    if (!frame?.contentDocument) return;
    const page = frame.contentDocument.querySelector<HTMLElement>('main');
    if (!page) return;
    const height = page.offsetTop + page.offsetHeight + 40;
    const scale = Math.min(1, stage.clientWidth / previewWidth);
    frame.style.height = `${height}px`;
    frame.style.transform = `scale(${scale})`;
    frame.style.left = `${Math.max(0, (stage.clientWidth - previewWidth * scale) / 2)}px`;
    stage.style.height = `${Math.ceil(height * scale)}px`;
    say($(previewSheet, 'data-article-preview-scale'), scale < 1 ? `缩小到 ${Math.round(scale * 100)}% 显示` : '原大显示');
  }
  let observer: ResizeObserver | null = null;
  async function drawPreview() {
    const s = session;
    if (!s || !previewSheet.open) return;
    const article = read(s);
    const language = previewLanguage;
    const enMissing = language === 'en' && !article.en;
    previewEmpty.hidden = !enMissing;
    say(previewEmpty, enMissing ? '这篇文章还没有英文版。' : '');
    if (enMissing || !parsed(article.zh) || (language === 'en' && !parsed(article.en))) {
      stage.replaceChildren();
      stage.style.height = '';
      frame = null;
      return;
    }
    // Scripts do not run in the frame (the sandbox allows none); the console reaches in to fill it.
    const next = el('iframe', { class: 'console-preview-frame', sandbox: 'allow-same-origin', title: t.preview.frame, tabindex: '-1', 'data-article-preview-frame': '' });
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    next.srcdoc = `<!doctype html><html lang="${languageTag[language]}" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${stylesheet}"></head><body class="article-page"><main id="main"></main></body></html>`;
    next.style.width = `${previewWidth}px`;
    next.addEventListener('load', () => {
      if (frame !== next) return;
      void fillPreview(next.contentDocument!, article, language, s.mainImages).then(() => {
        fit();
        observer?.disconnect();
        observer = new ResizeObserver(() => fit());
        observer.observe(next.contentDocument!.body);
      });
    }, { once: true });
    frame = next;
    stage.replaceChildren(next);
  }
  previewButton.addEventListener('click', () => {
    if (!session) return;
    previewSheet.showModal();
    previewLanguage = tab === 'en' && session.working.en ? 'en' : 'zh';
    previewWidth = matchMedia('(max-width: 620px)').matches ? 390 : 1440;
    check(localeGroup, previewLanguage);
    check(widthGroup, String(previewWidth));
    syncLocale();
    syncWidth();
    void drawPreview();
  });
  $(previewSheet, 'data-article-preview-close').addEventListener('click', () => previewSheet.close());
  previewSheet.addEventListener('close', () => {
    observer?.disconnect();
    stage.replaceChildren();
    stage.style.height = '';
    frame = null;
    if (!stopped && sheet.open) previewButton.focus({ preventScroll: true });
  });
  addEventListener('resize', fit);

  // --- Wide-screen live preview (debounced, in-place DOM updates without iframe reload flicker) --------------------
  function scheduleLivePreview(delay = 250) {
    clearTimeout(liveTimer);
    if (livePreview.hidden || !sheet.open || !session) return;
    liveTimer = setTimeout(() => { void drawLivePreview(); }, delay);
  }
  async function drawLivePreview() {
    const s = session;
    if (!s || !sheet.open || livePreview.hidden) return;
    const language: Language = tab === 'en' ? 'en' : 'zh';
    say(liveTitle, language === 'zh' ? t.preview.liveZh : t.preview.liveEn);
    const article = read(s);
    const enMissing = language === 'en' && !article.en;
    if (enMissing || !parsed(article.zh) || (language === 'en' && !parsed(article.en))) {
      liveEmpty.hidden = false;
      say(liveEmpty, enMissing ? '这篇文章还没有英文版。点左侧「写英文版」后可实时预览。' : t.unreadable);
      liveStage.replaceChildren();
      liveFrame = null;
      liveFrameReady = false;
      return;
    }
    liveEmpty.hidden = true;
    say(liveEmpty, '');
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    if (liveFrame && liveFrameReady && liveFrameLang === language && liveFrameTheme === theme && liveFrame.contentDocument?.querySelector('main')) {
      const scrollY = liveFrame.contentWindow?.scrollY ?? 0;
      await fillPreview(liveFrame.contentDocument, article, language, s.mainImages);
      liveFrame.contentWindow?.scrollTo(0, scrollY);
      return;
    }
    const next = el('iframe', { class: 'console-live-frame', sandbox: 'allow-same-origin', title: t.preview.frame, tabindex: '-1', 'data-article-live-frame': '' }) as HTMLIFrameElement;
    next.srcdoc = `<!doctype html><html lang="${languageTag[language]}" data-theme="${theme}" data-live-preview="true"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${stylesheet}"></head><body class="article-page"><main id="main"></main></body></html>`;
    liveFrame = next;
    liveFrameLang = language;
    liveFrameTheme = theme;
    liveFrameReady = false;
    next.addEventListener('load', () => {
      if (liveFrame !== next || !session || livePreview.hidden) return;
      liveFrameReady = true;
      void fillPreview(next.contentDocument!, read(session), language, session.mainImages);
    }, { once: true });
    liveStage.replaceChildren(next);
  }
  const themeObserver = new MutationObserver(() => {
    if (sheet.open && !livePreview.hidden) scheduleLivePreview(0);
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  // --- History -----------------------------------------------------------------------------------------------------
  const historySheet = $<HTMLDialogElement>(root, 'data-article-history-sheet');
  const historyState = $(historySheet, 'data-article-history-state');
  const historyList = $(historySheet, 'data-article-history-list');
  const versionBox = $(historySheet, 'data-article-version');
  const versionTitle = $(historySheet, 'data-article-version-title');
  const versionFiles = $(historySheet, 'data-article-version-files');
  const restoreButton = $<HTMLButtonElement>(historySheet, 'data-article-restore');
  let version: { commit: FileCommit; zh: string | null; en: string | null } | null = null;
  const historyError = (error: unknown) => {
    const failure = error as ReadError;
    return failure?.kind === 'rate-limited' ? t.history.limited(failure.reset ? clock(failure.reset) : '稍后') : t.history.failed;
  };
  async function showHistory() {
    const s = session;
    if (!s?.main) return;
    versionBox.hidden = true;
    historyList.hidden = false;
    historyList.replaceChildren();
    say($(historySheet, 'data-article-history-title'), t.history.title(titleOf(s.main, summaryOf(s.slug))));
    say(historyState, t.history.loading);
    if (!historySheet.open) historySheet.showModal();
    let commits: FileCommit[];
    try {
      commits = await readFileHistory(options.repo, [`src/content/blog/${s.slug}.md`, `src/content/en/${s.slug}.md`]);
    } catch (error) {
      say(historyState, historyError(error));
      return;
    }
    if (session !== s) return;
    say(historyState, commits.length ? '' : t.history.empty);
    historyList.replaceChildren(...commits.map((commit, index) => {
      const view = el('button', { type: 'button', class: 'btn-fill' }, t.history.view);
      view.addEventListener('click', () => void showVersion(s, commit));
      return el('li', { class: 'console-row console-history-row' },
        el('div', { class: 'console-row-main' },
          el('h3', {}, commit.headline),
          el('p', { class: 'console-meta' }, commit.date ? el('time', { datetime: commit.date }, at(commit.date)) : null,
            el('span', {}, commit.console ? t.history.console : commit.author ?? ''), el('code', {}, commit.sha.slice(0, 7)),
            index === 0 ? el('span', { class: 'console-mark' }, '最新') : null)),
        view);
    }));
  }
  async function showVersion(s: Session, commit: FileCommit) {
    say(historyState, t.history.loading);
    let zh: string | null;
    let en: string | null;
    try {
      [zh, en] = await Promise.all([readFileAt(options.repo, commit.sha, `src/content/blog/${s.slug}.md`), readFileAt(options.repo, commit.sha, `src/content/en/${s.slug}.md`)]);
    } catch (error) {
      say(historyState, historyError(error));
      return;
    }
    if (session !== s) return;
    version = { commit, zh, en };
    say(historyState, '');
    historyList.hidden = true;
    versionBox.hidden = false;
    say(versionTitle, `${commit.headline} · ${commit.sha.slice(0, 7)}`);
    versionFiles.replaceChildren(...(['zh', 'en'] as const).map((language) => el('section', { class: 'console-version-file' },
      el('h4', {}, language === 'zh' ? '中文' : 'English'),
      (language === 'zh' ? zh : en) === null ? el('p', { class: 'console-fine' }, t.history.missing)
        : el('pre', { class: 'console-version-text', lang: languageTag[language], tabindex: '0' }, (language === 'zh' ? zh : en)!))));
    restoreButton.disabled = zh === null;
    restoreButton.focus({ preventScroll: true });
  }
  $(historySheet, 'data-article-version-back').addEventListener('click', () => {
    versionBox.hidden = true;
    historyList.hidden = false;
    historyList.querySelector<HTMLButtonElement>('button')?.focus();
  });
  restoreButton.addEventListener('click', async () => {
    const s = session;
    if (!s || !version || version.zh === null) return;
    if (s.revision !== null && !(await options.confirm(t.history.restoreQuestion, '恢复', '取消'))) return;
    // The version becomes the draft; the draft's base stays what main has, so a publish still checks main.
    s.working = { slug: s.slug, zh: version.zh, en: version.en ?? (s.main?.en ? s.main.en : null) };
    s.dirty = true;
    fill(s);
    await flush(s);
    if (session !== s) return;
    historySheet.close();
    showAlert(t.history.restored);
    renderState();
    checkSoon(0);
  });
  historyButton.addEventListener('click', () => void showHistory());
  $(historySheet, 'data-article-history-close').addEventListener('click', () => historySheet.close());
  historySheet.addEventListener('close', () => { if (!stopped && sheet.open) historyButton.focus({ preventScroll: true }); });

  // --- Other tabs --------------------------------------------------------------------------------------------------
  const unlisten = publishing.onMessage((message) => {
    const s = session;
    if (!s || !sheet.open) return;
    if (message.type === 'editing' && concerns(message, 'article', s.slug) && focused && !s.conflict) showAlert(p.otherTab);
    if (message.type === 'saved' && concerns(message, 'article', s.slug) && (message.id !== s.draftId || message.revision !== s.revision)) {
      if (s.dirty || s.saving) {
        s.conflict = true;
        showAlert(p.conflict, true);
        renderState();
      } else void loadLatest().then(() => { if (session?.slug === s.slug) showAlert(p.reloaded); });
    }
  });

  function render() {
    if (stopped) return;
    renderNotice();
    renderCounts();
    const live = ready();
    if (!live) {
      for (const dialog of [sheet, previewSheet, historySheet]) if (dialog.open) dialog.close();
      return;
    }
    // A draft that came back to what main has is dropped, as the other editors do.
    for (const draft of drafts()) {
      if (cleaning.has(draft.id) || session?.draftId === draft.id || [...parked].some((s) => s.draftId === draft.id)) continue;
      if (draft.base && !deleting(draft.data) && core(draft.data) === core(draft.base)) {
        cleaning.add(draft.id);
        void publishing.tidyAway(draft.id);
      }
    }
    renderList();
    if (sheet.open) renderState();
  }

  const unsubscribe = publishing.on(render);
  render();

  return {
    pending(): PendingChange[] {
      const live = ready();
      if (!live) return [];
      return drafts().flatMap((draft): PendingChange[] => {
        const summary = summaryOf(draft.item_key);
        const data = draft.data;
        if (!deleting(data) && core(data) === core(draft.base ?? null)) return [];
        if (deleting(data) && !summary) return [];
        const wasLive = !!summary && summary.zh?.draft === false;
        const zh = data.zh ? parsed(data.zh) : null;
        const isLive = !!zh && !zhFields(zh).fields.draft;
        const change = !summary ? 'add' : deleting(data) ? 'delete' : wasLive && !isLive ? 'hide' : !wasLive && isLive ? 'show' : 'edit';
        const problems = problemsOf(draft.item_key, data, `${draft.id}:${draft.revision}`);
        // Text typed that could not be saved is not in this draft: publishing it would send an older version.
        const behind = [session, ...parked].some((s) => !!s && !neverSaved(s) && s.slug === draft.item_key && (s.failed || s.conflict));
        const messages = [...(behind ? [{ field: '', message: t.unsaved.publish }] : []), ...problems.map((problem) => ({ field: problem.field, message: describeProblem(problem, data) }))];
        const title = titleOf(deleting(data) ? null : data, summary);
        const mainImages = live.images[draft.item_key] ?? [];
        const newImages = uploadsOf(data, mainImages).length;
        const translated = !!data.en && !!parsed(data.en) && !enFields(parsed(data.en)!).fields.draft;
        const extras = [
          newImages ? t.checks.images : '', Object.keys(data.tags ?? {}).some((tag) => !Object.hasOwn(live.tags, tag)) && translated ? t.checks.tags : '',
          change === 'delete' ? t.checks.deleting : '', change === 'hide' || change === 'delete' ? t.checks.rss : '',
        ].filter(Boolean);
        return [{
          kind: 'article', key: draft.item_key, draft: draft as unknown as Draft<unknown>, change, problems: messages,
          text: t.describe[change](title),
          checks: messages[0] ? `✗ ${messages[0].message}` : `✓ ${[deleting(data) ? '' : translated ? t.checks.both : t.checks.zh, ...extras].filter(Boolean).join(' · ')}`,
          line: `- Article ${draft.item_key}: ${{ add: 'add', edit: 'edit', hide: 'take offline', show: 'put back online', delete: 'delete' }[change]}`,
          page: `/blog/${draft.item_key}/`,
        }];
      });
    },
    updatedBox(slug: string) {
      const draft = draftOf(slug);
      const summary = summaryOf(slug);
      if (!draft || !summary || deleting(draft.data) || summary.zh?.draft !== false) return { shown: false, checked: false };
      const zh = draft.data.zh ? parsed(draft.data.zh) : null;
      if (!zh || zhFields(zh).fields.draft) return { shown: false, checked: false };
      return { shown: true, checked: zhFields(zh).fields.updated === today(options.timeZone) && summary.zh?.updated !== today(options.timeZone) };
    },
    // Saved outside any session, one tick after another; flush() waits for it, so a publish pressed at once takes it.
    markUpdated(slug: string, on: boolean) {
      const run = marking.then(() => markUpdatedNow(slug, on));
      marking = run.catch(() => {});
      return run;
    },
    unsaved: () => holdsText(session) || parked.size > 0,
    flush: async () => {
      await marking;
      await flush(session);
      for (const s of [...parked]) await flush(s);
    },
    render,
    stop() {
      stopped = true;
      unsubscribe();
      unlisten();
      clearTimeout(session?.timer);
      for (const s of parked) clearTimeout(s.timer);
      parked.clear();
      clearTimeout(checkTimer);
      clearTimeout(liveTimer);
      hideSaveToast();
      themeObserver.disconnect();
      wideScreen.removeEventListener('change', onWideChange);
      session = null;
      removeEventListener('resize', fit);
      for (const dialog of [sheet, previewSheet, historySheet]) if (dialog.open) dialog.close();
      notice.dataset.tone = '';
      notice.textContent = readOnlyText;
      staticView.hidden = false;
      editorView.hidden = true;
      counts.forEach((element, index) => say(element, builtCounts[index]));
      if (tileNote) say(tileNote, builtNote);
    },
  };
}
