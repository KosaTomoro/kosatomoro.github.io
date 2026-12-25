// Stand-ins for the services behind the console's publishing, shared by tests/console-publish.test.mjs (the publish
// function in Node) and scripts/test-browser.mjs (the console in Chrome). Neither contacts a real service.
//
// The database mirrors supabase/migrations/20261224000000_console_publishing.sql, 20261225000000_console_curiosities.sql,
// 20261226000000_console_about.sql and 20261227000000_console_articles.sql, as far as its phase says (phase: 2 has only
// the first, 3 the first two, 4 three, 5 all four): the drafts with their revisions and the publish records, with the
// same answers and error codes, and the private uploads bucket as Storage serves it (the owner only; WebP and JPEG of
// 500 KB at most, GIF too from phase 5, named as the policies say: covers/ from phase 3, avatars/ from phase 4,
// posts/<slug>/ from phase 5). The SQL itself is checked on Postgres by
// scripts/check-console-permissions.sql; this copy only lets the function and the console be driven without one.
//
// GitHub plays the parts the function uses: the App's installation and its tokens (checking the JWT against the App's
// public key, the repository and the permissions), main as a chain of commits with their files, GraphQL reads and
// createCommitOnBranch with expectedHeadOid, the rulesets' bypass answer, and a run's failed jobs run again.
import { createHash, createVerify } from 'node:crypto';

/** A value whatever the order of its keys, as jsonb compares. */
export function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const clone = (value) => structuredClone(value);
const minutes = (count) => count * 60_000;

const draftKeys = { list100: /^(100|[1-9][0-9]?)$/, video: /^[A-Za-z0-9_-]{11}$/, fact: /^[1-9][0-9]{0,8}$/, profile: /^profile$/, article: /^(?!(?:category|page)$)[a-z][a-z0-9-]{0,59}$/ };
const uploadName = /^covers\/[A-Za-z0-9_-]{11}-[0-9a-f]{12}\.(webp|jpg)$/;
const avatarUploadName = /^avatars\/avatar-[0-9a-f]{12}\.(webp|jpg)$/;
const postUploadName = /^posts\/(?!(?:category|page)\/)[a-z][a-z0-9-]{0,59}\/[0-9a-f]{12}\.(webp|jpg|gif)$/;

