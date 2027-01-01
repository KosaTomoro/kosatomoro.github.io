// The closed set of things the command line may ask of the console's backend once signed in. No caller-specified URL,
// header, RPC, publish selection or token export: the caller names an operation and its fields, and the fields are
// checked here as they were by the Mac program this replaces (Console.swift), so a direct call can do no more.
import { createHash } from 'node:crypto';
import { stable } from '../../supabase/functions/console-publish/content.ts';
import { Failure } from './result.mjs';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const matches = (text, pattern) => typeof text === 'string' && new RegExp('^(?:' + pattern + ')$').test(text);
const same = (left, right) => stable(left) === stable(right);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uploadPath = '(?:covers/[A-Za-z0-9_-]{11}-|avatars/avatar-)[a-f0-9]{12}\\.(?:webp|jpg)|posts/[a-z][a-z0-9-]{0,59}/[a-f0-9]{12}\\.(?:webp|jpg|gif)';

export class Operations {
  constructor(project, token) {
    this.project = project;
    this.token = token;
  }

  async rows(query, anonymous = false) {
    const reply = await this.project.request('/rest/v1/' + query, { token: anonymous ? undefined : this.token });
    const result = reply.value();
    if (!Array.isArray(result) || !result.every(isObject)) throw new Failure('bad_response');
    return result;
  }

  async function(body) {
    const reply = await this.project.request('/functions/v1/console-publish', { token: this.token, body });
    const { error, detail } = reply.fields;
    if (matches(error, '[a-z_]{1,50}')) throw new Failure(error, matches(detail, '[a-z_]{1,50}') ? detail : undefined);
    const value = reply.value();
    if (!isObject(value) || value.ok !== true) throw new Failure('bad_response');
    return value;
  }

  async receipt(id) {
    const fields = 'id,status,commit_sha,reason,items,drafts,updated_at';
    const [record] = await this.rows('console_publishes?select=' + fields + '&id=eq.' + id);
    if (!record) return null;
    const drafts = record.drafts;
    if (!Array.isArray(drafts) || drafts.length !== 1 || drafts[0]?.id !== id || drafts[0]?.revision !== 1) {
      throw new Failure('request_conflict');
    }
    return record;
  }

