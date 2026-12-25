// Drive the site's browser scripts in headless Chrome.
//
// First the scripts every visitor runs: the theme and shortcut setting of a page restored
// from the back/forward cache, the search Retry button, the copy buttons on an article, and
// the video covers on the Curiosities page.
// Then the Ideas pages, against a local stand-in for Supabase.
//
// The real service sits behind GitHub, so the stand-in plays both parts: /authorize sends
// the browser straight back the way GitHub and Supabase would, /token checks the PKCE
// verifier, and the REST endpoints keep a small in-memory table of ideas. The public
// timeline only reads: a failed read, and a database without the English column yet. The
// editor is where the author signs in: the path from "Sign in with GitHub" to the owner
// panel, reopening it while signed in, sign-out, a sign-in cancelled on GitHub or failing
// at the code exchange, an account without editing access, a failed load, and saving,
// switching and deleting drafts, with the question asked before unsaved text is dropped, and
// publishing, translating and deleting published ideas.
// The editor is now the Ideas section of the owner's console, so then the console itself: its
// sections, unsaved idea text when leaving Ideas, the overview against a stand-in for GitHub's
// API (Chrome hands api.github.com requests to this script) in each state it can be in, its
// policy refusing injected scripts, its refusal to run framed, and signing out everywhere.
// Last, publishing from the console: List100 before the owner's setup (no migration, no function, no App), then
// editing with autosave, two tabs, publishing, a failed check undone and run again, a conflict with main, and the
// overview's warning about a commit from neither a pull request nor the console. The publish function is the real
// one (supabase/functions/console-publish/handler.ts) behind the Supabase stand-in, with the console's tables and a
// GitHub of its own from tests/console-stand-ins.mjs; the runs the console reads anonymously follow its commits.
// Pages restored from the back/forward cache are checked where Chrome restores them.
// Whether the real Supabase project allows the production addresses is checked by
// check-ideas-auth.mjs.
//
// Uses an isolated copy of the project, like test-content.mjs, and no extra packages:
// Chrome is driven over the DevTools protocol with Node's built-in WebSocket.
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, extname, normalize, delimiter, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { linkNodeModules } from './link-node-modules.mjs';
import { createConsoleDatabase, createGitHubStandIn } from '../tests/console-stand-ins.mjs';
import { createHandler } from '../supabase/functions/console-publish/handler.ts';
import { checkAvatar } from '../supabase/functions/console-publish/images.ts';

const chrome = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ...['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
    .flatMap((name) => (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, name))),
].find((path) => path && existsSync(path));
if (!chrome) {
  if (process.env.CI) throw new Error('The browser test needs Chrome or Chromium in CI; set CHROME_PATH.');
  console.log('Browser test skipped: no Chrome or Chromium found (set CHROME_PATH to run it).');
  process.exit(0);
}

// The raw bytes: a cover upload is an image, which a text decoding would spoil.
const readBody = (request) => new Promise((done) => {
  const chunks = [];
  request.on('data', (chunk) => { chunks.push(chunk); });
  request.on('end', () => done(Buffer.concat(chunks)));
});
const listen = (server) => new Promise((done) => {
  server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}`));
});
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// --- Stand-in for Supabase -------------------------------------------------------------
const requests = [];
// stay: show a page on /authorize instead of redirecting, like GitHub waiting for the user.
// failTokens counts error responses for the next code exchanges.
const auth = { owner: true, cancel: false, stay: false, challenge: '', failTokens: 0, signedInHoursAgo: 0 };
// english: false is a database the English migration has not reached, where PostgREST
// rejects body_en as an undefined column. The failure queues answer the next reads of
// published ideas and of drafts with an error.
const database = { english: true };
const readFailures = { published: [], drafts: [] };
const ideas = [];
const code = 'test-auth-code';
const user = {
  id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated',
  email: 'author@example.com', app_metadata: { provider: 'github' }, user_metadata: { user_name: 'fixture-owner' },
  created_at: '2026-01-01T00:00:00Z',
};
const base64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function session() {
  const now = Math.floor(Date.now() / 1000);
  // The session's sign-in time (amr), which the publish function reads before a deletion.
  const claims = { sub: user.id, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600, session_id: 'test', amr: [{ method: 'oauth', timestamp: now - auth.signedInHoursAgo * 3600 }] };
  return {
    access_token: `${base64({ alg: 'HS256', typ: 'JWT' })}.${base64(claims)}.signature`,
    token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'test-refresh-token', user,
  };
}

// The ideas table as PostgREST serves it: the published timeline or the owner's drafts. A
// later page of the timeline continues after the last idea it showed, with the `or` filter
// ideas-timeline.ts writes; anything else there is answered as a bad request.
const newestPublished = (a, b) => b.published_at.localeCompare(a.published_at) || b.id.localeCompare(a.id);
function selectIdeas(params) {
  const columns = params.get('select').split(',');
  const published = params.get('published_at') === 'not.is.null';
  const newest = published ? newestPublished : (a, b) => b.updated_at.localeCompare(a.updated_at);
  let rows = ideas.filter((idea) => !idea.deleted_at && (idea.published_at !== null) === published);
  // The console's counts: published ideas with an English version.
  if (params.get('body_en') === 'not.is.null') rows = rows.filter((idea) => idea.body_en);
  if (params.has('or')) {
    const after = params.get('or').match(/^\(published_at\.lt\.([^,()]+),and\(published_at\.eq\.\1,id\.lt\.([^,()]+)\)\)$/);
    if (!after) return null;
    const [, at, id] = after;
    rows = rows.filter((idea) => idea.published_at < at || (idea.published_at === at && idea.id < id));
  }
  return rows.sort(newest).slice(0, Number(params.get('limit') ?? Infinity))
    .map((idea) => Object.fromEntries(columns.map((column) => [column, idea[column]])));
}

// Mirrors write_idea in supabase/migrations: a new id inserts, a matching revision of a
// draft updates, anything else is a conflict. A call without p_body_en clears the English
// version, as the deployed function does.
function writeIdea({ p_id, p_body, p_publish, p_revision, p_body_en }) {
  let idea = ideas.find((item) => item.id === p_id);
  if (p_revision === null ? idea : !idea || idea.revision !== p_revision || idea.published_at) return null;
  if (!idea) ideas.push(idea = { id: p_id, revision: 0, deleted_at: null });
  const now = new Date().toISOString();
  return Object.assign(idea, {
    body: p_body, body_en: p_body_en ?? null, revision: idea.revision + 1, updated_at: now, published_at: p_publish ? now : null,
  });
}

// --- Stand-ins for publishing ----------------------------------------------------------------
// What the owner has set up: the console's migration, the deployed function, and the App's secrets in it. Until the
// last part of this test, none of it: the console must behave as it does before the owner's setup.
const setUp = { migration: false, function: false, app: false };
const consoleDatabase = createConsoleDatabase();
const consoleRpcs = new Set(['save_console_draft', 'delete_console_draft', 'restore_console_draft', 'begin_console_publish', 'stage_console_publish',
  'finish_console_publish', 'fail_console_publish', 'mark_console_unknown', 'begin_console_undo', 'stage_console_undo', 'revert_console_publish',
  'cancel_console_undo', 'set_console_rerun', 'console_capabilities']);
// The App's key exists only in this process, for this run.
const appKey = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const fixtureGoals = [
  { id: 1, status: 'done', title: { zh: '第一个目标', en: 'The first goal' }, completed: '2026-01-02' },
  { id: 2, status: 'todo', title: { zh: '第二个目标', en: 'The second goal' } },
  { id: 3, status: 'doing', title: { zh: '第三个目标', en: 'The third goal' } },
  { id: 4, status: 'todo', title: { zh: '下线的目标', en: 'A goal taken offline' }, hidden: true },
];
const goalsText = (goals) => `${JSON.stringify(goals, null, 2)}\n`;
// The fixture videos (the build's copy has the same two, with these covers) and facts: never the site's real ones.
const fixtureCover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const fixtureVideos = ['browserVid1', 'browserVid2'].map((youtube, index) => ({
  youtube, date: `2026-02-0${index + 1}`, duration: '1:00', cover: `/images/videos/${youtube}.png`,
  zh: { tag: '夹具', title: `浏览器视频 ${index + 1}` }, en: { tag: 'Fixture', title: `Browser video ${index + 1}` },
}));
const fixtureFacts = [2, 1].map((id) => ({
  id, date: `2026-02-0${id}`,
  zh: { topic: '夹具', title: `浏览器小知识 ${id}`, body: `第 ${id} 条的正文。` }, en: { topic: 'Fixture', title: `Browser fact ${id}`, body: `Body of fact ${id}.` },
}));
// The stand-in profile, never the site's own, with an avatar of its own in all three formats.
const fixtureProfile = {
  tagline: { zh: '浏览器夹具', en: 'Browser fixture' },
  description: { zh: '夹具网站的简介。', en: 'A fixture site for the browser test.' },
  motto: 'Fixture motto.',
  personalLine: { zh: '夹具短句。', en: 'Fixture line.' },
  welcome: { zh: '欢迎来到夹具。', en: 'Welcome to the fixture.' },
  intro: { zh: ['第一段夹具简介。', '第二段。'], en: ['The first fixture paragraph.', 'The second.'] },
  avatar: { jpg: '/images/avatar.jpg', webp: '/images/avatar.webp', avif: '/images/avatar.avif', size: 400 },
  birth: '2001-02',
  experience: [
    { start: '2025-03', end: '2026-12', company: 'Fixture Co', status: 'Full-time', role: 'Engineer' },
    { start: '2024-01', end: '2025-02', company: 'Fixture Lab', status: 'Intern', role: 'Researcher' },
  ],
};
const appGitHub = createGitHubStandIn({
  repository: 'KosaTomoro/kosatomoro.github.io', appId: '424242', publicKey: appKey.publicKey, first: 'Start the fixture site (#1)',
  files: {
    'src/data/list100.json': goalsText(fixtureGoals),
    'src/data/videos.json': goalsText(fixtureVideos),
    'src/data/curiosities.json': goalsText(fixtureFacts),
    'public/images/videos/browserVid1.png': fixtureCover,
    'public/images/videos/browserVid2.png': fixtureCover,
    'src/data/profile.json': goalsText(fixtureProfile),
    'public/images/avatar.jpg': fixtureCover,
    'public/images/avatar.webp': fixtureCover,
    'public/images/avatar.avif': fixtureCover,
    'src/content/blog/browser-fixture.md': '---\ntitle: "Browser fixture"\ndescription: "Browser test fixture"\ndate: "2026-02-01"\ncategory: 技术\ntags: [fixture-tag]\ndraft: false\n---\n\n## Code\n\n```js\nconsole.log("copied");\n```\n',
    'src/content/blog/offline-fixture.md': '---\ntitle: "Offline fixture"\ndescription: "An article taken offline"\ndate: "2026-01-20"\ncategory: 生活\ntags: []\ndraft: true\n---\n\nText of an article taken offline.\n',
    'public/images/posts/offline-fixture/figure.png': fixtureCover,
    'src/data/tags.json': '{}\n',
  },
});
// An earlier version of the fixture article, so its history has two commits.
appGitHub.addCommit('Edit the browser fixture (#2)', { 'src/content/blog/browser-fixture.md': appGitHub.head().tree.get('src/content/blog/browser-fixture.md').replace('Browser test fixture', 'The browser test fixture') });
// How the next run of a console commit ends (success, failure, or guard: held back by the console guard); a run asked
// to run again succeeds. drop: how many answers to a publish or an undo the browser loses, after the function ran;
// dropped counts them.
const runPlan = { next: 'success' };
const functionAnswers = { drop: 0, dropped: 0 };
let consoleFunction = async (_request) => new Response(null, { status: 503 });

const supabase = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const raw = await readBody(request);
  const body = raw.toString('utf8');
  // The publish function as Supabase serves it: before it is deployed, a 404 without CORS headers, which the browser
  // cannot read; once it is, the real handler, which answers CORS itself.
  if (url.pathname === '/functions/v1/console-publish') {
    requests.push({ method: request.method, path: url.pathname, query: {}, body, apikey: request.headers.apikey, authorization: request.headers.authorization });
    if (!setUp.function) return response.writeHead(404, { 'Content-Type': 'application/json' }).end('{"code":"NOT_FOUND","message":"Requested function was not found"}');
    const headers = new Headers(Object.entries(request.headers).filter(([, value]) => typeof value === 'string'));
    const answer = await consoleFunction(new Request(`http://127.0.0.1${request.url}`, { method: request.method, headers, body: request.method === 'POST' ? body : undefined }));
    if (request.method === 'POST' && functionAnswers.drop > 0 && ['publish', 'undo'].includes(JSON.parse(body || '{}').action)) {
      // The function did its work; its answer breaks off on the way. The headers and part of the body go out first:
      // with nothing received, Chrome would quietly send the request again on a fresh connection.
      functionAnswers.drop -= 1;
      functionAnswers.dropped += 1;
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      response.write('{"ok":');
      return setTimeout(() => request.socket.destroy(), 50);
    }
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    return response.end(Buffer.from(await answer.arrayBuffer()));
  }
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PATCH, DELETE, OPTIONS');
  // PostgREST reports a count in Content-Range, which supabase-js reads.
  response.setHeader('Access-Control-Expose-Headers', 'Content-Range');
  response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] ?? '*');
  if (request.method === 'OPTIONS') return response.writeHead(204).end();
  requests.push({
    method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body,
    apikey: request.headers.apikey, authorization: request.headers.authorization,
  });
  const json = (status, value) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  switch (url.pathname) {
    case '/auth/v1/authorize': {
      auth.challenge = url.searchParams.get('code_challenge') ?? '';
      if (auth.stay) return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Authorize</title><p>Authorize the Ideas editor</p>');
      const back = new URL(url.searchParams.get('redirect_to') ?? 'about:blank');
      if (auth.cancel) {
        back.searchParams.set('error', 'access_denied');
        back.searchParams.set('error_description', 'The user cancelled the sign-in');
      } else back.searchParams.set('code', code);
      return response.writeHead(302, { Location: back.href }).end();
    }
    case '/auth/v1/token': {
      const grant = JSON.parse(body || '{}');
      if (url.searchParams.get('grant_type') === 'pkce') {
        if (auth.failTokens > 0) {
          auth.failTokens -= 1;
          return json(400, { code: 400, error_code: 'flow_state_expired', msg: 'invalid flow state, flow state has expired' });
        }
        const challenge = createHash('sha256').update(grant.code_verifier ?? '').digest('base64url');
        if (grant.auth_code !== code || challenge !== auth.challenge) {
          return json(400, { code: 400, error_code: 'bad_code_verifier', msg: 'code challenge does not match previously saved code verifier' });
        }
      }
      return json(200, session());
    }
    case '/auth/v1/logout': return response.writeHead(204).end();
    // Mirrors translate_idea: the English text of a published idea, its Chinese text unchanged.
    case '/rest/v1/rpc/translate_idea': {
      const { p_id, p_body_en } = JSON.parse(body);
      const idea = ideas.find((item) => item.id === p_id && item.published_at && !item.deleted_at);
      if (!idea) return json(409, { code: '40001', message: 'The idea is not published' });
      Object.assign(idea, { body_en: p_body_en, revision: idea.revision + 1 });
      return json(200, idea);
    }
    // Mirrors delete_published_idea: the idea stays in the table, hidden from everyone.
    case '/rest/v1/rpc/delete_published_idea': {
      const { p_id } = JSON.parse(body);
      const idea = ideas.find((item) => item.id === p_id && item.published_at);
      if (idea) idea.deleted_at = new Date().toISOString();
      return response.writeHead(204).end();
    }
    case '/auth/v1/user': return json(200, user);
    case '/rest/v1/rpc/is_ideas_owner': return json(200, auth.owner);
    case '/rest/v1/rpc/is_site_owner':
      return setUp.migration ? json(200, auth.owner) : json(404, { code: 'PGRST202', message: 'Could not find the function public.is_site_owner without parameters in the schema cache' });
    case '/rest/v1/rpc/write_idea': {
      const saved = writeIdea(JSON.parse(body));
      return saved ? json(200, saved) : json(409, { code: '40001', message: 'The draft changed or was published' });
    }
    // Mirrors delete_draft_idea: a draft is removed for good, a published idea is no longer a draft.
    case '/rest/v1/rpc/delete_draft_idea': {
      const { p_id } = JSON.parse(body);
      const index = ideas.findIndex((idea) => idea.id === p_id && !idea.deleted_at);
      if (index >= 0 && ideas[index].published_at) return json(409, { code: '40001', message: 'The idea is no longer a draft' });
      if (index >= 0) ideas.splice(index, 1);
      return response.writeHead(204).end();
    }
    case '/rest/v1/ideas': {
      const failure = readFailures[url.searchParams.get('published_at') === 'not.is.null' ? 'published' : 'drafts'].shift();
      if (failure) return json(...failure);
      if (!database.english && url.searchParams.get('select').split(',').includes('body_en')) {
        return json(400, { code: '42703', details: null, hint: null, message: 'column ideas.body_en does not exist' });
      }
      const rows = selectIdeas(url.searchParams);
      if (!rows) return json(400, { code: 'PGRST100', message: `Unexpected filter ${url.searchParams.get('or')}` });
      // A count (the console's overview) is a HEAD request asking for count=exact.
      if (request.method === 'HEAD' && /count=exact/.test(request.headers.prefer ?? '')) {
        return response.writeHead(200, { 'Content-Range': rows.length ? `0-${rows.length - 1}/${rows.length}` : `*/0` }).end();
      }
      return json(200, rows);
    }
    default: {
      if (url.pathname.startsWith('/storage/v1/object/')) {
        if (!setUp.migration) return json(400, { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' });
        const answer = consoleDatabase.storage(request.method, url.pathname, {
          owner: auth.owner, type: request.headers['content-type'],
          body: request.method === 'POST' ? raw : request.method === 'DELETE' && body ? JSON.parse(body) : undefined,
        });
        if (answer.bytes) return response.writeHead(200, { 'Content-Type': answer.type }).end(answer.bytes);
        return json(answer.status, answer.body);
      }
      // The console's tables and functions: PostgREST's answers before the migration, and the stand-in's after it.
      const call = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1];
      const table = url.pathname.match(/^\/rest\/v1\/(console_drafts|console_publishes)$/)?.[1];
      if ((call && consoleRpcs.has(call)) || table) {
        if (!setUp.migration) return json(404, call ? { code: 'PGRST202', message: `Could not find the function public.${call} in the schema cache` } : { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` });
        if (!auth.owner) return call ? json(403, { code: '42501', message: 'Console owner access required' }) : json(200, []);
        const answer = call ? consoleDatabase.rpc(call, JSON.parse(body || '{}')) : consoleDatabase.select(table, url.searchParams);
        // A function the database does not have (the Phase 2 database has no console_capabilities), as PostgREST says it.
        if (!answer) return json(404, { code: 'PGRST202', message: `Could not find the function public.${call} in the schema cache` });
        return answer.body === null ? response.writeHead(answer.status).end() : json(answer.status, answer.body);
      }
      return json(404, { message: `Unexpected request ${request.method} ${url.pathname}` });
    }
  }
});
const supabaseUrl = await listen(supabase);

// --- Stand-in for YouTube -------------------------------------------------------------
// A video's title comes from YouTube's oEmbed answer and its cover from its thumbnail. Chrome hands every request to a
// YouTube address to this script (the Fetch domain): it answers those two for the fixture video, refuses anything else
// and notes it, so nothing ever reaches YouTube (youtube.unexpected must stay empty). The thumbnail is a JPEG the test
// draws in the page, so it is a real image the console can decode.
const youtube = { answered: [], unexpected: [], thumbnail: null };
const youtubeTitles = { browserVid3: '替身视频的 YouTube 标题' };
const youtubeHosts = /^(?:[\w-]+\.)*(?:youtube\.com|youtube-nocookie\.com|ytimg\.com|googlevideo\.com|youtu\.be)$/;
function youtubeAnswer(url) {
  const cors = { 'Access-Control-Allow-Origin': '*' };
  if (url.hostname === 'www.youtube.com' && url.pathname === '/oembed') {
    const id = new URL(url.searchParams.get('url') ?? 'about:blank').searchParams.get('v');
    youtube.answered.push(`oembed ${id}`);
    return youtubeTitles[id]
      ? { status: 200, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: youtubeTitles[id], type: 'video', author_name: 'Fixture' }) }
      : { status: 404, headers: cors, body: 'Not Found' };
  }
  const thumbnail = url.hostname === 'i.ytimg.com' && url.pathname.match(/^\/vi\/([\w-]{11})\/(maxresdefault|sddefault|hqdefault)\.jpg$/);
  if (thumbnail) {
    youtube.answered.push(`thumbnail ${thumbnail[1]} ${thumbnail[2]}`);
    return youtubeTitles[thumbnail[1]] && youtube.thumbnail
      ? { status: 200, headers: { ...cors, 'Content-Type': 'image/jpeg' }, body: youtube.thumbnail }
      : { status: 404, headers: cors, body: 'Not Found' };
  }
  youtube.unexpected.push(url.href);
  return null;
}

// --- Stand-in for GitHub's API ---------------------------------------------------------
// The console reads its deploy runs from api.github.com. Chrome hands those requests to this script instead (the
// DevTools Fetch domain), so the page keeps its real address and policy and nothing reaches GitHub. Scenarios: main
// live after a successful run, a newer commit whose checks failed, no network, and the anonymous hour's allowance
// used up. Each read is logged, to check that the console stays well inside that allowance.
const github = { scenario: 'live', reads: [] };
const repository = 'KosaTomoro/kosatomoro.github.io';
const sha = (digit) => digit.repeat(40);
const later = (iso, seconds) => new Date(Date.parse(iso) + seconds * 1000).toISOString();
const githubRun = (id, head, title, created, seconds, conclusion = 'success') => ({
  id, display_title: title, head_sha: head, event: 'push', status: 'completed', conclusion,
  created_at: created, updated_at: later(created, seconds), html_url: `https://github.com/${repository}/actions/runs/${id}`,
});
const githubJob = (name, started, seconds, conclusion = 'success', failedStep = null) => ({
  name, status: 'completed', conclusion, started_at: started, completed_at: later(started, seconds),
  steps: [{ name: 'Set up job', conclusion: 'success' }, { name: failedStep ?? 'Run npm run verify', conclusion: failedStep ? 'failure' : conclusion }],
});
const liveRuns = [
  githubRun(103, sha('a'), 'Open the console with the deploy state', '2026-12-23T13:22:36Z', 117),
  githubRun(102, sha('b'), 'Keep site content in checked data files', '2026-12-23T12:42:35Z', 106),
];
const liveJobs = [githubJob('build', '2026-12-23T13:22:43Z', 53), githubJob('deploy', '2026-12-23T13:23:40Z', 32), githubJob('sign-in-check', '2026-12-23T13:24:15Z', 10)];
const scenarios = {
  live: { main: sha('a'), runs: liveRuns, jobs: { 103: liveJobs }, keepAlive: githubRun(201, sha('a'), 'Keep Supabase awake', '2026-12-23T02:23:05Z', 9) },
  failed: {
    main: sha('c'),
    runs: [githubRun(104, sha('c'), 'Change something the checks refuse', '2026-12-23T14:02:10Z', 81, 'failure'), ...liveRuns],
    jobs: {
      104: [githubJob('build', '2026-12-23T14:02:16Z', 70, 'failure', 'Run npm run verify'),
        { name: 'deploy', status: 'completed', conclusion: 'skipped', started_at: null, completed_at: null, steps: [] },
        { name: 'sign-in-check', status: 'completed', conclusion: 'skipped', started_at: null, completed_at: null, steps: [] }],
      103: liveJobs,
    },
    keepAlive: null,
  },
};
// A commit on main as GitHub's commits list describes it: who wrote it, and whether GitHub (web-flow) made and signed it.
const restCommit = ({ sha: id, message, date, author = 'fixture-owner', committer = 'web-flow' }) => ({
  sha: id, commit: { message, committer: { date }, verification: { verified: committer === 'web-flow' } },
  author: { login: author, type: author.endsWith('[bot]') ? 'Bot' : 'User' }, committer: { login: committer },
});
scenarios.live.commits = [restCommit({ sha: sha('a'), message: 'Open the console with the deploy state (#9)', date: '2026-12-23T13:22:30Z' })];
scenarios.failed.commits = [restCommit({ sha: sha('c'), message: 'Change something the checks refuse (#10)', date: '2026-12-23T14:02:05Z' }), ...scenarios.live.commits];
// Publishing: main is the App's GitHub stand-in, and every commit on it gets a run, finished by the time anyone asks,
// as runPlan says; a run asked to run again succeeds.
const successJobs = (started) => [githubJob('build', started, 53), githubJob('deploy', later(started, 57), 30), githubJob('sign-in-check', later(started, 90), 10)];
const guardStep = 'Check that a console push changes only console content';
const failedJobs = (started, step = 'Run npm run verify') => [githubJob('build', started, 70, 'failure', step),
  { name: 'deploy', status: 'completed', conclusion: 'skipped', started_at: null, completed_at: null, steps: [] },
  { name: 'sign-in-check', status: 'completed', conclusion: 'skipped', started_at: null, completed_at: null, steps: [] }];
function publishingScenario() {
  for (const commit of appGitHub.commits) {
    if ([...appGitHub.runs.values()].some((run) => run.head_sha === commit.oid)) continue;
    const id = 900 + appGitHub.runs.size;
    const fromConsole = commit.author === 'console-app[bot]';
    const plan = fromConsole ? runPlan.next : 'success';
    if (fromConsole) runPlan.next = 'success';
    const conclusion = plan === 'success' ? 'success' : 'failure';
    appGitHub.runs.set(id, { ...githubRun(id, commit.oid, commit.message.split('\n')[0], commit.date, conclusion === 'success' ? 120 : 75, conclusion), run_attempt: 1, failedStep: plan === 'guard' ? guardStep : undefined });
  }
  const runs = [...appGitHub.runs.values()].map((run) => (run.status === 'queued' ? Object.assign(run, { status: 'completed', conclusion: 'success' }) : run)).reverse();
  return {
    main: appGitHub.head().oid, runs, keepAlive: scenarios.live.keepAlive,
    jobs: Object.fromEntries(runs.map((run) => [run.id, run.conclusion === 'success' ? successJobs(later(run.created_at, 6)) : failedJobs(later(run.created_at, 6), run.failedStep)])),
    commits: [...appGitHub.commits].reverse().slice(0, 10).map((commit) => restCommit({ sha: commit.oid, message: commit.message, date: commit.date, author: commit.author, committer: commit.committer })),
  };
}
function githubAnswer(url) {
  const reset = Math.floor(Date.now() / 1000) + 30 * 60;
  const headers = {
    'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag, Link, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset',
    'X-RateLimit-Limit': '60', 'X-RateLimit-Remaining': github.scenario === 'limited' ? '0' : '52', 'X-RateLimit-Reset': String(reset),
    'Content-Type': 'application/json; charset=utf-8',
  };
  if (github.scenario === 'limited') return { status: 403, headers, body: { message: 'API rate limit exceeded for 127.0.0.1.' } };
  const scenario = github.scenario === 'publishing' ? publishingScenario() : scenarios[github.scenario];
  const path = url.pathname.replace(`/repos/${repository}`, '');
  if (path === '/actions/workflows/deploy.yml/runs') return { status: 200, headers, body: { total_count: scenario.runs.length, workflow_runs: scenario.runs } };
  // An article's history: the commits that changed a file, newest first; and a file as a commit has it, raw.
  if (path === '/commits' && url.searchParams.get('path')) {
    const file = url.searchParams.get('path');
    return { status: 200, headers, body: [...appGitHub.commits].reverse().filter((commit) => commit.paths.includes(file)).map((commit) => restCommit({ sha: commit.oid, message: commit.message, date: commit.date, author: commit.author, committer: commit.committer })) };
  }
  const contents = path.match(/^\/contents\/(.+)$/);
  if (contents) {
    const commit = appGitHub.commits.find((item) => item.oid === url.searchParams.get('ref'));
    const file = contents[1].split('/').map(decodeURIComponent).join('/');
    if (!commit?.tree.has(file)) return { status: 404, headers, body: { message: 'Not Found' } };
    return { status: 200, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }, body: String(commit.tree.get(file)) };
  }
  if (path === '/commits' && url.searchParams.get('sha') === 'main') return { status: 200, headers, body: scenario.commits.slice(0, Number(url.searchParams.get('per_page') ?? 30)) };
  const jobs = path.match(/^\/actions\/runs\/(\d+)\/jobs$/);
  if (jobs) return { status: 200, headers, body: { total_count: 3, jobs: scenario.jobs[jobs[1]] ?? [] } };
  if (path === '/actions/workflows/keep-supabase-awake.yml/runs') {
    return scenario.keepAlive ? { status: 200, headers, body: { total_count: 1, workflow_runs: [scenario.keepAlive] } } : { status: 404, headers, body: { message: 'Not Found' } };
  }
  return { status: 404, headers, body: { message: `Unexpected request ${url.pathname}` } };
}

// --- Build an isolated copy against the stand-in ---------------------------------------
const root = resolve('.');
const work = mkdtempSync(join(tmpdir(), 'kosa-ideas-test-'));
const dist = join(work, 'dist');
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.xml': 'application/xml',
};
const pages = createServer((request, response) => {
  let file = normalize(join(dist, decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)));
  if (file !== dist && !file.startsWith(dist + sep)) return response.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) return response.writeHead(404, { 'Content-Type': types['.html'] }).end(readFileSync(join(dist, '404.html')));
  response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});

