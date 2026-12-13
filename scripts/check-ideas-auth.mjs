// Check that Supabase will send the author back to the Ideas editor after GitHub sign-in.
//
// Supabase only returns to addresses on the project's redirect allowlist. Any other
// address silently falls back to the project's Site URL, so the author lands on the
// home page signed out. That is configuration in the Supabase dashboard, invisible to
// the build, and it broke once when the domain moved. This script asks Supabase where a
// cancelled sign-in would land: it starts a GitHub sign-in, then makes the request GitHub
// makes when the author clicks Cancel. No account is needed and nothing is stored apart
// from Supabase's short-lived sign-in record.
//
// Usage: PUBLIC_SUPABASE_URL=… npm run check:ideas-auth (also read from .env).
// The Supabase URL is never printed.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { site } from '../src/config.ts';

if (!process.env.PUBLIC_SUPABASE_URL && existsSync('.env')) process.loadEnvFile('.env');
const supabaseUrl = process.env.PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, '');
if (!supabaseUrl) {
  console.log('Skipped: PUBLIC_SUPABASE_URL is not set, so Ideas sign-in is not configured.');
  process.exit(0);
}

// One editor writes both languages; the retired English address only forwards to it.
const editors = ['/ideas/admin/'].map((path) => new URL(path, site.url).href);
const withoutParams = (address) => {
  const url = new URL(address);
  return url.origin + url.pathname;
};

async function landingAfterCancel(redirectTo) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authorize = new URL(`${supabaseUrl}/auth/v1/authorize`);
  authorize.search = new URLSearchParams({
    provider: 'github', redirect_to: redirectTo, code_challenge: challenge, code_challenge_method: 's256',
  }).toString();
  const start = await fetch(authorize, { redirect: 'manual' });
  const provider = start.headers.get('location');
  const state = provider && new URL(provider).searchParams.get('state');
  if (start.status !== 302 || !state) {
    throw new Error(`Supabase did not start a GitHub sign-in (HTTP ${start.status}). Is the GitHub provider enabled?`);
  }
  const callback = new URL(`${supabaseUrl}/auth/v1/callback`);
  callback.search = new URLSearchParams({
    error: 'access_denied', error_description: 'Redirect check', state,
  }).toString();
  const back = await fetch(callback, { redirect: 'manual' });
  const landing = back.headers.get('location');
  if (!landing) throw new Error(`Supabase did not redirect after a cancelled sign-in (HTTP ${back.status}).`);
  return withoutParams(landing);
}

const problems = [];
for (const editor of editors) {
  const landing = await landingAfterCancel(editor);
  if (landing === editor) console.log(`ok   ${editor}`);
  else {
    console.log(`FAIL ${editor} -> ${landing}`);
    problems.push(`Supabase does not allow ${editor} and sends the author to ${landing} instead.`);
  }
}

// An address that can never be on the allowlist shows the Site URL fallback.
const fallback = await landingAfterCancel('https://example.invalid/');
const expectedSite = withoutParams(site.url);
if (fallback !== expectedSite) {
  console.log(`FAIL Site URL is ${fallback}`);
  problems.push(`The Supabase Site URL is ${fallback}; it should be ${site.url}.`);
} else console.log(`ok   Site URL ${fallback}`);

if (problems.length) {
  console.error(`\n${problems.join('\n')}\n\nFix it in Supabase: Authentication → URL Configuration. Set Site URL to ${site.url} and add the editor address above to Redirect URLs.`);
  process.exit(1);
}
console.log('Ideas sign-in returns to the editor.');
