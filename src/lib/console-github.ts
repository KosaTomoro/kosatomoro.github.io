// Reads the site's deploy runs from GitHub's public REST API, without credentials: the repository and its Actions
// runs are public. GitHub lets an anonymous client make 60 requests an hour from one IP address, so the console stays
// well inside that. A reading takes three or four requests: the latest runs of "Check and deploy blog" on main, the
// latest commits on main (the first is the one main points at; the overview checks where each came from), the jobs of
// the runs that decide what is live, and the keep-alive's latest run, which is read again only every ten minutes. A reading is kept for a minute in localStorage, so reloads and other tabs reuse
// it, and src/lib/console-overview.ts reads again only on load, on Refresh, and while a run is under way. A publish
// follows its own commit with one request a look, the runs list or that run's jobs (readProgress, for
// src/lib/console-sheet.ts), and sees which commit is live from the site itself, which costs none of the allowance
// (readLive). Every request has a time limit.
// Requests carry no custom header, so the browser sends them without a preflight.

export type Job = {
  name: string; status: string; conclusion: string | null;
  startedAt: string | null; completedAt: string | null;
  /** The first step that failed, for a job that did. */
  failedStep: string | null;
};
export type Run = {
  id: number; title: string; sha: string; event: string; status: string; conclusion: string | null;
  createdAt: string; updatedAt: string; url: string;
  /** Read only for the runs that decide what is live. */
  jobs?: Job[];
};
/** A commit on main, with what tells whether a merged pull request or the console made it. */
export type Commit = {
  sha: string; headline: string; date: string;
  /** The GitHub account of the author and of the committer (web-flow when GitHub's website made the commit). */
  author: string | null; authorType: string | null; committer: string | null; verified: boolean;
};
export type KeepAlive = { status: string; conclusion: string | null; createdAt: string; url: string } | 'none' | 'missing';
export type Snapshot = {
  repo: string;
  /** When the reading was made (milliseconds since 1970). */
  at: number;
  mainSha: string;
  commits: Commit[];
  runs: Run[];
  keepAlive: KeepAlive;
  keepAliveAt: number;
  /** GitHub's count of requests left this hour, and when it resets, from the last response. */
  remaining: number | null;
  reset: number | null;
};
export type ReadError =
  | { kind: 'offline' }
  | { kind: 'rate-limited'; reset: number | null }
  | { kind: 'http'; status: number };

const api = 'https://api.github.com';
const cacheKey = 'console:github';
// When GitHub said the hour's allowance was used up: until it resets, no tab asks again.
const blockKey = 'console:github-blocked';
/** How long a reading is reused, in milliseconds. */
export const freshFor = 60_000;
const keepAliveFreshFor = 10 * 60_000;
// Runs to list, and at most how many runs' jobs a reading asks for.
const runCount = 5;
const jobReads = 3;
const commitCount = 10;
/** How long a request may take before it counts as unanswered. */
const timeLimit = 15_000;

export function cachedSnapshot(repo: string): Snapshot | null {
  try {
    const value = JSON.parse(localStorage.getItem(cacheKey) ?? 'null') as (Snapshot & { version?: number }) | null;
    return value?.version === 2 && value.repo === repo ? value : null;
  } catch {
    return null;
  }
}

function store(snapshot: Snapshot) {
  try { localStorage.setItem(cacheKey, JSON.stringify({ version: 2, ...snapshot })); } catch {}
}

/** Until when GitHub refuses anonymous requests from here (milliseconds since 1970), or 0. */
export function blockedUntil() {
  try { return Number(localStorage.getItem(blockKey)) || 0; } catch { return 0; }
}

type Limits = { remaining: number | null; reset: number | null };

