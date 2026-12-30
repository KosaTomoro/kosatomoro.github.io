// The owner's Supabase session: discovering the project at sign-in, GitHub sign-in with PKCE, refreshing, checking that
// the account is the site's owner, and revoking. Every request goes to the project pinned in the session, never to an
// address from the environment, the page or the caller. Answers and errors carry codes only: no URL, header or token.
import { createHash, randomBytes } from 'node:crypto';
import { site } from '../../src/config.ts';
import { Failure } from './result.mjs';

/** The address Supabase sends the browser back to. It is on the project's redirect allow list, so it stays as it is. */
export const callback = new URL('http://127.0.0.1:53682/callback');
export const codePattern = /^[A-Za-z0-9_-]{16,256}$/;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const originPattern = /^https:\/\/[a-z0-9]+\.supabase\.co$/;
const keyPattern = /^sb_publishable_[a-zA-Z0-9_-]+$/;

export class Reply {
  constructor(status, bytes) {
    this.status = status;
    this.bytes = bytes;
  }

  get ok() {
    return this.status >= 200 && this.status <= 299;
  }

  get fields() {
    try {
      const value = JSON.parse(this.bytes.toString('utf8'));
      return isObject(value) ? value : {};
    } catch {
      return {};
    }
  }

  // Only an answer the auth server itself wrote ends a session. A firewall's or proxy's page with the same status does not.
  get fromAuth() {
    const fields = this.fields;
    return typeof fields.error_code === 'string' || typeof fields.msg === 'string' || fields.error === 'invalid_grant';
  }

  get refusesKey() {
    return this.status === 401 && typeof this.fields.message === 'string' && this.fields.message.includes('API key');
  }

  /** What a session check makes of this answer, when it is not a success. */
  authFailure(statuses) {
    if (this.refusesKey) return new Failure('project_key_rejected');
    if (statuses.includes(this.status)) return new Failure(this.fromAuth ? 'login_required' : 'service_unavailable');
    return null;
  }

  value() {
    if (!this.ok) {
      if (this.status === 401) throw new Failure('login_required');
      if (this.status === 429) throw new Failure('rate_limited');
      if (this.status >= 500) throw new Failure('service_unavailable');
      if (this.fields.code === '40001') throw new Failure('draft_conflict');
      if (this.fields.code === '42501') throw new Failure('not_owner');
      throw new Failure('request_refused', 'http_' + this.status);
    }
    if (!this.bytes.length) return null;
    try {
      return JSON.parse(this.bytes.toString('utf8'));
    } catch {
      throw new Failure('broker_error');
    }
  }
}

/** One request, no redirects, cookies or cache. A failure says `network` and nothing about the request. */
export async function send(url, { method = 'GET', headers = {}, body, timeout = 60_000 } = {}) {
  try {
    const response = await fetch(url, {
      method, headers, body, redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(timeout),
    });
    return new Reply(response.status, Buffer.from(await response.arrayBuffer()));
  } catch {
    throw new Failure('network');
  }
}

export class Project {
  constructor(origin, key) {
    if (typeof origin !== 'string' || typeof key !== 'string' || !originPattern.test(origin) || !keyPattern.test(key)) {
      throw new Failure('project_invalid');
    }
    this.origin = origin;
    this.key = key;
  }

  // Public configuration is discovered at sign-in only, and pinned to the session, so a later change to a page or an
  // environment cannot redirect it.
  static async discover() {
    const reply = await send(site.url + '/ideas/admin/index.html', { timeout: 30_000 });
    const tag = reply.ok ? reply.bytes.toString('utf8').match(/<div\b[^>]*\sdata-ideas-editor\b[^>]*>/)?.[0] : undefined;
    if (!tag) throw new Failure('project_unavailable');
    const attribute = name => {
      const start = tag.indexOf(' ' + name + '="');
      const end = start < 0 ? -1 : tag.indexOf('"', start + name.length + 3);
      if (end < 0) throw new Failure('project_unavailable');
      return tag.slice(start + name.length + 3, end);
    };
    return new Project(attribute('data-url'), attribute('data-key'));
  }

  async request(path, { token, body, upload, mime = 'application/json' } = {}) {
    if (typeof path !== 'string' || !path.startsWith('/')) throw new Failure('invalid_request');
    let url;
    try {
      url = new URL(this.origin + path);
    } catch {
      throw new Failure('invalid_request');
    }
    if (url.origin !== this.origin) throw new Failure('invalid_request');
    const isFunction = path === '/functions/v1/console-publish';
    const headers = { apikey: this.key };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (isFunction) headers.Origin = site.url;
    let method = 'GET';
    let payload;
    if (body !== undefined || upload !== undefined) {
      method = 'POST';
      headers['Content-Type'] = mime;
      if (upload !== undefined) {
        payload = upload;
        headers['x-upsert'] = 'false';
      } else payload = JSON.stringify(body);
    }
    return send(url, { method, headers, body: payload, timeout: isFunction ? 155_000 : 60_000 });
  }

  async exchange(grant, fields) {
    const reply = await this.request('/auth/v1/token?grant_type=' + grant, { body: fields });
    if (grant === 'pkce') {
      if ([400, 401, 403, 422].includes(reply.status)) throw new Failure('login_denied');
    } else {
      const failure = reply.authFailure([400, 401, 403, 422]);
      if (failure) throw failure;
    }
    const result = reply.value();
    const { access_token: access, refresh_token: refresh, expires_in: duration } = isObject(result) ? result : {};
    if (typeof access !== 'string' || !access || typeof refresh !== 'string' || !refresh || typeof duration !== 'number' || !(duration > 0)) {
      throw new Failure('invalid_session');
    }
    // Any provider_token, provider_refresh_token and user details are dropped here.
    return { origin: this.origin, key: this.key, access, refresh, expires: Date.now() / 1000 + duration };
  }

  /** GitHub sign-in with PKCE. `obtain` shows the address to the owner and resolves with the one-use code. */
  async authorize(obtain) {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const url = new URL(this.origin + '/auth/v1/authorize');
    url.searchParams.set('provider', 'github');
    url.searchParams.set('redirect_to', callback.href);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 's256');
    const code = await obtain(url.href);
    if (typeof code !== 'string' || !codePattern.test(code)) throw new Failure('login_cancelled');
    return this.exchange('pkce', { auth_code: code, code_verifier: verifier });
  }

  async verify(session) {
    const user = await this.request('/auth/v1/user', { token: session.access });
    const failure = user.authFailure([401, 403, 404]);
    if (failure) throw failure;
    const person = user.value();
    if (!isObject(person) || typeof person.id !== 'string') throw new Failure('invalid_session');
    const owner = await this.request('/rest/v1/rpc/is_site_owner', { token: session.access, body: {} });
    if (owner.value() !== true) throw new Failure('not_owner');
  }

  async revoke(session) {
    const response = await this.request('/auth/v1/logout?scope=local', { token: session.access, body: {} });
    const failure = response.authFailure([401, 403, 404]);
    if (failure) throw failure;
    if (!response.ok) throw new Failure('revocation_unconfirmed');
  }
}

/** A stored session as this device saved it, or session_unreadable. */
export function parseSession(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Failure('session_unreadable');
  }
  if (!isObject(value) || typeof value.access !== 'string' || typeof value.refresh !== 'string' || typeof value.expires !== 'number'
    || typeof value.origin !== 'string' || typeof value.key !== 'string') throw new Failure('session_unreadable');
  return value;
}
