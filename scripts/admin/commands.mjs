import { setTimeout as pause } from 'node:timers/promises';
import { site } from '../../src/config.ts';
import { charCount } from '../../src/lib/content-schema.ts';
import { editable, itemKey, keyOf, knownKind, mainItem, prepare, same, versionOf } from './content.mjs';
import { Failure, only, requireInput, uncertain } from './result.mjs';
import { tracker } from './track.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const phase = name => ({ ok: false, pending: true, state: name });

function receiptItem(record, kind) {
  const [change] = record.items ?? [];
  requireInput(record.items?.length === 1 && change?.kind === kind && change.after &&
    change.key === itemKey(kind, change.after), 'request_conflict');
  return change;
}

async function get(call, kind, key) {
  if (kind === 'idea') {
    if (key === undefined) {
      const rows = await call({ op: 'ideas' });
      return { items: rows.map(row => ({
        key: row.id, version: row.revision, published: !!row.published_at, updated: row.updated_at,
      })) };
    }
    requireInput(uuid.test(key), 'invalid_id');
    const row = await call({ op: 'idea', id: key });
    requireInput(row, 'not_found');
    return { version: row.revision, published: !!row.published_at, item: { body: row.body, body_en: row.body_en } };
  }
  if (key === undefined && kind !== 'profile') {
    const status = await call({ op: 'status' });
    const list = status[{ list100: 'list100', fact: 'facts', article: 'articles', video: 'videos' }[kind]];
    requireInput(status.ready && Array.isArray(list), 'publishing_unavailable');
    return { head: status.head, items: list.map(item => ({
      key: keyOf(kind, item), offline: kind === 'article' ? item.zh?.draft !== false : !!item.hidden,
      title: item.title?.zh ?? item.zh?.title,
    })) };
  }
  requireInput(kind !== 'profile' || key === undefined, 'usage');
  const { base } = await mainItem(call, kind, key);
  requireInput(base, 'not_found');
  return editable(kind, base);
}

// For an existing idea the version is the row's revision. Published originals
// are immutable. Only their translation has a dedicated RPC.
function ideaChanges(input, current) {
  only(input, ['version', 'item']);
  only(input.item, ['body', 'body_en']);
  const { body, body_en = current?.body_en ?? null } = input.item;
  const valid = value => typeof value === 'string' && value.trim() && charCount(value) <= 500;
  requireInput(valid(body) && (body_en === null || valid(body_en)), 'invalid_idea');
  const revision = input.version ?? null;
  if (current?.published_at && current.body === body && current.body_en === body_en) return null;
  requireInput(current ? revision === current.revision : revision === null, 'draft_conflict');
  if (current?.published_at) requireInput(current.body === body && valid(body_en), 'published_original_locked');
  return { body, body_en, revision, translate: !!current?.published_at };
}

const ideaTarget = ({ body, body_en }) => versionOf({ body, body_en });

async function followIdea(call, id, expected) {
  const row = await call({ op: 'publicIdea', id });
  if (!row?.published_at || row.revision < expected.revision) return phase('idea_unconfirmed');
  if (row.id !== id || row.body !== expected.body || row.body_en !== expected.body_en) {
    return { ok: false, error: 'idea_conflict' };
  }
  return { ok: true, state: 'live', revision: row.revision, urls: [site.url + '/ideas/', site.url + '/en/ideas/'] };
}

async function startIdea(command, call, metadata, input, target) {
  const { id } = metadata;
  const current = await call({ op: 'idea', id });
  if (command === 'status') {
    requireInput(current, 'not_found');
    if (!current.published_at) return { state: 'draft', pending: true, ok: false };
    metadata.target = ideaTarget(current);
    requireInput(!target || target === metadata.target, 'idea_conflict');
    return () => followIdea(call, id, current);
  }
  const changes = ideaChanges(input, current);
  metadata.target = ideaTarget(changes ?? current);
  if (command === 'check') return { ok: true, state: changes ? 'valid' : 'already_published' };
  if (!changes) return () => followIdea(call, id, current);
  try {
    await call({ op: 'writeIdea', id, ...changes });
  } catch (error) {
    if (!uncertain.has(error.code)) throw error;
  }
  return () => followIdea(call, id, { ...changes, revision: (changes.revision ?? 0) + 1 });
}