async function get(path: string, limits: Limits, accept = 'application/vnd.github+json') {
  let response: Response;
  try {
    // The time limit covers the body too, which the caller reads.
    response = await fetch(`${api}${path}`, { headers: { accept }, cache: 'no-store', signal: AbortSignal.timeout(timeLimit) });
  } catch {
    throw { kind: 'offline' } satisfies ReadError;
  }
  const remaining = response.headers.get('x-ratelimit-remaining');
  const reset = response.headers.get('x-ratelimit-reset');
  if (remaining !== null && remaining !== '') limits.remaining = Number(remaining);
  if (reset) limits.reset = Number(reset) * 1000;
  if (response.ok) return response;
  if ((response.status === 403 || response.status === 429) && (remaining === '0' || response.headers.has('retry-after'))) {
    const until = limits.reset ?? Date.now() + 15 * 60_000;
    try { localStorage.setItem(blockKey, String(until)); } catch {}
    throw { kind: 'rate-limited', reset: until } satisfies ReadError;
  }
  throw { kind: 'http', status: response.status } satisfies ReadError;
}

type RawRun = {
  id: number; display_title?: string; head_sha: string; event: string; status: string; conclusion: string | null;
  created_at: string; updated_at: string; html_url: string;
};
type RawJob = {
  name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null;
  steps?: { name: string; conclusion: string | null }[];
};

const toRun = (run: RawRun): Run => ({
  id: run.id, title: run.display_title ?? '', sha: run.head_sha, event: run.event, status: run.status,
  conclusion: run.conclusion, createdAt: run.created_at, updatedAt: run.updated_at, url: run.html_url,
});

type RawCommit = {
  sha: string;
  commit: { message: string; committer: { date: string } | null; verification?: { verified: boolean } };
  author: { login: string; type: string } | null;
  committer: { login: string } | null;
};
const toCommit = (raw: RawCommit): Commit => ({
  sha: raw.sha, headline: raw.commit.message.split('\n')[0], date: raw.commit.committer?.date ?? '',
  author: raw.author?.login ?? null, authorType: raw.author?.type ?? null, committer: raw.committer?.login ?? null,
  verified: raw.commit.verification?.verified === true,
});

