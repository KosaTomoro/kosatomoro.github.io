// The console's shell (src/components/ConsolePage.astro). It refuses to run inside another page's frame, switches
// sections by the address's hash, follows the site's theme and glass controls as the site header does elsewhere (the
// console has no site header), and runs the Ideas editor, which also signs the owner in and out, the overview, and
// publishing: 文章's, List100's, 没用的小玩意's and 关于's editors, the publish sheet and 发布记录, which wait for the owner's
// setup before they write.
import { initializeIdeasEditor, type IdeasEditor } from './ideas-editor';
import { startOverview, type Overview } from './console-overview';
import { startPublishing, type Publishing } from './console-publish';
import { startList100, type List100 } from './console-list100';
import { startCuriosities, type CuriositiesEditor } from './console-curiosities';
import { startAbout, type AboutEditor } from './console-about';
import { startArticles, type ArticlesEditor } from './console-articles';
import { startConsoleComments, type ConsoleComments } from './console-comments';
import { signInToIdeas } from './ideas-client';
import { sweepUploads } from './console-covers';
import { coverFile } from './console-curiosity-items';
import { avatarFile } from './console-profile';
import type { ArticleData, Profile, Video } from './console-publish';
import { startPublishSheet, type PublishSheet } from './console-sheet';
import { startHistory } from './console-history';
import { consoleCopy as c, isSection, sectionCopy, type Section } from './console-copy';

// The section to come back to after GitHub sends the author back to /ideas/admin/, which has no hash.
const returnKey = 'console:section';