export function createConsoleDatabase({ now = () => Date.now(), phase = 5 } = {}) {
  const drafts = [];
  const publishes = [];
  /** The uploads bucket: object name → { bytes, type }. */
  const uploads = new Map();
  // The phase can change during a test, as the owner runs the second migration.
  const settings = { phase };
  const kindsNow = () => (settings.phase >= 5 ? ['list100', 'video', 'fact', 'profile', 'article'] : settings.phase >= 4 ? ['list100', 'video', 'fact', 'profile']
    : settings.phase >= 3 ? ['list100', 'video', 'fact'] : ['list100']);
  const iso = () => new Date(now()).toISOString();
  const age = (time) => now() - Date.parse(time);
  const ok = (body) => ({ status: 200, body: clone(body) });
  const fail = (code, message, status = 400) => ({ status, body: { code, message, details: null, hint: null } });
  const active = (draft) => !draft.deleted_at;
  const busyElsewhere = (id) => publishes.some((record) => record.id !== id && ['publishing', 'reverting'].includes(record.status) && age(record.updated_at) < minutes(3));
  const with_ = (record, started) => ({ ...clone(record), started });

  const calls = {
    save_console_draft({ p_id, p_kind, p_key, p_data, p_base, p_revision }) {
      if (!kindsNow().includes(p_kind) || !draftKeys[p_kind].test(p_key)) return fail('23514', 'new row violates check constraint');
      // An article's draft may hold its two files whole; anything else stays small.
      if (Buffer.byteLength(JSON.stringify(p_data ?? null)) > (p_kind === 'article' ? 1_048_576 : 16_384)) return fail('23514', 'new row violates check constraint');
      let saved;
      if (p_revision === null || p_revision === undefined) {
        if (!drafts.some((draft) => draft.id === p_id) && !drafts.some((draft) => active(draft) && draft.kind === p_kind && draft.item_key === p_key)) {
          saved = { id: p_id, kind: p_kind, item_key: p_key, data: clone(p_data), base: p_base ?? null, revision: 1, created_at: iso(), updated_at: iso(), deleted_at: null };
          drafts.push(saved);
        }
      } else {
        saved = drafts.find((draft) => draft.id === p_id && draft.revision === p_revision && active(draft));
        if (saved) Object.assign(saved, { data: clone(p_data), revision: saved.revision + 1, updated_at: iso() });
      }
      // A repeated request can succeed after the first response was lost.
      saved ??= drafts.find((draft) => draft.id === p_id && active(draft) && draft.revision === (p_revision ?? 0) + 1 && stable(draft.data) === stable(p_data));
      return saved ? ok(saved) : fail('40001', 'The draft changed elsewhere', 409);
    },
    delete_console_draft({ p_id }) {
      for (let index = drafts.length - 1; index >= 0; index -= 1) {
        if (drafts[index].deleted_at && age(drafts[index].deleted_at) > minutes(30 * 24 * 60)) drafts.splice(index, 1);
      }
      const draft = drafts.find((item) => item.id === p_id && active(item));
      if (draft) Object.assign(draft, { deleted_at: iso(), updated_at: iso() });
      return { status: 204, body: null };
    },
    restore_console_draft({ p_id }) {
      const draft = drafts.find((item) => item.id === p_id && item.deleted_at && age(item.deleted_at) < minutes(30 * 24 * 60));
      if (!draft || drafts.some((other) => active(other) && other.kind === draft.kind && other.item_key === draft.item_key)) {
        return fail('40001', 'The draft cannot be restored', 409);
      }
      Object.assign(draft, { deleted_at: null, revision: draft.revision + 1, updated_at: iso() });
      return ok(draft);
    },
    begin_console_publish({ p_id, p_drafts }) {
      if (!Array.isArray(p_drafts)) return fail('22023', 'The drafts must be a list');
      const found = publishes.find((record) => record.id === p_id);
      if (found && !(['failed', 'unknown'].includes(found.status) || (found.status === 'publishing' && age(found.updated_at) >= minutes(3)))) return ok(with_(found, false));
      if (busyElsewhere(p_id)) return fail('55P03', 'Another publish is under way', 500);
      if (found) {
        Object.assign(found, { status: 'publishing', reason: null, drafts: clone(p_drafts), updated_at: iso() });
        return ok(with_(found, true));
      }
      const record = {
        id: p_id, status: 'publishing', items: [], drafts: clone(p_drafts), base_sha: null, commit_sha: null, revert_sha: null,
        undo_base_sha: null, reason: null, rerun_at: null, created_at: iso(), updated_at: iso(),
      };
      publishes.push(record);
      return ok(with_(record, true));
    },
    stage_console_publish({ p_id, p_base_sha, p_items }) {
      const record = publishes.find((item) => item.id === p_id && item.status === 'publishing');
      if (!record) return fail('40001', 'No publish under way with this id', 409);
      Object.assign(record, { base_sha: p_base_sha, items: clone(p_items), updated_at: iso() });
      return ok(record);
    },
    finish_console_publish({ p_id, p_commit_sha }) {
      const record = publishes.find((item) => item.id === p_id && ['publishing', 'unknown'].includes(item.status));
      if (!record) return fail('40001', 'No publish under way with this id', 409);
      Object.assign(record, { status: 'committed', commit_sha: p_commit_sha, reason: null, updated_at: iso() });
      for (const published of record.drafts) {
        const index = drafts.findIndex((draft) => draft.id === published.id && draft.revision === published.revision && active(draft));
        if (index >= 0) drafts.splice(index, 1);
      }
      for (const item of record.items) {
        for (const draft of drafts) {
          if (active(draft) && draft.kind === item.kind && draft.item_key === item.key) Object.assign(draft, { base: clone(item.after ?? null), updated_at: iso() });
        }
      }
      return ok(record);
    },
    fail_console_publish({ p_id, p_reason }) {
      const record = publishes.find((item) => item.id === p_id && ['publishing', 'unknown'].includes(item.status));
      if (!record) return fail('40001', 'No publish under way with this id', 409);
      Object.assign(record, { status: 'failed', reason: p_reason, updated_at: iso() });
      return ok(record);
    },
    mark_console_unknown({ p_id }) {
      const record = publishes.find((item) => item.id === p_id && ['publishing', 'reverting'].includes(item.status));
      if (!record) return fail('40001', 'No publish or undo under way with this id', 409);
      Object.assign(record, { status: record.status === 'publishing' ? 'unknown' : 'undo_unknown', updated_at: iso() });
      return ok(record);
    },
    begin_console_undo({ p_id }) {
      const record = publishes.find((item) => item.id === p_id);
      if (!record) return fail('40001', 'No publish with this id', 409);
      if (record.status === 'reverted' || (record.status === 'reverting' && age(record.updated_at) < minutes(3))) return ok(with_(record, false));
      if (!['committed', 'reverting', 'undo_unknown'].includes(record.status)) return fail('40001', 'Only a committed publish can be undone', 409);
      if (busyElsewhere(p_id)) return fail('55P03', 'Another publish is under way', 500);
      Object.assign(record, { status: 'reverting', reason: null, updated_at: iso() });
      return ok(with_(record, true));
    },
    stage_console_undo({ p_id, p_base_sha }) {
      const record = publishes.find((item) => item.id === p_id && item.status === 'reverting');
      if (!record) return fail('40001', 'No undo under way with this id', 409);
      Object.assign(record, { undo_base_sha: p_base_sha, updated_at: iso() });
      return ok(record);
    },
    revert_console_publish({ p_id, p_revert_sha }) {
      const record = publishes.find((item) => item.id === p_id && ['reverting', 'undo_unknown'].includes(item.status));
      if (!record) return fail('40001', 'No undo under way with this id', 409);
      Object.assign(record, { status: 'reverted', revert_sha: p_revert_sha, reason: null, updated_at: iso() });
      for (const item of record.items) {
        if (!item.after || typeof item.after !== 'object') continue;
        if (drafts.some((draft) => active(draft) && draft.kind === item.kind && draft.item_key === item.key)) continue;
        drafts.push({
          id: crypto.randomUUID(), kind: item.kind, item_key: item.key, data: clone(item.after), base: clone(item.before ?? null),
          revision: 1, created_at: iso(), updated_at: iso(), deleted_at: null,
        });
      }
      return ok(record);
    },
    cancel_console_undo({ p_id, p_reason }) {
      const record = publishes.find((item) => item.id === p_id && ['reverting', 'undo_unknown'].includes(item.status));
      if (!record) return fail('40001', 'No undo under way with this id', 409);
      Object.assign(record, { status: 'committed', reason: p_reason, updated_at: iso() });
      return ok(record);
    },
    set_console_rerun({ p_id, p_taken }) {
      const record = publishes.find((item) => item.id === p_id);
      if (p_taken) {
        if (!record || record.status !== 'committed' || record.rerun_at) return fail('40001', 'This publish was already run again', 409);
        Object.assign(record, { rerun_at: iso(), updated_at: iso() });
      } else if (record) Object.assign(record, { rerun_at: null, updated_at: iso() });
      return ok(record ?? null);
    },
  };

  calls.console_capabilities = () => ok({ version: settings.phase >= 5 ? 5 : settings.phase >= 4 ? 4 : 3, kinds: kindsNow(), uploads: 'console-uploads' });

  /** PostgREST's answer to a call of one of the console's functions, or null for another name. */
  function rpc(name, args) {
    if (name === 'console_capabilities' && settings.phase < 3) return null;
    return Object.hasOwn(calls, name) ? calls[name](args ?? {}) : null;
  }

  /**
   * Storage's answer for the uploads bucket, as its HTTP API gives it: an upload (POST, the bytes as the body), a
   * download (GET, by /object/ or /object/authenticated/), a listing of a folder (POST /object/list/, with its prefix)
   * and a removal (DELETE with prefixes). Only the owner reaches anything; for anyone else an object is not there, as
   * row level security makes it. An upload's created_at is the database's clock, or `created` when a test sets it.
   */
  function storage(method, path, { owner, body, type } = {}) {
    const error = (status, code, message) => ({ status, body: { statusCode: String(status), error: code, message } });
    if (path === '/storage/v1/object/list/console-uploads' && method === 'POST') {
      if (settings.phase < 3) return error(404, 'Bucket not found', 'Bucket not found');
      const options = body instanceof Uint8Array ? JSON.parse(Buffer.from(body).toString('utf8') || '{}') : body;
      const folder = `${String(options?.prefix ?? '').replace(/\/$/, '')}/`;
      const files = owner ? [...uploads].filter(([name]) => name.startsWith(folder) && !name.slice(folder.length).includes('/')) : [];
      // A folder below shows as an entry of its own without an id, as Storage lists it.
      const below = owner ? [...new Set([...uploads.keys()].filter((name) => name.startsWith(folder) && name.slice(folder.length).includes('/')).map((name) => name.slice(folder.length).split('/')[0]))] : [];
      return {
        status: 200,
        body: [
          ...below.map((name) => ({ name, id: null, created_at: null, updated_at: null, metadata: null })),
          ...files.map(([name, file]) => ({
            name: name.slice(folder.length), id: file.id, created_at: file.created, updated_at: file.created,
            metadata: { size: file.bytes.length, mimetype: file.type },
          })),
        ],
      };
    }
    const match = path.match(/^\/storage\/v1\/object\/(?:authenticated\/)?console-uploads(?:\/(.*))?$/);
    if (!match) return error(400, 'invalid_request', 'Unexpected storage request');
    if (settings.phase < 3) return error(404, 'Bucket not found', 'Bucket not found');
    const name = match[1] ? decodeURIComponent(match[1]) : '';
    if (method === 'DELETE' && !name) {
      const removed = [];
      for (const prefix of body?.prefixes ?? []) if (owner && uploads.delete(prefix)) removed.push({ name: prefix });
      return { status: 200, body: removed };
    }
    if (method === 'GET') {
      const found = owner ? uploads.get(name) : undefined;
      return found ? { status: 200, bytes: Buffer.from(found.bytes), type: found.type } : error(400, 'not_found', 'Object not found');
    }
    if (method === 'POST') {
      if (!owner || !(uploadName.test(name) || (settings.phase >= 4 && avatarUploadName.test(name)) || (settings.phase >= 5 && postUploadName.test(name)))) {
        return error(403, 'Unauthorized', 'new row violates row-level security policy');
      }
      if (!['image/webp', 'image/jpeg', ...(settings.phase >= 5 ? ['image/gif'] : [])].includes(type)) return error(415, 'invalid_mime_type', `mime type ${type} is not supported`);
      if (body.length > 512000) return error(413, 'Payload too large', 'The object exceeded the maximum allowed size');
      // Storage answers a name taken already with a 400 whose body says 409.
      if (uploads.has(name)) return { status: 400, body: { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' } };
      uploads.set(name, { bytes: Buffer.from(body), type, id: crypto.randomUUID(), created: iso() });
      return { status: 200, body: { Key: `console-uploads/${name}`, Id: crypto.randomUUID() } };
    }
    return error(400, 'invalid_request', 'Unexpected storage request');
  }

  /** PostgREST's answer to a read of console_drafts or console_publishes, with the filters the console and function use. */
  function select(table, params) {
    const rows = table === 'console_drafts' ? drafts : table === 'console_publishes' ? publishes : null;
    if (!rows) return null;
    const test = (row, column, filter) => {
      const [, op, operand] = filter.match(/^(eq|neq|is|in|gt|lt)\.(.*)$/s) ?? [];
      const cell = row[column];
      switch (op) {
        case 'eq': return String(cell) === operand;
        case 'neq': return String(cell) !== operand;
        case 'is': return operand === 'null' ? cell === null || cell === undefined : String(cell) === operand;
        case 'in': return operand.replace(/^\(|\)$/g, '').split(',').includes(String(cell));
        case 'gt': return cell !== null && cell !== undefined && String(cell) > operand;
        case 'lt': return cell !== null && cell !== undefined && String(cell) < operand;
        default: throw new Error(`Unexpected filter ${column}=${filter}`);
      }
    };
    let result = rows.filter((row) => [...params].every(([column, filter]) => {
      if (['select', 'order', 'limit', 'offset'].includes(column)) return true;
      if (column === 'or') {
        return filter.replace(/^\(|\)$/g, '').split(',').some((part) => {
          const [, inner, rest] = part.match(/^([a-z_]+)\.(.*)$/s) ?? [];
          return test(row, inner, rest);
        });
      }
      return test(row, column, filter);
    }));
    const order = params.get('order');
    if (order) {
      const [column, direction] = order.split('.');
      result = [...result].sort((a, b) => (direction === 'desc' ? -1 : 1) * String(a[column]).localeCompare(String(b[column])));
    }
    if (params.has('limit')) result = result.slice(0, Number(params.get('limit')));
    const columns = (params.get('select') ?? '*').split(',');
    return { status: 200, body: result.map((row) => (columns[0] === '*' ? clone(row) : Object.fromEntries(columns.map((column) => [column, clone(row[column] ?? null)])))) };
  }

  return { drafts, publishes, uploads, rpc, select, storage, setPhase: (value) => { settings.phase = value; } };
}

const json = (status, body, headers = {}) => new Response(body === null ? null : JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
});

/**
 * GitHub for the publish function: an App (appId, its public key), installed on one repository whose main starts
 * with these files (text, or a Buffer for an image). `state` switches failures on: down (no answer at all), installed,
 * grants (the permissions the App holds), bypass (what the rulesets say), refuseRules (a ruleset refusing the commit),
 * loseAnswer (commit, then fail to answer), dropCommit (the commit request never arrives), downAfterCommit (GitHub
 * stops answering after the next commit request, made or not) and lateCommit (the request's answer is lost and the
 * commit is not on main yet; releaseLateCommit() makes it, as GitHub finishing it a moment later).
 */
export function createGitHubStandIn({ repository, appId, publicKey, files, now = () => Date.now(), first = 'Start main' }) {
  const [owner, name] = repository.split('/');
  const commits = [];
  const runs = new Map();
  const state = {
    down: false, installed: true, grants: { contents: 'write', metadata: 'read', actions: 'write' },
    bypass: 'always', refuseRules: false, loseAnswer: false, dropCommit: false, downAfterCommit: false, lateCommit: false,
    tokensIssued: [], rerunRequests: [], requests: [],
  };
  let late = null;
  const binary = (path) => /\.(?:webp|jpe?g|png|gif|avif)$/i.test(path);
  // Every file's contents by its git blob id, as GitHub addresses them.
  const blobs = new Map();
  const blobId = (value) => {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
    const id = createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest('hex');
    blobs.set(id, value);
    return id;
  };
  const textOf = (value) => (typeof value === 'string' ? value : null);
  const oid = (seed) => createHash('sha1').update(`${seed}:${commits.length}:${now()}:${Math.random()}`).digest('hex');
  // author is the GitHub account of the commit's author; committer is web-flow for what GitHub's website and API make
  // (pull-request merges, createCommitOnBranch), which GitHub signs.
  function addCommit(message, changes, author = 'fixture-owner', committer = 'web-flow') {
    const parent = commits.at(-1);
    const tree = new Map(parent?.tree ?? []);
    for (const [path, text] of Object.entries(changes)) {
      if (text === null) tree.delete(path);
      else tree.set(path, text);
    }
    for (const value of tree.values()) blobId(value);
    const commit = { oid: oid(message), parent: parent?.oid ?? null, message, tree, author, committer, date: new Date(now()).toISOString(), paths: Object.keys(changes) };
    commits.push(commit);
    return commit;
  }
  addCommit(first, files);
  const head = () => commits.at(-1);
  const issued = new Map();

  function verifyJwt(header) {
    const token = header?.match(/^Bearer (\S+)$/)?.[1];
    if (!token) return false;
    const [head64, body64, signature] = token.split('.');
    if (!signature) return false;
    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${head64}.${body64}`);
    if (!verifier.verify(publicKey, Buffer.from(signature, 'base64url'))) return false;
    const claims = JSON.parse(Buffer.from(body64, 'base64url').toString());
    const seconds = Math.floor(now() / 1000);
    return JSON.parse(Buffer.from(head64, 'base64url').toString()).alg === 'RS256'
      && String(claims.iss) === String(appId) && claims.iat <= seconds && claims.exp > seconds && claims.exp - claims.iat <= 600;
  }
  const permissionsOf = (header) => issued.get(header?.match(/^Bearer (\S+)$/)?.[1]);

  function graphql(body, permissions) {
    const { query, variables } = body;
    const repo = (target) => ({ data: { repository: target } });
    if (/query ConsoleRead/.test(query)) {
      const tip = head();
      const target = { oid: tip.oid, history: { nodes: [...commits].reverse().slice(0, 30).map((commit) => ({ oid: commit.oid, message: commit.message })) } };
      // file(path:) for a path the commit lacks answers null and, beside the rest of the data, a NOT_FOUND error on that
      // field: a file and a folder alike.
      const errors = [];
      const absent = (key, path) => {
        errors.push({ type: 'NOT_FOUND', path: ['repository', 'ref', 'target', key], message: `Could not resolve file for path '${path}'.` });
        return null;
      };
      for (const [key, path] of Object.entries(variables)) {
        if (/^f\d+$/.test(key)) target[key] = tip.tree.has(path) ? { object: { text: textOf(tip.tree.get(path)), isTruncated: false } } : absent(key, path);
      }
      // A folder's files, one level down, as GitHub's tree entries (a folder below shows as a tree); missing as a file is
      // when the folder does not exist. The Phase 3 function asks for one as $folder, the current one for each as $d0, $d1…
      for (const [key, folder] of Object.entries(variables)) {
        if (key !== 'folder' && !/^d\d+$/.test(key)) continue;
        const prefix = `${folder}/`;
        const names = new Map();
        for (const [path, value] of tip.tree) {
          if (!path.startsWith(prefix)) continue;
          const rest = path.slice(prefix.length);
          if (rest.includes('/')) names.set(rest.split('/')[0], { name: rest.split('/')[0], type: 'tree', object: {} });
          else names.set(rest, { name: rest, type: 'blob', object: { byteSize: Buffer.byteLength(value) } });
        }
        target[key] = names.size ? { object: { entries: [...names.values()] } } : absent(key, folder);
      }
      // A repository or branch it lacks is another matter: no commit to look in, so no field errors.
      if (variables.owner !== owner || variables.name !== name) {
        return json(200, { data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: `Could not resolve to a Repository with the name '${variables.owner}/${variables.name}'.` }] });
      }
      if (variables.ref !== 'refs/heads/main') return json(200, repo({ ref: null }));
      // A test's own answer in place of this one, made from the commit's fields.
      if (state.readFault) return json(200, state.readFault(target));
      return json(200, { ...repo({ ref: { target } }), ...(errors.length ? { errors } : {}) });
    }
    if (/query ConsoleFolders/.test(query)) {
      // Each folder at a commit, one level down, with each file's blob id; null for a folder the commit lacks.
      const out = {};
      for (const [key, expression] of Object.entries(variables)) {
        if (!/^d\d+$/.test(key)) continue;
        const [at, folder] = expression.split(/:(.*)/s);
        const commit = commits.find((item) => item.oid === at);
        const prefix = `${folder}/`;
        const entries = new Map();
        for (const [path, value] of commit?.tree ?? []) {
          if (!path.startsWith(prefix)) continue;
          const rest = path.slice(prefix.length);
          if (rest.includes('/')) entries.set(rest.split('/')[0], { name: rest.split('/')[0], type: 'tree', oid: blobId(rest), object: {} });
          else entries.set(rest, { name: rest, type: 'blob', oid: blobId(value), object: { byteSize: Buffer.byteLength(value) } });
        }
        out[key] = entries.size ? { entries: [...entries.values()] } : null;
      }
      return json(200, repo(out));
    }
    if (/query ConsoleSubfolders/.test(query)) {
      const [at, folder] = variables.path.split(/:(.*)/s);
      const commit = commits.find((item) => item.oid === at);
      const below = new Map();
      for (const path of commit?.tree.keys() ?? []) {
        if (!path.startsWith(`${folder}/`)) continue;
        const [sub, file, ...deeper] = path.slice(folder.length + 1).split('/');
        if (file === undefined) continue;
        if (!below.has(sub)) below.set(sub, new Map());
        below.get(sub).set(file, { name: file, type: deeper.length ? 'tree' : 'blob' });
      }
      const entries = [...below].map(([name, files]) => ({ name, type: 'tree', object: { entries: [...files.values()] } }));
      return json(200, repo({ object: entries.length ? { entries } : null }));
    }
    if (/query ConsoleTexts/.test(query)) {
      const out = {};
      for (const [, key, id] of query.matchAll(/(b\d+): object\(oid: "([0-9a-f]{40})"\)/g)) {
        const value = blobs.get(id);
        out[key] = value === undefined ? null : Buffer.isBuffer(value) ? { text: null, isTruncated: false, isBinary: true } : { text: value, isTruncated: false, isBinary: false };
      }
      return json(200, repo(out));
    }
    if (/query ConsoleHistory/.test(query)) {
      // Newest first, a page at a time; the cursor is where the next page starts.
      const all = [...commits].reverse();
      const from = Number(variables.after ?? 0);
      const page = all.slice(from, from + 100);
      const target = { history: { nodes: page.map((commit) => ({ oid: commit.oid, message: commit.message })), pageInfo: { hasNextPage: from + 100 < all.length, endCursor: String(from + 100) } } };
      return json(200, repo({ ref: variables.ref === 'refs/heads/main' ? { target } : null }));
    }
    if (/query ConsoleFiles/.test(query)) {
      const out = {};
      for (const [key, expression] of Object.entries(variables)) {
        if (!/^f\d+$/.test(key)) continue;
        const [at, path] = expression.split(/:(.*)/s);
        const commit = commits.find((item) => item.oid === at);
        out[key] = commit?.tree.has(path) ? { text: textOf(commit.tree.get(path)), isTruncated: false } : null;
      }
      return json(200, repo(out));
    }
    if (/mutation ConsoleCommit/.test(query)) {
      const { input } = variables;
      if (permissions?.contents !== 'write') return json(200, { data: { createCommitOnBranch: null }, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] });
      if (input.branch.repositoryNameWithOwner !== repository || input.branch.branchName !== 'main') return json(200, { data: null, errors: [{ type: 'NOT_FOUND', message: 'No such branch' }] });
      if (input.expectedHeadOid !== head().oid) {
        return json(200, { data: { createCommitOnBranch: null }, errors: [{ type: 'STALE_DATA', message: `Expected branch to point to "${input.expectedHeadOid}" but it did not. Pull and try again.` }] });
      }
      if (state.refuseRules) {
        return json(200, { data: { createCommitOnBranch: null }, errors: [{ type: 'UNPROCESSABLE', message: 'Repository rule violations found\n\nChanges must be made through a pull request.' }] });
      }
      const changes = Object.fromEntries((input.fileChanges.additions ?? []).map((file) => {
        const bytes = Buffer.from(file.contents, 'base64');
        return [file.path, binary(file.path) ? bytes : bytes.toString('utf8')];
      }));
      // GitHub refuses the whole commit when a path to delete is not there.
      if ((input.fileChanges.deletions ?? []).some((file) => !head().tree.has(file.path))) {
        return json(200, { data: { createCommitOnBranch: null }, errors: [{ type: 'NOT_FOUND', message: `A path was requested for deletion which does not exist as of commit oid \`${head().oid}\`` }] });
      }
      for (const file of input.fileChanges.deletions ?? []) changes[file.path] = null;
      const message = `${input.message.headline}${input.message.body ? `\n\n${input.message.body}` : ''}`;
      if (state.lateCommit) {
        // The answer is lost, and the commit is not on main yet: GitHub is still making it.
        state.lateCommit = false;
        late = { message, changes, parent: head().oid };
        throw new TypeError('fetch failed');
      }
      const commit = addCommit(message, changes, 'console-app[bot]');
      if (state.downAfterCommit) {
        state.downAfterCommit = false;
        state.down = true;
        throw new TypeError('fetch failed');
      }
      if (state.loseAnswer) {
        state.loseAnswer = false;
        return json(502, { message: 'Server Error' });
      }
      return json(200, { data: { createCommitOnBranch: { commit: { oid: commit.oid } } } });
    }
    return json(200, { errors: [{ type: 'PARSE', message: 'Unexpected query' }] });
  }

  async function fetch(input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = init.method ?? 'GET';
    const authorization = new Headers(init.headers).get('authorization');
    state.requests.push(`${method} ${url.pathname}`);
    if (state.down) throw new TypeError('fetch failed');
    const path = url.pathname;
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (path === `/repos/${repository}/installation` && method === 'GET') {
      if (!verifyJwt(authorization)) return json(401, { message: 'A JSON web token could not be decoded' });
      return state.installed ? json(200, { id: 77, app_id: appId }) : json(404, { message: 'Not Found' });
    }
    if (path === '/app/installations/77/access_tokens' && method === 'POST') {
      if (!verifyJwt(authorization)) return json(401, { message: 'A JSON web token could not be decoded' });
      if (!state.installed) return json(404, { message: 'Not Found' });
      if (JSON.stringify(body.repositories) !== JSON.stringify([name])) return json(422, { message: 'Repository not allowed' });
      for (const [permission, level] of Object.entries(body.permissions ?? {})) {
        const held = state.grants[permission];
        if (!held || (level === 'write' && held !== 'write')) return json(422, { message: 'The permissions requested are not granted to this installation.' });
      }
      const token = `standin-installation-token-${state.tokensIssued.length + 1}`;
      state.tokensIssued.push(body.permissions);
      issued.set(token, body.permissions);
      return json(201, { token, expires_at: new Date(now() + 60 * 60_000).toISOString(), permissions: body.permissions });
    }
    const permissions = permissionsOf(authorization);
    if (!permissions) return json(401, { message: 'Bad credentials' });
    if (path === '/graphql' && method === 'POST' && /mutation ConsoleCommit/.test(body.query) && state.dropCommit) {
      // The request never reaches GitHub: nothing is committed, and the function cannot tell.
      state.dropCommit = false;
      if (state.downAfterCommit) {
        state.downAfterCommit = false;
        state.down = true;
      }
      throw new TypeError('fetch failed');
    }
    if (path === '/graphql' && method === 'POST') return graphql(body, permissions);
    const blobPath = path.match(new RegExp(`^/repos/${repository}/git/blobs/([0-9a-f]{40})$`));
    if (blobPath && method === 'GET') {
      const value = blobs.get(blobPath[1]);
      if (value === undefined) return json(404, { message: 'Not Found' });
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
      return json(200, { sha: blobPath[1], size: bytes.length, encoding: 'base64', content: bytes.toString('base64').replace(/(.{60})/g, '$1\n') });
    }
    if (path === `/repos/${repository}/rules/branches/main`) return json(200, [{ type: 'deletion', ruleset_id: 9 }, { type: 'pull_request', ruleset_id: 9 }]);
    if (path === `/repos/${repository}/rulesets/9`) return json(200, { id: 9, name: 'protect-main', current_user_can_bypass: state.bypass });
    const run = path.match(new RegExp(`^/repos/${repository}/actions/runs/(\\d+)(/rerun-failed-jobs)?$`));
    if (run) {
      if (!permissions.actions) return json(403, { message: 'Resource not accessible by integration' });
      const found = runs.get(Number(run[1]));
      if (!found) return json(404, { message: 'Not Found' });
      if (!run[2]) return json(200, { id: found.id, head_sha: found.head_sha, status: found.status, conclusion: found.conclusion });
      if (permissions.actions !== 'write') return json(403, { message: 'Resource not accessible by integration' });
      state.rerunRequests.push(found.id);
      Object.assign(found, { status: 'queued', conclusion: null, run_attempt: (found.run_attempt ?? 1) + 1 });
      return json(201, {});
    }
    return json(404, { message: `Unexpected request ${method} ${path}` });
  }

  /** GitHub finishes the commit whose answer was lost (lateCommit), if main has not moved since it was asked for. */
  function releaseLateCommit() {
    const pending = late;
    late = null;
    if (!pending || pending.parent !== head().oid) return null;
    return addCommit(pending.message, pending.changes, 'console-app[bot]');
  }

  return { state, commits, runs, head, addCommit, fetch, releaseLateCommit };
}