async function jobsOf(repo: string, run: Run, limits: Limits): Promise<Job[]> {
  const response = await get(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=20`, limits);
  const { jobs } = await response.json() as { jobs: RawJob[] };
  return jobs.map((job) => ({
    name: job.name, status: job.status, conclusion: job.conclusion, startedAt: job.started_at, completedAt: job.completed_at,
    failedStep: job.steps?.find((step) => step.conclusion === 'failure')?.name ?? null,
  }));
}

/** Whether a run put its commit on the live site: it succeeded, or its deploy job did. */
export const deployed = (run: Run) =>
  run.conclusion === 'success' || run.jobs?.some((job) => job.name === 'deploy' && job.conclusion === 'success') === true;

/** A new reading from GitHub. Throws a ReadError when GitHub cannot be reached or refuses. */
export async function readGitHub(repo: string, previous: Snapshot | null): Promise<Snapshot> {
  const limits: Limits = { remaining: null, reset: null };
  const keepAliveDue = !previous || Date.now() - previous.keepAliveAt > keepAliveFreshFor;
  const [runsResponse, commitsResponse, keepAlive] = await Promise.all([
    get(`/repos/${repo}/actions/workflows/deploy.yml/runs?branch=main&per_page=${runCount}&exclude_pull_requests=true`, limits),
    get(`/repos/${repo}/commits?sha=main&per_page=${commitCount}`, limits),
    keepAliveDue ? readKeepAlive(repo, limits) : Promise.resolve(previous!.keepAlive),
  ]);
  const { workflow_runs: rawRuns } = await runsResponse.json() as { workflow_runs: RawRun[] };
  const runs = rawRuns.map(toRun);
  const commits = (await commitsResponse.json() as RawCommit[]).map(toCommit);
  const mainSha = commits[0]?.sha ?? '';
  // The newest run always gets its jobs (its steps and their timing). Older runs get theirs down to the first one
  // that succeeded, since a failed run may still have deployed: only the sign-in check after the deploy failed.
  const needJobs: Run[] = [];
  for (const run of runs) {
    needJobs.push(run);
    if (run.conclusion === 'success' || needJobs.length === jobReads) break;
  }
  await Promise.all(needJobs.map(async (run) => { run.jobs = await jobsOf(repo, run, limits); }));
  const snapshot: Snapshot = {
    repo, at: Date.now(), mainSha, commits, runs, keepAlive,
    keepAliveAt: keepAliveDue ? Date.now() : previous!.keepAliveAt,
    remaining: limits.remaining, reset: limits.reset,
  };
  store(snapshot);
  try { localStorage.removeItem(blockKey); } catch {}
  return snapshot;
}

async function readKeepAlive(repo: string, limits: Limits): Promise<KeepAlive> {
  try {
    const response = await get(`/repos/${repo}/actions/workflows/keep-supabase-awake.yml/runs?per_page=1`, limits);
    const { workflow_runs: [run] } = await response.json() as { workflow_runs: RawRun[] };
    return run ? { status: run.status, conclusion: run.conclusion, createdAt: run.created_at, url: run.html_url } : 'none';
  } catch (error) {
    // Until the workflow is on main, GitHub does not know it.
    if ((error as ReadError).kind === 'http' && (error as { status: number }).status === 404) return 'missing';
    throw error;
  }
}

/** Whether a run has ended: GitHub says so, or every job it lists has. */
export const ended = (run: Run) => run.status === 'completed' || (!!run.jobs?.length && run.jobs.every((job) => job.status === 'completed'));

/**
 * The run that carries a commit to the site: the newest run of that commit (a rerun, or one a person started on it,
 * comes first). When it was cancelled for a newer push, or (held) the console guard held it back until the owner deploys
 * main, the newest run after it is followed instead: it is for a later commit, which carries this one too. A run that
 * simply failed is not passed over.
 */
export function carrier(runs: Run[], sha: string, held = false): Run | null {
  const own = runs.find((run) => run.sha === sha) ?? null;
  const index = own ? runs.indexOf(own) : runs.length;
  const newer = runs.slice(0, index).find((run) => run.status !== 'completed' || run.conclusion !== 'cancelled') ?? null;
  const passed = own?.status === 'completed' && (own.conclusion === 'cancelled' || (held && own.conclusion !== 'success'));
  return own && passed && newer ? newer : own;
}

/**
 * Whether `other` is a later commit on main than `sha`, which carries it, as far as the runs list tells: GitHub numbers
 * runs in order, and a run on main (a push, or a person's run of the workflow) is for main as it was when the run began,
 * so a commit whose first run came after `sha`'s first run is later. A rerun keeps its run's number. Unknown (false)
 * when the list holds no run of either.
 */
export function later(runs: Run[], sha: string, other: string) {
  const first = (commit: string) => Math.min(...runs.filter((run) => run.sha === commit).map((run) => run.id));
  const mine = first(sha);
  const theirs = first(other);
  return Number.isFinite(mine) && Number.isFinite(theirs) && theirs > mine;
}

/**
 * One look at how a commit is getting to the site, in one request as a rule. While the run followed last time (`known`)
 * is under way, its jobs; otherwise the latest runs on main, and the followed run's jobs too when it ended without
 * succeeding (to tell a failed check from a run the guard held back, and a deploy whose sign-in check failed). Jobs that
 * show the known run ended without deploying, or none to see, lead to the runs list as well. `runs` is null when the
 * list was not read. Throws a ReadError as readGitHub does, and honours the same block.
 */
export async function readProgress(repo: string, sha: string, { held = false, known = null }: { held?: boolean; known?: Run | null } = {}): Promise<{ runs: Run[] | null; run: Run | null; remaining: number | null; reset: number | null }> {
  const blocked = blockedUntil();
  if (Date.now() < blocked) throw { kind: 'rate-limited', reset: blocked } satisfies ReadError;
  const limits: Limits = { remaining: null, reset: null };
  const done = (runs: Run[] | null, run: Run | null) => {
    try { localStorage.removeItem(blockKey); } catch {}
    return { runs, run, remaining: limits.remaining, reset: limits.reset };
  };
  let seen: Job[] | null = null;
  if (known) {
    const run = { ...known, jobs: seen = await jobsOf(repo, known, limits) };
    if (deployed(run) || (run.jobs.length && !ended(run))) return done(null, run);
  }
  const response = await get(`/repos/${repo}/actions/workflows/deploy.yml/runs?branch=main&per_page=${runCount}&exclude_pull_requests=true`, limits);
  const runs = (await response.json() as { workflow_runs: RawRun[] }).workflow_runs.map(toRun);
  const run = carrier(runs, sha, held);
  if (run?.status === 'completed' && run.conclusion !== 'success' && run.conclusion !== 'cancelled') {
    run.jobs = run.id === known?.id && seen?.length ? seen : await jobsOf(repo, run, limits);
  }
  return done(runs, run);
}

/**
 * The commit the live site was built from, which the console's own page there carries in data-commit (`url` is that
 * page's address). It comes from the site, not from GitHub's API, so it costs none of the anonymous allowance. GitHub
 * Pages' cache may keep the previous page for a while after a deploy, so the answer can come late, never early. Null
 * when the page names no commit; throws a ReadError when the site cannot be read.
 */
export async function readLive(url: string): Promise<string | null> {
  try {
    const response = await fetch(`${url}?live=${Date.now()}`, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(timeLimit) });
    if (!response.ok) throw { kind: 'http', status: response.status } satisfies ReadError;
    return (await response.text()).match(/\sdata-commit="([0-9a-f]{40})"/)?.[1] ?? null;
  } catch (error) {
    throw (error as ReadError)?.kind ? error : { kind: 'offline' } satisfies ReadError;
  }
}

/** A commit that changed a file, as an article's history lists it. */
export type FileCommit = { sha: string; headline: string; date: string; author: string | null; console: boolean };

/**
 * The commits on main that changed any of these files (an article's Chinese and English files), newest first: one
 * anonymous request a file, like the overview's. Answers stay in memory for the page's life, since a commit never
 * changes; a list is read again after a minute, when main may have moved on.
 */
const fileHistories = new Map<string, { at: number; commits: FileCommit[] }>();
export async function readFileHistory(repo: string, paths: string[]): Promise<FileCommit[]> {
  if (blockedUntil() > Date.now()) throw { kind: 'rate-limited', reset: blockedUntil() } satisfies ReadError;
  const limits: Limits = { remaining: null, reset: null };
  const all = new Map<string, FileCommit>();
  for (const path of paths) {
    const cached = fileHistories.get(`${repo}:${path}`);
    let commits = cached && Date.now() - cached.at < freshFor ? cached.commits : null;
    if (!commits) {
      const response = await get(`/repos/${repo}/commits?sha=main&per_page=30&path=${encodeURIComponent(path)}`, limits);
      const raw = await response.json() as { sha: string; commit: { message: string; author?: { date?: string }; committer?: { date?: string } }; author?: { login?: string } | null }[];
      commits = raw.map((item) => ({
        sha: item.sha, headline: item.commit.message.split('\n')[0], date: item.commit.author?.date ?? item.commit.committer?.date ?? '',
        author: item.author?.login ?? null, console: /^(?:Publish from console|Undo console publish):/.test(item.commit.message),
      }));
      fileHistories.set(`${repo}:${path}`, { at: Date.now(), commits });
    }
    for (const commit of commits) all.set(commit.sha, commit);
  }
  return [...all.values()].sort((a, b) => b.date.localeCompare(a.date));
}

/** A file as it was in a commit, read raw and anonymously; null when the commit does not have it. */
const versions = new Map<string, string | null>();
export async function readFileAt(repo: string, sha: string, path: string): Promise<string | null> {
  const key = `${repo}:${sha}:${path}`;
  if (versions.has(key)) return versions.get(key)!;
  if (blockedUntil() > Date.now()) throw { kind: 'rate-limited', reset: blockedUntil() } satisfies ReadError;
  const limits: Limits = { remaining: null, reset: null };
  let text: string | null;
  try {
    const response = await get(`/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${sha}`, limits, 'application/vnd.github.raw+json');
    text = await response.text();
  } catch (error) {
    if ((error as ReadError).kind === 'http' && (error as { status: number }).status === 404) text = null;
    else throw error;
  }
  versions.set(key, text);
  return text;
}
