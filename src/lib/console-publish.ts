// Publishing from the console: the owner's private drafts and the publish records in Supabase (row level security,
// owner-checked functions; supabase/migrations/20261224000000_console_publishing.sql, for videos, facts and covers
// 20261225000000_console_curiosities.sql, for 关于 and its avatar 20261226000000_console_about.sql, and for articles
// 20261227000000_console_articles.sql), and the
// publish function (supabase/functions/console-publish), which reads main and commits to it as the console's GitHub
// App. Until the owner has run the first migration, deployed the function and set up the App, the setup is "off" with
// the reason, and nothing here can write: List100 stays read-only and nothing looks published. A function or database
// a step or two behind keeps what it can do working, and the setup says which update 没用的小玩意, 关于 or 文章 waits for.
//
// Tabs of the same browser hear each other's saves and publishes on a BroadcastChannel; another device's save shows
// up as a stale revision (40001) when this one saves.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { IdeasClient } from './ideas-client';
import type { Curiosity, LifeItem, Profile, TagName, Video } from './content-schema';

export type Goal = LifeItem;
export type Kind = 'list100' | 'video' | 'fact' | 'profile' | 'article';
export type { Curiosity, Profile, Video };
/** A draft of any kind; each editor reads its own kind's data. */
export type Draft<T = Goal> = {
  id: string; kind: Kind; item_key: string; data: T; base: T | null; revision: number;
  created_at: string; updated_at: string; deleted_at: string | null;
};
export type ChangeKind = 'add' | 'edit' | 'status' | 'hide' | 'show' | 'delete';
/** An article as a draft and a publish record hold it: both files whole (null: no such file) and new tags' English names. */
export type ArticleData = { slug: string; zh: string | null; en: string | null; tags?: Record<string, TagName> };
export type Change = {
  kind: Kind; key: string; change: ChangeKind;
  before: Goal | Video | Curiosity | Profile | ArticleData | null;
  /** null only for an article's deletion. */
  after: Goal | Video | Curiosity | Profile | ArticleData;
};
/**
 * 没用的小玩意's part of the setup: ready with main's videos, facts and cover files, or off because the publish
 * function (Phase 2 has no version) or the database (no 20261225000000 migration) is a step behind, or because main's
 * videos or facts file breaks the site's rules.
 */
export type Curiosities =
  | { state: 'ready'; videos: Video[]; facts: Curiosity[]; covers: string[] }
  | { state: 'off'; reason: 'function_update' | 'database_update' | 'main_invalid' };
/**
 * 关于's part of the setup: ready with main's profile and the avatar files in its folder, or off naming the steps still
 * to take (a migration, or the function's redeploy), or off because main's profile breaks the site's rules.
 */
export type AboutStep = 'curiosities' | 'about' | 'function';
export type About =
  | { state: 'ready'; profile: Profile; avatars: string[] }
  | { state: 'off'; reason: 'update'; steps: AboutStep[] }
  | { state: 'off'; reason: 'main_invalid' };
/** What status says of an article on main: its state and fields (never its text) and the ids of its files' contents. */
export type ArticleSummary = {
  slug: string; readable: boolean;
  zh: { oid: string | null; title?: string; description?: string; date?: string; updated?: string | null; category?: string; tags?: string[]; draft?: boolean } | null;
  en: { oid: string | null; title?: string; description?: string; draft?: boolean } | null;
};
/** 文章's part of the setup: ready with main's articles, their image folders and the tag names, or off naming the steps. */
export type ArticleStep = 'articles' | 'function';
export type Articles =
  | { state: 'ready'; list: ArticleSummary[]; tags: Record<string, TagName>; images: Record<string, string[]> }
  | { state: 'off'; reason: 'update'; steps: ArticleStep[] }
  | { state: 'off'; reason: 'main_invalid' };
