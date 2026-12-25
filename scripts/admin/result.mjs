export class Failure extends Error {
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

export function requireInput(condition, code = 'invalid_input', detail) {
  if (!condition) throw new Failure(code, detail);
}

export function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function only(value, fields) {
  requireInput(object(value) && Object.keys(value).every(key => fields.includes(key)), 'invalid_fields');
}

export const uncertain = new Set(['network', 'service_unavailable', 'rate_limited', 'outcome_unknown',
  'record_failed', 'in_progress', 'busy', 'session_busy', 'bad_response', 'broker_error']);

export function exitCode(result) {
  if (result.ok) return 0;
  if (result.pending || uncertain.has(result.error)) return 5;
  if (/^(login_|not_owner|session_expired|keychain_|already_signed_in|revocation_|callback_|browser_)/.test(result.error)) return 3;
  if (/conflict|drafts_changed|already_exists|no_changes|not_found|version_required|superseded/.test(result.error)) return 4;
  if (/^(invalid_|usage|unsupported|build_|mac_required|node_|image_|missing_|article_|unexpected_)/.test(result.error)) return 2;
  return 1;
}
