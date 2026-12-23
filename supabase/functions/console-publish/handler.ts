// The console's publish function (a Supabase Edge Function; index.ts serves it). For the signed-in owner only, it
// reads what is on main, publishes the owner's drafts as one commit by the console's GitHub App, takes a publish back,
// and runs a failed check again once. It acts on the database as the owner, with the owner's own session and the
// project's publishable key, so row level security applies and no secret Supabase key is used. It writes only the
// files in config.ts's allowlist, checks content with the site's own rules, and refuses a goal changed on main since
// its draft was started. Answers and logs carry short codes only: no key, token, GitHub message or draft text.
import { allowedPaths as defaultAllowedPaths, branch, kindPaths, repository, siteOrigin, type Kind } from './config.ts';
import { applyList100, commitMessage, hasTrailer, isPublishedArticle, undoList100, type Change, type Draft } from './content.ts';
import { createGitHub, GitHubError, type GitHub, type GitHubCode } from './github.ts';
import { checkLifeList } from '../_shared/content-schema.ts';

export type HandlerOptions = {
  /** The function's environment: SUPABASE_URL and its publishable key, and the App's ID and private key. */
  env: (name: string) => string | undefined;
  /** Tests only: stand-ins for GitHub and Supabase, the page origins they serve from, a narrower allowlist. */
  fetch?: typeof fetch;
  githubApi?: string;
  origins?: readonly string[];
  allowedPaths?: readonly string[];
  now?: () => number;
  log?: (entry: Record<string, string>) => void;
};

export type Code =
  | 'bad_request' | 'origin_refused' | 'too_large' | 'method_not_allowed'
  | 'not_signed_in' | 'session_expired' | 'not_owner'
  | 'not_set_up' | 'not_configured' | 'key_invalid' | 'app_refused' | 'not_installed' | 'not_permitted' | 'rule_refused'
  | 'github_unavailable' | 'github_refused' | 'supabase_unavailable' | 'record_failed'
  | 'drafts_changed' | 'conflict' | 'undo_conflict' | 'main_invalid' | 'main_busy' | 'no_changes'
  | 'busy' | 'in_progress' | 'not_committed' | 'already_rerun' | 'not_failed' | 'not_latest'
  | 'invalid_content' | 'path_not_allowed' | 'outcome_unknown';

const statuses: Record<Code, number> = {
  bad_request: 400, origin_refused: 403, too_large: 413, method_not_allowed: 405,
  not_signed_in: 401, session_expired: 401, not_owner: 403,
  not_set_up: 503, not_configured: 503, key_invalid: 503, app_refused: 503, not_installed: 503, not_permitted: 403, rule_refused: 403,
  github_unavailable: 502, github_refused: 502, supabase_unavailable: 502, record_failed: 502,
  drafts_changed: 409, conflict: 409, undo_conflict: 409, main_invalid: 409, main_busy: 409, no_changes: 409,
  busy: 409, in_progress: 409, not_committed: 409, already_rerun: 409, not_failed: 409, not_latest: 409,
  invalid_content: 422, path_not_allowed: 422, outcome_unknown: 502,
};

/** Why an action stopped: a code, the goals it concerns, and for a commit that was made, its oid. */
class Stop extends Error {
  code: Code;
  keys: string[];
  detail?: string;
  commit?: string;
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
const toStop = (error: unknown) =>
  error instanceof Stop ? error : error instanceof GitHubError ? new Stop(fromGitHub[error.code]) : new Stop('supabase_unavailable');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const recordColumns = 'id,status,items,drafts,base_sha,commit_sha,revert_sha,undo_base_sha,reason,rerun_at,created_at,updated_at';
const maxBody = 16_384;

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

export function createHandler(options: HandlerOptions) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const origins = options.origins ?? [siteOrigin];
  const paths = options.allowedPaths ?? defaultAllowedPaths;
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