export type Publish = {
  /** unknown and undo_unknown: the function could not tell whether its commit landed; settle finds out from main. */
  id: string; status: 'publishing' | 'unknown' | 'committed' | 'failed' | 'reverting' | 'undo_unknown' | 'reverted'; items: Change[];
  drafts: { id: string; revision: number }[]; base_sha: string | null; commit_sha: string | null; revert_sha: string | null;
  undo_base_sha: string | null; reason: string | null; rerun_at: string | null; created_at: string; updated_at: string;
};
export type Bypass = 'always' | 'pull_requests_only' | 'never' | 'unknown';
export type Setup =
  | { state: 'checking' }
  | { state: 'off'; reason: string; missing?: string[] }
  | { state: 'ready'; head: string; bypass: Bypass; goals: Goal[]; curiosities: Curiosities; about: About; articles: Articles };
export type Answer = { ok: true; [key: string]: unknown } | { ok: false; error: string; keys?: string[]; detail?: string; commit?: string };
export type SaveResult<T = Goal> = { ok: true; draft: Draft<T> } | { ok: false; conflict: boolean };
/** Messages between tabs. kind is missing from a tab of the Phase 2 console, which edits List100 only. */
type Message =
  | { type: 'saved'; tab: string; kind?: Kind; key: string; id: string; revision: number }
  | { type: 'changed'; tab: string }
  | { type: 'editing'; tab: string; kind?: Kind; key: string | null };
/** Whether a message from another tab is about this kind's item. */
export const about = (message: { kind?: Kind; key: string | null }, kind: Kind, key: string) => (message.kind ?? 'list100') === kind && message.key === key;