export function startConsole(root: HTMLElement) {
  // GitHub Pages cannot send frame-ancestors or X-Frame-Options, so the refusal happens here: framed by any page,
  // the console shows a note and a link that opens it on its own, and never starts: no sign-in, nothing to click.
  if (window.top !== window.self) {
    for (const child of root.children) (child as HTMLElement).hidden = true;
    root.querySelector<HTMLElement>('[data-framed]')!.hidden = false;
    document.querySelector<HTMLElement>('.skip-link')?.setAttribute('hidden', '');
    return;
  }
  followTheme();
  lightControls();

  const title = root.querySelector<HTMLElement>('#console-title')!;
  const lede = root.querySelector<HTMLElement>('[data-console-lede]')!;
  const gate = root.querySelector<HTMLElement>('[data-gate]')!;
  const status = root.querySelector<HTMLElement>('[data-auth-status]')!;
  const sections = new Map([...root.querySelectorAll<HTMLElement>('[data-section]')].map((element) => [element.dataset.section as Section, element]));
  const links = [...root.querySelectorAll<HTMLAnchorElement>('[data-nav]')];
  const logoutAll = [...root.querySelectorAll<HTMLButtonElement>('[data-logout-all]')];
  const baseTitle = document.title;
  const gateTitle = title.textContent ?? '';
  const gateLede = lede.textContent ?? '';
  let open = false;
  let current: Section = 'overview';
  let overview: Overview | undefined;
  let editor: IdeasEditor | null = null;
  let publishing: Publishing | undefined;
  let list100: List100 | undefined;
  let curiosities: CuriositiesEditor | undefined;
  let aboutEditor: AboutEditor | undefined;
  let articles: ArticlesEditor | undefined;
  let commentsMod: ConsoleComments | undefined;
  let sheet: PublishSheet | undefined;
  let records: ReturnType<typeof startHistory> | undefined;

  const fromHash = (): Section | null => {
    const id = decodeURIComponent(location.hash.slice(1));
    return isSection(id) ? id : null;
  };

  function show(section: Section, moved = false) {
    current = section;
    for (const [id, element] of sections) element.hidden = id !== section;
    // 更多 stays lit on the tab bar while one of its sections shows.
    const lit = (target: string) => target === section || (target === 'more' && (section === 'list100' || section === 'about' || section === 'history'));
    for (const link of links) {
      const here = link.closest('.console-tabbar') ? lit(link.dataset.nav!) : link.dataset.nav === section;
      if (here) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    title.textContent = sectionCopy[section].name;
    lede.textContent = sectionCopy[section].lede;
    document.title = `${sectionCopy[section].name} · ${baseTitle}`;
    if (moved) {
      scrollTo(0, 0);
      title.focus({ preventScroll: true });
    }
    if (section === 'overview') overview?.shown();
    if (section === 'articles') commentsMod?.shown();
    // 发布记录 reads how each publish ended from the overview's last reading, which may be newer than when it was drawn.
    if (section === 'history') records?.render();
  }

  addEventListener('hashchange', () => {
    const section = fromHash();
    // Other hashes, such as the skip link's #main, leave the section alone.
    if (open && section && section !== current) show(section, true);
  });

  // Unsaved idea text survives moving between sections, so moving asks nothing. The Ideas entry says the text is
  // there, and leaving the page while it is (reloading, closing the tab) asks the browser's own question, as it does
  // while a List100 draft is still being saved. The listener is only attached meanwhile, so it never keeps the page
  // from the back/forward cache.
  const warnBeforeLeaving = (event: BeforeUnloadEvent) => event.preventDefault();
  let warning = false;
  function syncUnsaved() {
    const ideas = open && !!editor?.unsaved();
    const dirty = ideas || (open && (!!list100?.unsaved() || !!curiosities?.unsaved() || !!aboutEditor?.unsaved() || !!articles?.unsaved()));
    for (const mark of root.querySelectorAll<HTMLElement>('[data-unsaved-mark]')) mark.hidden = !ideas;
    if (dirty !== warning) {
      warning = dirty;
      if (dirty) addEventListener('beforeunload', warnBeforeLeaving);
      else removeEventListener('beforeunload', warnBeforeLeaving);
    }
  }

  function opened(user: { user_metadata?: Record<string, unknown> }) {
    open = true;
    root.dataset.view = 'console';
    gate.hidden = true;
    for (const element of root.querySelectorAll<HTMLElement>('[data-owner-only]')) element.hidden = false;
    const login = user.user_metadata?.user_name ?? user.user_metadata?.preferred_username;
    for (const name of root.querySelectorAll<HTMLElement>('[data-account-name]')) name.textContent = typeof login === 'string' && login ? login : c.account.owner;
    for (const button of logoutAll) button.disabled = false;
    let section = fromHash();
    let returned: string | null = null;
    try {
      returned = sessionStorage.getItem(returnKey);
      sessionStorage.removeItem(returnKey);
    } catch {}
    if (!section && returned && isSection(returned)) {
      section = returned;
      history.replaceState(history.state, '', `${location.pathname}${location.search}#${section}`);
    }
    overview?.stop();
    stopPublishing();
    if (editor) {
      // The overview names commits from neither a pull request nor the console once it knows the console's own.
      // While a publish or undo is unresolved, its commit may be on main before its record says so: wait for it.
      // While the publish sheet follows a publish or undo, GitHub is read by the sheet alone.
      overview = startOverview(root, editor.client, () => (!publishing || publishing.setup.state === 'checking' || publishing.unresolved() ? null : publishing.consoleCommits()),
        () => !!sheet?.following());
      commentsMod = startConsoleComments(root, editor.client, { confirm: editor.confirm, timeZone: root.dataset.timezone });
      startPublishingFor(editor);
    }
    show(section ?? 'overview');
    syncUnsaved();
  }

  function startPublishingFor({ client, confirm }: IdeasEditor) {
    const timeZone = root.dataset.timezone;
    const repo = root.dataset.repo ?? '';
    const live = startPublishing(client);
    publishing = live;
    list100 = startList100(root, live, {
      confirm, timeZone, changed: syncUnsaved,
      publish: (keys) => sheet?.open(keys.map((key) => `list100:${key}`)),
      mark: (key) => sheet?.mark('list100', key) ?? null,
    });
    curiosities = startCuriosities(root, live, {
      confirm, timeZone, changed: syncUnsaved,
      publish: (keys) => sheet?.open(keys),
      mark: (kind, key) => sheet?.mark(kind, key) ?? null,
    });
    aboutEditor = startAbout(root, live, {
      confirm, timeZone, changed: syncUnsaved,
      publish: (keys) => sheet?.open(keys),
      mark: () => sheet?.mark('profile', 'profile') ?? null,
    });
    articles = startArticles(root, live, {
      confirm, timeZone, repo, changed: syncUnsaved,
      publish: (keys) => sheet?.open(keys),
      mark: (slug) => sheet?.mark('article', slug) ?? null,
    });
    sheet = startPublishSheet(root, live, {
      list100, curiosities, about: aboutEditor, articles, confirm, repo, timeZone, live: root.dataset.live,
      changed: () => { records?.render(); list100?.render(); curiosities?.render(); aboutEditor?.render(); articles?.render(); },
      ended: () => overview?.publishEnded(),
      // Deleting needs a sign-in within twelve hours: GitHub sends the owner back to 文章.
      reauth: () => {
        try { sessionStorage.setItem(returnKey, 'articles'); } catch {}
        void signInToIdeas(client, location.origin + location.pathname);
      },
    });
    records = startHistory(root, live, sheet, { repo, timeZone });
    live.on(() => overview?.publishesChanged());
    sweepOnce(live);
    void live.reload();
  }

  // Once per sign-in, when the drafts are first read: the uploads (covers and avatars) no draft names any more, kept or
  // recently deleted, leave the private bucket once they are an hour old.
  function sweepOnce(live: Publishing) {
    let swept = false;
    live.on(() => {
      const setup = live.setup;
      if (swept || setup.state !== 'ready' || setup.curiosities.state !== 'ready') return;
      swept = true;
      const covers = [...live.draftsOf<Video>('video'), ...live.deletedOf<Video>('video')]
        .map((draft) => coverFile(draft.data?.cover ?? '')).filter(Boolean).map((name) => `covers/${name}`);
      const avatars = [...live.draftsOf<Profile>('profile'), ...live.deletedOf<Profile>('profile')]
        .flatMap((draft) => [draft.data?.avatar?.jpg, draft.data?.avatar?.webp]).map(avatarFile).filter(Boolean).map((name) => `avatars/${name}`);
      // An article's pictures stay while it has a draft (one deleted in the last 30 days included): a line cut out can
      // be pasted back. An undo of a new article puts them back before the draft that comes back exists.
      const undone = live.publishes.filter((record) => record.status === 'reverting' || record.status === 'undo_unknown'
        || (record.status === 'reverted' && Date.now() - Date.parse(record.updated_at) < 60 * 60_000))
        .flatMap((record) => record.items.filter((item) => item.kind === 'article').map((item) => item.key));
      const articles = [...live.draftsOf<ArticleData>('article'), ...live.deletedOf<ArticleData>('article')].map((draft) => draft.item_key);
      void sweepUploads(live.client, new Set([...covers, ...avatars]), new Set([...articles, ...undone].map((slug) => `posts/${slug}`)));
    });
  }

  function stopPublishing() {
    records?.stop();
    sheet?.stop();
    list100?.stop();
    curiosities?.stop();
    aboutEditor?.stop();
    articles?.stop();
    commentsMod?.stop();
    publishing?.stop();
    records = sheet = list100 = curiosities = aboutEditor = articles = commentsMod = publishing = undefined;
  }

  function closed() {
    open = false;
    root.dataset.view = 'gate';
    gate.hidden = false;
    for (const element of root.querySelectorAll<HTMLElement>('[data-owner-only]')) element.hidden = true;
    for (const name of root.querySelectorAll<HTMLElement>('[data-account-name]')) name.textContent = c.account.owner;
    overview?.stop();
    overview = undefined;
    stopPublishing();
    title.textContent = gateTitle;
    lede.textContent = gateLede;
    document.title = baseTitle;
    syncUnsaved();
  }

  editor = initializeIdeasEditor(root, { opened, closed, changed: syncUnsaved, written: () => overview?.countsChanged() });
  if (!editor) return;
  const { client, confirm, unsaved } = editor;

  // Coming back from GitHub lands on /ideas/admin/ without a hash, so remember the section the sign-in started from.
  root.querySelector('[data-login]')?.addEventListener('click', () => {
    try { sessionStorage.setItem(returnKey, fromHash() ?? 'overview'); } catch {}
  }, { capture: true });

  // Signing out everywhere revokes every refresh token, so a session copied from this browser stops working too.
  for (const button of logoutAll) {
    button.addEventListener('click', async () => {
      const question = unsaved() ? c.account.confirmLogoutAllUnsaved : c.account.confirmLogoutAll;
      if (!(await confirm(question, c.account.logoutAllAction, c.account.cancel))) return;
      for (const item of logoutAll) item.disabled = true;
      try {
        const { error } = await client.auth.signOut({ scope: 'global' });
        if (error) throw error;
      } catch {
        for (const item of logoutAll) item.disabled = false;
        status.textContent = c.account.logoutAllError;
      }
    });
  }
}

// The theme switch, as the site header runs it on every other page: the saved choice, a cross-fade where the browser
// can, and a page restored from the back/forward cache following a choice made meanwhile.
function followTheme() {
  const toggle = document.querySelector<HTMLButtonElement>('.theme-toggle');
  if (!toggle) return;
  const updateLabel = () => {
    const label = document.documentElement.dataset.theme === 'dark' ? toggle.dataset.light! : toggle.dataset.dark!;
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  };
  const setTheme = (value: string) => {
    document.documentElement.dataset.theme = value;
    document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')!.content = value;
    updateLabel();
  };
  toggle.hidden = false;
  updateLabel();
  let theme = document.documentElement.dataset.theme;
  let fading = 0;
  toggle.addEventListener('click', () => {
    const next = theme = theme === 'dark' ? 'light' : 'dark';
    const page = document.documentElement;
    const apply = () => setTheme(next);
    if ('startViewTransition' in document && matchMedia('(prefers-reduced-motion: no-preference)').matches) {
      page.classList.add('lg-theming');
      fading++;
      const fade = document.startViewTransition(apply);
      fade.ready.catch(() => {});
      fade.finished.then(() => { if (!--fading) page.classList.remove('lg-theming'); });
    } else apply();
    try { localStorage.setItem('theme', next); } catch {}
  });
  addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    let saved: string | null = null;
    try { saved = localStorage.getItem('theme'); } catch {}
    if ((saved !== 'light' && saved !== 'dark') || saved === theme) return;
    theme = saved;
    setTheme(saved);
  });
}