// Images as the encoders write their headers: a WebP (lossy, lossless or extended) or a JPEG of a given size, padded
// to a given length. Enough for everything the function and the build read from a file.
export function webp(width, height, { kind = 'VP8X', length = 64 } = {}) {
  const data = Buffer.alloc(Math.max(length, 40));
  data.write('RIFF', 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write('WEBP', 8);
  data.write(kind, 12);
  data.writeUInt32LE(data.length - 20, 16);
  if (kind === 'VP8X') {
    data.writeUIntLE(width - 1, 24, 3);
    data.writeUIntLE(height - 1, 27, 3);
  } else if (kind === 'VP8 ') {
    data.set([0x9d, 0x01, 0x2a], 23);
    data.writeUInt16LE(width, 26);
    data.writeUInt16LE(height, 28);
  } else {
    data[20] = 0x2f;
    data.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 21);
  }
  return data;
}
export function jpeg(width, height, length = 64) {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0,
    0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return Buffer.from([...head, ...new Array(Math.max(0, length - head.length - 2)).fill(0), 0xff, 0xd9]);
}

/** The name a console cover gets: its video, the start of its SHA-256, its type. */
export const coverName = (youtube, bytes, extension = 'webp') => `${youtube}-${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}.${extension}`;
/** The name a console avatar file gets: the start of its SHA-256, its type. */
/** A GIF of a given size, padded to `length` bytes and ending with its trailer, as a browser would keep it. */
export function gif(width, height, length = 64) {
  const bytes = Buffer.alloc(Math.max(length, 20));
  bytes.write('GIF89a', 0, 'ascii');
  bytes.writeUInt16LE(width, 6);
  bytes.writeUInt16LE(height, 8);
  bytes[bytes.length - 1] = 0x3b;
  return bytes;
}
/** An article image's name: the start of its SHA-256 and its type. */
export const postImageName = (bytes, extension = 'webp') => `${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}.${extension}`;
export const avatarName = (bytes, extension = 'jpg') => `avatar-${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}.${extension}`;