  async upload(request) {
    const { path, bytes: encoded } = request;
    if (!matches(path, uploadPath) || typeof encoded !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Failure('invalid_image');
    const bytes = Buffer.from(encoded, 'base64');
    if (!bytes.length || bytes.length > 512000) throw new Failure('invalid_image');
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
    const extension = path.split('.').at(-1);
    const type = { jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[extension];
    if (!path.endsWith(digest + '.' + extension) || !type) throw new Failure('invalid_image');
    const object = '/storage/v1/object/console-uploads/' + path;
    const result = await this.project.request(object, { token: this.token, upload: bytes, mime: type });
    const fields = result.fields;
    if (result.status === 409 || fields.statusCode === '409' || fields.error === 'Duplicate') {
      const existing = await this.project.request('/storage/v1/object/authenticated/console-uploads/' + path, { token: this.token });
      if (!existing.ok || !existing.bytes.equals(bytes)) throw new Failure('image_conflict');
    } else if (!result.ok) {
      throw new Failure('upload_failed');
    }
    return { uploaded: true };
  }

  async writeIdea(input, id) {
    const { body, body_en: english, revision } = input;
    if (typeof body !== 'string' || !('body_en' in input) || !(english === null || typeof english === 'string')
      || !('revision' in input) || !(revision === null || Number.isInteger(revision))) throw new Failure('invalid_idea');
    const translation = input.translate === true;
    // Only a new idea is written whole. An unpublished row is the owner's draft in the console.
    if (!translation && revision !== null) throw new Failure('draft_conflict');
    const args = { p_id: id, p_body_en: english };
    if (translation) {
      const [current] = await this.rows('ideas?select=revision,body,published_at&id=eq.' + id);
      if (current?.body !== body || typeof current?.published_at !== 'string' || !Number.isInteger(revision)
        || current?.revision !== revision) throw new Failure('draft_conflict');
    } else {
      args.p_body = body;
      args.p_revision = revision;
      args.p_publish = true;
    }
    const result = await this.project.request('/rest/v1/rpc/' + (translation ? 'translate_idea' : 'write_idea'), { token: this.token, body: args });
    result.value();
    return { written: true };
  }

  // A direct call must not be able to stage a removal or take either language offline. The function checks the whole
  // file again.
  activeFile(value) {
    if (typeof value !== 'string' || !value.startsWith('---\n')) return false;
    const end = value.indexOf('\n---\n');
    if (end < 0) return false;
    return value.slice(0, end).split('\n').some(line => /^draft:[ \t]*(?:false|False|FALSE)[ \t]*$/.test(line));
  }

  async submit(input, id) {
    const { kind, key, data, base } = input;
    if (!['list100', 'fact', 'video', 'profile', 'article'].includes(kind) || !matches(key, '[A-Za-z0-9_-]{1,60}')
      || !isObject(data) || Object.hasOwn(data, 'hidden') || !('base' in input) || !(base === null || isObject(base))
      || (isObject(base) && Object.hasOwn(base, 'hidden'))) throw new Failure('invalid_item');
    if (kind === 'article') {
      const hadEnglish = typeof base?.en === 'string';
      if (data.slug !== key || !this.activeFile(data.zh) || !(this.activeFile(data.en) || (!hadEnglish && data.en === null))) {
        throw new Failure('invalid_article');
      }
    }
    const existing = await this.receipt(id);
    if (existing && existing.status !== 'failed') return existing;
    // Insert-only. A retry is accepted by save_console_draft only for the same data at revision one. The base and the key
    // are checked here as well.
    const args = { p_id: id, p_kind: kind, p_key: key, p_data: data, p_base: base, p_revision: null };
    const save = await this.project.request('/rest/v1/rpc/save_console_draft', { token: this.token, body: args });
    const draft = save.value();
    if (!isObject(draft) || draft.id !== id || draft.item_key !== key || draft.kind !== kind || draft.revision !== 1
      || !('base' in draft) || !('data' in draft) || !same(draft.base, base) || !same(draft.data, data)) throw new Failure('draft_conflict');
    await this.function({ action: 'publish', publishId: id, drafts: [{ id, revision: 1 }] });
    // The function already accepted the publish. Even a refused token on this last read means the receipt is to be
    // recovered, never the publish sent again.
    try {
      const record = await this.receipt(id);
      if (record) return record;
    } catch {
      // Below.
    }
    throw new Failure('outcome_unknown');
  }

  async run(input) {
    const op = input.op;
    switch (op) {
      case 'whoami': return { state: 'owner' };
      case 'ideas':
        return this.rows('ideas?select=id,body,body_en,revision,published_at,updated_at&deleted_at=is.null&order=updated_at.desc&limit=100');
      case 'status': return this.function({ action: 'status' });
      case 'article':
        if (!matches(input.slug, '[a-z][a-z0-9-]{0,59}')) throw new Failure('invalid_slug');
        return this.function({ action: 'article', slug: input.slug });
      case 'upload': return this.upload(input);
      default: break;
    }
    const id = input.id;
    if (typeof id !== 'string' || !uuid.test(id)) throw new Failure('invalid_id');
    switch (op) {
      case 'idea':
      case 'publicIdea': {
        const fields = 'id,body,body_en,revision,published_at,updated_at';
        const [item] = await this.rows('ideas?select=' + fields + '&id=eq.' + id, op === 'publicIdea');
        return item ?? null;
      }
      case 'writeIdea': return this.writeIdea(input, id);
      case 'submit': return this.submit(input, id);
      case 'checkDraft': {
        const { kind, key, data, base } = input;
        if (!matches(kind, 'list100|video|fact|profile|article') || !matches(key, '[A-Za-z0-9_-]{1,60}') || !isObject(data)
          || !('base' in input)) throw new Failure('invalid_item');
        const active = await this.rows('console_drafts?select=id,revision,data,base,updated_at&kind=eq.' + kind + '&item_key=eq.' + key + '&deleted_at=is.null');
        const draft = active[0];
        if (draft && (draft.id !== id || draft.revision !== 1 || !('data' in draft) || !('base' in draft)
          || !same(draft.data, data) || !same(draft.base, base))) {
          // Which draft is in the way, for the message: only its field names are ever said.
          return { available: false, updated: draft.updated_at ?? null, data: draft.data ?? null };
        }
        return { available: true };
      }
      case 'draftState': {
        const [draft] = await this.rows('console_drafts?select=kind,revision,data&id=eq.' + id + '&deleted_at=is.null');
        return draft ?? null;
      }
      case 'receipt': return this.receipt(id);
      case 'settle': {
        const record = await this.receipt(id);
        if (!record || !['publishing', 'unknown'].includes(record.status)) throw new Failure('not_pending');
        await this.function({ action: 'settle', publishId: id });
        return this.receipt(id);
      }
      default: throw new Failure('invalid_operation');
    }
  }
}