// The glass controls' pointer light and press swell, from the contract in src/styles/liquid-glass.css; the site header
// runs the same delegated listeners on every other page.
function lightControls() {
  const glow = (event: Event) => {
    const { type, target, key, repeat, clientX, clientY, pointerType } = event as PointerEvent & KeyboardEvent;
    const control = (target as Element).closest?.<HTMLElement>('a[href],button,summary');
    const keyed = type === 'keydown';
    if (!control || +getComputedStyle(control).getPropertyValue('--lg-press') !== 1
      || (keyed ? repeat || (key !== 'Enter' && (key !== ' ' || control.localName === 'a')) : type === 'pointerover' && pointerType === 'touch')) return;
    const box = control.getBoundingClientRect();
    control.dataset.lg = '';
    control.style.setProperty('--lg-x', `${keyed ? box.width / 2 : clientX - box.left}px`);
    control.style.setProperty('--lg-y', `${keyed ? box.height / 2 : clientY - box.top}px`);
    if (keyed || type === 'pointerdown') control.dataset.lgDown = '';
  };
  for (const type of ['pointerover', 'pointermove', 'pointerdown', 'keydown']) addEventListener(type, glow);
  // Safari on iOS applies :active, which lights a pressed row, only once a touch listener exists.
  addEventListener('touchstart', () => {}, { passive: true });
  for (const type of ['pointerup', 'pointercancel', 'keyup', 'pagehide']) {
    addEventListener(type, () => document.querySelectorAll<HTMLElement>('[data-lg-down]').forEach((control) => delete control.dataset.lgDown));
  }
}