  /** main's head and every goal on it, hidden ones included, as the site's rules read them. */
  async function status(): Promise<Record<string, unknown>> {
    const gh = gitHub();
    if (!gh) return { ok: true, configured: false, ready: false, problem: 'not_configured', missing: missing() };
    try {
      const token = await gh.token({ contents: 'read' });
      const main = await gh.readMain(token, [kindPaths.list100]);
      let goals;
      try {
        goals = checkLifeList(JSON.parse(main.files[kindPaths.list100] ?? 'null'));
      } catch {
        return { ok: true, configured: true, ready: false, problem: 'main_invalid', head: main.head };
      }
      return { ok: true, configured: true, ready: true, head: main.head, bypass: await gh.bypass(token), list100: goals };
    } catch (error) {
      if (error instanceof GitHubError) return { ok: true, configured: true, ready: false, problem: fromGitHub[error.code] };
      throw error;
    }
  }

  /**
   * Whether this publish's or undo's commit is on main after `base`, the main its last attempt started from: found (by
   * its trailer), absent (base reached without it, so no commit was made) or unsure (base not within 500 commits).
   * Without a base no attempt was made, so none can have committed.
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

  /**
   * After a commit request that got no answer: look on main. Found, the record says committed (or reverted); absent,
   * it says nothing was committed, which is then known; unsure, or main unreadable, it says unknown, and the console
   * settles it later. Only the first two answer the request with a result.
   */
  async function afterUnanswered(db: Database, gh: GitHub, token: string, kind: 'publish' | 'undo', id: string, base: string): Promise<[number, Record<string, unknown>]> {
    let found: Awaited<ReturnType<typeof findCommit>>;
    try {
      found = await findCommit(gh, token, kind, id, base);
    } catch {
      found = { state: 'unsure' };
    }
    const markUnknown = () => db.rpc('mark_console_unknown', { p_id: id });
    if (found.state === 'found') {
      const oid = found.oid;
      const saved = await recordCommit(() => (kind === 'publish'
        ? db.rpc<PublishRecord>('finish_console_publish', { p_id: id, p_commit_sha: oid })
        : db.rpc<PublishRecord>('revert_console_publish', { p_id: id, p_revert_sha: oid })), oid, markUnknown);
      return [200, { ok: true, publish: brief(saved) }];
    }
    if (found.state === 'absent') {
      await db.rpc(kind === 'publish' ? 'fail_console_publish' : 'cancel_console_undo', { p_id: id, p_reason: 'github_unavailable' }).catch(() => {});
      throw new Stop('github_unavailable');
    }
    await markUnknown().catch(() => {});
    throw new Stop('outcome_unknown');
  }

  async function publishDrafts(db: Database, gh: GitHub, record: PublishRecord, wanted: { id: string; revision: number }[]) {
    const id = record.id;
    const rows = await db.select<Draft[]>(
      `console_drafts?select=id,kind,item_key,data,base,revision&deleted_at=is.null&id=in.(${wanted.map((draft) => draft.id).join(',')})`,
    );
    // The checklist the owner confirmed showed these revisions; a draft saved since (in another tab) is reviewed again.
    const changed = wanted.filter((draft) => !rows.some((row) => row.id === draft.id && row.revision === draft.revision));
    if (changed.length) {
      throw new Stop('drafts_changed', changed.flatMap((draft) => rows.filter((row) => row.id === draft.id).map((row) => row.item_key)));
    }
    if (rows.some((row) => !(row.kind in kindPaths))) throw new Stop('invalid_content');
    const files = [...new Set(rows.map((row) => kindPaths[row.kind as Kind]))];
    if (files.some((path) => !paths.includes(path))) throw new Stop('path_not_allowed');
    const token = await gh.token({ contents: 'write' });
    // Started again (after a lost answer, an unknown outcome or a stop): the last attempt's commit may be on main.
    if (record.base_sha) {
      const found = await findCommit(gh, token, 'publish', id, record.base_sha);
      if (found.state === 'found') return { commit: found.oid, token };
      if (found.state === 'unsure') throw new Unanswered(record.base_sha);
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const main = await gh.readMain(token, files);
      const applied = applyList100(main.files[kindPaths.list100], rows);
      if (!applied.ok) throw new Stop(applied.error, applied.keys, applied.detail);
      if (!applied.changes.length) throw new Stop('no_changes', applied.unchanged.map((draft) => draft.item_key));
      await checkArticles(gh, token, main.head, applied.posts);
      await db.rpc('stage_console_publish', { p_id: id, p_base_sha: main.head, p_items: applied.changes });
      try {
        const commit = await gh.commit(token, {
          expectedHead: main.head, ...commitMessage('publish', id, applied.changes),
          files: [{ path: kindPaths.list100, text: applied.text }],
        });
        return { commit, token };
      } catch (error) {
        // main moved between reading and committing: read it again, and check the goals again against it.
        if (error instanceof GitHubError && error.code === 'moved') continue;
        // Any other answer is GitHub refusing: nothing was committed.
        if (error instanceof GitHubError && error.code !== 'unavailable') throw error;
        throw Object.assign(new Unanswered(main.head), { token });
      }
    }
    throw new Stop('main_busy');
  }

