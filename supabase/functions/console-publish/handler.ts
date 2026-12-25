// The console's publish function (a Supabase Edge Function; index.ts serves it). For the signed-in owner only, it
// reads what is on main, publishes the owner's drafts as one commit by the console's GitHub App, takes a publish back,
// and runs a failed check again once. It acts on the database and on Storage as the owner, with the owner's own
// session and the project's publishable key, so row level security applies and no secret Supabase key is used. It
// writes only the data files in config.ts's allowlist and new covers and avatars under their rules, checks content
// with the site's own rules and every image from its bytes, and refuses an item changed on main since its draft was
// started. Answers and logs carry short codes only: no key, token, GitHub message or draft text.
import {
  allowedPaths as defaultAllowedPaths, articles as articleRule, avatars, branch, covers, kindPaths, postImages, recentSignIn, repository,
  siteOrigin, uploadBucket, version, type DataKind,
} from './config.ts';
import { applyDrafts, avatarChange, avatarFiles, commitMessage, hasTrailer, kinds, qualify, stable, undoChanges, type Change, type Draft } from './content.ts';
import {
  applyArticles, articleImages, articleKey, articlePaths, goalsAfter, libraryFrom, parseTags, siteProblems, summarize, tagsText, undoArticle,
  type ArticleChange, type ArticleDraft,
} from './articles.ts';
import { createGitHub, GitHubError, toBase64, type CommitFile, type GitHub, type GitHubCode, type GitHubStep } from './github.ts';
import { checkAvatar, checkCover, checkPostImage } from './images.ts';
import { checkCuriosities, checkLifeList, checkProfile, checkVideos, isPostSlug, type LifeItem, type Profile, type Video } from '../_shared/content-schema.ts';

export type HandlerOptions = {
  /** The function's environment: SUPABASE_URL and its publishable key, and the App's ID and private key. */
  env: (name: string) => string | undefined;
  /** Tests only: stand-ins for GitHub and Supabase, the page origins they serve from, a narrower allowlist. */
  fetch?: typeof fetch;
  githubApi?: string;
  origins?: readonly string[];
  allowedPaths?: readonly string[];
  now?: () => number;
  /** Tests only: how long an unanswered commit must be past before main's silence counts as nothing committed. */
  settleAfter?: number;
  log?: (entry: Record<string, string>) => void;
};

export type Code =
  | 'bad_request' | 'origin_refused' | 'too_large' | 'method_not_allowed'
  | 'not_signed_in' | 'session_expired' | 'not_owner'
  | 'not_set_up' | 'not_configured' | 'key_invalid' | 'app_refused' | 'not_installed' | 'not_permitted' | 'rule_refused'
  | 'github_unavailable' | 'github_refused' | 'supabase_unavailable' | 'record_failed'
  | 'drafts_changed' | 'conflict' | 'undo_conflict' | 'main_invalid' | 'main_busy' | 'no_changes'
  | 'busy' | 'in_progress' | 'not_committed' | 'already_rerun' | 'not_failed' | 'not_latest'
  | 'invalid_content' | 'path_not_allowed' | 'outcome_unknown' | 'reauth_required';

const statuses: Record<Code, number> = {
  bad_request: 400, origin_refused: 403, too_large: 413, method_not_allowed: 405,
  not_signed_in: 401, session_expired: 401, not_owner: 403,
  not_set_up: 503, not_configured: 503, key_invalid: 503, app_refused: 503, not_installed: 503, not_permitted: 403, rule_refused: 403,
  github_unavailable: 502, github_refused: 502, supabase_unavailable: 502, record_failed: 502,
  drafts_changed: 409, conflict: 409, undo_conflict: 409, main_invalid: 409, main_busy: 409, no_changes: 409,
  busy: 409, in_progress: 409, not_committed: 409, already_rerun: 409, not_failed: 409, not_latest: 409,
  invalid_content: 422, path_not_allowed: 422, outcome_unknown: 502, reauth_required: 403,
};

/** Why an action stopped: a code, the items it concerns, and for a commit that was made, its oid. */
class Stop extends Error {
  code: Code;
  keys: string[];
  detail?: string;
  commit?: string;
  /** Where GitHub refused, for the log only. */
  at?: GitHubStep;
  constructor(code: Code, keys: string[] = [], detail?: string) {
    super(code);
    this.code = code;
    this.keys = keys;
    this.detail = detail;
  }
}
/** The database refused with 40001: what that means depends on the call. */
class Refused extends Error {}
/** A commit request got no answer GitHub can be held to: the commit may be on main, after `base`. */
class Unanswered extends Error {
  base: string;
  constructor(base: string) {
    super('unanswered');
    this.base = base;
  }
}