async function startPublish(command, call, kind, id, input) {
  let record = await call({ op: 'receipt', id });
  if (command === 'status' && !record) {
    const draft = await call({ op: 'draftState', id });
    requireInput(draft?.kind === kind, 'not_found');
    return phase('draft_saved');
  }
  let expected;
  if (command !== 'status') {
    const key = itemKey(kind, input?.item);
    const context = await mainItem(call, kind, key);
    if (record?.items?.length) {
      const original = receiptItem(record, kind);
      requireInput(original.key === key, 'request_conflict');
      if (record.status !== 'failed') context.base = original.before;
    }
    const { uploads, ...item } = await prepare(kind, input, context);
    expected = item.data;
    if (record?.items?.length) requireInput(same(record.items[0].after, expected), 'request_conflict');
    if (!record || record.status === 'failed') await call({ op: 'checkDraft', id, ...item });
    if (command === 'check') return { ok: true, state: 'valid', key, uploads: uploads.length };
    if (!record || record.status === 'failed') {
      for (const upload of uploads) await call({ op: 'upload', ...upload });
      try {
        record = await call({ op: 'submit', id, ...item });
      } catch (error) {
        // The request may already have committed. Only read and settle from
        // this point onward. Explicit retries must reuse the original id.
        if (!uncertain.has(error.code)) throw error;
        record = null;
      }
    }
  }
  let inspect;
  return async () => {
    if (inspect) return inspect();
    if (!record || record.status === 'publishing') record = await call({ op: 'receipt', id });
    if (!record) {
      const draft = await call({ op: 'draftState', id });
      return phase(draft?.kind === kind ? 'draft_saved' : 'outcome_unknown');
    }
    if (record.status === 'unknown' ||
      (record.status === 'publishing' && Date.now() - Date.parse(record.updated_at) > 180_000)) {
      record = await call({ op: 'settle', id });
      if (!record) return phase('outcome_unknown');
    }
    if (record.status === 'unknown' || record.status === 'publishing') return phase(record.status);
    if (record.status === 'failed') return { ok: false, error: 'publish_failed', reason: record.reason };
    requireInput(record.status === 'committed' && /^[0-9a-f]{40}$/.test(record.commit_sha), 'publish_inactive');
    const item = receiptItem(record, kind);
    if (expected) requireInput(same(expected, item.after), 'request_conflict');
    inspect = tracker(record);
    return inspect();
  };
}

async function waitFor(inspect, seconds) {
  const until = performance.now() + seconds * 1000;
  let delay = 5000;
  for (;;) {
    let result;
    try {
      result = await inspect();
    } catch (error) {
      if (!uncertain.has(error.code)) throw error;
      result = { ...phase('read_unconfirmed'), error: error.code };
    }
    const left = until - performance.now();
    if (!result.pending || left <= 0 || result.state === 'draft_saved') return result;
    await pause(Math.min(delay, left));
    delay = Math.min(delay * 2, 30_000);
  }
}

export async function execute(args, readInput, call) {
  let metadata = {};
  try {
    const [command, kind, id, ...options] = args;
    if (['login', 'logout', 'whoami'].includes(command)) {
      requireInput(args.length === 1, 'usage');
      return { ok: true, ...await call({ op: command }) };
    }
    requireInput(knownKind(kind), 'usage');
    if (command === 'get') {
      requireInput(args.length <= 3, 'usage');
      return { ok: true, kind, ...await get(call, kind, id) };
    }
    requireInput(['check', 'publish', 'status'].includes(command) && uuid.test(id), 'usage');
    metadata = { kind, id };
    let target;
    if (options[0] === '--target') {
      requireInput(command === 'status' && kind === 'idea' && /^[0-9a-f]{64}$/.test(options[1]), 'usage');
      target = options[1];
      options.splice(0, 2);
    }
    const [option, seconds] = options;
    const waiting = options.length === 2 && option === '--wait' && /^\d{1,4}$/.test(seconds)
      && Number(seconds) <= 3600 && command !== 'check';
    requireInput(options.length === 0 || waiting, 'usage');
    const input = command === 'status' ? null : await readInput();
    const inspect = kind === 'idea'
      ? await startIdea(command, call, metadata, input, target)
      : await startPublish(command, call, kind, id, input);
    const limit = waiting ? Number(seconds) : command === 'publish' ? (kind === 'idea' ? 30 : 1200) : 0;
    const result = typeof inspect === 'function' ? await waitFor(inspect, limit) : inspect;
    return { ...metadata, ...result };
  } catch (error) {
    if (!(error instanceof Failure)) return { ...metadata, ok: false, error: 'unexpected_failure' };
    return { ...metadata, ok: false, error: error.code, detail: error.detail };
  }
}
