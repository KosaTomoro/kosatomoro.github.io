import { setTimeout as pause } from 'node:timers/promises';
import { site } from '../../src/config.ts';
import { charCount } from '../../src/lib/content-schema.ts';
import { changedFields, editable, filled, itemKey, keyOf, knownKind, mainItem, prepare, same, versionOf, withId } from './content.mjs';
import { describe, Failure, lost, object, only, requireInput, uncertain } from './result.mjs';
import { tracker } from './track.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const statuses = ['publishing', 'unknown', 'committed', 'failed', 'reverting', 'undo_unknown', 'reverted'];
const phase = name => ({ ok: false, pending: true, state: name });

/** Normalized single-line preview of an idea body, capped at 80 Unicode characters. */
function ideaPreview(body) {
  if (typeof body !== 'string') return '';
  const normalized = body.replace(/\s+/g, ' ').trim();
  const chars = Array.from(normalized);
  return chars.length > 80 ? chars.slice(0, 80).join('') + '…' : normalized;
}

function receipt(record) {
  if (record === null) return null;
  requireInput(object(record) && statuses.includes(record.status), 'bad_response');
  return record;
}

function receiptItem(record, kind) {
  const [change] = record.items ?? [];
  requireInput(record.items?.length === 1 && change?.kind === kind && change.after &&
    change.key === itemKey(kind, change.after), 'request_conflict');
  return change;
}

/** Stops with draft_conflict, saying which draft is in the way, when the item has one that is not this publish's own. */
async function checkDraft(call, id, item, main) {
  const answer = await call({ op: 'checkDraft', id, ...item });
  if (answer?.available === true) return;
  requireInput(answer?.available === false, 'bad_response');
  throw new Failure('draft_conflict', { updated: answer.updated, fields: changedFields(item.kind, answer.data, main) });
}

/** Sends a request that changes something. An answer that never came leaves the outcome to be read back. */
async function send(call, request, trace) {
  trace.step = 'publish';
  try {
    const answer = await call(request);
    trace.sent = true;
    return answer;
  } catch (error) {
    // Stopped before the request left (the session), or refused with a definite answer.
    if (error.stage === 'session' || !lost.has(error.code)) throw error;
    trace.sent = true;
    return null;
  }
}