const fromGitHub: Record<GitHubCode, Code> = {
  unavailable: 'github_unavailable', refused: 'github_refused', moved: 'main_busy', key_invalid: 'key_invalid',
  app_refused: 'app_refused', not_installed: 'not_installed', not_permitted: 'not_permitted', rule_refused: 'rule_refused',
};
const toStop = (error: unknown) => {
  if (error instanceof Stop) return error;
  if (!(error instanceof GitHubError)) return new Stop('supabase_unavailable');
  const stop = new Stop(fromGitHub[error.code]);
  stop.at = error.at;
  return stop;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const recordColumns = 'id,status,items,drafts,base_sha,commit_sha,revert_sha,undo_base_sha,reason,rerun_at,created_at,updated_at';
const maxBody = 16_384;
/** Where the site serves the cover folder's files: /images/videos/<name>. */
const coverPrefix = `/${covers.folder.replace(/^public\//, '')}/`;
const coverName = (path: string) => (path.startsWith(coverPrefix) ? path.slice(coverPrefix.length) : '');
/**
 * GitHub ends an API request after ten seconds, so a commit it was asked for is made within seconds or not at all. Main
 * not showing it two minutes after the record last changed is taken as known: the rest of the wait is margin for
 * GitHub's replicas and for clocks. Until then a commit not found is not known to be missing.
 */
const defaultSettleAfter = 2 * 60_000;

type PublishRecord = {
  id: string; status: string; items: unknown; drafts: unknown; base_sha: string | null; commit_sha: string | null;
  revert_sha: string | null; undo_base_sha: string | null; reason: string | null; rerun_at: string | null;
  created_at: string; updated_at: string; started?: boolean;
};
/** What an answer says about a publish: its state, never its content. */
const brief = (record: PublishRecord) => ({
  id: record.id, status: record.status, base_sha: record.base_sha, commit_sha: record.commit_sha, revert_sha: record.revert_sha,
  reason: record.reason, rerun_at: record.rerun_at, created_at: record.created_at, updated_at: record.updated_at,
});

/** The project's publishable key: the one Supabase gives every function, or the one the console sent. Never a secret one. */
function publishableKey(env: HandlerOptions['env'], request: Request) {
  try {
    const keys = JSON.parse(env('SUPABASE_PUBLISHABLE_KEYS') ?? 'null') as Record<string, unknown> | null;
    const key = keys && typeof keys === 'object' ? keys.default ?? Object.values(keys)[0] : undefined;
    if (typeof key === 'string' && key.startsWith('sb_publishable_')) return key;
  } catch {}
  const sent = request.headers.get('apikey');
  return sent && /^sb_publishable_[\w-]+$/.test(sent) ? sent : null;
}

function database(url: string, key: string, token: string, fetcher: typeof fetch) {
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetcher(`${url}${path}`, {
        method,
        headers: {
          apikey: key, authorization: `Bearer ${token}`, accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Stop('supabase_unavailable');
    }
    if (response.ok) {
      try {
        return (response.status === 204 ? null : await response.json()) as T;
      } catch {
        throw new Stop('supabase_unavailable');
      }
    }
    let code = '';
    try { code = String(((await response.json()) as { code?: unknown }).code ?? ''); } catch {}
    if (response.status === 401 || code === 'PGRST301' || code === 'PGRST303') throw new Stop('session_expired');
    if (code === '42501') throw new Stop('not_owner');
    if (code === 'PGRST202' || code === 'PGRST205' || code === '42883' || code === '42P01') throw new Stop('not_set_up');
    if (code === '40001') throw new Refused();
    if (code === '55P03') throw new Stop('busy');
    if (code.startsWith('22') || code === 'PGRST100') throw new Stop('bad_request');
    throw new Stop('supabase_unavailable');
  }
  return {
    rpc: <T>(name: string, args: Record<string, unknown>) => request<T>('POST', `/rest/v1/rpc/${name}`, args),
    select: <T>(path: string) => request<T>('GET', `/rest/v1/${path}`),
    /** An image waiting in the uploads bucket (covers/<name>, avatars/<name>), read as the owner may read it: its bytes, or null when it is not there. */
    async upload(path: string): Promise<Uint8Array | null> {
      let response: Response;
      try {
        response = await fetcher(`${url}/storage/v1/object/authenticated/${uploadBucket}/${path}`, {
          headers: { apikey: key, authorization: `Bearer ${token}` },
        });
      } catch {
        throw new Stop('supabase_unavailable');
      }
      if (response.status >= 500) throw new Stop('supabase_unavailable');
      if (!response.ok) return null;
      try {
        return new Uint8Array(await response.arrayBuffer());
      } catch {
        throw new Stop('supabase_unavailable');
      }
    },
    /** Puts an image back in the uploads bucket under its name, and makes sure it is there, byte for byte. */
    async keep(path: string, bytes: Uint8Array, type: string) {
      const kept = async () => {
        const there = await this.upload(path);
        return !!there && there.length === bytes.length && there.every((byte, index) => byte === bytes[index]);
      };
      if (await kept()) return;
      try {
        await fetcher(`${url}/storage/v1/object/${uploadBucket}/${path}`, {
          method: 'POST', headers: { apikey: key, authorization: `Bearer ${token}`, 'content-type': type }, body: bytes as unknown as BodyInit,
        });
      } catch {
        throw new Stop('supabase_unavailable');
      }
      // Whatever the answer, only the file read back counts.
      if (!(await kept())) throw new Stop('supabase_unavailable');
    },
    /** Removes images from the uploads bucket once they are on main; a failure leaves them there, unused. */
    async removeUploads(paths: string[]) {
      if (!paths.length) return;
      try {
        await fetcher(`${url}/storage/v1/object/${uploadBucket}`, {
          method: 'DELETE',
          headers: { apikey: key, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ prefixes: paths }),
        });
      } catch {}
    },
  };
}
type Database = ReturnType<typeof database>;

/**
 * A record update after a commit, tried three times, since the commit is already on main. If it still fails, the record
 * is left for settle, which finds the commit by its trailer: marked unknown when that can be written, or found after
 * three minutes when not.
 */
async function recordCommit(save: () => Promise<PublishRecord>, commit: string, markUnknown: () => Promise<unknown>) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await save();
    } catch (error) {
      if (attempt < 2 && error instanceof Stop && error.code === 'supabase_unavailable') continue;
      await markUnknown().catch(() => {});
      const stop = new Stop('record_failed');
      stop.commit = commit;
      throw stop;
    }
  }
}

/** The uploads a publish's changes put on main, by their place in the bucket: new covers, and a new avatar's files. */
function addedUploads(changes: Change[]) {
  const covered = changes
    .filter((change) => change.kind === 'video' && (change.after as Video).cover !== (change.before as Video | null)?.cover)
    .map((change) => coverName((change.after as Video).cover))
    .filter((name) => covers.name.test(name))
    .map((name) => `covers/${name}`);
  const avatared = changes
    .filter((change) => change.kind === 'profile' && change.before)
    .flatMap((change) => {
      const changed = avatarChange((change.before as Profile).avatar, (change.after as Profile).avatar);
      return 'files' in changed ? changed.files.map((name) => `avatars/${name}`) : [];
    });
  // An article's images on main now: the console names them by their hash, and the uploads are no longer needed.
  const articled = changes
    .filter((change) => (change.kind as string) === 'article' && change.after)
    .flatMap((change) => articleImages((change as unknown as ArticleChange).after).filter((name) => postImages.name.test(name)).map((name) => `posts/${change.key}/${name}`));
  return [...covered, ...avatared, ...articled];
}