/** The same goal whatever the order of its keys (jsonb keeps its own order). */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined);
    return `{${entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
export const sameGoal = (a: unknown, b: unknown) => stable(a ?? null) === stable(b ?? null);

const draftColumns = 'id,kind,item_key,data,base,revision,created_at,updated_at,deleted_at';
const publishColumns = 'id,status,items,drafts,base_sha,commit_sha,revert_sha,undo_base_sha,reason,rerun_at,created_at,updated_at';
/** A record whose outcome main has to settle: unknown, or under way with no answer for three minutes. */
export const unsettled = (record: Publish) => record.status === 'unknown' || record.status === 'undo_unknown'
  || ((record.status === 'publishing' || record.status === 'reverting') && Date.now() - Date.parse(record.updated_at) > 3 * 60_000);
// PostgREST answers 404 for a table it does not know: the migration has not run.
const missingTable = (error: { code?: string } | null, status: number) =>
  !!error && (status === 404 || error.code === 'PGRST205' || error.code === '42P01' || error.code === 'PGRST202');
const thirtyDays = 30 * 24 * 60 * 60_000;
// Every request has a time limit, so nothing waits on one that never answers: a read or a save 30 seconds; the function
// a minute, and a publish, undo or rerun two and a half (as long as Supabase lets the function run). A publish or undo
// that runs out of time is followed as one whose answer was lost: its outcome is checked on main.
const limit = () => AbortSignal.timeout(30_000);
const functionLimit = (action: unknown) => (action === 'publish' || action === 'undo' || action === 'rerun' ? 150_000 : 60_000);

/** 没用的小玩意's part of a status answer: which update it waits for, or main's videos, facts and covers. */
function curiositiesOf(answer: Record<string, unknown>): Curiosities {
  if (typeof answer.version !== 'number' || answer.version < 3) return { state: 'off', reason: 'function_update' };
  if (typeof answer.database !== 'number' || answer.database < 3) return { state: 'off', reason: 'database_update' };
  if (!Array.isArray(answer.videos) || !Array.isArray(answer.facts)) return { state: 'off', reason: 'main_invalid' };
  return {
    state: 'ready', videos: answer.videos as Video[], facts: answer.facts as Curiosity[],
    covers: Array.isArray(answer.covers) ? answer.covers.filter((name): name is string => typeof name === 'string') : [],
  };
}

/**
 * 关于's part of a status answer. `database` is the database's version as the console read it itself, for a function too
 * old to say (null when it could not be read).
 */
function aboutOf(answer: Record<string, unknown>, database: number | null): About {
  const current = typeof answer.version === 'number' && answer.version >= 4;
  const has = current && typeof answer.database === 'number' ? answer.database : database;
  const steps: AboutStep[] = [
    ...(has !== null && has < 3 ? ['curiosities' as const] : []),
    ...(has !== null && has < 4 ? ['about' as const] : []),
    ...(current ? [] : ['function' as const]),
  ];
  if (steps.length) return { state: 'off', reason: 'update', steps };
  if (!answer.profile || !Array.isArray(answer.avatars)) return { state: 'off', reason: 'main_invalid' };
  return { state: 'ready', profile: answer.profile as Profile, avatars: answer.avatars.filter((name): name is string => typeof name === 'string') };
}

/** 文章's part of a status answer: which updates it waits for (version 5 of the function and the database), or main's articles. */
function articlesOf(answer: Record<string, unknown>, database: number | null): Articles {
  const current = typeof answer.version === 'number' && answer.version >= 5;
  // A function from Phase 3 on says the database's version itself; for an older one the console asked.
  const has = typeof answer.database === 'number' ? answer.database : database;
  const steps: ArticleStep[] = [...(has !== null && has < 5 ? ['articles' as const] : []), ...(current ? [] : ['function' as const])];
  if (steps.length) return { state: 'off', reason: 'update', steps };
  if (!Array.isArray(answer.articles) || !answer.tags || typeof answer.tags !== 'object') return { state: 'off', reason: 'main_invalid' };
  const images = answer.articleImages && typeof answer.articleImages === 'object' ? answer.articleImages as Record<string, string[]> : {};
  return { state: 'ready', list: answer.articles as ArticleSummary[], tags: answer.tags as Record<string, TagName>, images };
}

/**
 * Lets an editor's saves end with none to follow and drops the retry a failed one set, so that nothing writes again
 * what is about to be given up. True when something typed had not been saved.
 */
export async function quiesce(session: {
  dirty: boolean; again?: boolean; due?: boolean; saving: Promise<void> | null; timer?: ReturnType<typeof setTimeout>;
}) {
  clearTimeout(session.timer);
  let unsaved = session.dirty;
  do {
    session.dirty = false;
    session.again = false;
    session.due = false;
    await session.saving;
    unsaved ||= session.dirty;
  } while (session.saving);
  clearTimeout(session.timer);
  session.dirty = false;
  return unsaved;
}

export type Publishing = ReturnType<typeof startPublishing>;

export function startPublishing(ideasClient: IdeasClient) {
  // The Ideas client is typed for the ideas table only; the console's tables and function go through it untyped.
  const client = ideasClient as unknown as SupabaseClient;
  const tab = crypto.randomUUID();
  const listeners = new Set<() => void>();
  const messageListeners = new Set<(message: Message) => void>();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('console:publishing') : null;
  let setup: Setup = { state: 'checking' };
  let drafts: Draft[] = [];
  let publishes: Publish[] = [];
  let recordsRead = false;
  let stopped = false;
  let loading: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  // Counts this tab's own writes to the drafts. A read that overlapped one may hold a draft older than the one just
  // saved, so it is read again rather than put an older draft back on the screen.
  let writes = 0;

  const emit = () => { if (!stopped) listeners.forEach((listener) => listener()); };
  const post = (message: Message) => { try { channel?.postMessage(message); } catch {} };
  channel?.addEventListener('message', (event: MessageEvent<Message>) => {
    const message = event.data;
    if (stopped || !message || message.tab === tab) return;
    messageListeners.forEach((listener) => listener(message));
    if (message.type === 'changed') void reload();
    else if (message.type === 'saved') void readDrafts().then(emit);
  });

  /** The publish function's answer, or a failure code: function_unreachable when no answer came at all. */
  async function call(body: Record<string, unknown>): Promise<Answer> {
    try {
      const { data, error } = await client.functions.invoke('console-publish', { body, timeout: functionLimit(body.action) });
      if (!error) return data && typeof data === 'object' ? data as Answer : { ok: false, error: 'function_unreachable' };
      const response = (error as { context?: unknown }).context;
      if (response instanceof Response) {
        if (response.status === 404) return { ok: false, error: 'function_unreachable' };
        try {
          const answer = await response.json() as Answer;
          return answer && typeof answer === 'object' && 'ok' in answer ? answer : { ok: false, error: 'function_unreachable' };
        } catch {
          return { ok: false, error: 'function_unreachable' };
        }
      }
      return { ok: false, error: 'function_unreachable' };
    } catch {
      return { ok: false, error: 'function_unreachable' };
    }
  }

  async function readDrafts(): Promise<'ok' | 'missing' | 'failed'> {
    for (let attempt = 0; ; attempt += 1) {
      const before = writes;
      const { data, error, status } = await client.from('console_drafts').select(draftColumns).order('updated_at', { ascending: false }).abortSignal(limit());
      if (error) return missingTable(error, status) ? 'missing' : 'failed';
      if (writes === before) {
        drafts = (data ?? []) as Draft[];
        return 'ok';
      }
      if (attempt === 2) {
        // Still overlapping: keep, draft by draft, whichever revision is newer.
        const read = (data ?? []) as Draft[];
        drafts = read.map((row) => {
          const local = drafts.find((draft) => draft.id === row.id);
          return local && local.revision > row.revision ? local : row;
        });
        return 'ok';
      }
    }
  }
  async function readPublishes(): Promise<'ok' | 'missing' | 'failed'> {
    const { data, error, status } = await client.from('console_publishes').select(publishColumns).order('created_at', { ascending: false }).limit(30).abortSignal(limit());
    if (error) return missingTable(error, status) ? 'missing' : 'failed';
    publishes = (data ?? []) as Publish[];
    recordsRead = true;
    return 'ok';
  }
  /**
   * The database's version, asked directly: 3 with videos and facts, 4 with 关于, 2 without console_capabilities(); null
   * when it cannot be read. Only needed while the function is too old to say.
   */
  async function readDatabase(): Promise<number | null> {
    const { data, error, status } = await client.rpc('console_capabilities').abortSignal(limit());
    if (error) return missingTable(error, status) ? 2 : null;
    const version = (data as { version?: unknown } | null)?.version;
    return typeof version === 'number' ? version : 3;
  }
  async function readStatus(): Promise<Setup> {
    const answer = await call({ action: 'status' });
    if (answer.ok && answer.ready === true && Array.isArray(answer.list100) && typeof answer.head === 'string') {
      const bypass = answer.bypass;
      const database = typeof answer.version === 'number' && answer.version >= 4 ? null : await readDatabase();
      return {
        state: 'ready', head: answer.head, goals: answer.list100 as Goal[], curiosities: curiositiesOf(answer), about: aboutOf(answer, database),
        articles: articlesOf(answer, database),
        bypass: bypass === 'always' || bypass === 'never' || bypass === 'pull_requests_only' ? bypass : 'unknown',
      };
    }
    if (answer.ok) {
      const problem = String(answer.problem ?? 'unknown');
      return { state: 'off', reason: problem === 'not_set_up' ? 'migration' : problem, missing: Array.isArray(answer.missing) ? answer.missing as string[] : undefined };
    }
    const reason = answer.error === 'function_unreachable' ? 'function' : answer.error === 'session_expired' ? 'session' : answer.error === 'not_set_up' ? 'migration' : 'unknown';
    return { state: 'off', reason };
  }

  /**
   * Everything again: the drafts, the records and main's goals, read at once. Asked for while a reading is under way
   * (after a publish, say), it reads once more afterwards, since that reading may have begun too early.
   */
  function reload(): Promise<void> {
    if (loading) {
      queued ??= loading.then(() => {
        queued = null;
        return reload();
      });
      return queued;
    }
    loading = (async () => {
      const [draftsRead, publishesRead, status] = await Promise.all([readDrafts(), readPublishes(), readStatus()]);
      if (stopped) return;
      if (draftsRead === 'missing' || publishesRead === 'missing') setup = { state: 'off', reason: 'migration' };
      else if (draftsRead === 'failed' || publishesRead === 'failed') setup = status.state === 'ready' ? { state: 'off', reason: 'unknown' } : status;
      else setup = status;
      emit();
      if (setup.state === 'ready') void settle();
    })().finally(() => { loading = null; });
    return loading;
  }

  // A publish or undo whose outcome is unknown, or whose function stopped (no answer for three minutes), is settled
  // from main: the commit it made, found by its trailer, is recorded, or, once main's history shows none, the record
  // says nothing was committed. Nothing is committed by this. Every load does it, so a reload or another device ends
  // with the record, the drafts and the history matching main.
  let settling = false;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let settleRound = 0;
  let settleUntil = 0;
  async function settle() {
    if (settling) return;
    const due = publishes.filter(unsettled);
    if (!due.length) {
      settleRound = 0;
      settleUntil = 0;
      return;
    }
    settling = true;
    try {
      for (const record of due) await call({ action: 'settle', publishId: record.id });
      await Promise.all([readPublishes(), readDrafts()]);
      emit();
    } finally {
      settling = false;
    }
    // Still not known: main may not tell yet (a commit GitHub could still be making counts as missing only a couple of
    // minutes after it was asked for). Look again, more slowly each time, for twenty minutes at most.
    if (!stopped && publishes.some(unsettled)) {
      settleUntil ||= Date.now() + 20 * 60_000;
      if (Date.now() < settleUntil) {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => void settle(), [5000, 10_000, 20_000, 30_000][settleRound++] ?? 60_000);
      }
    }
  }

  async function save<T = Goal>(input: { id: string; kind?: Kind; key: string; data: T; base: T | null; revision: number | null }): Promise<SaveResult<T>> {
    writes += 1;
    const kind = input.kind ?? 'list100';
    const { data, error } = await client.rpc('save_console_draft', {
      p_id: input.id, p_kind: kind, p_key: input.key, p_data: input.data, p_base: input.base, p_revision: input.revision,
    }).abortSignal(limit());
    writes += 1;
    if (error) return { ok: false, conflict: error.code === '40001' };
    const draft = data as Draft<T>;
    drafts = [draft as unknown as Draft, ...drafts.filter((item) => item.id !== draft.id)];
    post({ type: 'saved', tab, kind, key: draft.item_key, id: draft.id, revision: draft.revision });
    emit();
    return { ok: true, draft };
  }

  // Drafts the console dropped on its own, as holding what main has, and could not: the editors say so.
  const stuck = new Set<string>();

  /** True once the draft is gone. */
  async function remove(id: string) {
    writes += 1;
    const { error } = await client.rpc('delete_console_draft', { p_id: id }).abortSignal(limit());
    writes += 1;
    // A delete that got no answer may still have happened: the drafts, read again, say whether the draft is there.
    const read = await readDrafts();
    if (error && (read !== 'ok' || drafts.some((draft) => draft.id === id && !draft.deleted_at))) return false;
    stuck.delete(id);
    post({ type: 'changed', tab });
    emit();
    return true;
  }

  /** Drops a draft that holds what main has. One that will not go is said (stuckOf), not left unseen. */
  async function tidyAway(id: string) {
    if (await remove(id)) return;
    stuck.add(id);
    emit();
  }

  /**
   * Gives up what one editor has of an item (放弃修改, 删除草稿). `id` is the editor's own draft, removed when a save of it
   * was ever `sent`, since one whose answer was lost or that was refused may be in the database all the same. ok false:
   * it is still there. Otherwise `left` is the item's draft that another tab or device saved, which this editor never
   * showed and so does not remove.
   */
  async function discard<T>(input: { id: string; sent: boolean; kind: Kind; key: string | null }): Promise<{ ok: false } | { ok: true; left: Draft<T> | null }> {
    if (input.sent && !(await remove(input.id))) return { ok: false };
    const left = drafts.find((draft) => !draft.deleted_at && draft.kind === input.kind && draft.item_key === input.key);
    return { ok: true, left: (left ?? null) as unknown as Draft<T> | null };
  }

  async function restore(id: string) {
    writes += 1;
    const { error } = await client.rpc('restore_console_draft', { p_id: id }).abortSignal(limit());
    await readDrafts();
    if (!error) post({ type: 'changed', tab });
    emit();
    return !error;
  }

  /** After a publish, undo or rerun: the records, the drafts and main's goals again, here and in other tabs. */
  async function settled(answer: Answer) {
    await reload();
    post({ type: 'changed', tab });
    return answer;
  }

  return {
    get setup() { return setup; },
    /** List100's drafts being worked on, newest first (what the Phase 2 console called drafts). */
    get drafts() { return drafts.filter((draft) => !draft.deleted_at && draft.kind === 'list100'); },
    /** List100's drafts deleted in the last 30 days, which can be brought back. */
    get deleted() { return drafts.filter((draft) => draft.kind === 'list100' && draft.deleted_at && Date.now() - Date.parse(draft.deleted_at) < thirtyDays); },
    /** One kind's drafts being worked on, newest first. */
    draftsOf<T>(kind: Kind) { return drafts.filter((draft) => !draft.deleted_at && draft.kind === kind) as unknown as Draft<T>[]; },
    /** One kind's drafts deleted in the last 30 days. */
    deletedOf<T>(kind: Kind) {
      return drafts.filter((draft) => draft.kind === kind && draft.deleted_at && Date.now() - Date.parse(draft.deleted_at) < thirtyDays) as unknown as Draft<T>[];
    },
    /** The client, for the covers the console uploads (console-covers.ts). */
    client,
    get publishes() { return publishes; },
    get recordsRead() { return recordsRead; },
    /** Some publish or undo is under way or its outcome is not known yet. */
    unresolved: () => publishes.some((record) => ['publishing', 'unknown', 'reverting', 'undo_unknown'].includes(record.status)),
    /** Has the function settle one record from main now, then reads the records and drafts again. */
    async settleOne(publishId: string) {
      const answer = await call({ action: 'settle', publishId });
      await Promise.all([readPublishes(), readDrafts()]);
      emit();
      return answer;
    },
    /** The commits the console made, publishes and undos, for the overview's check of main. */
    consoleCommits() {
      return new Set(publishes.flatMap((record) => [record.commit_sha, record.revert_sha]).filter((sha): sha is string => !!sha));
    },
    reload,
    /** One article as main has it, for editing: both files whole, its image folder's files and the tag names. */
    article: (slug: string) => call({ action: 'article', slug }),
    save,
    remove,
    tidyAway,
    discard,
    /** Whether a draft of these kinds that the console tried to drop by itself is still there. */
    stuckOf: (...kinds: Kind[]) => drafts.some((draft) => !draft.deleted_at && stuck.has(draft.id) && kinds.includes(draft.kind)),
    stuck: (id: string) => stuck.has(id),
    restore,
    publish: (publishId: string, selection: Draft[]) =>
      call({ action: 'publish', publishId, drafts: selection.map((draft) => ({ id: draft.id, revision: draft.revision })) }).then(settled),
    undo: (publishId: string) => call({ action: 'undo', publishId }).then(settled),
    rerun: (publishId: string, runId: number) => call({ action: 'rerun', publishId, runId }).then(settled),
    editing: (key: string | null, kind: Kind = 'list100') => post({ type: 'editing', tab, kind, key }),
    on(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onMessage(listener: (message: Message) => void) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
    stop() {
      stopped = true;
      clearTimeout(settleTimer);
      listeners.clear();
      messageListeners.clear();
      channel?.close();
    },
  };
}
