// Browser test group: following a publish to live. It runs in a process of its own, beside scripts/test-browser.mjs
// (scripts/browser-tests.mjs runs every group at once), with its own stand-ins, its own built copy of the site and its
// own Chrome (tests/browser-kit.mjs).
//
// GitHub's runs take their time here, as they do on GitHub (tests/console-actions-stand-in.mjs), and the hour's
// anonymous allowance is counted. The console sees a publish go live on its own page on the live site, a stand-in that
// names the commit of the last deploy that succeeded. Waiting on the console's own timing (a look every 15 seconds, a
// request's 15-second limit, runs that deploy after a while) would take minutes, so the test drives the page's clock
// (tests/browser-clock.mjs) and the stand-ins' with it. Both stand still unless warp moves them forward, a second at a
// time, letting every request the page makes on the way finish first, so a slow machine changes how long the group
// takes, never what it sees. What the page does at once (a look on return) is waited for in real time.
//
// Checked: the allowance running out during a run (the deploy seen on the site, nothing drawn as moving, the sheet, the
// button and 发布记录 agreeing), the page hidden during the run (nothing read) and shown again after the deploy (one
// look), GitHub not answering, a later commit taken as live only once the runs list places it, a failed deploy never
// live, a reload during an undo, and a look that hangs past every time limit replaced once it is stale, even when the
// timer meant to replace it fires before the clock says so.
import { resolve, join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import assert from 'node:assert/strict';
import { createConsoleDatabase, createGitHubStandIn } from '../tests/console-stand-ins.mjs';
import { createActionsStandIn, createAllowance } from '../tests/console-actions-stand-in.mjs';
import { clockScript, createClock } from '../tests/browser-clock.mjs';
import { buildSite, chromePath, fixtureMain, open, press, shown, signIn, startChrome, startSupabase, text, wait } from '../tests/browser-kit.mjs';
import { createHandler } from '../supabase/functions/console-publish/handler.ts';

if (!chromePath) {
  if (process.env.CI) throw new Error('The browser test needs Chrome or Chromium in CI; set CHROME_PATH.');
  console.log('Browser test (following publishes) skipped: no Chrome or Chromium found (set CHROME_PATH to run it).');
  process.exit(0);
}

const repository = 'KosaTomoro/kosatomoro.github.io';
const liveUrl = 'https://kosatomoro.space/ideas/admin/index.html';
// The stand-ins' time, which moves forward only together with the page's.
const clock = createClock();
const appKey = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const consoleDatabase = createConsoleDatabase({ now: clock.now });
const appGitHub = createGitHubStandIn({ repository, appId: '424242', publicKey: appKey.publicKey, first: 'Start the fixture site (#1)', files: fixtureMain, now: clock.now });

// GitHub's anonymous API and the live site, as Chrome hands them to this script. github.timed holds the runs and the
// allowance of the step under way; github.hang leaves every request to GitHub unanswered.
const github = { reads: [], timed: null, hang: false, unanswered: [] };
const liveSite = { reads: [] };
const restCommit = (commit) => ({
  sha: commit.oid, commit: { message: commit.message, committer: { date: commit.date }, verification: { verified: commit.committer === 'web-flow' } },
  author: { login: commit.author, type: commit.author.endsWith('[bot]') ? 'Bot' : 'User' }, committer: { login: commit.committer },
});
function githubAnswer(url) {
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset', 'X-RateLimit-Limit': '60', 'Content-Type': 'application/json; charset=utf-8' };
  const { actions, allowance } = github.timed;
  const turn = allowance.take();
  Object.assign(headers, { 'X-RateLimit-Remaining': String(turn.remaining), 'X-RateLimit-Reset': String(turn.reset) });
  if (!turn.ok) return { status: 403, headers, body: { message: 'API rate limit exceeded for 127.0.0.1.' } };
  const path = url.pathname.replace(`/repos/${repository}`, '');
  if (path === '/actions/workflows/deploy.yml/runs') {
    const runs = actions.list();
    return { status: 200, headers, body: { total_count: runs.length, workflow_runs: runs.slice(0, Number(url.searchParams.get('per_page') ?? 30)) } };
  }
  const jobs = path.match(/^\/actions\/runs\/(\d+)\/jobs$/);
  if (jobs) {
    const list = actions.jobs(jobs[1]);
    return { status: 200, headers, body: { total_count: list.length, jobs: list } };
  }
  if (path === '/commits') return { status: 200, headers, body: [...appGitHub.commits].reverse().slice(0, 10).map(restCommit) };
  if (path === '/actions/workflows/keep-supabase-awake.yml/runs') return { status: 404, headers, body: { message: 'Not Found' } };
  return { status: 404, headers, body: { message: `Unexpected request ${url.pathname}` } };
}
function siteAnswer(url) {
  const commit = github.timed ? github.timed.actions.deployed() : appGitHub.commits[0].oid;
  liveSite.reads.push({ commit });
  if (url.pathname !== '/ideas/admin/index.html') return { status: 404, headers: { 'Content-Type': 'text/html' }, body: 'Not found' };
  return {
    status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
    body: `<!DOCTYPE html><html lang="zh-CN" data-theme="dark"><head><meta charset="utf-8"><title>控制台（替身）</title></head><body><div class="console" data-ideas-editor data-repo="${repository}"${commit ? ` data-commit="${commit}"` : ''} data-view="gate">stand-in</div></body></html>`,
  };
}

let consoleFunction = null;
const supabase = await startSupabase({ database: consoleDatabase, publish: () => consoleFunction });
const root = resolve('.');
let site;
let chrome;
try {
  site = await buildSite(root, { PUBLIC_SUPABASE_URL: supabase.url, PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', GITHUB_SHA: appGitHub.commits[0].oid });
  consoleFunction = createHandler({
    env: (name) => ({ SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_test' }), CONSOLE_GITHUB_APP_ID: '424242', CONSOLE_GITHUB_PRIVATE_KEY: appKey.privateKey })[name],
    origins: [site.url], githubApi: 'https://github.test', log: () => {}, settleAfter: 4000,
    fetch: (input, init) => (new URL(typeof input === 'string' ? input : input.url).origin === 'https://github.test' ? appGitHub.fetch(input, init) : fetch(input, init)),
  });
  chrome = await startChrome(join(site.work, 'chrome-profile'));
  const { send, evaluate, until } = chrome;

  // The page's requests still under way, but for those to GitHub left unanswered on purpose: warp waits for them. A new
  // document drops the last one's, and a request under way for 8 seconds no longer holds the time back.
  const inFlight = new Map();
  chrome.on('Network.requestWillBeSent', ({ requestId, type, request }) => { if (type === 'Fetch' || type === 'XHR') inFlight.set(requestId, { url: request.url, at: Date.now() }); });
  chrome.on('Network.loadingFinished', ({ requestId }) => inFlight.delete(requestId));
  chrome.on('Network.loadingFailed', ({ requestId }) => inFlight.delete(requestId));
  chrome.on('Page.frameNavigated', ({ frame }) => { if (!frame.parentId) inFlight.clear(); });
  chrome.on('Fetch.requestPaused', ({ requestId, request, networkId }) => {
    const url = new URL(request.url);
    const answer = url.hostname === 'kosatomoro.space' ? siteAnswer(url) : url.hostname === 'api.github.com' && !github.hang ? githubAnswer(url) : null;
    if (url.hostname === 'api.github.com') github.reads.push(url.pathname);
    if (url.hostname === 'api.github.com' && github.hang) {
      github.unanswered.push({ requestId, networkId });
      return;
    }
    if (!answer) return void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    void send('Fetch.fulfillRequest', {
      requestId, responseCode: answer.status, responseHeaders: Object.entries(answer.headers).map(([name, value]) => ({ name, value })),
      body: Buffer.from(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body)).toString('base64'),
    });
  });
  await send('Fetch.enable', { patterns: ['https://api.github.com/*', 'https://kosatomoro.space/*', '*://*.youtube.com/*', '*://*.ytimg.com/*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: clockScript(clock.start) });

  const reported = new Set();
  async function settled() {
    const unanswered = new Set(github.unanswered.map((entry) => entry.networkId));
    const holding = () => [...inFlight].filter(([id, entry]) => !unanswered.has(id) && Date.now() - entry.at < 8000);
    const deadline = Date.now() + 8000;
    while (holding().length && Date.now() < deadline) await wait(10);
    for (const [id, entry] of inFlight) {
      if (unanswered.has(id) || Date.now() - entry.at < 8000 || reported.has(id)) continue;
      reported.add(id);
      console.log(`(A request has been under way for 8 seconds and no longer holds the time back: ${entry.url})`);
    }
  }
  /** Moves the page's time and the stand-ins' forward by `ms`, a second at a time. */
  async function warp(ms) {
    for (let moved = 0; moved < ms; moved += 1000) {
      await settled();
      const by = Math.min(1000, ms - moved);
      clock.time += by;
      await evaluate(`window.__clock.warp(${by})`);
      await wait(15);
    }
    await settled();
  }
  /** Moves time forward a second at a time until `check` holds, for `limit` milliseconds of the page's time at most. */
  async function warpUntil(check, label, limit) {
    const holds = typeof check === 'string' ? () => evaluate(check).catch(() => false) : async () => check();
    for (let moved = 0; moved <= limit; moved += 1000) {
      if (await holds()) return;
      await warp(1000);
    }
    const page = await evaluate(`JSON.stringify({ url: location.href, dialog: document.querySelector('dialog[open]')?.innerText.slice(0, 400) })`).catch((error) => error.message);
    throw new Error(`Timed out waiting for ${label} after ${limit / 1000} s of the page's time. Page: ${page}. Page errors: ${JSON.stringify(chrome.pageErrors.slice(-5))}`);
  }
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const publishLabel = text('[data-publish-label]');
  const publishTitle = text('[data-publish-title]');
  const publishSheetOpen = "document.querySelector('[data-publish-sheet]').open";
  const checklist = "[...document.querySelectorAll('[data-publish-items] li label')].map((label) => label.firstChild.textContent)";
  const stepTones = "[...document.querySelectorAll('[data-publish-steps] li')].map((step) => step.dataset.tone)";
  const historyTop = text('[data-history-list] li h3');
  const rowMeta = (key) => "(document.querySelector('[data-goal-key=\"" + key + "\"] .console-meta')?.textContent ?? '')";
  const progressNote = text('[data-publish-progress-note]');
  const publishLede = text('[data-publish-lede]');
  const buildDetail = text('[data-publish-steps] li:nth-child(2) .console-step-detail');
  const moving = "[...document.querySelectorAll('[data-publish-steps] li, [data-history-list] .console-run-icon')].some((mark) => mark.dataset.tone === 'busy')";
  const historyTone = "document.querySelector('[data-history-list] li .console-run-icon')?.dataset.tone";
  const newest = () => consoleDatabase.publishes.at(-1);
  async function waitFor(check, label, timeout = 15_000) {
    const deadline = Date.now() + timeout;
    while (!check()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label);
      await wait(50);
    }
  }
  // The page as hidden or shown again (another tab, a sleeping computer), as the browser tells it.
  const setVisibility = (state) => evaluate(`(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${state}' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${state === 'hidden'} });
    document.dispatchEvent(new Event('visibilitychange'));
  })()`);
  /** Runs from main's head on that take their time; a console commit's run ends as `plan` says. */
  function timedRuns({ build = 12, deploy = 3, signIn: checkSignIn = 3, plan = 'success', limit = 60 } = {}) {
    const base = appGitHub.commits.length;
    const anchor = { ...appGitHub.head(), date: new Date(clock.now() - 3_600_000).toISOString() };
    github.timed = {
      actions: createActionsStandIn({
        repository, firstId: 7000 + base * 10, commits: () => [anchor, ...appGitHub.commits.slice(base)], now: clock.now,
        timing: () => ({ build, deploy, signIn: checkSignIn }), plan: (commit) => (commit.author === 'console-app[bot]' ? plan : 'success'),
      }),
      allowance: createAllowance({ limit, now: clock.now }),
    };
    return github.timed;
  }
  /** Another tab, or the overview, uses up what is left of the hour. */
  const useUp = ({ allowance }) => Object.assign(allowance.state, { start: allowance.state.start ?? clock.now(), used: allowance.state.limit });
  /** A change to goal 2, whatever main says it is now; and GitHub as answering again, as in a new hour. */
  async function changeGoal() {
    consoleDatabase.drafts.length = 0;
    const goal = JSON.parse(appGitHub.head().tree.get('src/data/list100.json')).find((item) => item.id === 2);
    await open(chrome, site.url, '/ideas/admin/#list100');
    await until(shown('[data-list100-editor]'), 'List100');
    await click('[data-goal-key="2"] [role="radio"][value="' + (goal.status === 'doing' ? 'todo' : 'doing') + '"]');
    await until(publishLabel + " === '发布 · 1'", 'one change to goal 2');
    await evaluate(`localStorage.removeItem('console:github'), localStorage.removeItem('console:github-blocked'), true`);
  }
  async function publishAll(count) {
    const listed = publishSheetOpen + ' && ' + shown('[data-publish-items]') + ' && ' + checklist + '.length === ' + count;
    await click('[data-publish-open]');
    // Just after a reload the newest publish may still be followed again, and the button opens its progress meanwhile.
    await until(listed + ' || (' + publishSheetOpen + ' && ' + shown('[data-publish-steps]') + ')', 'the publish sheet');
    if (!(await evaluate(listed))) {
      await warpUntil(publishLabel + " === '发布 · " + count + "'", 'the publish or undo being followed to end', 60_000);
      await click('[data-publish-close]');
      await click('[data-publish-open]');
    }
    await until(listed, 'the checklist with ' + count + ' changes');
    await evaluate(press('[data-publish-actions]', '发布 ' + count + ' 项'));
  }
  async function undoNewest() {
    await open(chrome, site.url, '/ideas/admin/#history');
    await until(text('[data-history-list] li:first-child button.console-danger') + " === '撤回'", 'the undo button in 发布记录');
    await evaluate(press('[data-history-list] li:first-child', '撤回'));
    await until("document.querySelector('[data-confirm-dialog]').open", 'the question before undoing');
    await click('[data-confirm-action]');
  }
  const release = async () => {
    for (const { requestId } of github.unanswered.splice(0)) await send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
  };

  // 0. Signed in, with publishing set up.
  await open(chrome, site.url, '/ideas/admin/#list100');
  await signIn(chrome);
  await until(shown('[data-list100-editor]') + " && !document.querySelector('[data-publish-open]').hidden", 'the List100 editor');

  // 1. The allowance runs out while the run is under way: the sheet says the steps cannot be shown and why, draws
  //    nothing as moving (发布记录 neither), sees the deploy on the site, and then everything agrees.
  await changeGoal();
  const allowanceRun = timedRuns({ build: 40, limit: 20 });
  const readsAtAllowance = github.reads.length;
  await publishAll(1);
  await warpUntil(buildDetail + " === '进行中'", 'the build under way, as GitHub says', 20_000);
  useUp(allowanceRun);
  await warp(31_000);
  // Back on the page after a while: it looks at once, and GitHub refuses.
  await setVisibility('visible');
  await until(progressNote + "?.startsWith('GitHub 的匿名查询次数（每小时 60 次）用完了，')", 'the sheet saying why it shows no steps', 10_000);
  assert.equal(await evaluate(moving), false, 'nothing is drawn as moving while GitHub cannot be read');
  assert.deepEqual(await evaluate('[' + publishTitle + ', ' + buildDetail + ', ' + historyTone + ']'), ['正在上线', '看不到进度', 'wait']);
  assert.match(await evaluate(publishLede), /^发布本身照常进行，不受影响。/);
  await warpUntil(publishTitle + " === '已上线'", 'the publish live, seen on the site', 45_000);
  assert.equal(allowanceRun.actions.deployed(), appGitHub.head().oid);
  assert.deepEqual(await evaluate(stepTones), ['ok', 'ok', 'ok', 'ok']);
  await until(publishLabel + " === '发布' && " + historyTop + " === '已上线' && !" + rowMeta(2) + ".includes('上线中')", 'the button, 发布记录 and the goal agreeing');
  assert.equal(await evaluate(moving), false, 'and nothing moves');
  assert.ok(github.reads.length - readsAtAllowance <= 3, `a publish took ${github.reads.length - readsAtAllowance} requests to GitHub`);
  await click('[data-publish-close]');

  // 2. The page hidden while the run goes on: it reads nothing meanwhile, and shown again after the deploy it looks at
  //    once, at the site first, however many ways the page says it is back.
  await changeGoal();
  const hiddenRun = timedRuns({ build: 15 });
  await publishAll(1);
  await warpUntil(buildDetail + " === '进行中'", 'the build under way', 20_000);
  await setVisibility('hidden');
  const whileHidden = [github.reads.length, liveSite.reads.length];
  const hiddenCommit = appGitHub.head().oid;
  await warpUntil(() => hiddenRun.actions.deployed() === hiddenCommit, 'the deploy while the page is hidden', 40_000);
  await warp(16_000);
  assert.deepEqual([github.reads.length, liveSite.reads.length], whileHidden, 'a hidden page reads nothing');
  assert.notEqual(await evaluate(publishTitle), '已上线');
  await setVisibility('visible');
  await evaluate("dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })), dispatchEvent(new Event('online')), document.dispatchEvent(new Event('visibilitychange')), true");
  await until(publishTitle + " === '已上线'", 'the publish live at once on return', 3_000);
  assert.equal(liveSite.reads.length - whileHidden[1], 1, 'one look at the site');
  assert.equal(github.reads.length - whileHidden[0], 0, 'and, the site saying it is live, none at GitHub');
  await evaluate('delete document.visibilityState, delete document.hidden, true');
  await click('[data-publish-close]');

  // 3. GitHub not answering at all: the request gives up after its time limit, the sheet says GitHub cannot be reached
  //    and draws nothing as moving, and the deploy is seen on the site.
  await changeGoal();
  timedRuns({ build: 30 });
  github.hang = true;
  await publishAll(1);
  await warpUntil(progressNote + " === '暂时连不上 GitHub，看不到检查和部署的进度。'", 'the sheet giving up on GitHub after the time limit', 30_000);
  assert.ok(github.unanswered.length > 0, 'GitHub was asked and never answered');
  assert.equal(await evaluate(moving), false);
  await warpUntil(publishTitle + " === '已上线'", 'the publish live, seen on the site', 45_000);
  github.hang = false;
  await release();
  await click('[data-publish-close]');

  // 4. A later commit going live instead: this commit's run waits behind a merge's and is replaced by the next push, a
  //    second merge, whose deploy carries it. While GitHub does not answer, the site serving that later commit is not
  //    taken as this one live, since nothing places it after this one yet; once GitHub answers, the runs list does.
  await changeGoal();
  const laterRun = timedRuns({ build: 12 });
  const earlierMerge = appGitHub.addCommit('Merge a pull request before the publish (#41)', { 'README.md': 'Before the publish\n' });
  // Its run under way first: a run still waiting would be replaced by the publish's, as GitHub's concurrency group does.
  await warpUntil(() => laterRun.actions.list().find((run) => run.head_sha === earlierMerge.oid)?.status === 'in_progress', 'the merge\'s run under way', 10_000);
  await publishAll(1);
  await warpUntil(buildDetail + " === '排队中'", 'the run waiting behind the merge\'s', 20_000);
  github.hang = true;
  const laterCommit = appGitHub.addCommit('Merge a pull request after the publish (#42)', { 'README.md': 'After the publish\n' });
  await warpUntil(() => laterRun.actions.deployed() === laterCommit.oid, 'the second merge deployed', 60_000);
  await warpUntil(progressNote + '?.includes(' + JSON.stringify('网站已经换成 ' + laterCommit.oid.slice(0, 7)) + ')', 'the sheet noticing a commit it cannot place yet', 45_000);
  assert.notEqual(await evaluate(publishTitle), '已上线', 'a commit not known to carry this one is not taken as live');
  assert.equal(await evaluate(moving), false);
  github.hang = false;
  await release();
  await evaluate("dispatchEvent(new Event('online')), true");
  await until(publishTitle + " === '已上线'", 'the publish live with the later merge once GitHub answers', 10_000);
  assert.ok((await evaluate(publishLede)).startsWith('随 ' + laterCommit.oid.slice(0, 7) + ' 一起上线'), 'carried by the second merge');
  await click('[data-publish-close]');

  // 5. A deploy that fails: the site keeps the previous version, so nothing says live; GitHub's jobs tell the run did not
  //    go live, in three requests.
  await changeGoal();
  const failedRun = timedRuns({ build: 8, plan: 'deploy' });
  const readsAtFailure = github.reads.length;
  await publishAll(1);
  await warpUntil(buildDetail + " === '进行中'", 'the build under way', 20_000);
  const failedCommit = appGitHub.head().oid;
  await warp(31_000);
  await setVisibility('visible');
  await until(publishTitle + " === '检查没有通过，网站还是上一版'", 'the failed deploy', 15_000);
  assert.deepEqual(await evaluate(stepTones), ['ok', 'ok', 'bad', 'off']);
  await warp(16_000);
  assert.equal(await evaluate(publishTitle), '检查没有通过，网站还是上一版', 'and it stays so');
  assert.ok(liveSite.reads.every((read) => read.commit !== failedCommit) && failedRun.actions.deployed() !== failedCommit, 'the site never served it');
  assert.equal(github.reads.length - readsAtFailure, 3, 'the runs list, then the jobs that failed and the list again');
  await click('[data-publish-close]');

  // 6. A reload while an undo goes live, with the hour's allowance used up: the console follows the undo again from its
  //    record and sees it live on the site, and the sheet, the button and 发布记录 agree.
  await changeGoal();
  const undoRun = timedRuns({ build: 10 });
  await publishAll(1);
  await warpUntil(publishTitle + " === '已上线'", 'the publish to undo, live', 45_000);
  await click('[data-publish-close]');
  await undoNewest();
  await waitFor(() => newest().status === 'reverted', 'the undo committed and recorded');
  const undoneCommit = newest().revert_sha;
  useUp(undoRun);
  await open(chrome, site.url, '/ideas/admin/#history');
  await until(publishLabel + "?.startsWith('发布中')", 'the undo followed again after the reload', 15_000);
  await click('[data-publish-open]');
  await until(publishSheetOpen + ' && ' + publishTitle + " === '正在撤回'", 'the undo\'s progress');
  await warpUntil(publishTitle + " === '已撤回，网站已更新'", 'the undo live, seen on the site', 45_000);
  assert.equal(undoRun.actions.deployed(), undoneCommit);
  await until(publishLabel + " === '发布 · 1' && " + historyTop + " === '已撤回'", 'the button and 发布记录 agreeing');
  assert.equal(await evaluate(moving), false);
  await click('[data-publish-close]');

  // 7. A look that hangs past every time limit (a request that never settles, whatever its signal says) is replaced once
  //    it is stale, also when the timer meant to replace it fires before the clock the look's age is read on has moved
  //    on (the computer's time put back): a timer is still left, the next look starts, and the deploy is seen.
  await changeGoal();
  timedRuns({ build: 20 });
  await publishAll(1);
  await warpUntil(buildDetail + " === '进行中'", 'the build under way', 20_000);
  await evaluate(`(() => {
    const original = window.fetch;
    window.__fetch = original;
    window.fetch = (input, init) => (String(input?.url ?? input).startsWith(${JSON.stringify(liveUrl)}) ? new Promise(() => {}) : original(input, init));
  })()`);
  await warp(16_000);
  // The next look began at the site and hangs. The page's clocks now lag its timers by 5 seconds, so when the fallback
  // fires, 45 seconds on, the look seems 40 seconds old and is not replaced yet.
  await evaluate('window.__clock.skew(5000)');
  await warp(45_000);
  await evaluate('window.fetch = window.__fetch, window.__clock.skew(0), true');
  await warpUntil(publishTitle + " === '已上线'", 'a look after the one that hung, and the deploy seen', 90_000);
  await click('[data-publish-close]');

  assert.deepEqual(chrome.pageErrors, [], 'no script errors');
  console.log('Browser scripts passed (following publishes, the page\'s clock driven by the test): live seen on the site while the allowance is used up, nothing read while hidden and one look on return, no answer from GitHub, a later commit taken as live only once placed, a failed deploy never live, a reload during an undo, and a hung look replaced once stale even when its timer fires early.');
} finally {
  await chrome?.close();
  site?.close();
  supabase.close();
}