/** When the session's owner signed in, from the token's authentication methods (amr); 0 when it does not say. */
export function signedInAt(token: string) {
  try {
    const part = token.split('.')[1] ?? '';
    const payload = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))) as { amr?: { timestamp?: unknown }[] };
    const times = (Array.isArray(payload.amr) ? payload.amr : []).map((entry) => Number(entry?.timestamp)).filter((value) => Number.isFinite(value) && value > 0);
    return times.length ? Math.max(...times) * 1000 : 0;
  } catch {
    return 0;
  }
}

export function createHandler(options: HandlerOptions) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const origins = options.origins ?? [siteOrigin];
  const paths = options.allowedPaths ?? defaultAllowedPaths;
  const settleAfter = options.settleAfter ?? defaultSettleAfter;
  const log = options.log ?? ((entry) => console.log(JSON.stringify(entry)));
  let github: GitHub | undefined;
  let githubFor = '';

  // The App's settings are read on every request, so a secret changed in Supabase takes effect without a redeploy.
  function gitHub() {
    const appId = options.env('CONSOLE_GITHUB_APP_ID')?.trim();
    const privateKey = options.env('CONSOLE_GITHUB_PRIVATE_KEY');
    if (!appId || !privateKey) return null;
    const settings = `${appId}\n${privateKey}`;
    if (!github || githubFor !== settings) {
      github = createGitHub({ api: options.githubApi ?? 'https://api.github.com', fetch: fetcher, appId, privateKey, repository, branch, now });
      githubFor = settings;
    }
    return github;
  }
  function missing() {
    return [
      ...(options.env('CONSOLE_GITHUB_APP_ID')?.trim() ? [] : ['app_id']),
      ...(options.env('CONSOLE_GITHUB_PRIVATE_KEY') ? [] : ['private_key']),
    ];
  }

  /**
   * 5 once the database has 20261227000000_console_articles.sql (articles and their images), 4 with
   * 20261226000000_console_about.sql (the profile and its avatars), 3 with 20261225000000_console_curiosities.sql
   * (videos, facts, uploads), else 2.
   */
  async function databaseVersion(db: Database) {
    try {
      const value = await db.rpc<{ version?: unknown }>('console_capabilities', {});
      return typeof value?.version === 'number' ? value.version : 3;
    } catch (error) {
      if (error instanceof Stop && error.code === 'not_set_up') return 2;
      throw error;
    }
  }

  /** Every article on main at a commit: both folders' files read whole, with the id of each file's contents. */
  async function readLibrary(gh: GitHub, token: string, head: string) {
    const listed = await gh.folders(token, head, [articleRule.zh, articleRule.en]);
    const zhFiles = (listed[articleRule.zh] ?? []).filter((file) => file.name.endsWith('.md'));
    const enFiles = (listed[articleRule.en] ?? []).filter((file) => file.name.endsWith('.md'));
    const texts = await gh.texts(token, [...zhFiles, ...enFiles].map((file) => file.oid));
    const read = (files: typeof zhFiles) => files.filter((file) => texts.has(file.oid)).map((file) => ({ name: file.name, text: texts.get(file.oid)! }));
    const library = libraryFrom(read(zhFiles), read(enFiles));
    const oids = new Map<string, { zh: string | null; en: string | null }>();
    for (const file of zhFiles) oids.set(file.name.slice(0, -3), { zh: file.oid, en: null });
    for (const file of enFiles) {
      const slug = file.name.slice(0, -3);
      oids.set(slug, { zh: oids.get(slug)?.zh ?? null, en: file.oid });
    }
    return { library, oids };
  }

  /**
   * main's head and every item on it, hidden ones included, as the site's rules read them; the covers in their folder
   * and the avatar files in theirs; every article's state and fields (its text comes with the article action) and the
   * English tag names; and this function's and the database's versions, so the console knows what it may edit.
   */
  async function status(db: Database): Promise<Record<string, unknown>> {
    const gh = gitHub();
    if (!gh) return { ok: true, configured: false, ready: false, problem: 'not_configured', missing: missing(), version };
    try {
      const token = await gh.token({ contents: 'read' });
      const main = await gh.readMain(token, [kindPaths.list100, kindPaths.video, kindPaths.fact, kindPaths.profile, articleRule.tags], [covers.folder, avatars.folder]);
      let goals;
      try {
        goals = checkLifeList(JSON.parse(main.files[kindPaths.list100] ?? 'null'));
      } catch {
        return { ok: true, configured: true, ready: false, problem: 'main_invalid', head: main.head, version };
      }
      const databaseIs = await databaseVersion(db);
      // A videos or facts file the rules refuse keeps 没用的小玩意 read-only; List100 goes on.
      let curiosities: Record<string, unknown>;
      try {
        curiosities = {
          videos: checkVideos(JSON.parse(main.files[kindPaths.video] ?? 'null')),
          facts: checkCuriosities(JSON.parse(main.files[kindPaths.fact] ?? 'null')),
        };
      } catch {
        curiosities = { curiositiesProblem: 'main_invalid' };
      }
      // A profile file the rules refuse keeps 关于 read-only; the rest goes on.
      let about: Record<string, unknown>;
      try {
        about = { profile: checkProfile(JSON.parse(main.files[kindPaths.profile] ?? 'null')) };
      } catch {
        about = { aboutProblem: 'main_invalid' };
      }
      // A tags.json the rules refuse keeps 文章 read-only; the rest goes on.
      let writing: Record<string, unknown>;
      const tags = parseTags(main.files[articleRule.tags]);
      if (!tags) writing = { articlesProblem: 'main_invalid' };
      else {
        const { library, oids } = await readLibrary(gh, token, main.head);
        writing = { articles: summarize(library, oids), tags, articleImages: await gh.subfolders(token, main.head, postImages.folder) };
      }
      return {
        ok: true, configured: true, ready: true, head: main.head, bypass: await gh.bypass(token), list100: goals,
        version, database: databaseIs,
        kinds: databaseIs >= 5 ? [...kinds, 'article'] : databaseIs >= 4 ? kinds : databaseIs >= 3 ? ['list100', 'video', 'fact'] : ['list100'],
        covers: [...(main.folders[covers.folder]?.keys() ?? [])], ...curiosities,
        avatars: [...(main.folders[avatars.folder]?.keys() ?? [])].filter((name) => name.startsWith('avatar')).sort(), ...about,
        ...writing,
      };
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      // The answer says ok, so the step that failed is logged here.
      log({ action: 'status', outcome: fromGitHub[error.code], ...error.at });
      return { ok: true, configured: true, ready: false, problem: fromGitHub[error.code], version };
    }
  }

  /** One article as main has it, for editing: both files whole, its image folder's files, the English tag names. */
  async function articleOnMain(gh: GitHub, slug: string) {
    if (!isPostSlug(slug)) throw new Stop('bad_request');
    const token = await gh.token({ contents: 'read' });
    const paths = articlePaths(slug);
    const main = await gh.readMain(token, [paths.zh, paths.en, articleRule.tags], [paths.folder]);
    const tags = parseTags(main.files[articleRule.tags]);
    if (!tags) throw new Stop('main_invalid');
    // A file GraphQL could not give whole is read from its blob.
    const listed = await gh.folders(token, main.head, [articleRule.zh, articleRule.en]);
    const ids = [listed[articleRule.zh]?.find((file) => file.name === `${slug}.md`)?.oid, listed[articleRule.en]?.find((file) => file.name === `${slug}.md`)?.oid];
    const texts = await gh.texts(token, ids.filter((oid): oid is string => !!oid));
    return {
      ok: true, head: main.head, tags,
      article: { slug, zh: ids[0] ? texts.get(ids[0]) ?? null : null, en: ids[1] ? texts.get(ids[1]) ?? null : null },
      images: [...(main.folders[paths.folder]?.keys() ?? [])].sort(),
    };
  }

  /**
   * Whether this publish's or undo's commit is on main after `base`, the main its last attempt started from: found (by
   * its trailer), absent (base reached without it) or unsure (base not within 500 commits). Without a base no attempt
   * was made, so none can have committed.
   */
  async function findCommit(gh: GitHub, token: string, kind: 'publish' | 'undo', id: string, base: string | null):
    Promise<{ state: 'found'; oid: string } | { state: 'absent' } | { state: 'unsure' }> {
    if (!base) return { state: 'absent' };
    let after: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const { nodes, next } = await gh.history(token, after);
      for (const node of nodes) {
        if (hasTrailer(node.message, kind, id)) return { state: 'found', oid: node.oid };
        if (node.oid === base) return { state: 'absent' };
      }
      if (!next) break;
      after = next;
    }
    return { state: 'unsure' };
  }

  /** Records a commit found on main for this record, and takes the covers it published out of the uploads. */
  async function recordFound(db: Database, record: { id: string; items?: unknown }, kind: 'publish' | 'undo', oid: string) {
    const markUnknown = () => db.rpc('mark_console_unknown', { p_id: record.id });
    const saved = await recordCommit(() => (kind === 'publish'
      ? db.rpc<PublishRecord>('finish_console_publish', { p_id: record.id, p_commit_sha: oid })
      : db.rpc<PublishRecord>('revert_console_publish', { p_id: record.id, p_revert_sha: oid })), oid, markUnknown);
    if (kind === 'publish') await db.removeUploads(addedUploads(Array.isArray(saved.items) ? saved.items as Change[] : []));
    return saved;
  }

  /**
   * After a commit request that got no answer: look on main. Found, the record says committed (or reverted). Not found
   * is not known yet, since GitHub may still be making the commit: the record says unknown, and settle decides once the
   * wait above is over. Only a commit found answers the request with a result.
   */
  async function afterUnanswered(db: Database, gh: GitHub, token: string, kind: 'publish' | 'undo', id: string, base: string): Promise<[number, Record<string, unknown>]> {
    let found: Awaited<ReturnType<typeof findCommit>>;
    try {
      found = await findCommit(gh, token, kind, id, base);
    } catch {
      found = { state: 'unsure' };
    }
    if (found.state === 'found') return [200, { ok: true, publish: brief(await recordFound(db, { id }, kind, found.oid)) }];
    await db.rpc('mark_console_unknown', { p_id: id }).catch(() => {});
    throw new Stop('outcome_unknown');
  }

  /**
   * A publish or undo whose outcome is unknown, or that was left unfinished for three minutes (its function stopped),
   * settled from main: the commit it made, found by its trailer after the main its last attempt started from, is
   * recorded; main's history without it says it made none, once that is known (an unknown record left alone for the
   * wait above, or a stalled one); otherwise the record stays as it is (a stalled one becomes unknown).
   */
  async function settleRecord(db: Database, gh: GitHub, record: PublishRecord): Promise<PublishRecord> {
    const unknown = record.status === 'unknown' || record.status === 'undo_unknown';
    const stalled = (record.status === 'publishing' || record.status === 'reverting') && now() - Date.parse(record.updated_at) > 3 * 60_000;
    if (!unknown && !stalled) return record;
    const undoing = record.status === 'reverting' || record.status === 'undo_unknown';
    const token = await gh.token({ contents: 'read' });
    const found = await findCommit(gh, token, undoing ? 'undo' : 'publish', record.id, undoing ? record.undo_base_sha : record.base_sha);
    if (found.state === 'found') return await recordFound(db, record, undoing ? 'undo' : 'publish', found.oid);
    if (found.state === 'absent' && (stalled || now() - Date.parse(record.updated_at) >= settleAfter)) {
      const reason = unknown ? 'unanswered' : 'stopped';
      return undoing
        ? await db.rpc<PublishRecord>('cancel_console_undo', { p_id: record.id, p_reason: reason })
        : await db.rpc<PublishRecord>('fail_console_publish', { p_id: record.id, p_reason: reason });
    }
    return stalled ? await db.rpc<PublishRecord>('mark_console_unknown', { p_id: record.id }) : record;
  }

  /**
   * Before a publish or undo starts again: one whose outcome is unknown is settled first, since a new attempt while
   * GitHub could still be making the last one's commit could commit the same changes twice. Still unknown, it answers
   * outcome_unknown; settled, it carries on from what main said.
   */
  async function settleFirst(db: Database, gh: GitHub, id: string, status: 'unknown' | 'undo_unknown') {
    const [existing] = await db.select<PublishRecord[]>(`console_publishes?select=${recordColumns}&id=eq.${id}`);
    if (existing?.status !== status) return existing ?? null;
    let settled: PublishRecord;
    try {
      settled = await settleRecord(db, gh, existing);
    } catch (error) {
      if (error instanceof GitHubError) throw new Stop('outcome_unknown');
      throw error;
    }
    if (settled.status === status) throw new Stop('outcome_unknown');
    return settled;
  }

  /** The covers a publish adds: each new cover path not on main yet, read from the uploads and checked from its bytes. */
  async function coverFiles(db: Database, changes: Change[], folder: Map<string, number> | null) {
    const files: CommitFile[] = [];
    for (const change of changes) {
      if (change.kind !== 'video') continue;
      const cover = (change.after as Video).cover;
      if (cover === (change.before as Video | null)?.cover) continue;
      const name = coverName(cover);
      // A cover already on main is used again as it is (one an undo left there, say).
      if (name && folder?.has(name)) continue;
      const key = qualify('video', change.key);
      if (!covers.name.test(name) || !name.startsWith(`${change.key}-`)) throw new Stop('invalid_content', [key], 'cover_path');
      if (files.some((file) => file.path.endsWith(`/${name}`))) continue;
      const bytes = await db.upload(`covers/${name}`);
      if (!bytes) throw new Stop('invalid_content', [key], 'cover_missing');
      const problem = await checkCover(name, bytes);
      if (problem) throw new Stop('invalid_content', [key], problem);
      files.push({ path: `${covers.folder}/${name}`, base64: toBase64(bytes) });
    }
    return files;
  }

  /**
   * The avatar a profile change adds: when the avatar changes, a whole new set (avatarChange in content.ts), each of its
   * files used as it is when main has it already (one an undo left there, say), else read from the uploads and checked
   * from its bytes. A file already in the avatars' folder is never written again, so nothing there is ever replaced.
   */
  async function avatarFilesToAdd(db: Database, changes: Change[], folder: Map<string, number> | undefined) {
    const files: CommitFile[] = [];
    for (const change of changes) {
      if (change.kind !== 'profile' || !change.before) continue;
      const key = qualify('profile', change.key);
      const changed = avatarChange((change.before as Profile).avatar, (change.after as Profile).avatar);
      if ('problem' in changed) throw new Stop('invalid_content', [key], changed.problem);
      for (const name of changed.files) {
        if (folder?.has(name)) continue;
        const bytes = await db.upload(`avatars/${name}`);
        if (!bytes) throw new Stop('invalid_content', [key], 'avatar_missing');
        const problem = await checkAvatar(name, bytes);
        if (problem) throw new Stop('invalid_content', [key], problem);
        files.push({ path: `${avatars.folder}/${name}`, base64: toBase64(bytes) });
      }
    }
    return files;
  }

  /** The images an article publish adds: each one main lacks, read from the uploads and checked from its bytes. */
  async function postImageFiles(db: Database, uploads: { slug: string; name: string }[]) {
    const files: CommitFile[] = [];
    for (const { slug, name } of uploads) {
      const key = articleKey(slug);
      if (!postImages.name.test(name)) throw new Stop('invalid_content', [key], 'image_path');
      const bytes = await db.upload(`posts/${slug}/${name}`);
      if (!bytes) throw new Stop('invalid_content', [key], 'image_missing');
      const problem = await checkPostImage(name, bytes);
      if (problem) throw new Stop('invalid_content', [key], problem);
      files.push({ path: `${articlePaths(slug).folder}/${name}`, base64: toBase64(bytes) });
    }
    return files;
  }

  async function publishDrafts(db: Database, gh: GitHub, record: PublishRecord, wanted: { id: string; revision: number }[], signedIn: number) {
    const id = record.id;
    const rows = await db.select<Draft[]>(
      `console_drafts?select=id,kind,item_key,data,base,revision&deleted_at=is.null&id=in.(${wanted.map((draft) => draft.id).join(',')})`,
    );
    // The checklist the owner confirmed showed these revisions; a draft saved since (in another tab) is reviewed again.
    const changed = wanted.filter((draft) => !rows.some((row) => row.id === draft.id && row.revision === draft.revision));
    if (changed.length) {
      throw new Stop('drafts_changed', changed.flatMap((draft) => rows.filter((row) => row.id === draft.id).map((row) => qualify(row.kind, row.item_key))));
    }
    const dataRows = rows.filter((row) => row.kind !== 'article');
    const articleRows = rows.filter((row) => row.kind === 'article') as ArticleDraft[];
    if (dataRows.some((row) => !(row.kind in kindPaths))) throw new Stop('invalid_content');
    // An article is written only at its own address, which must be one.
    if (articleRows.some((row) => !isPostSlug(row.item_key))) throw new Stop('path_not_allowed');
    const files = [...new Set([...dataRows.map((row) => kindPaths[row.kind as DataKind]), ...(articleRows.length ? [articleRule.tags] : [])])];
    if (files.some((path) => !paths.includes(path))) throw new Stop('path_not_allowed');
    const reads = [...new Set([...files, ...(articleRows.length || dataRows.some((row) => row.kind === 'list100') ? [kindPaths.list100, articleRule.tags] : [])])];
    const folders = [
      ...(rows.some((row) => row.kind === 'video') ? [covers.folder] : []),
      ...(rows.some((row) => row.kind === 'profile') ? [avatars.folder] : []),
      ...articleRows.map((row) => articlePaths(row.item_key).folder),
    ];
    const token = await gh.token({ contents: 'write' });
    // Started again (after a known failure or a stop): the last attempt's commit may be on main all the same.
    if (record.base_sha) {
      const found = await findCommit(gh, token, 'publish', id, record.base_sha);
      if (found.state === 'found') return { commit: found.oid, token };
      if (found.state === 'unsure') throw new Unanswered(record.base_sha);
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const main = await gh.readMain(token, reads, folders);
      const applied = applyDrafts(main.files, dataRows);
      if (!applied.ok) throw new Stop(applied.error, applied.keys, applied.detail);
      // Articles: applied to main's, and the whole site checked as the build would check it.
      let articleChanges: ArticleChange[] = [];
      let articleUnchanged: ArticleDraft[] = [];
      const commitFiles: CommitFile[] = [...applied.files];
      const deletions: string[] = [];
      let uploads: { slug: string; name: string }[] = [];
      const needsSite = articleRows.length > 0 || applied.posts.length > 0;
      if (needsSite) {
        const mainTags = parseTags(main.files[articleRule.tags]);
        if (!mainTags) throw new Stop('main_invalid');
        const { library } = await readLibrary(gh, token, main.head);
        const folderFiles = Object.fromEntries(Object.entries(main.folders).map(([path, entries]) => [path, [...entries.keys()].map((name) => ({ name }))]));
        const done = applyArticles(library, articleRows, folderFiles, mainTags);
        if (!done.ok) throw new Stop(done.error, done.keys, done.detail);
        articleChanges = done.changes;
        articleUnchanged = done.unchanged;
        if (done.deletes && now() - signedIn > recentSignIn) throw new Stop('reauth_required', done.changes.filter((change) => change.change === 'delete').map((change) => articleKey(change.key)));
        const goalChanges = applied.changes.filter((change) => change.kind === 'list100');
        const refusal = siteProblems({
          library, changes: articleChanges, names: done.tags ?? mainTags, folders: folderFiles,
          goals: goalsAfter(main.files[kindPaths.list100], goalChanges.map((change) => change.after as LifeItem)),
          changedGoals: new Set(goalChanges.map((change) => change.key)),
        });
        if (refusal) throw new Stop(refusal.error, refusal.keys, refusal.detail);
        commitFiles.push(...done.files);
        if (done.tags) commitFiles.push({ path: articleRule.tags, text: tagsText(done.tags) });
        deletions.push(...done.deletions);
        uploads = done.uploads;
      }
      const allChanges = [...applied.changes, ...(articleChanges as unknown as Change[])];
      if (!allChanges.length) {
        throw new Stop('no_changes', [...applied.unchanged, ...articleUnchanged].map((draft) => qualify(draft.kind, draft.item_key)));
      }
      const added = [
        ...await coverFiles(db, applied.changes, main.folders[covers.folder] ?? null),
        ...await avatarFilesToAdd(db, applied.changes, main.folders[avatars.folder]),
        ...await postImageFiles(db, uploads),
      ];
      await db.rpc('stage_console_publish', { p_id: id, p_base_sha: main.head, p_items: allChanges });
      try {
        const commit = await gh.commit(token, {
          expectedHead: main.head, ...commitMessage('publish', id, allChanges), files: [...commitFiles, ...added], deletions,
        });
        return { commit, token };
      } catch (error) {
        // main moved between reading and committing: read it again, and check the items again against it.
        if (error instanceof GitHubError && error.code === 'moved') continue;
        // Any other answer is GitHub refusing: nothing was committed.
        if (error instanceof GitHubError && error.code !== 'unavailable') throw error;
        throw Object.assign(new Unanswered(main.head), { token });
      }
    }
    throw new Stop('main_busy');
  }

  /**
   * An undone new article leaves main with its pictures, while the draft it comes back as still shows them: before the
   * commit that removes them, they go back into the uploads, where a publish reads them. A picture the article shows
   * that no upload can stand for (added by hand, not named as the console names them) keeps the undo from happening.
   */
  async function keepImages(db: Database, gh: GitHub, token: string, head: string, change: ArticleChange) {
    const path = articlePaths(change.key).folder;
    const shown = new Set(articleImages(change.after));
    for (const file of (await gh.folders(token, head, [path]))[path] ?? []) {
      const bytes = postImages.name.test(file.name) ? await gh.blob(token, file.oid) : null;
      if (bytes && !(await checkPostImage(file.name, bytes))) {
        await db.keep(`posts/${change.key}/${file.name}`, bytes, postImages.types[file.name.slice(file.name.lastIndexOf('.') + 1) as keyof typeof postImages.types]);
      } else if (shown.has(file.name)) throw new Stop('undo_conflict', [articleKey(change.key)], 'image_kept');
    }
  }

  async function undoPublish(db: Database, gh: GitHub, record: PublishRecord, changes: Change[]) {
    const id = record.id;
    const dataChanges = changes.filter((change) => (change.kind as string) !== 'article');
    const articleChanges = changes.filter((change) => (change.kind as string) === 'article') as unknown as ArticleChange[];
    if (articleChanges.some((change) => !isPostSlug(change.key))) throw new Stop('path_not_allowed');
    const files = [...new Set(dataChanges.map((change) => kindPaths[change.kind as DataKind]))];
    if (files.some((path) => !paths.includes(path))) throw new Stop('path_not_allowed');
    const goalsChange = dataChanges.some((change) => change.kind === 'list100');
    const reads = [...new Set([...files, ...(articleChanges.length || goalsChange ? [kindPaths.list100, articleRule.tags] : [])])];
    const folders = [
      ...(dataChanges.some((change) => change.kind === 'video') ? [covers.folder] : []),
      ...(dataChanges.some((change) => change.kind === 'profile') ? [avatars.folder] : []),
      ...articleChanges.map((change) => articlePaths(change.key).folder),
    ];
    const token = await gh.token({ contents: 'write' });
    if (record.undo_base_sha) {
      const found = await findCommit(gh, token, 'undo', id, record.undo_base_sha);
      if (found.state === 'found') return { commit: found.oid, token };
      if (found.state === 'unsure') throw new Unanswered(record.undo_base_sha);
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const main = await gh.readMain(token, reads, folders);
      const undone = undoChanges(main.files, dataChanges);
      if (!undone.ok) throw new Stop(undone.error, undone.keys);
      // A video goes back to its cover before, which the console never removes; a person could have.
      const gone = dataChanges.filter((change) => change.kind === 'video' && change.before
        && !main.folders[covers.folder]?.has(coverName((change.before as Video).cover)));
      if (gone.length) throw new Stop('undo_conflict', gone.map((change) => qualify('video', change.key)), 'cover_missing');
      // The same for the avatar the profile goes back to, every file of it, when the publish changed the avatar.
      const lost = dataChanges.filter((change) => change.kind === 'profile' && change.before
        && stable((change.before as Profile).avatar) !== stable((change.after as Profile).avatar)
        && avatarFiles((change.before as Profile).avatar).some((name) => !main.folders[avatars.folder]?.has(name)));
      if (lost.length) throw new Stop('undo_conflict', lost.map((change) => qualify('profile', change.key)), 'avatar_missing');
      const commitFiles: CommitFile[] = [...undone.files];
      const deletions: string[] = [];
      if (articleChanges.length || undone.posts.length) {
        const mainTags = parseTags(main.files[articleRule.tags]);
        if (!mainTags) throw new Stop('main_invalid');
        const { library } = await readLibrary(gh, token, main.head);
        const folderFiles = Object.fromEntries(Object.entries(main.folders).map(([path, entries]) => [path, [...entries.keys()].map((name) => ({ name }))]));
        const restored: ArticleChange[] = [];
        for (const change of articleChanges) {
          const folder = folderFiles[articlePaths(change.key).folder] ?? [];
          const result = undoArticle(change, library.get(change.key) ?? null, folder);
          if (!result.ok) throw new Stop(result.error, result.keys, result.detail);
          if (!change.before) await keepImages(db, gh, token, main.head, change);
          commitFiles.push(...result.files);
          deletions.push(...result.deletions);
          if (result.restoreImages && record.base_sha) {
            // The images the delete took away, byte for byte, from the commit before the publish.
            const before = (await gh.folders(token, record.base_sha, [articlePaths(change.key).folder]))[articlePaths(change.key).folder] ?? [];
            for (const file of before) commitFiles.push({ path: `${articlePaths(change.key).folder}/${file.name}`, base64: toBase64(await gh.blob(token, file.oid)) });
            folderFiles[articlePaths(change.key).folder] = before.map((file) => ({ name: file.name }));
          } else if (!change.before) folderFiles[articlePaths(change.key).folder] = [];
          // The undo as a change: from what main has to what the article was.
          restored.push({ kind: 'article', key: change.key, change: change.change, before: library.get(change.key) ?? null, after: change.before ? { ...change.before } : null });
        }
        const goalChanges = dataChanges.filter((change) => change.kind === 'list100');
        const refusal = siteProblems({
          library, changes: restored, names: mainTags, folders: folderFiles, undo: true,
          goals: goalsAfter(main.files[kindPaths.list100], goalChanges.map((change) => change.before as LifeItem | null).filter((goal): goal is LifeItem => !!goal)),
          changedGoals: new Set(goalChanges.map((change) => change.key)),
        });
        if (refusal) throw new Stop(refusal.error, refusal.keys, refusal.detail);
      }
      await db.rpc('stage_console_undo', { p_id: id, p_base_sha: main.head });
      try {
        const commit = await gh.commit(token, { expectedHead: main.head, ...commitMessage('undo', id, changes), files: commitFiles, deletions });
        return { commit, token };
      } catch (error) {
        if (error instanceof GitHubError && error.code === 'moved') continue;
        if (error instanceof GitHubError && error.code !== 'unavailable') throw error;
        throw Object.assign(new Unanswered(main.head), { token });
      }
    }
    throw new Stop('main_busy');
  }

  async function act(action: string, body: Record<string, unknown>, db: Database, signedIn: number): Promise<[number, Record<string, unknown>]> {
    if (action === 'status') return [200, await status(db)];
    if (action === 'article') {
      const gh = gitHub();
      if (!gh) throw new Stop('not_configured');
      if (typeof body.slug !== 'string') throw new Stop('bad_request');
      try {
        return [200, await articleOnMain(gh, body.slug)];
      } catch (error) {
        throw toStop(error);
      }
    }
    const id = body.publishId;
    if (typeof id !== 'string' || !uuid.test(id)) throw new Stop('bad_request');
    const gh = gitHub();
    if (!gh) throw new Stop('not_configured');

    if (action === 'publish') {
      const wanted = body.drafts;
      if (!Array.isArray(wanted) || !wanted.length || wanted.length > 100
        || !wanted.every((draft) => draft && typeof draft === 'object' && typeof draft.id === 'string' && uuid.test(draft.id)
          && Number.isInteger(draft.revision) && draft.revision > 0)
        || new Set(wanted.map((draft) => draft.id)).size !== wanted.length) throw new Stop('bad_request');
      const drafts = (wanted as { id: string; revision: number }[]).map((draft) => ({ id: draft.id, revision: draft.revision }));
      const earlier = await settleFirst(db, gh, id, 'unknown');
      if (earlier?.status === 'committed') return [200, { ok: true, repeated: true, publish: brief(earlier) }];
      const record = await db.rpc<PublishRecord>('begin_console_publish', { p_id: id, p_drafts: drafts });
      // The same request again (a double click, a retry after a lost answer) never commits a second time.
      if (!record.started) {
        if (record.status === 'publishing') throw new Stop('in_progress');
        return [200, { ok: true, repeated: true, publish: brief(record) }];
      }
      try {
        const { commit } = await publishDrafts(db, gh, record, drafts, signedIn);
        return [200, { ok: true, publish: brief(await recordFound(db, record, 'publish', commit)) }];
      } catch (error) {
        if (error instanceof Unanswered) return await afterUnanswered(db, gh, (error as Unanswered & { token?: string }).token ?? await gh.token({ contents: 'read' }), 'publish', id, error.base);
        const stop = toStop(error);
        if (stop.code !== 'record_failed') await db.rpc('fail_console_publish', { p_id: id, p_reason: stop.code }).catch(() => {});
        throw stop;
      }
    }

    if (action === 'undo') {
      const earlier = await settleFirst(db, gh, id, 'undo_unknown');
      if (earlier?.status === 'reverted') return [200, { ok: true, repeated: true, publish: brief(earlier) }];
      let record: PublishRecord;
      try {
        record = await db.rpc<PublishRecord>('begin_console_undo', { p_id: id });
      } catch (error) {
        throw error instanceof Refused ? new Stop('not_committed') : error;
      }
      if (!record.started) {
        if (record.status === 'reverting') throw new Stop('in_progress');
        return [200, { ok: true, repeated: true, publish: brief(record) }];
      }
      try {
        const changes = Array.isArray(record.items) ? record.items as Change[] : [];
        // An article's change may have no after (a deletion); every other change has one.
        if (!changes.length || !changes.every((change) => change && typeof change.key === 'string'
          && (kinds.includes(change.kind as DataKind) ? change.after && typeof change.after === 'object' : (change.kind as string) === 'article'))) {
          throw new Stop('main_invalid');
        }
        const { commit } = await undoPublish(db, gh, record, changes);
        return [200, { ok: true, publish: brief(await recordFound(db, record, 'undo', commit)) }];
      } catch (error) {
        if (error instanceof Unanswered) return await afterUnanswered(db, gh, (error as Unanswered & { token?: string }).token ?? await gh.token({ contents: 'read' }), 'undo', id, error.base);
        const stop = toStop(error);
        if (stop.code !== 'record_failed') await db.rpc('cancel_console_undo', { p_id: id, p_reason: stop.code }).catch(() => {});
        throw stop;
      }
    }

    // Never commits anything itself: see settleRecord.
    if (action === 'settle') {
      const [record] = await db.select<PublishRecord[]>(`console_publishes?select=${recordColumns}&id=eq.${id}`);
      if (!record) throw new Stop('not_committed');
      return [200, { ok: true, publish: brief(await settleRecord(db, gh, record)) }];
    }

    if (action === 'rerun') {
      const runId = body.runId;
      if (typeof runId !== 'number' || !Number.isSafeInteger(runId) || runId < 1) throw new Stop('bad_request');
      const [record] = await db.select<PublishRecord[]>(`console_publishes?select=id,status,commit_sha,rerun_at&id=eq.${id}`);
      if (!record || record.status !== 'committed' || !record.commit_sha) throw new Stop('not_committed');
      if (record.rerun_at) throw new Stop('already_rerun');
      const token = await gh.token({ actions: 'write', contents: 'read' });
      const run = await gh.run(token, runId);
      if (run.headSha !== record.commit_sha) throw new Stop('bad_request');
      if (run.status !== 'completed' || !['failure', 'timed_out', 'startup_failure'].includes(run.conclusion ?? '')) throw new Stop('not_failed');
      // A run of an older commit would put an older version of the site back up.
      if ((await gh.readMain(token, [])).head !== record.commit_sha) throw new Stop('not_latest');
      try {
        await db.rpc('set_console_rerun', { p_id: id, p_taken: true });
      } catch (error) {
        throw error instanceof Refused ? new Stop('already_rerun') : error;
      }
      try {
        await gh.rerunFailedJobs(token, runId);
      } catch (error) {
        // GitHub did not start it: the one chance is given back.
        await db.rpc('set_console_rerun', { p_id: id, p_taken: false }).catch(() => {});
        throw error;
      }
      return [200, { ok: true }];
    }
    throw new Stop('bad_request');
  }

  return async function handle(request: Request): Promise<Response> {
    const origin = request.headers.get('origin');
    const allowed = origin !== null && origins.includes(origin);
    const cors: Record<string, string> = allowed ? { 'access-control-allow-origin': origin, vary: 'Origin' } : { vary: 'Origin' };
    if (request.method === 'OPTIONS') {
      if (!allowed) return new Response(null, { status: 403, headers: cors });
      return new Response(null, {
        status: 204,
        headers: {
          ...cors, 'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info', 'access-control-max-age': '600',
        },
      });
    }
    let action = 'unknown';
    const reply = (status: number, body: Record<string, unknown>, at?: GitHubStep) => {
      log({ action, outcome: body.ok ? 'ok' : String(body.error), ...at });
      return new Response(JSON.stringify(body), {
        status, headers: { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    };
    const refuse = (stop: Stop) => reply(statuses[stop.code], {
      ok: false, error: stop.code,
      ...(stop.keys.length ? { keys: [...new Set(stop.keys)] } : {}),
      ...(stop.detail ? { detail: stop.detail } : {}),
      ...(stop.commit ? { commit: stop.commit } : {}),
    }, stop.at);
    try {
      if (!allowed) throw new Stop('origin_refused');
      if (request.method !== 'POST') throw new Stop('method_not_allowed');
      const text = await request.text();
      if (text.length > maxBody) throw new Stop('too_large');
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new Stop('bad_request');
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Stop('bad_request');
      if (typeof body.action === 'string' && ['status', 'article', 'publish', 'undo', 'settle', 'rerun'].includes(body.action)) action = body.action;
      else throw new Stop('bad_request');

      const token = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
      if (!token) throw new Stop('not_signed_in');
      const url = options.env('SUPABASE_URL');
      const key = publishableKey(options.env, request);
      if (!url || !key) throw new Stop('not_configured');
      // The session must be a live one (an expired or revoked one is refused here), and the owner's.
      let user: Response;
      try {
        user = await fetcher(`${url}/auth/v1/user`, { headers: { apikey: key, authorization: `Bearer ${token}` } });
      } catch {
        throw new Stop('supabase_unavailable');
      }
      if (user.status >= 400 && user.status < 500) throw new Stop('session_expired');
      if (!user.ok) throw new Stop('supabase_unavailable');
      const db = database(url, key, token, fetcher);
      let owner: boolean;
      try {
        owner = (await db.rpc<boolean>('is_site_owner', {})) === true;
      } catch (error) {
        // Before the console's migration has run, the Ideas owner check tells the owner what is missing.
        if (!(error instanceof Stop && error.code === 'not_set_up')) throw error;
        if ((await db.rpc<boolean>('is_ideas_owner', {})) !== true) throw new Stop('not_owner');
        if (action === 'status') return reply(200, { ok: true, configured: !!gitHub(), ready: false, problem: 'not_set_up', version });
        throw error;
      }
      if (!owner) throw new Stop('not_owner');
      const [status, answer] = await act(action, body, db, signedInAt(token));
      return reply(status, answer);
    } catch (error) {
      return refuse(toStop(error));
    }
  };
}