async function get(call, kind, key) {
  if (kind === 'idea') {
    if (key === undefined) {
      const rows = await call({ op: 'ideas' });
      requireInput(Array.isArray(rows), 'bad_response');
      return { items: rows.map(row => ({
        key: row.id,
        version: row.revision,
        published: !!row.published_at,
        updated: row.updated_at,
        preview: ideaPreview(row.body),
        has_en: typeof row.body_en === 'string' && row.body_en.trim().length > 0,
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
// are immutable. Only their translation has a dedicated RPC. An unpublished row
// is the owner's draft in the console: the CLI only ever creates ideas already
// published, so it never writes over or publishes one.
function ideaChanges(input, current) {
  only(input, ['version', 'item']);
  only(input.item, ['body', 'body_en']);
  const { body, body_en = current?.body_en ?? null } = input.item;
  const valid = value => typeof value === 'string' && value.trim() && charCount(value) <= 500;
  requireInput(valid(body) && (body_en === null || valid(body_en)), 'invalid_idea');
  const revision = input.version ?? null;
  if (current?.published_at && current.body === body && current.body_en === body_en) return null;
  requireInput(!current || current.published_at, 'draft_conflict', { updated: current?.updated_at });
  requireInput(current ? revision === current.revision : revision === null, 'base_conflict');
  if (current) requireInput(current.body === body && valid(body_en), 'published_original_locked');
  return { body, body_en, revision, translate: !!current };
}

const ideaTarget = ({ body, body_en }) => versionOf({ body, body_en });

async function followIdea(call, id, expected) {
  const row = await call({ op: 'publicIdea', id });
  if (!row?.published_at || !Number.isSafeInteger(row.revision) || row.revision < expected.revision) return phase('idea_unconfirmed');
  if (row.id !== id || row.body !== expected.body || row.body_en !== expected.body_en) {
    return { ok: false, error: 'idea_conflict', step: 'verify' };
  }
  return { ok: true, state: 'live', revision: row.revision, urls: [site.url + '/ideas/', site.url + '/en/ideas/'] };
}

async function startIdea(command, call, metadata, input, target, trace) {
  const { id } = metadata;
  trace.step = 'read';
  const current = await call({ op: 'idea', id });
  requireInput(current === null || (current?.id === id && Number.isSafeInteger(current.revision) && current.revision > 0
    && typeof current.body === 'string' && (current.body_en === null || typeof current.body_en === 'string')), 'bad_response');
  if (command === 'status') {
    requireInput(current, 'not_found');
    requireInput(current.published_at, 'draft_conflict', 'console_draft');
    const actual = ideaTarget(current);
    metadata.target = target ?? actual;
    requireInput(metadata.target === actual, 'idea_conflict');
    trace.sent = true;
    return () => followIdea(call, id, current);
  }
  trace.step = 'check';
  const changes = ideaChanges(input, current);
  metadata.target = ideaTarget(changes ?? current);
  if ((changes ?? current).body_en === null) metadata.note = '没有英文，英文页会显示中文原文。';
  if (command === 'check') return { ok: true, state: changes ? 'valid' : 'already_published' };
  if (!changes) return () => followIdea(call, id, current);
  await send(call, { op: 'writeIdea', id, ...changes }, trace);
  return () => followIdea(call, id, { ...changes, revision: (changes.revision ?? 0) + 1 });
}

async function startPublish(command, call, kind, id, raw, trace) {
  trace.step = 'read';
  let record = receipt(await call({ op: 'receipt', id }));
  if (command === 'status') {
    if (!record) {
      const draft = await call({ op: 'draftState', id });
      requireInput(draft?.kind === kind, 'not_found');
      return { ...phase('draft_saved'), draft: 'left_in_console' };
    }
    trace.sent = true;
  }
  let expected;
  // The record of an earlier failed attempt, if this one's answer is lost: it says nothing about this attempt.
  let stale;
  if (command !== 'status') {
    trace.step = 'check';
    requireInput(object(raw) && object(raw.item), 'invalid_item');
    const input = withId(kind, raw);
    const key = itemKey(kind, input.item);
    trace.step = 'read';
    const context = await mainItem(call, kind, key);
    const onSite = context.base;
    const original = record?.items?.length ? receiptItem(record, kind) : null;
    if (original) {
      requireInput(original.key === key, 'request_conflict');
      if (record.status !== 'failed') context.base = original.before;
    }
    const earlier = async () => original?.after ?? (await call({ op: 'draftState', id }))?.data;
    trace.step = 'check';
    const { input: complete, keptCover } = await filled(kind, input, context.base, earlier);
    const { uploads, ...item } = await prepare(kind, complete, { ...context, keptCover });
    expected = item.data;
    if (original) requireInput(same(original.after, expected), 'request_conflict');
    const unsent = !record || record.status === 'failed';
    if (unsent) await checkDraft(call, id, item, onSite);
    if (command === 'check') return { ok: true, state: 'valid', key, uploads: uploads.length };
    if (unsent) {
      trace.step = 'upload';
      for (const upload of uploads) await call({ op: 'upload', ...upload });
      const before = record?.updated_at;
      try {
        // Lost answer: the request may have committed. Only read and settle from
        // here on. A retry must reuse the original id.
        record = receipt(await send(call, { op: 'submit', id, ...item }, trace));
        if (!record) stale = before;
      } catch (error) {
        if (error.stage !== 'session') {
          const draft = await call({ op: 'draftState', id }).catch(() => null);
          if (draft) error.draft = 'left_in_console';
          // A draft saved between the check and the submit: name it too.
          else if (error.code === 'draft_conflict') {
            await checkDraft(call, id, item, onSite).catch(found => { if (found.code === 'draft_conflict') error.detail = found.detail; });
          }
        }
        throw error;
      }
    } else trace.sent = true;
  }
  let inspect;
  return async () => {
    if (inspect) return inspect();
    if (!record || record.status === 'publishing') record = receipt(await call({ op: 'receipt', id }));
    if (!record) {
      // A draft can be visible before the function starts its publish record.
      const draft = await call({ op: 'draftState', id });
      return { ...phase('outcome_unknown'), draft: draft?.kind === kind ? 'left_in_console' : undefined };
    }
    if (record.status === 'failed' && stale && record.updated_at === stale) {
      record = null;
      return phase('outcome_unknown');
    }
    if (record.status === 'unknown' ||
      (record.status === 'publishing' && Date.now() - Date.parse(record.updated_at) > 180_000)) {
      record = receipt(await call({ op: 'settle', id }));
      if (!record) return phase('outcome_unknown');
    }
    if (record.status === 'unknown' || record.status === 'publishing') return phase(record.status);
    if (record.status === 'failed') return { ok: false, error: 'publish_failed', reason: record.reason, step: 'publish' };
    requireInput(record.status === 'committed' && /^[0-9a-f]{40}$/.test(record.commit_sha), 'publish_inactive');
    const item = receiptItem(record, kind);
    if (expected) requireInput(same(expected, item.after), 'request_conflict');
    inspect = tracker(record);
    return inspect();
  };
}

async function waitFor(inspect, seconds, trace) {
  const until = performance.now() + seconds * 1000;
  let delay = 5000;
  trace.step = 'verify';
  for (;;) {
    let result;
    try {
      result = await inspect();
    } catch (error) {
      const code = error instanceof Failure ? error.code : 'unexpected_failure';
      if (code === 'request_conflict' || code === 'publish_inactive') return { ok: false, error: code, step: trace.step };
      if (uncertain.has(code)) result = { ...phase('read_unconfirmed'), error: code };
      // Something was sent, so this is not a failed publish: it could not be checked.
      else if (trace.sent) return { ...phase('unconfirmed'), error: code, detail: error.detail };
      else throw error;
    }
    const left = until - performance.now();
    if (!result.pending || left <= 0) return result;
    await pause(Math.min(delay, left));
    delay = Math.min(delay * 2, 30_000);
  }
}

/** The options of `login`: --no-browser, and --store file for a machine without a usable credential store. */
function loginOptions(options) {
  const request = {};
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    if (option === '--no-browser' && request.browser === undefined) request.browser = false;
    else if (option === '--store' && options[i + 1] === 'file' && request.store === undefined) {
      request.store = 'file';
      i++;
    } else if (option === '--store=file' && request.store === undefined) request.store = 'file';
    else throw new Failure('usage');
  }
  return request;
}

/** How long publish watches before answering. Agents' tool calls are often cut off after two minutes. */
const publishWait = { idea: 30, other: 90 };

export async function execute(args, readInput, call) {
  let metadata = {};
  const trace = { step: 'input', sent: false };
  try {
    const [command, kind, id, ...options] = args;
    if (['login', 'logout', 'whoami', 'forget'].includes(command)) {
      const extra = args.slice(1);
      requireInput(command === 'login' || extra.length === 0, 'usage');
      const request = { op: command, ...command === 'login' ? loginOptions(extra) : {} };
      trace.step = 'sign_in';
      return describe({ ok: true, command, ...await call(request) });
    }
    requireInput(knownKind(kind), 'usage');
    if (command === 'get') {
      requireInput(args.length <= 3, 'usage');
      trace.step = 'read';
      return describe({ ok: true, kind, ...await get(call, kind, id) });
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
      ? await startIdea(command, call, metadata, input, target, trace)
      : await startPublish(command, call, kind, id, input, trace);
    const limit = waiting ? Number(seconds) : command === 'publish' ? publishWait[kind === 'idea' ? 'idea' : 'other'] : 0;
    const result = typeof inspect === 'function' ? await waitFor(inspect, limit, trace) : inspect;
    return describe({ ...metadata, ...result });
  } catch (error) {
    const known = error instanceof Failure;
    return describe({
      ...metadata, ok: false, error: known ? error.code : 'unexpected_failure', detail: known ? error.detail : undefined,
      // After a request went out, an error here says nothing about whether it was published.
      ...(trace.sent ? { pending: true, state: 'unconfirmed' } : {}),
      step: error.stage === 'session' ? 'sign_in' : trace.step, draft: error.draft,
    });
  }
}