  /** A goal may link only an article that is published on main. */
  async function checkArticles(gh: GitHub, token: string, head: string, posts: { key: string; slug: string }[]) {
    if (!posts.length) return;
    const files = await gh.readFiles(token, head, posts.map((post) => `src/content/blog/${post.slug}.md`));
    const unpublished = posts.filter((post) => !isPublishedArticle(files[`src/content/blog/${post.slug}.md`] ?? null));
    if (unpublished.length) throw new Stop('invalid_content', unpublished.map((post) => post.key), 'post');
  }

  async function undoPublish(db: Database, gh: GitHub, record: PublishRecord, changes: Change[]) {
    const id = record.id;
    if (!paths.includes(kindPaths.list100)) throw new Stop('path_not_allowed');
    const token = await gh.token({ contents: 'write' });
    if (record.undo_base_sha) {
      const found = await findCommit(gh, token, 'undo', id, record.undo_base_sha);
      if (found.state === 'found') return { commit: found.oid, token };
      if (found.state === 'unsure') throw new Unanswered(record.undo_base_sha);
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const main = await gh.readMain(token, [kindPaths.list100]);
      const undone = undoList100(main.files[kindPaths.list100], changes);
      if (!undone.ok) throw new Stop(undone.error, undone.keys);
      await checkArticles(gh, token, main.head, undone.posts);
      await db.rpc('stage_console_undo', { p_id: id, p_base_sha: main.head });
      try {
        const commit = await gh.commit(token, {
          expectedHead: main.head, ...commitMessage('undo', id, changes),
          files: [{ path: kindPaths.list100, text: undone.text }],
        });
        return { commit, token };
      } catch (error) {
        if (error instanceof GitHubError && error.code === 'moved') continue;
        if (error instanceof GitHubError && error.code !== 'unavailable') throw error;
        throw Object.assign(new Unanswered(main.head), { token });
      }
    }
    throw new Stop('main_busy');
  }

  async function act(action: string, body: Record<string, unknown>, db: Database): Promise<[number, Record<string, unknown>]> {
    if (action === 'status') return [200, await status()];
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
      const record = await db.rpc<PublishRecord>('begin_console_publish', { p_id: id, p_drafts: drafts });
      // The same request again (a double click, a retry after a lost answer) never commits a second time.
      if (!record.started) {
        if (record.status === 'publishing') throw new Stop('in_progress');
        return [200, { ok: true, repeated: true, publish: brief(record) }];
      }
      try {
        const { commit } = await publishDrafts(db, gh, record, drafts);
        const saved = await recordCommit(() => db.rpc<PublishRecord>('finish_console_publish', { p_id: id, p_commit_sha: commit }), commit,
          () => db.rpc('mark_console_unknown', { p_id: id }));
        return [200, { ok: true, publish: brief(saved) }];
      } catch (error) {
        if (error instanceof Unanswered) return await afterUnanswered(db, gh, (error as Unanswered & { token?: string }).token ?? await gh.token({ contents: 'read' }), 'publish', id, error.base);
        const stop = toStop(error);
        if (stop.code !== 'record_failed') await db.rpc('fail_console_publish', { p_id: id, p_reason: stop.code }).catch(() => {});
        throw stop;
      }
    }