let browser;
let socket;
try {
  for (const file of ['src', 'public', 'scripts', 'package.json', 'astro.config.mjs', 'tsconfig.json']) cpSync(join(root, file), join(work, file), { recursive: true });
  // The packages, but not the checkout's Astro cache (see link-node-modules.mjs).
  linkNodeModules(root, work);
  // Fixture content only, so these checks never depend on the real posts or videos: one article with a code block
  // for the copy buttons, and two videos, with covers of their own, for the Curiosities players.
  for (const folder of ['blog', 'en']) {
    rmSync(join(work, 'src/content', folder), { recursive: true, force: true });
    mkdirSync(join(work, 'src/content', folder), { recursive: true });
  }
  for (const video of fixtureVideos) writeFileSync(join(work, `public${video.cover}`), fixtureCover);
  writeFileSync(join(work, 'src/data/profile.json'), goalsText(fixtureProfile));
  for (const path of Object.values(fixtureProfile.avatar).filter((value) => typeof value === 'string')) writeFileSync(join(work, `public${path}`), fixtureCover);
  writeFileSync(join(work, 'src/data/videos.json'), goalsText(fixtureVideos));
  writeFileSync(join(work, 'src/content/blog/browser-fixture.md'), '---\ntitle: "Browser fixture"\ndescription: "Browser test fixture"\ndate: "2026-02-01"\ncategory: 技术\ntags: [fixture-tag]\ndraft: false\n---\n\n## Code\n\n```js\nconsole.log("copied");\n```\n');
  const build = spawnSync(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build'], {
    cwd: work, encoding: 'utf8',
    // GITHUB_SHA is the commit the console says its counts come from; GitHub Actions sets its own, so pin it here to
    // the commit the GitHub stand-in reports as live.
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', PUBLIC_SUPABASE_URL: supabaseUrl, PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', GITHUB_SHA: sha('a') },
  });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const site = await listen(pages);
  // The real publish function, as Supabase would run it, answering this site's origin only.
  consoleFunction = createHandler({
    env: (name) => ({
      SUPABASE_URL: supabaseUrl, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_test' }),
      ...(setUp.app ? { CONSOLE_GITHUB_APP_ID: '424242', CONSOLE_GITHUB_PRIVATE_KEY: appKey.privateKey } : {}),
    })[name],
    origins: [site], githubApi: 'https://github.test', log: () => {},
    // GitHub's silence about a commit counts as nothing committed only after two minutes; four seconds here.
    settleAfter: 4000,
    fetch: (input, init) => (new URL(typeof input === 'string' ? input : input.url).origin === 'https://github.test' ? appGitHub.fetch(input, init) : fetch(input, init)),
  });

  // --- Chrome over the DevTools protocol -----------------------------------------------
  browser = spawn(chrome, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(work, 'chrome-profile')}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions',
    '--disable-background-networking', '--use-mock-keychain', '--password-store=basic',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const endpoint = await new Promise((done, fail) => {
    let log = '';
    const timer = setTimeout(() => fail(new Error(`Chrome did not start:\n${log}`)), 30_000);
    browser.stderr.on('data', (chunk) => {
      log += chunk;
      const match = log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timer); done(match[1]); }
    });
    browser.on('exit', (status) => { clearTimeout(timer); fail(new Error(`Chrome exited with ${status}:\n${log}`)); });
  });
  const targets = await (await fetch(`http://${new URL(endpoint).host}/json/list`)).json();
  socket = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('Could not connect to Chrome')); });
  let nextId = 0;
  const pending = new Map();
  const notCached = [];
  // Uncaught exceptions in the page, and its requests to the Supabase stand-in still waiting for an answer, reported
  // with any wait that times out.
  const pageErrors = [];
  const dialogs = [];
  const inFlight = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Fetch.requestPaused') {
      // Answered in the tab that asked: the test's own page, or a second tab (message.sessionId).
      const { requestId, request } = message.params;
      const url = new URL(request.url);
      if (youtubeHosts.test(url.hostname)) {
        const answer = youtubeAnswer(url);
        if (!answer) void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, message.sessionId);
        else {
          void send('Fetch.fulfillRequest', {
            requestId, responseCode: answer.status, responseHeaders: Object.entries(answer.headers).map(([name, value]) => ({ name, value })),
            body: Buffer.from(answer.body).toString('base64'),
          }, message.sessionId);
        }
        return;
      }
      github.reads.push(url.pathname + url.search);
      if (github.scenario === 'offline') void send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' }, message.sessionId);
      else {
        const { status, headers, body } = githubAnswer(url);
        void send('Fetch.fulfillRequest', {
          requestId, responseCode: status, responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
          body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)).toString('base64'),
        }, message.sessionId);
      }
      return;
    }
    if (message.method === 'Network.requestWillBeSent' && message.params.request.url.startsWith(supabaseUrl)) {
      inFlight.set(message.params.requestId, `${message.params.request.method} ${new URL(message.params.request.url).pathname}`);
    }
    if (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed') inFlight.delete(message.params.requestId);
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails;
      pageErrors.push(details.exception?.description?.split('\n')[0] ?? details.text);
    }
    // A native dialog (a page left with unsaved text raises one) would hold every later command: it is answered, and
    // open() fails on it.
    if (message.method === 'Page.javascriptDialogOpening') {
      dialogs.push(`${message.params.type}: ${message.params.message}`);
      void send('Page.handleJavaScriptDialog', { accept: true }, message.sessionId);
    }
    if (message.method === 'Page.backForwardCacheNotUsed') {
      notCached.push(message.params.notRestoredExplanations.map((reason) => reason.reason).join(', '));
    }
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    if (message.error) call.fail(new Error(message.error.message));
    else call.done(message.result);
  };
  const send = (method, params = {}, sessionId = undefined) => new Promise((done, fail) => {
    const id = ++nextId;
    pending.set(id, { done, fail });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  const youtubePatterns = ['*://*.youtube.com/*', '*://youtube.com/*', '*://*.youtube-nocookie.com/*', '*://*.ytimg.com/*', '*://*.googlevideo.com/*', '*://youtu.be/*']
    .map((urlPattern) => ({ urlPattern, requestStage: 'Request' }));
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.github.com/*', requestStage: 'Request' }, ...youtubePatterns] });
  async function evaluate(expression, sessionId = undefined) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  async function until(expression, label, timeout = 15_000, sessionId = undefined) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      try {
        last = await evaluate(expression, sessionId);
        if (last) return last;
      } catch (error) { last = error.message; } // The page may be between documents.
      await wait(100);
    }
    const page = await evaluate(`JSON.stringify({ url: location.href, main: document.querySelector('main')?.innerText.slice(0, 300), dialog: document.querySelector('dialog[open]')?.innerText.slice(0, 300) })`).catch((error) => error.message);
    const recent = requests.slice(-6).map((entry) => `${entry.method} ${entry.path} ${entry.body?.slice(0, 160) ?? ''}`);
    const locks = await evaluate(`navigator.locks?.query().then((state) => JSON.stringify({ held: state.held.map((lock) => lock.name), waiting: state.pending.map((lock) => lock.name) }))`).catch((error) => error.message);
    throw new Error(`Timed out waiting for ${label}. Last value: ${JSON.stringify(last)}. Page: ${page}. Page errors: ${JSON.stringify(pageErrors.slice(-5))}. Last requests to the Supabase stand-in: ${JSON.stringify(recent)}. Unanswered in the browser: ${JSON.stringify([...inFlight.values()])}. Locks: ${locks}`);
  }
  // Waits until the new document has replaced the old one, so a check never reads the page being left.
  async function open(path) {
    const asked = dialogs.length;
    // Only the hash differing would be a same-document navigation, which keeps the old document: go through a blank
    // page first, so the console loads afresh.
    if (path.includes('#')) await send('Page.navigate', { url: 'about:blank' });
    await evaluate('window.leaving = true').catch(() => {});
    await send('Page.navigate', { url: site + path });
    await until('window.leaving !== true', `${path} to replace the previous page`);
    assert.deepEqual(dialogs.slice(asked), [], `leaving the page for ${path} asked first: it held text not saved yet`);
  }
  const shown = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && !el.closest('[hidden]'); })()`;
  const text = (selector) => `document.querySelector(${JSON.stringify(selector)})?.textContent.trim()`;
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const type = (selector, value) => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const value = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
  const count = (path) => requests.filter((entry) => entry.path === path).length;
  const last = (path) => requests.findLast((entry) => entry.path === path);
  async function arrived(path, times, label) {
    const deadline = Date.now() + 5_000;
    while (count(path) < times) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
      await wait(50);
    }
  }
  // Records whether the next pageshow restores the page from the back/forward cache.
  const watchRestore = () => evaluate(`addEventListener('pageshow', (event) => { window.restoredFromCache = event.persisted; }), true`);
  const skipped = [];
  async function restoredFromCache(label) {
    if (await evaluate('window.restoredFromCache === true')) return true;
    skipped.push(`${label} (not restored from the back/forward cache${notCached.length ? `: ${notCached.at(-1)}` : ''})`);
    return false;
  }

  // --- Site scripts ----------------------------------------------------------------------
  const themeIs = (mode) => `document.documentElement.dataset.theme === '${mode}'
    && document.querySelector('meta[name="color-scheme"]').content === '${mode}'
    && getComputedStyle(document.documentElement).colorScheme === '${mode}'`;

  // A. The root opens in English and dark. A saved light theme survives reload and Back,
  //    and a restored page's toggles agree with the choices made on the page after it.
  const shortcutsPressed = `document.querySelector('.shortcut-toggle').getAttribute('aria-pressed')`;
  await open('/');
  await until(`!document.querySelector('.theme-toggle').hidden && ${shortcutsPressed} === 'true'`, 'the home page controls');
  assert.deepEqual(await evaluate(`[location.pathname, document.documentElement.lang, ${themeIs('dark')}, localStorage.getItem('theme')]`),
    ['/', 'en', true, null], 'the English home opens in dark mode without saving a preference');
  await watchRestore();
  await evaluate(`setTimeout(() => location.assign('/en/archive/')), true`);
  await until(`location.pathname === '/en/archive/' && document.readyState === 'complete'`, 'the archive');
  await click('.theme-toggle');
  await click('.shortcut-toggle');
  await until(`${themeIs('light')} && localStorage.getItem('theme') === 'light' && localStorage.getItem('shortcuts') === 'off'`, 'the light theme and no shortcuts after the toggles');
  await evaluate('window.leaving = true');
  await send('Page.reload');
  await until(`!window.leaving && document.readyState === 'complete'`, 'the reloaded archive');
  assert.ok(await evaluate(themeIs('light')), 'the reloaded page should use the saved light theme');
  await evaluate('history.back()');
  await until(`location.pathname === '/' && document.readyState === 'complete'`, 'the home page after going back');
  if (await restoredFromCache('the theme and shortcut setting of a page restored with Back')) {
    assert.ok(await evaluate(themeIs('light')), 'a restored page should follow the saved theme');
    assert.equal(await evaluate(`(() => { const toggle = document.querySelector('.theme-toggle'); return toggle.getAttribute('aria-label') === toggle.dataset.dark; })()`), true,
      'the restored toggle should offer the dark theme');
    assert.equal(await evaluate(shortcutsPressed), 'false', 'a restored page should follow the saved shortcut setting');
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true })), true`);
    await wait(300);
    assert.equal(await evaluate('location.pathname'), '/', 'a restored page should not run shortcuts that were switched off');
    await click('.theme-toggle');
    await until(`${themeIs('dark')} && localStorage.getItem('theme') === 'dark'`, 'the restored toggle switching to dark');
  }
  await evaluate(`localStorage.removeItem('theme'), localStorage.removeItem('shortcuts'), true`);

  // B. Search Retry keeps keyboard focus in the search form. This build has no Pagefind index, so every search fails.
  await open('/en/search/?q=essay');
  await until(`!!document.querySelector('#search-results button')`, 'the search Retry button');
  await evaluate(`(() => { const retry = document.querySelector('#search-results button'); retry.focus(); retry.click(); })()`);
  await until(`!!document.querySelector('#search-results button')`, 'the Retry button after the second failure');
  assert.equal(await evaluate(`document.activeElement === document.querySelector('#search-form button[type="submit"]')`), true,
    'Retry removes itself, so it should move focus to the search button instead of dropping it');

  // C. Clicking a copy button again restarts its confirmation instead of letting the first click's timer cut it short.
  await open('/blog/browser-fixture/');
  await until(`!!document.querySelector('.copy-code') && !!document.querySelector('.share-copy')`, 'the copy buttons');
  await evaluate(`Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: () => Promise.resolve() }), true`);
  const copyLabels = `[...document.querySelectorAll('.share-copy, .copy-code')].map((button) => button.textContent)`;
  const clickCopies = `document.querySelectorAll('.share-copy, .copy-code').forEach((button) => button.click())`;
  // Each button announces the copy in the role="status" element that follows it (the share
  // button) or closes its code block, and clears it with the label.
  const copyStatuses = `[document.querySelector('.share-copy').nextElementSibling, document.querySelector('.code-block > [role="status"]')].map((status) => status.textContent)`;
  const labels = await evaluate(copyLabels);
  assert.equal(labels.length, 2);
  assert.deepEqual(await evaluate(copyStatuses), ['', '']);
  await evaluate(clickCopies);
  const copied = await until(`(() => { const now = ${copyLabels}; return now.every((label, i) => label !== ${JSON.stringify(labels)}[i]) && now; })()`, 'the copy confirmations');
  const announced = await evaluate(copyStatuses);
  assert.ok(announced.every(Boolean), 'both copies should be announced');
  await wait(1_500);
  await evaluate(clickCopies);
  await wait(1_300); // 2.8 seconds after the first click, 1.3 seconds after the second
  assert.deepEqual(await evaluate(copyLabels), copied, 'a second click should keep the confirmation for 2.4 seconds');
  assert.deepEqual(await evaluate(copyStatuses), announced, 'a second click should keep the announcement as long as the label');
  await until(`JSON.stringify(${copyLabels}) === ${JSON.stringify(JSON.stringify(labels))} && ${copyStatuses}.every((status) => status === '')`, 'the copy labels after the confirmation', 3_000);

  // D. A Curiosities cover plays its video in place: the player takes the cover's box and the focus, a key
  //    meant for the player is no site shortcut, and starting another video puts the first cover back. The
  //    players are pointed at about:blank here, so the test never contacts YouTube; tests/artifacts.test.mjs
  //    checks the real addresses. The copy holds two fixture videos of its own.
  await open('/curiosities/');
  await until(`document.readyState === 'complete'`, 'the Curiosities page');
  assert.equal(await evaluate(`document.querySelectorAll('.video-media').length`), 2, 'the Curiosities page should show the two fixture videos');
  {
    await until(`document.querySelectorAll('.video-cover:not([hidden])').length >= 2`, 'the cover buttons the script shows');
    // On a desktop width the video row keeps to the column: the same edges as the header, the section headings and the facts card.
    // Chrome answers clearDeviceMetricsOverride before the page has its own width back, so a box measured straight
    // after it can still belong to the 1280px layout. Each switch waits until the page reports the new width.
    const ownWidth = await evaluate('innerWidth');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await until('innerWidth === 1280', 'the desktop width');
    const edges = await evaluate(`[...document.querySelectorAll('.site-header, .curiosities-section-heading, .video-list, .curiosity-list')]
      .map((block) => { const box = block.getBoundingClientRect(); return box.left + ',' + box.right; })`);
    await send('Emulation.clearDeviceMetricsOverride');
    await until(`innerWidth === ${ownWidth}`, 'the window\'s own width again');
    assert.equal(new Set(edges).size, 1, `the video row should line up with the header, the headings and the facts card: ${edges.join(' | ')}`);
    await evaluate(`document.querySelectorAll('.video-media').forEach((media) => { media.dataset.embed = 'about:blank'; }), true`);
    const rect = (selector) => `JSON.stringify((({ x, y, width, height }) => ({ x, y, width, height }))(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()))`;
    const coverBox = await evaluate(rect('.video-card:nth-child(1) .video-media'));
    await click('.video-card:nth-child(1) .video-cover');
    await until(`!!document.querySelector('.video-card:nth-child(1) iframe')`, 'the first player');
    assert.deepEqual(await evaluate(`(() => {
      const player = document.querySelector('.video-card:nth-child(1) iframe');
      return [player.title === player.parentElement.dataset.title, player.referrerPolicy, player.allow.includes('autoplay'), player.allowFullscreen,
        document.activeElement === player, player.parentElement.querySelector('.video-cover').hidden];
    })()`), [true, 'strict-origin-when-cross-origin', true, true, true, true], 'the player should be titled, send a referrer, allow autoplay and fullscreen, and take the focus from the hidden cover');
    assert.equal(await evaluate(rect('.video-card:nth-child(1) iframe')), coverBox, 'the player should fill the cover\'s box exactly');
    assert.equal(await evaluate(rect('.video-card:nth-child(1) .video-media')), coverBox, 'the box should not move or resize');
    await evaluate(`document.querySelector('.video-card:nth-child(1) iframe').dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true })), true`);
    await wait(300);
    assert.equal(await evaluate('location.pathname'), '/curiosities/', 'L meant for the player should not open List100');
    await click('.video-card:nth-child(2) .video-cover');
    await until(`!!document.querySelector('.video-card:nth-child(2) iframe')`, 'the second player');
    assert.deepEqual(await evaluate(`[document.querySelectorAll('iframe').length, ...[...document.querySelectorAll('.video-card:nth-child(1) :is(.video-cover, .video-duration)')].map((part) => part.hidden)]`),
      [1, false, false], 'one video plays at a time, and the first cover and its duration come back');
  }

  // --- Ideas ---------------------------------------------------------------------------
  // The editor asks in a dialog before it drops unsaved text or deletes an idea.
  const dialogOpen = `document.querySelector('[data-confirm-dialog]').open`;
  async function answer(choice, label) {
    await until(dialogOpen, `the question before ${label}`);
    const question = await evaluate(text('[data-confirm-question]'));
    await click(choice === 'yes' ? '[data-confirm-action]' : '[data-confirm-cancel]');
    await until(`!${dialogOpen}`, `the answer to the question before ${label}`);
    return question;
  }

  // 1. Signed out in the editor, now the console's Ideas section: the button signs in and comes back to the editor,
  //    which has one address for both languages and both text fields. The console returns to the section the
  //    sign-in started from, since GitHub sends the author back to /ideas/admin/ itself.
  await open('/ideas/admin/#ideas');
  await until(`${shown('[data-login]')} && ${text('[data-auth-status]')} === '请用作者账号登录。'`, 'the sign-in prompt');
  await click('[data-login]');
  await until(`location.pathname === '/ideas/admin/' && ${shown('[data-owner-panel]')} && ${shown('#ideas')}`, 'the owner panel after signing in');
  const signIn = last('/auth/v1/authorize');
  assert.equal(signIn.query.provider, 'github');
  assert.equal(signIn.query.redirect_to, `${site}/ideas/admin/`, 'sign-in must return to the editor');
  assert.equal(await evaluate(`${shown('#ideas-body')} && ${shown('#ideas-body-en')}`), true, 'one form holds both languages');
  assert.equal(signIn.query.code_challenge_method, 's256');
  assert.equal(last('/auth/v1/token').query.grant_type, 'pkce');
  assert.equal(await evaluate('location.search'), '', 'the one-time code should leave the address bar');
  assert.equal(await evaluate(text('[data-auth-status]')), '');
  assert.equal(await evaluate(shown('[data-logout]')), true);
  assert.equal(await evaluate(shown('[data-login]')), false);

  // 2. Already signed in: the retired English editor address (an old bookmark) is forwarded by 404.html
  //    to the one editor, with its query, and opens without signing in again.
  const signIns = count('/auth/v1/authorize');
  await open('/en/ideas/admin/?from=bookmark');
  await until(`location.pathname === '/ideas/admin/' && ${shown('[data-owner-panel]')} && ${text('[data-auth-status]')} === ''`, 'the editor for a signed-in author');
  assert.equal(await evaluate('location.search'), '?from=bookmark', 'the forward keeps the query, which a sign-in callback needs');
  assert.equal(count('/auth/v1/authorize'), signIns, 'a signed-in author should not be sent to GitHub again');
  assert.equal(await evaluate(shown('[data-login]')), false);

  // 3. Signing out over unsaved text asks first, and keeping the text stays signed in. Saying
  //    yes puts the editor back in its signed-out state.
  const logouts = count('/auth/v1/logout');
  await type('#ideas-body', '还没保存的文字');
  await click('[data-logout]');
  assert.equal(await answer('no', 'signing out'), '当前文字还没有保存，要放弃吗？');
  await wait(300);
  assert.equal(count('/auth/v1/logout'), logouts, 'keeping the text should not sign out');
  assert.equal(await evaluate(shown('[data-owner-panel]')), true);
  assert.equal(await value('#ideas-body'), '还没保存的文字');
  await click('[data-logout]');
  await answer('yes', 'signing out');
  await until(`${shown('[data-login]')} && !${shown('[data-owner-panel]')} && ${text('[data-auth-status]')} === '请用作者账号登录。'`, 'the signed-out editor');
  // supabase-js clears the local session first and then asks the server to revoke it.
  await arrived('/auth/v1/logout', logouts + 1, 'the sign-out request');
  assert.equal(last('/auth/v1/logout').query.scope, 'local');
  assert.equal(await evaluate(shown('[data-logout]')), false);
  assert.equal(await value('#ideas-body'), '', 'signing out should empty the fields');

  // 4. Cancelled on GitHub from the Chinese editor: back in the Chinese editor with a message and a working button.
  auth.cancel = true;
  await open('/ideas/admin/');
  await until(`location.pathname === '/ideas/admin/' && ${shown('[data-login]')}`, 'the Chinese sign-in button');
  await click('[data-login]');
  await until(`location.search.includes('error=') && ${text('[data-auth-status]')} === '登录暂时未完成，请重试。'`, 'the cancelled sign-in message');
  assert.equal(last('/auth/v1/authorize').query.redirect_to, `${site}/ideas/admin/`);
  assert.equal(await evaluate(`${shown('[data-login]')} && !document.querySelector('[data-login]').disabled`), true);
  assert.equal(await evaluate(shown('[data-owner-panel]')), false);

  // 5. The code exchange fails (an expired or reused code): the editor says so instead of the neutral prompt.
  auth.cancel = false;
  auth.failTokens = 1;
  await open('/ideas/admin/');
  await until(`location.search === '' && ${shown('[data-login]')}`, 'the Chinese sign-in button');
  await click('[data-login]');
  await until(`location.search.includes('code=') && ${text('[data-auth-status]')} === '登录暂时未完成，请重试。'`, 'the failed code exchange message');
  assert.equal(auth.failTokens, 0, 'the code exchange should have been attempted');
  assert.equal(await evaluate(`${shown('[data-login]')} && !document.querySelector('[data-login]').disabled`), true);
  assert.equal(await evaluate(shown('[data-owner-panel]')), false);

  // 6. Back from GitHub without signing in: the editor, restored from the back/forward cache,
  //    has a working sign-in button. (The public timeline has no sign-in to restore.)
  auth.stay = true;
  await open('/ideas/admin/');
  await until(`location.search === '' && ${text('[data-auth-status]')} === '请用作者账号登录。'`, 'the Chinese sign-in prompt');
  await watchRestore();
  await click('[data-login]');
  await until(`location.pathname === '/auth/v1/authorize'`, 'the authorize page');
  await evaluate('history.back()');
  await until(`location.pathname === '/ideas/admin/' && document.readyState === 'complete'`, 'the editor after going back');
  if (await restoredFromCache('the editor sign-in button after going back')) {
    assert.equal(await evaluate(`document.querySelector('[data-login]').disabled`), false, 'the restored editor sign-in button should work');
    await click('[data-login]');
    await until(`location.pathname === '/auth/v1/authorize'`, 'the authorize page again');
  }
  auth.stay = false;

  // 7. A GitHub account that is not the owner signs in from the Chinese editor and gets no editor, and the console
  //    reads nothing from GitHub for it.
  auth.owner = false;
  const readsBeforeStranger = github.reads.length;
  await open('/ideas/admin/');
  await until(`location.search === '' && ${shown('[data-login]')}`, 'the Chinese sign-in button');
  await click('[data-login]');
  await until(`location.pathname === '/ideas/admin/' && ${text('[data-auth-status]')} === '这个账号没有编辑权限。'`, 'the no-access message');
  assert.equal(last('/auth/v1/authorize').query.redirect_to, `${site}/ideas/admin/`, 'sign-in must return to the Chinese editor');
  assert.equal(await evaluate(shown('[data-owner-panel]')), false);
  assert.equal(await evaluate(shown('[data-logout]')), true);
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-owner-only]')].every((element) => element.hidden)`), true, 'no sidebar or tab bar for an account without access');
  assert.equal(github.reads.length, readsBeforeStranger, 'an account without access never starts the overview');

  // The same account becomes the owner, with one draft and one published idea.
  auth.owner = true;
  ideas.push(
    { id: '20000000-0000-4000-8000-000000000001', body: '较早的草稿', body_en: 'An older draft', revision: 1, updated_at: '2020-01-01T00:00:00.000Z', published_at: null, deleted_at: null },
    { id: '20000000-0000-4000-8000-000000000002', body: '公开的想法', body_en: 'A public idea', revision: 1, updated_at: '2020-01-02T00:00:00.000Z', published_at: '2020-01-02T00:00:00.000Z', deleted_at: null },
  );
  const serverError = [500, { code: 'XX000', message: 'upstream request failed' }];
  const englishColumns = 'id,body,body_en,revision,updated_at,published_at';
  const originalColumns = 'id,body,revision,updated_at,published_at';
  const reads = (from) => requests.slice(from).filter((entry) => entry.path === '/rest/v1/ideas');
  const feedTexts = `[...document.querySelectorAll('[data-feed] li > p')].map((paragraph) => paragraph.textContent)`;

  // 8. The public timeline only reads, with the publishable key and no session. A failed read
  //    is a load error with a retry, never a lasting fall-back to the Chinese text.
  const timelineStart = requests.length;
  readFailures.published.push(serverError);
  await open('/en/ideas/');
  await until(`${text('[data-status]')} === 'Could not load ideas. Please try again.' && ${shown('[data-more]')} && ${text('[data-more]')} === 'Try again'`, 'the timeline load error');
  await click('[data-more]');
  await until(`${text('[data-feed] li p')} === 'A public idea' && ${text('[data-status]')} === ''`, 'the English text after retrying');
  assert.equal(await evaluate(`document.querySelector('[data-feed] .ideas-original')`), null);
  assert.equal(await evaluate(shown('[data-more]')), false);
  assert.deepEqual(reads(timelineStart).map((entry) => entry.query.select), [englishColumns, englishColumns],
    'retrying should ask for the English text again');
  for (const read of reads(timelineStart)) {
    assert.equal(read.apikey, 'sb_publishable_test', 'the timeline sends the publishable key as apikey');
    assert.equal(read.authorization, undefined, 'a publishable key is not a JWT, so it must not be sent as a bearer token');
  }
  // The Chinese timeline shows the original.
  await open('/ideas/');
  await until(`${text('[data-feed] li p')} === '公开的想法' && ${text('[data-status]')} === ''`, 'the Chinese timeline');
  assert.equal(await evaluate(`document.querySelector('[data-feed] .ideas-original')`), null);

  // A database without the English column yet: the timeline asks once more without it, shows
  // every idea as its original, and later pages leave the column out from the start. The
  // older ideas come in pairs published at the same moment, so the second page has to
  // continue inside a pair, by id.
  const older = Array.from({ length: 31 }, (_, i) => {
    const at = new Date(Date.UTC(2019, 0, 31 - Math.floor(i / 2))).toISOString();
    return { id: `30000000-0000-4000-8000-${String(i).padStart(12, '0')}`, body: `更早的想法 ${i + 1}`, body_en: null, revision: 1, updated_at: at, published_at: at, deleted_at: null };
  });
  ideas.push(...older);
  database.english = false;
  const fallbackStart = requests.length;
  await open('/en/ideas/');
  await until(`document.querySelectorAll('[data-feed] li').length === 30 && ${shown('[data-more]')} && ${text('[data-more]')} === 'Older ideas'`, 'the first page without the English column');
  assert.equal(await evaluate(text('[data-feed] li p')), '公开的想法');
  assert.equal(await evaluate(text('[data-feed] .ideas-original')), 'Chinese original');
  assert.equal(await evaluate(text('[data-status]')), '');
  await click('[data-more]');
  await until(`document.querySelectorAll('[data-feed] li').length === 32 && !${shown('[data-more]')}`, 'the second page without the English column');
  assert.deepEqual(await evaluate(feedTexts), ['公开的想法', ...older.toSorted(newestPublished).map((idea) => idea.body)],
    'the second page should continue exactly where the first ended');
  assert.equal(await evaluate(`document.querySelectorAll('[data-feed] .ideas-original').length`), 32, 'every idea should be labelled as the original');
  assert.deepEqual(reads(fallbackStart).map((entry) => [entry.query.select, 'or' in entry.query]),
    [[englishColumns, false], [originalColumns, false], [originalColumns, true]],
    'only the first read should ask for the English column');
  database.english = true;
  ideas.splice(ideas.length - older.length);
  assert.deepEqual(requests.slice(timelineStart).filter((entry) => entry.path !== '/rest/v1/ideas').map((entry) => entry.path), [],
    'the timeline should neither sign in nor call the owner functions');

  // 9. In the editor, a failed load keeps the owner panel hidden, so nothing can be saved
  //    without its English text: a failed read of the drafts, and a database without the
  //    English column, which the editor always reads and saves.
  const writes = count('/rest/v1/rpc/write_idea');
  for (const [label, prepare] of [
    ['a failed read of the drafts', () => readFailures.drafts.push(serverError)],
    ['a database without the English column', () => { database.english = false; }],
  ]) {
    prepare();
    await open('/ideas/admin/');
    await until(`${text('[data-auth-status]')} === '暂时无法加载，请稍后重试。'`, `the editor load error after ${label}`);
    assert.equal(await evaluate(shown('[data-owner-panel]')), false, `${label} should keep the owner panel hidden`);
    await type('#ideas-body', '不该保存的文字');
    await click('[data-save]');
    await wait(300);
    assert.equal(count('/rest/v1/rpc/write_idea'), writes, `no draft may be saved after ${label}`);
  }
  database.english = true;

  // 10. A saved draft stays listed, first and marked as the one being edited, and saving it
  //     again does not conflict. Switching drafts or starting a new idea over unsaved text
  //     asks first, and a draft can be deleted.
  const drafts = `[...document.querySelectorAll('[data-drafts] li')].map((row) => row.querySelector('p').textContent)`;
  const draftsAre = (expected) => `JSON.stringify(${drafts}) === ${JSON.stringify(JSON.stringify(expected))}`;
  const marked = `[...document.querySelectorAll('[data-drafts] li')].map((row) => row.getAttribute('aria-current') === 'true' ? row.querySelector('.ideas-current')?.textContent ?? '' : null)`;
  // Clicks the button labelled `label` in the row of the draft `body`.
  const draftButton = (body, label) => evaluate(`(() => {
    const row = [...document.querySelectorAll('[data-drafts] li')].find((item) => item.querySelector('p').textContent === ${JSON.stringify(body)});
    const button = [...(row?.querySelectorAll('button') ?? [])].find((item) => item.textContent === ${JSON.stringify(label)});
    if (!button) throw new Error(${JSON.stringify(`No ${label} button for the draft ${body}`)});
    button.click();
  })()`);
  const saveDraft = async (expected) => {
    const before = count('/rest/v1/rpc/write_idea');
    await click('[data-save]');
    await arrived('/rest/v1/rpc/write_idea', before + 1, 'the draft to be saved');
    await until(`${text('[data-feedback]')} === '已暂存，仅自己可见。' && ${draftsAre(expected)}`, `the drafts ${expected.join(' / ')} after saving`);
    return JSON.parse(last('/rest/v1/rpc/write_idea').body);
  };
  await open('/ideas/admin/#ideas');
  await until(`${shown('[data-owner-panel]')} && ${shown('#ideas-body')} && ${draftsAre(['较早的草稿'])}`, 'the drafts list');
  await type('#ideas-body', '新的草稿');
  let write = await saveDraft(['新的草稿', '较早的草稿']);
  assert.equal(write.p_revision, null);
  assert.equal(write.p_body_en, null, 'every save should state the English text it keeps');
  assert.deepEqual(await evaluate(marked), ['正在编辑', null], 'the saved draft should be marked as the one being edited');
  assert.equal(await evaluate(`[...document.querySelector('[data-drafts] li').querySelectorAll('button')].map((button) => button.textContent).join()`), '删除',
    'the draft being edited should offer no edit button');
  write = await saveDraft(['新的草稿', '较早的草稿']);
  assert.equal(write.p_revision, 1, 'a saved draft should carry its new revision');

  // Saved text needs no question before a new idea, and the saved draft stays listed.
  await click('[data-new]');
  await until(`document.querySelector('#ideas-body').value === ''`, 'empty fields for a new idea');
  assert.equal(await evaluate(dialogOpen), false, 'saved text should need no question');
  assert.equal(await evaluate(draftsAre(['新的草稿', '较早的草稿'])), true, 'a saved draft must stay listed after starting a new idea');
  assert.deepEqual(await evaluate(marked), [null, null]);
  await draftButton('较早的草稿', '继续编辑');
  await until(`document.querySelector('#ideas-body-en').value === 'An older draft' && ${text('[data-feedback]')} === '正在编辑私人草稿。'`, 'the older draft in the fields');
  assert.deepEqual(await evaluate(marked), [null, '正在编辑']);
  await type('#ideas-body', '较早的草稿，改过');
  // Switching to another draft over unsaved text asks first; keeping the text leaves it alone.
  await draftButton('新的草稿', '继续编辑');
  assert.equal(await answer('no', 'switching drafts'), '当前文字还没有保存，要放弃吗？');
  await wait(100);
  assert.equal(await value('#ideas-body'), '较早的草稿，改过', 'keeping the text should leave the fields alone');
  write = await saveDraft(['较早的草稿，改过', '新的草稿']);
  assert.equal(write.p_revision, 1);
  assert.equal(write.p_body_en, 'An older draft', 'saving a draft keeps its English version');

  // Deleting another draft asks first, removes it for good and leaves the fields alone.
  const fresh = ideas.find((idea) => idea.body === '新的草稿').id;
  await draftButton('新的草稿', '删除');
  assert.equal(await answer('yes', 'deleting a draft'), '删除这条草稿？删除后无法恢复。');
  await until(`${draftsAre(['较早的草稿，改过'])} && ${text('[data-draft-status]')} === '草稿已删除。'`, 'the drafts after deleting one');
  assert.equal(JSON.parse(last('/rest/v1/rpc/delete_draft_idea').body).p_id, fresh);
  assert.equal(ideas.some((idea) => idea.id === fresh), false, 'the deleted draft should be gone from the table');
  assert.equal(await value('#ideas-body'), '较早的草稿，改过');

  // A new idea over unsaved text asks too; discarding empties the fields. The listed draft
  // still carries the revision it was saved with.
  await type('#ideas-body', '不要了的文字');
  await click('[data-new]');
  assert.equal(await answer('yes', 'starting a new idea'), '当前文字还没有保存，要放弃吗？');
  await until(`document.querySelector('#ideas-body').value === '' && document.querySelector('#ideas-body-en').value === ''`, 'empty fields after discarding');
  await draftButton('较早的草稿，改过', '继续编辑');
  await until(`document.querySelector('#ideas-body').value === '较早的草稿，改过'`, 'the edited draft in the fields');
  write = await saveDraft(['较早的草稿，改过']);
  assert.equal(write.p_revision, 2, 'a listed draft should carry the revision it was saved with');

  // 11. Publishing, adding English to a published idea and deleting one, which the checks above leave out. The
  //     console opens straight on Ideas: the sidebar counts the published ideas without the overview having shown,
  //     and the count follows the publish and the delete, each costing one reading of the counts (three requests).
  const feedTexts10 = `[...document.querySelectorAll('[data-feed] li')].map((row) => row.querySelector('p').textContent)`;
  const publishedCount = () => ideas.filter((idea) => idea.published_at && !idea.deleted_at).length;
  const navCount = text('.console-sidebar [data-ideas-nav-count]');
  const countReads = () => requests.filter((entry) => entry.method === 'HEAD' && entry.path === '/rest/v1/ideas').length;
  const countsReadSince = async (from, label) => {
    const deadline = Date.now() + 5_000;
    while (countReads() < from + 3) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
      await wait(50);
    }
  };
  // The draft saved last above reads the counts again a moment later; let that finish before counting.
  for (let seen = -1; seen !== countReads();) { seen = countReads(); await wait(500); }
  const beforeOpening = countReads();
  await open('/ideas/admin/#ideas');
  await until(`${shown('#ideas-body')} && ${navCount} === '${publishedCount()}'`, 'the published count in the sidebar of a console opened on Ideas');
  assert.equal(countReads() - beforeOpening, 3, 'opening the console reads the counts once');
  assert.equal(await evaluate(text('[data-ideas-published]')), String(publishedCount()), 'the overview tile has the same count');
  const feedButton = (body, label) => evaluate(`(() => {
    const row = [...document.querySelectorAll('[data-feed] li')].find((item) => item.querySelector('p').textContent === ${JSON.stringify(body)});
    const button = [...(row?.querySelectorAll('button') ?? [])].find((item) => item.textContent === ${JSON.stringify(label)});
    if (!button) throw new Error(${JSON.stringify(`No ${label} button for the published idea ${body}`)});
    button.click();
  })()`);
  const beforePublishing = countReads();
  await type('#ideas-body', '刚发布的想法');
  await type('#ideas-body-en', 'An idea just published');
  const publishes = count('/rest/v1/rpc/write_idea');
  await click('[data-publish]');
  await arrived('/rest/v1/rpc/write_idea', publishes + 1, 'the publish request');
  await until(`${text('[data-feedback]')} === '已发布，所有人可见。' && ${feedTexts10}[0] === '刚发布的想法'`, 'the published idea first among the recent ones');
  const publishWrite = JSON.parse(last('/rest/v1/rpc/write_idea').body);
  assert.deepEqual([publishWrite.p_publish, publishWrite.p_revision, publishWrite.p_body_en], [true, null, 'An idea just published']);
  assert.deepEqual([await value('#ideas-body'), await value('#ideas-body-en')], ['', ''], 'publishing empties the fields');
  await until(`${navCount} === '${publishedCount()}' && ${text('[data-ideas-published]')} === '${publishedCount()}'`, 'the counts after publishing');
  assert.equal(countReads() - beforePublishing, 3, 'a publish reads the counts once');
  const beforeTranslating = countReads();
  await feedButton('公开的想法', '编辑英文');
  await until(`document.querySelector('#ideas-body-en').value === 'A public idea' && document.querySelector('#ideas-body').readOnly && ${shown('[data-save-translation]')}`, 'the English version of a published idea in the fields');
  await type('#ideas-body-en', 'A public idea, put another way');
  await click('[data-save-translation]');
  await until(`${text('[data-feedback]')} === '英文版本已保存。'`, 'the saved English version');
  assert.deepEqual(JSON.parse(last('/rest/v1/rpc/translate_idea').body), { p_id: '20000000-0000-4000-8000-000000000002', p_body_en: 'A public idea, put another way' });
  await countsReadSince(beforeTranslating, 'the counts read again after adding English');
  const beforeDeleting = countReads();
  await feedButton('刚发布的想法', '删除');
  assert.equal(await answer('yes', 'deleting a published idea'), '删除这条灵感？它会从公开时间线移除。');
  await until(`${text('[data-delete-status]')} === '已删除，公开时间线已更新。' && !${feedTexts10}.includes('刚发布的想法')`, 'the recent ideas after deleting one');
  assert.ok(ideas.find((idea) => idea.body === '刚发布的想法').deleted_at, 'a deleted published idea stays in the table, hidden');
  await until(`${navCount} === '${publishedCount()}' && ${text('[data-ideas-published]')} === '${publishedCount()}'`, 'the counts after deleting');
  assert.equal(countReads() - beforeDeleting, 3, 'a delete reads the counts once');

  // --- The console -------------------------------------------------------------------------
  const visibleSections = `[...document.querySelectorAll('[data-section]')].filter((section) => !section.hidden).map((section) => section.dataset.section).join()`;
  const lit = (bar) => `[...document.querySelectorAll('${bar} [aria-current]')].map((link) => link.dataset.nav).join()`;
  const forget = () => evaluate(`localStorage.removeItem('console:github'), localStorage.removeItem('console:github-blocked'), true`);
  const deployTitle = text('[data-deploy-title]');

  // 12. The overview, from real readings: main is live after a successful run. One reading is four requests to
  //     GitHub; a reload within the minute asks nothing, and nothing polls while no run is under way.
  github.scenario = 'live';
  await forget();
  const liveStart = github.reads.length;
  await open('/ideas/admin/#overview');
  await until(`${shown('#overview')} && ${deployTitle} === '网站与 main 一致' && ${text('[data-ideas-published]')} !== '–'`, 'the overview with main live');
  assert.deepEqual(github.reads.slice(liveStart).map((path) => path.replace(`/repos/${repository}`, '').split('?')[0]).sort(),
    ['/actions/runs/103/jobs', '/actions/workflows/deploy.yml/runs', '/actions/workflows/keep-supabase-awake.yml/runs', '/commits'], 'one reading, four requests');
  assert.equal(await evaluate(`document.querySelector('[data-deploy-state]').dataset.tone`), 'ok');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-deploy-jobs] li')].map((job) => job.textContent)`), ['检查与构建53秒', '部署到 GitHub Pages32秒', '登录设置检查10秒']);
  assert.match(await evaluate(text('[data-deploy-commit]')), /^线上：aaaaaaa Open the console with the deploy state$/);
  assert.match(await evaluate(text('[data-deploy-detail]')), /^上次部署 12月23日 21:24，从推送到上线 1分36秒$/);
  assert.match(await evaluate(text('[data-deploy-time]')), /^读取于 \d\d:\d\d:\d\d · 数据来自 GitHub Actions$/);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-runs] .console-run')].map((row) => [row.querySelector('p').textContent, row.querySelector('small').textContent, row.getAttribute('href')])`), [
    ['Open the console with the deploy state', '12月23日 21:22 · aaaaaaa · 部署成功', `https://github.com/${repository}/actions/runs/103`],
    ['Keep site content in checked data files', '12月23日 20:42 · bbbbbbb · 部署成功', `https://github.com/${repository}/actions/runs/102`],
  ]);
  assert.match(await evaluate(text('[data-keepalive]')), /^上次运行 12月23日 10:23，成功读到一条灵感。/);
  // The counts: the build's own content, and the ideas read with the owner's session.
  const publishedIdeas = ideas.filter((idea) => idea.published_at && !idea.deleted_at);
  assert.equal(await evaluate(text('[data-ideas-published]')), String(publishedIdeas.length));
  assert.equal(await evaluate(text('[data-ideas-tile-note]')), `${publishedIdeas.filter((idea) => idea.body_en).length} 条有英文版 · ${ideas.filter((idea) => !idea.published_at).length} 份私人草稿`);
  assert.equal(await evaluate(`document.querySelector('.console-tile strong').firstChild.textContent`), '1', 'the copy holds one article');
  assert.equal(await evaluate(text('[data-counts-note]')), '按本页面构建时的内容统计（aaaaaaa）', 'the counts name the commit the page was built from, which is live');
  const afterLive = github.reads.length;
  await open('/ideas/admin/#overview');
  await until(`${deployTitle} === '网站与 main 一致'`, 'the overview from the stored reading');
  await wait(1_500);
  assert.equal(github.reads.length, afterLive, 'a reading less than a minute old is reused, and nothing polls');

  // 13. A newer commit whose checks failed: the site is still the previous version, and the card says which step.
  github.scenario = 'failed';
  await forget();
  await open('/ideas/admin/#overview');
  await until(`${deployTitle} === '最新的提交没有通过检查，网站还是上一版'`, 'the failed run');
  assert.equal(await evaluate(`document.querySelector('[data-deploy-state]').dataset.tone`), 'bad');
  assert.match(await evaluate(text('[data-deploy-detail]')), /^网站还是 aaaaaaa，main 已经是 ccccccc。上次部署 12月23日 21:24/);
  assert.match(await evaluate(text('[data-deploy-commit]')), /^线上：aaaaaaa /, 'the commit shown is the live one');
  assert.match(await evaluate(text('[data-deploy-note]')), /^检查与构建 · Run npm run verify 没有通过。 在 GitHub 上查看这次运行$/);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-deploy-jobs] li')].map((job) => job.dataset.tone)`), ['bad', 'off', 'off']);
  assert.equal(await evaluate(`document.querySelector('[data-runs] .console-run small').textContent`), '12月23日 22:02 · ccccccc · 检查没有通过，没有部署');
  assert.equal(await evaluate(text('[data-keepalive]')), '还没有上线：合并到 main 以后，每天运行一次。');

  // 14. No network: the card says GitHub cannot be reached; the last reading shows only as that, with its time.
  await evaluate(`(() => { const reading = JSON.parse(localStorage.getItem('console:github')); reading.at -= 120_000; localStorage.setItem('console:github', JSON.stringify(reading)); })()`);
  github.scenario = 'offline';
  await open('/ideas/admin/#overview');
  await until(`${deployTitle} === '连不上 GitHub'`, 'the offline state');
  assert.equal(await evaluate(text('[data-deploy-detail]')), '现在看不到部署状态。网络恢复后点「刷新」。');
  assert.match(await evaluate(text('[data-deploy-note]')), /^上次读到的状态（\d\d:\d\d:\d\d，可能已经过时）：最新的提交没有通过检查，网站还是上一版。$/);
  assert.match(await evaluate(text('[data-runs-heading]')), /^最近部署（\d\d:\d\d:\d\d 读到，可能已经过时）$/);
  assert.deepEqual(await evaluate(`[${shown('[data-deploy-jobs]')}, ${shown('[data-deploy-commit]')}, ${text('[data-deploy-time]')}]`), [false, false, ''], 'nothing old is shown as current');
  await forget();
  await open('/ideas/admin/#overview');
  await until(`${deployTitle} === '连不上 GitHub'`, 'the offline state without an earlier reading');
  assert.equal(await evaluate(text('[data-runs]')), '暂时看不到部署记录。');

  // 15. The hour's allowance used up: the card says when it resets, and until then nothing asks GitHub again.
  github.scenario = 'limited';
  await open('/ideas/admin/#overview');
  await until(`${deployTitle} === 'GitHub 的查询次数用完了'`, 'the rate-limited state');
  assert.match(await evaluate(text('[data-deploy-detail]')), /^不登录时，GitHub 每小时只回答 60 次查询，\d\d:\d\d:\d\d 后恢复。$/);
  const limitedReads = github.reads.length;
  await open('/ideas/admin/#overview');
  await until(`${deployTitle} === 'GitHub 的查询次数用完了'`, 'the rate-limited state after a reload');
  assert.equal(github.reads.length, limitedReads, 'a reload asks GitHub nothing before the reset');

  // 16. Moving between sections: the sidebar, the address, the title and the focus, Back, and on a phone the tab bar,
  //     whose 更多 holds List100 and About.
  github.scenario = 'live';
  await forget();
  await open('/ideas/admin/#overview');
  await until(`${deployTitle} === '网站与 main 一致'`, 'the overview');
  assert.equal(await evaluate(lit('.console-sidebar')), 'overview');
  await click('.console-sidebar a[data-nav="list100"]');
  await until(`${visibleSections} === 'list100' && location.hash === '#list100'`, 'List100 from the sidebar');
  assert.deepEqual(await evaluate(`[${lit('.console-sidebar')}, ${text('#console-title')}, document.activeElement.id, document.title.startsWith('List100 · 控制台 · ')]`), ['list100', 'List100', 'console-title', true]);
  await click('.console-sidebar a[data-nav="articles"]');
  await until(`${visibleSections} === 'articles'`, 'Articles from the sidebar');
  await evaluate('history.back()');
  await until(`${visibleSections} === 'list100' && location.hash === '#list100'`, 'List100 again after Back');
  const ownWidth = await evaluate('innerWidth');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await until('innerWidth === 390', 'the phone width');
  assert.deepEqual(await evaluate(`['.console-sidebar', '.console-tabbar'].map((bar) => getComputedStyle(document.querySelector(bar)).display)`), ['none', 'grid'], 'a phone has the tab bar instead of the sidebar');
  assert.equal(await evaluate(lit('.console-tabbar')), 'more', '更多 stays lit while List100 shows');
  await click('.console-tabbar a[data-nav="more"]');
  await until(`${visibleSections} === 'more'`, '更多');
  await click('#more a[href="#about"]');
  await until(`${visibleSections} === 'about' && ${lit('.console-tabbar')} === 'more'`, 'About from 更多');
  await click('.console-tabbar a[data-nav="ideas"]');
  await until(`${visibleSections} === 'ideas' && ${lit('.console-tabbar')} === 'ideas'`, 'Ideas from the tab bar');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true, 'no sideways scrolling on a phone');
  await send('Emulation.clearDeviceMetricsOverride');
  await until(`innerWidth === ${ownWidth}`, 'the window\'s own width again');

  // 17. Unsaved idea text survives moving to another section: moving asks nothing, the Ideas entries say the text is
  //     there, and leaving the page while it is asks the browser's own question.
  const unsavedMarks = `[...document.querySelectorAll('[data-unsaved-mark]')].map((mark) => !mark.hidden).join()`;
  const leavingAsks = `(() => { const event = new Event('beforeunload', { cancelable: true }); dispatchEvent(event); return event.defaultPrevented; })()`;
  await open('/ideas/admin/#ideas');
  await until(`${shown('#ideas-body')} && ${draftsAre(['较早的草稿，改过'])}`, 'the Ideas section');
  assert.deepEqual(await evaluate(`[${unsavedMarks}, ${leavingAsks}]`), ['false,false', false]);
  await type('#ideas-body', '切换分区前没保存的文字');
  assert.deepEqual(await evaluate(`[${unsavedMarks}, ${leavingAsks}]`), ['true,true', true], 'unsaved text is marked, and leaving the page asks');
  await click('.console-sidebar a[data-nav="overview"]');
  await until(`${visibleSections} === 'overview'`, 'the overview with unsaved idea text');
  assert.equal(await evaluate(dialogOpen), false, 'moving to another section asks nothing');
  assert.equal(await evaluate(unsavedMarks), 'true,true');
  await click('.console-sidebar a[data-nav="ideas"]');
  await until(`${visibleSections} === 'ideas'`, 'Ideas again');
  assert.equal(await value('#ideas-body'), '切换分区前没保存的文字', 'the text is still there');
  await saveDraft(['切换分区前没保存的文字', '较早的草稿，改过']);
  assert.deepEqual(await evaluate(`[${unsavedMarks}, ${leavingAsks}]`), ['false,false', false], 'saved text needs no mark and no question');

  // 18. The policy refuses any script that is not the page's own: an inline one and one from another site.
  const refused = await evaluate(`new Promise((done) => {
    const violations = [];
    document.addEventListener('securitypolicyviolation', (event) => violations.push([event.effectiveDirective, event.blockedURI]));
    const inline = document.createElement('script');
    inline.textContent = 'window.injected = true;';
    document.head.append(inline);
    const remote = document.createElement('script');
    remote.src = 'https://third-party.invalid/tracker.js';
    document.head.append(remote);
    setTimeout(() => done({ violations, ran: window.injected === true }), 500);
  })`);
  assert.equal(refused.ran, false, 'an injected inline script must not run');
  assert.deepEqual(refused.violations.toSorted(), [['script-src-elem', 'https://third-party.invalid/tracker.js'], ['script-src-elem', 'inline']], 'the policy refuses both scripts');

  // 19. Framed by another page, the console only says it cannot open there and starts nothing.
  await open('/curiosities/');
  const framed = await evaluate(`new Promise((done) => {
    const frame = document.createElement('iframe');
    frame.src = '/ideas/admin/';
    frame.addEventListener('load', () => setTimeout(() => {
      const page = frame.contentDocument;
      done([!page.querySelector('[data-framed]').hidden, page.querySelector('.console-column').hidden, page.querySelector('[data-login]').hidden,
        page.querySelector('[data-auth-status]').textContent]);
    }, 800));
    document.body.append(frame);
  })`);
  assert.deepEqual(framed, [true, true, true, '正在加载…'], 'a framed console shows its note and never starts');

  // 20. Signing out of every device asks first, revokes every session, and leaves only the sign-in state.
  await open('/ideas/admin/#overview');
  await until(`${shown('[data-owner-panel]')} && ${deployTitle} === '网站与 main 一致'`, 'the console');
  assert.equal(await evaluate(text('.console-sidebar [data-account-name]')), 'fixture-owner', 'the account is named by its GitHub login');
  const everywhere = () => requests.filter((entry) => entry.path === '/auth/v1/logout' && entry.query.scope === 'global').length;
  const revoked = everywhere();
  await click('.console-sidebar [data-logout-all]');
  assert.equal(await answer('no', 'signing out everywhere'), '退出所有设备？包括这台在内，所有设备上的登录都会失效，之后需要重新用 GitHub 登录。');
  await wait(300);
  assert.equal(everywhere(), revoked, 'keeping the session should not sign out');
  await click('.console-sidebar [data-logout-all]');
  await answer('yes', 'signing out everywhere');
  await until(`${shown('[data-login]')} && !${shown('[data-owner-panel]')} && ${text('[data-auth-status]')} === '请用作者账号登录。'`, 'the sign-in state after signing out everywhere');
  assert.equal(everywhere(), revoked + 1, 'one request revokes every session');
  assert.deepEqual(await evaluate(`[[...document.querySelectorAll('[data-owner-only]')].every((element) => element.hidden), ${text('#console-title')}, ${text('[data-ideas-tile-note]')}]`), [true, '控制台', ''],
    'no sidebar, no section title and no private count after signing out');

  // 21. Signed out, the console shows only the sign-in state and reads nothing from GitHub or the ideas table.
  const quietGitHub = github.reads.length;
  const quietDatabase = requests.length;
  await open('/ideas/admin/#overview');
  await until(`${shown('[data-login]')} && ${text('[data-auth-status]')} === '请用作者账号登录。'`, 'the signed-out console');
  await wait(500);
  assert.equal(github.reads.length, quietGitHub, 'nothing is read from GitHub before sign-in');
  assert.deepEqual(requests.slice(quietDatabase).map((entry) => entry.path).filter((path) => path.startsWith('/rest/')), [], 'nothing is read from the ideas table before sign-in');
  assert.deepEqual(await evaluate(`[${shown('[data-owner-panel]')}, [...document.querySelectorAll('[data-owner-only]')].every((element) => element.hidden), ${text('#console-title')}]`), [false, true, '控制台']);

  // --- Publishing ---------------------------------------------------------------------------------------------------
  const publishingNotice = text('[data-publishing-notice]');
  const publishLabel = text('[data-publish-label]');
  const publishTitle = text('[data-publish-title]');
  const goalSheetOpen = "document.querySelector('[data-goal-sheet]').open";
  const publishSheetOpen = "document.querySelector('[data-publish-sheet]').open";
  const goalRows = "[...document.querySelectorAll('[data-goal-list] li[data-goal-key]')].map((row) => row.dataset.goalKey).join()";
  const rowMeta = (key) => "(document.querySelector('[data-goal-key=\"" + key + "\"] .console-meta')?.textContent ?? '')";
  // Each change's own label (an article's 更新于 box has a label of its own, below it).
  const checklist = "[...document.querySelectorAll('[data-publish-items] li > label')].map((label) => label.firstChild.textContent)";
  const stepTones = "[...document.querySelectorAll('[data-publish-steps] li')].map((step) => step.dataset.tone)";
  const draftOf = (key) => consoleDatabase.drafts.find((draft) => draft.item_key === key && !draft.deleted_at);
  const consoleWrites = () => requests.filter((entry) => /^\/rest\/v1\/rpc\/\w+_console_/.test(entry.path)).length;
  // Clicks the button or link labelled label inside scope.
  const press = (scope, label, sessionId) => evaluate("(() => { const item = [...document.querySelectorAll(" + JSON.stringify(scope + ' button, ' + scope + ' a') + ")].find((element) => element.firstChild?.textContent.trim() === " + JSON.stringify(label) + "); if (!item) throw new Error(" + JSON.stringify('No ' + label + ' in ' + scope) + "); item.click(); })()", sessionId);
  async function signedIn() {
    await until(shown('[data-login]') + ' || ' + shown('[data-owner-panel]'), 'the console or its sign-in');
    if (await evaluate(shown('[data-login]'))) await click('[data-login]');
    await until(shown('[data-owner-panel]'), 'the owner panel');
  }
  async function publishAll(count) {
    const listed = publishSheetOpen + ' && ' + shown('[data-publish-items]') + ' && ' + checklist + '.length === ' + count;
    await click('[data-publish-open]');
    // On a freshly loaded page the drafts can arrive before the records, and once the records do, the newest publish or
    // undo is followed again: for that moment the button opens its progress. Let it end, then open the checklist.
    await until(listed + ' || (' + publishSheetOpen + ' && ' + shown('[data-publish-steps]') + ')', 'the publish sheet');
    if (!(await evaluate(listed))) {
      await until(publishLabel + " === '发布 · " + count + "'", 'the publish or undo being followed to end', 60_000);
      await click('[data-publish-close]');
      await click('[data-publish-open]');
    }
    await until(listed, 'the checklist with ' + count + ' changes');
    await press('[data-publish-actions]', '发布 ' + count + ' 项');
  }

  // 22. Before the owner's setup, List100 stays the build's read-only list and says what is missing, there is no
  //     publish button, 发布记录 says the same, and nothing is written or asked of GitHub: without the migration,
  //     without the function (which the browser cannot even read), and without the App's settings in it.
  for (const [label, state, says] of [
    ['without the migration', { migration: false, function: false, app: false }, 'Supabase 里还没有控制台的数据表'],
    ['without the function', { migration: true, function: false, app: false }, '连不上发布函数 console-publish'],
    ['without the App', { migration: true, function: true, app: false }, '发布函数还缺 GitHub App 的设置'],
  ]) {
    Object.assign(setUp, state);
    await open('/ideas/admin/#list100');
    await signedIn();
    await until(publishingNotice + "?.startsWith('发布还没有设置好：') && " + publishingNotice + '.includes(' + JSON.stringify(says) + ')', 'List100 ' + label);
    assert.deepEqual(await evaluate('[' + shown('[data-list100-static]') + ', ' + shown('[data-list100-editor]') + ", document.querySelector('[data-publish-open]').hidden]"), [true, false, true],
      label + ', List100 is read-only and there is no publish button');
    assert.match(await evaluate(publishingNotice), /下面是网站上现在的内容，只能查看。$/);
    await click('.console-sidebar a[data-nav="history"]');
    await until(text('[data-history-notice]') + '.includes(' + JSON.stringify(says) + ')', '发布记录 ' + label);
  }
  assert.equal(consoleWrites(), 0, 'nothing is written before the setup');
  assert.deepEqual(appGitHub.state.requests, [], 'nothing reaches GitHub before the setup');

  // 23. Set up: main's goals, the hidden one included, in the page's order. A status switches in place and is saved as
  //     a draft at once, and the publish button counts it; text typed in a goal's sheet is saved two seconds after
  //     typing stops; a goal without its English title stays a draft that cannot be published; a new goal takes the
  //     smallest free ID.
  Object.assign(setUp, { migration: true, function: true, app: true });
  github.scenario = 'publishing';
  await forget();
  await open('/ideas/admin/#list100');
  await until(shown('[data-list100-editor]') + " && !document.querySelector('[data-publish-open]').hidden", 'the List100 editor');
  assert.equal(await evaluate(publishingNotice), '改动会自动存成私人草稿，只有你能看到。点右上角的「发布」，约 2 分钟后上线。');
  assert.equal(await evaluate(goalRows), '1,3,2,4', 'done, under way, to do, then the goal taken offline');
  assert.equal(await evaluate(text('[data-goals-summary]')), '3 项 · 1 项已完成 · 1 项进行中 · 1 项想做 · 1 项已下线');
  assert.match(await evaluate(rowMeta(4)), /已下线/);
  assert.deepEqual(await evaluate('[' + publishLabel + ", document.querySelector('[data-publish-open]').disabled]"), ['发布', true]);
  await click('[data-goal-key="2"] [role="radio"][value="doing"]');
  await until(publishLabel + " === '发布 · 1' && " + rowMeta(2) + ".includes('有未发布的修改')", 'the status saved as a draft');
  assert.deepEqual([draftOf('2').data, draftOf('2').base], [{ ...fixtureGoals[1], status: 'doing' }, fixtureGoals[1]], 'the draft remembers the goal as main has it');
  assert.equal(await evaluate(goalRows), '1,2,3,4', 'the list follows the new status, as the page will');
  await click('[data-goal-key="1"] .console-goal-open');
  await until(goalSheetOpen + " && document.querySelector('#goal-title-en').value === 'The first goal'", 'the goal sheet');
  await type('#goal-title-en', 'The first goal, reworded');
  await wait(1000);
  assert.equal(draftOf('1'), undefined, 'nothing is saved while typing');
  await until(text('[data-goal-state]') + ".includes('已自动保存')", 'the autosave', 6_000);
  assert.equal(draftOf('1').data.title.en, 'The first goal, reworded');
  await type('#goal-title-en', '');
  await until(text('[data-goal-error="title.en"]') + " === '请填写英文目标。' && document.querySelector('[data-goal-publish]').disabled", 'the missing English title');
  await type('#goal-title-en', 'The first goal, reworded');
  await until("!document.querySelector('[data-goal-publish]').disabled", 'the goal ready to publish again');
  // One sheet closed and the next opened at once. The browser delivers a dialog's close event later, as a task; on a
  // slow machine the first sheet's arrived after the new goal's sheet had opened and ended its session, so the new goal
  // was never saved. Here that late event is delivered on purpose.
  await evaluate("document.querySelector('[data-goal-close]').click(), document.querySelector('[data-goal-add]').click(), true");
  await until(goalSheetOpen + ' && ' + text('[data-goal-title]') + " === '新目标 #5' && " + publishLabel + " === '发布 · 2'", 'a new goal with the smallest free ID, two changes waiting');
  await evaluate("document.querySelector('[data-goal-sheet]').dispatchEvent(new Event('close')), true");
  await type('#goal-title-zh', '第五个目标');
  await type('#goal-title-en', 'The fifth goal');
  await click('[data-goal-close]');
  await until(publishLabel + " === '发布 · 3' && " + rowMeta(5) + ".includes('草稿')", 'the new goal saved as a draft');

  // 24. Two tabs: opening the same goal in both says so, and a save in the other tab while this one has unsaved text
  //     is a conflict, offered as loading the latest or copying the text; nothing is overwritten. A save from another
  //     device makes this tab's revision stale, and the database refuses it.
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: other } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, other);
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.github.com/*', requestStage: 'Request' }, ...youtubePatterns] }, other);
  await send('Page.navigate', { url: site + '/ideas/admin/#list100' }, other);
  await until(shown('[data-list100-editor]'), 'List100 in the second tab', 15_000, other);
  await click('[data-goal-key="3"] .console-goal-open');
  await until(goalSheetOpen, 'the goal sheet in the first tab');
  await evaluate("document.querySelector('[data-goal-key=\"3\"] .console-goal-open').click()", other);
  await until(text('[data-goal-alert-text]') + " === '这一项也在另一个标签页里打开着，两边都改会互相冲突。'", 'the note that the goal is open in another tab');
  await type('#goal-title-en', 'Typed in the first tab');
  await evaluate("(() => { const field = document.querySelector('#goal-title-en'); field.value = 'Saved in the second tab'; field.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-goal-close]').click(); })()", other);
  await until(text('[data-goal-alert-text]') + " === '这份草稿在别处更新过（另一个标签页或设备）。' && " + shown('[data-goal-load]') + ' && ' + shown('[data-goal-copy]'), 'the conflict in the first tab');
  await wait(2_500);
  assert.equal(draftOf('3').data.title.en, 'Saved in the second tab', 'the first tab does not overwrite the second tab\'s save');
  await click('[data-goal-load]');
  await until("document.querySelector('#goal-title-en').value === 'Saved in the second tab' && !" + shown('[data-goal-alert]'), 'the latest version loaded');
  Object.assign(draftOf('3'), { revision: draftOf('3').revision + 1, data: { ...draftOf('3').data, title: { ...draftOf('3').data.title, en: 'Saved on another device' } } });
  await type('#goal-title-en', 'Typed after another device saved');
  await until(text('[data-goal-alert-text]') + " === '这份草稿在别处更新过（另一个标签页或设备）。'", 'the stale revision refused', 6_000);
  assert.equal(draftOf('3').data.title.en, 'Saved on another device');
  await click('[data-goal-load]');
  await until("document.querySelector('#goal-title-en').value === 'Saved on another device'", 'the other device\'s version loaded');
  await click('[data-goal-close]');
  await send('Target.closeTarget', { targetId });

  // 25. Publishing: the checklist lists each change with its checks, all ticked, and the commit message; a change
  //     unticked stays a draft. The function makes one commit, the sheet follows its run to live with two anonymous
  //     requests, the published drafts are gone, and 发布记录 says so.
  await until(publishLabel + " === '发布 · 4'", 'four changes waiting');
  await click('[data-publish-open]');
  await until(publishSheetOpen + ' && ' + checklist + '.length === 4', 'the checklist');
  assert.deepEqual(await evaluate(checklist), ['修改 List100 #1 第一个目标（英文目标）', 'List100 #2 第二个目标：想做 → 进行中', '修改 List100 #3 第三个目标（英文目标）', '新目标 List100 #5 第五个目标']);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-publish-items] small')].map((line) => line.textContent)"), Array(4).fill('✓ 两种语言都已填写'));
  await click('#console-publish-3');
  await until(text('[data-publish-message]') + ".startsWith('Publish from console: 3 changes')", 'the commit message for three changes');
  assert.equal(await evaluate(text('[data-publish-message]')), 'Publish from console: 3 changes\n\n- List100 #1: edit\n- List100 #2: status todo → doing\n- List100 #5: add\n\nConsole-Publish: <发布编号>');
  const commitsBefore = appGitHub.commits.length;
  const readsBefore = github.reads.length;
  await press('[data-publish-actions]', '发布 3 项');
  await until(publishTitle + " === '已上线'", 'the publish live', 30_000);
  assert.equal(appGitHub.commits.length, commitsBefore + 1, 'one commit');
  const published = appGitHub.head();
  assert.deepEqual([published.author, published.paths], ['console-app[bot]', ['src/data/list100.json']]);
  assert.match(published.message, /^Publish from console: 3 changes\n\n- List100 #1: edit\n- List100 #2: status todo → doing\n- List100 #5: add\n\nConsole-Publish: [0-9a-f-]{36}$/);
  assert.deepEqual(JSON.parse(published.tree.get('src/data/list100.json')).map((goal) => [goal.id, goal.status]), [[1, 'done'], [2, 'doing'], [3, 'doing'], [4, 'todo'], [5, 'todo']]);
  assert.deepEqual(await evaluate(stepTones), ['ok', 'ok', 'ok', 'ok']);
  assert.match(await evaluate("document.querySelector('[data-publish-actions] a.btn-prominent').getAttribute('href')"), /^\/list-100\/\?v=[0-9a-f]{7}$/);
  assert.equal(github.reads.length - readsBefore, 2, 'following the run took the runs list and its jobs, nothing else');
  await click('[data-publish-close]');
  await until(publishLabel + " === '发布 · 1'", 'the one change left');
  assert.deepEqual(consoleDatabase.drafts.filter((draft) => !draft.deleted_at).map((draft) => draft.item_key), ['3'], 'the published drafts are gone; the unticked one stays');
  await click('.console-sidebar a[data-nav="history"]');
  await until(text('[data-history-list] li h3') + " === '已上线'", '发布记录 with the publish live');

  // 26. A failed check: the site stays as it was, and the sheet says which step failed and offers the log, one rerun
  //     and undoing the commit. Undoing asks first, makes one commit that puts main back, and the change is a draft again.
  runPlan.next = 'failure';
  await publishAll(1);
  await until(publishTitle + " === '检查没有通过，网站还是上一版'", 'the failed check', 30_000);
  assert.deepEqual(await evaluate(stepTones), ['ok', 'bad', 'off', 'off']);
  assert.equal(await evaluate(text('[data-publish-steps] li:nth-child(2) .console-step-detail')), '没有通过 · Run npm run verify');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-publish-actions] :is(a, button)')].map((item) => item.firstChild.textContent)"), ['查看日志', '重新运行一次', '撤回这次提交']);
  await press('[data-publish-actions]', '撤回这次提交');
  assert.match(await answer('yes', 'undoing the publish'), /^撤回这次发布？会生成一个反向提交，main 回到发布前的样子，这次的改动回到草稿。$/);
  await until(publishTitle + " === '已撤回，网站已更新'", 'the undo live', 30_000);
  assert.match(appGitHub.head().message, /^Undo console publish: 1 change\n\n- List100 #3: edit\n\nConsole-Undo: [0-9a-f-]{36}$/);
  assert.equal(JSON.parse(appGitHub.head().tree.get('src/data/list100.json'))[2].title.en, 'The third goal', 'main is back');
  await click('[data-publish-close]');
  await until(publishLabel + " === '发布 · 1' && " + rowMeta(3) + ".includes('有未发布的修改')", 'the undone change back as a draft');

  // 27. A failed check run again: GitHub runs the failed jobs again once, and the sheet follows them to live.
  runPlan.next = 'failure';
  await publishAll(1);
  await until(publishTitle + " === '检查没有通过，网站还是上一版'", 'the failed check again', 30_000);
  await press('[data-publish-actions]', '重新运行一次');
  await until(publishTitle + " === '已上线'", 'the rerun live', 30_000);
  assert.equal(appGitHub.state.rerunRequests.length, 1, 'one rerun');
  assert.ok(consoleDatabase.publishes.find((record) => record.commit_sha === appGitHub.head().oid).rerun_at, 'the rerun is used up');
  await click('[data-publish-close]');

  // 28. A goal changed on main since its draft began (by a merged pull request): the function commits nothing, the
  //     checklist says so and marks the goal, and the draft stays.
  await click('[data-goal-key="2"] [role="radio"][value="done"]');
  await until(publishLabel + " === '发布 · 1'", 'a change to goal 2');
  const onMain = JSON.parse(appGitHub.head().tree.get('src/data/list100.json'));
  appGitHub.addCommit('Reword a goal on GitHub (#31)', { 'src/data/list100.json': goalsText(onMain.map((goal) => (goal.id === 2 ? { ...goal, title: { ...goal.title, en: 'The second goal, reworded' } } : goal))) });
  const commitsBeforeConflict = appGitHub.commits.length;
  await publishAll(1);
  await until(text('[data-publish-alert]') + " === '有目标在别处改过（main 上的版本和你开始编辑时不一样）：载入最新的版本后再改。'", 'the conflict');
  assert.equal(await evaluate("document.querySelector('[data-publish-items] li').hasAttribute('data-problem')"), true, 'the goal is marked');
  assert.equal(appGitHub.commits.length, commitsBeforeConflict, 'nothing is committed');
  assert.equal(draftOf('2').data.status, 'done', 'the draft stays');
  await click('[data-publish-close]');

  // 29. The overview checks where main's commits came from: merged pull requests and the console's own commits pass,
  //     and anything else is named, since the next deploy a person starts (a merge, or Run workflow) would carry it.
  await forget();
  await open('/ideas/admin/#overview');
  await until(deployTitle + " === '网站与 main 一致'", 'the overview with the console\'s commits');
  await wait(1_000);
  assert.equal(await evaluate(shown('[data-main-warning]')), false, 'pull requests and the console\'s commits are accounted for');
  const stray = appGitHub.addCommit('Push straight to main', { 'README.md': 'Pushed\n' }, 'someone-else', 'someone-else');
  await forget();
  await open('/ideas/admin/#overview');
  await until(shown('[data-main-warning]'), 'the warning about a commit from elsewhere');
  assert.match(await evaluate(text('[data-main-warning]')), new RegExp('^main 上有 1 个提交既不是合并的 PR，也不是控制台发布的：' + stray.oid.slice(0, 7) + ' Push straight to main（\\d+月\\d+日 \\d\\d:\\d\\d）。如果不是你自己推送的，请到 GitHub 上检查：下一次部署会把它一起上线（改了控制台文件以外内容的，要等你合并 PR 或手动运行部署时才会上线）。$'));

  // 30. Text typed in a goal's sheet and not saved yet makes leaving the page ask, as unsaved idea text does.
  await open('/ideas/admin/#list100');
  await until(shown('[data-list100-editor]'), 'List100');
  await click('[data-goal-key="5"] .console-goal-open');
  await until(goalSheetOpen, 'the sheet of goal 5');
  await type('#goal-title-en', 'The fifth goal, once more');
  assert.equal(await evaluate(leavingAsks), true, 'leaving asks while the text is unsaved');
  await until(text('[data-goal-state]') + ".includes('已自动保存')", 'the autosave', 6_000);
  assert.equal(await evaluate(leavingAsks), false, 'and not once it is saved');
  await click('[data-goal-close]');

  // 31. Outcomes that are not known are said to be unknown and settled from main; nothing is said to be uncommitted
  //     before that is known. For a publish and for its undo: GitHub's answer to the function lost while main cannot
  //     be read, then a reload once it can; the function's answer to the browser lost, then a reload; each with a
  //     commit made and with none.
  const sheetText = "document.querySelector('[data-publish-sheet]').innerText";
  const historyTop = text('[data-history-list] li h3');
  const historyNote = text('[data-history-list] li .console-publish-note');
  const newest = () => consoleDatabase.publishes.at(-1);
  const consoleCommits = () => appGitHub.commits.filter((commit) => commit.author === 'console-app[bot]').length;
  const activeDraft = (key) => consoleDatabase.drafts.some((draft) => draft.item_key === key && !draft.deleted_at);
  async function waitFor(check, label, timeout = 15_000) {
    const deadline = Date.now() + timeout;
    while (!check()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label);
      await wait(100);
    }
  }
  async function changeStatus(key, status) {
    await open('/ideas/admin/#list100');
    await until(shown('[data-list100-editor]'), 'List100');
    await click('[data-goal-key="' + key + '"] [role="radio"][value="' + status + '"]');
    await until(publishLabel + " === '发布 · 1'", 'one change to goal ' + key);
  }
  async function undoNewest(label) {
    await open('/ideas/admin/#history');
    await until(text('[data-history-list] li:first-child button.console-danger') + " === '撤回'", 'the undo button in 发布记录');
    await press('[data-history-list] li:first-child', '撤回');
    await answer('yes', label);
  }
  consoleDatabase.drafts.length = 0;
  await open('/ideas/admin/#list100');
  await until(shown('[data-list100-editor]') + ' && ' + publishLabel + " === '发布'", 'List100 without drafts');
  assert.equal(await evaluate("document.querySelector('[data-goal-add] svg path').getAttribute('d')"), 'M12 5v14M5 12h14', '新增目标 carries a plus');

  // a) A publish, GitHub's answer lost after its commit, main unreadable meanwhile; then a reload.
  await changeStatus('3', 'done');
  assert.match(await evaluate(text('[data-goals-summary]')), /^发布后：/, 'with a change waiting, the summary is the list once published');
  let commits = consoleCommits();
  appGitHub.state.downAfterCommit = true;
  await publishAll(1);
  await until(publishTitle + " === '结果还不确定'", 'the unknown outcome of the publish');
  assert.doesNotMatch(await evaluate(sheetText), /没有提交/, 'nothing is said to be uncommitted while that is not known');
  assert.deepEqual([newest().status, consoleCommits()], ['unknown', commits + 1]);
  // Meanwhile main cannot be read: List100 falls back to the build's list, says publishing cannot be used right now
  // (not that it is not set up), and the sidebar counts the list it shows.
  await until(publishingNotice + "?.startsWith('现在不能发布：暂时连不上 GitHub')", 'the notice while main cannot be read');
  assert.equal(await evaluate(text('.console-sidebar [data-list100-nav-count]')), (await evaluate(text('[data-list100-static] h2'))).split(' ')[0], 'the sidebar counts the list shown');
  await click('[data-publish-close]');
  appGitHub.state.down = false;
  await open('/ideas/admin/#history');
  await waitFor(() => newest().status === 'committed', 'the publish settled from main after a reload');
  await until(historyTop + " === '已上线'", 'the publish live in 发布记录', 20_000);
  assert.deepEqual([newest().commit_sha, consoleCommits(), activeDraft('3')], [appGitHub.head().oid, commits + 1, false], 'recorded, not made again, the draft gone');

  // b) Its undo, GitHub's answer lost after the undo's commit; then a reload.
  appGitHub.state.downAfterCommit = true;
  await undoNewest('undoing a publish whose answer will be lost');
  await until(publishTitle + " === '撤回的结果还不确定'", 'the unknown outcome of the undo');
  assert.doesNotMatch(await evaluate(sheetText), /没有撤回|没有提交/);
  assert.equal(newest().status, 'undo_unknown');
  await click('[data-publish-close]');
  appGitHub.state.down = false;
  await open('/ideas/admin/#history');
  await waitFor(() => newest().status === 'reverted', 'the undo settled from main after a reload');
  await until(historyTop + " === '已撤回'", 'the undo in 发布记录');
  assert.deepEqual([consoleCommits(), activeDraft('3')], [commits + 2, true], 'one undo commit, the change a draft again');

  // c) A publish whose answer the browser loses after the commit: the sheet checks, finds it and follows it.
  await open('/ideas/admin/#list100');
  await until(publishLabel + " === '发布 · 1'", 'the undone change waiting again');
  functionAnswers.drop = 1;
  await publishAll(1);
  await until(publishTitle + " === '正在上线' || " + publishTitle + " === '已上线'", 'the publish found after its answer was lost', 20_000);
  assert.deepEqual([newest().status, consoleCommits(), functionAnswers.dropped], ['committed', commits + 3, 1], 'the answer was lost, the commit found');
  await click('[data-publish-close]');
  await open('/ideas/admin/#history');
  await until(historyTop + " === '已上线'", 'the publish live after a reload', 20_000);

  // d) Its undo, the answer lost in the browser.
  functionAnswers.drop = 1;
  await undoNewest('undoing with the answer lost');
  await until(publishTitle + " === '正在撤回' || " + publishTitle + " === '已撤回，网站已更新'", 'the undo found after its answer was lost', 20_000);
  assert.deepEqual([newest().status, consoleCommits(), functionAnswers.dropped], ['reverted', commits + 4, 2], 'the answer was lost, the undo found');
  await click('[data-publish-close]');
  await open('/ideas/admin/#history');
  await until(historyTop + " === '已撤回'", 'the undo in 发布记录 after a reload');

  // e) A publish whose commit request never reached GitHub, which then could not be read; then a reload: known.
  await open('/ideas/admin/#list100');
  await until(publishLabel + " === '发布 · 1'", 'the change waiting again');
  Object.assign(appGitHub.state, { dropCommit: true, downAfterCommit: true });
  await publishAll(1);
  await until(publishTitle + " === '结果还不确定'", 'the unknown outcome of a publish that made nothing');
  assert.doesNotMatch(await evaluate(sheetText), /没有提交/);
  await click('[data-publish-close]');
  appGitHub.state.down = false;
  await open('/ideas/admin/#history');
  await waitFor(() => newest().status === 'failed' && newest().reason === 'unanswered', 'the publish known to have made nothing');
  await until(historyTop + " === '没有提交' && " + historyNote + " === 'GitHub 当时没有回答；到 main 上核对后，确认这次没有提交。'", 'the known outcome in 发布记录');
  assert.deepEqual([consoleCommits(), activeDraft('3')], [commits + 4, true]);

  // f) A publish the function refused (main changed the goal), its answer lost in the browser: known as refused.
  const third = JSON.parse(appGitHub.head().tree.get('src/data/list100.json'));
  appGitHub.addCommit('Reword goal 3 on GitHub (#32)', { 'src/data/list100.json': goalsText(third.map((goal) => (goal.id === 3 ? { ...goal, title: { ...goal.title, en: 'The third goal, reworded' } } : goal))) });
  await open('/ideas/admin/#list100');
  await until(publishLabel + " === '发布 · 1'", 'the change waiting');
  functionAnswers.drop = 1;
  await publishAll(1);
  await until(text('[data-publish-alert]') + " === '有目标在别处改过（main 上的版本和你开始编辑时不一样）：载入最新的版本后再改。'", 'the refusal found after its answer was lost', 20_000);
  assert.deepEqual([consoleCommits(), functionAnswers.dropped], [commits + 4, 3]);
  await click('[data-publish-close]');
  await open('/ideas/admin/#history');
  await until(historyTop + " === '没有提交' && " + historyNote + " === '有目标在别处改过（main 上的版本和你开始编辑时不一样）：载入最新的版本后再改。'", 'the refused publish in 发布记录 after a reload');
  consoleDatabase.drafts.length = 0;

  // g) An undo whose commit request never reached GitHub, which then could not be read; then a reload: known.
  await changeStatus('2', 'done');
  await publishAll(1);
  await until(publishTitle + " === '正在上线' || " + publishTitle + " === '已上线'", 'a publish to undo', 20_000);
  await click('[data-publish-close]');
  Object.assign(appGitHub.state, { dropCommit: true, downAfterCommit: true });
  await undoNewest('an undo that will make nothing');
  await until(publishTitle + " === '撤回的结果还不确定'", 'the unknown outcome of an undo that made nothing');
  await click('[data-publish-close]');
  appGitHub.state.down = false;
  await open('/ideas/admin/#history');
  await waitFor(() => newest().status === 'committed' && newest().reason === 'unanswered', 'the undo known to have made nothing');
  await until(historyNote + " === '撤回没有完成：GitHub 当时没有回答；到 main 上核对后，确认这次没有提交。'", 'the known outcome of the undo in 发布记录');
  assert.equal(consoleCommits(), commits + 5, 'the publish, and no undo commit');

  // h) An undo the function refused (main changed the goal since), its answer lost in the browser: known as refused.
  const second = JSON.parse(appGitHub.head().tree.get('src/data/list100.json'));
  appGitHub.addCommit('Reword goal 2 on GitHub (#33)', { 'src/data/list100.json': goalsText(second.map((goal) => (goal.id === 2 ? { ...goal, title: { ...goal.title, en: 'The second goal, again' } } : goal))) });
  functionAnswers.drop = 1;
  await undoNewest('an undo the function refuses');
  await until(text('[data-publish-alert]') + " === '没有撤回：这些目标在这次发布之后又改过，撤回会覆盖后来的改动，所以没有撤回。'", 'the refused undo found after its answer was lost', 20_000);
  assert.deepEqual([consoleCommits(), functionAnswers.dropped], [commits + 5, 4]);
  await click('[data-publish-close]');
  await open('/ideas/admin/#history');
  await until(historyNote + " === '撤回没有完成：这些目标在这次发布之后又改过，撤回会覆盖后来的改动，所以没有撤回。'", 'the refused undo in 发布记录 after a reload');

  // 32. A console push the guard holds back (main has other changes since the last deploy): the sheet says why and
  //     points at running the workflow on GitHub, offers no rerun, and follows the owner's own run to live; a publish
  //     whose check fails right after that deploy is not counted as carried by it; held back again, the owner's merge
  //     of a pull request is followed to live instead.
  await changeStatus('1', 'doing');
  runPlan.next = 'guard';
  await publishAll(1);
  await until(publishTitle + " === '这次没有部署：控制台提交守卫拦下了它'", 'the run held back by the guard', 30_000);
  const blockedActions = await evaluate("[...document.querySelectorAll('[data-publish-actions] :is(a, button)')].map((item) => [item.firstChild.textContent, item.getAttribute('href')])");
  assert.deepEqual(blockedActions.map(([label]) => label), ['查看日志', '在 GitHub 上运行']);
  assert.equal(blockedActions[1][1], 'https://github.com/KosaTomoro/kosatomoro.github.io/actions/workflows/deploy.yml');
  assert.deepEqual(await evaluate(stepTones), ['ok', 'bad', 'off', 'wait']);
  await click('[data-publish-close]');
  const heldHead = appGitHub.head().oid;
  // The owner runs the workflow on main: a person's run of the same commit, which deploys.
  appGitHub.runs.set(999, { ...githubRun(999, heldHead, 'Check and deploy blog', new Date().toISOString(), 90, 'success'), event: 'workflow_dispatch', run_attempt: 1 });
  await open('/ideas/admin/#history');
  await until(historyTop + " === '已上线'", 'the held-back publish live after the owner\'s run', 20_000);
  // A publish right after that deploy whose own check fails: the deploy of an earlier commit, however recent, does not
  // carry it, so 发布记录 says the check failed rather than that it went live with that commit.
  await changeStatus('1', 'done');
  runPlan.next = 'failure';
  await publishAll(1);
  await until(publishTitle + " === '检查没有通过，网站还是上一版'", 'the failed check right after the owner\'s deploy', 30_000);
  await click('[data-publish-close]');
  // 发布记录 judges from the overview's reading: make a fresh one, which lists both runs, then open 发布记录 on it.
  await forget();
  await open('/ideas/admin/#overview');
  await until("document.querySelectorAll('[data-runs] .console-run').length > 0", 'a fresh reading of GitHub');
  await open('/ideas/admin/#history');
  await until(historyTop + " === '检查没有通过，网站还是上一版'", 'the failed publish in 发布记录, not carried by the earlier deploy', 20_000);
  await wait(1_000);
  assert.equal(await evaluate(historyTop), '检查没有通过，网站还是上一版', 'and it stays so with the reading in');
  // Held back again, and this time the owner merges a pull request: the sheet follows that later run, which carries
  // the held commit, to live.
  await changeStatus('1', 'doing');
  runPlan.next = 'guard';
  await publishAll(1);
  await until(publishTitle + " === '这次没有部署：控制台提交守卫拦下了它'", 'held back again', 30_000);
  const merged = appGitHub.addCommit('Fix the home page (#34)', { 'README.md': 'Merged after the hold\n' });
  await until(publishTitle + " === '已上线'", 'the held publish live with the merge', 90_000);
  assert.ok((await evaluate(text('[data-publish-lede]'))).startsWith('随 ' + merged.oid.slice(0, 7) + ' 一起上线'), 'carried by the merge');
  await click('[data-publish-close]');

  // 33. The List100 count in the sidebar and on the overview is main's once main's goals are read.
  const visibleOnMain = JSON.parse(appGitHub.head().tree.get('src/data/list100.json')).filter((goal) => !goal.hidden);
  await open('/ideas/admin/#overview');
  await until(text('.console-sidebar [data-list100-nav-count]') + " === '" + visibleOnMain.length + "' && " + text('[data-list100-tile-count]') + " === '" + visibleOnMain.length + "'", 'the counts from main');
  const tally = (status) => visibleOnMain.filter((goal) => goal.status === status).length;
  assert.equal(await evaluate(text('[data-list100-tile-note]')), 'main 上现在：' + tally('done') + ' 项已完成 · ' + tally('doing') + ' 项进行中 · ' + tally('todo') + ' 项想做');

  // 34. Escape closes a goal's sheet, and the focus goes back to that goal, drawn anew. (The browser closes the sheet
  //     only after its cancel event, so the console must not hand the focus back before then.)
  await open('/ideas/admin/#list100');
  await until(shown('[data-list100-editor]'), 'List100');
  const escapeKey = await evaluate("document.querySelector('[data-goal-list] li[data-goal-key]').dataset.goalKey");
  const escapeOpen = '[data-goal-key="' + escapeKey + '"] .console-goal-open';
  await evaluate('(() => { const button = document.querySelector(' + JSON.stringify(escapeOpen) + '); button.focus(); button.click(); })()');
  await until(goalSheetOpen, 'the goal sheet');
  for (const phase of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: phase, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until("!document.querySelector('[data-goal-sheet]').open && !!document.activeElement?.matches(" + JSON.stringify(escapeOpen) + ')', 'the focus back on the goal after Escape');

  // --- 没用的小玩意 ---------------------------------------------------------------------------------------------------
  const curiositiesNotice = text('[data-curiosities-notice]');
  const videoSheetOpen = "document.querySelector('[data-video-sheet]').open";
  const factSheetOpen = "document.querySelector('[data-fact-sheet]').open";
  const itemState = (sheet) => text(`[data-${sheet}-sheet] [data-item-state]`);
  const rowKeys = (kind) => `[...document.querySelectorAll('[data-${kind}-list] li[data-${kind}-key]')].map((row) => row.dataset.${kind}Key).join()`;
  const draftOfKind = (kind, key) => consoleDatabase.drafts.find((draft) => draft.kind === kind && draft.item_key === key && !draft.deleted_at);
  const onMainNow = (path) => JSON.parse(appGitHub.head().tree.get(path));
  /** A picture drawn in the page and encoded by Chrome, so it is a real image: its bytes as base64. */
  const picture = (width, height, type, label = 'stand-in') => evaluate(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = ${width};
    canvas.height = ${height};
    const context = canvas.getContext('2d');
    const gradient = context.createLinearGradient(0, 0, ${width}, ${height});
    gradient.addColorStop(0, '#b8562f');
    gradient.addColorStop(1, '#e7c76a');
    context.fillStyle = gradient;
    context.fillRect(0, 0, ${width}, ${height});
    context.fillStyle = '#2b2620';
    context.font = '64px sans-serif';
    context.fillText(${JSON.stringify(label)}, 48, 120);
    const blob = await new Promise((done) => canvas.toBlob(done, '${type}', 0.9));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  })()`);

  // 35. Which update the console waits for. With no function, 没用的小玩意 says what List100 says. With the Phase 2
  //     function (the real one, from the commit that brought the Phase 2 migration), List100 works and 没用的小玩意 stays
  //     read-only and asks for the function to be deployed again; the Phase 2 database with this function asks for
  //     the second migration; with both up to date it is editable, and its counts follow main.
  setUp.function = false;
  await open('/ideas/admin/#curiosities');
  await until(shown('[data-curiosities-static]') + ' && ' + curiositiesNotice + "?.startsWith('发布还没有设置好：连不上发布函数')", 'no function: the read-only lists');
  setUp.function = true;
  const phase2Commit = spawnSync('git', ['log', '--diff-filter=A', '--format=%H', '--', 'supabase/migrations/20261224000000_console_publishing.sql'], { cwd: root, encoding: 'utf8' }).stdout.trim().split('\n').at(-1);
  assert.match(phase2Commit, /^[0-9a-f]{40}$/, 'the commit that brought the Phase 2 function is in the history');
  for (const file of ['console-publish/handler.ts', 'console-publish/content.ts', 'console-publish/github.ts', 'console-publish/config.ts', '_shared/content-schema.ts', '_shared/dates.ts']) {
    const shown = spawnSync('git', ['show', `${phase2Commit}:supabase/functions/${file}`], { cwd: root, encoding: 'utf8' });
    assert.equal(shown.status, 0, shown.stderr);
    mkdirSync(join(work, 'phase2', file, '..'), { recursive: true });
    writeFileSync(join(work, 'phase2', file), shown.stdout);
  }
  const { createHandler: createPhase2Handler } = await import(pathToFileURL(join(work, 'phase2/console-publish/handler.ts')).href);
  const currentFunction = consoleFunction;
  // An older publish function, run with the same settings as this one.
  const oldFunction = (create) => create({
    env: (name) => ({ SUPABASE_URL: supabaseUrl, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_test' }), CONSOLE_GITHUB_APP_ID: '424242', CONSOLE_GITHUB_PRIVATE_KEY: appKey.privateKey })[name],
    origins: [site], githubApi: 'https://github.test', log: () => {},
    fetch: (input, init) => (new URL(typeof input === 'string' ? input : input.url).origin === 'https://github.test' ? appGitHub.fetch(input, init) : fetch(input, init)),
  });
  consoleFunction = oldFunction(createPhase2Handler);
  await open('/ideas/admin/#curiosities');
  await until(shown('[data-curiosities-static]') + ' && ' + curiositiesNotice + " === '没用的小玩意还不能编辑：发布函数还是上一个版本，用原来的部署命令重新部署一次 console-publish 就可以了。下面是网站上现在的内容，只能查看；List100 照常可以编辑和发布。'", 'the Phase 2 function: what to update');
  assert.ok(!(await evaluate(shown('[data-video-add]'))), 'nothing to add with');
  await open('/ideas/admin/#list100');
  await until(shown('[data-list100-editor]'), 'List100 with the Phase 2 function');
  consoleFunction = currentFunction;
  consoleDatabase.setPhase(2);
  await open('/ideas/admin/#curiosities');
  await until(curiositiesNotice + " === '没用的小玩意还不能编辑：Supabase 还缺一个迁移，在 SQL Editor 执行 20261225000000_console_curiosities.sql 就可以了。下面是网站上现在的内容，只能查看；List100 照常可以编辑和发布。'", 'the Phase 2 database: what to update');
  await open('/ideas/admin/#list100');
  await until(shown('[data-list100-editor]'), 'List100 with the Phase 2 database');
  consoleDatabase.setPhase(3);
  await open('/ideas/admin/#curiosities');
  await until(shown('[data-curiosities-editor]') + ' && ' + curiositiesNotice + " === '改动会自动存成私人草稿，只有你能看到。新封面先放在私有的存储里，发布时和内容一起提交。'", 'the editor');
  assert.equal(await evaluate(rowKeys('video')), 'browserVid2,browserVid1', 'newest first');
  assert.equal(await evaluate(rowKeys('fact')), '2,1');
  await until(text('.console-sidebar [data-curiosities-nav-count]') + " === '4'", 'the sidebar counting main\'s videos and facts');
  await open('/ideas/admin/#overview');
  await until(text('[data-videos-tile-count]') + " === '2' && " + text('[data-facts-tile-count]') + " === '2'", 'the tiles counting main');
  assert.equal(await evaluate(text('[data-videos-tile-note]')), 'main 上现在：2 支上线');

  // 36. A new fact takes the next id, is saved two seconds after typing stops, and cannot be published without English.
  //     (First a List100 change, for the mixed publish below.)
  consoleDatabase.drafts.length = 0;
  const statusWords = { todo: '想做', doing: '进行中', done: '已完成' };
  const goalNow = onMainNow('src/data/list100.json').find((goal) => goal.id === 2).status;
  const goalNext = goalNow === 'doing' ? 'todo' : 'doing';
  await changeStatus('2', goalNext);
  await open('/ideas/admin/#curiosities');
  await until(shown('[data-curiosities-editor]'), 'the editor');
  await click('[data-fact-add]');
  await until(factSheetOpen + ' && ' + text('[data-fact-sheet] [data-item-title]') + " === '新小知识 #3'", 'a new fact, #3');
  for (const [field, words] of [['#fact-topic-zh', '夹具'], ['#fact-title-zh', '浏览器小知识 3'], ['#fact-body-zh', '第三条的正文。\n\n第二段。']]) await type(field, words);
  await until(itemState('fact') + "?.includes('已自动保存')", 'the fact saved as a draft', 8000);
  assert.equal(draftOfKind('fact', '3')?.data.zh.body, '第三条的正文。\n\n第二段。', 'a blank line starts a paragraph, and is kept');
  assert.ok(await evaluate("document.querySelector('[data-fact-sheet] [data-item-publish]').disabled"), 'no English, no publishing');
  for (const [field, words] of [['#fact-topic-en', 'Fixture'], ['#fact-title-en', 'Browser fact 3'], ['#fact-body-en', 'Body of fact 3.\n\nSecond paragraph.']]) await type(field, words);
  await until("!document.querySelector('[data-fact-sheet] [data-item-publish]').disabled", 'publishable with both languages');
  await click('[data-fact-sheet] [data-item-close]');

  // 37. A video from its YouTube link: the title from oEmbed and the thumbnail from i.ytimg.com, both answered here and
  //     never by YouTube; the cover encoded in the page (WebP in Chrome), kept in the private bucket under its hash, and
  //     saved with the draft. One publish then takes a List100 change, the video and the fact in one commit, with the
  //     cover file, followed to live; the upload leaves the bucket.
  youtube.thumbnail = Buffer.from(await picture(1280, 720, 'image/jpeg'), 'base64');
  await click('[data-video-add]');
  await until(videoSheetOpen + ' && ' + text('[data-video-sheet] [data-item-title]') + " === '新视频'", 'a new video');
  assert.equal(await evaluate(itemState('video')), '草稿（从未发布） · 贴上 YouTube 链接后才会自动保存');
  await type('#video-link', 'https://youtu.be/browserVid3?si=shared');
  await until("document.querySelector('#video-title-zh').value === '替身视频的 YouTube 标题'", 'the title from oEmbed');
  await until(text('[data-cover-status]') + "?.includes('封面已保存（WebP')", 'the thumbnail encoded and saved', 20_000);
  const uploaded = [...consoleDatabase.uploads.keys()];
  assert.equal(uploaded.length, 1);
  assert.match(uploaded[0], /^covers\/browserVid3-[0-9a-f]{12}\.webp$/, 'named after the video and its hash');
  const coverBytes = consoleDatabase.uploads.get(uploaded[0]).bytes;
  assert.equal(coverBytes.toString('ascii', 0, 4) + coverBytes.toString('ascii', 8, 12), 'RIFFWEBP', 'a WebP made by the page');
  assert.equal(createHash('sha256').update(coverBytes).digest('hex').slice(0, 12), uploaded[0].slice('covers/browserVid3-'.length, -'.webp'.length), 'and the name is its hash');
  assert.deepEqual(youtube.answered.slice(0, 2).sort(), ['oembed browserVid3', 'thumbnail browserVid3 maxresdefault']);
  assert.ok(await evaluate(shown('[data-cover-preview]')), 'the cover shown');
  for (const [field, words] of [['#video-title-en', 'Stand-in video'], ['#video-tag-zh', '夹具'], ['#video-tag-en', 'Fixture'], ['#video-duration', '1:23']]) await type(field, words);
  await until(itemState('video') + "?.includes('已自动保存')", 'the video saved', 8000);
  await waitFor(() => draftOfKind('video', 'browserVid3')?.data.duration === '1:23', 'the draft with the duration');
  assert.equal(draftOfKind('video', 'browserVid3').data.cover, `/images/videos/${uploaded[0].slice('covers/'.length)}`);
  await click('[data-video-sheet] [data-item-close]');
  await until(publishLabel + " === '发布 · 3'", 'three changes waiting, of three kinds');
  await publishAll(3);
  assert.deepEqual(await evaluate(checklist), [`List100 #2 第二个目标：${statusWords[goalNow]} → ${statusWords[goalNext]}`, '新视频《替身视频的 YouTube 标题》', '新小知识 #3 浏览器小知识 3']);
  await until(publishTitle + " === '已上线'", 'the mixed publish live', 30_000);
  const mixed = appGitHub.head();
  assert.deepEqual(mixed.paths, ['src/data/list100.json', 'src/data/videos.json', 'src/data/curiosities.json', `public/images/videos/${uploaded[0].slice('covers/'.length)}`], 'one commit: three data files and the cover');
  assert.ok(Buffer.from(mixed.tree.get(`public/images/videos/${uploaded[0].slice('covers/'.length)}`)).equals(coverBytes), 'the cover as uploaded');
  assert.match(mixed.message, new RegExp(`^Publish from console: 3 changes\n\n- List100 #2: status ${goalNow} → ${goalNext}\n- Video browserVid3: add\n- Fact #3: add\n\nConsole-Publish: [0-9a-f-]{36}$`));
  assert.equal(consoleDatabase.uploads.size, 0, 'the upload left the bucket once on main');
  assert.equal(onMainNow('src/data/videos.json')[0].youtube, 'browserVid3', 'the newest video first');
  await click('[data-publish-close]');
  await open('/ideas/admin/#history');
  await until(text('[data-history-list] li .console-publish-items') + "?.includes('新视频《替身视频的 YouTube 标题》')", '发布记录 naming the video');

  // 38. A cover of the owner's own: a 4:3 picture from a file, cropped to 16:9 with the keyboard, encoded and uploaded;
  //     the publish writes the data file and the new cover, nothing else.
  await open('/ideas/admin/#curiosities');
  await until(shown('[data-curiosities-editor]'), 'the editor');
  await click('[data-video-key="browserVid1"] .console-item-open');
  await until(videoSheetOpen + " && document.querySelector('#video-link').readOnly", 'a published video, its link locked');
  await evaluate(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(await picture(1200, 900, 'image/png'))}), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'photo.png', { type: 'image/png' }));
    const input = document.querySelector('[data-cover-file]');
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await until(shown('[data-cover-crop]') + " && document.activeElement?.matches('[data-cover-canvas]')", 'the crop box, focused');
  for (const key of ['ArrowDown', 'ArrowDown', '+', '+']) {
    for (const phase of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: phase, key, code: key === '+' ? 'Equal' : key, ...(key === '+' ? { text: '+' } : {}) });
  }
  await until("Number(document.querySelector('[data-cover-zoom]').value) > 1.1", 'zoomed with the keyboard');
  await click('[data-cover-use]');
  await until(text('[data-cover-status]') + "?.includes('封面已保存')", 'the own cover saved', 20_000);
  const own = [...consoleDatabase.uploads.keys()].find((name) => name.startsWith('covers/browserVid1-'));
  assert.ok(own, 'uploaded under the video\'s name');
  await waitFor(() => draftOfKind('video', 'browserVid1')?.data.cover === `/images/videos/${own.slice('covers/'.length)}`, 'the draft with the new cover');
  await click('[data-video-sheet] [data-item-close]');
  await publishAll(1);
  assert.deepEqual(await evaluate(checklist), ['修改视频《浏览器视频 1》（封面）']);
  await until(publishTitle + " === '已上线'", 'the cover change live', 30_000);
  assert.deepEqual(appGitHub.head().paths, ['src/data/videos.json', `public/images/videos/${own.slice('covers/'.length)}`]);
  await click('[data-publish-close]');

  // 39. Undo: the cover change's undo puts the old cover back and leaves the new file in the repository; taking a fact
  //     offline and putting it back are each a publish of their own.
  const coverFile = `public/images/videos/${own.slice('covers/'.length)}`;
  await undoNewest('undoing the cover change');
  await until(publishTitle + " === '已撤回，网站已更新'", 'the cover change undone', 30_000);
  assert.equal(onMainNow('src/data/videos.json').find((video) => video.youtube === 'browserVid1').cover, '/images/videos/browserVid1.png', 'the old cover back');
  assert.ok(appGitHub.head().tree.has(coverFile), 'the new cover file stays, unused');
  assert.equal(draftOfKind('video', 'browserVid1')?.data.cover, `/${coverFile.slice('public/'.length)}`, 'the change is a draft again, its cover on main now');
  await click('[data-publish-close]');
  await open('/ideas/admin/#curiosities');
  await until(shown('[data-curiosities-editor]'), 'the editor');
  await click('[data-fact-key="2"] .console-item-open');
  await until(factSheetOpen, 'fact 2');
  await press('[data-fact-sheet] .console-sheet-actions', '下线');
  await waitFor(() => draftOfKind('fact', '2')?.data.hidden === true, 'fact 2 to go offline as a draft');
  await click('[data-fact-sheet] [data-item-close]');
  await until("(document.querySelector('[data-fact-key=\"2\"] .console-meta')?.textContent ?? '').includes('下线待发布')", 'marked as going offline');

  // 40. GitHub finishing a commit only after the function's first look: the sheet says the outcome is not known, never
  //     that nothing was committed, and follows the commit to live once main has it.
  appGitHub.state.lateCommit = true;
  await publishAll(2);
  await until(publishTitle + " === '结果还不确定'", 'not known yet');
  assert.doesNotMatch(await evaluate("document.querySelector('[data-publish-sheet]').innerText"), /没有提交/);
  appGitHub.releaseLateCommit();
  await until(publishTitle + " === '已上线'", 'found on main and followed to live', 60_000);
  assert.equal(onMainNow('src/data/curiosities.json').find((fact) => fact.id === 2).hidden, true, 'fact 2 offline on main');
  await click('[data-publish-close]');

  // 41. Uploads that no draft names leave the private bucket when the console opens, once they are an hour old (a
  //     draft deleted for good, a link changed to another video); a recent one, and an old one a draft names, stay.
  const hoursAgo = (hours) => new Date(Date.now() - hours * 60 * 60_000).toISOString();
  const upload = (name, created) => consoleDatabase.uploads.set(`covers/${name}`, { bytes: Buffer.from('stand-in'), type: 'image/webp', id: crypto.randomUUID(), created });
  upload('browserVid2-aaaaaaaaaaaa.webp', hoursAgo(2));
  upload('browserVid2-bbbbbbbbbbbb.webp', hoursAgo(0.1));
  upload('browserVid2-cccccccccccc.webp', hoursAgo(30));
  const onMainVideo = onMainNow('src/data/videos.json').find((video) => video.youtube === 'browserVid2');
  consoleDatabase.rpc('save_console_draft', { p_id: crypto.randomUUID(), p_kind: 'video', p_key: 'browserVid2', p_data: { ...onMainVideo, cover: '/images/videos/browserVid2-cccccccccccc.webp' }, p_base: onMainVideo, p_revision: null });
  await open('/ideas/admin/#curiosities');
  await until(shown('[data-curiosities-editor]'), 'the editor');
  await waitFor(() => !consoleDatabase.uploads.has('covers/browserVid2-aaaaaaaaaaaa.webp'), 'the stale upload swept');
  assert.ok(consoleDatabase.uploads.has('covers/browserVid2-bbbbbbbbbbbb.webp'), 'an upload less than an hour old stays');
  assert.ok(consoleDatabase.uploads.has('covers/browserVid2-cccccccccccc.webp'), 'an upload a draft names stays');

  // 42. 用 YouTube 缩略图 changes the cover and nothing else, and asks YouTube for nothing but the thumbnail: a
  //     published video keeps its own title, and so does a never-published draft whose title was edited. Only
  //     重新获取标题和封面, on a video never published, replaces the title. (YouTube has titles for both videos here.)
  Object.assign(youtubeTitles, { browserVid2: 'YouTube 上 browserVid2 的标题', browserVid4: 'YouTube 上 browserVid4 的标题' });
  const coverStatus = text('[data-cover-status]');
  const asked = () => youtube.answered.length;
  const pressThumbnail = async (label) => {
    const before = await evaluate(coverStatus);
    await click('[data-cover-youtube]');
    await until(coverStatus + " !== " + JSON.stringify(before) + " && (" + coverStatus + "?.includes('封面已保存') ?? false)", label, 20_000);
  };
  await open('/ideas/admin/#curiosities');
  await until(shown('[data-curiosities-editor]'), 'the editor');
  await click('[data-video-key="browserVid2"] .console-item-open');
  await until(videoSheetOpen + " && document.querySelector('#video-link').readOnly", 'a published video');
  const ownTitle = await value('#video-title-zh');
  let answeredBefore = asked();
  await pressThumbnail('the thumbnail as the cover of a published video');
  assert.equal(await value('#video-title-zh'), ownTitle, 'a published video keeps its own title');
  assert.deepEqual(youtube.answered.slice(answeredBefore), ['thumbnail browserVid2 maxresdefault'], 'only the thumbnail was asked for');
  await waitFor(() => /^\/images\/videos\/browserVid2-[0-9a-f]{12}\.webp$/.test(draftOfKind('video', 'browserVid2')?.data.cover ?? '') && draftOfKind('video', 'browserVid2').data.cover !== '/images/videos/browserVid2-cccccccccccc.webp', 'the new cover saved');
  assert.equal(draftOfKind('video', 'browserVid2').data.zh.title, ownTitle, 'and the saved draft keeps it too');
  // Saved, and named by no other draft: the upload it replaced leaves the bucket.
  await waitFor(() => !consoleDatabase.uploads.has('covers/browserVid2-cccccccccccc.webp'), 'the replaced upload removed once the new cover was saved');
  await click('[data-video-sheet] [data-item-close]');
  // A draft never published, its title edited by the owner.
  await click('[data-video-add]');
  await until(videoSheetOpen, 'a new video');
  await type('#video-link', 'https://youtu.be/browserVid4');
  await until("document.querySelector('#video-title-zh').value === 'YouTube 上 browserVid4 的标题'", 'the empty title filled from oEmbed');
  await until(coverStatus + "?.includes('封面已保存')", 'its thumbnail saved', 20_000);
  await type('#video-title-zh', '我自己写的标题');
  await until(itemState('video') + "?.includes('已自动保存')", 'the edited title saved', 8000);
  await waitFor(() => draftOfKind('video', 'browserVid4')?.data.zh.title === '我自己写的标题', 'the edited title in the draft');
  answeredBefore = asked();
  await evaluate("document.querySelector('[data-cover-status]').textContent = ''");
  await pressThumbnail('the thumbnail again on the draft');
  assert.equal(await value('#video-title-zh'), '我自己写的标题', 'an edited title stays');
  assert.deepEqual(youtube.answered.slice(answeredBefore), ['thumbnail browserVid4 maxresdefault'], 'and YouTube was not asked for the title');
  assert.equal(draftOfKind('video', 'browserVid4').data.zh.title, '我自己写的标题');
  // The explicit 重新获取标题和封面 replaces it on a video never published, as asked.
  await click('[data-video-fetch]');
  await until("document.querySelector('#video-title-zh').value === 'YouTube 上 browserVid4 的标题'", 'the title fetched again on request');
  await until(itemState('video') + "?.includes('已自动保存')", 'saved', 8000);
  await click('[data-video-sheet] [data-item-close]');

  // 43. A new cover's upload replaces the old one in the bucket only after the draft naming it is saved. A save
  //     refused because another device saved first leaves the old upload, which the draft in the database still names;
  //     one named by a recently deleted draft stays too; one that nothing names any more goes once the save is in.
  const ownCover = async (label) => {
    await evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(await picture(1200, 900, 'image/png', label))}), (char) => char.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'photo.png', { type: 'image/png' }));
      const input = document.querySelector('[data-cover-file]');
      input.files = data.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until(shown('[data-cover-crop]'), 'the crop box');
    const before = await evaluate(coverStatus);
    await click('[data-cover-use]');
    await until(coverStatus + " !== " + JSON.stringify(before) + " && (" + coverStatus + "?.includes('封面已保存') ?? false)", 'the own cover uploaded', 20_000);
  };
  const uploadOf = (key) => `covers/${draftOfKind('video', key).data.cover.slice('/images/videos/'.length)}`;
  const coverA = uploadOf('browserVid4');
  assert.ok(consoleDatabase.uploads.has(coverA), 'the draft\'s cover waits in the bucket');
  await open('/ideas/admin/#curiosities');
  await until(shown('[data-curiosities-editor]'), 'the editor');
  await click('[data-video-key="browserVid4"] .console-item-open');
  await until(videoSheetOpen, 'the draft');
  // Another device saves this draft meanwhile: this tab's next save is refused.
  const elsewhere = draftOfKind('video', 'browserVid4');
  Object.assign(elsewhere, { revision: elsewhere.revision + 1, data: { ...elsewhere.data, duration: '9:59' } });
  await ownCover('refused');
  await until(shown('[data-video-sheet] [data-item-alert]'), 'the save refused as a conflict', 10_000);
  await wait(1_500);
  assert.equal(draftOfKind('video', 'browserVid4').data.cover, `/images/videos/${coverA.slice('covers/'.length)}`, 'the draft in the database still names the old cover');
  assert.ok(consoleDatabase.uploads.has(coverA), 'so the old upload stays in the bucket');
  await click('[data-video-sheet] [data-item-load]');
  await until("document.querySelector('[data-video-sheet] [data-item-alert]').hidden", 'the latest loaded');
  await click('[data-video-sheet] [data-item-close]');
  // A recently deleted draft names the old cover: replaced and saved, it stays all the same.
  consoleDatabase.drafts.push({
    id: crypto.randomUUID(), kind: 'video', item_key: 'browserVid4', data: { ...draftOfKind('video', 'browserVid4').data }, base: null, revision: 1,
    created_at: hoursAgo(48), updated_at: hoursAgo(24), deleted_at: hoursAgo(24),
  });
  await open('/ideas/admin/#curiosities');
  await until(shown('[data-curiosities-editor]'), 'the editor');
  await click('[data-video-key="browserVid4"] .console-item-open');
  await until(videoSheetOpen, 'the draft');
  await ownCover('kept');
  await until(itemState('video') + "?.includes('已自动保存')", 'the new cover saved', 8000);
  const coverC = uploadOf('browserVid4');
  assert.notEqual(coverC, coverA);
  await wait(1_500);
  assert.ok(consoleDatabase.uploads.has(coverA), 'an upload a recently deleted draft names stays');
  // Nothing names the cover it replaces now: once the save is in, that upload leaves the bucket.
  await ownCover('removed');
  await until(itemState('video') + "?.includes('已自动保存')", 'saved again', 8000);
  await waitFor(() => uploadOf('browserVid4') !== coverC, 'the draft naming the newest cover');
  await waitFor(() => !consoleDatabase.uploads.has(coverC), 'the upload nothing names removed after the save');
  assert.ok(consoleDatabase.uploads.has(uploadOf('browserVid4')), 'the new cover stays');
  await click('[data-video-sheet] [data-item-close]');

  // 44. 关于 waits for its updates and says which: the function, the Phase 2 function and the Phase 3 function against
  //     each database, with List100 and 没用的小玩意 working as far as each mix allows.
  const aboutNotice = text('[data-about-notice]');
  const aboutTail = '下面是网站上现在的内容，只能查看；其他分区照常。';
  const sql = (file) => `在 Supabase 的 SQL Editor 执行 ${file}`;
  const redeploy = '用原来的部署命令重新部署一次发布函数 console-publish';
  // Phase 5's migration brings Phase 4's changes too, so the step names it (and says so).
  const aboutSql = `${sql('20261227000000_console_articles.sql')}（它也包括 20261226000000_console_about.sql 的内容）`;
  const curiositiesSql = sql('20261225000000_console_curiosities.sql');
  const oneStep = (step) => `关于还不能编辑，还差一步：${step}。${aboutTail}`;
  const twoSteps = (firstAvatar, secondAvatar) => `关于还不能编辑，还差两步：① ${firstAvatar}；② ${secondAvatar}。${aboutTail}`;
  const threeSteps = (firstAvatar, secondAvatar, third) => `关于还不能编辑，还差三步：① ${firstAvatar}；② ${secondAvatar}；③ ${third}。${aboutTail}`;
  consoleDatabase.drafts.length = 0;
  consoleDatabase.setPhase(4);
  setUp.function = false;
  await open('/ideas/admin/#about');
  await until(shown('[data-about-static]') + ' && ' + aboutNotice + "?.startsWith('发布还没有设置好：连不上发布函数')", 'no function: the read-only view');
  setUp.function = true;
  // The Phase 3 function, from the commit that brought the Phase 3 migration.
  const phase3Commit = spawnSync('git', ['log', '--diff-filter=A', '--format=%H', '--', 'supabase/migrations/20261225000000_console_curiosities.sql'], { cwd: root, encoding: 'utf8' }).stdout.trim().split('\n').at(-1);
  assert.match(phase3Commit, /^[0-9a-f]{40}$/, 'the commit that brought the Phase 3 function is in the history');
  for (const file of ['console-publish/handler.ts', 'console-publish/content.ts', 'console-publish/github.ts', 'console-publish/config.ts', 'console-publish/images.ts', '_shared/content-schema.ts', '_shared/dates.ts']) {
    const shown = spawnSync('git', ['show', `${phase3Commit}:supabase/functions/${file}`], { cwd: root, encoding: 'utf8' });
    assert.equal(shown.status, 0, shown.stderr);
    mkdirSync(join(work, 'phase3', file, '..'), { recursive: true });
    writeFileSync(join(work, 'phase3', file), shown.stdout);
  }
  const { createHandler: createPhase3Handler } = await import(pathToFileURL(join(work, 'phase3/console-publish/handler.ts')).href);
  const aboutVersions = [
    ['this function, the Phase 3 database', currentFunction, 3, oneStep(aboutSql), true],
    ['this function, the Phase 2 database', currentFunction, 2, twoSteps(curiositiesSql, aboutSql), false],
    ['the Phase 3 function, the new database', oldFunction(createPhase3Handler), 4, oneStep(redeploy), true],
    ['the Phase 3 function, the Phase 3 database', oldFunction(createPhase3Handler), 3, twoSteps(aboutSql, redeploy), true],
    ['the Phase 2 function, the new database', oldFunction(createPhase2Handler), 4, oneStep(redeploy), false],
    ['the Phase 2 function, the Phase 3 database', oldFunction(createPhase2Handler), 3, twoSteps(aboutSql, redeploy), false],
    ['the Phase 2 function, the Phase 2 database', oldFunction(createPhase2Handler), 2, threeSteps(curiositiesSql, aboutSql, redeploy), false],
  ];
  for (const [label, handler, phase, says, curiositiesEditable] of aboutVersions) {
    consoleFunction = handler;
    consoleDatabase.setPhase(phase);
    await open('/ideas/admin/#about');
    await until(shown('[data-about-static]') + ' && ' + aboutNotice + ' === ' + JSON.stringify(says), '关于 with ' + label);
    assert.ok(!(await evaluate(shown('[data-about-editor]'))), label + ': nothing to edit');
    await open('/ideas/admin/#curiosities');
    await until(curiositiesEditable ? shown('[data-curiosities-editor]') : shown('[data-curiosities-static]'), 'videos and facts with ' + label);
    await open('/ideas/admin/#list100');
    await until(shown('[data-list100-editor]'), 'List100 with ' + label);
  }
  consoleFunction = currentFunction;
  consoleDatabase.setPhase(4);

  // 45. Editing: the fields show main's profile; a change is saved two seconds after typing stops as a draft of the
  //     whole profile, based on main's; both languages are needed; paragraphs and jobs can be added and removed, and a
  //     job moves to its place by its start once it is left.
  const errorsBefore = pageErrors.length;
  const aboutState = text('[data-about-state]');
  const aboutField = (key) => `[data-about-input="${key}"]`;
  const profileDraft = () => consoleDatabase.drafts.find((draft) => draft.kind === 'profile' && !draft.deleted_at);
  const aboutSaved = aboutState + "?.includes('已自动保存')";
  const aboutPublishable = "!document.querySelector('[data-about-publish]').disabled";
  const introAreas = (language) => `document.querySelectorAll('[data-intro-list="${language}"] textarea').length`;
  const jobStarts = "[...document.querySelectorAll('[data-job-list] [data-job-input=\"start\"]')].map((input) => input.value).join()";
  // Chrome sends no focus events to a page it holds unfocused, which it may after the other tabs this test opened and
  // closed; the editor reorders jobs and shows what is missing when a field is left.
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await open('/ideas/admin/#about');
  await until(shown('[data-about-editor]') + ' && ' + aboutNotice + " === '改动会自动存成私人草稿，只有你能看到。新头像先放在私有的存储里，发布时和内容一起提交。'", 'the 关于 editor');
  assert.equal(await value(aboutField('welcome.en')), 'Welcome to the fixture.');
  assert.equal(await value(aboutField('birth')), '2001-02');
  assert.equal(await evaluate(introAreas('zh')), 2);
  assert.equal(await evaluate(jobStarts), '2025-03,2024-01');
  assert.match(await evaluate(aboutState), /^已上线 · 和网站上一致/);
  assert.ok(await evaluate("document.querySelector('[data-about-publish]').disabled && document.querySelector('[data-about-discard]').hidden"), 'nothing to publish or discard yet');
  await type(aboutField('welcome.en'), 'Hello from the console.');
  await wait(1000);
  assert.equal(profileDraft(), undefined, 'nothing is saved while typing');
  await until(aboutSaved, 'the autosave', 6_000);
  assert.deepEqual([profileDraft().kind, profileDraft().item_key, profileDraft().data.welcome.en, profileDraft().base.welcome.en], ['profile', 'profile', 'Hello from the console.', 'Welcome to the fixture.']);
  await until(publishLabel + " === '发布 · 1'", 'one change waiting');
  await type(aboutField('welcome.zh'), '');
  await until(text('[data-about-error="welcome.zh"]') + " === '请填写中文欢迎语。' && document.querySelector('[data-about-publish]').disabled", 'a language left empty');
  await type(aboutField('welcome.zh'), '欢迎来到夹具。');
  await until(aboutPublishable, 'publishable again');
  await click('[data-intro-add="zh"]');
  assert.deepEqual(await evaluate(`[${introAreas('zh')}, document.querySelector('[data-intro-add="zh"]').disabled, document.activeElement.matches('[data-intro-input]')]`), [3, true, true], 'a third paragraph, the most, focused');
  await type('[data-intro-list="zh"] li:nth-child(3) textarea', '第三段。');
  await evaluate("document.querySelector('[data-intro-list=\"zh\"] li:nth-child(3) [data-intro-remove]').click()");
  await until(introAreas('zh') + " === 2", 'the paragraph removed');
  await click('[data-job-add]');
  const jobInput = (nth, field) => `[data-job-list] li:nth-child(${nth}) [data-job-input="${field}"]`;
  for (const [field, words] of [['start', '2026-01'], ['end', '2026-06'], ['company', 'Fixture Now'], ['status', 'Intern (remote)'], ['role', 'Writer (AI)']]) await type(jobInput(3, field), words);
  await evaluate(`document.querySelector(${JSON.stringify(jobInput(3, 'role'))}).focus(), document.querySelector(${JSON.stringify(aboutField('motto'))}).focus(), true`);
  await until(jobStarts + " === '2026-01,2025-03,2024-01'", 'the new job moved to its place by its start');
  assert.equal(await evaluate("document.activeElement.matches('[data-about-input=\"motto\"]')"), true, 'the focus stays where it went');
  await until(aboutSaved, 'the job saved', 8000);
  await waitFor(() => profileDraft()?.data.experience.map((job) => job.start).join() === '2026-01,2025-03,2024-01', 'the draft lists the jobs newest first');
  await evaluate("document.querySelector('[data-job-list] li:first-child [data-job-remove]').click()");
  await until(jobStarts + " === '2025-03,2024-01'", 'the job removed');
  await waitFor(() => profileDraft()?.data.experience.length === 2, 'the draft without it');
  await evaluate("document.querySelector('[data-job-add]').click()");
  assert.ok(await evaluate("[...document.querySelectorAll('[data-job-list] li:last-child [data-job-error]')].every((item) => !item.textContent)"), 'a fresh job says nothing until it is left');
  await evaluate(`document.querySelector('[data-job-list] li:last-child [data-job-input="company"]').focus(), document.querySelector(${JSON.stringify(aboutField('motto'))}).focus(), true`);
  await until("document.querySelector('[data-job-list] li:last-child [data-job-error=\"company\"]').textContent === '请填写公司。'", 'then what is missing');
  await evaluate("document.querySelector('[data-job-list] li:last-child [data-job-remove]').click()");

  // 46. Saved elsewhere: another device's revision refuses this tab's next save, offering the latest or a copy, and
  //     overwrites nothing; another tab's save shows up in this one.
  await until(aboutSaved, 'saved before the other device', 8000);
  await waitFor(() => profileDraft()?.data.experience.length === 2, 'the draft settled');
  Object.assign(profileDraft(), { revision: profileDraft().revision + 1, data: { ...profileDraft().data, motto: 'Saved on another device.' } });
  await type(aboutField('motto'), 'Typed after another device saved.');
  await until(text('[data-about-alert-text]') + " === '这份草稿在别处更新过（另一个标签页或设备）。' && " + shown('[data-about-load]') + ' && ' + shown('[data-about-copy]'), 'the stale revision refused', 8_000);
  await wait(2_500);
  assert.equal(profileDraft().data.motto, 'Saved on another device.', 'nothing overwritten');
  assert.match(await evaluate(aboutState), /没有保存$/);
  await click('[data-about-load]');
  await until("document.querySelector('[data-about-input=\"motto\"]').value === 'Saved on another device.' && !" + shown('[data-about-alert]'), 'the other device\'s version loaded');
  const { targetId: aboutTarget } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: aboutTab } = await send('Target.attachToTarget', { targetId: aboutTarget, flatten: true });
  await send('Runtime.enable', {}, aboutTab);
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://api.github.com/*', requestStage: 'Request' }, ...youtubePatterns] }, aboutTab);
  await send('Page.navigate', { url: site + '/ideas/admin/#about' }, aboutTab);
  await until(shown('[data-about-editor]'), '关于 in a second tab', 15_000, aboutTab);
  await evaluate("(() => { const field = document.querySelector('[data-about-input=\"motto\"]'); field.value = 'Saved in the second tab.'; field.dispatchEvent(new Event('input', { bubbles: true })); })()", aboutTab);
  await until("document.querySelector('[data-about-input=\"motto\"]').value === 'Saved in the second tab.' && " + text('[data-about-alert-text]') + " === '已载入另一个标签页保存的版本。'", 'the second tab\'s save shown here', 10_000);
  await send('Target.closeTarget', { targetId: aboutTarget });

  // 47. The preview: the home page's own component and styles in a frame that runs no script, filled with what is on
  //     the screen, in either language and at each width, and closed with Escape, the focus back on 预览.
  await type(aboutField('motto'), 'A motto </script><b>"x"</b>.');
  await until(aboutSaved, 'saved', 8000);
  const frameDoc = "document.querySelector('[data-preview-frame]')?.contentDocument";
  const inFrame = (expression) => evaluate(`(() => { const doc = ${frameDoc}; return ${expression}; })()`);
  const previewFramed = (expression) => `(() => { const doc = ${frameDoc}; return !!doc && !!doc.querySelector('.home-motto') && (${expression}); })()`;
  await evaluate("document.querySelector('[data-about-preview]').focus(), true");
  await click('[data-about-preview]');
  await until(previewFramed("doc.querySelector('.home-motto').textContent.includes('motto')"), 'the preview filled');
  assert.equal(await inFrame("doc.querySelector('.home-motto').textContent"), 'A motto </script><b>"x"</b>.', 'markup stays text');
  assert.equal(await inFrame("doc.querySelectorAll('.home-motto b, .home-motto script').length"), 0);
  assert.equal(await inFrame("doc.documentElement.lang"), 'zh-CN');
  assert.equal(await inFrame("doc.querySelector('.about-welcome').textContent"), '欢迎来到夹具。');
  assert.equal(await inFrame("[...doc.querySelectorAll('.about-body p:not(.about-welcome)')].map((p) => p.textContent).join('|')"), '第一段夹具简介。|第二段。');
  assert.equal(await inFrame("[...doc.querySelectorAll('.experience-job')].map((job) => job.textContent).join('|')"), 'Fixture Co (Full-time)|Fixture Lab (Intern)');
  assert.equal(await inFrame("doc.querySelector('.birth time').textContent"), '2001.2');
  assert.equal(await inFrame("doc.querySelectorAll('.profile-portrait source').length"), 0);
  assert.ok(await inFrame("getComputedStyle(doc.querySelector('.about-hero')).display === 'grid' && doc.querySelector('.profile-portrait img').naturalWidth > 0"), 'the home page\'s styles, and the avatar');
  assert.equal(await evaluate("document.querySelector('[data-preview-frame]').getAttribute('sandbox')"), 'allow-same-origin', 'no script runs in the frame');
  assert.equal(await evaluate(text('[data-preview-title]')), 'Kosa Tomoro · 浏览器夹具');
  assert.equal(await evaluate(text('[data-preview-description]')), '夹具网站的简介。');
  assert.equal(await inFrame("doc.documentElement.clientWidth"), 1440, 'a desktop screen at first');
  await click('[data-preview-locale] [value="en"]');
  await until(previewFramed("doc.documentElement.lang === 'en' && doc.querySelector('.about-welcome').textContent === 'Hello from the console.'"), 'the English page');
  assert.equal(await evaluate(text('[data-preview-title]')), 'Kosa Tomoro · Browser fixture');
  await evaluate("document.querySelector('[data-preview-width] [aria-checked=\"true\"]').focus(), true");
  for (const key of ['ArrowLeft', 'ArrowLeft']) for (const phase of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: phase, key, code: key, windowsVirtualKeyCode: 37 });
  await until(previewFramed("doc.documentElement.clientWidth === 390"), 'the phone width, chosen with the arrow keys');
  assert.ok(await evaluate("(() => { const stage = document.querySelector('[data-preview-stage]'); const frame = document.querySelector('[data-preview-frame]'); const box = frame.getBoundingClientRect(); return box.width <= stage.clientWidth + 1 && box.height <= stage.getBoundingClientRect().height + 1; })()"), 'the frame fits its stage');
  for (const phase of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: phase, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until("!document.querySelector('[data-about-preview-sheet]').open && document.activeElement?.matches('[data-about-preview]')", 'closed by Escape, the focus back on 预览');

  // 48. A new avatar: a picture cropped square with the keyboard, encoded as JPEG and WebP, each named by its hash,
  //     kept in the private bucket and saved with the draft. A save refused because another device saved first keeps
  //     the uploads the draft in the database still names; a replaced pair leaves the bucket once the draft naming the
  //     newer one is saved.
  const avatarStatus = text('[data-avatar-status]');
  const avatarUploads = () => [...consoleDatabase.uploads.keys()].filter((name) => name.startsWith('avatars/')).sort();
  const draftAvatarUploads = () => { const { jpg, webp } = profileDraft().data.avatar; return [jpg, webp].map((path) => `avatars/${path.slice('/images/'.length)}`).sort(); };
  const chooseAvatar = async (label) => {
    await evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(await picture(1200, 900, 'image/png', label))}), (char) => char.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'me.png', { type: 'image/png' }));
      const input = document.querySelector('[data-avatar-file]');
      input.files = data.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until(shown('[data-avatar-crop]') + " && document.activeElement?.matches('[data-avatar-canvas]')", 'the avatar\'s crop box, focused');
    for (const key of ['ArrowLeft', '+']) for (const phase of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: phase, key, code: key === '+' ? 'Equal' : key, ...(key === '+' ? { text: '+' } : {}) });
    const before = await evaluate(avatarStatus);
    await click('[data-avatar-use]');
    await until(avatarStatus + ' !== ' + JSON.stringify(before) + " && (" + avatarStatus + "?.startsWith('头像已保存') ?? false)", 'the avatar uploaded', 20_000);
  };
  await chooseAvatar('first');
  await until(aboutSaved, 'the avatar saved with the draft', 8000);
  await waitFor(() => /^\/images\/avatar-[0-9a-f]{12}\.jpg$/.test(profileDraft()?.data.avatar.jpg ?? ''), 'the draft naming the new JPEG');
  const firstAvatar = profileDraft().data.avatar;
  assert.match(firstAvatar.webp, /^\/images\/avatar-[0-9a-f]{12}\.webp$/);
  assert.equal(firstAvatar.avif, undefined, 'a new avatar has no AVIF');
  assert.equal(firstAvatar.size, 400);
  const firstUploads = draftAvatarUploads();
  assert.deepEqual(avatarUploads(), firstUploads, 'exactly its two files wait in the bucket');
  for (const name of firstUploads) {
    const bytes = consoleDatabase.uploads.get(name).bytes;
    assert.equal(await checkAvatar(name.slice('avatars/'.length), new Uint8Array(bytes)), null, `${name}: what the publish function accepts`);
  }
  assert.equal(await evaluate("document.querySelector('[data-avatar-preview]').naturalWidth"), 400, 'the new avatar shown');
  assert.equal(await evaluate(text('[data-avatar-note]')), '这张头像还没有发布，只有你能看到。');
  // Another device saves meanwhile: this tab's save of the next avatar is refused.
  Object.assign(profileDraft(), { revision: profileDraft().revision + 1, data: { ...profileDraft().data, motto: 'Saved on another device, again.' } });
  await chooseAvatar('refused');
  await until(shown('[data-about-alert]') + ' && ' + shown('[data-about-load]'), 'the save refused as a conflict', 10_000);
  await wait(1_500);
  assert.deepEqual(profileDraft().data.avatar, firstAvatar, 'the draft in the database still names the first avatar');
  assert.ok(firstUploads.every((name) => consoleDatabase.uploads.has(name)), 'so its uploads stay in the bucket');
  await click('[data-about-load]');
  await until("document.querySelector('[data-about-input=\"motto\"]').value === 'Saved on another device, again.' && !" + shown('[data-about-alert]'), 'the latest loaded');
  assert.equal(await evaluate(avatarStatus), '', 'no upload message left over from before the reload');
  await chooseAvatar('second');
  await until(aboutSaved, 'the second avatar saved', 8000);
  await waitFor(() => profileDraft().data.avatar.jpg !== firstAvatar.jpg, 'the draft naming the newer one');
  await waitFor(() => firstUploads.every((name) => !consoleDatabase.uploads.has(name)), 'the replaced pair removed once the new one was saved');
  const secondAvatar = profileDraft().data.avatar;
  assert.ok(draftAvatarUploads().every((name) => consoleDatabase.uploads.has(name)));
  // 换回现在的头像: the draft names main's again, and the pair it replaced leaves the bucket.
  const secondUploads = draftAvatarUploads();
  await click('[data-avatar-restore]');
  await waitFor(() => profileDraft()?.data.avatar.jpg === '/images/avatar.jpg', 'main\'s avatar in the draft again');
  assert.equal(profileDraft().data.avatar.avif, '/images/avatar.avif', 'with its AVIF');
  await waitFor(() => secondUploads.every((name) => !consoleDatabase.uploads.has(name)), 'its uploads removed');

  // 49. A publish with a new avatar: one commit of the profile and the two files, followed to live, the uploads gone,
  //     发布记录 naming what changed; the home page's link is offered.
  await chooseAvatar('published');
  await until(aboutSaved, 'saved', 8000);
  await waitFor(() => profileDraft().data.avatar.jpg !== secondAvatar.jpg && profileDraft().data.avatar.jpg !== '/images/avatar.jpg', 'the avatar to publish');
  const publishedProfile = profileDraft().data;
  const uploadedNames = draftAvatarUploads();
  const uploadedBytes = uploadedNames.map((name) => Buffer.from(consoleDatabase.uploads.get(name).bytes));
  await until(publishLabel + " === '发布 · 1'", 'one change waiting');
  await click('[data-about-publish]');
  await until(publishSheetOpen + ' && ' + checklist + '.length === 1', 'the checklist');
  assert.match((await evaluate(checklist))[0], /^修改关于（头像、座右铭、欢迎语）$/);
  assert.equal(await evaluate("document.querySelector('[data-publish-items] small').textContent"), '✓ 两种语言都已填写 · 新头像随这次发布一起提交');
  assert.match(await evaluate(text('[data-publish-message]')), /^Publish from console: 1 change\n\n- Profile: edit\n\nConsole-Publish: <发布编号>$/);
  runPlan.next = 'success';
  await press('[data-publish-actions]', '发布 1 项');
  await until(publishTitle + " === '已上线'", 'the profile publish live', 30_000);
  const profileCommit = appGitHub.head();
  assert.deepEqual(profileCommit.paths, ['src/data/profile.json', `public${publishedProfile.avatar.jpg}`, `public${publishedProfile.avatar.webp}`], 'one commit: the profile and the two avatar files');
  for (const path of [publishedProfile.avatar.jpg, publishedProfile.avatar.webp]) {
    const uploaded = uploadedBytes[uploadedNames.indexOf(`avatars/${path.slice('/images/'.length)}`)];
    assert.ok(Buffer.from(profileCommit.tree.get(`public${path}`)).equals(uploaded), `${path} as uploaded`);
  }
  assert.deepEqual(JSON.parse(profileCommit.tree.get('src/data/profile.json')), publishedProfile, 'the profile as the draft had it');
  assert.ok(profileCommit.tree.has('public/images/avatar.avif'), 'the old files stay');
  assert.ok(uploadedNames.every((name) => !consoleDatabase.uploads.has(name)), 'the uploads left the bucket once on main');
  assert.equal(profileDraft(), undefined, 'the draft is published');
  assert.match(await evaluate("document.querySelector('[data-publish-actions] a.btn-prominent').getAttribute('href')"), /^\/zh\/\?v=[0-9a-f]{7}$/);
  await click('[data-publish-close]');
  await open('/ideas/admin/#about');
  await until(shown('[data-about-editor]') + ' && ' + aboutState + "?.startsWith('已上线 · 和网站上一致')", '关于 showing what is on main');
  assert.equal(await value(aboutField('motto')), publishedProfile.motto);
  await click('.console-sidebar a[data-nav="history"]');
  await until(text('[data-history-list] li:first-child .console-publish-items') + " === '修改关于（头像、座右铭、欢迎语）'", '发布记录 naming the change');

  // 50. Undo puts the old profile back, avatar and AVIF included, leaves the new files, and brings the change back as a
  //     draft; 放弃修改 keeps it in 最近删除 for 恢复; a change made on main meanwhile is a conflict, saying so.
  await undoNewest('undoing the profile');
  await until(publishTitle + " === '已撤回，网站已更新'", 'the profile undone', 30_000);
  assert.deepEqual(JSON.parse(appGitHub.head().tree.get('src/data/profile.json')), fixtureProfile, 'main as it was');
  assert.ok(appGitHub.head().tree.has(`public${publishedProfile.avatar.jpg}`), 'the new files stay in the repository');
  await click('[data-publish-close]');
  await open('/ideas/admin/#about');
  await until(shown('[data-about-editor]') + ' && ' + aboutState + "?.startsWith('有未发布的修改')", 'the change a draft again');
  assert.equal(await value(aboutField('motto')), publishedProfile.motto);
  await click('[data-about-discard]');
  await answer('yes', 'discarding the draft');
  await until("document.querySelector('[data-about-input=\"motto\"]').value === 'Fixture motto.' && " + shown('[data-about-deleted-wrap]'), 'discarded, and kept in 最近删除');
  await press('[data-about-deleted]', '恢复');
  await until("document.querySelector('[data-about-input=\"motto\"]').value === " + JSON.stringify(publishedProfile.motto), 'restored');
  appGitHub.addCommit('Reword the profile (#60)', { 'src/data/profile.json': goalsText({ ...fixtureProfile, motto: 'Changed by a pull request.' }) });
  await open('/ideas/admin/#about');
  await until(shown('[data-about-stale]'), 'the draft\'s base is behind main');
  await click('[data-about-publish]');
  const relisted = publishSheetOpen + ' && ' + shown('[data-publish-items]') + ' && ' + checklist + '.length === 1';
  // Just undone, the undo is followed again after the reload, and until it ends the button may open its progress.
  await until(relisted + ' || (' + publishSheetOpen + ' && ' + shown('[data-publish-steps]') + ')', 'the publish sheet');
  if (!(await evaluate(relisted))) {
    await until(publishTitle + " === '已撤回，网站已更新'", 'the undo followed to its end', 60_000);
    await click('[data-publish-close]');
    await click('[data-about-publish]');
  }
  await until(relisted, 'the checklist again');
  await press('[data-publish-actions]', '发布 1 项');
  await until(text('[data-publish-alert]') + " === '有内容在别处改过（main 上的版本和你开始编辑时不一样）：载入最新的版本后再改。'", 'the conflict', 20_000);
  assert.ok(profileDraft(), 'the draft stays');
  await click('[data-publish-close]');
  await click('[data-about-discard]');
  await answer('yes', 'discarding after the conflict');
  await until("document.querySelector('[data-about-input=\"motto\"]').value === 'Changed by a pull request.' && !" + shown('[data-about-stale]'), 'main\'s version, to edit again');
  assert.deepEqual(pageErrors.slice(errorsBefore), [], 'no script errors in 关于');

  // 51. Uploads that no draft names, avatars as covers, leave the private bucket once they are an hour old.
  const orphan = (name, age) => consoleDatabase.uploads.set(name, { bytes: Buffer.from(fixtureCover), type: 'image/jpeg', id: crypto.randomUUID(), created: hoursAgo(age) });
  orphan('avatars/avatar-aaaaaaaaaaaa.jpg', 2);
  orphan('avatars/avatar-bbbbbbbbbbbb.jpg', 0.1);
  await open('/ideas/admin/#about');
  await until(shown('[data-about-editor]'), '关于');
  await waitFor(() => !consoleDatabase.uploads.has('avatars/avatar-aaaaaaaaaaaa.jpg'), 'the old orphan swept');
  assert.ok(consoleDatabase.uploads.has('avatars/avatar-bbbbbbbbbbbb.jpg'), 'a recent one stays');


  // The articles' steps keep their names to themselves.
  {
  // 52. 文章 waits for its updates and says which: the Phase 4 function and the Phase 4 database, alone and together;
  //     with each, List100 and 关于 work as far as the mix allows.
  const articlesNotice = text('[data-articles-notice]');
  const articlesTail = '下面是网站上现在的文章，只能查看；其他分区照常。';
  const articlesSql = sql('20261227000000_console_articles.sql');
  const phase4Commit = spawnSync('git', ['log', '--diff-filter=A', '--format=%H', '--', 'supabase/migrations/20261226000000_console_about.sql'], { cwd: root, encoding: 'utf8' }).stdout.trim().split('\n').at(-1);
  assert.match(phase4Commit, /^[0-9a-f]{40}$/, 'the commit that brought the Phase 4 function is in the history');
  for (const file of ['console-publish/handler.ts', 'console-publish/content.ts', 'console-publish/github.ts', 'console-publish/config.ts', 'console-publish/images.ts', '_shared/content-schema.ts', '_shared/dates.ts']) {
    const shown = spawnSync('git', ['show', `${phase4Commit}:supabase/functions/${file}`], { cwd: root, encoding: 'utf8' });
    assert.equal(shown.status, 0, shown.stderr);
    mkdirSync(join(work, 'phase4', file, '..'), { recursive: true });
    writeFileSync(join(work, 'phase4', file), shown.stdout);
  }
  const { createHandler: createPhase4Handler } = await import(pathToFileURL(join(work, 'phase4/console-publish/handler.ts')).href);
  const articleVersions = [
    ['this function, the Phase 4 database', currentFunction, 4, `文章还不能编辑，还差一步：${articlesSql}。${articlesTail}`],
    ['the Phase 4 function, the new database', oldFunction(createPhase4Handler), 5, `文章还不能编辑，还差一步：${redeploy}。${articlesTail}`],
    ['the Phase 4 function, the Phase 4 database', oldFunction(createPhase4Handler), 4, `文章还不能编辑，还差两步：① ${articlesSql}；② ${redeploy}。${articlesTail}`],
  ];
  for (const [label, handler, phase, says] of articleVersions) {
    consoleFunction = handler;
    consoleDatabase.setPhase(phase);
    await open('/ideas/admin/#articles');
    await until(shown('[data-articles-static]') + ' && ' + articlesNotice + ' === ' + JSON.stringify(says), '文章 with ' + label);
    assert.ok(!(await evaluate(shown('[data-articles-editor]'))), label + ': nothing to edit');
    await open('/ideas/admin/#about');
    await until(shown('[data-about-editor]'), '关于 with ' + label);
    await open('/ideas/admin/#list100');
    await until(shown('[data-list100-editor]'), 'List100 with ' + label);
  }
  consoleFunction = currentFunction;
  consoleDatabase.setPhase(5);
  consoleDatabase.drafts.length = 0;

  // 53. Writing a new article: the address first, then the text, saved two seconds after typing stops as a draft of the
  //     whole files; raw HTML is refused with its line; the tools insert Markdown; a new Chinese tag on a translated
  //     article asks for its English name; the headings must match across the languages.
  const articleState = text('[data-article-state]');
  const articleSheetOpen = "document.querySelector('[data-article-sheet]').open";
  const articleDraft = (slug) => consoleDatabase.drafts.find((draft) => draft.kind === 'article' && draft.item_key === slug && !draft.deleted_at);
  const articleSaved = articleState + "?.includes('已自动保存')";
  const problems = (language) => `[...document.querySelectorAll('[data-article-problems="${language}"] li')].map((item) => item.textContent)`;
  const articlePublishable = "!document.querySelector('[data-article-publish]').disabled";
  await open('/ideas/admin/#articles');
  await until(shown('[data-articles-editor]') + ' && ' + articlesNotice + " === '改动会自动存成私人草稿，只有你能看到。新图片先放在私有的存储里，发布时和文章一起提交。'", 'the 文章 editor');
  assert.equal(await evaluate("[...document.querySelectorAll('[data-article-list] li')].map((row) => `${row.dataset.articleKey}:${row.dataset.articleStatus}`).join()"), 'browser-fixture:live,offline-fixture:offline');
  await click('[data-article-add]');
  await until(articleSheetOpen + " && document.activeElement === document.querySelector('#article-slug')", 'the new article, its address first');
  await type('#article-slug', 'Bad Slug');
  await until(text('[data-article-error="slug"]') + " === '地址要小写字母开头，只用小写字母、数字和连字符，最多 60 个字符，也不能是 category 或 page。'", 'an address that cannot be one');
  await type('#article-slug', 'browser-fixture');
  await until(text('[data-article-error="slug"]') + " === '这个地址已经有文章或草稿在用了，换一个。'", 'an address taken');
  await type('#article-slug', 'console-new');
  await click('[data-article-tabs] [value="zh"]');
  await type('#article-title-zh', '控制台新文章');
  await type('#article-description-zh', '从控制台写的文章，<i>不是</i>标签。');
  await type('#article-body-zh', '第一段，有 <b>HTML</b>。\n\n## 小标题\n\n正文。');
  await wait(800);
  assert.equal(articleDraft('console-new'), undefined, 'nothing is saved while typing');
  await until(articleSaved, 'the autosave', 8_000);
  assert.deepEqual([articleDraft('console-new').base, articleDraft('console-new').data.en], [null, null], 'a new article: no base, no English');
  assert.match(articleDraft('console-new').data.zh, /^---\ntitle: "控制台新文章"\ndescription: "从控制台写的文章，<i>不是<\/i>标签。"\ndate: "\d{4}-\d{2}-\d{2}"\ncategory: 技术\ntags: \[\]\ndraft: false\n---\n\n第一段，有 <b>HTML<\/b>。/, 'written as the site\'s template writes an article');
  await until(problems('zh') + ".join('|') === '第 1 行：不能写 HTML 标签（<b>），请用 Markdown。|第 1 行：不能写 HTML 标签（</b>），请用 Markdown。' && document.querySelector('[data-article-publish]').disabled", 'raw HTML refused, with its line in the box');
  // A problem's line is a button that selects that line.
  await evaluate("document.querySelector('[data-article-problems=\"zh\"] button').click()");
  assert.equal(await evaluate("document.activeElement.id + ':' + document.activeElement.value.slice(document.activeElement.selectionStart, document.activeElement.selectionEnd)"), 'article-body-zh:第一段，有 <b>HTML</b>。');
  await evaluate("(() => { const area = document.querySelector('#article-body-zh'); area.setSelectionRange(6, 17); document.querySelector('[data-article-toolbar=\"zh\"] [data-md=\"bold\"]').click(); })()");
  assert.equal(await value('#article-body-zh'), '第一段，有 **<b>HTML</b>**。\n\n## 小标题\n\n正文。', 'the bold tool wraps the selection');
  await type('#article-body-zh', '第一段，有**粗体**。\n\n## 小标题\n\n正文。');
  await until(problems('zh') + '.length === 0 && ' + articlePublishable, 'publishable once the HTML is gone');
  // A tag with completion from main's tags, and a new Chinese one.
  await click('[data-article-tabs] [value="settings"]');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-article-tag-list] option')].map((option) => option.value)"), ['fixture-tag'], 'main\'s tags complete');
  await type('#article-tags', 'fixture-tag,新标签,');
  await until("[...document.querySelectorAll('[data-article-tag-chips] [data-tag]')].map((chip) => chip.dataset.tag).join() === 'fixture-tag,新标签'", 'two tags');
  assert.ok(!(await evaluate(shown('[data-article-tag-names]'))), 'no English names asked for an article without English');
  // English: the same headings, and English names for the tags that need one.
  await click('[data-article-tabs] [value="en"]');
  await click('[data-article-english-toggle]');
  await until(shown('#article-title-en'), 'the English fields');
  await type('#article-title-en', 'A new article');
  await type('#article-description-en', 'Written in the console.');
  await type('#article-body-en', 'A first paragraph with **bold**.');
  await until(text('[data-article-error="body.en"]') + "?.includes('中文有 1 个二三级标题，英文有 0 个')", 'the headings must match');
  await type('#article-body-en', 'A first paragraph with **bold**.\n\n## A heading\n\nText.');
  await click('[data-article-tabs] [value="settings"]');
  await until(shown('[data-article-tag-names]') + " && [...document.querySelectorAll('[data-article-tag-names] [data-tag-name]')].map((row) => row.dataset.tagName).join() === '新标签'", 'the new tag asks for its English name');
  await type('[data-tag-name="新标签"] [data-tag-input="name"]', 'New tag');
  await type('[data-tag-name="新标签"] [data-tag-input="slug"]', 'new-tag');
  await until(articlePublishable + ' && ' + articleSaved, 'publishable and saved', 8_000);
  await waitFor(() => articleDraft('console-new')?.data.tags?.新标签?.slug === 'new-tag' && articleDraft('console-new').data.en?.includes('## A heading'), 'the draft with the English version and the tag name');

  // 54. A new image: a picture of the owner's own encoded here, named by its hash and kept in the private bucket, its
  //     Markdown inserted at the caret; a save refused because another device saved first keeps the upload.
  await click('[data-article-tabs] [value="zh"]');
  await evaluate("(() => { const area = document.querySelector('#article-body-zh'); area.focus(); area.setSelectionRange(area.value.length, area.value.length); })()");
  await evaluate("document.querySelector('[data-article-toolbar=\"zh\"] [data-md=\"image\"]').click()");
  await evaluate(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(await picture(2400, 1600, 'image/png'))}), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'photo.png', { type: 'image/png' }));
    const input = document.querySelector('[data-article-image-file]');
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await until(text('[data-article-image-status]') + "?.startsWith('图片已保存（约 ')", 'the picture encoded and saved', 15_000);
  const imageUpload = () => [...consoleDatabase.uploads.keys()].find((name) => name.startsWith('posts/console-new/'));
  await waitFor(() => !!imageUpload(), 'the upload in the bucket');
  assert.match(imageUpload(), /^posts\/console-new\/[0-9a-f]{12}\.webp$/, 'named by its hash, WebP from Chrome');
  const uploadedImage = consoleDatabase.uploads.get(imageUpload());
  assert.ok(uploadedImage.bytes.length <= 512_000, 'within 500 KB');
  assert.equal(createHash('sha256').update(uploadedImage.bytes).digest('hex').slice(0, 12), imageUpload().split('/').pop().slice(0, 12));
  const imageName = imageUpload().split('/').pop();
  assert.match(await value('#article-body-zh'), new RegExp(`\\n\\n!\\[图片的内容\\]\\(/images/posts/console-new/${imageName}\\)\\n$`), 'its Markdown at the caret, the alternative text selected to type over');
  await until(articleSaved, 'saved with the image', 8_000);
  await waitFor(() => articleDraft('console-new')?.data.zh.includes(imageName), 'the draft names the image');
  const otherDevice = articleDraft('console-new');
  Object.assign(otherDevice, { revision: otherDevice.revision + 1, data: { ...otherDevice.data, zh: otherDevice.data.zh.replace('正文。', '另一台设备写的正文。') } });
  await type('#article-body-zh', (await value('#article-body-zh')).replace('正文。', '这台设备写的正文。'));
  await until(text('[data-article-alert-text]') + " === '这份草稿在别处更新过（另一个标签页或设备）。' && " + shown('[data-article-load]'), 'the stale revision refused', 8_000);
  assert.ok(consoleDatabase.uploads.has(imageUpload()), 'the upload stays: the draft in the database still names it');
  assert.equal(await evaluate(leavingAsks), true, 'the text this save could not keep makes leaving the page ask');
  await click('[data-article-load]');
  await until("document.querySelector('[data-article-sheet]').open && document.querySelector('#article-body-zh').value.includes('另一台设备写的正文。')", 'the other device\'s version loaded', 10_000);
  assert.equal(await evaluate(leavingAsks), false, 'the other device\'s version in its place, leaving asks nothing');

  // 55. The preview: the article page's own component and styles in a frame that runs no script, filled with the
  //     screen's article: the title, the contents, the body with the new image shown from the bucket, the tags; in
  //     both languages and at each width; nothing the page's policy refuses.
  await evaluate("window.violations = []; document.addEventListener('securitypolicyviolation', (event) => window.violations.push(event.violatedDirective + ' ' + event.blockedURI), true)");
  // Opened with a click Chrome counts as the owner's own: a dialog opened without one shares the sheet's close request,
  // and one Escape would close both.
  const box = await evaluate("(() => { const button = document.querySelector('[data-article-preview]'); button.scrollIntoView({ block: 'center' }); const rect = button.getBoundingClientRect(); return [rect.x + rect.width / 2, rect.y + rect.height / 2]; })()");
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: box[0], y: box[1], button: 'left', clickCount: 1 });
  const articleFrame = "document.querySelector('[data-article-preview-frame]')?.contentDocument";
  const inArticleFrame = (expression) => evaluate(`(() => { const doc = ${articleFrame}; return ${expression}; })()`);
  await until(`(() => { const doc = ${articleFrame}; return !!doc?.querySelector('.prose img')?.src?.startsWith('data:image/webp'); })()`, 'the preview with the new image', 15_000);
  assert.deepEqual(await inArticleFrame("[doc.querySelector('h1').textContent, doc.querySelector('.article-description').textContent, doc.querySelectorAll('.article-description *').length, doc.querySelector('.article-toc a')?.textContent, doc.querySelector('.article-content').classList.contains('has-toc'), [...doc.querySelectorAll('.post-tags a')].map((tag) => tag.textContent).join(), doc.querySelectorAll('script').length, doc.documentElement.lang]"),
    ['控制台新文章', '从控制台写的文章，<i>不是</i>标签。', 0, '小标题', true, '#fixture-tag,#新标签', 0, 'zh-CN'], 'the owner\'s text shown as text');
  assert.equal(await evaluate("document.querySelector('[data-article-preview-frame]').getAttribute('sandbox')"), 'allow-same-origin', 'the frame runs no script');
  await click('[data-article-preview-locale] [value="en"]');
  await until(`(() => { const doc = ${articleFrame}; return doc?.querySelector('h1')?.textContent === 'A new article' && doc.documentElement.lang === 'en'; })()`, 'the English preview');
  assert.equal(await inArticleFrame("[...doc.querySelectorAll('.post-tags a')].map((tag) => tag.textContent).join()"), '#fixture-tag,#New tag', 'the tags\' English names');
  await click('[data-article-preview-width] [value="390"]');
  await until("document.querySelector('[data-article-preview-frame]')?.style.width === '390px'", 'the phone width');
  for (const phase of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: phase, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until("!document.querySelector('[data-article-preview-sheet]').open && document.querySelector('[data-article-sheet]').open && document.activeElement === document.querySelector('[data-article-preview]')", 'Escape closes the preview alone, the focus back on 预览');
  assert.deepEqual(await evaluate('window.violations'), [], 'nothing refused by the page\'s policy');

  // 56. History and restore: an article's commits read anonymously from GitHub, one read for each file; a version
  //     shown, then restored as a draft whose base stays main's file, so the publish still checks main; only the line
  //     the version changes differs.
  await click('[data-article-close]');
  await click('[data-article-key="browser-fixture"] .console-item-open');
  await until(articleSheetOpen + ' && ' + shown('[data-article-history]') + " && document.querySelector('#article-title-zh').value === 'Browser fixture'", 'a live article with its history');
  const historyReads = github.reads.length;
  const historyRequests = () => github.reads.slice(historyReads).filter((read) => read.includes('/commits?') && read.includes('path='));
  await click('[data-article-history]');
  await until("document.querySelector('[data-article-history-sheet]').open && document.querySelectorAll('[data-article-history-list] li').length === 2", 'its two commits');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-article-history-list] li h3')].map((item) => item.textContent)"), ['Edit the browser fixture (#2)', 'Start the fixture site (#1)']);
  assert.deepEqual(historyRequests().map((read) => decodeURIComponent(read.split('path=')[1])), ['src/content/blog/browser-fixture.md', 'src/content/en/browser-fixture.md'], 'one anonymous read for each file');
  await evaluate("document.querySelectorAll('[data-article-history-list] li')[1].querySelector('button').click()");
  await until(shown('[data-article-version]') + " && document.querySelector('[data-article-version-files] pre')?.textContent.includes('description: \"Browser test fixture\"')", 'the older version shown');
  await click('[data-article-restore]');
  await until("!document.querySelector('[data-article-history-sheet]').open && " + text('[data-article-alert-text]') + " === '已经恢复成这个版本，存成了草稿；看过没问题再发布。'", 'restored as a draft');
  await waitFor(() => articleDraft('browser-fixture')?.data.zh.includes('description: "Browser test fixture"'), 'the draft holds the older version');
  const fixtureBefore = appGitHub.head().tree.get('src/content/blog/browser-fixture.md');
  assert.equal(articleDraft('browser-fixture').base.zh, fixtureBefore, 'its base is main\'s file');
  // Lines a draft has that a file lacks, and the other way round.
  const linesAdded = (draft, file) => draft.split('\n').filter((line) => !file.split('\n').includes(line));
  assert.deepEqual([linesAdded(articleDraft('browser-fixture').data.zh, fixtureBefore), linesAdded(fixtureBefore, articleDraft('browser-fixture').data.zh)], [['description: "Browser test fixture"'], ['description: "The browser test fixture"']], 'the one line the version changes');
  await click('[data-article-close]');

  // 57. Deleting an article taken offline, in one publish with the new article and the restored version: the question
  //     says what goes; the deletion needs a sign-in within twelve hours (a stale one is refused before any commit and
  //     the sheet offers 重新登录); ticking 更新于 for the live article adds today's date and nothing else; one commit
  //     carries the new article's files, its image and its tag's English name, the edited file, and the other article
  //     deleted with its whole image folder; followed to live; the upload leaves the bucket.
  await click('[data-article-key="offline-fixture"] .console-item-open');
  await until(articleSheetOpen + ' && ' + shown('[data-article-delete]') + ' && ' + shown('[data-article-visibility]'), 'delete offered for an article offline');
  assert.equal(await evaluate(text('[data-article-visibility]')), '重新上线');
  await click('[data-article-delete]');
  await until("document.querySelector('[data-confirm-dialog]').open && document.querySelector('[data-confirm-question]').textContent.includes('删除《Offline fixture》？会从仓库删掉它的中文文件，以及它的 1 张图片')", 'the question says what goes');
  await answer('yes', 'the deletion');
  await waitFor(() => { const draft = articleDraft('offline-fixture'); return !!draft && draft.data.zh === null && draft.data.en === null; }, 'the deletion as a draft');
  await click('[data-article-close]');
  auth.signedInHoursAgo = 13;
  await evaluate("localStorage.clear(), true");
  await open('/ideas/admin/#articles');
  await until(shown('[data-login]'), 'signed out');
  await click('[data-login]');
  await until(shown('[data-articles-editor]'), 'signed in thirteen hours ago, as far as the session says', 15_000);
  await click('[data-publish-open]');
  await until(publishSheetOpen + ' && ' + checklist + '.length === 3', 'the three changes in the checklist');
  assert.deepEqual(await evaluate(checklist), ['修改文章《Browser fixture》', '新文章《控制台新文章》', '删除文章《Offline fixture》'], 'by address');
  const smallOf = (label) => evaluate(`[...document.querySelectorAll('[data-publish-items] li')].find((item) => item.textContent.includes(${JSON.stringify(label)})).querySelector('small').textContent`);
  assert.equal(await smallOf('新文章'), '✓ 中文和英文都已写好 · 新图片随这次发布一起提交 · 新标签的英文名写进 tags.json');
  assert.match(await smallOf('删除文章'), /删除需要最近 12 小时内登录过/);
  assert.equal(await evaluate("document.querySelector('[data-publish-updated=\"browser-fixture\"]')?.checked"), false, 'the 更新于 box for a live article published again, off by default');
  assert.equal(await evaluate("document.querySelector('[data-publish-updated=\"console-new\"]')"), null, 'none for an article not live yet');
  await click('[data-publish-updated="browser-fixture"]');
  await waitFor(() => /^updated: "\d{4}-\d{2}-\d{2}"$/m.test(articleDraft('browser-fixture')?.data.zh ?? ''), 'today\'s date in the draft');
  const fixtureAdded = linesAdded(articleDraft('browser-fixture').data.zh, fixtureBefore);
  assert.equal(fixtureAdded.length, 2, 'the date line added, besides the restored line');
  assert.equal(articleDraft('browser-fixture').data.zh.split('\n').indexOf(fixtureAdded.find((line) => line.startsWith('updated:'))), fixtureBefore.split('\n').findIndex((line) => line.startsWith('date:')) + 1, 'right after the date');
  await until(publishSheetOpen + " && document.querySelector('[data-publish-updated=\"browser-fixture\"]')?.checked", 'the box ticked');
  const commitsBeforeDelete = appGitHub.commits.length;
  await press('[data-publish-actions]', '发布 3 项');
  await until(text('[data-publish-alert]') + " === '删除文章需要最近 12 小时内登录过：请点「重新登录」，回来后再发布。没有提交。'", 'refused for a stale sign-in', 15_000);
  assert.equal(appGitHub.commits.length, commitsBeforeDelete, 'nothing committed');
  auth.signedInHoursAgo = 0;
  await press('[data-publish-actions]', '重新登录');
  await until(`location.hash === '#articles' && ${shown('[data-articles-editor]')}`, 'back in 文章 after signing in again', 15_000);
  await click('[data-publish-open]');
  await until(publishSheetOpen + ' && ' + checklist + ".length === 3 && document.querySelector('[data-publish-updated=\"browser-fixture\"]')?.checked", 'the three changes still waiting, the box still ticked');
  const publishedZh = articleDraft('console-new').data.zh;
  const publishedFixture = articleDraft('browser-fixture').data.zh;
  const figureBefore = Buffer.from(appGitHub.head().tree.get('public/images/posts/offline-fixture/figure.png'));
  runPlan.next = 'success';
  await press('[data-publish-actions]', '发布 3 项');
  await until(publishTitle + " === '已上线'", 'the publish live', 30_000);
  const articleCommit = appGitHub.head();
  assert.deepEqual(articleCommit.paths.toSorted(), [
    'public/images/posts/console-new/' + imageName, 'public/images/posts/offline-fixture/figure.png', 'src/content/blog/browser-fixture.md',
    'src/content/blog/console-new.md', 'src/content/blog/offline-fixture.md', 'src/content/en/console-new.md', 'src/data/tags.json',
  ].toSorted());
  assert.match(articleCommit.message, /^Publish from console: 3 changes\n\n- Article browser-fixture: edit\n- Article console-new: add\n- Article offline-fixture: delete\n\nConsole-Publish: /);
  assert.equal(articleCommit.tree.get('src/content/blog/console-new.md'), publishedZh, 'the new file as the draft held it');
  assert.equal(articleCommit.tree.get('src/content/blog/browser-fixture.md'), publishedFixture, 'the edited file as the draft held it');
  assert.deepEqual(JSON.parse(articleCommit.tree.get('src/data/tags.json')), { 新标签: { name: 'New tag', slug: 'new-tag' } });
  assert.ok(![...articleCommit.tree.keys()].some((path) => path.includes('offline-fixture')), 'the deleted article and its whole folder are gone');
  assert.ok(!imageUpload(), 'the upload left the bucket once on main');
  await click('[data-publish-close]');

  // 58. Editing a live article: one word changed rewrites only that line; 放弃修改 drops the draft.
  await open('/ideas/admin/#articles');
  await until(shown('[data-articles-editor]') + " && !!document.querySelector('[data-article-key=\"console-new\"][data-article-status=\"live\"]')", 'the new article live in the list');
  await click('[data-article-key="console-new"] .console-item-open');
  await until(articleSheetOpen + " && document.querySelector('#article-title-zh').value === '控制台新文章' && document.querySelector('#article-slug').readOnly", 'the live article, its address locked');
  assert.match(await evaluate(articleState), /^已上线 · 和网站上一致/);
  await type('#article-body-zh', (await value('#article-body-zh')).replace('第一段', '改过的第一段'));
  await until(articleSaved, 'the edit saved', 8_000);
  assert.deepEqual([linesAdded(articleDraft('console-new').data.zh, publishedZh), linesAdded(publishedZh, articleDraft('console-new').data.zh)], [['改过的第一段，有**粗体**。'], ['第一段，有**粗体**。']], 'one word, one line');
  await click('[data-article-discard]');
  await answer('yes', 'dropping the edit');
  await waitFor(() => !articleDraft('console-new'), 'the draft dropped');
  await click('[data-article-close]');

  // 59. Undo of the publish, from 发布记录: the edited file back byte for byte, the new article gone with its image
  //     folder, the deleted one back, offline as it was, its image byte for byte; the edit and the new article come back
  //     as drafts, the deletion does not.
  await undoNewest('the article publish\'s undo');
  await until(publishTitle + " === '已撤回，网站已更新'", 'the undo live', 30_000);
  const undone = appGitHub.head();
  assert.equal(undone.tree.get('src/content/blog/browser-fixture.md'), fixtureBefore, 'the file before the edit, byte for byte');
  assert.ok(![...undone.tree.keys()].some((path) => path.includes('console-new')), 'the new article and its image folder gone');
  assert.ok(Buffer.from(undone.tree.get('public/images/posts/offline-fixture/figure.png')).equals(figureBefore), 'the deleted article\'s image back, the same bytes');
  assert.match(undone.tree.get('src/content/blog/offline-fixture.md'), /^draft: true$/m, 'offline as it was');
  await waitFor(() => articleDraft('browser-fixture')?.data.zh === publishedFixture && articleDraft('console-new')?.data.zh === publishedZh, 'the edit and the new article back as drafts');
  assert.equal(articleDraft('offline-fixture'), undefined, 'a deletion does not come back as a draft');
  await click('[data-publish-close]');
  await open('/ideas/admin/#articles');
  await until("!!document.querySelector('[data-article-key=\"browser-fixture\"][data-article-status=\"changed\"]') && !!document.querySelector('[data-article-key=\"console-new\"][data-article-status=\"draft\"]')", 'the article marked as changed, the new one as a draft');
  for (const key of ['browser-fixture', 'console-new']) {
    await click(`[data-article-key="${key}"] .console-item-open`);
    await until(articleSheetOpen + ' && ' + shown('[data-article-discard]'), `the draft of ${key}`);
    await click('[data-article-discard]');
    await answer('yes', `dropping the draft of ${key}`);
    await waitFor(() => !articleDraft(key), `the draft of ${key} dropped`);
    await click('[data-article-close]');
  }

  // 60. Article images no draft names leave the private bucket once they are an hour old; a recent one stays.
  const orphanPost = (name, age) => consoleDatabase.uploads.set(name, { bytes: Buffer.from(fixtureCover), type: 'image/webp', id: crypto.randomUUID(), created: hoursAgo(age) });
  orphanPost('posts/console-new/aaaaaaaaaaaa.webp', 2);
  orphanPost('posts/console-new/bbbbbbbbbbbb.webp', 0.1);
  await open('/ideas/admin/#articles');
  await until(shown('[data-articles-editor]'), '文章');
  await waitFor(() => !consoleDatabase.uploads.has('posts/console-new/aaaaaaaaaaaa.webp'), 'the old one swept');
  assert.ok(consoleDatabase.uploads.has('posts/console-new/bbbbbbbbbbbb.webp'), 'a recent one stays');
  }

  // Nothing on this page loads YouTube: no request reached it, and no frame or script of its was ever there.
  assert.deepEqual(youtube.unexpected, [], 'no request to YouTube beyond the two the console may make, both answered here');
  assert.equal(await evaluate("document.querySelectorAll('iframe, script[src*=\"youtube\"]').length"), 0);

  console.log('Browser scripts passed: search Retry focus and copy confirmations; Curiosities videos playing in place, one at a time, with the focus and keys in the player; the Ideas timeline reading with the publishable key, retrying a failed read, and falling back to originals across pages without the English column; editor sign-in with the PKCE code exchange, the old English editor address forwarding to the one editor while signed in, sign-out with its question over unsaved text, cancelled and failed sign-in, an account without access, failed loads, saving, switching and deleting drafts, and publishing, translating and deleting published ideas; the console: moving between sections on the sidebar and the phone tab bar, unsaved idea text kept across sections and guarded when leaving the page, the overview\'s live, failed, offline and rate-limited states from a stand-in for GitHub without polling, nothing read before sign-in or for an account without access, the policy refusing injected scripts, refusing to run framed, and signing out everywhere; publishing: List100 read-only before the setup, editing with autosave, two tabs and another device, a publish followed to live, a failed check undone and run again, a conflict with main, the warning about a commit from elsewhere, outcomes not known (answers lost on either side, with a commit and without) settled from main after a reload, a push the guard holds back followed to the owner\'s own deploy (Run workflow, or a merge), a failed publish never counted as carried by an earlier deploy, the List100 counts from main (and the build\'s while main cannot be read), and Escape giving the focus back to the goal; 没用的小玩意: the update it waits for with no function, with the Phase 2 function and with the Phase 2 database, its counts from main, a new fact saved as a draft and held back without English, a video from its YouTube link with its title and cover filled in by stand-ins (no request reaching YouTube), a cover of the owner\'s own cropped with the keyboard, one publish carrying a List100 change, a video with its cover and a fact, the undo of a cover change leaving the new file, a commit GitHub finished after the first look followed to live, uploads no draft names swept from the private bucket once they are an hour old, 用 YouTube 缩略图 changing the cover only (a published title and an edited draft title kept, YouTube asked only for the thumbnail), and a replaced upload removed only once the draft naming the new cover is saved (kept after a refused save, and while a recently deleted draft names it); 关于: which update it waits for with each function and database, editing with autosave, a language left empty, paragraphs and jobs, another device and another tab, the preview in both languages and at each width, a new avatar cropped with the keyboard and encoded in both formats, a refused save keeping its uploads and a replaced pair removed, 换回现在的头像, a publish followed to live, its undo, 放弃修改 and 恢复, a conflict with main, and orphaned avatar uploads swept; 文章: which update it waits for with each function and database, a new article written with autosave, raw HTML refused with its line, the Markdown tools, tags with completion and an English name for a new one, headings matched across the languages, a new image encoded and kept in the private bucket through a refused save, the preview in both languages and at a phone\'s width with nothing the policy refuses and Escape closing it alone, the history read anonymously and a version restored as a draft, one publish carrying a new article with its image and tag name, a live article marked as updated and an offline article deleted with its image folder once a stale sign-in was refused and the owner signed in again, one line edited and dropped, the undo bringing all of it back, and orphaned article images swept.');
  if (skipped.length) {
    console.log(`Not checked here: ${skipped.join('; ')}.`);
    // Chrome decides for itself whether to keep a page in the back/forward cache. Make a skip
    // visible in the Actions summary rather than letting these checks pass unnoticed.
    if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Back/forward cache not checked::${skipped.join('; ')}`);
  } else console.log('Back/forward cache restores checked: the theme and shortcut setting, and the Ideas editor sign-in button.');
} finally {
  socket?.close();
  if (browser && browser.exitCode === null && browser.signalCode === null) {
    const exited = new Promise((done) => browser.once('exit', done));
    browser.kill();
    await Promise.race([exited, wait(5_000)]);
  }
  pages.close();
  supabase.close();
  // Chrome may still be flushing its profile for a moment after it exits.
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
