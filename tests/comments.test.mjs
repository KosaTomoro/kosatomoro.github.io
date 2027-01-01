import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  COMMENT_LIMITS,
  formatCommentDate,
  isMissingCommentsTable,
  safeHttpUrl,
  validateCommentInput,
} from '../src/lib/article-comments.ts';

test('safeHttpUrl accepts http(s) URLs and rejects unsafe schemes or malformed values', () => {
  assert.equal(safeHttpUrl('https://kosatomoro.space/blog/'), 'https://kosatomoro.space/blog/');
  assert.equal(safeHttpUrl('  http://example.com  '), 'http://example.com/');
  for (const bad of ['', '   ', 'javascript:alert(1)', 'data:text/html,hi', '/relative/path', 'ftp://example.com', 'https://bad host.example']) {
    assert.equal(safeHttpUrl(bad), null, `should reject ${JSON.stringify(bad)}`);
  }
  assert.equal(safeHttpUrl('https://example.com/' + 'a'.repeat(COMMENT_LIMITS.url)), null);
});

test('validateCommentInput trims valid inputs and reports specific field errors', () => {
  const valid = validateCommentInput({
    name: '  Kosa Reader  ',
    url: '  https://example.com  ',
    email: '  reader@example.com  ',
    body: '  很棒的文章！\n期待下一篇。  ',
  });
  assert.deepEqual(valid, {
    ok: true,
    data: {
      author_name: 'Kosa Reader',
      author_url: 'https://example.com/',
      author_email: 'reader@example.com',
      body: '很棒的文章！\n期待下一篇。',
    },
  });

  const minimal = validateCommentInput({ name: '访客', body: 'Hello' });
  assert.deepEqual(minimal, {
    ok: true,
    data: { author_name: '访客', author_url: null, author_email: null, body: 'Hello' },
  });

  assert.deepEqual(validateCommentInput({ name: '   ', body: 'Hello' }), { ok: false, field: 'name', code: 'missing' });
  assert.deepEqual(validateCommentInput({ name: 'a'.repeat(COMMENT_LIMITS.name + 1), body: 'Hello' }), { ok: false, field: 'name', code: 'too_long' });
  assert.deepEqual(validateCommentInput({ name: 'A', url: 'javascript:alert(1)', body: 'Hello' }), { ok: false, field: 'url', code: 'invalid' });
  assert.deepEqual(validateCommentInput({ name: 'A', email: 'not-an-email', body: 'Hello' }), { ok: false, field: 'email', code: 'invalid' });
  assert.deepEqual(validateCommentInput({ name: 'A', body: '  \n  ' }), { ok: false, field: 'body', code: 'missing' });
  assert.deepEqual(validateCommentInput({ name: 'A', body: '字'.repeat(COMMENT_LIMITS.body + 1) }), { ok: false, field: 'body', code: 'too_long' });
});

test('isMissingCommentsTable distinguishes pending migration from transient server errors', () => {
  assert.equal(isMissingCommentsTable(404, null), true);
  assert.equal(isMissingCommentsTable(400, { code: '42P01' }), true);
  assert.equal(isMissingCommentsTable(400, { code: 'PGRST205', message: "Could not find the table 'public.post_comments' in the schema cache" }), true);
  assert.equal(isMissingCommentsTable(500, { code: 'XX000', message: 'internal error' }), false);
  assert.equal(isMissingCommentsTable(503, null), false);
});

test('formatCommentDate renders readable localized timestamps in Asia/Shanghai', () => {
  const zh = formatCommentDate('2026-12-31T16:30:00Z', 'zh');
  const en = formatCommentDate('2026-12-31T16:30:00Z', 'en');
  assert.match(zh, /2027/);
  assert.match(en, /2027/);
  assert.equal(formatCommentDate('not-a-date', 'en'), '');
});

test('post_comments migration is idempotent, enables RLS, protects author_email and restricts DELETE to owner', () => {
  const sql = readFileSync(resolve('supabase/migrations/20270101000000_post_comments.sql'), 'utf8');
  assert.match(sql, /create table if not exists public\.post_comments/i);
  assert.match(sql, /alter table public\.post_comments enable row level security/i);
  assert.match(sql, /grant select \(id, post_slug, author_name, author_url, body, locale, created_at\)\s+on table public\.post_comments to anon, authenticated/i);
  assert.doesNotMatch(sql, /grant select\b[^;]*author_email/i, 'author_email must never be selectable publicly');
  assert.match(sql, /for delete to authenticated[\s\S]*public\.is_ideas_owner\(\)/i);
  assert.match(sql, /drop policy if exists/i);
});