    if (action === 'undo') {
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
        if (!changes.length || !changes.every((change) => change && change.kind === 'list100' && typeof change.key === 'string' && change.after && typeof change.after === 'object')) {
          throw new Stop('main_invalid');
        }
        const { commit } = await undoPublish(db, gh, record, changes);
        const saved = await recordCommit(() => db.rpc<PublishRecord>('revert_console_publish', { p_id: id, p_revert_sha: commit }), commit,
          () => db.rpc('mark_console_unknown', { p_id: id }));
        return [200, { ok: true, publish: brief(saved) }];
      } catch (error) {
        if (error instanceof Unanswered) return await afterUnanswered(db, gh, (error as Unanswered & { token?: string }).token ?? await gh.token({ contents: 'read' }), 'undo', id, error.base);
        const stop = toStop(error);
        if (stop.code !== 'record_failed') await db.rpc('cancel_console_undo', { p_id: id, p_reason: stop.code }).catch(() => {});
        throw stop;
      }
    }

    // A publish or undo whose outcome is unknown, or that was left unfinished for three minutes (its function stopped):
    // record the commit it made, found on main by its trailer after the main its last attempt started from, or that it
    // made none once main's history shows that. It never commits anything itself; while main cannot tell, it stays as
    // it is (a stalled one becomes unknown).
    if (action === 'settle') {
      const [record] = await db.select<PublishRecord[]>(`console_publishes?select=${recordColumns}&id=eq.${id}`);
      if (!record) throw new Stop('not_committed');
      const unknown = record.status === 'unknown' || record.status === 'undo_unknown';
      const stalled = (record.status === 'publishing' || record.status === 'reverting') && now() - Date.parse(record.updated_at) > 3 * 60_000;
      if (!unknown && !stalled) return [200, { ok: true, publish: brief(record) }];
      const undoing = record.status === 'reverting' || record.status === 'undo_unknown';
      const token = await gh.token({ contents: 'read' });
      const found = await findCommit(gh, token, undoing ? 'undo' : 'publish', id, undoing ? record.undo_base_sha : record.base_sha);
      let saved: PublishRecord;
      if (found.state === 'found') {
        saved = undoing
          ? await db.rpc<PublishRecord>('revert_console_publish', { p_id: id, p_revert_sha: found.oid })
          : await db.rpc<PublishRecord>('finish_console_publish', { p_id: id, p_commit_sha: found.oid });
      } else if (found.state === 'absent') {
        const reason = unknown ? 'unanswered' : 'stopped';
        saved = undoing
          ? await db.rpc<PublishRecord>('cancel_console_undo', { p_id: id, p_reason: reason })
          : await db.rpc<PublishRecord>('fail_console_publish', { p_id: id, p_reason: reason });
      } else {
        saved = stalled ? await db.rpc<PublishRecord>('mark_console_unknown', { p_id: id }) : record;
      }
      return [200, { ok: true, publish: brief(saved) }];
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
    const reply = (status: number, body: Record<string, unknown>) => {
      log({ action, outcome: body.ok ? 'ok' : String(body.error) });
      return new Response(JSON.stringify(body), {
        status, headers: { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    };
    const refuse = (stop: Stop) => reply(statuses[stop.code], {
      ok: false, error: stop.code,
      ...(stop.keys.length ? { keys: [...new Set(stop.keys)] } : {}),
      ...(stop.detail ? { detail: stop.detail } : {}),
      ...(stop.commit ? { commit: stop.commit } : {}),
    });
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
      if (typeof body.action === 'string' && ['status', 'publish', 'undo', 'settle', 'rerun'].includes(body.action)) action = body.action;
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
        if (action === 'status') return reply(200, { ok: true, configured: !!gitHub(), ready: false, problem: 'not_set_up' });
        throw error;
      }
      if (!owner) throw new Stop('not_owner');
      const [status, answer] = await act(action, body, db);
      return reply(status, answer);
    } catch (error) {
      return refuse(toStop(error));
    }
  };
}
